'use strict';

const fs = require('fs');
const path = require('path');
const { BrowserWindow } = require('electron');
const { pathToFileURL } = require('url');
const {
  detectVideoProvider, isAllowedPortalUrl, ensureMediaDestination,
  movePathAcrossVolumes, sanitizeMediaVideoTitle, scoreMediaDownloadQualityLabel,
} = require('../media-library');
const { buildPortalScript, isMediaUrl, selectMediaPreviewOption } = require('../media-portal-automation');
const { createMediaDownloadControl } = require('../media-download-control');
const { writeVideoCover } = require('../media-cover');
const { runtimeLog } = require('./platform');

module.exports = function createPreview(services) {
  async function prepareMediaPortalVideoPreview(state, parsed) {
    const { provider, transfer, browser } = services;
    const view = browser.mediaPortalView;
    const target = transfer.mediaPortalDownloadTargets.get(view?.webContents);
    const current = () => view && view === browser.mediaPortalView && !view.webContents.isDestroyed()
      && state.requestId === provider.mediaPortalRequestId && target === transfer.mediaPortalDownloadTargets.get(view.webContents);
    if (!current()) return null;
    const cached = transfer.findMediaPreviewCache(state.value);
    if (cached) return cached;
    let owned;
    const ownsCapture = () => owned && owned === provider.mediaPortalPreviewCapture;
    const release = () => { if (ownsCapture()) provider.clearMediaPortalPreviewCapture(); };
    function beginCapture() {
      // A previous attempt can finish after a new link, page or explicit download has taken over.
      if (!current() || provider.mediaPortalPreviewCapture) return null;
      browser.cancelMediaPortalIdleDestroy();
      browser.keepMediaPortalWorkerVisible(view);
      const { promise, resolve } = Promise.withResolvers();
      const capture = {
        requestId: state.requestId, webContents: view.webContents, sourceUrl: state.value, state,
        item: null, started: false, control: createMediaDownloadControl(), resolve,
      };
      const expire = () => {
        if (provider.mediaPortalPreviewCapture === capture) provider.clearMediaPortalPreviewCapture();
      };
      capture.startTimeout = setTimeout(() => { if (!capture.started) expire(); }, transfer.MEDIA_PREVIEW_START_TIMEOUT_MS);
      capture.timeout = setTimeout(expire, transfer.MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS);
      owned = provider.mediaPortalPreviewCapture = capture;
      return promise;
    }
    const attempted = new Set();
    async function captureDirectUrl(url, label) {
      if (attempted.has(url) || !transfer.isDirectMediaActionUrl(url)) return null;
      const pending = beginCapture();
      if (!pending) return null;
      attempted.add(url);
      transfer.startCapturedMediaPortalDownload(view.webContents, url);
      const captured = await pending;
      if (!current() || !captured) return null;
      return { ...captured, label: String(label || '临时预览') };
    }
    try {
      const video = parsed.mediaActions?.find(action => action?.id === 'video' && action.href);
      const action = video || parsed.mediaActions?.find(item => item?.id === 'backup' && item.href);
      const option = selectMediaPreviewOption(parsed.qualityOptions, transfer.MEDIA_PREVIEW_MAX_BYTES);
      const choices = [
        [provider.sanitizeRemoteMediaUrl(parsed.previewUrl), '原生预览'],
        [action?.href, video ? '视频预览' : '备用预览'],
        [isMediaUrl(option?.href) && option.href, option?.label || parsed.qualityLabel],
      ];
      for (const [url, label] of choices) {
        if (!url) continue;
        const captured = await captureDirectUrl(url, label);
        if (!current()) return null;
        if (captured) return captured;
      }
      if (!parsed.downloadActionReady || (!option && parsed.qualityOptions?.length)) return null;
      const candidateIndex = Number.isInteger(video?.candidateIndex) && video.candidateIndex >= 0
        ? video.candidateIndex
        : (Number.isInteger(option?.index) ? option.index : Math.max(0, Number(parsed.candidateCount || 1) - 1));
      const capturedDownload = beginCapture();
      if (!capturedDownload) return null;
      const active = () => current() && ownsCapture();
      services.provider.expectMediaPortalPopupDownload(view.webContents, 20000);
      const result = await view.webContents.executeJavaScript(buildPortalScript({
        mode: 'video-download',
        value: state.value,
        timeoutMs: 20000,
        candidateIndex,
      }, scoreMediaDownloadQualityLabel), true);
      if (!active()) {
        release();
        return current() ? capturedDownload : null;
      }
      runtimeLog(`media preview candidate=${candidateIndex + 1}/${Math.max(1, Number(result?.candidateCount || parsed.candidateCount || 1))} ok=${!!result?.ok} native=${!!result?.nativeClickRequired} href=${services.transfer.isDirectMediaActionUrl(result?.href) ? 'media' : 'none'} label=${String(result?.label || '').slice(0, 160)}`);
      if (result?.nativeClickRequired) {
        await browser.dispatchTrustedMediaPortalDownloadClick(view, active);
        if (!active()) {
          release();
          return current() ? capturedDownload : null;
        }
      }
      const href = services.provider.sanitizeRemoteMediaUrl(result?.href);
      if (href && result?.ok && services.transfer.isDirectMediaActionUrl(href)) {
        services.transfer.startCapturedMediaPortalDownload(view.webContents, href);
      } else if (href && result?.ok) {
        runtimeLog(`ignored non-media preview candidate href=${href.slice(0, 260)}`);
      }
      if (!result?.ok) {
        release();
        return null;
      }
      const captured = await capturedDownload;
      if (!current()) return null;
      if (captured) captured.label = String(result?.label || parsed.qualityLabel || '临时预览');
      return captured;
    } catch (error) {
      runtimeLog('media preview capture failed: ' + (error?.message || error));
      release();
      return null;
    }
  }

  async function prepareAlternateMediaPortalPreview(state) {
    const provider = detectVideoProvider(state.value);
    const routes = Array.isArray(provider?.portals) ? provider.portals : [];
    const alternatives = routes.filter((route) => route?.url && route.url !== state.portalUrl && !route.requiresVpn).slice(0, 2);
    const current = () => state.requestId === services.provider.mediaPortalRequestId && !services.session.isQuitting;
    for (const route of alternatives) {
      if (!current()) break;
      if (!isAllowedPortalUrl(route.url)) continue;
      const previewWindow = new BrowserWindow({
        show: false,
        width: 1100,
        height: 780,
        webPreferences: {
          partition: `xuannian-media-preview-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
        },
      });
      previewWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      previewWindow.webContents.session.setPermissionRequestHandler((contents, permission, callback) => callback(permission === 'fullscreen' && contents === services.windows.mainWindow?.webContents));
      previewWindow.webContents.session.on('will-download', (event, item) => {
        event.preventDefault();
        try { item.cancel(); } catch {}
      });
      try {
        let loadTimer;
        await Promise.race([
          previewWindow.loadURL(route.url),
          new Promise((_, reject) => {
            loadTimer = setTimeout(() => reject(new Error('alternate-preview-load-timeout')), 25000);
          }),
        ]).finally(() => clearTimeout(loadTimer));
        if (!current()) break;
        const inputResult = await previewWindow.webContents.executeJavaScript(buildPortalScript({
          mode: 'video-parse',
          phase: 'input',
          value: state.value,
          timeoutMs: 15000,
        }, scoreMediaDownloadQualityLabel), true);
        if (!inputResult?.continueAutomation) continue;
        if (!current()) break;
        await new Promise((resolve) => setTimeout(resolve, 800));
        if (!current()) break;
        const result = await previewWindow.webContents.executeJavaScript(buildPortalScript({
          mode: 'video-parse',
          phase: 'result',
          value: state.value,
          timeoutMs: 30000,
        }, scoreMediaDownloadQualityLabel), true);
        if (!current()) break;
        const previewUrl = services.provider.sanitizeRemoteMediaUrl(result?.previewUrl);
        if (result?.ok && previewUrl) {
          runtimeLog(`alternate media preview resolved by ${String(route.label || route.url)}`);
          return { url: previewUrl, label: String(result.qualityLabel || route.label || '备用预览') };
        }
      } catch (error) {
        runtimeLog(`alternate media preview failed via ${String(route.label || route.url)}: ${error?.message || error}`);
      } finally {
        if (!previewWindow.isDestroyed()) previewWindow.destroy();
      }
    }
    return null;
  }

  async function reloadParsedVideoDownloadPage(view, parsed, current) {
    if (!view || view.webContents.isDestroyed() || !parsed?.sourceUrl || !isAllowedPortalUrl(parsed.portalUrl)) {
      return { ok: false, reason: 'download-page-unavailable' };
    }
    const webContents = view.webContents;
    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          webContents.removeListener('did-finish-load', onLoaded);
          webContents.removeListener('did-fail-load', onFailed);
          if (error) reject(error); else resolve();
        };
        const onLoaded = () => finish();
        const onFailed = (_event, code, description, validatedUrl, isMainFrame) => {
          if (isMainFrame === false) return;
          finish(new Error(`${code}:${description}:${validatedUrl}`));
        };
        const timer = setTimeout(() => finish(new Error('download-page-load-timeout')), 25000);
        webContents.once('did-finish-load', onLoaded);
        webContents.on('did-fail-load', onFailed);
        try {
          if (webContents.getURL() === parsed.portalUrl) webContents.reloadIgnoringCache();
          else webContents.loadURL(parsed.portalUrl).catch(finish);
        } catch (error) {
          finish(error);
        }
      });
    } catch (error) {
      runtimeLog(`parsed video replay load failed: ${error?.message || error}`);
      return { ok: false, reason: 'load-error' };
    }
    try {
      if (!current()) return { ok: false, reason: 'cancelled' };
      const input = await webContents.executeJavaScript(buildPortalScript({
        mode: 'video-parse',
        phase: 'input',
        value: parsed.sourceUrl,
        timeoutMs: 20000,
      }, scoreMediaDownloadQualityLabel), true);
      if (!current()) return { ok: false, reason: 'cancelled' };
      if (!input?.continueAutomation) return { ok: false, reason: String(input?.reason || 'parse-action-missing') };
      const result = await webContents.executeJavaScript(buildPortalScript({
        mode: 'video-parse',
        phase: 'result',
        value: parsed.sourceUrl,
        timeoutMs: 45000,
      }, scoreMediaDownloadQualityLabel), true);
      if (!result?.ok || !result?.downloadReady) return { ok: false, reason: String(result?.reason || 'parse-timeout') };
      return {
        ok: true,
        candidateCount: Math.max(1, Math.min(8, Number(result.candidateCount || 1))),
        qualityLabel: String(result.qualityLabel || parsed.qualityLabel || ''),
        qualityHref: services.provider.sanitizeRemoteMediaUrl(result.qualityHref),
        qualityOptions: Array.isArray(result.qualityOptions) ? result.qualityOptions.slice(0, 8).map((option) => ({
          label: String(option?.label || '').trim().slice(0, 240),
          href: services.provider.sanitizeRemoteMediaUrl(option?.href),
        })) : [],
        mediaActions: services.provider.sanitizeParsedMediaActions(result.mediaActions, parsed.sourceUrl),
        downloadActionReady: !!result.downloadActionReady,
      };
    } catch (error) {
      runtimeLog(`parsed video replay automation failed: ${error?.message || error}`);
      return { ok: false, reason: 'automation-error' };
    }
  }

  async function promoteMediaPreviewToLibrary(parsed, downloadTarget = 'download', collection = '') {
    const cachedSourcePath = String(parsed?.capturedLocalPath || '');
    const promotedSourcePath = String(parsed?.promotedLocalPath || '');
    const sourcePath = [cachedSourcePath, promotedSourcePath].find((value) => value && fs.existsSync(value)) || '';
    if (!sourcePath || !fs.existsSync(sourcePath)) return { ok: false, reason: 'preview-cache-missing' };
    try {
      const directories = services.downloads.mediaDirectories();
      const favoriteDownload = downloadTarget === 'favorite';
      const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
      const receivedFilename = services.downloads.sanitizeDownloadFilename(
        parsed.capturedFilename || path.basename(sourcePath) || 'video.mp4',
        'video/mp4',
      );
      const extension = path.extname(receivedFilename) || path.extname(sourcePath) || '.mp4';
      const cleanTitle = sanitizeMediaVideoTitle(parsed.title, parsed.sourceUrl);
      const displayName = path.basename(String(cleanTitle || receivedFilename).trim(), path.extname(String(cleanTitle || receivedFilename).trim()));
      const filename = services.downloads.sanitizeDownloadFilename((displayName || 'video') + extension, 'video/mp4');
      const downloadPath = ensureMediaDestination(rootPath, 'video', String(collection || '').trim());
      if (promotedSourcePath && path.dirname(promotedSourcePath) === downloadPath) {
        return { ok: true, path: promotedSourcePath, previewFallback: true, completed: true, reusedLocal: true };
      }
      const destination = services.downloads.uniqueMediaDownloadPath(downloadPath, filename);
      const taskId = 'media-preview-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
      const sourceSize = Number(fs.statSync(sourcePath).size || 0);
      const progressTask = (percent, status = 'downloading') => ({
        id: taskId,
        name: filename,
        path: destination,
        location: favoriteDownload ? 'favorites' : 'downloads',
        status,
        receivedBytes: status === 'completed' ? sourceSize : Math.round(sourceSize * (percent / 100)),
        totalBytes: sourceSize,
        percent,
        updatedAt: Date.now(),
      });
      services.downloads.notifyMediaDownloadProgress(progressTask(8));
      if (sourcePath === cachedSourcePath) {
        await movePathAcrossVolumes(sourcePath, destination);
        parsed.capturedLocalPath = '';
      } else {
        await fs.promises.copyFile(sourcePath, destination, fs.constants.COPYFILE_EXCL);
      }
      parsed.promotedLocalPath = destination;
      parsed.previewUrl = pathToFileURL(destination).href;
      services.downloads.notifyMediaDownloadProgress(progressTask(92));
      await new Promise((resolve) => setTimeout(resolve, 240));
      const stat = fs.statSync(destination);
      const completedTask = {
        id: taskId,
        name: filename,
        path: destination,
        location: favoriteDownload ? 'favorites' : 'downloads',
        status: 'completed',
        receivedBytes: Number(stat.size || 0),
        totalBytes: Number(stat.size || 0),
        percent: 100,
        updatedAt: Date.now(),
      };
      services.downloads.rememberCompletedMediaDownload(completedTask);
      services.downloads.notifyMediaDownloadProgress(completedTask);
      services.downloads.notifyMediaDownloadsChanged({
        status: 'completed',
        path: destination,
        favorite: favoriteDownload,
        message: favoriteDownload ? '预览视频已保存到收藏目录' : '预览视频已保存到下载目录',
      });
      services.downloads.showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: favoriteDownload });
      services.provider.updatePublishedMediaPortalVideo(parsed);
      runtimeLog('promoted cached media preview to ' + destination);
      return { ok: true, path: destination, previewFallback: true, completed: true };
    } catch (error) {
      runtimeLog('promote media preview failed: ' + (error?.message || error));
      return { ok: false, reason: 'preview-promote-failed' };
    }
  }

  async function saveMediaPreviewCoverToLibrary(parsed, downloadTarget = 'download', collection = '') {
    let sourcePath = [parsed?.capturedLocalPath, parsed?.promotedLocalPath]
      .map((value) => String(value || ''))
      .find((value) => value && fs.existsSync(value));
    try {
      if (!sourcePath) {
        const sourceAction = (Array.isArray(parsed?.mediaActions) ? parsed.mediaActions : [])
          .find((action) => action?.kind === 'video' && action.href && services.transfer.isDirectMediaActionUrl(action.href));
        const view = services.browser.ensureMediaPortalView();
        if (!sourceAction || !view || view.webContents.isDestroyed()) {
          return { ok: false, code: 'cover-unavailable', reason: '当前结果无法生成封面图片' };
        }
        const extension = services.transfer.mediaExtensionForDownloadUrl(sourceAction.href, '.mp4');
        sourcePath = services.transfer.mediaPreviewCachePath(parsed.sourceUrl, extension);
        const saved = await services.transfer.streamMediaPortalUrlToFile(view.webContents, sourceAction.href, sourcePath, {
          referer: services.transfer.mediaDownloadReferer(sourceAction.href, parsed.portalUrl),
        });
        sourcePath = saved.path;
        parsed.capturedLocalPath = sourcePath;
        parsed.capturedFilename = path.basename(sourcePath);
      }
      const directories = services.downloads.mediaDirectories();
      const favoriteDownload = downloadTarget === 'favorite';
      const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
      const cleanTitle = sanitizeMediaVideoTitle(parsed.title, parsed.sourceUrl);
      const filename = services.downloads.sanitizeDownloadFilename(`${cleanTitle || '视频'}-封面.png`, 'image/png');
      const downloadPath = ensureMediaDestination(rootPath, 'image', String(collection || '').trim());
      const destination = services.downloads.uniqueMediaDownloadPath(downloadPath, filename);
      const taskId = `media-cover-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const cover = await writeVideoCover(sourcePath, destination, 1280);
      const completedTask = {
        id: taskId,
        name: filename,
        path: destination,
        location: favoriteDownload ? 'favorites' : 'downloads',
        status: 'completed',
        receivedBytes: cover.bytes,
        totalBytes: cover.bytes,
        percent: 100,
        updatedAt: Date.now(),
      };
      services.downloads.rememberCompletedMediaDownload(completedTask);
      services.downloads.notifyMediaDownloadProgress(completedTask);
      services.downloads.notifyMediaDownloadsChanged({
        status: 'completed',
        path: destination,
        favorite: favoriteDownload,
        message: favoriteDownload ? '封面图片已保存到收藏目录' : '封面图片已保存到下载目录',
      });
      services.downloads.showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: favoriteDownload });
      runtimeLog('generated cached media cover at ' + destination);
      return { ok: true, path: destination, generatedCover: true, completed: true };
    } catch (error) {
      runtimeLog('generate media preview cover failed: ' + (error?.message || error));
      return { ok: false, code: 'cover-unavailable', reason: '暂时无法从视频生成封面图片' };
    }
  }

  async function downloadParsedMediaVideo(downloadTarget = 'download', collection = '', selection = 0) {
    const parsed = services.provider.mediaPortalParsedVideo;
    if (!parsed?.downloadReady) return { ok: false, code: 'parse-required', reason: '请先完成视频解析' };
    const actionId = typeof selection === 'string' ? String(selection || '').trim() : '';
    const mediaActions = Array.isArray(parsed.mediaActions) ? parsed.mediaActions : [];
    const selectedAction = mediaActions.find((action) => action?.id === actionId) || null;
    const selectedKind = String(selectedAction?.kind || 'video');
    const qualityOptions = Array.isArray(parsed.qualityOptions) ? parsed.qualityOptions : [];
    const selectedQualityIndex = qualityOptions.length
      ? Math.max(0, Math.min(qualityOptions.length - 1, Math.floor(Number(selection) || 0)))
      : 0;
    const selectedQuality = qualityOptions[selectedQualityIndex] || null;
    const selectedQualityLabel = String(selectedAction?.label || selectedQuality?.label || parsed.qualityLabel || '最高可用画质').trim();
    const isDouyin = detectVideoProvider(parsed.sourceUrl)?.id === 'douyin';
    const pendingPreview = actionId !== 'backup' ? services.provider.mediaPortalPreviewPromises.get(parsed) : null;
    if (pendingPreview) {
      runtimeLog(`parsed media waiting for active preview cache action=${actionId || 'video'}`);
      await pendingPreview.catch(() => null);
      if (services.provider.mediaPortalParsedVideo !== parsed) return { ok: false, code: 'cancelled', reason: '解析结果已更新' };
    }
    runtimeLog(`parsed media selected action=${actionId || '-'} qualityIndex=${selectedQualityIndex} label=${selectedQualityLabel.slice(0, 120)}`);
    const reusableLocalPath = [parsed.capturedLocalPath, parsed.promotedLocalPath]
      .map((value) => String(value || ''))
      .find((value) => value && fs.existsSync(value));
    if ((!selectedAction || selectedKind === 'video') && actionId !== 'backup' && reusableLocalPath) {
      return promoteMediaPreviewToLibrary(parsed, downloadTarget, collection);
    }
    if (selectedAction?.id === 'backup' && !selectedAction.href && Number(selectedAction.candidateIndex ?? -1) < 0) {
      return { ok: false, code: 'manual-fallback', reason: '请在当前下载站手动选择备用下载', manual: true };
    }
    if (selectedKind === 'image') {
      return saveMediaPreviewCoverToLibrary(parsed, downloadTarget, collection);
    }
    if (selectedAction && selectedKind !== 'video' && !selectedAction.href && Number(selectedAction.candidateIndex ?? -1) < 0) {
      return { ok: false, code: 'media-action-unavailable', reason: `${selectedAction.label || '所选项目'}暂时不可下载` };
    }
    const view = services.browser.ensureMediaPortalView();
    if (!view || view.webContents.isDestroyed()) return { ok: false, code: 'load-error', reason: '下载页面无法启动' };
    const target = services.transfer.bindMediaDownloadTarget(view.webContents, {
      location: downloadTarget === 'favorite' ? 'favorite' : 'download',
      collection: String(collection || '').trim(),
      preferredName: sanitizeMediaVideoTitle(parsed.title || parsed.capturedFilename, parsed.sourceUrl),
      kindHint: selectedKind,
    });
    services.browser.cancelMediaPortalIdleDestroy();
    services.browser.keepMediaPortalWorkerVisible(view);
    services.browser.notifyMediaBrowserState({ opening: true, automationStage: 'video-download', autoActionMissing: false });
    services.provider.clearMediaPortalPreviewCapture();
    const requestId = services.provider.mediaPortalRequestId;
    const current = () => requestId === services.provider.mediaPortalRequestId
      && view === services.browser.mediaPortalView && !view.webContents.isDestroyed()
      && services.transfer.mediaPortalDownloadTargets.get(view.webContents) === target;
    const cancelled = { ok: false, code: 'cancelled', reason: '解析结果已更新' };
    function waitForDownloadStart(trigger, timeoutMs = 12000) {
      if (!current()) return Promise.resolve(cancelled);
      const { promise, resolve } = Promise.withResolvers();
      const active = () => current() && target.pendingStart === attempt;
      function finish(result) {
        if (target.pendingStart !== attempt) return;
        clearTimeout(timer);
        delete target.pendingStart;
        resolve(current() ? result : cancelled);
      }
      const attempt = { active, finish, cancel: () => finish(cancelled) };
      target.pendingStart = attempt;
      const timer = setTimeout(() => finish({ ok: false, reason: '当前画质没有启动下载' }), timeoutMs);
      Promise.resolve().then(() => active() ? trigger(active) : cancelled).then(result => {
        if (result?.ok === false) finish(result);
      }).catch(error => finish({ ok: false, reason: String(error?.message || '下载按钮暂时不可用') }));
      return promise;
    }
    function startUrl(url) {
      return waitForDownloadStart(async () => {
        if (url.startsWith('blob:')) {
          const triggered = await view.webContents.executeJavaScript(`(() => {
            const anchor = document.createElement('a');
            anchor.href = ${JSON.stringify(url)};
            anchor.download = ${JSON.stringify(String(parsed.capturedFilename || 'video.mp4'))};
            anchor.style.display = 'none';
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            return true;
          })()`, true);
          if (!triggered) return { ok: false, reason: '预览视频下载入口暂时不可用' };
        } else services.transfer.startCapturedMediaPortalDownload(view.webContents, url);
        return { ok: true };
      });
    }
    function directSource(action, quality, index, fallback) {
      if (action?.href && services.transfer.isDirectMediaActionUrl(action.href)) return action.href;
      if (isMediaUrl(quality?.href)) return quality.href;
      return index === 0 && isMediaUrl(fallback) ? fallback : '';
    }
    const directUrl = directSource(selectedAction, selectedQuality, selectedQualityIndex, parsed.qualityHref);
    const previewFallbackUrl = String(parsed.capturedDownloadUrl || (!parsed.downloadActionReady ? parsed.previewUrl : ''));
    try {
      let started = { ok: false, reason: '下载站没有返回可用文件' };
      if (directUrl) started = await startUrl(directUrl);
      if (!current()) return cancelled;
      const tryCandidates = async (candidateCount, firstPass = false, startIndex = selectedQualityIndex) => {
        let candidateResult = { ok: false, reason: '下载站没有返回可用文件' };
        const firstCandidateIndex = Math.max(0, Math.min(candidateCount - 1, Math.floor(Number(startIndex) || 0)));
        const limit = firstPass ? Math.min(candidateCount, firstCandidateIndex + 1) : candidateCount;
        for (let candidateIndex = firstCandidateIndex; candidateIndex < limit; candidateIndex += 1) {
          candidateResult = await waitForDownloadStart(async (active) => {
            services.provider.expectMediaPortalPopupDownload(view.webContents, 15000);
            const result = await view.webContents.executeJavaScript(buildPortalScript({
              mode: 'video-download',
              value: parsed.sourceUrl,
              timeoutMs: 10000,
              candidateIndex,
            }, scoreMediaDownloadQualityLabel), true);
            if (!active()) return cancelled;
            const href = services.provider.sanitizeRemoteMediaUrl(result?.href);
            runtimeLog(`parsed video candidate=${candidateIndex + 1}/${candidateCount} ok=${!!result?.ok} clicked=${!!result?.clicked} href=${href && isMediaUrl(href) ? 'media' : 'none'} label=${String(result?.label || '').slice(0, 160)}`);
            if (!result?.ok) return { ok: false, reason: String(result?.reason || '当前画质按钮暂时不可用') };
            if (result.nativeClickRequired) {
              await services.browser.dispatchTrustedMediaPortalDownloadClick(view, active);
              if (!active()) return cancelled;
            }
            if (href && services.transfer.isDirectMediaActionUrl(href)) {
              services.provider.mediaPortalExpectedPopupDownloads.delete(view.webContents);
              services.transfer.startCapturedMediaPortalDownload(view.webContents, href);
            } else if (href) {
              runtimeLog(`ignored non-media download candidate href=${href.slice(0, 260)}`);
            }
            return { ok: true };
          }, firstPass ? 8000 : (candidateIndex === firstCandidateIndex ? 12000 : 9000));
          if (candidateResult.ok || candidateResult.terminal || !current()) break;
        }
        return candidateResult;
      };
      const selectedCandidateIndex = Number.isInteger(selectedAction?.candidateIndex) && selectedAction.candidateIndex >= 0
        ? selectedAction.candidateIndex
        : selectedQualityIndex;
      if (!started.ok && !started.terminal && parsed.downloadActionReady) {
        const candidateCount = Math.max(1, Math.min(8, Number(parsed.candidateCount || 3)));
        started = await tryCandidates(candidateCount, true, selectedCandidateIndex);
      }
      if (!current()) return cancelled;
      if (!started.ok && !started.terminal && parsed.portalUrl && !isDouyin) {
        services.browser.notifyMediaBrowserState({ opening: true, automationStage: 'video-download-reparse', autoActionMissing: false });
        const replay = await reloadParsedVideoDownloadPage(view, parsed, current);
        if (!current()) return cancelled;
        if (replay.ok) {
          const replayActions = Array.isArray(replay.mediaActions) && replay.mediaActions.length
            ? replay.mediaActions
            : mediaActions;
          const replayAction = replayActions.find((action) => action?.id === actionId) || null;
          const replayQualityOptions = Array.isArray(replay.qualityOptions) && replay.qualityOptions.length
            ? replay.qualityOptions
            : qualityOptions;
          const replaySelectedIndex = replayQualityOptions.length
            ? Math.max(0, Math.min(replayQualityOptions.length - 1, selectedQualityIndex))
            : 0;
          const replaySelectedQuality = replayQualityOptions[replaySelectedIndex] || null;
          services.provider.mediaPortalParsedVideo = { ...parsed, ...replay, qualityOptions: replayQualityOptions, mediaActions: replayActions, requestId: parsed.requestId };
          const replayDirectUrl = directSource(replayAction, replaySelectedQuality, replaySelectedIndex, replay.qualityHref);
          if (replayDirectUrl) started = await startUrl(replayDirectUrl);
          if (!current()) return cancelled;
          const replayCandidateIndex = Number.isInteger(replayAction?.candidateIndex) && replayAction.candidateIndex >= 0
            ? replayAction.candidateIndex
            : replaySelectedIndex;
          if (!started.ok && !started.terminal && replay.downloadActionReady) started = await tryCandidates(replay.candidateCount, false, replayCandidateIndex);
        } else {
          started = { ok: false, code: replay.reason, reason: replay.reason };
        }
      }
      if (!current()) return cancelled;
      if (!started.ok && !started.terminal && selectedKind === 'video' && parsed.capturedLocalPath) {
        started = await promoteMediaPreviewToLibrary(parsed, downloadTarget, collection);
      }
      if (!started.ok && !started.terminal && selectedKind === 'video' && /^(?:https?:|blob:)/i.test(previewFallbackUrl)) {
        started = await startUrl(previewFallbackUrl);
      }
      if (!current()) return cancelled;
      if (!started.ok) {
        started.code = String(started.code || started.reason || 'download-timeout');
        if (!started.terminal) started.reason = '所选下载项目未能启动下载';
      }
      services.browser.notifyMediaBrowserState({
        opening: false,
        autoDownloadStarted: !!started.ok,
        autoActionMissing: !started.ok,
        automationStage: 'video-download',
        failureReason: started.ok ? '' : String(started.code || 'download-timeout'),
        qualityLabel: selectedQualityLabel,
      });
      if (!started.ok) {
        services.browser.hideMediaPortalView(view);
        services.browser.scheduleMediaPortalIdleDestroy();
      }
      return started.ok ? started : { ...started, ok: false };
    } catch (error) {
      if (!current()) return cancelled;
      runtimeLog(`parsed video download failed: ${error?.message || error}`);
      services.browser.notifyMediaBrowserState({ opening: false, autoActionMissing: true });
      services.browser.scheduleMediaPortalIdleDestroy();
      return { ok: false, code: 'automation-error', reason: '下载按钮暂时不可用' };
    }
  }

  return {
    prepareMediaPortalVideoPreview, prepareAlternateMediaPortalPreview,
    downloadParsedMediaVideo,
  };
};
