'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { app } = require('electron');
const { publishMediaFile, temporaryMediaPath } = require('../media-publish');
const { isMusicSearchDocument } = require('../music-page');
const { pathToFileURL } = require('url');
const {
  bilibiliProgressiveApiUrl, bilibiliViewApiUrl, ensureMediaDestination, mediaKindForPath,
} = require('../media-library');
const { isMediaUrl } = require('../media-portal-automation');
const { createMediaDownloadControl, isMediaDownloadCancelled } = require('../media-download-control');
const { isGequbaoMusicUrl } = require('../music-lyrics');
const { runtimeLog } = require('./platform');

module.exports = function createTransfer(services) {
  let activeMediaPortalDownloads = 0;
  const configuredMediaDownloadSessions = new WeakSet();
  const mediaPortalDownloadTargets = new WeakMap();

  const MEDIA_PREVIEW_CACHE_DIRECTORY = 'media-preview-cache';
  const MEDIA_PREVIEW_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  // Preview uses the same full media source as the eventual download. A zero limit
  // avoids silently selecting a lower-quality substitute or rejecting a valid source.
  const MEDIA_PREVIEW_MAX_BYTES = 0;
  const MEDIA_PREVIEW_START_TIMEOUT_MS = 25 * 1000;
  const MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

  function mediaPreviewCacheDirectory() {
    return path.join(app.getPath('userData'), MEDIA_PREVIEW_CACHE_DIRECTORY);
  }

  function mediaPreviewCacheKey(sourceUrl) {
    return crypto.createHash('sha256').update(String(sourceUrl || '')).digest('hex').slice(0, 32);
  }

  function mediaPreviewCachePath(sourceUrl, extension = '.mp4') {
    const safeExtension = /^\.[a-z0-9]{2,5}$/i.test(String(extension || '')) ? String(extension).toLowerCase() : '.mp4';
    return path.join(mediaPreviewCacheDirectory(), `${mediaPreviewCacheKey(sourceUrl)}-${crypto.randomUUID()}${safeExtension}`);
  }

  function cleanupMediaPreviewCache(now = Date.now()) {
    const directory = mediaPreviewCacheDirectory();
    let entries = [];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const filePath = path.join(directory, entry.name);
      try {
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs >= MEDIA_PREVIEW_MAX_AGE_MS) fs.unlinkSync(filePath);
      } catch {}
    }
  }

  function findMediaPreviewCache(sourceUrl) {
    cleanupMediaPreviewCache();
    const directory = mediaPreviewCacheDirectory();
    const prefix = mediaPreviewCacheKey(sourceUrl);
    let entries = [];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return null; }
    for (const entry of entries) {
      const ext = path.extname(entry.name);
      const stem = path.basename(entry.name, ext);
      if (!entry.isFile() || mediaKindForPath(entry.name) !== 'video'
          || (stem !== prefix && !new RegExp('^' + prefix + '-[a-f0-9-]{36}$').test(stem))) continue;
      const filePath = path.join(directory, entry.name);
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile() && stat.size > 0 && Date.now() - stat.mtimeMs < MEDIA_PREVIEW_MAX_AGE_MS) {
          return { url: pathToFileURL(filePath).href, localPath: filePath, filename: entry.name, embedded: false, temporary: true, cached: true };
        }
      } catch {}
    }
    return null;
  }

  function mediaKindForDownloadUrl(value) {
    try {
      const pathname = new URL(String(value || '')).pathname;
      if (/\.m4s$/i.test(pathname)) return 'video';
      return mediaKindForPath(pathname);
    } catch {
      return '';
    }
  }

  function looksLikeTextualMediaPayload(value) {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || '');
    if (!buffer.length) return false;
    const sample = buffer.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    return /^(?:<!doctype\s+html|<html(?:\s|>)|<head(?:\s|>)|<body(?:\s|>)|<\?xml|\{\s*["']|\[\s*\{)/i.test(sample);
  }

  function isUsableMediaResponseChunk(value, contentType = '') {
    const type = String(contentType || '').toLowerCase();
    if (/^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(type)) return false;
    return !looksLikeTextualMediaPayload(value);
  }

  // Ordinary download links can have an opaque path and carry the MP3 filename
  // only in Content-Disposition. Treat it as a type hint, never as a save path.
  function hasMp3DownloadName(contentType, disposition, kindHint) {
    if (kindHint !== 'audio' || !/^(?:application\/octet-stream(?:\s*;|$)|$)/i.test(contentType)) return false;
    return /(?:^|;)\s*filename\*?\s*=\s*(?:"[^"]+\.mp3"|[^;"]+\.mp3)\s*(?:;|$)/i.test(disposition || '');
  }

  function isDirectMediaActionUrl(value) {
    const url = services.provider.sanitizeRemoteMediaUrl(value);
    if (!url) return false;
    if (isMediaUrl(url)) return true;
    try {
      return !!mediaKindForPath(new URL(url).pathname);
    } catch {
      return false;
    }
  }

  function mediaExtensionForDownloadUrl(value, fallback = '.mp4') {
    try {
      const extension = path.extname(new URL(String(value || '')).pathname).toLowerCase();
      return extension === '.m4s' ? '.mp4' : (extension || fallback);
    } catch {
      return fallback;
    }
  }

  function mediaDownloadReferer(value, fallback = '') {
    try {
      const parsed = new URL(String(value || ''));
      const pathname = parsed.pathname;
      if (/(?:^|\.)xhscdn\.com$/i.test(parsed.hostname)) return 'https://www.xiaohongshu.com/';
      if (/(?:^|\.)(?:douyinvod\.com|bytev\.com|douyinpic\.com|snssdk\.com|zjcdn\.com)$/i.test(parsed.hostname)) return 'https://www.douyin.com/';
      if (/\/upgcxcode\//i.test(pathname)) return 'https://www.bilibili.com/';
    } catch {}
    return String(fallback || '').trim();
  }

  function bindMediaDownloadTarget(webContents, target) {
    mediaPortalDownloadTargets.get(webContents)?.pendingStart?.cancel();
    mediaPortalDownloadTargets.set(webContents, target);
    return target;
  }

  // Only a transfer with an accepted file type and a writable destination
  // counts as started. A session-wide will-download event alone is insufficient.
  function markMediaPortalTransferStarted(webContents, target, filename) {
    if (target !== mediaPortalDownloadTargets.get(webContents)) return;
    target.pendingStart?.finish({ ok: true, filename });
    services.provider.markMediaPortalDownloadStarted(webContents);
  }

  function removePartialMediaFile(filePath, attempts = 5) {
    const target = String(filePath || '');
    if (!target) return;
    const remove = (remaining) => {
      try {
        fs.rmSync(target, { force: true });
      } catch {
        if (remaining <= 0) return;
        const timer = setTimeout(() => remove(remaining - 1), 80);
        timer.unref?.();
      }
    };
    remove(Math.max(0, Number(attempts) || 0));
  }

  function mediaPreviewLimitError(maxBytes, actualBytes = 0) {
    const error = new Error(`media preview exceeds ${Math.max(0, Number(maxBytes || 0))} bytes`);
    error.code = 'MEDIA_PREVIEW_TOO_LARGE';
    error.actualBytes = Math.max(0, Number(actualBytes || 0));
    return error;
  }

  async function fetchNodeMedia(url, headers, signal) {
    for (let redirects = 0; redirects <= 8; redirects++) {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw Error('unsupported media protocol');
      const transport = parsed.protocol === 'https:' ? https : http;
      const body = await new Promise((resolve, reject) => {
        transport.get(parsed, { headers, signal }, resolve).once('error', reject);
      });
      const status = body.statusCode;
      if (status >= 300 && status < 400 && body.headers.location) {
        body.destroy();
        url = new URL(body.headers.location, url).href;
        continue;
      }
      return { status, ok: status >= 200 && status < 300, url, body,
        headers: { get: key => body.headers[key] } };
    }
    throw Error('too many media redirects');
  }

  // A response can split an HTML error or a byte-order mark across packets.
  // Do not announce a transfer until a small complete header is available.
  function validateMediaHeader(bytes, contentType) {
    if (!bytes.length || !isUsableMediaResponseChunk(bytes, contentType)) {
      throw new Error('unexpected media response ' + (contentType || 'textual payload'));
    }
  }

  async function writeMediaResponse(response, url, destination, options, signal, resetDeadline) {
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const resolvedUrl = String(response.url || url);
    const hintedKind = ['video', 'audio', 'image'].includes(options.kindHint) ? options.kindHint : '';
    const textualResponse = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(contentType);
    const kind = textualResponse ? '' : (mediaKindForDownloadUrl(resolvedUrl) || mediaKindForDownloadUrl(url)
      || /^(video|audio|image)\//.exec(contentType)?.[1]
      || (hasMp3DownloadName(contentType, response.headers.get('content-disposition'), hintedKind) ? 'audio' : '')
      || (hintedKind && isMediaUrl(resolvedUrl) ? hintedKind : ''));
    if (!response.ok) throw Error('HTTP ' + response.status);
    if (!kind || !response.body) throw Error('unexpected media response ' + contentType);
    const encoding = String(response.headers.get('content-encoding') || '').toLowerCase();
    const length = Number(response.headers.get('content-length'));
    const identity = !encoding || encoding === 'identity';
    const totalBytes = identity && Number.isSafeInteger(length) && length > 0 ? length : 0;
    if (response.status === 206) {
      const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
      if (!range || +range[1] + 1 !== +range[2] || totalBytes !== +range[2]) throw Error('incomplete media range');
    }
    const maxBytes = Math.max(0, Number(options.maxBytes || 0));
    if (maxBytes && totalBytes > maxBytes) throw mediaPreviewLimitError(maxBytes, totalBytes);
    const temporary = temporaryMediaPath(destination);
    const header = Buffer.allocUnsafe(512);
    let file, owned = false, receivedBytes = 0, started = false;
    const start = () => {
      validateMediaHeader(header.subarray(0, Math.min(receivedBytes, header.length)), contentType);
      options.onStarted?.({ contentType, kind, resolvedUrl, totalBytes });
      started = true;
    };
    try {
      await fs.promises.mkdir(path.dirname(destination), { recursive: true });
      file = await fs.promises.open(temporary, 'wx');
      owned = true;
      for await (const chunk of response.body) {
        resetDeadline();
        await options.control?.waitIfPaused();
        signal.throwIfAborted();
        if (!chunk.byteLength) continue;
        if (receivedBytes < header.length) header.set(chunk.subarray(0, header.length - receivedBytes), receivedBytes);
        receivedBytes += chunk.byteLength;
        if (maxBytes && receivedBytes > maxBytes) throw mediaPreviewLimitError(maxBytes, receivedBytes);
        if (!started && receivedBytes >= header.length) start();
        await file.writeFile(chunk);
        if (started) options.onProgress?.({ receivedBytes, totalBytes });
      }
      if (!receivedBytes || (totalBytes && totalBytes !== receivedBytes)) throw Error('incomplete media response');
      if (!started) {
        start();
        options.onProgress?.({ receivedBytes, totalBytes });
      }
      await file.close();
      file = null;
      await options.control?.waitIfPaused();
      signal.throwIfAborted();
      options.onPublishing?.();
      const published = await publishMediaFile(temporary, destination, signal);
      return { ok: true, path: published, contentType, kind, resolvedUrl, receivedBytes, totalBytes: totalBytes || receivedBytes };
    } finally {
      await file?.close().catch(() => {});
      if (owned) removePartialMediaFile(temporary);
    }
  }

  async function streamMediaPortalUrlToFile(webContents, url, destination, options = {}) {
    const referer = mediaDownloadReferer(url, options.referer);
    const userAgent = String(webContents?.getUserAgent?.() || '').trim() || 'Mozilla/5.0 XuanNian/' + app.getVersion();
    const headers = {
      Accept: 'video/mp4,video/*;q=0.9,audio/*;q=0.8,application/octet-stream;q=0.7,*/*;q=0.5',
      'User-Agent': userAgent,
    };
    if (referer) headers.Referer = referer;
    const control = options.control;
    for (const native of [false, true]) {
      const controller = new AbortController();
      const { signal } = controller;
      const detach = control?.attachAbort(() => controller.abort());
      let deadline, lifetime, response, publishing = false;
      const resetDeadline = () => {
        clearTimeout(deadline);
        if (!control?.paused && !publishing) deadline = setTimeout(() => controller.abort(), response ? 30000 : 25000);
      };
      const stopWatching = control?.subscribe(resetDeadline);
      try {
        control?.throwIfCancelled();
        resetDeadline();
        if (!control) lifetime = setTimeout(() => controller.abort(), Math.max(30000, Number(options.timeoutMs || MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS)));
        response = native ? await fetchNodeMedia(url, headers, signal)
          : await webContents.session.fetch(url, { method: 'GET', headers, redirect: 'follow', signal });
        resetDeadline();
        return await writeMediaResponse(response, url, destination, {
          ...options,
          onPublishing() {
            publishing = true;
            clearTimeout(deadline);
            clearTimeout(lifetime);
            options.onPublishing?.();
          },
        }, signal, resetDeadline);
      } catch (error) {
        controller.abort();
        response?.body?.destroy?.();
        await response?.body?.cancel?.().catch(() => {});
        control?.throwIfCancelled();
        const diskFailure = ['EEXIST','ENOENT','EACCES','EPERM','ENOSPC','EROFS','EIO','ENOTDIR','EMFILE','EDQUOT'].includes(error.code);
        if (native || publishing || diskFailure || error.code === 'MEDIA_PREVIEW_TOO_LARGE' || isMediaDownloadCancelled(error, control)) throw error;
        runtimeLog('Electron media stream failed, retrying with Node HTTP: ' + error.message);
      } finally {
        clearTimeout(deadline);
        clearTimeout(lifetime);
        stopWatching?.();
        detach?.();
      }
    }
  }

  function emitPreviewProgress(captureState, receivedBytes, totalBytes) {
    const filePercent = totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((receivedBytes / totalBytes) * 100))) : 0;
    captureState.state.previewDownloadPercent = filePercent;
    services.provider.emitMediaPortalProgress(captureState.state, {
      percent: Math.min(99, 94 + Math.round(filePercent * 0.05)),
      message: totalBytes > 0 ? `正在下载临时预览 ${filePercent}%` : '正在下载临时预览',
    });
  }

  async function finishNativeTransfer(temporary, destination, bytes, contentType) {
    // DownloadItem is no longer usable once its 'done' listener returns.
    // Validate the completed private file before allowing it into the library.
    const file = await fs.promises.open(temporary, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || (bytes > 0 && stat.size !== bytes)) throw Error('incomplete media download');
      const header = Buffer.allocUnsafe(512);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      validateMediaHeader(header.subarray(0, bytesRead), contentType);
    } finally { await file.close(); }
    return publishMediaFile(temporary, destination);
  }

  function completeDownload(task) {
    const favorite = task.location === 'favorites';
    services.downloads.rememberCompletedMediaDownload(task);
    services.downloads.notifyMediaDownloadProgress(task);
    services.downloads.notifyMediaDownloadsChanged({ status: 'completed', path: task.path, favorite, message: favorite ? '媒体已下载到收藏目录' : '媒体已下载' });
    services.downloads.showMediaDownloadNotification({ status: 'completed', name: task.name, filePath: task.path, favorite });
  }

  async function startDirectMediaPortalPreview(webContents, url, referer) {
    const captureState = services.provider.mediaPortalPreviewCapture;
    if (!captureState || captureState.webContents !== webContents) return { ok: false, started: false };
    let started = false;
    let destination = '';
    try {
      const urlExtension = path.extname(new URL(String(url)).pathname);
      const extension = mediaKindForPath(`preview${urlExtension}`) === 'video' ? urlExtension : '.mp4';
      destination = mediaPreviewCachePath(captureState.sourceUrl, extension);
      const result = await streamMediaPortalUrlToFile(webContents, url, destination, {
        referer,
        control: captureState.control,
        kindHint: 'video',
        maxBytes: MEDIA_PREVIEW_MAX_BYTES,
        onStarted: ({ totalBytes }) => {
          started = true;
          captureState.started = true;
          clearTimeout(captureState.startTimeout);
          runtimeLog(`direct media preview response started bytes=${totalBytes || 0}`);
        },
        onProgress: ({ receivedBytes, totalBytes }) => {
          if (services.provider.mediaPortalPreviewCapture !== captureState) return;
          emitPreviewProgress(captureState, receivedBytes, totalBytes);
        },
      });
      destination = result.path;
      if (services.provider.mediaPortalPreviewCapture === captureState) {
        services.provider.clearMediaPortalPreviewCapture({
          url: pathToFileURL(destination).href,
          localPath: destination,
          filename: path.basename(destination),
          mimeType: result.contentType,
          embedded: false,
          temporary: true,
        });
      }
      runtimeLog(`direct media preview completed bytes=${result.receivedBytes}`);
      return { ok: true, started: true };
    } catch (error) {
      runtimeLog(`direct media preview failed started=${started}: ${error?.message || error}`);
      if (services.provider.mediaPortalPreviewCapture === captureState) services.provider.clearMediaPortalPreviewCapture(null);
      return { ok: false, started: started || error?.code === 'MEDIA_PREVIEW_TOO_LARGE' };
    }
  }

  function reportFolderFailure(webContents, target, error) {
    const message = '下载目录无法写入，请在设置中更换目录';
    target.pendingStart?.finish({ ok: false, terminal: true, code: 'download-folder-unavailable', reason: message });
    runtimeLog('media download save path failed: ' + error.message);
    const active = services.provider.mediaPortalInputState;
    if (mediaPortalDownloadTargets.get(webContents) === target && target.taskId) {
      if (isGequbaoMusicUrl(target.url) && active?.automationMode === 'music-download') {
        void services.provider.completeMediaPortalAutomation(active, { ok: false, reason: 'download-folder-unavailable' });
      } else services.downloads.failMediaPortalPendingTask(webContents);
    }
    services.downloads.notifyMediaDownloadsChanged({ status: 'error', message });
    return { ok: false, started: false, terminal: true, reason: message };
  }

  async function startDirectTrackedMediaDownload(webContents, url, referer, attempt) {
    const target = mediaPortalDownloadTargets.get(webContents) || {};
    const favoriteDownload = target.location === 'favorite';
    const kindHint = ['video', 'audio', 'image'].includes(String(target.kindHint || '')) ? String(target.kindHint) : '';
    let extension = kindHint === 'image' ? '.jpg' : (kindHint === 'audio' ? '.mp3' : '.mp4');
    let sourceName = 'video.mp4';
    try {
      const pathname = decodeURIComponent(new URL(String(url)).pathname);
      const candidateExtension = path.extname(pathname);
      if (mediaKindForPath(`media${candidateExtension}`)) extension = candidateExtension;
      sourceName = path.basename(pathname) || `video${extension}`;
    } catch {}
    const preferredName = String(target.preferredName || '').trim();
    let filename = services.downloads.sanitizeDownloadFilename(preferredName
      ? `${path.basename(preferredName, path.extname(preferredName))}${extension}`
      : (mediaKindForPath(sourceName) ? sourceName : `${path.basename(sourceName, path.extname(sourceName))}${extension}`));
    const kind = mediaKindForPath(filename) || kindHint || 'video';
    let destination;
    try {
      const directories = services.downloads.mediaDirectories();
      const root = favoriteDownload ? directories.favoritePath : directories.downloadPath;
      const folder = ensureMediaDestination(root, kind, target.collection || '');
      destination = services.downloads.uniqueMediaDownloadPath(folder, filename);
    } catch (error) { return reportFolderFailure(webContents, target, error); }
    const taskId = String(target.taskId || '').trim()
      || `media-direct-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    let started = false;
    let receivedBytes = 0;
    let totalBytes = 0;
    let lastProgressAt = 0;
    const control = createMediaDownloadControl();
    const progressPayload = (status) => ({
      id: taskId,
      name: filename,
      path: destination,
      location: favoriteDownload ? 'favorites' : 'downloads',
      status,
      receivedBytes,
      totalBytes,
      percent: totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((receivedBytes / totalBytes) * 100))) : 0,
      updatedAt: Date.now(),
    });
    const handle = {
      destination,
      pause() {
        const ok = control.pause();
        if (ok && started && !services.downloads.dismissedMediaDownloadTaskIds.has(taskId)) services.downloads.notifyMediaDownloadProgress(progressPayload('paused'));
        return ok;
      },
      resume() {
        const ok = control.resume();
        if (ok && started && !services.downloads.dismissedMediaDownloadTaskIds.has(taskId)) services.downloads.notifyMediaDownloadProgress(progressPayload('downloading'));
        return ok;
      },
      cancel: () => control.cancel(),
      isPaused: () => control.paused,
    };
    services.downloads.activeMediaDownloadItems.set(taskId, handle);
    try {
      const result = await streamMediaPortalUrlToFile(webContents, url, destination, {
        referer,
        control,
        kindHint,
        onPublishing: () => { handle.finishing = true; },
        onStarted: (details) => {
          if (attempt && !attempt.active()) {
            control.cancel();
            control.throwIfCancelled();
          }
          if (isGequbaoMusicUrl(target.url) && (details.kind !== 'audio' || /^(?:image|video)\//i.test(details.contentType))) {
            throw new Error('music source did not return audio');
          }
          if (isGequbaoMusicUrl(target.url) && !started && (!target.taskId || mediaPortalDownloadTargets.get(webContents) !== target || webContents.musicDownloadExpired)) {
            control.cancel();
            control.throwIfCancelled();
          }
          if (started) return;
          started = true;
          if (target.taskId === taskId) target.taskId = '';
          totalBytes = Number(details.totalBytes || 0);
          activeMediaPortalDownloads += 1;
          services.browser.cancelMediaPortalIdleDestroy();
          markMediaPortalTransferStarted(webContents, target, filename);
          services.downloads.notifyMediaDownloadProgress(progressPayload('downloading'));
          runtimeLog(`direct tracked media response started bytes=${totalBytes}`);
        },
        onProgress: (progress) => {
          receivedBytes = Number(progress.receivedBytes || 0);
          totalBytes = Number(progress.totalBytes || totalBytes || 0);
          const now = Date.now();
          if (now - lastProgressAt < 120) return;
          lastProgressAt = now;
          if (!services.downloads.dismissedMediaDownloadTaskIds.has(taskId)) services.downloads.notifyMediaDownloadProgress(progressPayload(control.paused ? 'paused' : 'downloading'));
        },
      });
      destination = result.path;
      filename = path.basename(destination);
      receivedBytes = Number(result.receivedBytes || receivedBytes || 0);
      totalBytes = Number(result.totalBytes || receivedBytes || 0);
      completeDownload(progressPayload('completed'));
      runtimeLog(`direct tracked media completed bytes=${receivedBytes} path=${destination}`);
      return { ok: true, started: true, path: destination };
    } catch (error) {
      const dismissed = services.downloads.dismissedMediaDownloadTaskIds.delete(taskId);
      if (dismissed || isMediaDownloadCancelled(error, control)) {
        runtimeLog(`direct tracked media download cancelled task=${taskId}`);
        return { ok: false, started, cancelled: true };
      }
      runtimeLog(`direct tracked media failed started=${started}: ${error?.message || error}`);
      if (started) {
        services.downloads.notifyMediaDownloadProgress(progressPayload('error'));
        services.downloads.notifyMediaDownloadsChanged({ status: 'error', message: '下载连接中断，请重新尝试' });
        services.downloads.showMediaDownloadNotification({ status: 'error', name: filename });
      }
      return { ok: false, started };
    } finally {
      if (services.downloads.activeMediaDownloadItems.get(taskId) === handle) {
        services.downloads.activeMediaDownloadItems.delete(taskId);
        services.downloads.dismissedMediaDownloadTaskIds.delete(taskId);
      }
      if (started) activeMediaPortalDownloads = Math.max(0, activeMediaPortalDownloads - 1);
      if (!activeMediaPortalDownloads && !services.provider.mediaPortalInputState) services.browser.scheduleMediaPortalIdleDestroy();
    }
  }

  function startCapturedMediaPortalDownload(webContents, url) {
    if (webContents.isDestroyed() || webContents.musicDownloadExpired) return null;
    const boundTarget = mediaPortalDownloadTargets.get(webContents);
    const attempt = boundTarget?.pendingStart;
    const target = boundTarget || {};
    const musicDownload = isGequbaoMusicUrl(target.url);
    if (musicDownload && (!target.taskId || target.connecting)) return null;
    const safeUrl = services.provider.sanitizeRemoteMediaUrl(url);
    if (musicDownload && services.provider.mediaPortalInputState?.expectedMusicDownloadUrl && !services.provider.isExpectedMusicDownload(webContents, safeUrl)) return null;
    if (!isDirectMediaActionUrl(safeUrl) && !services.provider.isExpectedMusicDownload(webContents, safeUrl)) {
      runtimeLog(`ignored non-media portal download source=${String(url || '').slice(0, 260)}`);
      return null;
    }
    const portalReferer = webContents.getURL();
    if (musicDownload) {
      target.connecting = true;
      // The provider's confirmed URL works with Chromium's download manager.
      // will-download owns the task and reports when the real transfer starts.
      try { webContents.downloadURL(safeUrl); } catch {
        if (services.provider.mediaPortalInputState?.automationMode === 'music-download' && mediaPortalDownloadTargets.get(webContents) === target) {
          void services.provider.completeMediaPortalAutomation(services.provider.mediaPortalInputState, { ok: false, reason: 'download-connection-failed' });
        }
      }
      return null;
    }
    const previewCapture = services.provider.mediaPortalPreviewCapture?.webContents === webContents
      ? services.provider.mediaPortalPreviewCapture : null;
    const ownsTarget = () => !webContents.isDestroyed() && (!attempt || attempt.active()) && (previewCapture
      ? services.provider.mediaPortalPreviewCapture === previewCapture
      : (!services.provider.mediaPortalPreviewCapture && mediaPortalDownloadTargets.get(webContents) === boundTarget));
    const sourceUrl = previewCapture
      ? String(previewCapture.sourceUrl || '')
      : String(services.provider.mediaPortalParsedVideo?.sourceUrl || '');
    const direct = (async () => {
      let resolvedUrl = safeUrl;
      if (/\.m4s(?:[?#]|$)/i.test(resolvedUrl) && (bilibiliViewApiUrl(sourceUrl) || bilibiliProgressiveApiUrl(sourceUrl))) {
        const playableUrl = await services.provider.resolveBilibiliProgressiveDownload(webContents, sourceUrl);
        if (playableUrl) resolvedUrl = playableUrl;
      }
      if (!ownsTarget()) return { ok: false, cancelled: true };
      const referer = mediaDownloadReferer(resolvedUrl, portalReferer);
      return previewCapture
        ? startDirectMediaPortalPreview(webContents, resolvedUrl, referer)
        : startDirectTrackedMediaDownload(webContents, resolvedUrl, referer, attempt);
    })();
    direct.then((result) => {
      if (result?.started || result?.terminal || result?.cancelled || !ownsTarget()) return;
      if (previewCapture) {
        runtimeLog('direct media preview request did not start; preview remains unavailable');
        services.provider.clearMediaPortalPreviewCapture(null);
        return;
      }
      runtimeLog('direct media request did not start; falling back to header-free Electron downloadURL');
      try { webContents.downloadURL(safeUrl); } catch {}
    }).catch((error) => {
      runtimeLog(`captured media download failed: ${error?.message || error}`);
    });
    return direct;
  }

  function configureMediaDownloadSession(electronSession) {
    if (!electronSession || configuredMediaDownloadSessions.has(electronSession)) return;
    configuredMediaDownloadSessions.add(electronSession);
    const canUsePortalPermission = (webContents, permission) => (
      permission === 'fullscreen'
      && services.browser.mediaPortalPresentationMode === 'preview'
      && webContents === services.browser.mediaPortalView?.webContents
    );
    electronSession.setPermissionCheckHandler((webContents, permission) => canUsePortalPermission(webContents, permission));
    electronSession.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(canUsePortalPermission(webContents, permission));
    });
    electronSession.on('will-download', (event, item, webContents) => {
      if (!webContents || webContents.musicDownloadExpired) { item.cancel(); return; }
      if (services.provider.mediaPortalPreviewCapture?.webContents === webContents) {
        const captureState = services.provider.mediaPortalPreviewCapture;
        const filename = services.downloads.sanitizeDownloadFilename(item.getFilename(), item.getMimeType());
        const mimeType = String(item.getMimeType() || '');
        const filenameKind = mediaKindForPath(filename);
        const urlKind = mediaKindForDownloadUrl(item.getURL());
        const textualMime = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(mimeType);
        const kind = textualMime ? '' : (filenameKind || urlKind || (/^video\//i.test(mimeType) ? 'video' : ''));
        if (kind !== 'video') {
          event.preventDefault();
          services.provider.clearMediaPortalPreviewCapture(null);
          return;
        }
        captureState.started = true;
        clearTimeout(captureState.startTimeout);
        const extension = filenameKind === 'video'
          ? path.extname(filename)
          : (urlKind === 'video' ? mediaExtensionForDownloadUrl(item.getURL()) : '.mp4');
        const destination = mediaPreviewCachePath(captureState.sourceUrl, extension);
        const temporary = temporaryMediaPath(destination);
        const initialBytes = Math.max(0, Number(item.getTotalBytes() || 0));
        if (MEDIA_PREVIEW_MAX_BYTES && initialBytes > MEDIA_PREVIEW_MAX_BYTES) {
          event.preventDefault();
          runtimeLog(`media preview download skipped bytes=${initialBytes} limit=${MEDIA_PREVIEW_MAX_BYTES}`);
          services.provider.clearMediaPortalPreviewCapture(null);
          return;
        }
        try {
          fs.mkdirSync(path.dirname(destination), { recursive: true });
          item.setSavePath(temporary);
        } catch (error) {
          runtimeLog('media preview cache path failed: ' + (error?.message || error));
          event.preventDefault();
          services.provider.clearMediaPortalPreviewCapture(null);
          return;
        }
        captureState.item = item;
        const updatePreviewProgress = () => {
          if (services.provider.mediaPortalPreviewCapture !== captureState) return;
          const receivedBytes = Math.max(0, Number(item.getReceivedBytes() || 0));
          const totalBytes = Math.max(0, Number(item.getTotalBytes() || 0));
          if (MEDIA_PREVIEW_MAX_BYTES && (receivedBytes > MEDIA_PREVIEW_MAX_BYTES || totalBytes > MEDIA_PREVIEW_MAX_BYTES)) {
            runtimeLog(`media preview download cancelled bytes=${Math.max(receivedBytes, totalBytes)} limit=${MEDIA_PREVIEW_MAX_BYTES}`);
            services.provider.clearMediaPortalPreviewCapture(null);
            return;
          }
          emitPreviewProgress(captureState, receivedBytes, totalBytes);
        };
        item.on('updated', updatePreviewProgress);
        item.once('done', async (_doneEvent, downloadState) => {
          const current = () => services.provider.mediaPortalPreviewCapture === captureState;
          try {
            if (!current()) return;
            if (downloadState !== 'completed') return services.provider.clearMediaPortalPreviewCapture(null);
            const saved = await finishNativeTransfer(temporary, destination, item.getReceivedBytes(), mimeType);
            if (current()) services.provider.clearMediaPortalPreviewCapture({
              url: pathToFileURL(saved).href, localPath: saved, filename, mimeType, embedded: false, temporary: true,
            });
          } catch (error) {
            runtimeLog('media preview was not completed: ' + error.message);
            if (current()) services.provider.clearMediaPortalPreviewCapture(null);
          } finally { removePartialMediaFile(temporary); }
        });
        return;
      }
      const target = mediaPortalDownloadTargets.get(webContents) || {};
      const favoriteDownload = target.location === 'favorite';
      const receivedFilename = services.downloads.sanitizeDownloadFilename(item.getFilename(), item.getMimeType());
      const mimeType = String(item.getMimeType() || '');
      const filenameKind = mediaKindForPath(receivedFilename);
      const urlKind = mediaKindForDownloadUrl(item.getURL());
      const textualMime = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(mimeType);
      const kind = textualMime ? '' : (filenameKind || urlKind
        || (/^video\//i.test(mimeType) ? 'video' : (/^audio\//i.test(mimeType) ? 'audio' : (/^image\//i.test(mimeType) ? 'image' : ''))));
      if (!kind || (isGequbaoMusicUrl(target.url) && (kind !== 'audio' || /^(?:image|video)\//i.test(mimeType) || !target.taskId))) {
        // The ordinary quality card initially downloads its own HTML (#) while
        // the provider is still preparing the actual audio URL.
        const placeholder = services.provider.mediaPortalInputState?.automationMode === 'music-download' && target.taskId
          && isGequbaoMusicUrl(target.url) && /^text\/html\b/i.test(mimeType) && isMusicSearchDocument(item.getURL(), target.url);
        item.cancel();
        if (placeholder) return;
        if (isGequbaoMusicUrl(target.url) && target.taskId && services.provider.mediaPortalInputState?.automationMode === 'music-download') {
          void services.provider.completeMediaPortalAutomation(services.provider.mediaPortalInputState, { ok: false, reason: 'download-connection-failed' });
        }
        services.downloads.notifyMediaDownloadsChanged({ status: 'blocked', message: '已拦截非媒体文件下载' });
        return;
      }
      let filename = receivedFilename;
      if (String(target.preferredName || '').trim()) {
        const extension = filenameKind === kind
          ? path.extname(receivedFilename)
          : (urlKind === kind ? mediaExtensionForDownloadUrl(item.getURL(), kind === 'audio' ? '.mp3' : (kind === 'image' ? '.jpg' : '.mp4')) : (kind === 'audio' ? '.mp3' : (kind === 'image' ? '.jpg' : '.mp4')));
        const displayName = path.basename(String(target.preferredName).trim(), path.extname(String(target.preferredName).trim()));
        filename = services.downloads.sanitizeDownloadFilename(`${displayName}${extension}`, item.getMimeType());
      } else if (!filenameKind) {
        const extension = kind === 'audio' ? '.mp3' : (kind === 'image' ? '.jpg' : '.mp4');
        filename = services.downloads.sanitizeDownloadFilename(path.basename(receivedFilename, path.extname(receivedFilename)) + extension, item.getMimeType());
      }
      let destination, temporary;
      try {
        const directories = services.downloads.mediaDirectories();
        const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
        const downloadPath = ensureMediaDestination(rootPath, kind, target.collection || '');
        destination = services.downloads.uniqueMediaDownloadPath(downloadPath, filename);
        temporary = temporaryMediaPath(destination);
        item.setSavePath(temporary);
      } catch (error) {
        item.cancel();
        reportFolderFailure(webContents, target, error);
        return;
      }
      activeMediaPortalDownloads += 1;
      services.browser.cancelMediaPortalIdleDestroy();
      markMediaPortalTransferStarted(webContents, target, filename);
      const taskId = services.downloads.claimMediaPortalTaskId(target, 'media');
      webContents.nativeTransferCount = (webContents.nativeTransferCount || 0) + 1;
      let lastProgressAt = 0;
      const progressPayload = (status) => {
        const receivedBytes = Math.max(0, Number(item.getReceivedBytes() || 0));
        const totalBytes = Math.max(0, Number(item.getTotalBytes() || 0));
        return {
          id: taskId,
          name: filename,
          path: destination,
          location: favoriteDownload ? 'favorites' : 'downloads',
          status,
          receivedBytes,
          totalBytes,
          percent: totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((receivedBytes / totalBytes) * 100))) : 0,
          updatedAt: Date.now(),
        };
      };
      const handle = {
        destination,
        pause() {
          try {
            if (!item.isPaused()) item.pause();
            services.downloads.notifyMediaDownloadProgress(progressPayload('paused'));
            return item.isPaused();
          } catch {
            return false;
          }
        },
        resume() {
          try {
            if (item.isPaused()) item.resume();
            services.downloads.notifyMediaDownloadProgress(progressPayload('downloading'));
            return !item.isPaused();
          } catch {
            return false;
          }
        },
        cancel() {
          try { item.cancel(); return true; } catch { return false; }
        },
        isPaused: () => {
          try { return item.isPaused(); } catch { return false; }
        },
      };
      services.downloads.activeMediaDownloadItems.set(taskId, handle);
      services.downloads.notifyMediaDownloadProgress(progressPayload('downloading'));
      item.on('updated', (_updatedEvent, state) => {
        if (services.downloads.dismissedMediaDownloadTaskIds.has(taskId)) return;
        const now = Date.now();
        if (now - lastProgressAt < 120 && state === 'progressing') return;
        lastProgressAt = now;
        services.downloads.notifyMediaDownloadProgress(progressPayload(state === 'interrupted' ? 'interrupted' : (item.isPaused() ? 'paused' : 'downloading')));
      });
      item.once('done', async (_doneEvent, state) => {
        handle.finishing = true;
        const dismissed = services.downloads.dismissedMediaDownloadTaskIds.delete(taskId);
        webContents.nativeTransferCount -= 1;
        if (!webContents.nativeTransferCount && webContents.retiredPortalView) {
          setImmediate(() => { if (!webContents.isDestroyed()) webContents.close(); });
        }
        // Snapshot Electron fields before any asynchronous work.
        const summary = progressPayload(state);
        try {
          if (dismissed) return;
          if (state === 'cancelled') return services.downloads.notifyMediaDownloadProgress(summary);
          if (state !== 'completed') throw new Error('transfer interrupted');
          const saved = await finishNativeTransfer(temporary, destination, summary.receivedBytes, mimeType);
          completeDownload({ ...summary, path: saved, name: path.basename(saved), percent: 100 });
        } catch (error) {
          runtimeLog('media download was not completed: ' + error.message);
          services.downloads.notifyMediaDownloadProgress({ ...summary, status: 'error' });
          services.downloads.notifyMediaDownloadsChanged({ status: 'error', message: '下载未完成，请检查文件和目录后重试' });
          services.downloads.showMediaDownloadNotification({ status: 'error', name: filename });
        } finally {
          removePartialMediaFile(temporary);
          if (services.downloads.activeMediaDownloadItems.get(taskId) === handle) services.downloads.activeMediaDownloadItems.delete(taskId);
          activeMediaPortalDownloads = Math.max(0, activeMediaPortalDownloads - 1);
          if (!activeMediaPortalDownloads && !services.provider.mediaPortalInputState) {
            if (services.browser.mediaPortalView && !services.browser.mediaPortalView.webContents.isDestroyed()) services.browser.hideMediaPortalView(services.browser.mediaPortalView);
            services.browser.scheduleMediaPortalIdleDestroy();
          }
        }
      });
    });
  }

  return {
    mediaPortalDownloadTargets, MEDIA_PREVIEW_MAX_BYTES, MEDIA_PREVIEW_START_TIMEOUT_MS,
    MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS, mediaPreviewCachePath, cleanupMediaPreviewCache,
    findMediaPreviewCache, mediaKindForDownloadUrl, isDirectMediaActionUrl,
    mediaExtensionForDownloadUrl, mediaDownloadReferer, bindMediaDownloadTarget,
    streamMediaPortalUrlToFile, startCapturedMediaPortalDownload,
    configureMediaDownloadSession,
    get activeMediaPortalDownloads() { return activeMediaPortalDownloads; },
  };
};
