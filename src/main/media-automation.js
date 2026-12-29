'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { app, ipcMain, clipboard, shell } = require('electron');
const { buildMusicPageSnapshotScript, isMusicSearchDocument } = require('../music-page');
const {
  musicOperationDeadline, musicOperationTimeoutReason, watchMusicDeadline, executeMusicPageScript,
} = require('../music-operation');
const { createMusicDownloadQueue } = require('../music-download-queue');
const { spawn } = require('child_process');
const {
  detectVideoProvider, bilibiliEpisodeId, bilibiliPlaybackAccess,
  bilibiliProgressiveOptions, bilibiliProgressiveApiUrl, bilibiliViewApiUrl,
  ensureMediaDestination, sanitizeMediaVideoTitle, scoreMediaDownloadQualityLabel,
} = require('../media-library');
const {
  buildPortalScript, isCurrentMediaPortalRequest, shouldExtendMediaPortalVideoResultWait,
  shouldRetryMediaPortalVideoAutomation,
} = require('../media-portal-automation');
const {
  findInstalledMusicClient, highQualityMusicSearchUrl, musicClientLaunchArguments,
} = require('../media-app-launcher');
const { extractGequbaoLyrics, isGequbaoMusicUrl } = require('../music-lyrics');
const { runtimeLog } = require('./platform');

module.exports = function createProvider(services) {
  const MUSIC_PAGE_SNAPSHOT_SCRIPT = buildMusicPageSnapshotScript({ observe: true });

  let mediaPortalResultSyncTimer = null;
  let mediaPortalMusicResultSyncTimer = null;
  let mediaPortalMusicHeartbeatTimer = null;
  let mediaPortalVisibilityNudgeTimer = null;
  let mediaPortalVisibilityRestoreTimer = null;

  let mediaPortalRequestId = 0;
  let mediaPortalInputState = null;
  let mediaPortalParsedVideo = null;
  const mediaPortalPreviewPromises = new WeakMap();
  let mediaPortalProgressTimer = null;
  let mediaPortalPreviewCapture = null;
  let mediaPortalVerificationResume = null;
  let mediaPortalVerificationTimer = null;

  const musicDownloadQueue = createMusicDownloadQueue({
    busy: () => !!(services.session.isQuitting || mediaPortalInputState || mediaPortalVerificationResume || mediaPortalPreviewCapture),
    start: startQueuedMusicDownload,
  });
  const mediaPortalExpectedPopupDownloads = new WeakMap();

  const MEDIA_PORTAL_MUSIC_WAKE_MAX = 3;
  const MEDIA_PORTAL_MUSIC_WAKE_DELAY_MS = 3000;
  const MEDIA_PORTAL_MUSIC_WAKE_VISIBLE_MS = 700;
  const MEDIA_PORTAL_VIDEO_WAKE_MAX = 4;
  const MEDIA_PORTAL_VIDEO_WAKE_DELAY_MS = 3000;
  const MEDIA_PORTAL_VIDEO_WAKE_REPEAT_MS = 12000;
  const MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS = 520;
  const MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS = 900;

  const MEDIA_PORTAL_VIDEO_RESULT_TIMEOUT_MS = 30 * 1000;
  const MEDIA_PORTAL_VIDEO_EXTENDED_RESULT_TIMEOUT_MS = 40 * 1000;

  async function fetchBilibiliJson(webContents, url, timeoutMs = 10000) {
    if (!url || !webContents || webContents.isDestroyed()) throw new Error('Bilibili request unavailable');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 10000));
    try {
      const response = await webContents.session.fetch(url, {
        credentials: 'include',
        signal: controller.signal,
        headers: {
          Accept: 'application/json,text/plain,*/*',
          Referer: 'https://www.bilibili.com/',
          'User-Agent': webContents.getUserAgent(),
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (Number(payload?.code || 0) !== 0) throw new Error(String(payload?.message || payload?.code || 'Bilibili API error'));
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  async function bilibiliSessionStatus(webContents) {
    if (!webContents || webContents.isDestroyed()) return { authenticated: false };
    try {
      const cookies = await webContents.session.cookies.get({ url: 'https://www.bilibili.com/' });
      const now = Date.now() / 1000;
      const sessionCookie = cookies.find((cookie) => (
        cookie?.name === 'SESSDATA'
        && String(cookie?.value || '')
        && (!Number(cookie?.expirationDate || 0) || Number(cookie.expirationDate) > now)
      ));
      return {
        authenticated: !!sessionCookie,
        sessionFingerprint: sessionCookie
          ? crypto.createHash('sha256').update(String(sessionCookie.value || '')).digest('hex').slice(0, 16)
          : '',
      };
    } catch (error) {
      runtimeLog(`read Bilibili session status failed: ${error?.message || error}`);
      return { authenticated: false };
    }
  }

  async function resolveBilibiliProgressiveResult(webContents, sourceUrl) {
    if (!webContents || webContents.isDestroyed()) return { options: [], reason: '' };
    try {
      let cid = '';
      let playbackSourceUrl = sourceUrl;
      const viewUrl = bilibiliViewApiUrl(sourceUrl);
      if (viewUrl) {
        const viewPayload = await fetchBilibiliJson(webContents, viewUrl);
        const redirectUrl = String(viewPayload?.data?.redirect_url || '');
        if (bilibiliEpisodeId(redirectUrl)) {
          playbackSourceUrl = redirectUrl;
          runtimeLog(`Bilibili BV maps to episode ${bilibiliEpisodeId(redirectUrl)}`);
        } else {
          const pages = Array.isArray(viewPayload?.data?.pages) ? viewPayload.data.pages : [];
          let pageNumber = 1;
          try { pageNumber = Math.max(1, Number(new URL(String(sourceUrl)).searchParams.get('p') || 1)); } catch {}
          const page = pages.find((item) => Number(item?.page || 0) === pageNumber) || pages[0];
          cid = String(page?.cid || viewPayload?.data?.cid || '');
        }
      }
      const initialUrl = bilibiliProgressiveApiUrl(playbackSourceUrl, 127, cid);
      if (!initialUrl) return { options: [], reason: '' };
      const initial = await fetchBilibiliJson(webContents, initialUrl);
      const access = bilibiliPlaybackAccess(initial);
      const sessionStatus = await bilibiliSessionStatus(webContents);
      if (access.drm) {
        runtimeLog('Bilibili response is DRM protected; direct download disabled');
        return { options: [], reason: 'bilibili-drm-protected', access, ...sessionStatus };
      }
      if (access.previewOnly) {
        runtimeLog(`Bilibili preview-only response authenticated=${sessionStatus.authenticated} sourceMs=${access.sourceDurationMs} deliveredMs=${access.deliveredDurationMs}`);
        return {
          options: [],
          reason: sessionStatus.authenticated ? 'bilibili-access-preview-only' : 'bilibili-login-required',
          access,
          ...sessionStatus,
        };
      }
      const result = initial?.result || initial?.data || {};
      const requestedQualities = [...new Set([
        127,
        ...(Array.isArray(result.accept_quality) ? result.accept_quality : []),
        Number(result.quality || 0),
      ].map(Number).filter((quality) => quality >= 6 && quality <= 127))].slice(0, 10);
      const additionalPayloads = await Promise.all(requestedQualities
        .filter((quality) => quality !== 127)
        .map(async (quality) => {
          try {
            return await fetchBilibiliJson(webContents, bilibiliProgressiveApiUrl(playbackSourceUrl, quality, cid));
          } catch (error) {
            runtimeLog(`Bilibili quality ${quality} unavailable: ${error?.message || error}`);
            return null;
          }
        }));
      const options = bilibiliProgressiveOptions([initial, ...additionalPayloads.filter(Boolean)]);
      if (options.length) {
        runtimeLog(`resolved Bilibili playable MP4 options=${options.map((option) => option.label).join(', ')}`);
      }
      return { options, reason: '', access, ...sessionStatus };
    } catch (error) {
      runtimeLog(`resolve Bilibili quality options failed: ${error?.message || error}`);
      return { options: [], reason: '' };
    }
  }

  async function resolveBilibiliProgressiveOptions(webContents, sourceUrl) {
    const result = await resolveBilibiliProgressiveResult(webContents, sourceUrl);
    return result.options;
  }

  async function resolveBilibiliProgressiveDownload(webContents, sourceUrl) {
    const options = await resolveBilibiliProgressiveOptions(webContents, sourceUrl);
    return String(options[0]?.href || '');
  }

  function resetMediaPortalAutomation(kind = '') {
    const targetKind = kind === 'audio' ? 'audio' : 'video';
    musicDownloadQueue.cancelForeground(targetKind);
    const mode = String(mediaPortalInputState?.automationMode || '');
    const clearingIdleVideo = targetKind === 'video' && mediaPortalParsedVideo && !mediaPortalInputState && !mediaPortalVerificationResume;
    const cancellable = targetKind === 'video'
      ? mode === 'video-parse'
      : mode === 'music-search' || mode === 'music-preview';
    const verificationCancellable = targetKind === 'audio' && !!mediaPortalVerificationResume
      && mediaPortalVerificationResume.automationMode !== 'music-download';
    if (targetKind === 'video') {
      services.transfer.mediaPortalDownloadTargets.get(services.browser.mediaPortalView?.webContents)?.pendingStart?.cancel();
      clearMediaPortalPreviewCapture();
      mediaPortalParsedVideo = null;
    }
    if (cancellable || verificationCancellable) {
      mediaPortalInputState?.musicAbortController?.abort();
      clearMediaPortalInputTimer();
      clearMediaPortalResultSyncTimer();
      clearMediaPortalMusicResultSyncTimer();
      clearMediaPortalVisibilityNudgeTimer();
      clearMediaPortalProgressTimer();
      clearMediaPortalVerificationMonitor();
      mediaPortalInputState = null;
    }
    if (cancellable || verificationCancellable || clearingIdleVideo) mediaPortalRequestId += 1;
    if (mediaPortalInputState || mediaPortalVerificationResume) return { ok: true, requestId: mediaPortalRequestId };
    if (!services.transfer.activeMediaPortalDownloads && services.browser.mediaPortalView && !services.browser.mediaPortalView.webContents.isDestroyed()) {
      services.browser.hideMediaPortalView(services.browser.mediaPortalView);
      services.browser.scheduleMediaPortalIdleDestroy();
    }
    sendMediaPortalEvent('media:portalProgress', {
      requestId: mediaPortalRequestId,
      kind: targetKind,
      operation: targetKind === 'audio' ? 'search' : 'parse',
      status: 'idle',
      percent: 0,
      message: '',
      reason: '',
    });
    services.browser.notifyMediaBrowserState({ opening: false, autoActionMissing: false, reset: true });
    return { ok: true, requestId: mediaPortalRequestId };
  }

  function clearMediaPortalInputTimer() {
    clearTimeout(services.browser.mediaPortalInputTimer);
    services.browser.mediaPortalInputTimer = null;
  }

  function clearMediaPortalResultSyncTimer() {
    clearTimeout(mediaPortalResultSyncTimer);
    mediaPortalResultSyncTimer = null;
  }

  function clearMediaPortalMusicResultSyncTimer() {
    clearTimeout(mediaPortalMusicResultSyncTimer);
    mediaPortalMusicResultSyncTimer = null;
  }

  function startMediaPortalVideoResultSync(state, view = services.browser.mediaPortalView) {
    clearMediaPortalResultSyncTimer();
    if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
    const poll = async () => {
      if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)
        || state.automationMode !== 'video-parse' || state.phase !== 'result') return;
      state.resultSyncPollCount = Number(state.resultSyncPollCount || 0) + 1;
      try {
        const result = await view.webContents.executeJavaScript(buildPortalScript({
          mode: 'video-parse',
          phase: 'result',
          value: state.value || '',
          timeoutMs: 500,
        }, scoreMediaDownloadQualityLabel), true);
        if (result?.ok && result?.downloadReady) {
          runtimeLog(`media portal result sync hit request=${state.requestId} poll=${state.resultSyncPollCount}`);
          await completeMediaPortalAutomation(state, result);
          return;
        }
      } catch {}
      // A few providers only flush their completed DOM after one foreground compositor frame.
      // Use that frame once, then immediately return to the hidden worker without changing UI state.
      if (Number(state.resultSyncPollCount || 0) >= 5 && !state.resultSyncForegroundWakeDone) {
        state.resultSyncForegroundWakeDone = true;
        runtimeLog(`media portal result sync foreground wake request=${state.requestId}`);
        services.browser.activateMediaPortalForTrustedSubmit(view, 320);
      }
      mediaPortalResultSyncTimer = setTimeout(poll, 700);
    };
    mediaPortalResultSyncTimer = setTimeout(poll, 650);
  }

  function readyMusicFrame(contents) {
    const frame = contents.musicDomReadyFrame;
    return frame && !frame.isDestroyed() && frame === contents.mainFrame ? frame : undefined;
  }

  function readMusicSnapshot(contents, signal) {
    return executeMusicPageScript(contents, MUSIC_PAGE_SNAPSHOT_SCRIPT, signal, readyMusicFrame(contents));
  }

  function startMediaPortalMusicResultSync(state, view = services.browser.mediaPortalView) {
    clearMediaPortalMusicResultSyncTimer();
    if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
    const generation = state.musicResultSyncGeneration = Number(state.musicResultSyncGeneration || 0) + 1;
    const poll = async () => {
      if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)
        || state.automationMode !== 'music-search' || state.completing || state.musicResultSyncGeneration !== generation) return;
      state.musicResultSyncPollCount = Number(state.musicResultSyncPollCount || 0) + 1;
      try {
        const snapshot = await readMusicSnapshot(view.webContents, state.musicAbortController?.signal);
        if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || state.musicResultSyncGeneration !== generation) return;
        const results = Array.isArray(snapshot?.results) ? snapshot.results : [];
        if (results.length && isMusicSearchDocument(snapshot.url, state.portalUrl)) {
          runtimeLog(`music result sync hit request=${state.requestId} poll=${state.musicResultSyncPollCount} count=${results.length}`);
          await completeMediaPortalAutomation(state, { ok: true, results });
          return;
        }
        if (snapshot?.requiresHuman) {
          await completeMediaPortalAutomation(state, { ok: false, reason: 'human-verification' });
          return;
        }
        if (snapshot?.automaticCheck && !state.automaticSecurityCheck) {
          state.automaticSecurityCheck = true;
          emitMediaPortalProgress(state, { message: '音乐站正在进行自动安全检查，完成后继续读取结果', reason: 'automatic-security-check' });
        } else if (!snapshot?.challenge) state.automaticSecurityCheck = false;
      } catch {}
      if (isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) && state.musicResultSyncGeneration === generation) {
        mediaPortalMusicResultSyncTimer = setTimeout(poll, 350);
      }
    };
    mediaPortalMusicResultSyncTimer = setTimeout(poll, 180);
  }

  function clearMediaPortalVisibilityNudgeTimer() {
    clearTimeout(mediaPortalVisibilityNudgeTimer);
    mediaPortalVisibilityNudgeTimer = null;
    clearTimeout(mediaPortalVisibilityRestoreTimer);
    mediaPortalVisibilityRestoreTimer = null;
  }

  function scheduleMediaPortalVisibilityNudge(state, view, {
    delayMsOverride = null,
    visibleMsOverride = null,
    rerunAfterWake = false,
  } = {}) {
    const musicSearch = state?.automationMode === 'music-search';
    const videoResult = state?.automationMode === 'video-parse' && state?.phase === 'result';
    const wakeMax = musicSearch ? MEDIA_PORTAL_MUSIC_WAKE_MAX : MEDIA_PORTAL_VIDEO_WAKE_MAX;
    const wakeCount = Number(state?.visibilityNudgeCount || 0);
    if ((!musicSearch && !videoResult)
      || services.browser.mediaPortalRequestedVisible
      || mediaPortalVisibilityNudgeTimer
      || mediaPortalVisibilityRestoreTimer
      || wakeCount >= wakeMax) return;
    const delayMs = Number.isFinite(delayMsOverride)
      ? Math.max(0, Number(delayMsOverride))
      : (musicSearch
        ? (wakeCount > 0
          ? Math.max(1200, MEDIA_PORTAL_MUSIC_WAKE_DELAY_MS - MEDIA_PORTAL_MUSIC_WAKE_VISIBLE_MS)
          : MEDIA_PORTAL_MUSIC_WAKE_DELAY_MS)
        : (wakeCount > 0 ? MEDIA_PORTAL_VIDEO_WAKE_REPEAT_MS : MEDIA_PORTAL_VIDEO_WAKE_DELAY_MS));
    const minimumVisibleMs = musicSearch ? MEDIA_PORTAL_MUSIC_WAKE_VISIBLE_MS : MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS;
    const visibleMs = Number.isFinite(visibleMsOverride)
      ? Math.max(minimumVisibleMs, Number(visibleMsOverride))
      : minimumVisibleMs;
    mediaPortalVisibilityNudgeTimer = setTimeout(async () => {
      mediaPortalVisibilityNudgeTimer = null;
      if (mediaPortalInputState !== state || state.requestId !== mediaPortalRequestId || !view || view.webContents.isDestroyed()) return;
      if (services.browser.mediaPortalRequestedVisible) return;
      state.visibilityNudgeCount = wakeCount + 1;
      const wakeKind = musicSearch ? 'music search' : 'video result';
      // Some provider pages only start their parser after receiving a real compositor frame.
      // Put the isolated view below the app for a short frame burst, then immediately return it
      // to the offscreen worker. The user never loses the current operation screen.
      services.browser.activateMediaPortalInBackground(view, visibleMs, wakeKind);
      runtimeLog(`${wakeKind} visibility wake ${state.visibilityNudgeCount}/${wakeMax}`);
      emitMediaPortalProgress(state, {
        percent: musicSearch
          ? Math.min(76, 68 + state.visibilityNudgeCount * 2)
          : Math.min(86, 58 + state.visibilityNudgeCount * 5),
        message: musicSearch
          ? `正在激活音乐页面并读取结果（${state.visibilityNudgeCount}/${wakeMax}）`
          : `正在唤醒后台视频页面并读取结果（${state.visibilityNudgeCount}/${wakeMax}）`,
      });
      const visibilityScript = [
        '(async () => {',
        'window.dispatchEvent(new Event("focus"));',
        'window.dispatchEvent(new Event("resize"));',
        'document.dispatchEvent(new Event("visibilitychange"));',
        'window.scrollBy(0, 1);',
        'window.scrollBy(0, -1);',
        'document.querySelector("main,body")?.getBoundingClientRect();',
        'await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));',
        'return document.visibilityState;',
        '})()',
      ].join('\n');
      try {
        if (musicSearch) await executeMusicPageScript(view.webContents, visibilityScript, state.musicAbortController?.signal);
        else await view.webContents.executeJavaScript(visibilityScript, true);
      } catch {}
      try {
        await view.webContents.capturePage();
      } catch {}
      mediaPortalVisibilityRestoreTimer = setTimeout(() => {
        mediaPortalVisibilityRestoreTimer = null;
        if (mediaPortalInputState !== state || state.requestId !== mediaPortalRequestId || view.webContents.isDestroyed()) return;
        services.browser.keepMediaPortalWorkerVisible(view);
        if (rerunAfterWake) scheduleMediaPortalInput();
        else scheduleMediaPortalVisibilityNudge(state, view);
      }, visibleMs);
    }, delayMs);
  }

  function clearMediaPortalVerificationMonitor({ clearResume = true } = {}) {
    clearTimeout(mediaPortalVerificationTimer);
    mediaPortalVerificationTimer = null;
    if (clearResume) mediaPortalVerificationResume = null;
  }

  function retireMusicVerificationDocument(view = services.browser.mediaPortalView) {
    if (!view || view.webContents.isDestroyed()) return;
    view.webContents.musicVerificationDocumentId = 0;
    if (services.browser.mediaPortalRequestedVisible && services.browser.mediaPortalPresentationMode === 'browser') return;
    services.browser.mediaPortalRequestedVisible = false;
    services.browser.mediaPortalPresentationMode = 'browser';
    services.browser.keepMediaPortalWorkerVisible(view);
  }

  function suspendMusicForVerification(state, managedCheck = false) {
    if (!state || !String(state.automationMode || '').startsWith('music-')
      || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return false;
    rememberMediaPortalVerificationResume(state, managedCheck);
    state.completing = true;
    state.musicAbortController?.abort();
    clearMediaPortalInputTimer();
    clearMediaPortalResultSyncTimer();
    clearMediaPortalMusicResultSyncTimer();
    clearMediaPortalProgressTimer();
    mediaPortalInputState = null;
    emitMediaPortalProgress(state, {
      reason: managedCheck ? 'automatic-security-check' : 'human-verification',
      message: managedCheck ? '音乐站正在进行安全检查' : '等待你在玄念内完成音乐站验证',
    });
    return resumeMediaPortalAfterVerification();
  }

  function rememberMediaPortalVerificationResume(state, managedCheck) {
    if (!String(state?.automationMode || '').startsWith('music-')) return;
    mediaPortalVerificationResume = {
      ...state,
      completing: false,
      automationRunning: false,
      automationRerunRequested: false,
      musicAbortController: null,
      musicDeadlineAt: 0,
      musicDeadlineExpired: false,
      musicSecurityCheckTimer: null,
      musicSecurityCheckShown: false,
      managedCheck,
      automaticSecurityCheck: false,
      retryCount: 0,
      visibilityRetryCount: 0,
      verificationStartedAt: Date.now(),
    };
  }

  function resumeMediaPortalAfterVerification() {
    const resume = mediaPortalVerificationResume;
    const view = services.browser.mediaPortalView;
    if (!resume || !view || view.webContents.isDestroyed() || resume.requestId !== mediaPortalRequestId) return false;
    clearMediaPortalVerificationMonitor({ clearResume: false });
    services.browser.cancelMediaPortalIdleDestroy();
    const poll = async () => {
      if (mediaPortalVerificationResume !== resume || resume.requestId !== mediaPortalRequestId) return;
      if (!mediaPortalVerificationResume || !services.browser.mediaPortalView || services.browser.mediaPortalView.webContents.isDestroyed()) {
        clearMediaPortalVerificationMonitor();
        return;
      }
      if (Date.now() - Number(resume.verificationStartedAt || Date.now()) > 10 * 60 * 1000) {
        clearMediaPortalVerificationMonitor();
        retireMusicVerificationDocument(view);
        services.browser.notifyMediaBrowserState({ requestId: resume.requestId, automationMode: resume.automationMode, securityCheckPending: false, verificationRequired: false, verificationPending: false, verificationTimedOut: true });
        mediaPortalInputState = resume;
        resume.musicDeadlineExpired = true;
        await completeMediaPortalAutomation(resume, { ok: false, reason: 'security-check-timeout' });
        return;
      }
      try {
        const status = await readMusicSnapshot(services.browser.mediaPortalView.webContents);
        if (mediaPortalVerificationResume !== resume || resume.requestId !== mediaPortalRequestId) return;
        if (status && !status.challenge && status.readyState !== 'loading' && isMusicSearchDocument(status.url, resume.portalUrl)) {
          const next = mediaPortalVerificationResume;
          clearMediaPortalVerificationMonitor();
          mediaPortalInputState = {
            ...next,
            progressStartedAt: Date.now(),
            retryCount: 0,
            visibilityRetryCount: 0,
          };
          retireMusicVerificationDocument(view);
          startMediaPortalProgress(mediaPortalInputState);
          services.browser.notifyMediaBrowserState({ opening: true, requestId: next.requestId, automationMode: next.automationMode, securityCheckPending: false, verificationPending: false, verificationRequired: false, verificationCompleted: true });
          if (next.automationMode === 'music-search' && status.results?.length && isMusicSearchDocument(status.url, next.portalUrl)) {
            await completeMediaPortalAutomation(mediaPortalInputState, { ok: true, results: status.results });
          } else scheduleMediaPortalInput();
          return;
        } else if (status?.requiresHuman && isMusicSearchDocument(status.url, resume.portalUrl) && !view.webContents.musicVerificationDocumentId) {
          view.webContents.musicVerificationDocumentId = resume.requestId;
          services.browser.notifyMediaBrowserState({ requestId: resume.requestId, automationMode: resume.automationMode, verificationRequired: true, verificationPending: true });
        }
      } catch {}
      mediaPortalVerificationTimer = setTimeout(poll, 700);
    };
    services.browser.notifyMediaBrowserState({ requestId: resume.requestId, automationMode: resume.automationMode, securityCheckPending: !!resume.managedCheck, verificationPending: !resume.managedCheck, verificationRequired: !resume.managedCheck, verificationCompleted: false, verificationTimedOut: false });
    mediaPortalVerificationTimer = setTimeout(poll, 500);
    return true;
  }

  function sendMediaPortalEvent(channel, payload = {}) {
    if (!services.windows.mainWindow || services.windows.mainWindow.isDestroyed() || services.windows.mainWindow.webContents.isDestroyed()) return;
    services.windows.mainWindow.webContents.send(channel, payload);
  }

  function clearMediaPortalProgressTimer() {
    clearInterval(mediaPortalProgressTimer);
    mediaPortalProgressTimer = null;
    clearInterval(mediaPortalMusicHeartbeatTimer);
    mediaPortalMusicHeartbeatTimer = null;
  }

  function startMediaPortalMusicHeartbeat(state, view = services.browser.mediaPortalView) {
    if (state?.automationMode === 'music-search') return;
    if (!String(state?.automationMode || '').startsWith('music-') || !view || view.webContents.isDestroyed()) return;
    let capturing = false;
    const capture = () => {
      if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || view.webContents.isDestroyed() || view.webContents.musicManagedChallenge || capturing) return;
      // Use Electron's capture visibility lifecycle for a tiny compositor frame.
      // The provider stays beneath the application; no native window is shown.
      capturing = true;
      view.webContents.setBackgroundThrottling(false);
      view.webContents.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: false, stayAwake: true })
        .catch(error => {
          if (!state.captureFailureLogged) {
            state.captureFailureLogged = true;
            runtimeLog(`music compositor capture unavailable: ${error?.message || error}`);
          }
        })
        .finally(() => { capturing = false; });
    };
    mediaPortalMusicHeartbeatTimer = setInterval(capture, 800);
    capture();
  }

  function mediaPortalProgressPayload(state, extra = {}) {
    const mode = String(state?.automationMode || '');
    const elapsedMs = Math.max(0, Date.now() - Number(state?.progressStartedAt || Date.now()));
    let percent = 5;
    let message = '正在连接下载站';
    let operation = 'parse';
    let kind = 'video';
    if (mode === 'video-parse') {
      const resultPhase = state?.phase === 'result';
      const previewPercent = Number(state?.previewDownloadPercent || 0);
      percent = previewPercent > 0
        ? Math.min(99, 94 + Math.round(previewPercent * 0.05))
        : (resultPhase ? Math.min(94, 34 + Math.round((elapsedMs / 45000) * 60)) : Math.min(32, 6 + Math.round((elapsedMs / 7000) * 26)));
      message = previewPercent > 0
        ? `正在下载临时预览 ${previewPercent}%`
        : (resultPhase
          ? (Number(state?.videoResultWaitCount || 0) > 0 ? '视频较长，下载站仍在生成结果' : '正在分析清晰度并生成预览')
          : '正在提交视频链接');
    } else if (mode === 'music-search') {
      kind = 'audio';
      operation = 'search';
      percent = Math.min(94, 6 + Math.round((elapsedMs / 30000) * 88));
      message = state?.automaticSecurityCheck
        ? '音乐站正在进行自动安全检查，完成后继续读取结果'
        : '正在读取歌曲名称、歌手和可下载版本';
    } else if (mode === 'music-preview') {
      kind = 'audio';
      operation = 'preview';
      percent = Math.min(94, 8 + Math.round((elapsedMs / 30000) * 86));
      message = '正在准备所选版本的试听音频';
    } else if (mode === 'music-download') {
      kind = 'audio';
      operation = 'download';
      percent = 0;
      message = state.automaticSecurityCheck ? '正在等待音乐站完成安全检查'
        : (state.waitingForFile ? '正在连接下载文件' : (state.musicDownloadMessage || '正在等待音乐站提供普通音质下载'));
    }
    return {
      requestId: Number(state?.requestId || 0),
      kind,
      operation,
      status: 'running',
      percent,
      message,
      reason: '',
      ...extra,
    };
  }

  function emitMediaPortalProgress(state, extra = {}) {
    sendMediaPortalEvent('media:portalProgress', mediaPortalProgressPayload(state, extra));
  }

  function startMediaPortalProgress(state) {
    clearMediaPortalProgressTimer();
    state.progressStartedAt = Date.now();
    if (String(state.automationMode || '').startsWith('music-') && !state.musicAbortController) {
      state.musicDeadlineAt = musicOperationDeadline(state.automationMode);
      state.musicAbortController = new AbortController();
      watchMusicDeadline(state, () => {
        if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
        state.musicAbortController.abort();
        clearMediaPortalInputTimer();
        runtimeLog(`music operation total timeout request=${state.requestId} mode=${state.automationMode}`);
        void completeMediaPortalAutomation(state, { ok: false, reason: musicOperationTimeoutReason(state) });
      });
    }
    emitMediaPortalProgress(state);
    mediaPortalProgressTimer = setInterval(() => {
      if (state.requestId !== mediaPortalRequestId) {
        clearMediaPortalProgressTimer();
        return;
      }
      emitMediaPortalProgress(state);
    }, 500);
    startMediaPortalMusicHeartbeat(state);
  }

  function finishMediaPortalProgress(state, ok, reason = '', message = '') {
    clearMediaPortalProgressTimer();
    const fallbackMessage = ok
      ? (state?.automationMode === 'video-parse'
        ? '视频解析完成'
        : (state?.automationMode === 'music-search'
          ? '音乐版本读取完成'
          : (state?.automationMode === 'music-preview' ? '试听已就绪' : '文件已开始下载')))
      : '自动处理未完成';
    emitMediaPortalProgress(state, {
      status: ok ? 'success' : 'error',
      percent: ok ? 100 : Math.min(99, mediaPortalProgressPayload(state).percent),
      message: String(message || fallbackMessage),
      reason: String(reason || ''),
    });
  }

  function waitForMediaPortalDownload(state, href) {
    state.waitingForFile = true;
    emitMediaPortalProgress(state);
    // A link supplied by the download action may omit an extension. The download
    // handler checks the response MIME and filename before accepting the file.
    if (href) services.browser.mediaPortalView.webContents.downloadURL(href);
  }

  function markMediaPortalDownloadStarted(webContents) {
    const state = mediaPortalInputState;
    if (webContents === services.browser.mediaPortalView?.webContents && state?.automationMode === 'music-download' && state.requestId === mediaPortalRequestId) {
      void completeMediaPortalAutomation(state, { ok: true, transferStarted: true });
    }
  }

  function clearMediaPortalPreviewCapture(result = null) {
    const capture = mediaPortalPreviewCapture;
    mediaPortalPreviewCapture = null;
    if (!capture) return;
    clearTimeout(capture.timeout);
    clearTimeout(capture.startTimeout);
    if (!result) capture.control?.cancel?.();
    if (!result && capture.item && !capture.item.isDestroyed?.()) {
      try { capture.item.cancel(); } catch {}
    }
    capture.resolve(result);
    musicDownloadQueue.wake();
  }

  function expectMediaPortalPopupDownload(webContents, timeoutMs = 15000) {
    if (!webContents || webContents.isDestroyed()) return;
    mediaPortalExpectedPopupDownloads.set(webContents, Date.now() + Math.max(1000, Number(timeoutMs) || 15000));
  }

  function consumeMediaPortalPopupDownload(webContents) {
    const deadline = Number(mediaPortalExpectedPopupDownloads.get(webContents) || 0);
    mediaPortalExpectedPopupDownloads.delete(webContents);
    return deadline >= Date.now();
  }

  function sanitizeRemoteMediaUrl(value) {
    const url = String(value || '').trim();
    if (!/^https?:\/\//i.test(url) || url.length > 4096) return '';
    return url;
  }

  function isExpectedMusicDownload(webContents, url) {
    const state = mediaPortalInputState;
    return !!url && state?.automationMode === 'music-download' && state.requestId === mediaPortalRequestId
      && webContents === services.browser.mediaPortalView?.webContents && state.expectedMusicDownloadUrl === url
      && !!services.transfer.mediaPortalDownloadTargets.get(webContents)?.taskId;
  }

  function sanitizeParsedMediaActions(actions, sourceUrl = '') {
    if (detectVideoProvider(sourceUrl)?.id !== 'douyin') return [];
    const expected = [
      { id: 'video', label: '视频', kind: 'video' },
      { id: 'backup', label: '备用下载', kind: 'video' },
      { id: 'audio', label: '音频', kind: 'audio' },
      { id: 'image', label: '封面图片', kind: 'image' },
    ];
    const incoming = new Map((Array.isArray(actions) ? actions : []).map((action) => [String(action?.id || ''), action]));
    const seenUrls = new Set();
    return expected.map((definition) => {
      const candidate = incoming.get(definition.id) || {};
      let href = sanitizeRemoteMediaUrl(candidate.href);
      if (href && seenUrls.has(href)) href = '';
      if (href) seenUrls.add(href);
      return {
        ...definition,
        href,
        candidateIndex: Number.isInteger(candidate.candidateIndex) ? candidate.candidateIndex : -1,
      };
    });
  }

  function sanitizeMusicResults(results) {
    if (!Array.isArray(results)) return [];
    const seen = new Set();
    const sanitized = [];
    for (const item of results) {
      const url = sanitizeRemoteMediaUrl(item?.url);
      let parsed;
      try { parsed = new URL(url); } catch { continue; }
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      if (host !== 'gequbao.com' || !/^\/music\/\d+(?:[/?#]|$)/i.test(parsed.pathname) || seen.has(url)) continue;
      seen.add(url);
      sanitized.push({
        id: String(sanitized.length + 1),
        url,
        title: String(item?.title || item?.label || '未命名歌曲').trim().slice(0, 120),
        artist: String(item?.artist || '').trim().slice(0, 120),
        label: String(item?.label || '').trim().slice(0, 180),
      });
      if (sanitized.length >= 60) break;
    }
    return sanitized;
  }

  function publicMediaPortalVideoPayload(parsed) {
    const {
      capturedDownloadUrl: _capturedDownloadUrl,
      capturedFilename: _capturedFilename,
      capturedLocalPath: _capturedLocalPath,
      promotedLocalPath: _promotedLocalPath,
      ...publicParsed
    } = parsed;
    const reusableLocalPath = [parsed.capturedLocalPath, parsed.promotedLocalPath]
      .map((value) => String(value || ''))
      .find((value) => value && fs.existsSync(value));
    return { ...publicParsed, previewCached: !!reusableLocalPath };
  }

  function applyCapturedMediaPortalPreview(parsed, captured) {
    if (!parsed || !captured) return;
    if (captured.embedded && captured.url) {
      parsed.embeddedPreview = true;
      parsed.previewUrl = '';
      parsed.capturedDownloadUrl = captured.url;
      parsed.capturedFilename = String(captured.filename || '').slice(0, 220);
      return;
    }
    if (!captured.url) return;
    parsed.previewUrl = captured.temporary ? String(captured.url || '') : sanitizeRemoteMediaUrl(captured.url);
    parsed.capturedFilename = String(captured.filename || '').slice(0, 220);
    parsed.capturedLocalPath = captured.temporary ? String(captured.localPath || '') : '';
    parsed.qualityLabel = String(captured.label || parsed.qualityLabel || '');
  }

  function publishMediaPortalVideo(state, parsed, { finalize = true } = {}) {
    if (finalize) mediaPortalInputState = null;
    mediaPortalParsedVideo = parsed.ok && parsed.downloadReady ? parsed : null;
    if (services.browser.mediaPortalView && !services.browser.mediaPortalView.webContents.isDestroyed() && !parsed.embeddedPreview) {
      services.browser.hideMediaPortalView(services.browser.mediaPortalView);
    }
    sendMediaPortalEvent('media:videoParsed', publicMediaPortalVideoPayload(parsed));
    finishMediaPortalProgress(state, parsed.ok && parsed.downloadReady, parsed.reason);
    services.browser.notifyMediaBrowserState({
      opening: false,
      autoFilled: true,
      autoSubmitted: true,
      parsed: parsed.ok,
      autoActionMissing: !parsed.ok || !parsed.downloadReady,
      qualityLabel: parsed.qualityLabel,
    });
  }

  function updatePublishedMediaPortalVideo(parsed) {
    if (!parsed?.ok || !parsed.downloadReady) return;
    mediaPortalParsedVideo = parsed;
    sendMediaPortalEvent('media:videoParsed', publicMediaPortalVideoPayload(parsed));
    services.browser.notifyMediaBrowserState({
      opening: false,
      parsed: true,
      autoActionMissing: false,
      qualityLabel: parsed.qualityLabel,
    });
  }

  function continueMediaPortalVideoResultWait(state, result = {}) {
    const reason = String(result.reason || 'automation-error');
    const waitCount = Number(state.videoResultWaitCount || 0);
    if (!shouldExtendMediaPortalVideoResultWait(reason, state.phase, waitCount)) return false;
    const view = services.browser.mediaPortalView;
    if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return false;
    state.videoResultWaitCount = waitCount + 1;
    state.retryCount = 0;
    state.visibilityNudgeCount = 0;
    state.automationRerunRequested = false;
    clearMediaPortalInputTimer();
    runtimeLog(`media portal video extended wait request=${state.requestId} attempt=${state.videoResultWaitCount} reason=${reason}`);
    emitMediaPortalProgress(state, {
      percent: 94,
      message: '视频较长，下载站仍在生成结果，玄念将继续等待',
      reason: '',
    });
    scheduleMediaPortalVisibilityNudge(state, view, {
      delayMsOverride: 0,
      visibleMsOverride: 420,
      rerunAfterWake: true,
    });
    return true;
  }

  function recoverMediaPortalVideoAutomation(state, result = {}) {
    const reason = String(result.reason || 'automation-error');
    const recoveryCount = Number(state.videoRecoveryCount || 0);
    if (!shouldRetryMediaPortalVideoAutomation(reason, recoveryCount)) return false;
    const view = services.browser.mediaPortalView;
    if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return false;
    state.videoRecoveryCount = recoveryCount + 1;
    state.retryCount = 0;
    state.loadRetryCount = 0;
    state.phase = 'input';
    state.previewDownloadPercent = 0;
    state.visibilityNudgeCount = 0;
    state.automationRerunRequested = false;
    clearMediaPortalInputTimer();
    runtimeLog(`media portal video recovery request=${state.requestId} attempt=${state.videoRecoveryCount} reason=${reason}`);
    emitMediaPortalProgress(state, {
      percent: Math.min(72, 34 + state.videoRecoveryCount * 12),
      message: `下载站响应不完整，正在自动恢复（${state.videoRecoveryCount}）`,
      reason: '',
    });
    setTimeout(() => {
      if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
      services.browser.loadMediaPortalPage(view, state, state.portalUrl, {
        reload: true,
        reason: `video-recovery-${state.videoRecoveryCount}`,
      });
    }, 420);
    return true;
  }

  async function completeMediaPortalAutomation(state, result = {}) {
    if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || state.completing) return;
    if (state.providerRetryPending) return;
    const mode = state.automationMode;
    if (mode === 'music-search' && !state.musicDeadlineExpired) {
      // The page can finish rendering while an earlier extraction is timing out.
      // Read the current document once more before publishing a terminal failure.
      try {
        const snapshot = await readMusicSnapshot(services.browser.mediaPortalView.webContents, state.musicAbortController?.signal);
        if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || state.completing) return;
        if (snapshot?.results?.length && isMusicSearchDocument(snapshot.url, state.portalUrl)) result = { ok: true, results: snapshot.results };
        else if (result.ok && !isMusicSearchDocument(snapshot?.url, state.portalUrl)) return;
      } catch {}
    }
    if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || state.completing) return;
    clearMediaPortalResultSyncTimer();
    clearMediaPortalMusicResultSyncTimer();
    clearMediaPortalVisibilityNudgeTimer();
    const view = services.browser.mediaPortalView;
    const humanVerification = String(result.reason || '') === 'human-verification'
      && String(mode || '').startsWith('music-');
    if (humanVerification) {
      // CAPTCHA cannot and must not be automated. Ask once, keep the exact portal session,
      // and resume the original request automatically after the user completes verification.
      view.webContents.musicVerificationDocumentId = state.requestId;
      suspendMusicForVerification(state, !!result.managedCheck);
      return;
    }
    if (mode === 'video-parse') {
      if (!result.ok && continueMediaPortalVideoResultWait(state, result)) return;
      if (!result.ok && recoverMediaPortalVideoAutomation(state, result)) return;
      if (state.completing) return;
      state.completing = true;
      const parsed = {
        requestId: state.requestId,
        ok: !!result.ok,
        sourceUrl: state.value,
        portalUrl: state.portalUrl,
        previewUrl: sanitizeRemoteMediaUrl(result.previewUrl),
        title: sanitizeMediaVideoTitle(result.title, state.originalSourceText || state.value),
        downloadReady: !!result.downloadReady,
        downloadActionReady: !!result.downloadActionReady,
        qualityLabel: String(result.qualityLabel || '').trim().slice(0, 120),
        qualityHref: sanitizeRemoteMediaUrl(result.qualityHref),
        candidateCount: Math.max(0, Math.min(12, Number(result.candidateCount || 0))),
        qualityOptions: Array.isArray(result.qualityOptions) ? result.qualityOptions.slice(0, 8).map((option) => ({
          label: String(option?.label || '').trim().slice(0, 240),
          href: sanitizeRemoteMediaUrl(option?.href),
        })) : [],
        mediaActions: sanitizeParsedMediaActions(result.mediaActions, state.value),
        reason: String(result.reason || ''),
        embeddedPreview: false,
        capturedDownloadUrl: '',
        capturedFilename: '',
        capturedLocalPath: '',
        promotedLocalPath: '',
      };
      runtimeLog(`media portal parsed result preview=${parsed.previewUrl ? (services.transfer.isDirectMediaActionUrl(parsed.previewUrl) ? 'media' : 'non-media') : 'none'} actions=${parsed.mediaActions.map((action) => `${action.id}:${action.href && services.transfer.isDirectMediaActionUrl(action.href) ? 'media' : (Number(action.candidateIndex ?? -1) >= 0 ? 'candidate' : 'none')}`).join(',')}`);
      const canResolveBilibiliQualities = !!bilibiliViewApiUrl(state.value)
        || !!bilibiliProgressiveApiUrl(state.value, 80);
      if (canResolveBilibiliQualities) {
        const bilibiliResult = await resolveBilibiliProgressiveResult(services.browser.mediaPortalView?.webContents, state.value);
        if (state.requestId !== mediaPortalRequestId) return;
        if (bilibiliResult.reason) {
          parsed.ok = false;
          parsed.downloadReady = false;
          parsed.downloadActionReady = false;
          parsed.previewUrl = '';
          parsed.qualityHref = '';
          parsed.qualityOptions = [];
          parsed.mediaActions = [];
          parsed.candidateCount = 0;
          parsed.reason = bilibiliResult.reason;
        } else if (bilibiliResult.options.length) {
          parsed.ok = true;
          parsed.downloadReady = true;
          parsed.reason = '';
          parsed.qualityOptions = bilibiliResult.options;
          parsed.candidateCount = bilibiliResult.options.length;
          parsed.qualityLabel = String(bilibiliResult.options[0].label || parsed.qualityLabel || '最高可用画质');
          parsed.qualityHref = sanitizeRemoteMediaUrl(bilibiliResult.options[0].href);
          parsed.downloadActionReady = true;
          parsed.mediaActions = [];
        }
      }
      if (parsed.ok && parsed.downloadReady) {
        // Make the verified result actionable immediately. Preview capture is optional and
        // may take much longer than parsing on large source videos.
        publishMediaPortalVideo(state, parsed);
        const previewPromise = services.preview.prepareMediaPortalVideoPreview(state, parsed).then((captured) => {
          applyCapturedMediaPortalPreview(parsed, captured);
          return captured;
        });
        mediaPortalPreviewPromises.set(parsed, previewPromise);
        try {
          await previewPromise;
        } finally {
          mediaPortalPreviewPromises.delete(parsed);
        }
        if (state.requestId !== mediaPortalRequestId) return;
        if (!parsed.previewUrl && !parsed.embeddedPreview) {
          emitMediaPortalProgress(state, { percent: 98, message: '正在从备用渠道补充视频预览' });
          const alternate = await services.preview.prepareAlternateMediaPortalPreview(state);
          if (state.requestId !== mediaPortalRequestId) return;
          if (alternate?.url) {
            parsed.previewUrl = alternate.url;
            parsed.qualityLabel = String(alternate.label || parsed.qualityLabel || '备用预览');
          }
        }
        if (parsed.previewUrl || parsed.embeddedPreview) updatePublishedMediaPortalVideo(parsed);
        if (!mediaPortalInputState && !services.transfer.activeMediaPortalDownloads) services.browser.scheduleMediaPortalIdleDestroy();
        return;
      }
      publishMediaPortalVideo(state, parsed);
    } else if (mode === 'music-search') {
      if (state.completing) return;
      state.completing = true;
      const results = sanitizeMusicResults(result.results);
      const searchSucceeded = !!result.ok && results.length > 0;
      if (!searchSucceeded && !state.musicDeadlineExpired && String(result.reason || '') === 'search-timeout' && Number(state.visibilityRetryCount || 0) < 2) {
        state.completing = false;
        state.visibilityRetryCount = Number(state.visibilityRetryCount || 0) + 1;
        state.visibilityNudgeCount = 0;
        state.progressStartedAt = Date.now();
        runtimeLog(`music search extraction retry ${state.visibilityRetryCount}/2`);
        emitMediaPortalProgress(state, { percent: 72, message: '正在激活后台页面并重新读取音乐结果' });
        try {
          await executeMusicPageScript(services.browser.mediaPortalView.webContents, `(() => {
          window.dispatchEvent(new Event('focus'));
          window.dispatchEvent(new Event('resize'));
          document.dispatchEvent(new Event('visibilitychange'));
          document.querySelector('main,body')?.getBoundingClientRect();
          return document.visibilityState;
        })()`, state.musicAbortController?.signal);
        } catch {}
        scheduleMediaPortalInput();
        return;
      }
      state.musicAbortController?.abort();
      mediaPortalInputState = null;
      sendMediaPortalEvent('media:musicResults', {
        requestId: state.requestId,
        ok: searchSucceeded,
        query: state.value,
        results,
        reason: String(result.reason || ''),
      });
      finishMediaPortalProgress(state, searchSucceeded, String(result.reason || ''));
      services.browser.notifyMediaBrowserState({
        requestId: state.requestId,
        automationMode: mode,
        opening: false,
        musicResultsReady: results.length > 0,
        autoActionMissing: results.length === 0,
        ...(searchSucceeded ? { verificationPending: false, verificationRequired: false, verificationCompleted: true } : {}),
      });
    } else if (mode === 'music-preview') {
      state.completing = true;
      state.musicAbortController?.abort();
      mediaPortalInputState = null;
      const previewUrl = sanitizeRemoteMediaUrl(result.previewUrl);
      const previewSucceeded = !!result.ok && !!previewUrl;
      sendMediaPortalEvent('media:musicPreviewReady', {
        requestId: state.requestId,
        ok: previewSucceeded,
        resultUrl: state.portalUrl,
        previewUrl,
        reason: String(result.reason || (previewSucceeded ? '' : 'preview-unavailable')),
      });
      finishMediaPortalProgress(state, previewSucceeded, String(result.reason || ''));
      services.browser.notifyMediaBrowserState({
        opening: false,
        musicPreviewReady: previewSucceeded,
        autoActionMissing: !previewSucceeded,
      });
    } else if (mode === 'music-download') {
      if (result.ok && !result.transferStarted) {
        try {
          waitForMediaPortalDownload(state, sanitizeRemoteMediaUrl(result.href));
          return;
        } catch {
          result = { ok: false, reason: 'download-action-missing' };
        }
      }
      state.completing = true;
      state.musicAbortController?.abort();
      mediaPortalInputState = null;
      if (!result.ok) {
        if (view && !view.webContents.isDestroyed()) view.webContents.musicDownloadExpired = true;
        services.downloads.failMediaPortalPendingTask(view?.webContents);
        finishMediaPortalProgress(state, false, String(result.reason || 'download-action-missing'));
      } else {
        finishMediaPortalProgress(state, true, '', '普通音质文件已开始下载');
      }
      services.browser.notifyMediaBrowserState({
        opening: false,
        autoDownloadStarted: !!result.ok,
        autoActionMissing: !result.ok,
        automationStage: 'music-download',
        failureReason: result.ok ? '' : String(result.reason || 'download-action-missing'),
        qualityLabel: '普通音质',
        ...(result.ok ? { requestId: state.requestId, verificationPending: false, verificationRequired: false, verificationCompleted: true } : {}),
      });
    }
    if (!services.transfer.activeMediaPortalDownloads && !mediaPortalInputState) {
      if (services.browser.mediaPortalView && !services.browser.mediaPortalView.webContents.isDestroyed()) services.browser.hideMediaPortalView(services.browser.mediaPortalView);
      services.browser.scheduleMediaPortalIdleDestroy();
    }
  }

  function scheduleMediaPortalInput() {
    clearMediaPortalInputTimer();
    const view = services.browser.mediaPortalView;
    const state = mediaPortalInputState;
    if (!view || view.webContents.isDestroyed() || !state || state.waitingForFile || state.requestId !== mediaPortalRequestId) return;
    if (state.automationRunning) {
      state.automationRerunRequested = true;
      return;
    }
    services.browser.mediaPortalInputTimer = setTimeout(async () => {
      if (!services.browser.mediaPortalView || services.browser.mediaPortalView.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
      if (state.providerRetryPending) state.providerRetryPending = false;
      state.automationRunning = true;
      state.automationRerunRequested = false;
      services.browser.keepMediaPortalWorkerVisible(view);
      if (String(state.automationMode || '').startsWith('music-') && view.webContents.musicManagedChallenge) {
        // The provider owns navigation until it clears verification. A challenge
        // may temporarily change the URL of the requested search.
        state.automationRunning = false;
        return;
      }
      const detailFrame = state.automationMode === 'music-download' && isMusicSearchDocument(view.webContents.getURL(), state.portalUrl)
        ? readyMusicFrame(view.webContents) : undefined;
      if (String(state.automationMode || '').startsWith('music-') && view.webContents.isLoading() && !detailFrame) {
        state.automationRunning = false;
        scheduleMediaPortalInput();
        return;
      }
      if (state.automationMode === 'music-search' && !isMusicSearchDocument(view.webContents.getURL(), state.portalUrl)) {
        state.automationRunning = false;
        if (!view.webContents.isLoading()) services.browser.loadMediaPortalPage(view, state, state.portalUrl, { reason: 'music-search-document' });
        return;
      }
      if (state.automationMode === 'music-search') {
        // The search URL already contains the query. Read the site normally;
        // parser input automation would modify the security-check document too.
        state.automationRunning = false;
        startMediaPortalMusicResultSync(state, view);
        return;
      }
      scheduleMediaPortalVisibilityNudge(state, view);
      const script = buildPortalScript({
        mode: state.automationMode,
        phase: state.phase || '',
        value: state.value || '',
        musicDownloadRequestId: state.requestId,
        expectedMusicDownloadUrl: state.expectedMusicDownloadUrl || '',
        nativeSubmit: state.automationMode === 'video-parse' && state.phase !== 'result',
        timeoutMs: state.automationMode === 'video-parse' && state.phase === 'result'
          ? (Number(state.videoResultWaitCount || 0) > 0
            ? MEDIA_PORTAL_VIDEO_EXTENDED_RESULT_TIMEOUT_MS
            : MEDIA_PORTAL_VIDEO_RESULT_TIMEOUT_MS)
          : (state.automationMode === 'music-download' ? 55000 : (state.automationMode === 'music-search' && state.visibilityRetryCount ? 15000 : 30000)),
      }, scoreMediaDownloadQualityLabel);
      try {
        const result = String(state.automationMode || '').startsWith('music-')
          ? await executeMusicPageScript(view.webContents, script, state.musicAbortController?.signal, detailFrame)
          : await view.webContents.executeJavaScript(script, true);
        if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
        if (state.automationMode === 'music-download' && result?.continueMusicDownload) {
          if (result.readyMusicHref) {
            const current = view.webContents.getURL();
            const url = URL.parse(sanitizeRemoteMediaUrl(result.readyMusicHref));
            if (!isGequbaoMusicUrl(current) || !isGequbaoMusicUrl(state.portalUrl)
              || new URL(current).pathname.replace(/\/$/, '') !== new URL(state.portalUrl).pathname.replace(/\/$/, '')
              || !url || url.username || url.password || !(url.protocol === 'https:' || services.transfer.isDirectMediaActionUrl(url.href))) {
              await completeMediaPortalAutomation(state, { ok: false, reason: 'download-connection-failed' });
              return;
            }
            state.expectedMusicDownloadUrl = url.href;
          }
          if (result.progressMessage) state.musicDownloadMessage = result.progressMessage;
          if (result.clicked) runtimeLog(`music download action request=${state.requestId} action=${String(result.progressMessage || '').slice(0, 85)}`);
          state.automationRerunRequested = true;
          return;
        }
        if (result?.continueAutomation) {
          if (result.nativeSubmitRequired) {
            const current = () => isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId);
            try {
              await services.browser.dispatchTrustedMediaPortalDownloadClick(view, current, state);
              if (!current()) return;
            } catch (error) {
              if (!current()) return;
              runtimeLog(`media portal trusted submit failed request=${state.requestId}: ${error?.message || error}`);
              await completeMediaPortalAutomation(state, { ok: false, reason: 'parse-action-missing' });
              return;
            }
          }
          state.phase = String(result.nextPhase || 'result');
          const actionLabel = String(result.actionLabel || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          runtimeLog(`media portal automation submitted request=${state.requestId} mode=${state.automationMode} phase=${state.phase} action=${actionLabel || '-'}`);
          if (state.automationMode === 'video-parse' && state.phase === 'result') {
            emitMediaPortalProgress(state, {
              percent: 62,
              message: '后台搜索已提交，正在等待下载站返回结果',
              reason: '',
            });
            // The first result frame is where Seekin-like pages commonly defer real parsing.
            // Wake that frame immediately in the background before starting normal polling.
            scheduleMediaPortalVisibilityNudge(state, view, {
              delayMsOverride: 0,
              visibleMsOverride: MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS,
            });
            startMediaPortalVideoResultSync(state, view);
          }
          services.browser.notifyMediaBrowserState({ opening: true, automationStage: state.phase });
          state.automationRerunRequested = true;
          return;
        }
        await completeMediaPortalAutomation(state, result || {});
      } catch (error) {
        if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
        if (error?.code === 'music-page-loading' || error?.code === 'music-page-navigation') {
          state.automationRerunRequested = true;
          return;
        }
        if (error?.code === 'music-operation-cancelled') return;
        state.retryCount = Number(state.retryCount || 0) + 1;
        if (state.retryCount <= 3) {
          if (state.automationMode === 'video-parse' && state.phase !== 'result' && view.webContents.getURL() !== state.portalUrl) {
            state.phase = 'result';
          }
          state.automationRerunRequested = true;
          return;
        }
        runtimeLog(`media portal automation failed: ${error?.message || error}`);
        await completeMediaPortalAutomation(state, { ok: false, reason: 'automation-error' });
      } finally {
        state.automationRunning = false;
        if (isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) && state.automationRerunRequested) {
          state.automationRerunRequested = false;
          scheduleMediaPortalInput();
        }
      }
    }, 320);
  }

  function openForegroundMediaPortal(url, downloadTarget, sourceText, autoSubmit, collection, quality, mode, originalSourceText) {
    const kind = String(mode || '').startsWith('music-') || isGequbaoMusicUrl(url) ? 'audio' : 'video';
    return musicDownloadQueue.openForeground(kind, () =>
      services.browser.openMediaPortal(url, downloadTarget, sourceText, autoSubmit, collection, quality, mode, originalSourceText));
  }

  function startQueuedMusicDownload(job) {
    try {
      const opened = services.browser.openMediaPortal(job.url, job.location, '', false, job.collection, '', 'music-download');
      if (opened?.ok && services.browser.mediaPortalView && !services.browser.mediaPortalView.webContents.isDestroyed()) {
        // Claiming a transfer clears the target's taskId. Keep the queue's ID immutable.
        services.transfer.bindMediaDownloadTarget(services.browser.mediaPortalView.webContents, { ...job, kindHint: 'audio' });
        services.downloads.notifyMediaDownloadProgress(services.downloads.mediaPortalPendingTask(job, 'preparing', { requestId: opened.requestId, sourceUrl: job.url }));
        return;
      }
    } catch (error) { runtimeLog(`music download queue failed to open song: ${error.message || error}`); }
    services.downloads.notifyMediaDownloadProgress(services.downloads.mediaPortalPendingTask(job, 'error'));
  }

  function downloadMediaMusicResult(url, downloadTarget = 'download', collection = '', preferredName = '') {
    const value = String(url || '').trim();
    if (!isGequbaoMusicUrl(value)) return false;
    const job = {
      url: value,
      location: downloadTarget === 'favorite' ? 'favorite' : 'download',
      collection: String(collection || '').trim(),
      preferredName: String(preferredName || '').trim().slice(0, 160),
      taskId: `music-${crypto.randomUUID()}`,
      taskName: String(preferredName || '普通音质音乐').trim().slice(0, 180),
    };
    services.downloads.notifyMediaDownloadProgress(services.downloads.mediaPortalPendingTask(job, 'queued'));
    return { ok: true, queued: musicDownloadQueue.add(job), taskId: job.taskId };
  }

  function previewMediaMusicResult(url) {
    const value = String(url || '').trim();
    if (!isGequbaoMusicUrl(value)) return false;
    return openForegroundMediaPortal(value, 'download', '', false, '', '', 'music-preview');
  }

  function requestGequbaoMusicPage(url, onProgress = null, redirects = 0) {
    const value = String(url || '').trim();
    if (!isGequbaoMusicUrl(value)) return Promise.reject(new Error('歌曲链接无效'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, body = '') => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve(body);
      };
      const request = https.get(value, {
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Referer: 'https://www.gequbao.com/',
          'User-Agent': `XuanNian/${app.getVersion()}`,
        },
      }, (response) => {
        const location = response.headers.location;
        if (location && response.statusCode >= 300 && response.statusCode < 400 && redirects < 5) {
          response.resume();
          try {
            const redirected = new URL(location, value).toString();
            requestGequbaoMusicPage(redirected, onProgress, redirects + 1).then(resolve, reject);
            settled = true;
          } catch {
            finish(new Error('歌词页面跳转地址无效'));
          }
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          response.resume();
          finish(new Error(`歌词页面返回 ${response.statusCode}`));
          return;
        }
        let body = '';
        let receivedBytes = 0;
        const totalBytes = Math.max(0, Number(response.headers['content-length'] || 0));
        try { onProgress?.({ receivedBytes, totalBytes }); } catch {}
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
          receivedBytes += Buffer.byteLength(chunk);
          try { onProgress?.({ receivedBytes, totalBytes }); } catch {}
          if (receivedBytes > 2 * 1024 * 1024) {
            response.destroy(new Error('歌词页面内容过大'));
          }
        });
        response.on('end', () => finish(null, body));
        response.on('error', (error) => finish(error));
      });
      request.setTimeout(15000, () => request.destroy(new Error('歌词下载超时')));
      request.on('error', (error) => finish(error));
    });
  }

  async function downloadMediaMusicLyrics(url, preferredName = '') {
    const value = String(url || '').trim();
    if (!isGequbaoMusicUrl(value)) return { ok: false, reason: '歌曲链接无效' };
    const baseName = String(preferredName || '未命名歌曲').trim() || '未命名歌曲';
    const lyricsName = /歌词$/u.test(baseName) ? baseName : `${baseName}歌词`;
    const filename = services.downloads.sanitizeDownloadFilename(`${lyricsName}.lrc`);
    let destination = '';
    const taskId = `lyrics-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    let receivedBytes = 0;
    let totalBytes = 0;
    const progressTask = (status, overrides = {}) => ({
      id: taskId,
      name: filename,
      path: destination,
      location: 'downloads',
      status,
      receivedBytes,
      totalBytes,
      percent: totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((receivedBytes / totalBytes) * 100))) : 0,
      updatedAt: Date.now(),
      ...overrides,
    });
    services.downloads.notifyMediaDownloadProgress(progressTask('preparing'));
    try {
      const { downloadPath } = services.downloads.mediaDirectories();
      const directory = ensureMediaDestination(downloadPath, 'audio');
      destination = services.downloads.uniqueMediaDownloadPath(directory,filename);
      const html = await requestGequbaoMusicPage(value, (progress) => {
        receivedBytes = Math.max(0, Number(progress?.receivedBytes || 0));
        totalBytes = Math.max(0, Number(progress?.totalBytes || 0));
        services.downloads.notifyMediaDownloadProgress(progressTask('downloading'));
      });
      const lyrics = extractGequbaoLyrics(html);
      if (!lyrics) {
        services.downloads.notifyMediaDownloadProgress(progressTask('error'));
        return { ok: false, reason: '该版本暂无可下载歌词' };
      }
      await fs.promises.writeFile(destination, lyrics, { encoding: 'utf8', flag: 'wx' });
      const fileSize = Buffer.byteLength(lyrics);
      const completedTask = progressTask('completed', {
        receivedBytes: fileSize,
        totalBytes: fileSize,
        percent: 100,
      });
      services.downloads.rememberCompletedMediaDownload(completedTask);
      services.downloads.notifyMediaDownloadProgress(completedTask);
      services.downloads.notifyMediaDownloadsChanged({ status: 'completed', path: destination, favorite: false });
      services.downloads.showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: false });
      return { ok: true, path: destination, name: path.basename(destination) };
    } catch (error) {
      runtimeLog(`music lyrics download failed: ${error?.message || error}`);
      services.downloads.notifyMediaDownloadProgress(progressTask('error'));
      services.downloads.showMediaDownloadNotification({ status: 'error', name: filename });
      return { ok: false, reason: !destination || ['ENOSPC','EROFS','EACCES','EPERM'].includes(error.code)
        ? '下载目录无法写入，请在设置中更换目录' : '歌词下载失败，请检查网络后重试' };
    }
  }

  async function openHighQualityMusic(query = '', downloadTarget = 'download', collection = '') {
    const value = String(query || '').trim().slice(0, 240);
    if (!value) return { ok: false, reason: '缺少歌曲名称' };
    let client = process.platform === 'win32' ? findInstalledMusicClient() : null;
    if (process.platform === 'win32' && client?.id !== 'quark' && typeof app.getApplicationInfoForProtocol === 'function') {
      try {
        const info = await app.getApplicationInfoForProtocol('qkclouddrive://activate');
        const executablePath = String(info?.path || '').trim();
        if (executablePath && fs.existsSync(executablePath)) {
          client = {
            id: 'quark',
            label: '夸克',
            url: 'https://pan.quark.cn/',
            executablePath,
          };
        }
      } catch {}
    }
    const searchUrl = highQualityMusicSearchUrl(value);
    clipboard.writeText(value);
    if (client?.id === 'quark' && client.executablePath) {
      const launched = await new Promise((resolve) => {
        let child;
        try {
          child = spawn(client.executablePath, musicClientLaunchArguments(client, value), {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
        } catch (error) {
          resolve({ ok: false, error });
          return;
        }
        let settled = false;
        const finish = (result) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        child.once('spawn', () => {
          child.unref();
          finish({ ok: true });
        });
        child.once('error', (error) => finish({ ok: false, error }));
        setTimeout(() => finish({ ok: false, error: new Error('夸克启动超时') }), 2500).unref?.();
      });
      if (launched.ok) {
        return {
          ok: true,
          target: client.id,
          label: client.label,
          taskId: '',
          message: '已在夸克中搜索，外部下载的文件请在夸克中查看',
        };
      }
      runtimeLog('open high quality music client failed: ' + (launched.error?.message || launched.error || 'unknown'));
    }
    try {
      await shell.openExternal(searchUrl);
      return {
        ok: true,
        target: 'web',
        label: '高清资源搜索页',
        taskId: '',
        message: '已打开高清资源搜索页，外部下载的文件请在浏览器中查看',
      };
    } catch (error) {
      runtimeLog('open high quality music search failed: ' + (error?.message || error));
      return { ok: false, reason: '高清音质入口暂时无法打开' };
    }
  }

  ipcMain.handle('media:openPortal', (_event, url, downloadTarget = 'download', sourceText = '', autoSubmit = false, collection = '', qualityPreference = '', automationMode = '', originalSourceText = '') => (
    openForegroundMediaPortal(url, downloadTarget, sourceText, autoSubmit, collection, qualityPreference, automationMode, originalSourceText)
  ));
  ipcMain.handle('media:resetPortal', (_event, kind = '') => resetMediaPortalAutomation(kind));
  ipcMain.handle('media:bilibiliSessionStatus', () => bilibiliSessionStatus(services.browser.mediaPortalView?.webContents));
  ipcMain.handle('media:downloadParsedVideo', (_event, downloadTarget = 'download', collection = '', selection = 0) => {
    runtimeLog(`media:downloadParsedVideo invoked target=${downloadTarget === 'favorite' ? 'favorite' : 'download'} selection=${String(selection).slice(0, 32)}`);
    return services.preview.downloadParsedMediaVideo(downloadTarget, collection, selection);
  });
  ipcMain.handle('media:resumeAfterVerification', () => ({
    ok: resumeMediaPortalAfterVerification(),
  }));
  ipcMain.handle('media:downloadMusicResult', (_event, url, downloadTarget = 'download', collection = '', preferredName = '') => (
    downloadMediaMusicResult(url, downloadTarget, collection, preferredName)
  ));
  ipcMain.handle('media:previewMusicResult', (_event, url) => previewMediaMusicResult(url));
  ipcMain.handle('media:downloadMusicLyrics', (_event, url, preferredName = '') => downloadMediaMusicLyrics(url, preferredName));
  ipcMain.handle('media:openHighQualityMusic', (_event, query = '', downloadTarget = 'download', collection = '') => openHighQualityMusic(query, downloadTarget, collection));

  return {
    mediaPortalPreviewPromises, musicDownloadQueue, mediaPortalExpectedPopupDownloads,
    MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS, MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS,
    resolveBilibiliProgressiveDownload, clearMediaPortalInputTimer,
    clearMediaPortalResultSyncTimer, clearMediaPortalMusicResultSyncTimer,
    startMediaPortalMusicResultSync, clearMediaPortalVisibilityNudgeTimer,
    clearMediaPortalVerificationMonitor, retireMusicVerificationDocument,
    suspendMusicForVerification, clearMediaPortalProgressTimer, emitMediaPortalProgress,
    startMediaPortalProgress, markMediaPortalDownloadStarted, clearMediaPortalPreviewCapture,
    expectMediaPortalPopupDownload, consumeMediaPortalPopupDownload, sanitizeRemoteMediaUrl,
    isExpectedMusicDownload, sanitizeParsedMediaActions, publishMediaPortalVideo,
    updatePublishedMediaPortalVideo, completeMediaPortalAutomation, scheduleMediaPortalInput,
    get mediaPortalRequestId() { return mediaPortalRequestId; },
    set mediaPortalRequestId(value) { mediaPortalRequestId = value; },
    get mediaPortalInputState() { return mediaPortalInputState; },
    set mediaPortalInputState(value) { mediaPortalInputState = value; },
    get mediaPortalParsedVideo() { return mediaPortalParsedVideo; },
    set mediaPortalParsedVideo(value) { mediaPortalParsedVideo = value; },
    get mediaPortalPreviewCapture() { return mediaPortalPreviewCapture; },
    set mediaPortalPreviewCapture(value) { mediaPortalPreviewCapture = value; },
    get mediaPortalVerificationResume() { return mediaPortalVerificationResume; },
  };
};
