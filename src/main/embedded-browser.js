'use strict';

const { ipcMain, WebContentsView } = require('electron');
const { isMusicSearchDocument } = require('../music-page');
const { musicOperationDeadline } = require('../music-operation');
const { isAllowedPortalUrl, scoreMediaDownloadQualityLabel } = require('../media-library');
const {
  buildPortalScript, classifyMediaPortalPopup, isCurrentMediaPortalRequest,
  mediaPortalLoadFailureAction,
} = require('../media-portal-automation');
const { runtimeLog } = require('./platform');

module.exports = function createBrowser(services) {
  let mediaPortalView = null;
  let mediaPortalViewHost = '';
  let mediaPortalRequestedVisible = false;
  let mediaPortalInputTimer = null;

  let mediaPortalIdleTimer = null;
  let wakeTimer = null;
  let mediaPortalCacheCheckAt = 0;
  let mediaPortalCacheCheckPromise = null;

  let mediaPortalHtmlFullscreen = false;
  let mediaPortalLastVisibleBounds = null;
  let mediaPortalPresentationMode = 'browser';

  const MEDIA_PORTAL_IDLE_DESTROY_MS = 3 * 60 * 1000;
  const MEDIA_PORTAL_HISTORY_LIMIT = 20;
  const MEDIA_PORTAL_CACHE_LIMIT_BYTES = 128 * 1024 * 1024;
  const MEDIA_PORTAL_CACHE_CHECK_INTERVAL_MS = 60 * 1000;
  const MEDIA_PORTAL_WORKER_WIDTH = 1280;
  const MEDIA_PORTAL_WORKER_HEIGHT = 900;

  function cancelMediaPortalIdleDestroy() {
    clearTimeout(mediaPortalIdleTimer);
    mediaPortalIdleTimer = null;
  }

  function destroyMediaPortalView({ notify = true } = {}) {
    cancelMediaPortalIdleDestroy();
    clearTimeout(wakeTimer);
    services.provider.clearMediaPortalInputTimer();
    services.provider.clearMediaPortalResultSyncTimer();
    services.provider.clearMediaPortalMusicResultSyncTimer();
    services.provider.clearMediaPortalProgressTimer();
    services.provider.clearMediaPortalPreviewCapture();
    services.provider.clearMediaPortalVerificationMonitor();
    services.provider.mediaPortalInputState?.musicAbortController?.abort();
    services.provider.mediaPortalInputState = null;
    services.provider.mediaPortalRequestId += 1;
    const view = mediaPortalView;
    services.transfer.mediaPortalDownloadTargets.get(view?.webContents)?.pendingStart?.cancel();
    mediaPortalView = null;
    mediaPortalViewHost = '';
    mediaPortalRequestedVisible = false;
    mediaPortalHtmlFullscreen = false;
    mediaPortalLastVisibleBounds = null;
    mediaPortalPresentationMode = 'browser';
    if (view) {
      try { services.windows.mainWindow?.contentView?.removeChildView(view); } catch {}
      try {
        if (view.webContents.nativeTransferCount > 0 && !services.session.isQuitting) {
          view.webContents.retiredPortalView = true;
          view.setVisible(false);
        } else if (!view.webContents.isDestroyed()) view.webContents.close();
      } catch {}
    }
    if (notify) notifyMediaBrowserState({ destroyed: true });
  }

  function scheduleMediaPortalIdleDestroy() {
    if (mediaPortalRequestedVisible || mediaPortalIdleTimer || services.provider.mediaPortalPreviewCapture || services.provider.mediaPortalInputState || services.provider.mediaPortalVerificationResume || !mediaPortalView || mediaPortalView.webContents.isDestroyed()) return;
    mediaPortalIdleTimer = setTimeout(() => {
      mediaPortalIdleTimer = null;
      if (mediaPortalRequestedVisible || services.provider.mediaPortalPreviewCapture || services.provider.mediaPortalInputState || services.provider.mediaPortalVerificationResume || services.transfer.activeMediaPortalDownloads) return;
      runtimeLog('destroying idle media portal view');
      destroyMediaPortalView();
    }, MEDIA_PORTAL_IDLE_DESTROY_MS);
  }

  function trimMediaPortalHistory(webContents) {
    if (!webContents || webContents.isDestroyed()) return;
    try {
      const history = webContents.navigationHistory;
      while (history.length() > MEDIA_PORTAL_HISTORY_LIMIT) {
        const activeIndex = history.getActiveIndex();
        const removeIndex = activeIndex > 0 ? 0 : history.length() - 1;
        if (removeIndex === activeIndex) break;
        history.removeEntryAtIndex(removeIndex);
      }
    } catch (error) {
      runtimeLog(`media portal history trim failed: ${error?.message || error}`);
    }
  }

  function enforceMediaPortalCacheLimit(webContents) {
    if (!webContents || webContents.isDestroyed() || mediaPortalCacheCheckPromise) return;
    const now = Date.now();
    if (now - mediaPortalCacheCheckAt < MEDIA_PORTAL_CACHE_CHECK_INTERVAL_MS) return;
    mediaPortalCacheCheckAt = now;
    const portalSession = webContents.session;
    mediaPortalCacheCheckPromise = (async () => {
      const cacheSize = await portalSession.getCacheSize();
      if (cacheSize <= MEDIA_PORTAL_CACHE_LIMIT_BYTES) return;
      await portalSession.clearCache();
      runtimeLog(`media portal HTTP cache cleared at ${cacheSize} bytes`);
    })().catch((error) => {
      runtimeLog(`media portal cache check failed: ${error?.message || error}`);
    }).finally(() => {
      mediaPortalCacheCheckPromise = null;
    });
  }

  function mediaBrowserState(extra = {}) {
    const webContents = mediaPortalView?.webContents;
    if (!webContents || webContents.isDestroyed()) {
      return { ready: false, loading: false, url: '', title: '', canGoBack: false, canGoForward: false, ...extra };
    }
    const navigationHistory = webContents.navigationHistory;
    return {
      ready: true,
      requestId: services.provider.mediaPortalRequestId,
      loading: webContents.isLoading(),
      url: webContents.portalFailedUrl || webContents.getURL(),
      navigationError: webContents.portalNavigationError || '',
      title: webContents.getTitle(),
      canGoBack: navigationHistory.canGoBack(),
      canGoForward: navigationHistory.canGoForward(),
      ...extra,
    };
  }

  function notifyMediaBrowserState(extra = {}) {
    services.provider.musicDownloadQueue.wake();
    if (!services.windows.mainWindow || services.windows.mainWindow.isDestroyed() || services.windows.mainWindow.webContents.isDestroyed()) return;
    services.windows.mainWindow.webContents.send('media:browserState', mediaBrowserState(extra));
  }

  function setMediaPortalPresentationMode(mode = 'browser', previewUrl = '') {
    const view = mediaPortalView;
    if (!view || view.webContents.isDestroyed()) return;
    const normalizedMode = ['preview', 'verification'].includes(mode) ? mode : 'browser';
    mediaPortalPresentationMode = normalizedMode;
    if (normalizedMode === 'verification' || view.webContents.musicManagedChallenge) return;
    const source = String(previewUrl || '');
    const script = [
      '(() => {',
      "const id = 'xuannian-media-preview-overlay';",
      'let overlay = document.getElementById(id);',
      'if (' + JSON.stringify(normalizedMode) + " === 'preview') {",
      'if (!overlay) {',
      "overlay = document.createElement('div');",
      'overlay.id = id;',
      "overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#000;display:flex;align-items:stretch;justify-content:stretch;margin:0;padding:0;';",
      "const video = document.createElement('video');",
      'video.controls = true;',
      "video.controlsList.add('nodownload', 'noremoteplayback');",
      'video.disablePictureInPicture = true;',
      "video.addEventListener('contextmenu', (event) => event.preventDefault());",
      "video.preload = 'metadata';",
      "video.setAttribute('aria-label', '预览视频');",
      "video.style.cssText = 'display:block;width:100%;height:100%;min-width:0;min-height:0;object-fit:contain;background:#000;';",
      'overlay.appendChild(video);',
      'document.body.appendChild(overlay);',
      '}',
      "const video = overlay.querySelector('video');",
      'const next = ' + JSON.stringify(source) + ';',
      'if (next && video.src !== next) { video.src = next; video.load(); }',
      "overlay.style.display = 'flex';",
      '} else if (overlay) {',
      "overlay.style.display = 'none';",
      "overlay.querySelector('video')?.pause();",
      '}',
      '})()',
    ].join('\n');
    view.webContents.executeJavaScript(script, true).catch(() => {});
  }

  function attachMediaPortalViewToWorker(view = mediaPortalView) {
    // A separate offscreen native window can be clamped back onto a Mac display.
    // Keep the real provider viewport beneath the application's opaque web view.
    return attachMediaPortalViewToMainBackground(view);
  }

  function attachMediaPortalViewToMain(view = mediaPortalView) {
    if (!view || view.webContents.isDestroyed() || !services.windows.mainWindow || services.windows.mainWindow.isDestroyed()) return false;
    if (mediaPortalViewHost !== 'main') {
      try { services.windows.mainWindow.contentView.removeChildView(view); } catch {}
      try { services.windows.mainWindow.contentView.addChildView(view); } catch {}
      mediaPortalViewHost = 'main';
    }
    return true;
  }

  function attachMediaPortalViewToMainBackground(view = mediaPortalView) {
    if (!view || view.webContents.isDestroyed() || !services.windows.mainWindow || services.windows.mainWindow.isDestroyed()) return false;
    // A queued background wake must not cover a provider the user has just opened.
    if (mediaPortalRequestedVisible && mediaPortalLastVisibleBounds) {
      if (!attachMediaPortalViewToMain(view)) return false;
      view.setBounds(mediaPortalLastVisibleBounds);
      view.setVisible(!view.webContents.portalNavigationError);
      return true;
    }
    if (mediaPortalViewHost !== 'main-background') {
      try { services.windows.mainWindow.contentView.removeChildView(view); } catch {}
      try { services.windows.mainWindow.contentView.addChildView(view, 0); } catch { return false; }
      mediaPortalViewHost = 'main-background';
    }
    const content = services.windows.mainWindow.getContentBounds();
    view.setBounds({
      x: 0,
      y: 0,
      width: Math.max(MEDIA_PORTAL_WORKER_WIDTH, Number(content?.width || 0)),
      height: Math.max(MEDIA_PORTAL_WORKER_HEIGHT, Number(content?.height || 0)),
    });
    view.setVisible(true);
    return true;
  }

  // A wake belongs to the document that asked for it. An older timer must never
  // hide a newer compositor frame or take focus from the manual browser.
  function wakePortal(view, durationMs, label, embedded) {
    if (!view || view !== mediaPortalView || view.webContents.isDestroyed()) return false;
    const main = services.windows.mainWindow;
    if (!main || main.isDestroyed()) return false;
    const music = String(services.provider.mediaPortalInputState?.automationMode || '').startsWith('music-');
    const bounds = mediaPortalLastVisibleBounds;
    const useRegion = embedded && (mediaPortalRequestedVisible || !music) && bounds?.width >= 120 && bounds.height >= 80;
    if (!useRegion && mediaPortalRequestedVisible) return attachMediaPortalViewToMainBackground(view);
    const restoreFocus = main.isFocused();
    if (useRegion) {
      if (!attachMediaPortalViewToMain(view)) return false;
      view.setBounds(bounds);
      view.setVisible(true);
    } else if (!attachMediaPortalViewToMainBackground(view)) return false;
    view.webContents.setAudioMuted(true);
    if (!music || useRegion) {
      try { view.webContents.focus(); } catch {}
    }
    runtimeLog(label + (useRegion ? ' embedded compositor wake' : ' compositor wake'));
    const requestId = services.provider.mediaPortalRequestId;
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      if (view !== mediaPortalView || view.webContents.isDestroyed() || mediaPortalRequestedVisible
        || requestId !== services.provider.mediaPortalRequestId) return;
      keepMediaPortalWorkerVisible(view);
      if (restoreFocus && main === services.windows.mainWindow && !main.isDestroyed() && main.isFocused()) {
        try { main.webContents.focus(); } catch {}
      }
    }, Math.max(160, Number(durationMs || 0)));
    return true;
  }

  function activateMediaPortalInBackground(view = mediaPortalView, durationMs = services.provider.MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS, label = 'portal') {
    return wakePortal(view, durationMs, label, false);
  }

  function activateMediaPortalInContentRegion(view = mediaPortalView, durationMs = services.provider.MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS, label = 'portal') {
    return wakePortal(view, durationMs, label, true);
  }

  function activateMediaPortalForTrustedSubmit(view = mediaPortalView, durationMs = services.provider.MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS) {
    return activateMediaPortalInContentRegion(view, Math.max(300, Number(durationMs || 0)), 'video parser trusted submit');
  }

  function bindPortalDocument(view) {
    const sender = view.webContents;
    const requestId = services.provider.mediaPortalRequestId;
    const page = sender.portalDocument;
    const url = sender.getURL();
    return () => view === mediaPortalView && !sender.isDestroyed() && requestId === services.provider.mediaPortalRequestId
      && page === sender.portalDocument && url === sender.getURL();
  }

  async function dispatchTrustedMediaPortalDownloadClick(view, active, parserState = null) {
    if (!view || view !== mediaPortalView || view.webContents.isDestroyed() || !active()) return false;
    const sender = view.webContents;
    const samePage = bindPortalDocument(view);
    const current = () => active() && samePage();
    if (parserState) activateMediaPortalForTrustedSubmit(view);
    else activateMediaPortalInContentRegion(view, services.provider.MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS, 'video download trusted click');
    await new Promise(resolve => setTimeout(resolve, 90));
    if (!current()) return false;
    let submitted = false;
    if (parserState) {
      submitted = await sender.executeJavaScript(`(() => {
        const action = document.querySelector('[data-xuannian-parser-action="true"]');
        if (!action || action.dataset.xuannianProgrammaticSubmit === 'true') return false;
        action.dataset.xuannianProgrammaticSubmit = 'true';
        action.click();
        return true;
      })()`, true);
      if (submitted) {
        parserState.pageSubmitCount = Number(parserState.pageSubmitCount || 0) + 1;
        await new Promise(resolve => setTimeout(resolve, 140));
      }
      if (!current()) return false;
    }
    // Responsive layouts move buttons. Never send input to stale coordinates
    // after a navigation, a re-render or a verification overlay.
    const action = parserState ? 'parser' : 'download';
    const point = await sender.executeJavaScript(`(() => {
      const button = document.querySelector('[data-xuannian-${action}-action="true"]');
      if (!button || button.disabled) return null;
      button.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = button.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
      return button.contains(document.elementFromPoint(x,y)) ? { x, y } : null;
    })()`, true);
    if (!current() || !point) return submitted;
    const { x, y } = point;
    const { width, height } = view.getBounds();
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) return submitted;
    sender.focus();
    sender.sendInputEvent({ type: 'mouseMove', x, y, movementX: 0, movementY: 0 });
    sender.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    sender.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    if (parserState) parserState.nativeSubmitCount = Number(parserState.nativeSubmitCount || 0) + 1;
    runtimeLog(`media portal trusted ${parserState ? 'submit' : 'download'} request=${services.provider.mediaPortalRequestId} point=${x},${y}`);
    return true;
  }

  function hideMediaPortalView(view = mediaPortalView) {
    if (!view || view.webContents.isDestroyed() || mediaPortalRequestedVisible) return;
    view.setVisible(false);
  }

  function inspectSeekinProviderResponse(view, protocolRequestId) {
    const state = services.provider.mediaPortalInputState;
    if (state?.automationMode !== 'video-parse' || view !== mediaPortalView || view.webContents.isDestroyed()) return;
    const samePage = bindPortalDocument(view);
    const current = () => samePage() && !state.completing
      && isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId);
    const readResponse = async (attempt = 0) => {
      if (!current()) return;
      try {
        const response = await view.webContents.debugger.sendCommand('Network.getResponseBody', { requestId: protocolRequestId });
        if (!current()) return;
        const payload = JSON.parse(String(response?.body || '{}'));
        const code = String(payload?.code ?? '');
        if (!code || code === '0') return;
        state.seekinProviderResponses ||= new Set();
        if (state.seekinProviderResponses.has(protocolRequestId)) return;
        state.seekinProviderResponses.add(protocolRequestId);
        runtimeLog(`seekin provider response request=${state.requestId} code=${code} message=${String(payload?.msg || '').slice(0, 180)}`);
        // Seekin can report a transient API error and still render a usable download card a
        // moment later. Prefer the actual page result over that transient response.
        try {
          const pageResult = await view.webContents.executeJavaScript(buildPortalScript({
            mode: 'video-parse',
            phase: 'result',
            value: state.value || '',
            timeoutMs: 900,
          }, scoreMediaDownloadQualityLabel), true);
          if (pageResult?.ok && pageResult?.downloadReady) {
            runtimeLog(`seekin provider response ignored because a download result is present request=${state.requestId}`);
            return;
          }
        } catch {}
        if (!current()) return;
        if (Number(state.seekinProviderRetryCount || 0) < 1) {
          state.seekinProviderRetryCount = 1;
          state.providerRetryPending = true;
          state.phase = 'input';
          state.retryCount = 0;
          state.loadRetryCount = 0;
          state.videoResultWaitCount = 0;
          services.provider.clearMediaPortalInputTimer();
          services.provider.clearMediaPortalResultSyncTimer();
          services.provider.clearMediaPortalVisibilityNudgeTimer();
          services.provider.emitMediaPortalProgress(state, {
            percent: 72,
            message: 'Seekin 已返回下载失败，正在激活主站并自动重试一次',
            reason: '',
          });
          activateMediaPortalForTrustedSubmit(view, 1400);
          setTimeout(() => {
            if (!current()) return;
            loadMediaPortalPage(view, state, state.portalUrl, { reload: true, reason: 'seekin-provider-retry' });
          }, 1150);
          return;
        }
        services.provider.completeMediaPortalAutomation(state, { ok: false, reason: 'provider-server-failed' }).catch((error) => {
          runtimeLog(`seekin provider failure completion failed: ${error?.message || error}`);
        });
      } catch (error) {
        if (attempt < 4) {
          setTimeout(() => readResponse(attempt + 1), 180 + attempt * 120);
        }
      }
    };
    void readResponse();
  }

  function configureMediaPortalResponseObserver(view, url) {
    const contents = view.webContents;
    const needsResponseBody = /^https:\/\/(?:www\.)?seekin\.ai(?:\/|$)/i.test(String(url || ''));
    try {
      if (!needsResponseBody) {
        if (contents.debugger.isAttached()) contents.debugger.detach();
      } else if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3');
        contents.debugger.sendCommand('Network.enable').catch(() => {});
      }
    } catch (error) {
      runtimeLog(`seekin response observer unavailable ${error?.message || error}`);
    }
  }

  function ensureMediaPortalView() {
    cancelMediaPortalIdleDestroy();
    if (mediaPortalView && !mediaPortalView.webContents.isDestroyed()) return mediaPortalView;
    if (!services.windows.mainWindow || services.windows.mainWindow.isDestroyed()) return null;
    const view = new WebContentsView({
      webPreferences: {
        partition: 'persist:xuannian-media-portals',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });
    mediaPortalView = view;
    view.setBounds({ x: 0, y: 0, width: 1280, height: 900 });
    view.setVisible(false);
    attachMediaPortalViewToMainBackground(view);
    view.setVisible(false);
    services.transfer.configureMediaDownloadSession(view.webContents.session);
    view.webContents.session.webRequest.onResponseStarted(details => {
      if (details.webContentsId !== view.webContents.id || details.resourceType !== 'mainFrame') return;
      const mitigation = Object.entries(details.responseHeaders || {}).find(([name]) => name.toLowerCase() === 'cf-mitigated')?.[1];
      view.webContents.musicManagedChallenge = [].concat(mitigation || []).some(value => String(value).toLowerCase() === 'challenge');
      const verificationResume = services.provider.mediaPortalVerificationResume;
      if (verificationResume && view.webContents.musicManagedChallenge && !view.webContents.musicVerificationDocumentId) {
        // The provider can return a second challenge after an intermediate document.
        view.webContents.musicVerificationDocumentId = verificationResume.requestId;
        notifyMediaBrowserState({ requestId: verificationResume.requestId, automationMode: verificationResume.automationMode, securityCheckPending: true });
      }
      if (!view.webContents.musicManagedChallenge && verificationResume
        && view.webContents.musicVerificationDocumentId === Number(verificationResume.requestId || 0)
        && details.statusCode >= 200 && (details.statusCode < 300 || details.statusCode >= 400)) {
        // Collapse the provider as soon as the challenge response clears. The
        // verification page may otherwise flash before the background poll reads it.
        services.provider.retireMusicVerificationDocument(view);
      }
      const state = services.provider.mediaPortalInputState;
      if (!view.webContents.musicManagedChallenge && state?.automaticSecurityCheck && details.statusCode >= 200 && details.statusCode < 300) {
        state.automaticSecurityCheck = false;
        // The site's own download countdown starts on the song page. Allow it
        // its full time once, even if the initial security check took a minute.
        if (state.automationMode === 'music-download' && !state.musicDetailDeadlineGranted && isMusicSearchDocument(details.url, state.portalUrl)) {
          state.musicDetailDeadlineGranted = true;
          state.musicDeadlineAt = musicOperationDeadline('music-download');
          state.progressStartedAt = Date.now();
        }
      }
      if (view.webContents.musicManagedChallenge && String(state?.automationMode || '').startsWith('music-')) {
        state.automaticSecurityCheck = true;
        services.provider.emitMediaPortalProgress(state, { message: '音乐站正在进行自动安全检查，完成后继续读取结果', reason: 'automatic-security-check' });
        if (!state.musicSecurityCheckTimer) {
          state.musicSecurityCheckTimer = setTimeout(() => {
            state.musicSecurityCheckTimer = null;
            if (!isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)
              || view.webContents.isDestroyed() || !view.webContents.musicManagedChallenge || state.musicSecurityCheckShown) return;
            state.musicSecurityCheckShown = true;
            view.webContents.musicVerificationDocumentId = state.requestId;
            services.provider.suspendMusicForVerification(state, true);
          }, 8000);
          state.musicAbortController?.signal.addEventListener('abort', () => clearTimeout(state.musicSecurityCheckTimer), { once: true });
        }
      }
    });
    if (process.env.XUANNIAN_DEBUG_LOG) {
      view.webContents.session.webRequest.onCompleted((details) => {
        if (/gequbao\.com/i.test(String(details.url || '')) && details.resourceType === 'mainFrame') {
          runtimeLog(`music document response ${details.statusCode} ${String(details.url || '').slice(0, 300)}`);
        }
        if (/seekin\.ai/i.test(String(details.url || '')) && ['POST', 'GET'].includes(String(details.method || ''))) {
          runtimeLog(`seekin request completed ${details.method} ${details.statusCode} ${String(details.url || '').slice(0, 260)}`);
        }
      });
      view.webContents.session.webRequest.onErrorOccurred((details) => {
        if (/gequbao\.com/i.test(String(details.url || '')) && details.resourceType === 'mainFrame') {
          runtimeLog(`music document network failure ${details.error} ${String(details.url || '').slice(0, 300)}`);
        }
        if (/seekin\.ai/i.test(String(details.url || ''))) {
          runtimeLog(`seekin request failed ${details.error} ${String(details.url || '').slice(0, 260)}`);
        }
      });
    }
    // Only Seekin requires response bodies. Keep music pages in a normal browser
    // context so their own safety checks can finish without a debugger attached.
    view.webContents.debugger.on('message', (_event, method, params) => {
      const responseUrl = String(params?.response?.url || '');
      if (method !== 'Network.responseReceived' || !/api\.seekin\.ai\/ikool\/media\/download/i.test(responseUrl)) return;
      inspectSeekinProviderResponse(view, params.requestId);
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (view.webContents.musicDownloadExpired) return { action: 'deny' };
      const samePage = bindPortalDocument(view);
      const capture = services.provider.mediaPortalPreviewCapture;
      const target = services.transfer.mediaPortalDownloadTargets.get(view.webContents);
      const defer = (action) => setImmediate(() => {
        if (samePage() && !view.webContents.musicDownloadExpired
          && capture === services.provider.mediaPortalPreviewCapture
          && target === services.transfer.mediaPortalDownloadTargets.get(view.webContents)) action();
      });
      const disposition = services.provider.isExpectedMusicDownload(view.webContents, url) ? 'download' : classifyMediaPortalPopup(url, view.webContents.getURL());
      if (disposition === 'download') {
        services.provider.consumeMediaPortalPopupDownload(view.webContents);
        runtimeLog('captured media portal download popup from ' + URL.parse(url)?.host);
        defer(() => services.transfer.startCapturedMediaPortalDownload(view.webContents, url));
      } else if (disposition === 'same-site') {
        defer(() => view.webContents.loadURL(url).catch(() => {}));
      } else {
        runtimeLog(`blocked media portal popup: ${String(url || '').slice(0, 300)}`);
        defer(() => notifyMediaBrowserState({ popupBlocked: true }));
      }
      return { action: 'deny' };
    });
    view.webContents.on('will-navigate', (event, url) => {
      if (view.webContents.musicDownloadExpired) { event.preventDefault(); return; }
      const disposition = services.provider.isExpectedMusicDownload(view.webContents, url) ? 'download' : classifyMediaPortalPopup(url, view.webContents.getURL());
      if (disposition === 'download') {
        services.provider.consumeMediaPortalPopupDownload(view.webContents);
        event.preventDefault();
        services.transfer.startCapturedMediaPortalDownload(view.webContents, url);
      } else if (disposition === 'block') {
        event.preventDefault();
        runtimeLog(`blocked media portal navigation: ${String(url || '').slice(0, 300)}`);
        notifyMediaBrowserState({ popupBlocked: true });
      }
    });
    view.webContents.on('will-prevent-unload', (event) => event.preventDefault());
    view.webContents.on('did-start-navigation', (event) => {
      if (!event.isMainFrame || event.isSameDocument) return;
      view.webContents.portalDocument = Symbol();
      view.webContents.musicDomReadyFrame = null;
      view.webContents.portalFailedUrl = '';
      view.webContents.portalNavigationError = '';
      notifyMediaBrowserState();
    });
    view.webContents.on('did-fail-load', (_event, code, description, failedUrl, mainFrame) => {
      if (!mainFrame || code === -3 || view !== mediaPortalView) return;
      view.webContents.portalFailedUrl = failedUrl;
      view.webContents.portalNavigationError = description || String(code);
      notifyMediaBrowserState();
      const state = services.provider.mediaPortalInputState;
      const loadError = new Error(String(description || code) + ': ' + String(failedUrl || ''));
      loadError.code = Number(code);
      if (state && isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)) {
        handleMediaPortalLoadError(view, state, failedUrl || state.portalUrl, loadError, 'did-fail-load');
        return;
      }
      const resume = services.provider.mediaPortalVerificationResume;
      if (resume && resume.requestId === services.provider.mediaPortalRequestId && isAllowedPortalUrl(failedUrl)) {
        resume.loadRetryCount = Number(resume.loadRetryCount || 0) + 1;
        if (resume.loadRetryCount <= 2) {
          const retryDelay = 450 * resume.loadRetryCount;
          runtimeLog('retrying verification page load request=' + resume.requestId
            + ' attempt=' + resume.loadRetryCount + ': ' + String(description || code));
          setTimeout(() => {
            if (services.provider.mediaPortalVerificationResume !== resume || mediaPortalView !== view || view.webContents.isDestroyed()) return;
            view.webContents.loadURL(failedUrl).catch(() => {});
          }, retryDelay);
        }
      }
    });
    view.webContents.on('did-start-loading', () => notifyMediaBrowserState());
    view.webContents.on('did-stop-loading', () => {
      trimMediaPortalHistory(view.webContents);
      enforceMediaPortalCacheLimit(view.webContents);
      notifyMediaBrowserState();
    });
    for (const eventName of ['did-navigate', 'did-navigate-in-page']) {
      view.webContents.on(eventName, () => {
        trimMediaPortalHistory(view.webContents);
        notifyMediaBrowserState();
      });
    }
    view.webContents.on('page-title-updated', () => notifyMediaBrowserState());
    view.webContents.on('dom-ready', () => {
      view.webContents.musicDomReadyFrame = view.webContents.mainFrame;
      const state = services.provider.mediaPortalInputState;
      if (state?.automationMode === 'music-search' && state.requestId === services.provider.mediaPortalRequestId) {
        state.musicSearchDocumentUrl = view.webContents.getURL();
        runtimeLog(`music search document ready request=${state.requestId} url=${state.musicSearchDocumentUrl}`);
        services.provider.startMediaPortalMusicResultSync(state, view);
      } else if (state?.automationMode === 'music-download' && state.requestId === services.provider.mediaPortalRequestId) {
        services.provider.scheduleMediaPortalInput();
      }
    });
    view.webContents.on('did-finish-load', services.provider.scheduleMediaPortalInput);
    view.webContents.on('render-process-gone', () => notifyMediaBrowserState({ crashed: true }));
    view.webContents.on('enter-html-full-screen', () => {
      mediaPortalHtmlFullscreen = true;
      const content = services.windows.mainWindow?.getContentBounds();
      view.setBounds({
        x: 0,
        y: 0,
        width: Math.max(1, Number(content?.width || 1)),
        height: Math.max(1, Number(content?.height || 1)),
      });
      view.setVisible(true);
      view.webContents.setAudioMuted(false);
    });
    view.webContents.on('leave-html-full-screen', () => {
      mediaPortalHtmlFullscreen = false;
      if (mediaPortalLastVisibleBounds) view.setBounds(mediaPortalLastVisibleBounds);
    });
    return view;
  }

  function keepMediaPortalWorkerVisible(view = mediaPortalView) {
    if (!view || view.webContents.isDestroyed()) return false;
    if (mediaPortalRequestedVisible && mediaPortalLastVisibleBounds && attachMediaPortalViewToMain(view)) {
      view.setBounds(mediaPortalLastVisibleBounds);
      view.setVisible(!view.webContents.portalNavigationError);
    } else if (!attachMediaPortalViewToWorker(view)) {
      return false;
    }
    view.webContents.setAudioMuted(true);
    return true;
  }

  function setMediaPortalBounds(bounds = {}, visible = false, mode = 'browser', requestId = 0) {
    if (visible && requestId && Number(requestId) !== services.provider.mediaPortalRequestId) return false;
    if (mode === 'verification') {
      const resume = services.provider.mediaPortalVerificationResume;
      if (!resume || Number(requestId || 0) !== Number(resume.requestId || 0)
        || !mediaPortalView || mediaPortalView.webContents.musicVerificationDocumentId !== Number(requestId || 0)) {
        return false;
      }
    }
    const view = visible ? ensureMediaPortalView() : mediaPortalView;
    if (!view || view.webContents.isDestroyed()) return false;
    const content = services.windows.mainWindow?.getContentBounds();
    const maxWidth = Math.max(0, Number(content?.width || 0));
    const maxHeight = Math.max(0, Number(content?.height || 0));
    const x = Math.max(0, Math.min(maxWidth, Math.round(Number(bounds.x || 0))));
    const y = Math.max(0, Math.min(maxHeight, Math.round(Number(bounds.y || 0))));
    const width = Math.max(0, Math.min(maxWidth - x, Math.round(Number(bounds.width || 0))));
    const height = Math.max(0, Math.min(maxHeight - y, Math.round(Number(bounds.height || 0))));
    const shouldShow = !!visible && width >= 120 && height >= 80;
    const wasRequestedVisible = mediaPortalRequestedVisible;
    mediaPortalRequestedVisible = shouldShow;
    if (width >= 120 && height >= 80) {
      mediaPortalLastVisibleBounds = { x, y, width, height };
      if (!mediaPortalHtmlFullscreen) view.setBounds(mediaPortalLastVisibleBounds);
    }
    if (mediaPortalHtmlFullscreen) {
      attachMediaPortalViewToMain(view);
      view.setBounds({ x: 0, y: 0, width: Math.max(1, maxWidth), height: Math.max(1, maxHeight) });
      view.setVisible(true);
      view.webContents.setAudioMuted(false);
      return true;
    }
    const previewUrl = services.provider.mediaPortalParsedVideo?.capturedDownloadUrl || services.provider.mediaPortalParsedVideo?.previewUrl || '';
    const presentation = shouldShow && mode === 'preview'
      ? 'preview'
      : (shouldShow && mode === 'verification' ? 'verification' : 'browser');
    setMediaPortalPresentationMode(presentation, previewUrl);
    const keepWorkerActive = !shouldShow && (!!services.provider.mediaPortalInputState || !!services.provider.mediaPortalVerificationResume || !!services.provider.mediaPortalPreviewCapture || services.transfer.activeMediaPortalDownloads > 0);
    if (shouldShow) {
      attachMediaPortalViewToMain(view);
      if (mediaPortalLastVisibleBounds) view.setBounds(mediaPortalLastVisibleBounds);
      view.setVisible(!view.webContents.portalNavigationError);
      if (!wasRequestedVisible && services.windows.mainWindow?.isFocused()) view.webContents.focus();
    } else if (keepWorkerActive) keepMediaPortalWorkerVisible(view);
    else hideMediaPortalView(view);
    view.webContents.setAudioMuted(!shouldShow);
    if (shouldShow) {
      cancelMediaPortalIdleDestroy();
      enforceMediaPortalCacheLimit(view.webContents);
    } else if (services.provider.mediaPortalInputState || services.provider.mediaPortalPreviewCapture || services.transfer.activeMediaPortalDownloads) {
      cancelMediaPortalIdleDestroy();
    } else {
      scheduleMediaPortalIdleDestroy();
    }
    return true;
  }

  function handleMediaPortalLoadError(view, state, value, error, reason = 'open') {
    const action = mediaPortalLoadFailureAction({
      error,
      expectedState: state,
      activeState: services.provider.mediaPortalInputState,
      activeRequestId: services.provider.mediaPortalRequestId,
      retryCount: state?.loadRetryCount,
      maxRetries: 2,
    });
    const message = String(error?.message || error || 'unknown load error');
    if (action === 'ignore-stale') {
      runtimeLog(`ignored stale media portal load failure request=${Number(state?.requestId || 0)} reason=${reason}: ${message}`);
      return;
    }
    if (action === 'wait-for-navigation') {
      state.navigationAbortCount = Number(state.navigationAbortCount || 0) + 1;
      runtimeLog(`media portal navigation superseded request=${state.requestId} count=${state.navigationAbortCount}; waiting for final page`);
      services.provider.emitMediaPortalProgress(state, {
        percent: Math.min(42, 10 + state.navigationAbortCount * 4),
        message: '下载站正在跳转，继续等待最终页面',
        reason: '',
      });
      setTimeout(() => {
        if (isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)) services.provider.scheduleMediaPortalInput();
      }, 650);
      return;
    }
    if (action === 'retry') {
      state.loadRetryCount = Number(state.loadRetryCount || 0) + 1;
      runtimeLog(`retrying media portal load request=${state.requestId} attempt=${state.loadRetryCount} reason=${reason}: ${message}`);
      services.provider.emitMediaPortalProgress(state, {
        percent: Math.min(36, 8 + state.loadRetryCount * 6),
        message: `下载站连接波动，正在自动重连（${state.loadRetryCount}/2）`,
        reason: '',
      });
      setTimeout(() => {
        if (!isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)) return;
        loadMediaPortalPage(view, state, value, { reload: true, reason: 'load-retry' });
      }, 450 * state.loadRetryCount);
      return;
    }
    runtimeLog(`media portal load failed request=${state.requestId} after retries: ${message}`);
    services.provider.completeMediaPortalAutomation(state, { ok: false, reason: 'load-error' }).catch((automationError) => {
      runtimeLog(`media portal load failure completion failed: ${automationError?.message || automationError}`);
    });
    notifyMediaBrowserState({ loadError: true, opening: false });
  }

  function loadMediaPortalPage(view, state, value, { reload = false, reason = 'open' } = {}) {
    if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)) return false;
    configureMediaPortalResponseObserver(view, value);
    let loadPromise = null;
    try {
      if (reload && view.webContents.getURL() === value) {
        view.webContents.reloadIgnoringCache();
      } else {
        loadPromise = view.webContents.loadURL(value);
      }
    } catch (error) {
      handleMediaPortalLoadError(view, state, value, error, reason);
      return false;
    }
    if (loadPromise && typeof loadPromise.then === 'function') {
      loadPromise.then(() => {
        if (!isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)) return;
        state.loadRetryCount = 0;
        services.provider.scheduleMediaPortalInput();
      }).catch((error) => handleMediaPortalLoadError(view, state, value, error, reason));
    }
    setTimeout(() => {
      if (isCurrentMediaPortalRequest(state, services.provider.mediaPortalInputState, services.provider.mediaPortalRequestId)) services.provider.scheduleMediaPortalInput();
    }, 900);
    return true;
  }

  function openMediaPortal(url, downloadTarget = 'download', sourceText = '', autoSubmit = false, collection = '', qualityPreference = '', automationMode = '', originalSourceText = '') {
    const value = String(url || '').trim();
    if (!isAllowedPortalUrl(value)) return false;
    const normalizedQualityPreference = qualityPreference === 'highest' ? 'highest' : '';
    const normalizedAutomationMode = ['video-parse', 'music-search', 'music-preview', 'music-download'].includes(automationMode)
      ? automationMode
      : 'video-parse';
    const automationValue = String(sourceText || '').trim();
    const activeParsedVideo = normalizedAutomationMode === 'video-parse'
      && automationValue
      && services.provider.mediaPortalParsedVideo?.sourceUrl === automationValue
      ? services.provider.mediaPortalParsedVideo
      : null;
    const activePreviewCache = activeParsedVideo && (
      services.provider.mediaPortalPreviewPromises.has(activeParsedVideo)
      || services.provider.mediaPortalPreviewCapture?.sourceUrl === automationValue
    );
    if (activePreviewCache) {
      runtimeLog(`media portal ignored duplicate parse while preview cache is active request=${activeParsedVideo.requestId}`);
      services.provider.updatePublishedMediaPortalVideo(activeParsedVideo);
      return { ok: true, requestId: activeParsedVideo.requestId, reusedActivePreview: true };
    }
    // A timed-out page can still deliver a delayed native download. New jobs
    // use a fresh WebContents while continuing to share the provider's session.
    if (mediaPortalView?.webContents.musicDownloadExpired) destroyMediaPortalView({ notify: false });
    const view = ensureMediaPortalView();
    if (!view) return false;
    configureMediaPortalResponseObserver(view, value);
    services.provider.mediaPortalInputState?.musicAbortController?.abort();
    services.downloads.failMediaPortalPendingTask(view.webContents, 'cancelled');
    if (automationMode) services.provider.clearMediaPortalVerificationMonitor();
    if (normalizedAutomationMode.startsWith('music-')) {
      mediaPortalRequestedVisible = false;
      mediaPortalPresentationMode = 'browser';
      view.webContents.musicVerificationDocumentId = 0;
    }
    services.provider.mediaPortalRequestId += 1;
    services.provider.clearMediaPortalPreviewCapture();
    const previousParsedVideo = normalizedAutomationMode === 'video-parse'
      && services.provider.mediaPortalParsedVideo?.sourceUrl === automationValue
      ? services.provider.mediaPortalParsedVideo
      : null;
    const cachedPreview = normalizedAutomationMode === 'video-parse' && automationValue
      ? services.transfer.findMediaPreviewCache(automationValue)
      : null;
    if (normalizedAutomationMode === 'video-parse') services.provider.mediaPortalParsedVideo = null;
    services.transfer.bindMediaDownloadTarget(view.webContents, {
      location: downloadTarget === 'favorite' ? 'favorite' : 'download',
      collection: String(collection || '').trim(),
    });
    services.provider.mediaPortalInputState = automationValue || normalizedAutomationMode === 'music-search' || normalizedAutomationMode === 'music-preview' || normalizedAutomationMode === 'music-download'
      ? {
        requestId: services.provider.mediaPortalRequestId,
        value: automationValue,
        originalSourceText: normalizedAutomationMode === 'video-parse'
          ? String(originalSourceText || sourceText || '').trim()
          : '',
        autoSubmit: !!autoSubmit,
        qualityPreference: normalizedQualityPreference,
        automationMode: normalizedAutomationMode,
        phase: normalizedAutomationMode === 'video-parse' ? 'input' : '',
        portalUrl: value,
        retryCount: 0,
        loadRetryCount: 0,
        navigationAbortCount: 0,
        videoRecoveryCount: 0,
        videoResultWaitCount: 0,
        seekinProviderRetryCount: 0,
        seekinProviderResponses: new Set(),
        providerRetryPending: false,
        nativeSubmitCount: 0,
        visibilityNudgeCount: 0,
        automationRunning: false,
        automationRerunRequested: false,
        musicSearchDocumentUrl: '',
      }
      : null;
    services.provider.clearMediaPortalInputTimer();
    services.provider.clearMediaPortalResultSyncTimer();
    services.provider.clearMediaPortalMusicResultSyncTimer();
    services.provider.clearMediaPortalVisibilityNudgeTimer();
    if (services.provider.mediaPortalInputState) {
      keepMediaPortalWorkerVisible(view);
      services.provider.startMediaPortalProgress(services.provider.mediaPortalInputState);
    }
    if (cachedPreview && services.provider.mediaPortalInputState && normalizedAutomationMode === 'video-parse') {
      const state = services.provider.mediaPortalInputState;
      const parsed = {
        ...(previousParsedVideo || {}),
        requestId: services.provider.mediaPortalRequestId,
        ok: true,
        sourceUrl: automationValue,
        portalUrl: value,
        previewUrl: cachedPreview.url,
        title: String(previousParsedVideo?.title || '').trim().slice(0, 160),
        downloadReady: true,
        downloadActionReady: !!previousParsedVideo?.downloadActionReady,
        qualityLabel: String(previousParsedVideo?.qualityLabel || '已缓存预览').trim().slice(0, 120),
        qualityHref: String(previousParsedVideo?.qualityHref || ''),
        candidateCount: Math.max(0, Number(previousParsedVideo?.candidateCount || 0)),
        qualityOptions: Array.isArray(previousParsedVideo?.qualityOptions) ? previousParsedVideo.qualityOptions : [],
        mediaActions: Array.isArray(previousParsedVideo?.mediaActions) ? previousParsedVideo.mediaActions : [],
        reason: '',
        embeddedPreview: false,
        capturedDownloadUrl: '',
        capturedFilename: String(previousParsedVideo?.capturedFilename || cachedPreview.filename || '').slice(0, 220),
        capturedLocalPath: cachedPreview.localPath,
        cachedPreview: true,
      };
      notifyMediaBrowserState({
        requestId: services.provider.mediaPortalRequestId,
        destroyed: false,
        opening: true,
        autoFilled: true,
        autoSubmitted: true,
        autoDownloadStarted: false,
        autoActionMissing: false,
        qualityLabel: parsed.qualityLabel,
      });
      setTimeout(() => {
        if (state.requestId !== services.provider.mediaPortalRequestId) return;
        runtimeLog('media portal reused cached preview for repeated source');
        services.provider.publishMediaPortalVideo(state, parsed);
      }, 40);
      return { ok: true, requestId: services.provider.mediaPortalRequestId, cachedPreview: true };
    }
    const navigationState = services.provider.mediaPortalInputState;
    if (navigationState) {
      runtimeLog(`media portal open request=${navigationState.requestId} mode=${navigationState.automationMode} url=${value}`);
      loadMediaPortalPage(view, navigationState, value, {
        reload: view.webContents.getURL() === value,
        reason: 'open',
      });
    } else {
      try {
        const loadPromise = view.webContents.getURL() === value
          ? (view.webContents.reloadIgnoringCache(), null)
          : view.webContents.loadURL(value);
        loadPromise?.catch((error) => {
          runtimeLog(`manual media portal load failed: ${error?.message || error}`);
          notifyMediaBrowserState({ loadError: true, opening: false });
        });
      } catch (error) {
        runtimeLog(`manual media portal load failed: ${error?.message || error}`);
        notifyMediaBrowserState({ loadError: true, opening: false });
      }
    }
    notifyMediaBrowserState({
      requestId: services.provider.mediaPortalRequestId,
      automationMode: normalizedAutomationMode,
      sourceText: automationValue,
      destroyed: false,
      opening: true,
      autoFilled: false,
      autoSubmitted: false,
      autoDownloadStarted: false,
      autoActionMissing: false,
      qualityLabel: '',
    });
    return { ok: true, requestId: services.provider.mediaPortalRequestId };
  }

  ipcMain.on('media:browserBounds', (event, bounds = {}, visible = false, mode = 'browser', requestId = 0) => {
    if (!services.windows.mainWindow || event.sender !== services.windows.mainWindow.webContents) return;
    setMediaPortalBounds(bounds, visible, mode, requestId);
  });
  ipcMain.handle('media:browserState', () => mediaBrowserState());
  ipcMain.handle('media:browserAction', (event, action) => {
    if (!services.windows.mainWindow || event.sender !== services.windows.mainWindow.webContents || !mediaPortalView || mediaPortalView.webContents.isDestroyed()) return false;
    const webContents = mediaPortalView.webContents;
    const navigationHistory = webContents.navigationHistory;
    if (action === 'back' && navigationHistory.canGoBack()) navigationHistory.goBack();
    else if (action === 'forward' && navigationHistory.canGoForward()) navigationHistory.goForward();
    else if (action === 'reload' && isAllowedPortalUrl(webContents.portalFailedUrl)) {
      webContents.loadURL(webContents.portalFailedUrl).catch(() => {});
    } else if (action === 'reload') webContents.reload();
    else if (action === 'stop' && webContents.isLoading()) webContents.stop();
    else return false;
    notifyMediaBrowserState();
    return true;
  });

  return {
    MEDIA_PORTAL_WORKER_WIDTH, MEDIA_PORTAL_WORKER_HEIGHT, cancelMediaPortalIdleDestroy,
    destroyMediaPortalView, scheduleMediaPortalIdleDestroy, notifyMediaBrowserState,
    attachMediaPortalViewToMainBackground, activateMediaPortalInBackground,
    activateMediaPortalForTrustedSubmit, dispatchTrustedMediaPortalDownloadClick,
    hideMediaPortalView, ensureMediaPortalView, keepMediaPortalWorkerVisible,
    loadMediaPortalPage, openMediaPortal,
    get mediaPortalView() { return mediaPortalView; },
    get mediaPortalViewHost() { return mediaPortalViewHost; },
    get mediaPortalRequestedVisible() { return mediaPortalRequestedVisible; },
    set mediaPortalRequestedVisible(value) { mediaPortalRequestedVisible = value; },
    get mediaPortalInputTimer() { return mediaPortalInputTimer; },
    set mediaPortalInputTimer(value) { mediaPortalInputTimer = value; },
    get mediaPortalPresentationMode() { return mediaPortalPresentationMode; },
    set mediaPortalPresentationMode(value) { mediaPortalPresentationMode = value; },
  };
};
