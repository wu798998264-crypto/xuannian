const { app, BrowserWindow, ipcMain, dialog, globalShortcut, clipboard, desktopCapturer, screen, Menu, nativeImage, shell } = require('electron');
const { Notification, WebContentsView, nativeTheme } = require('electron');
const { createApplicationWindow } = require('./application-window');
const localAudioPreview = require('./media-audio-preview').createAudioPreview();
const macHotkeys = require('./mac-hotkeys');
const { createMacShortcutRegistry } = require('./mac-shortcut-registry');
const { applyNoteOrder } = require('./note-order');
const { attachEditableContextMenu } = require('./editable-context-menu');
const { buildMusicPageSnapshotScript, isMusicSearchDocument } = require('./music-page');
const { musicOperationDeadline, musicOperationTimeoutReason, executeMusicPageScript } = require('./music-operation');
const { createMusicDownloadQueue } = require('./music-download-queue');
const MUSIC_PAGE_SNAPSHOT_SCRIPT = buildMusicPageSnapshotScript({ observe: true });
const {
  quickWindowPlatformOptions,
  configureQuickWindowPlatform,
  showQuickWindowPlatform,
} = require('./quick-window-policy');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { execFile, execFileSync, spawn, spawnSync } = require('child_process');
const { Tray } = require('electron');
const { autoUpdater } = require('electron-updater');
const {
  CoalescedAtomicJsonWriter,
  readJsonWithRecoverySync,
  writeJsonAtomicSync,
} = require('./data-persistence');
const { mergeImportedFavorites, favoriteContentCounts } = require('./favorites-backup');
const { exportFavoritesArchive, importFavoritesArchive } = require('./favorites-package');
const { writeMacFilesToClipboard } = require('./mac-file-clipboard');
const { FileSearchService, fileTypeForPath } = require('./file-search');
const {
  copyMediaToFavorites,
  createMediaCollection,
  deleteMediaCollection,
  detectVideoProvider,
  bilibiliEpisodeId,
  bilibiliPlaybackAccess,
  bilibiliProgressiveOptions,
  bilibiliProgressiveApiUrl,
  bilibiliViewApiUrl,
  isAllowedPortalUrl,
  isLyricsPath,
  invalidateMediaListCache,
  listMediaCollections,
  listMediaFiles,
  mediaCollectionDirectory,
  mediaKindForPath,
  movePathAcrossVolumes,
  moveMediaToCollection,
  musicSearchUrl,
  renameMediaCollection,
  sanitizeCollectionName,
  sanitizeMediaVideoTitle,
  scoreMediaDownloadQualityLabel,
} = require('./media-library');
const {
  buildPortalScript,
  classifyMediaPortalPopup,
  isCurrentMediaPortalRequest,
  isHttpUrl,
  isMediaUrl,
  mediaPortalLoadFailureAction,
  selectMediaPreviewOption,
  shouldExtendMediaPortalVideoResultWait,
  shouldRetryMediaPortalVideoAutomation,
} = require('./media-portal-automation');
const {
  findInstalledMusicClient,
  highQualityMusicSearchUrl,
  musicClientLaunchArguments,
} = require('./media-app-launcher');
const {
  createMediaDownloadControl,
  isMediaDownloadCancelled,
} = require('./media-download-control');
const {
  extractGequbaoLyrics,
  isGequbaoMusicUrl,
} = require('./music-lyrics');
const { writeVideoCover } = require('./media-cover');
const { createFeed: createQuickRecordFeed } = require('./quick-records');
const { createRecordEncoder } = require('./record-encoding');
const { changeNote } = require('./note-changes');
const encodeRecordSnapshot = createRecordEncoder();
const { createMediaDownloads } = require('./media-downloads');
const { physicalKey, prepareUpgradeCheckpoint } = require('./upgrade-checkpoint');

let mainWindow;
let mainRecordFeed = createQuickRecordFeed();
let mainWindowDataReady = false;
let pendingMainRefresh = '';
let mainNotesDirty = false;
let mainNoteFeed = createQuickRecordFeed();
let quickNoteFeed = createQuickRecordFeed();
let quickWindow;
let quickWindowEditorMode = false;
let quickWindowNormalBounds = null;
let dataRevision = 0;
let quickWindowRevision = -1;
let quickRecordFeed = createQuickRecordFeed();
let quickWindowNeedsSnapshot = false;
let quickWindowPrewarmTimer = null;
let quickWindowDataDirty = false;
let quickOutsideCloseTimer = null;
let quickOutsideCloseChecking = false;
let quickWindowFocusedOnce = false;
let screenshotWindow;
const stickyWindows = new Set();
const stickyDraftWindows = new Set();
const stickyMoveSessions = new Map();
const stickyResizeSessions = new Map();
const stickyAspectRatios = new Map();
const stickyNoteWindows = new Map();
let prewarmedStickyDraftWindow = null;
let stickyDraftPrewarmTimer = null;
let startupDataProtectionComplete = false;
const STICKY_FREE_GRID_ITEM_SIZE = 112;
const STICKY_FREE_GRID_GAP = 8;
const STICKY_FREE_GRID_COLUMNS = 3;
const STICKY_FREE_GRID_HORIZONTAL_EXTRA = 44;
const STICKY_FREE_GRID_DEFAULT_WIDTH =
  STICKY_FREE_GRID_ITEM_SIZE * STICKY_FREE_GRID_COLUMNS
  + STICKY_FREE_GRID_GAP * (STICKY_FREE_GRID_COLUMNS - 1)
  + STICKY_FREE_GRID_HORIZONTAL_EXTRA;
const STICKY_FREE_GRID_DEFAULT_HEIGHT = 360;
let tray;
let isQuitting = false;
let updateCheckTimer = null;
let updateCheckInFlight = false;
let updateDownloadFlight = null;
let releaseFetch;
let installedUpdaterInitialized = false;
let portableUpdateDownload = null;
let lastUpdateLogKey = '';
let lastUpdateBroadcastAt = 0;
let alwaysOnTop = false;
let quickHotkey = 'Ctrl+Alt+X';
let screenshotHotkey = 'Ctrl+Alt+D';
let quickStickyHotkey = 'Ctrl+Alt+S';
let fileSearchHotkey = 'Ctrl+Alt+A';
let fileSearchService = null;
let lastQuickToggleAt = 0;
let lastPasteTargetHwnd = '';
let lastPasteTargetAt = 0;
let pendingCompositePaste = null;
let mouseHotkeyProcess;
let mouseHotkeyBuffer = '';
let keyboardHotkeyProcess;
let keyboardHotkeyBuffer = '';
let nativeHotkeyProcess;
let nativeHotkeyBuffer = '';
let lastStickyHotkeyAt = 0;
let clipboardTimer;
let fileClipboardTimer;
let imageClipboardTimer;
let clipboardWatcherProcess;
let clipboardWatcherBuffer = '';
let lastClipboardDigest = '';
let lastCapturedClipboardSequence = 0;
let suppressImageClipboardUntil = 0;
let suppressTextClipboardUntil = 0;
let suppressFileClipboardUntil = 0;
let fileClipboardPollCount = 0;
let imageClipboardPollCount = 0;
let fileClipboardReadInFlight = false;
let imageClipboardReadInFlight = false;
let mainWindowMoveSession = null;
let mainWindowResizeSession = null;
let quickWindowMoveSession = null;
let screenCapturerWarmup = null;
let screenCapturerWarmupImage = null;
let clipboardHelperRetryCount = 0;
let dataCache = null;
const dataWriter = new CoalescedAtomicJsonWriter({
  onError: (error) => runtimeLog(`data persistence failed: ${error?.stack || error}`),
});
const recordsWriter = new CoalescedAtomicJsonWriter({
  onError: (error) => runtimeLog(`clipboard journal persistence failed: ${error?.stack || error}`),
});
let lastPreparedDataWrite = null;
let lastPreparedRecordsWrite = null;
let quitAfterDataFlush = false;
let quitFlushInProgress = false;
const fileIconCache = new Map();
const fileThumbnailCache = new Map();
let videoThumbnailWindow = null;
let videoThumbnailWindowReady = null;
let videoThumbnailIdleTimer = null;
let videoThumbnailActive = 0;
let mediaPortalView = null;
let mediaPortalViewHost = '';
let mediaPortalRequestedVisible = false;
let mediaPortalInputTimer = null;
let mediaPortalResultSyncTimer = null;
let mediaPortalMusicResultSyncTimer = null;
let mediaPortalMusicHeartbeatTimer = null;
let mediaPortalVisibilityNudgeTimer = null;
let mediaPortalVisibilityRestoreTimer = null;
let mediaPortalIdleTimer = null;
let mediaPortalCacheCheckAt = 0;
let mediaPortalCacheCheckPromise = null;
let mediaPortalRequestId = 0;
let mediaPortalInputState = null;
let mediaPortalParsedVideo = null;
const mediaPortalPreviewPromises = new WeakMap();
let mediaPortalProgressTimer = null;
let mediaPortalPreviewCapture = null;
let mediaPortalVerificationResume = null;
let mediaPortalVerificationTimer = null;
let activeMediaPortalDownloads = 0;
const configuredMediaDownloadSessions = new WeakSet();
const mediaPortalDownloadTargets = new WeakMap();
const musicDownloadQueue = createMusicDownloadQueue({
  busy: () => !!(isQuitting || mediaPortalInputState || mediaPortalVerificationResume || mediaPortalPreviewCapture),
  start: startQueuedMusicDownload,
});
const mediaPortalExpectedPopupDownloads = new WeakMap();
const mediaPortalDownloadStartCounts = new WeakMap();
const activeMediaDownloadNotifications = new Set();
const activeMediaDownloadItems = new Map();
const dismissedMediaDownloadTaskIds = new Set();
let mediaPortalHtmlFullscreen = false;
let mediaPortalLastVisibleBounds = null;
let mediaPortalPresentationMode = 'browser';
const recentClipboardDigests = new Map();
const recentClipboardSequences = new Map();
const pendingClipboardSequences = new Set();
const selfClipboardDigests = new Map();
const selfClipboardSequences = new Map();
const compositeTextSuppressions = new Map();
const MAX_CLIPBOARD_RECORDS = 500;
const MAX_LOCALIZED_BINARY_BYTES = 64 * 1024 * 1024;
const SELF_IMAGE_SUPPRESS_MS = 2500;
const DEFAULT_RECORD_RETENTION_DAYS = 30;
const MAIN_WINDOW_MIN_WIDTH = 560;
const MAIN_WINDOW_MIN_HEIGHT = 560;
const RECENT_CACHE_LIMIT = 512;
const SELF_CACHE_LIMIT = 256;
const FILE_ICON_CACHE_LIMIT = 256;
const FILE_THUMBNAIL_CACHE_LIMIT = 192;
const SYSTEM_THUMBNAIL_TIMEOUT_MS = 1200;
const VIDEO_THUMBNAIL_TIMEOUT_MS = 2800;
const VIDEO_THUMBNAIL_IDLE_MS = 15000;
const MEDIA_PORTAL_IDLE_DESTROY_MS = 3 * 60 * 1000;
const MEDIA_PORTAL_HISTORY_LIMIT = 20;
const MEDIA_PORTAL_CACHE_LIMIT_BYTES = 128 * 1024 * 1024;
const MEDIA_PORTAL_CACHE_CHECK_INTERVAL_MS = 60 * 1000;
const MEDIA_PORTAL_WORKER_WIDTH = 1280;
const MEDIA_PORTAL_WORKER_HEIGHT = 900;
const MEDIA_PORTAL_MUSIC_WAKE_MAX = 3;
const MEDIA_PORTAL_MUSIC_WAKE_DELAY_MS = 3000;
const MEDIA_PORTAL_MUSIC_WAKE_VISIBLE_MS = 700;
const MEDIA_PORTAL_VIDEO_WAKE_MAX = 4;
const MEDIA_PORTAL_VIDEO_WAKE_DELAY_MS = 3000;
const MEDIA_PORTAL_VIDEO_WAKE_REPEAT_MS = 12000;
const MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS = 520;
const MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS = 900;
const MEDIA_PREVIEW_CACHE_DIRECTORY = 'media-preview-cache';
const MEDIA_PREVIEW_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Preview uses the same full media source as the eventual download. A zero limit
// avoids silently selecting a lower-quality substitute or rejecting a valid source.
const MEDIA_PREVIEW_MAX_BYTES = 0;
const MEDIA_PREVIEW_START_TIMEOUT_MS = 25 * 1000;
const MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MEDIA_PORTAL_VIDEO_RESULT_TIMEOUT_MS = 30 * 1000;
const MEDIA_PORTAL_VIDEO_EXTENDED_RESULT_TIMEOUT_MS = 40 * 1000;
const MEDIA_DOWNLOAD_HISTORY_FILE = 'xuannian-media-download-history.json';
const STARTUP_MIGRATION_STATE_FILE = 'xuannian-migration-state.json';
const RECORDS_JOURNAL_FILE = 'xuannian-records.json';
const RESIZE_EDGES = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const STABLE_USER_DATA_DIR_NAME = '玄念';
const UPDATE_OWNER = 'wu798998264-crypto';
const UPDATE_REPO = 'xuannian';
const UPDATE_REPOSITORY_URL = `https://github.com/${UPDATE_OWNER}/${UPDATE_REPO}`;
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
let updateState = {
  status: 'idle',
  revision: 0,
  currentVersion: app.getVersion(),
  version: '',
  percent: 0,
  message: '',
  releaseNotes: '',
  portable: process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE,
  manualInstall: false,
  platform: process.platform,
  supported: ['win32', 'darwin'].includes(process.platform),
  downloadedFile: '',
  retryAction: '',
  repositoryUrl: UPDATE_REPOSITORY_URL,
};

function configureStableUserDataPath() {
  try {
    const stableUserDataPath = path.join(app.getPath('appData'), STABLE_USER_DATA_DIR_NAME);
    app.setPath('userData', stableUserDataPath);
  } catch {}
}

// Pin the same identity as the installed shortcut before the first native window.
const WINDOWS_APP_ID = 'app.xuannian.desktop';
if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_ID);
configureStableUserDataPath();
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (startupDataProtectionComplete) showMainWindow();
  });
}

function userDataFile() {
  return path.join(app.getPath('userData'), 'xuannian-data.json');
}

let taskbarIcon;
function windowsIcon() {
  return taskbarIcon ||= require('./windows-taskbar').windowsTaskbarIcon({
    nativeImage, source: __dirname, resources: path.basename(path.dirname(__dirname)) === 'app.asar'
      ? path.dirname(path.dirname(__dirname)) : process.resourcesPath,
    userData: app.getPath('userData'), executable: startupExecutablePath(),
    portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
  });
}

function windowsLaunchDetails() {
  if (process.platform !== 'win32') return null;
  return {
    appId: WINDOWS_APP_ID,
    ...(app.isPackaged ? {
      appIconPath: windowsIcon().resource, appIconIndex: 0,
      relaunchCommand: '"' + startupExecutablePath() + '"', relaunchDisplayName: '玄念',
    } : {}),
  };
}

function appIconPath() {
  const ico = path.join(__dirname, 'xuannian-logo.ico');
  if (fs.existsSync(ico)) return ico;
  const png = path.join(__dirname, 'xuannian-logo-256.png');
  return fs.existsSync(png) ? png : undefined;
}

function trayIconPath() {
  const ico = path.join(__dirname, 'xuannian-tray.ico');
  if (fs.existsSync(ico)) return ico;
  const png = path.join(__dirname, 'xuannian-tray.png');
  if (fs.existsSync(png)) return png;
  return appIconPath();
}

function startupExecutablePath() {
  const portableExecutable = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (portableExecutable && fs.existsSync(portableExecutable)) return portableExecutable;
  return process.execPath;
}

function loginPreferenceFile() {
  // A login item belongs to this OS account, even if the user shares a storage folder.
  return path.join(app.getPath('userData'), 'login-preference.json');
}

function readOpenAtLogin() {
  return readJsonWithRecoverySync(loginPreferenceFile(), { enabled: true })?.enabled !== false;
}

function applyOpenAtLogin(enabled) {
  const options = process.platform === 'win32' ? { path: startupExecutablePath() } : {};
  app.setLoginItemSettings({ ...options, openAtLogin: enabled });
  const status = app.getLoginItemSettings(options);
  const requiresApproval = enabled && status.status === 'requires-approval';
  if (status.openAtLogin !== enabled && !requiresApproval) {
    throw Error('系统未能更新玄念的登录启动项。');
  }
  return { enabled, requiresApproval };
}

function appHtmlPath(fileName) {
  const candidates = [
    path.join(__dirname, '..', fileName),
    path.join(app.getAppPath(), fileName),
    path.join(process.resourcesPath || '', 'app', fileName),
  ];
  return candidates.find((filePath) => {
    try {
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  }) || candidates[0];
}

function loadAppHtml(win, fileName, options = {}) {
  const target = appHtmlPath(fileName);
  runtimeLog(`load ${fileName}: ${target}`);
  return win.webContents.loadFile(target, options).catch((error) => {
    runtimeLog(`load ${fileName} failed: ${error?.message || error}`);
    const fallback = path.join(app.getAppPath(), fileName);
    if (fallback !== target) {
      runtimeLog(`retry ${fileName}: ${fallback}`);
      return win.webContents.loadFile(fallback, options).catch((retryError) => {
        runtimeLog(`retry ${fileName} failed: ${retryError?.message || retryError}`);
      });
    }
  });
}

function attachPageDiagnostics(win, label) {
  if (!win || win.isDestroyed()) return;
  attachEditableContextMenu(win, Menu);
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    runtimeLog(`${label} did-fail-load ${errorCode} ${errorDescription} ${validatedURL}`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    runtimeLog(`${label} render-process-gone ${JSON.stringify(details || {})}`);
  });
  if (process.env.XUANNIAN_DEBUG_LOG !== '1') return;
  win.webContents.on('dom-ready', () => {
    runtimeLog(`${label} dom-ready ${win.webContents.getURL()}`);
  });
  win.webContents.on('did-finish-load', () => {
    runtimeLog(`${label} did-finish-load ${win.webContents.getURL()}`);
  });
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    runtimeLog(`${label} console ${level} ${sourceId}:${line} ${message}`);
  });
}

function clipboardHelperPath() {
  if (app.isPackaged) {
    const stableDir = path.join(app.getPath('userData'), 'native');
    const stableHelper = path.join(stableDir, 'XuanNianClipboardHelper.exe');
    const sources = [
      path.join(process.resourcesPath, 'native', 'XuanNianClipboardHelper.exe'),
      path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'native', 'XuanNianClipboardHelper.exe'),
    ];
    const source = sources.find((filePath) => fs.existsSync(filePath));
    if (source) {
      try {
        fs.mkdirSync(stableDir, { recursive: true });
        const sourceStat = fs.statSync(source);
        const stableStat = fs.existsSync(stableHelper) ? fs.statSync(stableHelper) : null;
        if (!stableStat || stableStat.size !== sourceStat.size || stableStat.mtimeMs < sourceStat.mtimeMs) {
          fs.copyFileSync(source, stableHelper);
        }
      } catch {}
    }
    if (fs.existsSync(stableHelper)) return stableHelper;
    return source || stableHelper;
  }
  const candidates = [
    path.join(__dirname, 'native', 'XuanNianClipboardHelper.exe'),
  ];
  return candidates.find((filePath) => fs.existsSync(filePath)) || candidates[0];
}

function runtimeLog(message) {
  if (!app.isPackaged && process.env.XUANNIAN_DEBUG_LOG !== '1') return;
  try {
    const file = path.join(app.getPath('userData'), 'xuannian-runtime.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) {
      fs.renameSync(file, path.join(app.getPath('userData'), 'xuannian-runtime.old.log'));
    }
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`);
  } catch {}
}

function publicUpdateState() {
  return { ...updateState };
}

function setUpdateState(patch = {}) {
  const previousStatus = updateState.status;
  const revision = Math.max(0, Number(updateState.revision || 0)) + 1;
  updateState = { ...updateState, ...patch, revision, currentVersion: app.getVersion() };
  const progressBucket = updateState.status === 'downloading' ? Math.floor(Number(updateState.percent || 0) / 10) : '';
  const logKey = `${updateState.status}:${progressBucket}:${updateState.version || ''}:${updateState.status === 'error' ? updateState.message : ''}`;
  if (logKey !== lastUpdateLogKey) {
    lastUpdateLogKey = logKey;
    runtimeLog(`update state ${updateState.status} current=${updateState.currentVersion} next=${updateState.version || '-'} ${updateState.message || ''}`);
  }
  const now = Date.now();
  if (updateState.status === 'downloading' && previousStatus === 'downloading' && Number(updateState.percent || 0) < 100 && now - lastUpdateBroadcastAt < 120) {
    return publicUpdateState();
  }
  lastUpdateBroadcastAt = now;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('update:state', publicUpdateState());
  }
  return publicUpdateState();
}

function normalizeReleaseNotes(notes) {
  if (Array.isArray(notes)) return notes.map((item) => item?.note || item?.version || '').filter(Boolean).join('\n');
  return String(notes || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function isTransientUpdateError(error) {
  const message = String(error?.message || error || '');
  return error?.retryable === true || /连接中断|超时|ERR_CONNECTION_|ECONNRESET|EAI_AGAIN|ETIMEDOUT|ESOCKETTIMEDOUT|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|socket hang up|network error|timeout|timed out|HTTP (?:408|429|50[0234])\b/i.test(message);
}

function formatUpdateError(error, phase = 'check') {
  if (error?.code === 'ENOSPC') return '磁盘空间不足，请清理空间后重试下载。';
  if (['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) return '更新文件被占用或无法写入，请关闭文件后重试。';
  if (/sha512|checksum|完整性|摘要/i.test(error?.message)) return '安装包校验失败，已阻止安装。请重新下载。';
  if (isTransientUpdateError(error)) {
    return phase === 'download'
      ? '网络连接中断，请点击“重试下载”继续。'
      : '连接更新服务器失败，请稍后重试。';
  }
  return phase === 'download' ? '下载更新失败，请重试或前往正式版下载页。' : '暂时无法获取更新信息，请重试或前往正式版下载页。';
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '').replace(/^v/i, '').split('-')[0].split('.').map((part) => Number(part) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length, 3); index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0) ? 1 : -1;
  }
  return 0;
}

function hasKnownAppUpdate(state = updateState) {
  return !!state?.version && compareVersions(state.version, app.getVersion()) > 0;
}

const { downloadReleaseFile, createElectronReleaseFetch } = require('./release-download.cjs');

function fetchUpdate(url, options) {
  const {net, session} = require('electron');
  releaseFetch ??= createElectronReleaseFetch(net, session.fromPartition('xuannian-release', {cache:false}));
  return releaseFetch(url, options);
}

const { latest: latestReleaseFeed, manualRelease, windowsInstaller, verifyDownloaded } = require('./release-feed.cjs');
let installerAsset = null;

// electron-updater still validates the signature and owns caching and installation.
// Keep partials outside its pending directory, which it clears on a network error.
function enableResumableInstaller(updater) {
  if (process.platform !== 'win32' || !updater.httpExecutor) return;
  const executor = updater.httpExecutor;
  const original = executor.download.bind(executor);
  executor.download = async (url, destination, options) => {
    const asset = installerAsset;
    if (!asset || ![asset.url, latestReleaseFeed + asset.name].includes(url.href)) return original(url, destination, options);
    const digest = Buffer.from(options.sha512 || '', 'base64').toString('hex');
    if (asset.digest !== digest) throw Error('安装包摘要与发布清单不一致');

    const directory = path.join(path.dirname(path.dirname(destination)), 'release-transfer');
    await fs.promises.mkdir(directory,{recursive:true});
    const verified = path.join(directory, digest + '.exe');
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error('cancelled'));
    options.cancellationToken.onCancel(cancel);
    let previous = 0;
    try {
      await downloadReleaseFile({url:asset.url, destination:verified, size:asset.size, digest, algorithm:'sha512',
        attempts:1, fetchImpl:fetchUpdate, signal:controller.signal, onProgress:transferred=>{
          options.onProgress?.({total:asset.size,transferred,percent:100*transferred/asset.size,delta:Math.max(0,transferred-previous),bytesPerSecond:0});
          previous=transferred;
        }});
      controller.signal.throwIfAborted();
      await fs.promises.rename(verified,destination);
      return destination;
    } finally {
      options.cancellationToken.removeListener('cancel',cancel);
    }
  };
}

function hasTrustedMacSignature() {
  if (process.platform !== 'darwin' || !app.isPackaged) return false;
  try {
    const result = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', process.execPath], { encoding: 'utf8' });
    const details = `${result.stdout || ''}\n${result.stderr || ''}`;
    return /Authority=Developer ID Application/i.test(details) && !/Signature=adhoc/i.test(details);
  } catch {
    return false;
  }
}

async function checkManualPackageUpdate() {
  const { version, asset, notes } = await manualRelease({
    fetchImpl: fetchUpdate, platform: process.platform,
    arch: app.runningUnderARM64Translation ? 'arm64' : process.arch,
    newer: version => compareVersions(version, app.getVersion()) > 0,
  });
  portableUpdateDownload = asset || null;
  if (!asset) return setUpdateState({ status: 'current', version: '', percent: 0, message: '当前已是最新版本', releaseNotes: '', downloadedFile: '' });
  return setUpdateState({ status: 'available', version, percent: 0, message: '发现新版本 ' + version,
    releaseNotes: normalizeReleaseNotes(notes), downloadedFile: '', retryAction: '' });
}

function initializeInstalledUpdater() {
  if (installedUpdaterInitialized) return;
  installedUpdaterInitialized = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  // A full installer uses one stable transfer. Differential updates generate
  // many range requests and are much more likely to fail on unstable routes.
  autoUpdater.disableDifferentialDownload = true;
  enableResumableInstaller(autoUpdater);
  autoUpdater.disableWebInstaller = true;
  autoUpdater.on('update-available', info => {
    if (process.platform === 'win32') installerAsset = windowsInstaller(info);
  });
  autoUpdater.logger = {
    info: (message) => runtimeLog(`updater ${message}`),
    warn: (message) => runtimeLog(`updater warning ${message}`),
    error: (message) => runtimeLog(`updater error ${message}`),
    debug: (message) => runtimeLog(`updater debug ${message}`),
  };
  autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking', message: '正在检查更新…', percent: 0, retryAction: '' }));
  autoUpdater.on('update-available', (info) => setUpdateState({
    status: 'available',
    version: info?.version || '',
    message: `发现新版本 ${info?.version || ''}`.trim(),
    releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
    percent: 0,
    downloadedFile: '',
    retryAction: '',
  }));
  autoUpdater.on('update-not-available', () => setUpdateState({ status: 'current', version: '', message: '当前已是最新版本', releaseNotes: '', percent: 0, downloadedFile: '', retryAction: '' }));
  autoUpdater.on('download-progress', (progress) => setUpdateState({
    status: 'downloading',
    percent: Math.max(0, Math.min(100, Number(progress?.percent || 0))),
    message: '正在下载更新…',
    retryAction: '',
  }));
  autoUpdater.on('update-downloaded', (info) => setUpdateState({
    status: 'downloaded',
    downloadedFile: info?.downloadedFile || '',
    version: info?.version || updateState.version,
    percent: 100,
    message: '更新已下载。请保存编辑内容后点击“重启并安装”。',
    retryAction: '',
  }));
  autoUpdater.on('error', (error) => {
    if (updateCheckInFlight || updateDownloadFlight) return; // Report only after both routes or all attempts fail.
    if (installingUpdate && isQuitting) {
      isQuitting = false;
      startClipboardWatcher();
      setUpdateState({ status:'error', retryAction:'download', downloadedFile:'', message:'无法启动安装程序，请重新下载后重试。' });
      return;
    }
    const retryAction = updateState.status === 'downloading' || updateState.retryAction === 'download' ? 'download' : 'check';
    setUpdateState({ status: 'error', retryAction, message: formatUpdateError(error, retryAction) });
  });
}

async function checkForAppUpdates() {
  if (!app.isPackaged || !updateState.supported) {
    return setUpdateState({ status: 'current', message: app.isPackaged ? '当前系统暂不支持自动更新' : '开发预览版不检查更新' });
  }
  if (updateCheckInFlight || updateDownloadFlight || installingUpdate || ['downloading','downloaded'].includes(updateState.status)) return publicUpdateState();
  updateCheckInFlight = true;
  const previous = publicUpdateState();
  setUpdateState({ status: 'checking', version: '', releaseNotes: '', downloadedFile: '', retryAction: '', message: '正在检查更新…', percent: 0 });
  try {
    if (updateState.manualInstall) {
      return await checkManualPackageUpdate();
    }
    initializeInstalledUpdater();
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      // A feed or tag endpoint can be unavailable while the published
      // versioned assets and latest.yml are still reachable.
      runtimeLog('update feed unavailable, retrying with the public release manifest');
      autoUpdater.setFeedURL({ provider: 'generic', url: latestReleaseFeed, useMultipleRangeRequest: false });
      try {
        await autoUpdater.checkForUpdates();
      } finally {
        autoUpdater.setFeedURL({ provider:'github', owner:UPDATE_OWNER, repo:UPDATE_REPO });
      }
    }
    return publicUpdateState();
  } catch (error) {
    if (hasKnownAppUpdate(previous)) {
      const { revision, ...restore } = previous;
      return setUpdateState(restore);
    }
    return setUpdateState({ status: 'error', retryAction: 'check', message: formatUpdateError(error, 'check') });
  } finally {
    updateCheckInFlight = false;
  }
}

function downloadAppUpdate() {
  if (updateCheckInFlight || installingUpdate) return Promise.resolve(publicUpdateState());
  if (!updateDownloadFlight) updateDownloadFlight = runAppDownload().finally(()=>{updateDownloadFlight=null;});
  return updateDownloadFlight;
}

async function runAppDownload() {
  if (updateState.status === 'downloaded') return publicUpdateState();
  const retryingDownload = updateState.status === 'error' && updateState.retryAction === 'download' && !!updateState.version;
  if (updateState.status !== 'available' && !retryingDownload && !hasKnownAppUpdate()) return checkForAppUpdates();
  try {
    setUpdateState({ status: 'downloading', retryAction: 'download', message: retryingDownload ? '正在重试下载…' : '正在下载更新…', percent: 0 });
    if (updateState.manualInstall) {
      if (!portableUpdateDownload?.url) throw new Error('更新地址已失效，请重新检查更新');
      const folder = app.getPath('downloads');
      await fs.promises.mkdir(folder, { recursive:true });
      const parts = path.parse(portableUpdateDownload.name);
      let destination = path.join(folder, portableUpdateDownload.name);
      for (let i=1; fs.existsSync(destination) && !await verifyDownloaded(destination,portableUpdateDownload); i++) {
        destination = path.join(folder, parts.name + ' (' + i + ')' + parts.ext);
      }
      await downloadReleaseFile({...portableUpdateDownload, destination, fetchImpl:fetchUpdate, onProgress:bytes=>{
        setUpdateState({status:'downloading',percent:100*bytes/portableUpdateDownload.size,message:process.platform==='darwin'?'正在下载 macOS 更新…':'正在下载 Windows 便携版更新…'});
      }});
      return setUpdateState({
        status: 'downloaded',
        percent: 100,
        downloadedFile: destination,
        message: process.platform === 'darwin' ? 'macOS 更新已下载，可以打开安装包' : '便携版更新已下载，请关闭当前版本后运行新文件',
        retryAction: '',
      });
    }
    initializeInstalledUpdater();
    const attempts = 3;
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        await autoUpdater.downloadUpdate();
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (!isTransientUpdateError(error) || attempt === attempts - 1) throw error;
        setUpdateState({ status: 'downloading', retryAction: 'download', message: '网络连接中断，正在自动重试…' });
        await sleep(1000);
      }
    }
    if (lastError) throw lastError;
    return publicUpdateState();
  } catch (error) {
    return setUpdateState({ status: 'error', retryAction: 'download', message: formatUpdateError(error, 'download') });
  }
}

let installingUpdate = false;
async function installAppUpdate() {
  if (updateState.status !== 'downloaded' || installingUpdate) return false;
  installingUpdate = true;
  const automatic = !updateState.manualInstall;
  let watcherStopped = false;
  try {
    if (updateState.manualInstall || process.platform === 'win32') {
      const asset = updateState.manualInstall ? portableUpdateDownload : installerAsset;
      const file = updateState.manualInstall ? updateState.downloadedFile : autoUpdater.installerPath;
      const valid = asset?.version === updateState.version && file === updateState.downloadedFile &&
        await verifyDownloaded(file,asset).catch(()=>false);
      if (!valid) {
        if (automatic) await autoUpdater.downloadedUpdateHelper?.clear().catch(()=>{});
        setUpdateState({ status:'error', retryAction:'download', percent:0, downloadedFile:'',
          message:'安装包已移走或校验失败，请重新下载。' });
        return false;
      }
    }
    if (automatic) { stopClipboardWatcher(); watcherStopped = true; }
    await flushDataWrites(15000);
    if (dataWriter.hasPending() || recordsWriter.hasPending()) throw new Error('仍有资料等待保存');
    return await launchAppUpdate();
  } catch (error) {
    runtimeLog('update postponed: ' + error.message);
    isQuitting = false;
    if (watcherStopped) startClipboardWatcher();
    setUpdateState({ status: 'downloaded', message: '已暂停更新，请确认资料保存完成、存储目录可用后重试。' });
    return false;
  } finally {
    installingUpdate = false;
  }
}

async function launchAppUpdate() {
  if (updateState.manualInstall) {
    if (process.platform === 'darwin' && !await shell.openPath(updateState.downloadedFile)) return true;
    shell.showItemInFolder(updateState.downloadedFile);
    if (process.platform === 'darwin') {
      setUpdateState({status:'downloaded',message:'未能自动打开 DMG，已在访达中定位安装包，请手动打开。'});
      return false;
    }
    return true;
  }
  backupStartupData(storageFileForData(loadData({ clone: false })));
  isQuitting = true;
  autoUpdater.quitAndInstall(process.platform === 'win32', true);
  return isQuitting;
}

function initializeAutoUpdater() {
  const portable = process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE;
  const manualInstall = portable || (process.platform === 'darwin' && !hasTrustedMacSignature());
  updateState = { ...updateState, currentVersion: app.getVersion(), portable, manualInstall };
  if (app.isPackaged && updateState.supported && !manualInstall) initializeInstalledUpdater();
  if (!app.isPackaged || !updateState.supported) return;
  // No forced exit. Once the user requests installation, the verified
  // Windows setup restarts the application after the backup check.
  const scheduledCheck = async () => {
    if (isQuitting) return;
    const state = await checkForAppUpdates();
    if (isQuitting) return;
    const wait = state.status === 'error' && state.retryAction === 'check' ? 5 * 60 * 1000 : UPDATE_CHECK_INTERVAL_MS;
    updateCheckTimer = setTimeout(scheduledCheck, wait);
    updateCheckTimer.unref?.();
  };
  updateCheckTimer = setTimeout(scheduledCheck, 12000);
  updateCheckTimer.unref?.();
}

process.on('uncaughtException', (error) => {
  runtimeLog(`uncaughtException ${error?.stack || error?.message || error}`);
});

process.on('unhandledRejection', (reason) => {
  runtimeLog(`unhandledRejection ${reason?.stack || reason?.message || reason}`);
});

function normalizeExistingFilePaths(filePaths) {
  const seen = new Set();
  const files = [];
  for (const value of Array.isArray(filePaths) ? filePaths : [filePaths]) {
    const raw = String(value || '');
    const input = process.platform === 'darwin' ? raw : raw.trim();
    if (!input || !path.isAbsolute(input) || !fs.existsSync(input)) continue;
    let normalized = path.normalize(input);
    try {
      normalized = fs.realpathSync.native(normalized);
    } catch {}
    const key = process.platform === 'darwin' ? normalized : normalized.toLocaleLowerCase('en-US');
    if (seen.has(key)) continue;
    seen.add(key);
    files.push(normalized);
  }
  return files;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
  if (process.platform === 'win32') mainWindow.setSkipTaskbar(false);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (!mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.focus();
    flushMainWindowRefresh();
  }
}

function applicationWindowForWebContents(contents) {
  if (mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents) return mainWindow;
  return BrowserWindow.fromWebContents(contents);
}

function showSettingsWindow() {
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const send = () => mainWindow.webContents.send('main:navigate', 'settings');
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
  else send();
}

function showFileSearchWindow() {
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const send = () => {
    mainWindow.webContents.send('main:navigate', 'search');
    mainWindow.webContents.send('search:focus');
  };
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
  else send();
}

function getFileSearchService() {
  if (!fileSearchService) {
    fileSearchService = new FileSearchService({
      log: runtimeLog,
      platform: process.platform,
      userDataPath: app.getPath('userData'),
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      isPackaged: app.isPackaged,
    });
  }
  return fileSearchService;
}

function notifyMainSuspend() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('main:suspend');
}

function notifyStickyWindowsDataRefresh() {
  for (const win of [...stickyWindows]) {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      stickyWindows.delete(win);
      continue;
    }
    win.webContents.send('native-data-refresh');
  }
}

function notifySettingsChanged(settings = {}) {
  const cleanSettings = { ...defaultData().settings, ...sanitizeSettings(settings) };
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('settings:changed', cleanSettings);
  }
  sendQuickWindow('settings:changed', cleanSettings);
  for (const win of [...stickyWindows]) {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      stickyWindows.delete(win);
      continue;
    }
    win.webContents.send('settings:changed', cleanSettings);
  }
}

function pinnedStickyNoteIds() {
  const ids = [];
  for (const [noteId, win] of stickyNoteWindows) {
    if (!win || win.isDestroyed()) {
      stickyNoteWindows.delete(noteId);
      continue;
    }
    ids.push(noteId);
  }
  return ids;
}

function notifyStickyPinState() {
  const ids = pinnedStickyNoteIds();
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('native-sticky-pin-state', ids);
  }
  sendQuickWindow('native-sticky-pin-state', ids);
}

function hideMainToTray() {
  notifyMainSuspend();
  hideQuickWindow();
  createTray();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (process.platform === 'win32' && !tray) { mainWindow.minimize(); return; }
    mainWindow.hide();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readForegroundWindowHandleAsync() {
  if (process.platform !== 'win32') return Promise.resolve('');
  return new Promise((resolve) => {
    const helper = clipboardHelperPath();
    if (process.platform === 'win32' && fs.existsSync(helper)) {
      execFile(helper, ['foreground'], {
        windowsHide: true,
        timeout: 700,
        maxBuffer: 1024,
      }, (_error, stdout) => {
        const value = String(stdout || '').trim();
        resolve(/^\d+$/.test(value) && value !== '0' ? value : '');
      });
      return;
    }
    const script = [
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class XuanNianForegroundAsync { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }\'',
      '[Console]::Out.Write([XuanNianForegroundAsync]::GetForegroundWindow().ToInt64())',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-Command', script], {
      windowsHide: true,
      timeout: 1200,
      maxBuffer: 1024,
    }, (_error, stdout) => {
      const value = String(stdout || '').trim();
      resolve(/^\d+$/.test(value) && value !== '0' ? value : '');
    });
  });
}

function readForegroundWindowHandleSync() {
  const helper = clipboardHelperPath();
  if (process.platform === 'win32' && fs.existsSync(helper)) {
    try {
      const value = String(execFileSync(helper, ['foreground'], {
        windowsHide: true,
        timeout: 450,
        maxBuffer: 1024,
      }) || '').trim();
      return /^\d+$/.test(value) && value !== '0' ? value : '';
    } catch (_error) {
      return '';
    }
  }
  return '';
}

function normalizeWindowHandle(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    return BigInt(text).toString();
  } catch (_error) {
    return text.replace(/^0+/, '') || '0';
  }
}

function nativeWindowHandleString(win) {
  if (!win || win.isDestroyed()) return '';
  try {
    const handle = win.getNativeWindowHandle();
    if (!Buffer.isBuffer(handle) || !handle.length) return '';
    if (process.platform === 'win32') {
      return normalizeWindowHandle(handle.readBigUInt64LE(0).toString());
    }
    return normalizeWindowHandle(handle.readUInt32LE(0).toString());
  } catch (_error) {
    return '';
  }
}

function rememberPasteTarget(hwnd) {
  const normalized = normalizeWindowHandle(hwnd);
  if (!normalized) return false;
  const quickHwnd = nativeWindowHandleString(quickWindow);
  const mainHwnd = nativeWindowHandleString(mainWindow);
  if (normalized === quickHwnd || normalized === mainHwnd) return false;
  lastPasteTargetHwnd = normalized;
  lastPasteTargetAt = Date.now();
  return true;
}

function isQuickWindowUsable() {
  return !!(quickWindow && !quickWindow.isDestroyed() && !quickWindow.webContents.isDestroyed());
}

function sendQuickWindow(channel, ...args) {
  if (!isQuickWindowUsable()) return false;
  try {
    quickWindow.webContents.send(channel, ...args);
    return true;
  } catch (_error) {
    return false;
  }
}

function activateWindowHandle(hwnd) {
  return new Promise((resolve) => {
    if (!hwnd) {
      resolve(false);
      return;
    }
    const helper = clipboardHelperPath();
    if (process.platform === 'win32' && fs.existsSync(helper)) {
      execFile(helper, ['activate', String(hwnd)], {
        windowsHide: true,
        timeout: 900,
        maxBuffer: 1024,
      }, (error, stdout) => {
        resolve(!error && /true/i.test(String(stdout || '')));
      });
      return;
    }
    const script = [
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class XuanNianPasteTarget { [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); }\'',
      '$hwnd = [IntPtr][Int64]$env:XUANNIAN_TARGET_HWND',
      'if ([XuanNianPasteTarget]::IsIconic($hwnd)) { [XuanNianPasteTarget]::ShowWindowAsync($hwnd, 9) | Out-Null; Start-Sleep -Milliseconds 80 }',
      '[XuanNianPasteTarget]::BringWindowToTop($hwnd) | Out-Null',
      'Start-Sleep -Milliseconds 30',
      '[Console]::Out.Write([XuanNianPasteTarget]::SetForegroundWindow($hwnd))',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-Command', script], {
      windowsHide: true,
      timeout: 1600,
      env: { ...process.env, XUANNIAN_TARGET_HWND: String(hwnd) },
    }, (error, stdout) => {
      resolve(!error && /true/i.test(String(stdout || '')));
    });
  });
}

function sendPasteShortcut() {
  return new Promise((resolve) => {
    const script = [
      'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianPasteKeys { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo); }\'',
      '$KEYUP = 2',
      'Start-Sleep -Milliseconds 20',
      '[XuanNianPasteKeys]::keybd_event(0x11, 0, 0, 0)',
      'Start-Sleep -Milliseconds 8',
      '[XuanNianPasteKeys]::keybd_event(0x56, 0, 0, 0)',
      'Start-Sleep -Milliseconds 8',
      '[XuanNianPasteKeys]::keybd_event(0x56, 0, $KEYUP, 0)',
      'Start-Sleep -Milliseconds 8',
      '[XuanNianPasteKeys]::keybd_event(0x11, 0, $KEYUP, 0)',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true }, (error) => {
      resolve(!error);
    });
  });
}

function activateWindowAndPaste(hwnd) {
  return new Promise((resolve) => {
    const helper = clipboardHelperPath();
    if (process.platform === 'win32' && fs.existsSync(helper)) {
      execFile(helper, ['paste', String(hwnd || '')], {
        windowsHide: true,
        timeout: 900,
        maxBuffer: 1024,
      }, (error) => {
        resolve(!error);
      });
      return;
    }
    const script = [
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class XuanNianPasteFast { [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo); }\'',
      '$KEYUP = 2',
      '$raw = $env:XUANNIAN_TARGET_HWND',
      'if ($raw -and $raw -ne "0") {',
      '  $hwnd = [IntPtr][Int64]$raw',
      '  if ([XuanNianPasteFast]::IsIconic($hwnd)) { [XuanNianPasteFast]::ShowWindowAsync($hwnd, 9) | Out-Null; Start-Sleep -Milliseconds 35 }',
      '  [XuanNianPasteFast]::BringWindowToTop($hwnd) | Out-Null',
      '  [XuanNianPasteFast]::SetForegroundWindow($hwnd) | Out-Null',
      '  Start-Sleep -Milliseconds 35',
      '} else { Start-Sleep -Milliseconds 15 }',
      '[XuanNianPasteFast]::keybd_event(0x11, 0, 0, 0)',
      'Start-Sleep -Milliseconds 6',
      '[XuanNianPasteFast]::keybd_event(0x56, 0, 0, 0)',
      'Start-Sleep -Milliseconds 6',
      '[XuanNianPasteFast]::keybd_event(0x56, 0, $KEYUP, 0)',
      'Start-Sleep -Milliseconds 6',
      '[XuanNianPasteFast]::keybd_event(0x11, 0, $KEYUP, 0)',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      timeout: 1600,
      env: { ...process.env, XUANNIAN_TARGET_HWND: String(hwnd || '') },
    }, (error) => {
      resolve(!error);
    });
  });
}

async function activateWindowAndPasteWithRetry(hwnd, retries = 1) {
  if (!hwnd) return false;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const ok = await activateWindowAndPaste(hwnd);
    if (ok) return true;
    await sleep(90 + attempt * 60);
  }
  return false;
}

async function pasteClipboardToActiveTarget() {
  hideQuickWindow();
  await sleep(35);
  const targetFresh = lastPasteTargetHwnd && (!lastPasteTargetAt || Date.now() - lastPasteTargetAt < 120000);
  if (pendingCompositePaste?.text && pendingCompositePaste.files?.length) {
    const pending = pendingCompositePaste;
    pendingCompositePaste = null;
    const hwnd = lastPasteTargetHwnd;
    if (!hwnd || !targetFresh) return false;
    if (process.platform === 'win32') {
      return pasteCompositeToTarget(hwnd, pending);
    }
  }
  if (process.platform === 'win32') {
    if (!lastPasteTargetHwnd || !targetFresh) return false;
    return activateWindowAndPasteWithRetry(lastPasteTargetHwnd, 1);
  }
  if (lastPasteTargetHwnd) {
    await activateWindowHandle(lastPasteTargetHwnd);
    await sleep(55);
  }
  return sendPasteShortcut();
}

async function setTextClipboardForPaste(text) {
  const value = String(text || '');
  if (!value.trim()) return false;
  const digest = `text:${crypto.createHash('sha256').update(value.trim()).digest('hex')}`;
  rememberSelfClipboardDigest(digest, 4000);
  suppressTextClipboardUntil = Date.now() + 2500;
  clipboard.writeText(value);
  const sequence = await readClipboardSequence().catch(() => 0);
  if (sequence) {
    rememberSelfClipboardSequence(sequence, 30000);
    rememberClipboardSequence(sequence);
    lastCapturedClipboardSequence = sequence;
    lastClipboardDigest = `${digest}:seq:${sequence}`;
  } else {
    lastClipboardDigest = digest;
  }
  return true;
}

async function pasteCompositeToTarget(hwnd, pending) {
  const files = normalizeExistingFilePaths(pending?.files || []);
  const text = String(pending?.text || '').trim();
  if (!hwnd || !files.length) return false;
  if (text) {
    await setTextClipboardForPaste(text);
    await activateWindowAndPasteWithRetry(hwnd, 1);
    await sleep(90);
    await copyFileToClipboard(files, pending.action || 'copy', '', { stagePaste: false });
    const pastedFiles = await activateWindowAndPasteWithRetry(hwnd, 1);
    setTimeout(() => {
      copyFileToClipboard(files, pending.action || 'copy', text, { stagePaste: false }).catch(() => {});
    }, 160);
    return pastedFiles;
  }
  return activateWindowAndPasteWithRetry(hwnd, 1);
}

function createTray() {
  if (tray) return tray;
  const iconPath = trayIconPath();
  const trayImage = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(trayImage.isEmpty() ? nativeImage.createEmpty() : trayImage);
  tray.setToolTip(`玄念${app.getVersion()}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `打开玄念${app.getVersion()}`, click: showMainWindow },
    { label: '打开快捷面板', click: showQuickWindow },
    { label: '全盘查找', click: showFileSearchWindow },
    { label: '设置', click: showSettingsWindow },
    { type: 'separator' },
    {
      label: `退出玄念${app.getVersion()}`,
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]));
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
  return tray;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function readDataJson(file, fallback) {
  return readJsonWithRecoverySync(file, fallback, {
    onRecover: ({ backupFile }) => runtimeLog(`restored data file from backup: ${backupFile}`),
  });
}

function writeJson(file, data, serialized = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serialized || JSON.stringify(data), 'utf8');
}

function startupMigrationStateFile() {
  return path.join(app.getPath('userData'), STARTUP_MIGRATION_STATE_FILE);
}

function startupMigrationFingerprint(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${Math.round(stat.mtimeMs)}`;
  } catch {
    return '';
  }
}

function cloneDataSnapshot(data) {
  if (typeof structuredClone === 'function') return structuredClone(data);
  return JSON.parse(JSON.stringify(data));
}

function dataContentWeight(data = {}) {
  return ['records', 'notes', 'stickyNotes', 'inspirations'].reduce((sum, key) => (
    sum + (Array.isArray(data[key]) ? data[key].length : 0)
  ), 0);
}

function recordMergeKey(item = {}) {
  if (item.id) return `id:${item.id}`;
  if (item.clipboardDigest) return `digest:${item.clipboardDigest}`;
  const files = Array.isArray(item.files) ? item.files.join('|') : '';
  return `record:${item.type || ''}:${String(item.content || '').trim()}:${files}`;
}

function noteMergeKey(item = {}) {
  if (item.id) return `id:${item.id}`;
  const attachments = Array.isArray(item.attachments)
    ? item.attachments.map((attachment) => attachment?.path || attachment?.preview || attachment?.name || '').join('|')
    : '';
  return `note:${String(item.title || '').trim()}:${String(item.content || '').trim()}:${attachments}`;
}

function projectMergeKey(item = {}) {
  return item.id ? `id:${item.id}` : `name:${String(item.name || '').trim()}`;
}

function mergeArrayByKey(current = [], incoming = [], keyFn, preferLatest = false) {
  const map = new Map();
  for (const item of [...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (!item) continue;
    const key = keyFn(item);
    if (!key) continue;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, item);
      continue;
    }
    if (preferLatest) {
      const existingAt = Number(existing.updatedAt || existing.createdAt || 0);
      const itemAt = Number(item.updatedAt || item.createdAt || 0);
      if (itemAt > existingAt) map.set(key, { ...existing, ...item });
    }
  }
  return [...map.values()];
}

function mergeDataSnapshots(base = defaultData(), incoming = null) {
  if (!incoming || typeof incoming !== 'object') return base;
  const baseHasContent = dataContentWeight(base) > 0;
  const next = {
    ...base,
    settings: baseHasContent
      ? { ...defaultData().settings, ...sanitizeSettings(base.settings) }
      : { ...defaultData().settings, ...sanitizeSettings(incoming.settings), ...sanitizeSettings(base.settings) },
  };
  next.records = mergeArrayByKey(next.records, incoming.records, recordMergeKey, true)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  next.noteProjects = mergeArrayByKey(next.noteProjects, incoming.noteProjects, projectMergeKey, false);
  next.notes = mergeArrayByKey(next.notes, incoming.notes, noteMergeKey, true)
    .sort((a, b) => (Number(a.order || 0) - Number(b.order || 0)) || (Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)));
  next.stickyProjects = mergeArrayByKey(next.stickyProjects, incoming.stickyProjects, projectMergeKey, false);
  next.stickyNotes = mergeArrayByKey(next.stickyNotes, incoming.stickyNotes, noteMergeKey, true)
    .sort((a, b) => (Number(a.order || 0) - Number(b.order || 0)) || (Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)));
  next.inspirationCategories = mergeArrayByKey(next.inspirationCategories, incoming.inspirationCategories, projectMergeKey, false);
  next.inspirations = mergeArrayByKey(next.inspirations, incoming.inspirations, noteMergeKey, true)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  return next;
}

function registryStoragePaths() {
  if (process.platform !== 'win32') return [];
  try {
    const output = execFileSync('reg.exe', ['QUERY', 'HKCU\\Software\\XuanNian2.0', '/v', 'StoragePath'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1200,
    });
    const match = String(output || '').match(/StoragePath\s+REG_SZ\s+(.+)/i);
    const value = match ? match[1].trim() : '';
    return value && path.isAbsolute(value) ? [value] : [];
  } catch {
    return [];
  }
}

function candidateUserDataFiles(primaryFile, primary) {
  const appData = app.getPath('appData');
  const names = new Set([
    'xuannian',
    'XuanNian',
    'XuanNian2.0',
    'XuanNian3.0',
    'XuanNian4.0',
    'XuanNian5.0',
    'XuanNian6.0',
    'XuanNian6.0.1',
    'XuanNian6.0.2',
    '玄念',
    '玄念2.0',
    '玄念3.0',
    '玄念4.0',
    '玄念5.0',
    '玄念6.0',
    '玄念6.0.1',
    '玄念6.0.2',
    'app.xuannian.desktop',
    app.getName(),
  ].filter(Boolean));
  const dirs = new Set([app.getPath('userData')]);
  for (const name of names) dirs.add(path.join(appData, name));
  for (const registryPath of registryStoragePaths()) dirs.add(registryPath);
  const primaryStorage = primary?.settings?.storagePath;
  if (primaryStorage && path.isAbsolute(primaryStorage)) dirs.add(primaryStorage);
  for (const dir of [...dirs]) {
    // This synchronous scan only needs the storage path. Avoid reparsing
    // the current vault for every startup check, including the common case
    // where userData is already one of the named migration directories.
    const file = path.join(dir, 'xuannian-data.json');
    const data = file === primaryFile ? primary : readDataJson(file, null);
    const storagePath = data?.settings?.storagePath;
    if (storagePath && path.isAbsolute(storagePath)) dirs.add(storagePath);
  }
  return [...dirs].map((dir) => path.join(dir, 'xuannian-data.json'));
}

function backupStartupData(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return;
    const dir = path.dirname(filePath);
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const backup = path.join(dir, `xuannian-data.startup-backup-${stamp}.json`);
    if (!fs.existsSync(backup)) fs.copyFileSync(filePath, backup);
  } catch {}
}

function protectUserDataOnStartup() {
  if (startupDataProtectionComplete) return;
  startupDataProtectionComplete = true;
  const primaryFile = userDataFile();
  const primaryResolved = physicalKey(path.dirname(primaryFile));
  const currentRaw = readDataJson(primaryFile, null);
  const candidates = [...new Set(candidateUserDataFiles(primaryFile, currentRaw).map((file) => path.resolve(file)))];
  const migrationState = readJson(startupMigrationStateFile(), { version: 1, files: {} });
  const migratedFiles = migrationState && typeof migrationState.files === 'object' ? migrationState.files : {};
  const pendingCandidates = [];
  for (const file of candidates) {
    const key = file.toLocaleLowerCase('en-US');
    if (physicalKey(path.dirname(file)) === primaryResolved) continue;
    const fingerprint = startupMigrationFingerprint(file);
    if (!fingerprint || (currentRaw && migratedFiles[key] === fingerprint)) continue;
    const incoming = readDataJson(file, null);
    if (!incoming || typeof incoming !== 'object') continue;
    pendingCandidates.push({ file, key, fingerprint, incoming });
  }
  if (!currentRaw || pendingCandidates.length) backupStartupData(primaryFile);
  let merged = currentRaw && typeof currentRaw === 'object' ? currentRaw : defaultData();
  let changed = false;
  for (const { file, key, fingerprint, incoming } of pendingCandidates) {
    backupStartupData(file);
    const beforeSerialized = JSON.stringify(merged);
    merged = mergeDataSnapshots(merged, incoming);
    if (JSON.stringify(merged) !== beforeSerialized) changed = true;
    migratedFiles[key] = fingerprint;
  }
  if (!currentRaw || changed) {
    merged = applyRecordsJournal(merged);
    saveData(merged, { skipLocalizeAssets: true, sync: true, clone: false, preserveRecords: true });
  } else {
    // Reuse the validated primary on this synchronous startup path. A
    // configured secondary vault and the journal still take precedence.
    loadData({ primary: currentRaw, clone: false });
  }
  if (pendingCandidates.length) {
    writeJson(startupMigrationStateFile(), { version: 1, files: migratedFiles });
  }
}

function normalizeAccelerator(hotkey) {
  return String(hotkey || 'Ctrl+Alt+X').replace(/\bCtrl\b/g, 'CommandOrControl');
}

function isMouseHotkey(hotkey) {
  return /(?:^|\+)(MouseLeft|MouseRight|MouseMiddle)$/i.test(String(hotkey || ''));
}

function isKeyboardHotkey(hotkey) {
  const value = String(hotkey || '').trim();
  return !!value && !isMouseHotkey(value) && !/(?:^|\+)Wheel$/i.test(value);
}

function stopMouseHotkeyHook() {
  const process = mouseHotkeyProcess;
  mouseHotkeyProcess = null;
  mouseHotkeyBuffer = '';
  if (process && !process.killed) process.kill();
}

function stopKeyboardHotkeyHook() {
  const process = keyboardHotkeyProcess;
  keyboardHotkeyProcess = null;
  keyboardHotkeyBuffer = '';
  if (process && !process.killed) process.kill();
}

function stopNativeHotkeyHook() {
  const process = nativeHotkeyProcess;
  nativeHotkeyProcess = null;
  nativeHotkeyBuffer = '';
  if (process && !process.killed) process.kill();
}

function pointInBounds(point, bounds, padding = 0) {
  if (!point || !bounds) return false;
  return point.x >= bounds.x - padding
    && point.x <= bounds.x + bounds.width + padding
    && point.y >= bounds.y - padding
    && point.y <= bounds.y + bounds.height + padding;
}

function handleGlobalMouseClick(hwnd, x, y) {
  if (!quickWindow || quickWindow.isDestroyed() || !quickWindow.isVisible()) return;
  if (Date.now() - lastQuickToggleAt < 220) return;
  const point = { x: Number(x), y: Number(y) };
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
  if (pointInBounds(point, quickWindow.getBounds(), 1)) return;
  hideQuickWindow();
}

async function triggerScreenshotHotkey() {
  const data = loadData({ clone: false });
  const result = await captureScreenshotToClipboard({
    forceInternal: true,
    hideWindow: !!data.settings?.hideWindowOnScreenshot,
  }, mainWindow);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('native-screenshot-captured', result);
  }
}

function triggerQuickStickyHotkey() {
  if (Date.now() - lastStickyHotkeyAt < 350) return;
  lastStickyHotkeyAt = Date.now();
  showStickyNoteWindow({ editNew: true, source: 'sticky' });
}

function startKeyboardHotkeyHook(settings = {}) {
  stopKeyboardHotkeyHook();
  if (process.platform !== 'win32') return true;
  const quickKey = isKeyboardHotkey(settings.quickMenuHotkey) ? normalizeAccelerator(settings.quickMenuHotkey).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
  const screenshotKey = isKeyboardHotkey(settings.screenshotHotkey) ? normalizeAccelerator(settings.screenshotHotkey).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
  const stickyKey = isKeyboardHotkey(settings.quickStickyHotkey) ? normalizeAccelerator(settings.quickStickyHotkey).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
  if (!quickKey && !screenshotKey && !stickyKey) return true;

  const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class XuanNianKeyboardHook {
  private const int WH_KEYBOARD_LL = 13;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_SYSKEYDOWN = 0x0104;
  private const int VK_CONTROL = 0x11;
  private const int VK_MENU = 0x12;
  private const int VK_SHIFT = 0x10;
  private const int VK_LWIN = 0x5B;
  private const int VK_RWIN = 0x5C;

  private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
  private static readonly LowLevelKeyboardProc Proc = HookCallback;
  private static IntPtr HookId = IntPtr.Zero;
  private static string Quick = "";
  private static string Screenshot = "";
  private static string Sticky = "";
  private static string LastAction = "";
  private static int LastTick = 0;

  [StructLayout(LayoutKind.Sequential)]
  private struct KeyboardEvent {
    public int VkCode;
    public int ScanCode;
    public int Flags;
    public int Time;
    public IntPtr ExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Point {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Message {
    public IntPtr HWnd;
    public uint Value;
    public UIntPtr WParam;
    public IntPtr LParam;
    public uint Time;
    public Point Position;
    public uint Private;
  }

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")]
  private static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  private static bool Down(int key) {
    return (GetAsyncKeyState(key) & 0x8000) != 0;
  }

  private static string KeyName(int vk) {
    if (vk >= 0x30 && vk <= 0x39) return ((char)vk).ToString();
    if (vk >= 0x41 && vk <= 0x5A) return ((char)vk).ToString();
    if (vk >= 0x70 && vk <= 0x87) return "F" + (vk - 0x6F).ToString();
    switch (vk) {
      case 0x08: return "Backspace";
      case 0x09: return "Tab";
      case 0x0D: return "Enter";
      case 0x1B: return "Escape";
      case 0x20: return "Space";
      case 0x21: return "PageUp";
      case 0x22: return "PageDown";
      case 0x23: return "End";
      case 0x24: return "Home";
      case 0x25: return "ArrowLeft";
      case 0x26: return "ArrowUp";
      case 0x27: return "ArrowRight";
      case 0x28: return "ArrowDown";
      case 0x2D: return "Insert";
      case 0x2E: return "Delete";
      default: return "";
    }
  }

  private static string Current(int vk) {
    string key = KeyName(vk);
    if (String.IsNullOrEmpty(key)) return "";
    var parts = new List<string>();
    if (Down(VK_CONTROL)) parts.Add("Ctrl");
    if (Down(VK_LWIN) || Down(VK_RWIN)) parts.Add("Meta");
    if (Down(VK_MENU)) parts.Add("Alt");
    if (Down(VK_SHIFT)) parts.Add("Shift");
    parts.Add(key);
    return string.Join("+", parts);
  }

  private static bool Emit(string action) {
    int now = Environment.TickCount;
    if (action == LastAction && Math.Abs(now - LastTick) < 260) return true;
    LastAction = action;
    LastTick = now;
    Console.WriteLine(action + "\t" + GetForegroundWindow().ToInt64().ToString());
    Console.Out.Flush();
    return true;
  }

  private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    int message = wParam.ToInt32();
    if (nCode >= 0 && (message == WM_KEYDOWN || message == WM_SYSKEYDOWN)) {
      KeyboardEvent evt = (KeyboardEvent)Marshal.PtrToStructure(lParam, typeof(KeyboardEvent));
      string combo = Current(evt.VkCode);
      if (!String.IsNullOrEmpty(combo)) {
        if (!String.IsNullOrEmpty(Quick) && combo == Quick) { Emit("QUICK"); return (IntPtr)1; }
        if (!String.IsNullOrEmpty(Screenshot) && combo == Screenshot) { Emit("SCREENSHOT"); return (IntPtr)1; }
        if (!String.IsNullOrEmpty(Sticky) && combo == Sticky) { Emit("STICKY"); return (IntPtr)1; }
      }
    }
    return CallNextHookEx(HookId, nCode, wParam, lParam);
  }

  public static void Run(string quick, string screenshot, string sticky) {
    Quick = quick ?? "";
    Screenshot = screenshot ?? "";
    Sticky = sticky ?? "";
    using (Process process = Process.GetCurrentProcess())
    using (ProcessModule module = process.MainModule) {
      HookId = SetWindowsHookEx(WH_KEYBOARD_LL, Proc, GetModuleHandle(module.ModuleName), 0);
    }
    if (HookId == IntPtr.Zero) Environment.Exit(2);
    Console.WriteLine("READY");
    Console.Out.Flush();
    Message message;
    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref message);
      DispatchMessage(ref message);
    }
    UnhookWindowsHookEx(HookId);
  }
}
"@
[XuanNianKeyboardHook]::Run($env:XUANNIAN_KEY_QUICK, $env:XUANNIAN_KEY_SCREENSHOT, $env:XUANNIAN_KEY_STICKY)
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      XUANNIAN_KEY_QUICK: quickKey,
      XUANNIAN_KEY_SCREENSHOT: screenshotKey,
      XUANNIAN_KEY_STICKY: stickyKey,
    },
  });
  keyboardHotkeyProcess = child;
  keyboardHotkeyBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    keyboardHotkeyBuffer += chunk;
    const lines = keyboardHotkeyBuffer.split(/\r?\n/);
    keyboardHotkeyBuffer = lines.pop() || '';
    for (const line of lines) {
      const [action, hwnd] = line.trim().split(/\t+/);
      if (!action || action === 'READY') continue;
      if (action === 'QUICK') showQuickWindow(hwnd);
      if (action === 'SCREENSHOT') triggerScreenshotHotkey().catch(() => {});
      if (action === 'STICKY') triggerQuickStickyHotkey();
    }
  });
  child.on('exit', () => {
    if (keyboardHotkeyProcess === child) keyboardHotkeyProcess = null;
  });
  return true;
}

function startMouseHotkeyHook(settings = {}) {
  stopMouseHotkeyHook();
  const quickMouse = isMouseHotkey(settings.quickMenuHotkey) ? settings.quickMenuHotkey : '';
  const screenshotMouse = isMouseHotkey(settings.screenshotHotkey) ? settings.screenshotHotkey : '';
  const stickyMouse = isMouseHotkey(settings.quickStickyHotkey) ? settings.quickStickyHotkey : '';
  if (!quickMouse && !screenshotMouse && !stickyMouse) return true;

  const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class XuanNianMouseHook {
  private const int WH_MOUSE_LL = 14;
  private const int WM_LBUTTONDOWN = 0x0201;
  private const int WM_LBUTTONUP = 0x0202;
  private const int WM_RBUTTONDOWN = 0x0204;
  private const int WM_RBUTTONUP = 0x0205;
  private const int WM_MBUTTONDOWN = 0x0207;
  private const int WM_MBUTTONUP = 0x0208;
  private const int VK_CONTROL = 0x11;
  private const int VK_MENU = 0x12;
  private const int VK_SHIFT = 0x10;
  private const int VK_LWIN = 0x5B;
  private const int VK_RWIN = 0x5C;

  private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
  private static readonly LowLevelMouseProc Proc = HookCallback;
  private static IntPtr HookId = IntPtr.Zero;
  private static string Quick = "";
  private static string Screenshot = "";
  private static string Sticky = "";
  private static bool SuppressLeft = false;
  private static bool SuppressRight = false;
  private static bool SuppressMiddle = false;

  [StructLayout(LayoutKind.Sequential)]
  private struct Point {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Message {
    public IntPtr HWnd;
    public uint Value;
    public UIntPtr WParam;
    public IntPtr LParam;
    public uint Time;
    public Point Position;
    public uint Private;
  }

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")]
  private static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  private static bool Down(int key) {
    return (GetAsyncKeyState(key) & 0x8000) != 0;
  }

  private static string Current(string mouse) {
    var parts = new List<string>();
    if (Down(VK_CONTROL)) parts.Add("Ctrl");
    if (Down(VK_LWIN) || Down(VK_RWIN)) parts.Add("Meta");
    if (Down(VK_MENU)) parts.Add("Alt");
    if (Down(VK_SHIFT)) parts.Add("Shift");
    parts.Add(mouse);
    return string.Join("+", parts);
  }

  private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    int message = wParam.ToInt32();
    if (nCode >= 0) {
      if (message == WM_LBUTTONUP && SuppressLeft) {
        SuppressLeft = false;
        return (IntPtr)1;
      }
      if (message == WM_RBUTTONUP && SuppressRight) {
        SuppressRight = false;
        return (IntPtr)1;
      }
      if (message == WM_MBUTTONUP && SuppressMiddle) {
        SuppressMiddle = false;
        return (IntPtr)1;
      }
      if (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN || message == WM_MBUTTONDOWN) {
        string mouse = message == WM_LBUTTONDOWN ? "MouseLeft" : (message == WM_RBUTTONDOWN ? "MouseRight" : "MouseMiddle");
        string combo = Current(mouse);
        if (!String.IsNullOrEmpty(Quick) && combo == Quick) {
          if (mouse == "MouseLeft") SuppressLeft = true; else if (mouse == "MouseRight") SuppressRight = true; else SuppressMiddle = true;
          Console.WriteLine("QUICK\t" + GetForegroundWindow().ToInt64().ToString());
          Console.Out.Flush();
          return (IntPtr)1;
        }
        if (!String.IsNullOrEmpty(Screenshot) && combo == Screenshot) {
          if (mouse == "MouseLeft") SuppressLeft = true; else if (mouse == "MouseRight") SuppressRight = true; else SuppressMiddle = true;
          Console.WriteLine("SCREENSHOT\t" + GetForegroundWindow().ToInt64().ToString());
          Console.Out.Flush();
          return (IntPtr)1;
        }
        if (!String.IsNullOrEmpty(Sticky) && combo == Sticky) {
          if (mouse == "MouseLeft") SuppressLeft = true; else if (mouse == "MouseRight") SuppressRight = true; else SuppressMiddle = true;
          Console.WriteLine("STICKY\t" + GetForegroundWindow().ToInt64().ToString());
          Console.Out.Flush();
          return (IntPtr)1;
        }
      }
    }
    return CallNextHookEx(HookId, nCode, wParam, lParam);
  }

  public static void Run(string quick, string screenshot, string sticky) {
    Quick = quick ?? "";
    Screenshot = screenshot ?? "";
    Sticky = sticky ?? "";
    using (Process process = Process.GetCurrentProcess())
    using (ProcessModule module = process.MainModule) {
      HookId = SetWindowsHookEx(WH_MOUSE_LL, Proc, GetModuleHandle(module.ModuleName), 0);
    }
    if (HookId == IntPtr.Zero) Environment.Exit(2);
    Message message;
    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref message);
      DispatchMessage(ref message);
    }
    UnhookWindowsHookEx(HookId);
  }
}
"@
[XuanNianMouseHook]::Run($env:XUANNIAN_MOUSE_QUICK, $env:XUANNIAN_MOUSE_SCREENSHOT, $env:XUANNIAN_MOUSE_STICKY)
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      XUANNIAN_MOUSE_QUICK: quickMouse,
      XUANNIAN_MOUSE_SCREENSHOT: screenshotMouse,
      XUANNIAN_MOUSE_STICKY: stickyMouse,
    },
  });
  mouseHotkeyProcess = child;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    mouseHotkeyBuffer += chunk;
    const lines = mouseHotkeyBuffer.split(/\r?\n/);
    mouseHotkeyBuffer = lines.pop() || '';
    for (const line of lines) {
      const [action, hwnd] = line.trim().split(/\t+/);
      if (action === 'QUICK') showQuickWindow(hwnd);
      if (action === 'SCREENSHOT') triggerScreenshotHotkey().catch(() => {});
      if (action === 'STICKY') triggerQuickStickyHotkey();
    }
  });
  child.on('exit', () => {
    if (mouseHotkeyProcess === child) mouseHotkeyProcess = null;
  });
  return true;
}

function startNativeHotkeyHook(settings = {}) {
  stopNativeHotkeyHook();
  if (process.platform !== 'win32') return false;
  const helper = clipboardHelperPath();
  if (!helper || !fs.existsSync(helper)) return false;
  const quickKey = isKeyboardHotkey(settings.quickMenuHotkey) ? normalizeAccelerator(settings.quickMenuHotkey).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
  const screenshotKey = isKeyboardHotkey(settings.screenshotHotkey) ? normalizeAccelerator(settings.screenshotHotkey).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
  const stickyKey = isKeyboardHotkey(settings.quickStickyHotkey) ? normalizeAccelerator(settings.quickStickyHotkey).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
  const quickMouse = isMouseHotkey(settings.quickMenuHotkey) ? settings.quickMenuHotkey : '';
  const screenshotMouse = isMouseHotkey(settings.screenshotHotkey) ? settings.screenshotHotkey : '';
  const stickyMouse = isMouseHotkey(settings.quickStickyHotkey) ? settings.quickStickyHotkey : '';
  const child = spawn(helper, ['hotkeys', quickKey, screenshotKey, stickyKey, quickMouse, screenshotMouse, stickyMouse], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  nativeHotkeyProcess = child;
  nativeHotkeyBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    nativeHotkeyBuffer += chunk;
    const lines = nativeHotkeyBuffer.split(/\r?\n/);
    nativeHotkeyBuffer = lines.pop() || '';
    for (const rawLine of lines) {
      const parts = rawLine.trim().split(/\t+/);
      const action = parts[0];
      if (!action || action === 'READY') continue;
      if (action === 'QUICK') showQuickWindow(parts[1]);
      else if (action === 'SCREENSHOT') triggerScreenshotHotkey().catch(() => {});
      else if (action === 'STICKY') triggerQuickStickyHotkey();
      else if (action === 'CLICK') handleGlobalMouseClick(parts[1], parts[2], parts[3]);
    }
  });
  child.on('exit', () => {
    if (nativeHotkeyProcess === child) nativeHotkeyProcess = null;
  });
  return true;
}

function macShortcutAvailability() {
  const bundle = path.dirname(__dirname);
  const checker = path.basename(bundle) === 'app.asar'
    ? path.join(path.dirname(bundle), 'native', 'xuannian-shortcut-check.node')
    : path.join(bundle, 'build', 'mac-native', 'xuannian-shortcut-check.node');
  try {
    return require(checker).available;
  } catch (error) {
    runtimeLog('native shortcut check unavailable: ' + error.message);
    return undefined; // The Electron registry still works in unbuilt source trees.
  }
}

const macShortcuts = process.platform === 'darwin' ? createMacShortcutRegistry(globalShortcut, {
  quickMenuHotkey: () => showQuickWindow(),
  screenshotHotkey: () => triggerScreenshotHotkey().catch(() => {}),
  quickStickyHotkey: triggerQuickStickyHotkey,
  fileSearchHotkey: showFileSearchWindow,
}, macShortcutAvailability()) : null;

function commitMacShortcuts(transaction, settings) {
  transaction.commit();
  quickHotkey = settings.quickMenuHotkey;
  screenshotHotkey = settings.screenshotHotkey;
  quickStickyHotkey = settings.quickStickyHotkey;
  fileSearchHotkey = settings.fileSearchHotkey;
}

function registerAppHotkeys(settings = {}) {
  if (macShortcuts) {
    commitMacShortcuts(macShortcuts.stage(settings), settings);
    return;
  }
  globalShortcut.unregisterAll();
  stopKeyboardHotkeyHook();
  stopMouseHotkeyHook();
  stopNativeHotkeyHook();
  quickHotkey = settings.quickMenuHotkey || quickHotkey || 'Ctrl+Alt+X';
  screenshotHotkey = settings.screenshotHotkey || screenshotHotkey || 'Ctrl+Alt+D';
  quickStickyHotkey = settings.quickStickyHotkey || quickStickyHotkey || 'Ctrl+Alt+S';
  fileSearchHotkey = settings.fileSearchHotkey || fileSearchHotkey || 'Ctrl+Alt+A';
  const quickOk = isMouseHotkey(quickHotkey) || globalShortcut.register(normalizeAccelerator(quickHotkey), () => {
    showQuickWindow();
  });
  let screenshotOk = true;
  if (screenshotHotkey && screenshotHotkey !== quickHotkey) {
    screenshotOk = isMouseHotkey(screenshotHotkey) || globalShortcut.register(normalizeAccelerator(screenshotHotkey), () => {
      triggerScreenshotHotkey().catch(() => {});
    });
  } else {
    screenshotOk = false;
  }
  let stickyOk = true;
  if (quickStickyHotkey && quickStickyHotkey !== quickHotkey && quickStickyHotkey !== screenshotHotkey) {
    stickyOk = isMouseHotkey(quickStickyHotkey) || globalShortcut.register(normalizeAccelerator(quickStickyHotkey), triggerQuickStickyHotkey);
  } else {
    stickyOk = false;
  }
  let searchOk = true;
  if (fileSearchHotkey && !isMouseHotkey(fileSearchHotkey) && ![quickHotkey, screenshotHotkey, quickStickyHotkey].includes(fileSearchHotkey)) {
    searchOk = globalShortcut.register(normalizeAccelerator(fileSearchHotkey), showFileSearchWindow);
  } else {
    searchOk = false;
  }
  const nativeOk = startNativeHotkeyHook({ quickMenuHotkey: quickHotkey, screenshotHotkey, quickStickyHotkey });
  if (!nativeOk) {
    const keyboardOk = startKeyboardHotkeyHook({ quickMenuHotkey: quickHotkey, screenshotHotkey, quickStickyHotkey });
    const mouseOk = startMouseHotkeyHook({ quickMenuHotkey: quickHotkey, screenshotHotkey, quickStickyHotkey });
    if (!keyboardOk) return { quickOk: false, screenshotOk: false, stickyOk: false, searchOk: false };
    if (!mouseOk) return { quickOk: false, screenshotOk: false, stickyOk: false, searchOk: false };
  }
  return { quickOk, screenshotOk, stickyOk, searchOk };
}

function hotkeyParts(hotkey) {
  return String(hotkey || quickHotkey || 'Ctrl+Alt+X').split('+').map((part) => part.trim()).filter(Boolean);
}

function stopQuickOutsideCloseWatcher() {
  if (quickOutsideCloseTimer) clearInterval(quickOutsideCloseTimer);
  quickOutsideCloseTimer = null;
  quickOutsideCloseChecking = false;
}

function scheduleQuickWindowPrewarm(delay = 80) {
  if (quickWindowPrewarmTimer) clearTimeout(quickWindowPrewarmTimer);
  quickWindowPrewarmTimer = setTimeout(() => {
    quickWindowPrewarmTimer = null;
    if (isQuitting) return;
    if (!quickWindow || quickWindow.isDestroyed()) createQuickWindow();
  }, delay);
}

function hideQuickWindow() {
  if (!quickWindow || quickWindow.isDestroyed()) return false;
  stopQuickOutsideCloseWatcher();
  setQuickEditorMode(false);
  quickWindowFocusedOnce = false;
  quickWindowMoveSession = null;
  try {
    if (quickWindow.isVisible()) quickWindow.hide();
  } catch (_error) {
    return false;
  }
  return true;
}

function startQuickOutsideCloseWatcher() {
  stopQuickOutsideCloseWatcher();
  // Global mouse clicks are handled by the native hotkey helper. Keeping the
  // old foreground polling here would continuously spawn helper processes and
  // is one of the long-running performance drains.
}

function createQuickWindow() {
  quickRecordFeed = createQuickRecordFeed();
  quickNoteFeed = createQuickRecordFeed();
  quickWindowDataDirty = false;
  quickWindowNeedsSnapshot = false;
  quickWindowRevision = dataRevision;
  quickWindow = new BrowserWindow({
    ...quickWindowPlatformOptions(),
    width: 460,
    height: 560,
    minWidth: 460,
    minHeight: 560,
    maxWidth: 760,
    maxHeight: 760,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    icon: appIconPath(),
    title: `玄念${app.getVersion()}快捷面板`,
    transparent: true,
    backgroundColor: '#00000000',
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
    },
  });
  configureQuickWindowPlatform(quickWindow);
  quickWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  attachPageDiagnostics(quickWindow, 'quick');
  quickWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  quickWindow.on('focus', () => {
    quickWindowFocusedOnce = true;
    setTimeout(startQuickOutsideCloseWatcher, 280);
  });
  quickWindow.on('blur', () => {
    setTimeout(() => {
      if (!quickWindow || quickWindow.isDestroyed() || !quickWindow.isVisible()) return;
      if (!quickWindowFocusedOnce || Date.now() - lastQuickToggleAt < 260) return;
      if (!quickWindow.isFocused()) hideQuickWindow();
    }, 80);
  });
  quickWindow.on('hide', stopQuickOutsideCloseWatcher);
  quickWindow.on('closed', () => {
    stopQuickOutsideCloseWatcher();
    quickWindowMoveSession = null;
    quickRecordFeed = createQuickRecordFeed();
    quickWindowFocusedOnce = false;
    quickWindow = null;
    scheduleQuickWindowPrewarm(240);
  });
  const panel = quickWindow;
  panel.webContents.on('did-finish-load', () => {
    if (panel !== quickWindow || !isQuickWindowUsable()) return;
    sendQuickWindow('quick:hotkey', hotkeyParts());
    if (panel.isVisible()) flushQuickWindowRefresh();
  });
  loadAppHtml(panel, 'quick.html');
}

function setQuickEditorMode(enabled) {
  if (!quickWindow || quickWindow.isDestroyed()) return false;
  const nextEnabled = !!enabled;
  if (nextEnabled === quickWindowEditorMode) return true;
  quickWindowEditorMode = nextEnabled;

  if (!nextEnabled) {
    if (quickWindowNormalBounds) quickWindow.setBounds(quickWindowNormalBounds);
    quickWindowNormalBounds = null;
    return true;
  }

  quickWindowNormalBounds = quickWindow.getBounds();
  const display = screen.getDisplayMatching(quickWindowNormalBounds);
  const area = display.workArea;
  const width = Math.min(700, area.width - 24);
  const height = Math.min(720, area.height - 24);
  const centerX = quickWindowNormalBounds.x + Math.round(quickWindowNormalBounds.width / 2);
  const centerY = quickWindowNormalBounds.y + Math.round(quickWindowNormalBounds.height / 2);
  const x = Math.min(Math.max(centerX - Math.round(width / 2), area.x + 12), area.x + area.width - width - 12);
  const y = Math.min(Math.max(centerY - Math.round(height / 2), area.y + 12), area.y + area.height - height - 12);
  quickWindow.setBounds({ x, y, width, height });
  return true;
}

function showQuickWindow(targetHwnd = '') {
  if (!quickWindow || quickWindow.isDestroyed()) createQuickWindow();
  if (!quickWindow) return;
  const width = 460;
  const height = 560;
  quickWindowEditorMode = false;
  quickWindowNormalBounds = null;
  quickWindowFocusedOnce = false;
  lastQuickToggleAt = Date.now();
  const explicitTarget = rememberPasteTarget(targetHwnd);
  if (!explicitTarget) {
    readForegroundWindowHandleAsync()
      .then((hwnd) => rememberPasteTarget(hwnd))
      .catch(() => {});
  }
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const bounds = display.workArea;
  const x = Math.min(Math.max(point.x - Math.round(width / 2), bounds.x + 8), bounds.x + bounds.width - width - 8);
  const y = Math.min(Math.max(point.y - 80, bounds.y + 8), bounds.y + bounds.height - height - 8);
  const current = quickWindow.getBounds();
  if (current.x !== x || current.y !== y || current.width !== width || current.height !== height) {
    quickWindow.setBounds({ x, y, width, height });
  }
  if (!quickWindow.webContents.isLoading()) flushQuickWindowRefresh();
  showQuickWindowPlatform(quickWindow);
  sendQuickWindow('quick:hotkey', hotkeyParts());
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) {
    setTimeout(startQuickOutsideCloseWatcher, 360);
  }
}

function stickyImageAttachment(note) {
  const attachments = Array.isArray(note?.attachments) ? note.attachments : [];
  if (attachments.length !== 1) return null;
  return attachments
    .find((item) => item?.kind === 'image' && (item.path || item.preview || item.dataUrl));
}

function stickySingleMediaAttachment(note) {
  const attachments = Array.isArray(note?.attachments) ? note.attachments : [];
  if (attachments.length !== 1) return null;
  const item = attachments[0];
  if (item?.kind === 'image' && (item.path || item.preview || item.dataUrl)) return item;
  if (item?.kind === 'video' && (item.path || item.preview || item.dataUrl)) return item;
  if (item?.path || item?.preview || item?.dataUrl || item?.files?.length) return item;
  return null;
}

function stickyRenderableAttachments(note) {
  const attachments = Array.isArray(note?.attachments) ? note.attachments : [];
  const rank = (item) => {
    if (item?.kind === 'image') return 0;
    if (item?.kind === 'video') return 1;
    if (item?.kind === 'audio') return 2;
    if (item?.kind === 'folder') return 3;
    return 4;
  };
  return [...attachments].sort((a, b) => rank(a) - rank(b));
}

function isMediaOnlyStickyAttachmentSet(attachments = []) {
  return attachments.length > 0 && attachments.every((item) => item?.kind === 'image' || item?.kind === 'video');
}

function shouldUseFreeStickyAttachmentGrid(note) {
  const attachments = stickyRenderableAttachments(note);
  return attachments.length > 6 && !isMediaOnlyStickyAttachmentSet(attachments);
}

function stickyAttachmentLayoutRatio(item) {
  if (item?.kind === 'image') {
    const imageSize = imageSizeFromAttachment(item);
    if (imageSize?.width > 0 && imageSize?.height > 0) {
      return Math.max(0.28, Math.min(4.2, imageSize.width / imageSize.height));
    }
  }
  if (item?.kind === 'video') return 16 / 9;
  return 1;
}

function stickyAttachmentGridRatio(note) {
  const attachments = stickyRenderableAttachments(note);
  if (attachments.length < 2) return 0;
  if (shouldUseFreeStickyAttachmentGrid(note)) return 0;
  const visualCount = attachments.filter((item) => item?.kind === 'image' || item?.kind === 'video').length;
  if (attachments.length > 18 && visualCount === 0) return 1;
  const rows = [];
  for (let i = 0; i < attachments.length; i += 2) {
    rows.push(attachments.slice(i, i + 2));
  }
  const rowRatios = rows.map((row) => row.reduce((sum, item) => sum + stickyAttachmentLayoutRatio(item), 0));
  const maxRowRatio = Math.max(1, ...rowRatios);
  return maxRowRatio / rows.length;
}

function singleStickyMediaRatio(item) {
  if (!item) return 0;
  if (item.kind === 'video') return 16 / 9;
  if (item.kind !== 'image') return 1;
  const size = imageSizeFromAttachment(item);
  if (size?.width > 0 && size?.height > 0) return Math.max(0.2, Math.min(6, size.width / size.height));
  return 0;
}

function imageSizeFromAttachment(item) {
  if (!item) return null;
  if (item.kind && item.kind !== 'image') return null;
  const sourceName = String(item.path || item.preview || item.name || '');
  if (sourceName && !isImageFile(sourceName) && !String(item.dataUrl || item.preview || '').startsWith('data:image/')) return null;
  try {
    let image = null;
    if (item.path && path.isAbsolute(String(item.path)) && fs.existsSync(item.path)) {
      image = nativeImage.createFromPath(item.path);
    } else if (String(item.preview || '').startsWith('file://')) {
      const filePath = parseFileUrl(item.preview);
      if (filePath && fs.existsSync(filePath)) image = nativeImage.createFromPath(filePath);
    } else if (String(item.dataUrl || item.preview || '').startsWith('data:image/')) {
      image = nativeImage.createFromDataURL(item.dataUrl || item.preview);
    }
    const size = image && !image.isEmpty() ? image.getSize() : null;
    if (size?.width > 0 && size?.height > 0) return size;
  } catch {}
  return null;
}

function estimateStickyTextHeight(text, contentWidth) {
  const value = String(text || '').trim();
  if (!value) return 0;
  const charsPerLine = Math.max(10, Math.floor(Math.max(180, contentWidth) / 8.2));
  const lines = value.split(/\r?\n/).reduce((sum, line) => (
    sum + Math.max(1, Math.ceil(Array.from(line || ' ').length / charsPerLine))
  ), 0);
  return Math.min(220, Math.max(42, lines * 24));
}

function isLongStickyText(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  const lineCount = value.split(/\r?\n/).length;
  return Array.from(value).length > 160 || lineCount > 5;
}

function visibleStickyTextHeight(text, contentWidth) {
  const estimated = estimateStickyTextHeight(text, contentWidth);
  return isLongStickyText(text) ? Math.min(112, estimated) : estimated;
}

function clampBoundsToArea(bounds, area) {
  const width = Math.min(Math.max(Math.round(bounds.width), 180), Math.max(180, area.width - 24));
  const height = Math.min(Math.max(Math.round(bounds.height), 140), Math.max(140, area.height - 24));
  const x = Math.min(Math.max(Math.round(bounds.x), area.x + 12), area.x + area.width - width - 12);
  const y = Math.min(Math.max(Math.round(bounds.y), area.y + 12), area.y + area.height - height - 12);
  return { x, y, width, height };
}

function stickyWindowLayoutForNote(note, area) {
  if (shouldUseFreeStickyAttachmentGrid(note)) {
    return { width: STICKY_FREE_GRID_DEFAULT_WIDTH, height: STICKY_FREE_GRID_DEFAULT_HEIGHT };
  }
  const gridRatio = stickyAttachmentGridRatio(note);
  if (gridRatio > 0) {
    const hasText = !!String(note?.content || '').trim();
    const horizontalExtra = 24;
    const baseExtra = 38 + 22;
    const maxWidth = Math.min(760, area.width - 48);
    const maxHeight = Math.min(area.height - 48, Math.round(area.height * 0.88));
    let contentWidth = Math.min(maxWidth - horizontalExtra, Math.max(300, Math.round(area.width * 0.36)));
    const heightFor = (width) => (
      baseExtra
      + visibleStickyTextHeight(note?.content, width)
      + (hasText ? 10 : 0)
      + Math.round(width / gridRatio)
    );
    let height = heightFor(contentWidth);
    if (height > maxHeight) {
      const fixed = baseExtra + visibleStickyTextHeight(note?.content, contentWidth) + (hasText ? 10 : 0);
      contentWidth = Math.max(180 - horizontalExtra, Math.floor((maxHeight - fixed) * gridRatio));
      height = heightFor(contentWidth);
    }
    return { width: Math.round(contentWidth + horizontalExtra), height: Math.round(height) };
  }
  const media = stickySingleMediaAttachment(note);
  const ratio = singleStickyMediaRatio(media);
  if (!(ratio > 0)) return { width: 360, height: 360 };
  if (isLongStickyText(note?.content)) return { width: 360, height: 360 };
  const hasText = !!String(note?.content || '').trim();
  const mediaCaptionHeight = media?.kind === 'video' ? 22 : 0;
  const maxWidth = Math.min(920, area.width - 48);
  const maxHeight = Math.min(area.height - 48, Math.round(area.height * 0.88));
  const horizontalExtra = 24;
  const baseExtra = 38 + 22;
  let contentWidth = Math.min(
    maxWidth - horizontalExtra,
    Math.max(280, isLongStickyText(note?.content) ? 360 - horizontalExtra : Math.round(area.width * 0.42)),
  );

  const heightFor = (width) => {
    const textHeight = visibleStickyTextHeight(note?.content, width);
    return baseExtra + textHeight + (hasText ? 10 : 0) + Math.round(width / ratio) + mediaCaptionHeight;
  };

  let height = heightFor(contentWidth);
  if (height > maxHeight) {
    const textHeight = visibleStickyTextHeight(note?.content, contentWidth);
    const fixed = baseExtra + textHeight + (hasText ? 10 : 0) + mediaCaptionHeight;
    contentWidth = Math.max(180 - horizontalExtra, Math.floor((maxHeight - fixed) * ratio));
    height = heightFor(contentWidth);
  }
  return {
    width: Math.round(contentWidth + horizontalExtra),
    height: Math.round(height),
  };
}

function initialStickyImageLayout(note, windowSize) {
  if (shouldUseFreeStickyAttachmentGrid(note)) return null;
  const gridRatio = stickyAttachmentGridRatio(note);
  if (gridRatio > 0 && windowSize?.width > 0 && windowSize?.height > 0) {
    const horizontalExtra = 24;
    const contentWidth = Math.max(80, windowSize.width - horizontalExtra);
    return {
      ratio: Math.max(0.2, Math.min(6, gridRatio)),
      horizontalExtra,
      extraHeight: Math.max(0, Math.round(windowSize.height - contentWidth / gridRatio)),
      textFlexible: isLongStickyText(note?.content),
    };
  }
  const ratio = singleStickyMediaRatio(stickySingleMediaAttachment(note));
  if (!(ratio > 0) || !(windowSize?.width > 0) || !(windowSize?.height > 0)) return null;
  const media = stickySingleMediaAttachment(note);
  const mediaCaptionHeight = media?.kind === 'video' ? 22 : 0;
  const horizontalExtra = 24;
  const contentWidth = Math.max(80, windowSize.width - horizontalExtra);
  return {
    ratio,
    horizontalExtra,
    extraHeight: Math.max(0, Math.round(windowSize.height - contentWidth / ratio)),
    textFlexible: isLongStickyText(note?.content),
  };
}

function normalizeStickyImageLayout(layout) {
  if (typeof layout === 'number') {
    const ratio = Number(layout) || 0;
    return ratio > 0 ? { ratio, extraHeight: 0, horizontalExtra: 0 } : null;
  }
  const ratio = Number(layout?.ratio) || 0;
  if (!(ratio > 0)) return null;
  return {
    ratio: Math.max(0.2, Math.min(6, ratio)),
    extraHeight: Math.max(0, Math.min(1000, Number(layout?.extraHeight) || 0)),
    horizontalExtra: Math.max(0, Math.min(200, Number(layout?.horizontalExtra) || 0)),
    textFlexible: !!layout?.textFlexible,
  };
}

function fitStickyWindowToImageLayout(win, layout) {
  if (!win || win.isDestroyed() || !layout?.ratio) return false;
  const current = win.getBounds();
  const display = screen.getDisplayMatching(current);
  const area = display.workArea;
  const horizontalExtra = layout.horizontalExtra || 0;
  const extraHeight = layout.extraHeight || 0;
  const minContentWidth = Math.max(80, 180 - horizontalExtra, (140 - extraHeight) * layout.ratio);
  const maxContentWidth = Math.max(minContentWidth, Math.min(
    area.width - 24 - horizontalExtra,
    (area.height - 24 - extraHeight) * layout.ratio,
  ));
  const contentWidth = Math.min(maxContentWidth, Math.max(minContentWidth, current.width - horizontalExtra));
  const width = Math.round(contentWidth + horizontalExtra);
  const height = Math.round(contentWidth / layout.ratio + extraHeight);
  const next = clampBoundsToArea({
    x: current.x + Math.round((current.width - width) / 2),
    y: current.y,
    width,
    height,
  }, area);
  win.setBounds(next, false);
  return true;
}

function stickyInitialBoundsForSize(size) {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const area = display.workArea;
  return clampBoundsToArea({
    width: size.width,
    height: size.height,
    x: point.x - Math.round(size.width / 2),
    y: point.y - 48,
  }, area);
}

function scheduleStickyDraftPrewarm(delay = 180) {
  if (stickyDraftPrewarmTimer) clearTimeout(stickyDraftPrewarmTimer);
  stickyDraftPrewarmTimer = setTimeout(() => {
    stickyDraftPrewarmTimer = null;
    if (isQuitting) return;
    if (prewarmedStickyDraftWindow && !prewarmedStickyDraftWindow.isDestroyed()) return;
    createStickyNoteWindow({ editNew: true, source: 'sticky', prewarm: true });
  }, delay);
}

// A prepared, never-shown draft can also become a saved note. Claim it
// synchronously and wait for the renderer to replace the editor before show.
const preparingStickyWindows = new WeakSet();
function openPreparedSticky(win, note, source, bounds) {
  prewarmedStickyDraftWindow = null;
  stickyDraftWindows.delete(win);
  stickyNoteWindows.set(note.id, win);
  preparingStickyWindows.add(win);
  const contents = win.webContents;
  const layout = initialStickyImageLayout(note, bounds);
  if (layout) stickyAspectRatios.set(contents.id, layout);
  win.setBounds(bounds, false);
  notifyStickyPinState();
  const show = () => {
    preparingStickyWindows.delete(win);
    if (win.isDestroyed() || stickyNoteWindows.get(note.id) !== win) return;
    win.show();
    win.moveTop();
    win.focus();
  };
  const finish = (_event, ok) => {
    clearTimeout(timer);
    if (win.isDestroyed() || contents.isDestroyed()) return;
    contents.ipc.removeListener('sticky:prepared', finish);
    if (ok) return show();
    // A window in the middle of a reload may miss the prepare message.
    loadAppHtml(win, 'sticky.html', { query: { id: note.id, edit: '0', source } }).then(show);
  };
  const timer = setTimeout(() => finish(null, false), 1200);
  win.once('closed', () => clearTimeout(timer));
  contents.ipc.once('sticky:prepared', finish);
  contents.send('sticky:prepareNote', note.id, source);
  scheduleStickyDraftPrewarm(90);
  return win;
}

function createStickyNoteWindow({ noteId = '', editNew = false, source = '', prewarm = false } = {}) {
  const existing = noteId ? stickyNoteWindows.get(noteId) : null;
  if (existing && !existing.isDestroyed()) {
    if (preparingStickyWindows.has(existing)) return existing;
    existing.show();
    existing.setAlwaysOnTop(true);
    existing.moveTop();
    existing.focus();
    return existing;
  }
  if (editNew && !noteId && source === 'sticky' && !prewarm && prewarmedStickyDraftWindow && !prewarmedStickyDraftWindow.isDestroyed()) {
    const win = prewarmedStickyDraftWindow;
    prewarmedStickyDraftWindow = null;
    const bounds = stickyInitialBoundsForSize({ width: 360, height: 360 });
    win.setBounds(bounds, false);
    const showDraft = () => {
      if (win.isDestroyed()) return;
      win.showInactive();
      win.moveTop();
      win.focus();
      scheduleStickyDraftPrewarm(90);
    };
    // ready-to-show may have fired already. DOM readiness is enough to type.
    if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', showDraft);
    else showDraft();
    return win;
  }
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const area = display.workArea;
  const data = noteId ? loadData({ clone: false }) : null;
  const sourceNote = noteId ? data?.notes?.find((item) => item.id === noteId) : null;
  const sourceSticky = noteId ? data?.stickyNotes?.find((item) => item.id === noteId) : null;
  const noteSource = source || (sourceNote ? 'note' : 'sticky');
  const note = noteSource === 'sticky' ? sourceSticky : (sourceNote || sourceSticky);
  const size = editNew ? { width: 360, height: 360 } : stickyWindowLayoutForNote(note, area);
  const initialBounds = prewarm
    ? { width: size.width, height: size.height, x: area.x - size.width - 80, y: area.y - size.height - 80 }
    : stickyInitialBoundsForSize(size);
  const prepared = prewarmedStickyDraftWindow;
  if (note && !editNew && !prewarm && prepared && !prepared.isDestroyed() && !prepared.isVisible()
    && !prepared.webContents.isDestroyed() && !prepared.webContents.isLoadingMainFrame()
    && prepared.webContents.getURL().includes('/sticky.html?')) {
    return openPreparedSticky(prepared, note, noteSource, initialBounds);
  }
  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: 180,
    minHeight: 140,
    x: initialBounds.x,
    y: initialBounds.y,
    show: false,
    frame: false,
    // Resizing is handled by the in-page handles so DPI scaling cannot bypass
    // the image aspect-ratio calculation through the native Windows border.
    resizable: false,
    thickFrame: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    icon: process.platform === 'win32' ? windowsIcon().image : appIconPath(),
    title: `玄念${app.getVersion()}便签`,
    transparent: true,
    backgroundColor: '#00000000',
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
    },
  });
  if (process.platform === 'win32') win.setAppDetails(windowsLaunchDetails());
  const webContentsId = win.webContents.id;
  stickyWindows.add(win);
  const initialImageLayout = !editNew ? initialStickyImageLayout(note, size) : null;
  if (initialImageLayout) stickyAspectRatios.set(webContentsId, initialImageLayout);
  if (editNew) stickyDraftWindows.add(win);
  if (prewarm) {
    prewarmedStickyDraftWindow = win;
  }
  if (noteId) {
    stickyNoteWindows.set(noteId, win);
    notifyStickyPinState();
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  attachPageDiagnostics(win, prewarm ? 'sticky-prewarm' : 'sticky');
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  win.on('closed', () => {
    if (prewarmedStickyDraftWindow === win) {
      prewarmedStickyDraftWindow = null;
    }
    stickyWindows.delete(win);
    stickyDraftWindows.delete(win);
    stickyMoveSessions.delete(webContentsId);
    stickyResizeSessions.delete(webContentsId);
    stickyAspectRatios.delete(webContentsId);
    for (const [id, stickyWindow] of stickyNoteWindows) {
      if (stickyWindow !== win) continue;
      stickyNoteWindows.delete(id);
      notifyStickyPinState();
      break;
    }
    if (!prewarmedStickyDraftWindow && !stickyDraftPrewarmTimer) scheduleStickyDraftPrewarm(120);
  });
  loadAppHtml(win, 'sticky.html', {
    query: { id: noteId || '', edit: editNew ? '1' : '0', source: editNew ? (source || 'sticky') : noteSource },
  });
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    if (prewarm) return;
    win.show();
    win.moveTop();
    win.focus();
    if (editNew && !noteId) scheduleStickyDraftPrewarm(90);
  });
  return win;
}

function showStickyNoteWindow(options = {}) {
  return createStickyNoteWindow(options);
}

function focusStickyWindowByWebContents(webContents) {
  const win = applicationWindowForWebContents(webContents);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  win.setAlwaysOnTop(true);
  win.moveTop();
  win.focus();
  return true;
}

function createWindow() {
  mainRecordFeed = createQuickRecordFeed();
  mainWindowDataReady = false;
  pendingMainRefresh = '';
  mainNotesDirty = false;
  mainNoteFeed = createQuickRecordFeed();
  mainWindow = createApplicationWindow({
    skipTaskbar: false,
    minimizable: true,
    windowsAppDetails: windowsLaunchDetails(),
    width: 1180,
    height: 780,
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    icon: process.platform === 'win32' ? windowsIcon().image : appIconPath(),
    title: `玄念${app.getVersion()}`,
    frame: process.platform === 'darwin',
    resizable: true,
    thickFrame: true,
    maximizable: true,
    fullscreenable: true,
    autoHideMenuBar: true,
    backgroundColor: '#f4f4f4',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
    },
  });
  const layoutApplicationView = () => {
    if (mainWindow.isDestroyed()) return;
    if (mediaPortalViewHost === 'main-background' && mediaPortalView && !mediaPortalView.webContents.isDestroyed()) {
      attachMediaPortalViewToMainBackground(mediaPortalView);
    }
  };
  layoutApplicationView();
  mainWindow.on('resize', layoutApplicationView);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  attachPageDiagnostics(mainWindow, 'main');
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  const mainSession = mainWindow.webContents.session;
  const canUseMainPermission = (webContents, permission) => (
    permission === 'media'
    || (permission === 'fullscreen' && webContents === mainWindow?.webContents)
  );
  mainSession.setPermissionCheckHandler((webContents, permission) => canUseMainPermission(webContents, permission));
  mainSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(canUseMainPermission(webContents, permission));
  });
  mainWindow.setResizable(true);
  mainWindow.setMinimumSize(MAIN_WINDOW_MIN_WIDTH, MAIN_WINDOW_MIN_HEIGHT);
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    hideMainToTray();
  });
  mainWindow.on('minimize', notifyMainSuspend);
  mainWindow.on('show', flushMainWindowRefresh);
  mainWindow.on('restore', flushMainWindowRefresh);
  mainWindow.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) mainWindowDataReady = false;
  });
  if (process.platform === 'win32') {
    const showInTaskbar = () => {
      if (mainWindow.isDestroyed()) return;
      mainWindow.setSkipTaskbar(false);
      const icon = windowsIcon().image;
      if (icon) mainWindow.setIcon(icon);
    };
    mainWindow.on('restore', showInTaskbar);
    mainWindow.on('show', showInTaskbar);
    if (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) {
      setImmediate(() => require('./windows-taskbar').refreshInstalledIcons({
        shell, executable: process.execPath, appId: WINDOWS_APP_ID, resource: windowsIcon().resource,
        links: [path.join(app.getPath('desktop'), '玄念.lnk'),
          path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', '玄念.lnk')],
      }));
    }
  }
  mainWindow.on('closed', () => {
    mainWindowResizeSession = null;
    destroyMediaPortalView({ notify: false });
  });
  loadAppHtml(mainWindow, 'index.html');
}

function mediaDirectories() {
  const settings = loadData({ clone: false }).settings || {};
  const configuredDownload = String(settings.mediaDownloadPath || '').trim();
  const configuredFavorite = String(settings.mediaFavoritePath || '').trim();
  const downloadPath = configuredDownload && path.isAbsolute(configuredDownload)
    ? configuredDownload
    : app.getPath('downloads');
  const favoritePath = configuredFavorite && path.isAbsolute(configuredFavorite)
    ? configuredFavorite
    : path.join(app.getPath('documents'), '玄念收藏', '媒体');
  fs.mkdirSync(downloadPath, { recursive: true });
  fs.mkdirSync(favoritePath, { recursive: true });
  return { downloadPath, favoritePath };
}

let mediaDownloadStore;
function mediaDownloads() {
  return mediaDownloadStore ||= createMediaDownloads(
    path.join(app.getPath('userData'), MEDIA_DOWNLOAD_HISTORY_FILE),
    error => runtimeLog('download index upgrade failed: ' + error.message),
  );
}

function rememberCompletedMediaDownload(task) {
  try { mediaDownloads().record(task); }
  catch (error) { runtimeLog('media download history persistence failed: ' + error.message); }
}

function clearCompletedMediaDownloadHistory() {
  try { return mediaDownloads().clearHistory(); }
  catch (error) {
    runtimeLog('media download history clear failed: ' + error.message);
    return { ok: false, cleared: 0, reason: '下载记录清除失败' };
  }
}

function notifyMediaDownloadsChanged(payload = {}) {
  invalidateMediaListCache();
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('media:downloadsChanged', payload || {});
}

function notifyMediaDownloadProgress(payload = {}) {
  if (!payload.videoJobId && ['downloading', 'completed', 'error', 'cancelled'].includes(payload.status)) musicDownloadQueue.advance(payload.id);
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('media:downloadProgress', payload || {});
}

function mediaPortalPendingTask(target = {}, status = 'preparing', extra = {}) {
  const id = String(target.taskId || '').trim();
  if (!id) return null;
  return {
    id,
    name: String(target.taskName || target.preferredName || '音乐下载').trim().slice(0, 260),
    path: '',
    location: target.location === 'favorite' ? 'favorites' : 'downloads',
    status,
    receivedBytes: 0,
    totalBytes: 0,
    percent: 0,
    updatedAt: Date.now(),
    ...extra,
  };
}

function failMediaPortalPendingTask(webContents, status = 'error') {
  if (!webContents || webContents.isDestroyed()) return;
  const target = mediaPortalDownloadTargets.get(webContents) || {};
  const task = mediaPortalPendingTask(target, status);
  if (!task) return;
  target.taskId = '';
  notifyMediaDownloadProgress(task);
}

function claimMediaPortalTaskId(target = {}, fallbackPrefix = 'media') {
  const taskId = String(target.taskId || '').trim()
    || `${fallbackPrefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  target.taskId = '';
  return taskId;
}

async function runMediaFileOperation(label, operation) {
  try {
    return await operation();
  } catch (error) {
    runtimeLog(`${label} failed: ${error?.stack || error}`);
    return { ok: false, reason: '文件操作失败，请检查目录权限或文件是否正被占用' };
  }
}

function sanitizeDownloadFilename(value, mimeType = '') {
  let filename = path.basename(String(value || '').trim())
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 180);
  if (!filename) filename = `media-${Date.now()}`;
  if (!mediaKindForPath(filename)) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime.includes('video/mp4')) filename += '.mp4';
    else if (mime.includes('video/webm')) filename += '.webm';
    else if (mime.includes('audio/mpeg')) filename += '.mp3';
    else if (mime.includes('audio/mp4')) filename += '.m4a';
    else if (mime.includes('audio/flac')) filename += '.flac';
    else if (mime.includes('audio/ogg')) filename += '.ogg';
  }
  return filename;
}

function uniqueMediaDownloadPath(directory, filename) {
  const pending = new Set(Array.from(activeMediaDownloadItems.values(), item => String(item.destination || '').toLowerCase()));
  const extension = path.extname(filename);
  const stem = path.basename(filename, extension);
  let candidate = path.join(directory, filename);
  let suffix = 2;
  while (fs.existsSync(candidate) || pending.has(candidate.toLowerCase())) {
    candidate = path.join(directory, `${stem} (${suffix})${extension}`);
    suffix += 1;
  }
  return candidate;
}

function showMediaDownloadNotification({ status, name, filePath = '', favorite = false } = {}) {
  if (!Notification.isSupported()) return false;
  const completed = status === 'completed';
  const title = completed ? '玄念下载完成' : '玄念下载未完成';
  const body = completed
    ? `${String(name || '媒体文件')} 已保存到${favorite ? '收藏' : '已下载'}`
    : `${String(name || '媒体文件')} 下载失败，请在下载网站中重试`;
  try {
    const notification = new Notification({ title, body, silent: false });
    activeMediaDownloadNotifications.add(notification);
    const release = () => activeMediaDownloadNotifications.delete(notification);
    notification.once('close', release);
    notification.once('failed', release);
    notification.on('click', () => {
      showMainWindow();
      if (completed && filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    });
    notification.show();
    const releaseTimer = setTimeout(release, 30 * 1000);
    releaseTimer.unref?.();
    return true;
  } catch (error) {
    runtimeLog(`media download notification failed: ${error?.message || error}`);
    return false;
  }
}

function mediaPreviewCacheDirectory() {
  return path.join(app.getPath('userData'), MEDIA_PREVIEW_CACHE_DIRECTORY);
}

function mediaPreviewCacheKey(sourceUrl) {
  return crypto.createHash('sha256').update(String(sourceUrl || '')).digest('hex').slice(0, 32);
}

function mediaPreviewCachePath(sourceUrl, extension = '.mp4') {
  const safeExtension = /^\.[a-z0-9]{2,5}$/i.test(String(extension || '')) ? String(extension).toLowerCase() : '.mp4';
  return path.join(mediaPreviewCacheDirectory(), `${mediaPreviewCacheKey(sourceUrl)}${safeExtension}`);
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
    if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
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
  const url = sanitizeRemoteMediaUrl(value);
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

function mediaPortalDownloadStartCount(webContents) {
  return Math.max(0, Number(mediaPortalDownloadStartCounts.get(webContents) || 0));
}

function markMediaPortalTransferStarted(webContents) {
  mediaPortalDownloadStartCounts.set(webContents, mediaPortalDownloadStartCount(webContents) + 1);
  markMediaPortalDownloadStarted(webContents);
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

function streamNodeMediaPortalUrlToFile(url, destination, options = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const value = String(url || '');
    const client = /^https:/i.test(value) ? https : http;
    const temporary = `${destination}.nodepart-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
    const control = options.control || null;
    const maxBytes = Math.max(0, Number(options.maxBytes || 0));
    let output = null;
    let request = null;
    let responseStream = null;
    let unsubscribeControl = null;
    let detachAbort = null;
    let settled = false;
    const cleanupControl = () => {
      unsubscribeControl?.();
      detachAbort?.();
      unsubscribeControl = null;
      detachAbort = null;
    };
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      cleanupControl();
      try { output?.destroy(); } catch {}
      if (error) {
        removePartialMediaFile(temporary);
        reject(error);
      } else {
        resolve(result);
      }
    };
    request = client.get(value, {
      headers: {
        Accept: 'video/mp4,video/*;q=0.9,audio/*;q=0.8,application/octet-stream;q=0.7,*/*;q=0.5',
        ...(String(options.referer || '').trim() ? { Referer: String(options.referer).trim() } : {}),
        'User-Agent': String(options.userAgent || '').trim() || `Mozilla/5.0 XuanNian/${app.getVersion()}`,
      },
    }, (response) => {
      responseStream = response;
      const location = response.headers.location;
      if (location && response.statusCode >= 300 && response.statusCode < 400 && redirects < 8) {
        response.resume();
        cleanupControl();
        streamNodeMediaPortalUrlToFile(new URL(location, value).toString(), destination, options, redirects + 1).then(resolve, reject);
        settled = true;
        return;
      }
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      const hintedKind = ['video', 'audio', 'image'].includes(String(options.kindHint || '')) ? String(options.kindHint) : '';
      const textualResponse = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(contentType);
      const kind = textualResponse ? '' : (mediaKindForDownloadUrl(value)
        || (/^video\//i.test(contentType) ? 'video' : (/^audio\//i.test(contentType) ? 'audio' : (/^image\//i.test(contentType) ? 'image' : '')))
        || (hasMp3DownloadName(contentType, response.headers['content-disposition'], hintedKind) ? 'audio' : '')
        || (hintedKind && isMediaUrl(value) ? hintedKind : ''));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        finish(new Error(`HTTP ${response.statusCode}`));
        return;
      }
      if (!kind) {
        response.resume();
        finish(new Error(`unexpected media response ${contentType || 'without content type'}`));
        return;
      }
      try {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        output = fs.createWriteStream(temporary, { flags: 'wx' });
      } catch (error) {
        response.destroy();
        finish(error);
        return;
      }
      const totalBytes = Math.max(0, Number(response.headers['content-length'] || 0));
      if (maxBytes && totalBytes > maxBytes) {
        response.resume();
        finish(mediaPreviewLimitError(maxBytes, totalBytes));
        return;
      }
      let receivedBytes = 0;
      let firstChunk = true;
      if (control) {
        const applyControlState = ({ paused, cancelled }) => {
          if (cancelled) {
            const error = new Error('media download cancelled');
            error.code = 'MEDIA_DOWNLOAD_CANCELLED';
            try { response.destroy(error); } catch {}
            try { request.destroy(error); } catch {}
            finish(error);
          } else if (paused) {
            response.pause();
            request.setTimeout(0);
          } else {
            response.resume();
            request.setTimeout(30000);
          }
        };
        unsubscribeControl = control.subscribe(applyControlState);
        applyControlState(control.snapshot());
        if (settled) return;
      }
      response.on('data', (chunk) => {
        if (firstChunk) {
          firstChunk = false;
          if (!isUsableMediaResponseChunk(chunk, contentType)) {
            const error = new Error(`unexpected media response ${contentType || 'textual payload'}`);
            try { response.destroy(error); } catch {}
            try { request.destroy(error); } catch {}
            finish(error);
            return;
          }
          try {
            options.onStarted?.({ contentType, kind, resolvedUrl: value, totalBytes });
          } catch (error) {
            response.destroy();
            finish(error);
            return;
          }
        }
        receivedBytes += chunk.length;
        if (maxBytes && receivedBytes > maxBytes) {
          const error = mediaPreviewLimitError(maxBytes, receivedBytes);
          try { response.destroy(error); } catch {}
          try { request.destroy(error); } catch {}
          finish(error);
          return;
        }
        if (!output.write(chunk)) response.pause();
        options.onProgress?.({ receivedBytes, totalBytes });
      });
      response.once('end', () => {
        if (!settled) output.end();
      });
      response.once('aborted', () => finish(new Error('media response aborted')));
      response.once('error', finish);
      output.on('drain', () => {
        if (!settled && !control?.paused) response.resume();
      });
      output.once('error', (error) => {
        response.destroy();
        finish(error);
      });
      output.once('finish', () => {
        if (receivedBytes <= 0 || (totalBytes > 0 && totalBytes !== receivedBytes)) {
          finish(new Error('incomplete media response'));
          return;
        }
        try {
          output.close(() => {
            try {
              output = null;
              if (fs.existsSync(destination)) fs.unlinkSync(destination);
              fs.renameSync(temporary, destination);
              finish(null, { ok: true, path: destination, contentType, kind, resolvedUrl: value, receivedBytes, totalBytes: totalBytes || receivedBytes, transport: 'node-http' });
            } catch (error) {
              finish(error);
            }
          });
        } catch (error) {
          finish(error);
        }
      });
      if (control?.paused) response.pause();
    });
    request.setTimeout(30000);
    request.once('timeout', () => request.destroy(new Error('media response timeout')));
    request.once('error', finish);
    if (control) {
      detachAbort = control.attachAbort(() => {
        const error = new Error('media download cancelled');
        error.code = 'MEDIA_DOWNLOAD_CANCELLED';
        try { responseStream?.destroy(error); } catch {}
        try { request?.destroy(error); } catch {}
        finish(error);
      });
      if (settled) detachAbort();
    }
  });
}

async function streamMediaPortalUrlToFile(webContents, url, destination, options = {}) {
  const temporary = `${destination}.part-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  const controller = new AbortController();
  const control = options.control || null;
  const maxBytes = Math.max(0, Number(options.maxBytes || 0));
  const timeout = control ? null : setTimeout(() => controller.abort(), Math.max(30000, Number(options.timeoutMs || MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS)));
  const detachAbort = control?.attachAbort(() => controller.abort()) || null;
  let responseTimeout = null;
  let output = null;
  let reader = null;
  const referer = mediaDownloadReferer(url, options.referer);
  const userAgent = String(webContents?.getUserAgent?.() || '').trim();
  try {
    control?.throwIfCancelled();
    const headers = {
      Accept: 'video/mp4,video/*;q=0.9,audio/*;q=0.8,application/octet-stream;q=0.7,*/*;q=0.5',
    };
    if (referer) headers.Referer = referer;
    if (userAgent) headers['User-Agent'] = userAgent;
    const response = await Promise.race([
      webContents.session.fetch(url, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      }),
      new Promise((_, reject) => {
        responseTimeout = setTimeout(() => {
          controller.abort();
          reject(new Error('media response timeout'));
        }, 25000);
      }),
    ]);
    clearTimeout(responseTimeout);
    responseTimeout = null;
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const resolvedUrl = String(response.url || url);
    const hintedKind = ['video', 'audio', 'image'].includes(String(options.kindHint || '')) ? String(options.kindHint) : '';
    const textualResponse = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(contentType);
    const kind = textualResponse ? '' : (mediaKindForDownloadUrl(resolvedUrl)
      || mediaKindForDownloadUrl(url)
      || (/^video\//i.test(contentType) ? 'video' : (/^audio\//i.test(contentType) ? 'audio' : (/^image\//i.test(contentType) ? 'image' : '')))
      || (hasMp3DownloadName(contentType, response.headers.get('content-disposition'), hintedKind) ? 'audio' : '')
      || (hintedKind && isMediaUrl(resolvedUrl || url) ? hintedKind : ''));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!kind || !response.body) throw new Error(`unexpected media response ${contentType || 'without content type'}`);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch {}
    output = fs.createWriteStream(temporary, { flags: 'wx' });
    reader = response.body.getReader();
    // Fetch delivers decompressed bytes. Only compare wire length for identity encoding.
    const encoding = String(response.headers.get('content-encoding') || '').toLowerCase();
    const totalBytes = !encoding || encoding === 'identity' ? Math.max(0, Number(response.headers.get('content-length') || 0)) : 0;
    if (maxBytes && totalBytes > maxBytes) throw mediaPreviewLimitError(maxBytes, totalBytes);
    let receivedBytes = 0;
    let firstChunk = true;
    while (true) {
      await control?.waitIfPaused();
      const chunk = await reader.read();
      if (chunk.done) break;
      await control?.waitIfPaused();
      const buffer = Buffer.from(chunk.value);
      if (firstChunk) {
        firstChunk = false;
        if (!isUsableMediaResponseChunk(buffer, contentType)) {
          throw new Error(`unexpected media response ${contentType || 'textual payload'}`);
        }
        options.onStarted?.({ contentType, kind, resolvedUrl, totalBytes });
      }
      if (maxBytes && receivedBytes + buffer.length > maxBytes) {
        throw mediaPreviewLimitError(maxBytes, receivedBytes + buffer.length);
      }
      await new Promise((resolve, reject) => output.write(buffer, (error) => error ? reject(error) : resolve()));
      receivedBytes += buffer.length;
      options.onProgress?.({ receivedBytes, totalBytes });
    }
    await new Promise((resolve, reject) => output.end((error) => error ? reject(error) : resolve()));
    output = null;
    if (receivedBytes <= 0 || (totalBytes > 0 && totalBytes !== receivedBytes)) throw new Error('incomplete media response');
    if (fs.existsSync(destination)) fs.unlinkSync(destination);
    fs.renameSync(temporary, destination);
    return { ok: true, path: destination, contentType, kind, resolvedUrl, receivedBytes, totalBytes: totalBytes || receivedBytes };
  } catch (error) {
    try { await reader?.cancel(); } catch {}
    try { output?.destroy(); } catch {}
    removePartialMediaFile(temporary);
    if (isMediaDownloadCancelled(error, control)) {
      const cancelled = new Error('media download cancelled');
      cancelled.code = 'MEDIA_DOWNLOAD_CANCELLED';
      throw cancelled;
    }
    if (error?.code === 'MEDIA_PREVIEW_TOO_LARGE') throw error;
    runtimeLog(`Electron media stream failed, retrying with Node HTTP: ${error?.message || error}`);
    return streamNodeMediaPortalUrlToFile(url, destination, { ...options, referer, userAgent });
  } finally {
    clearTimeout(responseTimeout);
    clearTimeout(timeout);
    detachAbort?.();
  }
}

async function startDirectMediaPortalPreview(webContents, url, referer) {
  const captureState = mediaPortalPreviewCapture;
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
        const filePercent = totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((receivedBytes / totalBytes) * 100))) : 0;
        captureState.state.previewDownloadPercent = filePercent;
        emitMediaPortalProgress(captureState.state, {
          percent: Math.min(99, 94 + Math.round(filePercent * 0.05)),
          message: totalBytes > 0 ? `正在下载临时预览 ${filePercent}%` : '正在下载临时预览',
        });
      },
    });
    if (mediaPortalPreviewCapture === captureState) {
      clearMediaPortalPreviewCapture({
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
    if (mediaPortalPreviewCapture === captureState) clearMediaPortalPreviewCapture(null);
    return { ok: false, started: started || error?.code === 'MEDIA_PREVIEW_TOO_LARGE' };
  }
}

async function startDirectTrackedMediaDownload(webContents, url, referer) {
  const directories = mediaDirectories();
  const target = mediaPortalDownloadTargets.get(webContents) || {};
  const favoriteDownload = target.location === 'favorite';
  const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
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
  const filename = sanitizeDownloadFilename(preferredName
    ? `${path.basename(preferredName, path.extname(preferredName))}${extension}`
    : (mediaKindForPath(sourceName) ? sourceName : `${path.basename(sourceName, path.extname(sourceName))}${extension}`));
  const kind = mediaKindForPath(filename) || kindHint || 'video';
  const downloadPath = mediaCollectionDirectory(rootPath, kind, target.collection || '');
  const destination = uniqueMediaDownloadPath(downloadPath, filename);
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
      if (ok && started && !dismissedMediaDownloadTaskIds.has(taskId)) notifyMediaDownloadProgress(progressPayload('paused'));
      return ok;
    },
    resume() {
      const ok = control.resume();
      if (ok && started && !dismissedMediaDownloadTaskIds.has(taskId)) notifyMediaDownloadProgress(progressPayload('downloading'));
      return ok;
    },
    cancel: () => control.cancel(),
    isPaused: () => control.paused,
  };
  activeMediaDownloadItems.set(taskId, handle);
  try {
    const result = await streamMediaPortalUrlToFile(webContents, url, destination, {
      referer,
      control,
      kindHint,
      onStarted: (details) => {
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
        cancelMediaPortalIdleDestroy();
        markMediaPortalTransferStarted(webContents);
        notifyMediaDownloadProgress(progressPayload('downloading'));
        runtimeLog(`direct tracked media response started bytes=${totalBytes}`);
      },
      onProgress: (progress) => {
        receivedBytes = Number(progress.receivedBytes || 0);
        totalBytes = Number(progress.totalBytes || totalBytes || 0);
        const now = Date.now();
        if (now - lastProgressAt < 120) return;
        lastProgressAt = now;
        if (!dismissedMediaDownloadTaskIds.has(taskId)) notifyMediaDownloadProgress(progressPayload(control.paused ? 'paused' : 'downloading'));
      },
    });
    control.throwIfCancelled();
    if (dismissedMediaDownloadTaskIds.has(taskId)) {
      const cancelled = new Error('media download cancelled');
      cancelled.code = 'MEDIA_DOWNLOAD_CANCELLED';
      throw cancelled;
    }
    receivedBytes = Number(result.receivedBytes || receivedBytes || 0);
    totalBytes = Number(result.totalBytes || receivedBytes || 0);
    const completedTask = progressPayload('completed');
    rememberCompletedMediaDownload(completedTask);
    notifyMediaDownloadProgress(completedTask);
    notifyMediaDownloadsChanged({ status: 'completed', path: destination, favorite: favoriteDownload, message: favoriteDownload ? '媒体已下载到收藏目录' : '媒体已下载' });
    showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: favoriteDownload });
    runtimeLog(`direct tracked media completed bytes=${receivedBytes} path=${destination}`);
    return { ok: true, started: true, path: destination };
  } catch (error) {
    const dismissed = dismissedMediaDownloadTaskIds.delete(taskId);
    if (dismissed || isMediaDownloadCancelled(error, control)) {
      removePartialMediaFile(destination);
      runtimeLog(`direct tracked media download cancelled task=${taskId}`);
      return { ok: false, started, cancelled: true };
    }
    runtimeLog(`direct tracked media failed started=${started}: ${error?.message || error}`);
    if (started) {
      notifyMediaDownloadProgress(progressPayload('error'));
      notifyMediaDownloadsChanged({ status: 'error', message: '下载连接中断，请重新尝试' });
      showMediaDownloadNotification({ status: 'error', name: filename });
    }
    return { ok: false, started };
  } finally {
    activeMediaDownloadItems.delete(taskId);
    dismissedMediaDownloadTaskIds.delete(taskId);
    if (started) activeMediaPortalDownloads = Math.max(0, activeMediaPortalDownloads - 1);
    if (!activeMediaPortalDownloads && !mediaPortalInputState) scheduleMediaPortalIdleDestroy();
  }
}

function startCapturedMediaPortalDownload(webContents, url) {
  if (webContents.isDestroyed() || webContents.musicDownloadExpired) return null;
  const target = mediaPortalDownloadTargets.get(webContents) || {};
  const musicDownload = isGequbaoMusicUrl(target.url);
  if (musicDownload && (!target.taskId || target.connecting)) return null;
  const safeUrl = sanitizeRemoteMediaUrl(url);
  if (musicDownload && mediaPortalInputState?.expectedMusicDownloadUrl && !isExpectedMusicDownload(webContents, safeUrl)) return null;
  if (!isDirectMediaActionUrl(safeUrl) && !isExpectedMusicDownload(webContents, safeUrl)) {
    runtimeLog(`ignored non-media portal download source=${String(url || '').slice(0, 260)}`);
    return null;
  }
  const portalReferer = webContents.getURL();
  if (musicDownload) {
    target.connecting = true;
    // The provider's confirmed URL works with Chromium's download manager.
    // will-download owns the task and reports when the real transfer starts.
    try { webContents.downloadURL(safeUrl); } catch {
      if (mediaPortalInputState?.automationMode === 'music-download' && mediaPortalDownloadTargets.get(webContents) === target) {
        void completeMediaPortalAutomation(mediaPortalInputState, { ok: false, reason: 'download-connection-failed' });
      }
    }
    return null;
  }
  const previewCapture = mediaPortalPreviewCapture?.webContents === webContents;
  const sourceUrl = previewCapture
    ? String(mediaPortalPreviewCapture?.sourceUrl || '')
    : String(mediaPortalParsedVideo?.sourceUrl || '');
  const direct = (async () => {
    let resolvedUrl = safeUrl;
    if (/\.m4s(?:[?#]|$)/i.test(resolvedUrl) && bilibiliProgressiveApiUrl(sourceUrl)) {
      const playableUrl = await resolveBilibiliProgressiveDownload(webContents, sourceUrl);
      if (playableUrl) resolvedUrl = playableUrl;
    }
    const referer = mediaDownloadReferer(resolvedUrl, portalReferer);
    return previewCapture
      ? startDirectMediaPortalPreview(webContents, resolvedUrl, referer)
      : startDirectTrackedMediaDownload(webContents, resolvedUrl, referer);
  })();
  direct.then((result) => {
    if (result?.started || webContents.isDestroyed()) return;
    if (previewCapture) {
      runtimeLog('direct media preview request did not start; preview remains unavailable');
      if (mediaPortalPreviewCapture?.webContents === webContents) clearMediaPortalPreviewCapture(null);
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
    && mediaPortalPresentationMode === 'preview'
    && webContents === mediaPortalView?.webContents
  );
  electronSession.setPermissionCheckHandler((webContents, permission) => canUsePortalPermission(webContents, permission));
  electronSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(canUsePortalPermission(webContents, permission));
  });
  electronSession.on('will-download', (event, item, webContents) => {
    if (!webContents || webContents.musicDownloadExpired) { item.cancel(); return; }
    if (mediaPortalPreviewCapture?.webContents === webContents) {
      const captureState = mediaPortalPreviewCapture;
      const filename = sanitizeDownloadFilename(item.getFilename(), item.getMimeType());
      const mimeType = String(item.getMimeType() || '');
      const filenameKind = mediaKindForPath(filename);
      const urlKind = mediaKindForDownloadUrl(item.getURL());
      const textualMime = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(mimeType);
      const kind = textualMime ? '' : (filenameKind || urlKind || (/^video\//i.test(mimeType) ? 'video' : ''));
      if (kind !== 'video') {
        event.preventDefault();
        clearMediaPortalPreviewCapture(null);
        return;
      }
      captureState.started = true;
      clearTimeout(captureState.startTimeout);
      const extension = filenameKind === 'video'
        ? path.extname(filename)
        : (urlKind === 'video' ? mediaExtensionForDownloadUrl(item.getURL()) : '.mp4');
      const destination = mediaPreviewCachePath(captureState.sourceUrl, extension);
      const initialBytes = Math.max(0, Number(item.getTotalBytes() || 0));
      if (MEDIA_PREVIEW_MAX_BYTES && initialBytes > MEDIA_PREVIEW_MAX_BYTES) {
        event.preventDefault();
        runtimeLog(`media preview download skipped bytes=${initialBytes} limit=${MEDIA_PREVIEW_MAX_BYTES}`);
        clearMediaPortalPreviewCapture(null);
        return;
      }
      try {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        if (fs.existsSync(destination)) fs.unlinkSync(destination);
        item.setSavePath(destination);
      } catch (error) {
        runtimeLog('media preview cache path failed: ' + (error?.message || error));
        event.preventDefault();
        clearMediaPortalPreviewCapture(null);
        return;
      }
      captureState.item = item;
      const updatePreviewProgress = () => {
        const receivedBytes = Math.max(0, Number(item.getReceivedBytes() || 0));
        const totalBytes = Math.max(0, Number(item.getTotalBytes() || 0));
        if (MEDIA_PREVIEW_MAX_BYTES && (receivedBytes > MEDIA_PREVIEW_MAX_BYTES || totalBytes > MEDIA_PREVIEW_MAX_BYTES)) {
          runtimeLog(`media preview download cancelled bytes=${Math.max(receivedBytes, totalBytes)} limit=${MEDIA_PREVIEW_MAX_BYTES}`);
          clearMediaPortalPreviewCapture(null);
          return;
        }
        const filePercent = totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((receivedBytes / totalBytes) * 100))) : 0;
        captureState.state.previewDownloadPercent = filePercent;
        emitMediaPortalProgress(captureState.state, {
          percent: Math.min(99, 94 + Math.round(filePercent * 0.05)),
          message: totalBytes > 0 ? `正在下载临时预览 ${filePercent}%` : '正在下载临时预览',
        });
      };
      item.on('updated', updatePreviewProgress);
      item.once('done', (_doneEvent, downloadState) => {
        if (downloadState === 'completed' && fs.existsSync(destination)) {
          clearMediaPortalPreviewCapture({
            url: pathToFileURL(destination).href,
            localPath: destination,
            filename,
            mimeType,
            embedded: false,
            temporary: true,
          });
        } else {
          try { if (fs.existsSync(destination)) fs.unlinkSync(destination); } catch {}
          clearMediaPortalPreviewCapture(null);
        }
      });
      return;
    }
    const target = mediaPortalDownloadTargets.get(webContents) || {};
    const favoriteDownload = target.location === 'favorite';
    const receivedFilename = sanitizeDownloadFilename(item.getFilename(), item.getMimeType());
    const mimeType = String(item.getMimeType() || '');
    const filenameKind = mediaKindForPath(receivedFilename);
    const urlKind = mediaKindForDownloadUrl(item.getURL());
    const textualMime = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(mimeType);
    const kind = textualMime ? '' : (filenameKind || urlKind
      || (/^video\//i.test(mimeType) ? 'video' : (/^audio\//i.test(mimeType) ? 'audio' : (/^image\//i.test(mimeType) ? 'image' : ''))));
    if (!kind || (isGequbaoMusicUrl(target.url) && (kind !== 'audio' || /^(?:image|video)\//i.test(mimeType) || !target.taskId))) {
      // The ordinary quality card initially downloads its own HTML (#) while
      // the provider is still preparing the actual audio URL.
      const placeholder = mediaPortalInputState?.automationMode === 'music-download' && target.taskId
        && isGequbaoMusicUrl(target.url) && /^text\/html\b/i.test(mimeType) && isMusicSearchDocument(item.getURL(), target.url);
      item.cancel();
      if (placeholder) return;
      if (isGequbaoMusicUrl(target.url) && target.taskId && mediaPortalInputState?.automationMode === 'music-download') {
        void completeMediaPortalAutomation(mediaPortalInputState, { ok: false, reason: 'download-connection-failed' });
      }
      notifyMediaDownloadsChanged({ status: 'blocked', message: '已拦截非媒体文件下载' });
      return;
    }
    let filename = receivedFilename;
    if (String(target.preferredName || '').trim()) {
      const extension = filenameKind === kind
        ? path.extname(receivedFilename)
        : (urlKind === kind ? mediaExtensionForDownloadUrl(item.getURL(), kind === 'audio' ? '.mp3' : (kind === 'image' ? '.jpg' : '.mp4')) : (kind === 'audio' ? '.mp3' : (kind === 'image' ? '.jpg' : '.mp4')));
      const displayName = path.basename(String(target.preferredName).trim(), path.extname(String(target.preferredName).trim()));
      filename = sanitizeDownloadFilename(`${displayName}${extension}`, item.getMimeType());
    } else if (!filenameKind) {
      const extension = kind === 'audio' ? '.mp3' : (kind === 'image' ? '.jpg' : '.mp4');
      filename = sanitizeDownloadFilename(path.basename(receivedFilename, path.extname(receivedFilename)) + extension, item.getMimeType());
    }
    let destination;
    try {
      const directories = mediaDirectories();
      const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
      const downloadPath = mediaCollectionDirectory(rootPath, kind, target.collection || '');
      fs.mkdirSync(downloadPath, { recursive: true });
      destination = uniqueMediaDownloadPath(downloadPath, filename);
      item.setSavePath(destination);
    } catch (error) {
      item.cancel();
      runtimeLog(`media download save path failed: ${error.message || error}`);
      if (isGequbaoMusicUrl(target.url) && target.taskId && mediaPortalInputState?.automationMode === 'music-download') {
        void completeMediaPortalAutomation(mediaPortalInputState, { ok: false, reason: 'download-folder-unavailable' });
      }
      notifyMediaDownloadsChanged({ status: 'error', message: '下载目录无法写入，请在设置中更换目录' });
      return;
    }
    activeMediaPortalDownloads += 1;
    cancelMediaPortalIdleDestroy();
    markMediaPortalTransferStarted(webContents);
    const taskId = claimMediaPortalTaskId(target, 'media');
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
          notifyMediaDownloadProgress(progressPayload('paused'));
          return item.isPaused();
        } catch {
          return false;
        }
      },
      resume() {
        try {
          if (item.isPaused()) item.resume();
          notifyMediaDownloadProgress(progressPayload('downloading'));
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
    activeMediaDownloadItems.set(taskId, handle);
    notifyMediaDownloadProgress(progressPayload('downloading'));
    item.on('updated', (_updatedEvent, state) => {
      if (dismissedMediaDownloadTaskIds.has(taskId)) return;
      const now = Date.now();
      if (now - lastProgressAt < 120 && state === 'progressing') return;
      lastProgressAt = now;
      notifyMediaDownloadProgress(progressPayload(state === 'interrupted' ? 'interrupted' : (item.isPaused() ? 'paused' : 'downloading')));
    });
    item.once('done', (_doneEvent, state) => {
      webContents.nativeTransferCount -= 1;
      if (!webContents.nativeTransferCount && webContents.retiredPortalView) {
        setImmediate(() => { if (!webContents.isDestroyed()) webContents.close(); });
      }
      activeMediaDownloadItems.delete(taskId);
      const dismissed = dismissedMediaDownloadTaskIds.delete(taskId);
      activeMediaPortalDownloads = Math.max(0, activeMediaPortalDownloads - 1);
      if (dismissed) {
        removePartialMediaFile(destination);
        runtimeLog(`dismissed media download task ${taskId}`);
      } else if (state === 'completed') {
        const completedTask = progressPayload('completed');
        rememberCompletedMediaDownload(completedTask);
        notifyMediaDownloadProgress(completedTask);
        notifyMediaDownloadsChanged({ status: 'completed', path: destination, favorite: favoriteDownload, message: favoriteDownload ? '媒体已下载到收藏目录' : '媒体已下载' });
        showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: favoriteDownload });
      } else if (state !== 'cancelled') {
        notifyMediaDownloadProgress(progressPayload('error'));
        notifyMediaDownloadsChanged({ status: 'error', message: '下载未完成，请在网站中重试' });
        showMediaDownloadNotification({ status: 'error', name: filename });
      } else {
        removePartialMediaFile(destination);
        notifyMediaDownloadProgress(progressPayload('cancelled'));
      }
      if (!activeMediaPortalDownloads && !mediaPortalInputState) {
        if (mediaPortalView && !mediaPortalView.webContents.isDestroyed()) hideMediaPortalView(mediaPortalView);
        scheduleMediaPortalIdleDestroy();
      }
    });
  });
}

function cancelMediaPortalIdleDestroy() {
  clearTimeout(mediaPortalIdleTimer);
  mediaPortalIdleTimer = null;
}

function destroyMediaPortalView({ notify = true } = {}) {
  cancelMediaPortalIdleDestroy();
  clearMediaPortalInputTimer();
  clearMediaPortalResultSyncTimer();
  clearMediaPortalMusicResultSyncTimer();
  clearMediaPortalProgressTimer();
  clearMediaPortalPreviewCapture();
  clearMediaPortalVerificationMonitor();
  mediaPortalInputState?.musicAbortController?.abort();
  mediaPortalInputState = null;
  mediaPortalRequestId += 1;
  const view = mediaPortalView;
  mediaPortalView = null;
  mediaPortalViewHost = '';
  mediaPortalRequestedVisible = false;
  mediaPortalHtmlFullscreen = false;
  mediaPortalLastVisibleBounds = null;
  mediaPortalPresentationMode = 'browser';
  if (view) {
    try { mainWindow?.contentView?.removeChildView(view); } catch {}
    try {
      if (view.webContents.nativeTransferCount > 0 && !isQuitting) {
        view.webContents.retiredPortalView = true;
        view.setVisible(false);
      } else if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch {}
  }
  if (notify) notifyMediaBrowserState({ destroyed: true });
}

function scheduleMediaPortalIdleDestroy() {
  if (mediaPortalRequestedVisible || mediaPortalIdleTimer || mediaPortalPreviewCapture || mediaPortalInputState || mediaPortalVerificationResume || !mediaPortalView || mediaPortalView.webContents.isDestroyed()) return;
  mediaPortalIdleTimer = setTimeout(() => {
    mediaPortalIdleTimer = null;
    if (mediaPortalRequestedVisible || mediaPortalPreviewCapture || mediaPortalInputState || mediaPortalVerificationResume || activeMediaPortalDownloads) return;
    runtimeLog('destroying idle media portal view');
    destroyMediaPortalView();
  }, MEDIA_PORTAL_IDLE_DESTROY_MS);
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
  if (!activeMediaPortalDownloads && mediaPortalView && !mediaPortalView.webContents.isDestroyed()) {
    hideMediaPortalView(mediaPortalView);
    scheduleMediaPortalIdleDestroy();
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
  notifyMediaBrowserState({ opening: false, autoActionMissing: false, reset: true });
  return { ok: true, requestId: mediaPortalRequestId };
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
    requestId: mediaPortalRequestId,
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
  musicDownloadQueue.wake();
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('media:browserState', mediaBrowserState(extra));
}

function clearMediaPortalInputTimer() {
  clearTimeout(mediaPortalInputTimer);
  mediaPortalInputTimer = null;
}

function clearMediaPortalResultSyncTimer() {
  clearTimeout(mediaPortalResultSyncTimer);
  mediaPortalResultSyncTimer = null;
}

function clearMediaPortalMusicResultSyncTimer() {
  clearTimeout(mediaPortalMusicResultSyncTimer);
  mediaPortalMusicResultSyncTimer = null;
}

function startMediaPortalVideoResultSync(state, view = mediaPortalView) {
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
      activateMediaPortalForTrustedSubmit(view, 320);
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

function startMediaPortalMusicResultSync(state, view = mediaPortalView) {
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
    || mediaPortalRequestedVisible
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
    if (mediaPortalRequestedVisible) return;
    state.visibilityNudgeCount = wakeCount + 1;
    const wakeKind = musicSearch ? 'music search' : 'video result';
    // Some provider pages only start their parser after receiving a real compositor frame.
    // Put the isolated view below the app for a short frame burst, then immediately return it
    // to the offscreen worker. The user never loses the current operation screen.
    activateMediaPortalInBackground(view, visibleMs, wakeKind);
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
      keepMediaPortalWorkerVisible(view);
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

function retireMusicVerificationDocument(view = mediaPortalView) {
  if (!view || view.webContents.isDestroyed()) return;
  view.webContents.musicVerificationDocumentId = 0;
  if (mediaPortalRequestedVisible && mediaPortalPresentationMode === 'browser') return;
  mediaPortalRequestedVisible = false;
  mediaPortalPresentationMode = 'browser';
  keepMediaPortalWorkerVisible(view);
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
  const view = mediaPortalView;
  if (!resume || !view || view.webContents.isDestroyed() || resume.requestId !== mediaPortalRequestId) return false;
  clearMediaPortalVerificationMonitor({ clearResume: false });
  cancelMediaPortalIdleDestroy();
  const poll = async () => {
    if (mediaPortalVerificationResume !== resume || resume.requestId !== mediaPortalRequestId) return;
    if (!mediaPortalVerificationResume || !mediaPortalView || mediaPortalView.webContents.isDestroyed()) {
      clearMediaPortalVerificationMonitor();
      return;
    }
    if (Date.now() - Number(resume.verificationStartedAt || Date.now()) > 10 * 60 * 1000) {
      clearMediaPortalVerificationMonitor();
      retireMusicVerificationDocument(view);
      notifyMediaBrowserState({ requestId: resume.requestId, automationMode: resume.automationMode, securityCheckPending: false, verificationRequired: false, verificationPending: false, verificationTimedOut: true });
      mediaPortalInputState = resume;
      resume.musicDeadlineExpired = true;
      await completeMediaPortalAutomation(resume, { ok: false, reason: 'security-check-timeout' });
      return;
    }
    try {
      const status = await readMusicSnapshot(mediaPortalView.webContents);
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
        notifyMediaBrowserState({ opening: true, requestId: next.requestId, automationMode: next.automationMode, securityCheckPending: false, verificationPending: false, verificationRequired: false, verificationCompleted: true });
        if (next.automationMode === 'music-search' && status.results?.length && isMusicSearchDocument(status.url, next.portalUrl)) {
          await completeMediaPortalAutomation(mediaPortalInputState, { ok: true, results: status.results });
        } else scheduleMediaPortalInput();
        return;
      } else if (status?.requiresHuman && isMusicSearchDocument(status.url, resume.portalUrl) && !view.webContents.musicVerificationDocumentId) {
        view.webContents.musicVerificationDocumentId = resume.requestId;
        notifyMediaBrowserState({ requestId: resume.requestId, automationMode: resume.automationMode, verificationRequired: true, verificationPending: true });
      }
    } catch {}
    mediaPortalVerificationTimer = setTimeout(poll, 700);
  };
  notifyMediaBrowserState({ requestId: resume.requestId, automationMode: resume.automationMode, securityCheckPending: !!resume.managedCheck, verificationPending: !resume.managedCheck, verificationRequired: !resume.managedCheck, verificationCompleted: false, verificationTimedOut: false });
  mediaPortalVerificationTimer = setTimeout(poll, 500);
  return true;
}

function sendMediaPortalEvent(channel, payload = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function clearMediaPortalProgressTimer() {
  clearInterval(mediaPortalProgressTimer);
  mediaPortalProgressTimer = null;
  clearInterval(mediaPortalMusicHeartbeatTimer);
  mediaPortalMusicHeartbeatTimer = null;
}

function startMediaPortalMusicHeartbeat(state, view = mediaPortalView) {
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
  if (String(state.automationMode || '').startsWith('music-')) {
    state.musicDeadlineAt ||= musicOperationDeadline(state.automationMode);
    state.musicAbortController ||= new AbortController();
  }
  emitMediaPortalProgress(state);
  mediaPortalProgressTimer = setInterval(() => {
    if (state.requestId !== mediaPortalRequestId) {
      clearMediaPortalProgressTimer();
      return;
    }
    if (state.musicDeadlineAt && Date.now() >= state.musicDeadlineAt && !state.musicDeadlineExpired) {
      state.musicDeadlineExpired = true;
      state.musicAbortController?.abort();
      clearMediaPortalInputTimer();
      runtimeLog(`music operation total timeout request=${state.requestId} mode=${state.automationMode}`);
      void completeMediaPortalAutomation(state, { ok: false, reason: musicOperationTimeoutReason(state) });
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
  if (href) mediaPortalView.webContents.downloadURL(href);
}

function markMediaPortalDownloadStarted(webContents) {
  const state = mediaPortalInputState;
  if (webContents === mediaPortalView?.webContents && state?.automationMode === 'music-download' && state.requestId === mediaPortalRequestId) {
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

async function prepareMediaPortalVideoPreview(state, parsed) {
  const view = mediaPortalView;
  if (!view || view.webContents.isDestroyed() || state.requestId !== mediaPortalRequestId) return null;
  const cached = findMediaPreviewCache(state.value);
  if (cached) return cached;
  clearMediaPortalPreviewCapture();
  const beginCapture = () => new Promise((resolve) => {
    clearMediaPortalPreviewCapture();
    cancelMediaPortalIdleDestroy();
    keepMediaPortalWorkerVisible(view);
    const capture = {
      requestId: state.requestId,
      webContents: view.webContents,
      sourceUrl: state.value,
      state,
      item: null,
      started: false,
      control: createMediaDownloadControl(),
      resolve,
      timeout: null,
      startTimeout: null,
    };
    capture.startTimeout = setTimeout(() => {
      if (mediaPortalPreviewCapture === capture && !capture.started) clearMediaPortalPreviewCapture(null);
    }, MEDIA_PREVIEW_START_TIMEOUT_MS);
    capture.timeout = setTimeout(() => {
      if (mediaPortalPreviewCapture === capture) clearMediaPortalPreviewCapture(null);
    }, MEDIA_PREVIEW_DOWNLOAD_TIMEOUT_MS);
    mediaPortalPreviewCapture = capture;
  });
  const captureDirectUrl = async (url, label = '临时预览') => {
    if (!isDirectMediaActionUrl(url)) return null;
    const capturedDownload = beginCapture();
    startCapturedMediaPortalDownload(view.webContents, url);
    const captured = await capturedDownload;
    if (captured) captured.label = String(label || '临时预览');
    return captured;
  };
  try {
    const nativePreviewUrl = sanitizeRemoteMediaUrl(parsed.previewUrl);
    if (nativePreviewUrl) {
      const captured = await captureDirectUrl(nativePreviewUrl, '原生预览');
      if (captured) return captured;
    }
    const actionVideo = Array.isArray(parsed.mediaActions)
      ? parsed.mediaActions.find((action) => action?.id === 'video' && action.href)
      : null;
    const actionBackup = Array.isArray(parsed.mediaActions)
      ? parsed.mediaActions.find((action) => action?.id === 'backup' && action.href)
      : null;
    const actionPreview = actionVideo || actionBackup;
    if (actionPreview?.href !== nativePreviewUrl && isDirectMediaActionUrl(actionPreview?.href)) {
      const captured = await captureDirectUrl(actionPreview.href, actionVideo ? '视频预览' : '备用预览');
      if (captured) return captured;
    }
    const directPreviewOption = selectMediaPreviewOption(parsed.qualityOptions, MEDIA_PREVIEW_MAX_BYTES);
    if (isMediaUrl(directPreviewOption?.href)) {
      const captured = await captureDirectUrl(directPreviewOption.href, directPreviewOption.label || parsed.qualityLabel || '临时预览');
      if (captured) return captured;
    }
    if (!parsed.downloadActionReady) {
      const previewUrl = sanitizeRemoteMediaUrl(parsed.previewUrl);
      if (!previewUrl) {
        clearMediaPortalPreviewCapture();
        return null;
      }
      return captureDirectUrl(previewUrl, parsed.qualityLabel || '临时预览');
    }
    if (!directPreviewOption && Array.isArray(parsed.qualityOptions) && parsed.qualityOptions.length) {
      runtimeLog(`media preview skipped because all known qualities exceed ${MEDIA_PREVIEW_MAX_BYTES} bytes`);
      clearMediaPortalPreviewCapture();
      return null;
    }
    const candidateIndex = Number.isInteger(actionVideo?.candidateIndex) && actionVideo.candidateIndex >= 0
      ? actionVideo.candidateIndex
      : (Number.isInteger(directPreviewOption?.index)
        ? directPreviewOption.index
        : Math.max(0, Number(parsed.candidateCount || 1) - 1));
    const capturedDownload = beginCapture();
    expectMediaPortalPopupDownload(view.webContents, 20000);
    const result = await view.webContents.executeJavaScript(buildPortalScript({
      mode: 'video-download',
      value: state.value,
      timeoutMs: 20000,
      candidateIndex,
    }, scoreMediaDownloadQualityLabel), true);
    if (state.requestId !== mediaPortalRequestId) {
      clearMediaPortalPreviewCapture();
      return null;
    }
    runtimeLog(`media preview candidate=${candidateIndex + 1}/${Math.max(1, Number(result?.candidateCount || parsed.candidateCount || 1))} ok=${!!result?.ok} native=${!!result?.nativeClickRequired} href=${isDirectMediaActionUrl(result?.href) ? 'media' : 'none'} label=${String(result?.label || '').slice(0, 160)}`);
    if (result?.nativeClickRequired) {
      await dispatchTrustedMediaPortalDownloadClick(view, result.actionPoint);
    }
    const href = sanitizeRemoteMediaUrl(result?.href);
    if (href && result?.ok && isDirectMediaActionUrl(href)) {
      startCapturedMediaPortalDownload(view.webContents, href);
    } else if (href && result?.ok) {
      runtimeLog(`ignored non-media preview candidate href=${href.slice(0, 260)}`);
    }
    if (!result?.ok) {
      clearMediaPortalPreviewCapture();
      return null;
    }
    const captured = await capturedDownload;
    if (captured) captured.label = String(result?.label || parsed.qualityLabel || '临时预览');
    return captured;
  } catch (error) {
    runtimeLog('media preview capture failed: ' + (error?.message || error));
    clearMediaPortalPreviewCapture();
    return null;
  }
}

async function prepareAlternateMediaPortalPreview(state) {
  const provider = detectVideoProvider(state.value);
  const routes = Array.isArray(provider?.portals) ? provider.portals : [];
  const alternatives = routes.filter((route) => route?.url && route.url !== state.portalUrl && !route.requiresVpn).slice(0, 2);
  for (const route of alternatives) {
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
    previewWindow.webContents.session.setPermissionRequestHandler((contents, permission, callback) => callback(permission === 'fullscreen' && contents === mainWindow?.webContents));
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
      const inputResult = await previewWindow.webContents.executeJavaScript(buildPortalScript({
        mode: 'video-parse',
        phase: 'input',
        value: state.value,
        timeoutMs: 15000,
      }, scoreMediaDownloadQualityLabel), true);
      if (!inputResult?.continueAutomation) continue;
      await new Promise((resolve) => setTimeout(resolve, 800));
      const result = await previewWindow.webContents.executeJavaScript(buildPortalScript({
        mode: 'video-parse',
        phase: 'result',
        value: state.value,
        timeoutMs: 30000,
      }, scoreMediaDownloadQualityLabel), true);
      const previewUrl = sanitizeRemoteMediaUrl(result?.previewUrl);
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

function sanitizeRemoteMediaUrl(value) {
  const url = String(value || '').trim();
  if (!/^https?:\/\//i.test(url) || url.length > 4096) return '';
  return url;
}

function isExpectedMusicDownload(webContents, url) {
  const state = mediaPortalInputState;
  return !!url && state?.automationMode === 'music-download' && state.requestId === mediaPortalRequestId
    && webContents === mediaPortalView?.webContents && state.expectedMusicDownloadUrl === url
    && !!mediaPortalDownloadTargets.get(webContents)?.taskId;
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
  if (mediaPortalView && !mediaPortalView.webContents.isDestroyed() && !parsed.embeddedPreview) {
    hideMediaPortalView(mediaPortalView);
  }
  sendMediaPortalEvent('media:videoParsed', publicMediaPortalVideoPayload(parsed));
  finishMediaPortalProgress(state, parsed.ok && parsed.downloadReady, parsed.reason);
  notifyMediaBrowserState({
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
  notifyMediaBrowserState({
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
  const view = mediaPortalView;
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
  const view = mediaPortalView;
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
    loadMediaPortalPage(view, state, state.portalUrl, {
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
      const snapshot = await readMusicSnapshot(mediaPortalView.webContents, state.musicAbortController?.signal);
      if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || state.completing) return;
      if (snapshot?.results?.length && isMusicSearchDocument(snapshot.url, state.portalUrl)) result = { ok: true, results: snapshot.results };
      else if (result.ok && !isMusicSearchDocument(snapshot?.url, state.portalUrl)) return;
    } catch {}
  }
  if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId) || state.completing) return;
  clearMediaPortalResultSyncTimer();
  clearMediaPortalMusicResultSyncTimer();
  clearMediaPortalVisibilityNudgeTimer();
  const view = mediaPortalView;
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
    runtimeLog(`media portal parsed result preview=${parsed.previewUrl ? (isDirectMediaActionUrl(parsed.previewUrl) ? 'media' : 'non-media') : 'none'} actions=${parsed.mediaActions.map((action) => `${action.id}:${action.href && isDirectMediaActionUrl(action.href) ? 'media' : (Number(action.candidateIndex ?? -1) >= 0 ? 'candidate' : 'none')}`).join(',')}`);
    const canResolveBilibiliQualities = !!bilibiliViewApiUrl(state.value)
      || !!bilibiliProgressiveApiUrl(state.value, 80);
    if (canResolveBilibiliQualities) {
      const bilibiliResult = await resolveBilibiliProgressiveResult(mediaPortalView?.webContents, state.value);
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
      const previewPromise = prepareMediaPortalVideoPreview(state, parsed).then((captured) => {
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
        const alternate = await prepareAlternateMediaPortalPreview(state);
        if (state.requestId !== mediaPortalRequestId) return;
        if (alternate?.url) {
          parsed.previewUrl = alternate.url;
          parsed.qualityLabel = String(alternate.label || parsed.qualityLabel || '备用预览');
        }
      }
      if (parsed.previewUrl || parsed.embeddedPreview) updatePublishedMediaPortalVideo(parsed);
      if (!mediaPortalInputState && !activeMediaPortalDownloads) scheduleMediaPortalIdleDestroy();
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
        await executeMusicPageScript(mediaPortalView.webContents, `(() => {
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
    notifyMediaBrowserState({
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
    notifyMediaBrowserState({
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
      failMediaPortalPendingTask(view?.webContents);
      finishMediaPortalProgress(state, false, String(result.reason || 'download-action-missing'));
    } else {
      finishMediaPortalProgress(state, true, '', '普通音质文件已开始下载');
    }
    notifyMediaBrowserState({
      opening: false,
      autoDownloadStarted: !!result.ok,
      autoActionMissing: !result.ok,
      automationStage: 'music-download',
      failureReason: result.ok ? '' : String(result.reason || 'download-action-missing'),
      qualityLabel: '普通音质',
      ...(result.ok ? { requestId: state.requestId, verificationPending: false, verificationRequired: false, verificationCompleted: true } : {}),
    });
  }
  if (!activeMediaPortalDownloads && !mediaPortalInputState) {
    if (mediaPortalView && !mediaPortalView.webContents.isDestroyed()) hideMediaPortalView(mediaPortalView);
    scheduleMediaPortalIdleDestroy();
  }
}

function scheduleMediaPortalInput() {
  clearMediaPortalInputTimer();
  const view = mediaPortalView;
  const state = mediaPortalInputState;
  if (!view || view.webContents.isDestroyed() || !state || state.waitingForFile || state.requestId !== mediaPortalRequestId) return;
  if (state.automationRunning) {
    state.automationRerunRequested = true;
    return;
  }
  mediaPortalInputTimer = setTimeout(async () => {
    if (!mediaPortalView || mediaPortalView.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
    if (state.providerRetryPending) state.providerRetryPending = false;
    state.automationRunning = true;
    state.automationRerunRequested = false;
    keepMediaPortalWorkerVisible(view);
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
      if (!view.webContents.isLoading()) loadMediaPortalPage(view, state, state.portalUrl, { reason: 'music-search-document' });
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
            || !url || url.username || url.password || !(url.protocol === 'https:' || isDirectMediaActionUrl(url.href))) {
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
          try {
            // A trusted click dispatched only from the offscreen worker is ignored by some
            // providers on a cold start. Give the same session one real compositor frame,
            // invoke the page's own submit handler, then measure the marked parse button
            // again because responsive layouts can move it before the trusted click.
            activateMediaPortalForTrustedSubmit(view, MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS);
            await new Promise((resolve) => setTimeout(resolve, 90));
            const pageSubmitStarted = await view.webContents.executeJavaScript(`(() => {
              const action = document.querySelector('[data-xuannian-parser-action="true"]');
              if (!action || action.dataset.xuannianProgrammaticSubmit === 'true') return false;
              action.dataset.xuannianProgrammaticSubmit = 'true';
              action.click();
              return true;
            })()`, true);
            if (pageSubmitStarted) {
              state.pageSubmitCount = Number(state.pageSubmitCount || 0) + 1;
              await new Promise((resolve) => setTimeout(resolve, 140));
            }
            const refreshedPoint = await view.webContents.executeJavaScript(`(() => {
              const action = document.querySelector('[data-xuannian-parser-action="true"]');
              if (!action) return null;
              action.scrollIntoView({ block: 'center', inline: 'center' });
              const rect = action.getBoundingClientRect();
              return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
            })()`, true);
            const point = refreshedPoint || result.actionPoint || {};
            const bounds = view.getBounds();
            const x = Math.max(1, Math.min(Math.max(1, Number(bounds?.width || MEDIA_PORTAL_WORKER_WIDTH) - 1), Math.round(Number(point.x || 0))));
            const y = Math.max(1, Math.min(Math.max(1, Number(bounds?.height || MEDIA_PORTAL_WORKER_HEIGHT) - 1), Math.round(Number(point.y || 0))));
            view.webContents.focus();
            view.webContents.sendInputEvent({ type: 'mouseMove', x, y, movementX: 0, movementY: 0 });
            view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
            view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
            state.nativeSubmitCount = Number(state.nativeSubmitCount || 0) + 1;
            runtimeLog(`media portal trusted submit request=${state.requestId} count=${state.nativeSubmitCount} point=${x},${y}`);
          } catch (error) {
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
        notifyMediaBrowserState({ opening: true, automationStage: state.phase });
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

async function reloadParsedVideoDownloadPage(view, parsed) {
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
    const input = await webContents.executeJavaScript(buildPortalScript({
      mode: 'video-parse',
      phase: 'input',
      value: parsed.sourceUrl,
      timeoutMs: 20000,
    }, scoreMediaDownloadQualityLabel), true);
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
      qualityHref: sanitizeRemoteMediaUrl(result.qualityHref),
      qualityOptions: Array.isArray(result.qualityOptions) ? result.qualityOptions.slice(0, 8).map((option) => ({
        label: String(option?.label || '').trim().slice(0, 240),
        href: sanitizeRemoteMediaUrl(option?.href),
      })) : [],
      mediaActions: sanitizeParsedMediaActions(result.mediaActions, parsed.sourceUrl),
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
    const directories = mediaDirectories();
    const favoriteDownload = downloadTarget === 'favorite';
    const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
    const receivedFilename = sanitizeDownloadFilename(
      parsed.capturedFilename || path.basename(sourcePath) || 'video.mp4',
      'video/mp4',
    );
    const extension = path.extname(receivedFilename) || path.extname(sourcePath) || '.mp4';
    const cleanTitle = sanitizeMediaVideoTitle(parsed.title, parsed.sourceUrl);
    const displayName = path.basename(String(cleanTitle || receivedFilename).trim(), path.extname(String(cleanTitle || receivedFilename).trim()));
    const filename = sanitizeDownloadFilename((displayName || 'video') + extension, 'video/mp4');
    const downloadPath = mediaCollectionDirectory(rootPath, 'video', String(collection || '').trim());
    fs.mkdirSync(downloadPath, { recursive: true });
    if (promotedSourcePath && path.dirname(promotedSourcePath) === downloadPath) {
      return { ok: true, path: promotedSourcePath, previewFallback: true, completed: true, reusedLocal: true };
    }
    const destination = uniqueMediaDownloadPath(downloadPath, filename);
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
    notifyMediaDownloadProgress(progressTask(8));
    if (sourcePath === cachedSourcePath) {
      await movePathAcrossVolumes(sourcePath, destination);
      parsed.capturedLocalPath = '';
    } else {
      await fs.promises.copyFile(sourcePath, destination, fs.constants.COPYFILE_EXCL);
    }
    parsed.promotedLocalPath = destination;
    parsed.previewUrl = pathToFileURL(destination).href;
    notifyMediaDownloadProgress(progressTask(92));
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
    rememberCompletedMediaDownload(completedTask);
    notifyMediaDownloadProgress(completedTask);
    notifyMediaDownloadsChanged({
      status: 'completed',
      path: destination,
      favorite: favoriteDownload,
      message: favoriteDownload ? '预览视频已保存到收藏目录' : '预览视频已保存到下载目录',
    });
    showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: favoriteDownload });
    updatePublishedMediaPortalVideo(parsed);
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
        .find((action) => action?.kind === 'video' && action.href && isDirectMediaActionUrl(action.href));
      const view = ensureMediaPortalView();
      if (!sourceAction || !view || view.webContents.isDestroyed()) {
        return { ok: false, code: 'cover-unavailable', reason: '当前结果无法生成封面图片' };
      }
      const extension = mediaExtensionForDownloadUrl(sourceAction.href, '.mp4');
      sourcePath = mediaPreviewCachePath(parsed.sourceUrl, extension);
      await streamMediaPortalUrlToFile(view.webContents, sourceAction.href, sourcePath, {
        referer: mediaDownloadReferer(sourceAction.href, parsed.portalUrl),
      });
      parsed.capturedLocalPath = sourcePath;
      parsed.capturedFilename = path.basename(sourcePath);
    }
    const directories = mediaDirectories();
    const favoriteDownload = downloadTarget === 'favorite';
    const rootPath = favoriteDownload ? directories.favoritePath : directories.downloadPath;
    const cleanTitle = sanitizeMediaVideoTitle(parsed.title, parsed.sourceUrl);
    const filename = sanitizeDownloadFilename(`${cleanTitle || '视频'}-封面.png`, 'image/png');
    const downloadPath = mediaCollectionDirectory(rootPath, 'image', String(collection || '').trim());
    fs.mkdirSync(downloadPath, { recursive: true });
    const destination = uniqueMediaDownloadPath(downloadPath, filename);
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
    rememberCompletedMediaDownload(completedTask);
    notifyMediaDownloadProgress(completedTask);
    notifyMediaDownloadsChanged({
      status: 'completed',
      path: destination,
      favorite: favoriteDownload,
      message: favoriteDownload ? '封面图片已保存到收藏目录' : '封面图片已保存到下载目录',
    });
    showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: favoriteDownload });
    runtimeLog('generated cached media cover at ' + destination);
    return { ok: true, path: destination, generatedCover: true, completed: true };
  } catch (error) {
    runtimeLog('generate media preview cover failed: ' + (error?.message || error));
    return { ok: false, code: 'cover-unavailable', reason: '暂时无法从视频生成封面图片' };
  }
}

async function downloadParsedMediaVideo(downloadTarget = 'download', collection = '', selection = 0) {
  const parsed = mediaPortalParsedVideo;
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
  const pendingPreview = actionId !== 'backup' ? mediaPortalPreviewPromises.get(parsed) : null;
  if (pendingPreview) {
    runtimeLog(`parsed media waiting for active preview cache action=${actionId || 'video'}`);
    await pendingPreview.catch(() => null);
    if (mediaPortalParsedVideo !== parsed) return { ok: false, code: 'cancelled', reason: '解析结果已更新' };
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
  const view = ensureMediaPortalView();
  if (!view || view.webContents.isDestroyed()) return { ok: false, code: 'load-error', reason: '下载页面无法启动' };
  mediaPortalDownloadTargets.set(view.webContents, {
    location: downloadTarget === 'favorite' ? 'favorite' : 'download',
    collection: String(collection || '').trim(),
    preferredName: sanitizeMediaVideoTitle(parsed.title || parsed.capturedFilename, parsed.sourceUrl),
    kindHint: selectedKind,
  });
  cancelMediaPortalIdleDestroy();
  keepMediaPortalWorkerVisible(view);
  notifyMediaBrowserState({ opening: true, automationStage: 'video-download', autoActionMissing: false });
  clearMediaPortalPreviewCapture();
  const waitForDownloadStart = (trigger, timeoutMs = 12000) => new Promise((resolve) => {
    const electronSession = view.webContents.session;
    const initialDirectStartCount = mediaPortalDownloadStartCount(view.webContents);
    let settled = false;
    let timer = null;
    let directStartTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(directStartTimer);
      electronSession.removeListener('will-download', onDownload);
      resolve(result);
    };
    const onDownload = (_event, item, sourceWebContents) => {
      if (sourceWebContents !== view.webContents) return;
      const filenameKind = mediaKindForPath(item.getFilename());
      const urlKind = mediaKindForDownloadUrl(item.getURL());
      const mimeType = String(item.getMimeType() || '');
      const textualMime = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i.test(mimeType);
      const kind = textualMime ? '' : (filenameKind || urlKind
        || (/^video\//i.test(mimeType) ? 'video' : (/^audio\//i.test(mimeType) ? 'audio' : (/^image\//i.test(mimeType) ? 'image' : ''))));
      if (!kind) return;
      finish({ ok: true, filename: String(item.getFilename() || '') });
    };
    electronSession.on('will-download', onDownload);
    directStartTimer = setInterval(() => {
      if (mediaPortalDownloadStartCount(view.webContents) > initialDirectStartCount) finish({ ok: true, direct: true });
    }, 80);
    timer = setTimeout(() => finish({ ok: false, reason: '当前画质没有启动下载' }), timeoutMs);
    Promise.resolve()
      .then(trigger)
      .then((result) => {
        if (result?.ok === false) finish({ ok: false, reason: String(result.reason || '下载按钮暂时不可用') });
      })
      .catch((error) => finish({ ok: false, reason: String(error?.message || '下载按钮暂时不可用') }));
  });
  const actionDirectUrl = selectedAction?.href && isDirectMediaActionUrl(selectedAction.href) ? selectedAction.href : '';
  const selectedDirectUrl = selectedQuality?.href && isMediaUrl(selectedQuality.href) ? selectedQuality.href : '';
  const directUrl = actionDirectUrl || selectedDirectUrl || (selectedQualityIndex === 0 && parsed.qualityHref && isMediaUrl(parsed.qualityHref)
    ? parsed.qualityHref
    : '');
  const previewFallbackUrl = String(parsed.capturedDownloadUrl || (!parsed.downloadActionReady ? parsed.previewUrl : ''));
  try {
    let started = { ok: false, reason: '下载站没有返回可用文件' };
    if (directUrl) {
      started = await waitForDownloadStart(async () => {
        runtimeLog(`parsed video direct download source=${directUrl.startsWith('blob:') ? 'captured-blob' : (directUrl === parsed.previewUrl ? 'preview' : 'quality-link')}`);
        if (directUrl.startsWith('blob:')) {
          const triggered = await view.webContents.executeJavaScript(`(() => {
            const anchor = document.createElement('a');
            anchor.href = ${JSON.stringify(directUrl)};
            anchor.download = ${JSON.stringify(String(parsed.capturedFilename || 'video.mp4'))};
            anchor.style.display = 'none';
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            return true;
          })()`, true);
          return triggered ? { ok: true } : { ok: false, reason: '预览视频下载入口暂时不可用' };
        }
        startCapturedMediaPortalDownload(view.webContents, directUrl);
        return { ok: true };
      });
    }
    const tryCandidates = async (candidateCount, firstPass = false, startIndex = selectedQualityIndex) => {
      let candidateResult = { ok: false, reason: '下载站没有返回可用文件' };
      const firstCandidateIndex = Math.max(0, Math.min(candidateCount - 1, Math.floor(Number(startIndex) || 0)));
      const limit = firstPass ? Math.min(candidateCount, firstCandidateIndex + 1) : candidateCount;
      for (let candidateIndex = firstCandidateIndex; candidateIndex < limit; candidateIndex += 1) {
        candidateResult = await waitForDownloadStart(async () => {
          expectMediaPortalPopupDownload(view.webContents, 15000);
          const result = await view.webContents.executeJavaScript(buildPortalScript({
            mode: 'video-download',
            value: parsed.sourceUrl,
            timeoutMs: 10000,
            candidateIndex,
          }, scoreMediaDownloadQualityLabel), true);
          const href = sanitizeRemoteMediaUrl(result?.href);
          runtimeLog(`parsed video candidate=${candidateIndex + 1}/${candidateCount} ok=${!!result?.ok} clicked=${!!result?.clicked} href=${href && isMediaUrl(href) ? 'media' : 'none'} label=${String(result?.label || '').slice(0, 160)}`);
          if (!result?.ok) return { ok: false, reason: String(result?.reason || '当前画质按钮暂时不可用') };
          if (result.nativeClickRequired) {
            await dispatchTrustedMediaPortalDownloadClick(view, result.actionPoint);
          }
          if (href && isDirectMediaActionUrl(href)) {
            mediaPortalExpectedPopupDownloads.delete(view.webContents);
            startCapturedMediaPortalDownload(view.webContents, href);
          } else if (href) {
            runtimeLog(`ignored non-media download candidate href=${href.slice(0, 260)}`);
          }
          return { ok: true };
        }, firstPass ? 8000 : (candidateIndex === firstCandidateIndex ? 12000 : 9000));
        if (candidateResult.ok) break;
      }
      return candidateResult;
    };
    const selectedCandidateIndex = Number.isInteger(selectedAction?.candidateIndex) && selectedAction.candidateIndex >= 0
      ? selectedAction.candidateIndex
      : selectedQualityIndex;
    if (!started.ok && parsed.downloadActionReady) {
      const candidateCount = Math.max(1, Math.min(8, Number(parsed.candidateCount || 3)));
      started = await tryCandidates(candidateCount, true, selectedCandidateIndex);
    }
    if (!started.ok && parsed.portalUrl && !isDouyin) {
      notifyMediaBrowserState({ opening: true, automationStage: 'video-download-reparse', autoActionMissing: false });
      const replay = await reloadParsedVideoDownloadPage(view, parsed);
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
        mediaPortalParsedVideo = { ...parsed, ...replay, qualityOptions: replayQualityOptions, mediaActions: replayActions, requestId: parsed.requestId };
        const replayActionUrl = replayAction?.href && isDirectMediaActionUrl(replayAction.href) ? replayAction.href : '';
        const replayDirectUrl = replayActionUrl || (replaySelectedQuality?.href && isMediaUrl(replaySelectedQuality.href)
          ? replaySelectedQuality.href
          : (replaySelectedIndex === 0 && replay.qualityHref && isMediaUrl(replay.qualityHref) ? replay.qualityHref : ''));
        if (replayDirectUrl) {
          started = await waitForDownloadStart(() => {
            startCapturedMediaPortalDownload(view.webContents, replayDirectUrl);
            return { ok: true };
          });
        }
        const replayCandidateIndex = Number.isInteger(replayAction?.candidateIndex) && replayAction.candidateIndex >= 0
          ? replayAction.candidateIndex
          : replaySelectedIndex;
        if (!started.ok && replay.downloadActionReady) started = await tryCandidates(replay.candidateCount, false, replayCandidateIndex);
      } else {
        started = { ok: false, code: replay.reason, reason: replay.reason };
      }
    }
    if (!started.ok && selectedKind === 'video' && parsed.capturedLocalPath) {
      started = await promoteMediaPreviewToLibrary(parsed, downloadTarget, collection);
    }
    if (!started.ok && selectedKind === 'video' && /^(?:https?:|blob:)/i.test(previewFallbackUrl)) {
      started = await waitForDownloadStart(async () => {
        runtimeLog('parsed video falling back to captured preview');
        if (previewFallbackUrl.startsWith('blob:')) {
          const script = '(() => { const anchor = document.createElement("a");'
            + 'anchor.href = ' + JSON.stringify(previewFallbackUrl) + ';'
            + 'anchor.download = ' + JSON.stringify(String(parsed.capturedFilename || 'video.mp4')) + ';'
            + 'anchor.style.display = "none"; document.body.appendChild(anchor);'
            + 'anchor.click(); anchor.remove(); return true; })()';
          const triggered = await view.webContents.executeJavaScript(script, true);
          return triggered ? { ok: true } : { ok: false, reason: '预览视频下载入口暂时不可用' };
        }
        startCapturedMediaPortalDownload(view.webContents, previewFallbackUrl);
        return { ok: true };
      });
    }
    if (!started.ok) {
      started.code = String(started.code || started.reason || 'download-timeout');
      started.reason = '所选下载项目未能启动下载';
    }
    notifyMediaBrowserState({
      opening: false,
      autoDownloadStarted: !!started.ok,
      autoActionMissing: !started.ok,
      automationStage: 'video-download',
      failureReason: started.ok ? '' : String(started.code || 'download-timeout'),
      qualityLabel: selectedQualityLabel,
    });
    if (!started.ok) {
      hideMediaPortalView(view);
      scheduleMediaPortalIdleDestroy();
    }
    return started.ok ? started : { ...started, ok: false };
  } catch (error) {
    runtimeLog(`parsed video download failed: ${error?.message || error}`);
    notifyMediaBrowserState({ opening: false, autoActionMissing: true });
    scheduleMediaPortalIdleDestroy();
    return { ok: false, code: 'automation-error', reason: '下载按钮暂时不可用' };
  }
}

function openForegroundMediaPortal(url, downloadTarget, sourceText, autoSubmit, collection, quality, mode, originalSourceText) {
  const kind = String(mode || '').startsWith('music-') || isGequbaoMusicUrl(url) ? 'audio' : 'video';
  return musicDownloadQueue.openForeground(kind, () =>
    openMediaPortal(url, downloadTarget, sourceText, autoSubmit, collection, quality, mode, originalSourceText));
}

function startQueuedMusicDownload(job) {
  try {
    const opened = openMediaPortal(job.url, job.location, '', false, job.collection, '', 'music-download');
    if (opened?.ok && mediaPortalView && !mediaPortalView.webContents.isDestroyed()) {
      // Claiming a transfer clears the target's taskId. Keep the queue's ID immutable.
      mediaPortalDownloadTargets.set(mediaPortalView.webContents, { ...job, kindHint: 'audio' });
      notifyMediaDownloadProgress(mediaPortalPendingTask(job, 'preparing', { requestId: opened.requestId, sourceUrl: job.url }));
      return;
    }
  } catch (error) { runtimeLog(`music download queue failed to open song: ${error.message || error}`); }
  notifyMediaDownloadProgress(mediaPortalPendingTask(job, 'error'));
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
  notifyMediaDownloadProgress(mediaPortalPendingTask(job, 'queued'));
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
  const { downloadPath } = mediaDirectories();
  const directory = mediaCollectionDirectory(downloadPath, 'audio');
  const baseName = String(preferredName || '未命名歌曲').trim() || '未命名歌曲';
  const lyricsName = /歌词$/u.test(baseName) ? baseName : `${baseName}歌词`;
  const filename = sanitizeDownloadFilename(`${lyricsName}.lrc`);
  const destination = uniqueMediaDownloadPath(directory, filename);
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
  notifyMediaDownloadProgress(progressTask('preparing'));
  try {
    await fs.promises.mkdir(directory, { recursive: true });
    const html = await requestGequbaoMusicPage(value, (progress) => {
      receivedBytes = Math.max(0, Number(progress?.receivedBytes || 0));
      totalBytes = Math.max(0, Number(progress?.totalBytes || 0));
      notifyMediaDownloadProgress(progressTask('downloading'));
    });
    const lyrics = extractGequbaoLyrics(html);
    if (!lyrics) {
      notifyMediaDownloadProgress(progressTask('error'));
      return { ok: false, reason: '该版本暂无可下载歌词' };
    }
    await fs.promises.writeFile(destination, lyrics, 'utf8');
    const fileSize = Buffer.byteLength(lyrics);
    const completedTask = progressTask('completed', {
      receivedBytes: fileSize,
      totalBytes: fileSize,
      percent: 100,
    });
    rememberCompletedMediaDownload(completedTask);
    notifyMediaDownloadProgress(completedTask);
    notifyMediaDownloadsChanged({ status: 'completed', path: destination, favorite: false });
    showMediaDownloadNotification({ status: 'completed', name: filename, filePath: destination, favorite: false });
    return { ok: true, path: destination, name: path.basename(destination) };
  } catch (error) {
    runtimeLog(`music lyrics download failed: ${error?.message || error}`);
    notifyMediaDownloadProgress(progressTask('error'));
    showMediaDownloadNotification({ status: 'error', name: filename });
    return { ok: false, reason: '歌词下载失败，请检查网络后重试' };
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

function attachMediaPortalViewToWorker(view = mediaPortalView) {
  // A separate offscreen native window can be clamped back onto a Mac display.
  // Keep the real provider viewport beneath the application's opaque web view.
  return attachMediaPortalViewToMainBackground(view);
}

function attachMediaPortalViewToMain(view = mediaPortalView) {
  if (!view || view.webContents.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return false;
  if (mediaPortalViewHost !== 'main') {
    try { mainWindow.contentView.removeChildView(view); } catch {}
    try { mainWindow.contentView.addChildView(view); } catch {}
    mediaPortalViewHost = 'main';
  }
  return true;
}

function attachMediaPortalViewToMainBackground(view = mediaPortalView) {
  if (!view || view.webContents.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return false;
  // A queued background wake must not cover a provider the user has just opened.
  if (mediaPortalRequestedVisible && mediaPortalLastVisibleBounds) {
    if (!attachMediaPortalViewToMain(view)) return false;
    view.setBounds(mediaPortalLastVisibleBounds);
    view.setVisible(!view.webContents.portalNavigationError);
    return true;
  }
  if (mediaPortalViewHost !== 'main-background') {
    try { mainWindow.contentView.removeChildView(view); } catch {}
    try { mainWindow.contentView.addChildView(view, 0); } catch { return false; }
    mediaPortalViewHost = 'main-background';
  }
  const content = mainWindow.getContentBounds();
  view.setBounds({
    x: 0,
    y: 0,
    width: Math.max(MEDIA_PORTAL_WORKER_WIDTH, Number(content?.width || 0)),
    height: Math.max(MEDIA_PORTAL_WORKER_HEIGHT, Number(content?.height || 0)),
  });
  view.setVisible(true);
  return true;
}

function activateMediaPortalInBackground(view = mediaPortalView, durationMs = MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS, label = 'portal') {
  if (!view || view.webContents.isDestroyed()) return false;
  if (mediaPortalRequestedVisible) return attachMediaPortalViewToMainBackground(view);
  const restoreMainFocus = !!mainWindow?.isFocused?.();
  if (!attachMediaPortalViewToMainBackground(view)) return false;
  view.webContents.setAudioMuted(true);
  if (!String(mediaPortalInputState?.automationMode || '').startsWith('music-')) {
    try { view.webContents.focus(); } catch {}
  }
  runtimeLog(`${label} compositor wake`);
  setTimeout(() => {
    if (view !== mediaPortalView || view.webContents.isDestroyed() || mediaPortalRequestedVisible) return;
    keepMediaPortalWorkerVisible(view);
    if (restoreMainFocus && mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.focus(); } catch {}
    }
  }, Math.max(160, Number(durationMs || 0)));
  return true;
}

function activateMediaPortalInContentRegion(view = mediaPortalView, durationMs = MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS, label = 'portal') {
  if (!view || view.webContents.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return false;
  if (!mediaPortalRequestedVisible && String(mediaPortalInputState?.automationMode || '').startsWith('music-')) {
    return activateMediaPortalInBackground(view, durationMs, label);
  }
  const bounds = mediaPortalLastVisibleBounds;
  if (!bounds || bounds.width < 120 || bounds.height < 80) {
    // Do not fall back to a full-window flash before the renderer has supplied the media frame.
    return activateMediaPortalInBackground(view, durationMs, label);
  }
  const restoreMainFocus = !!mainWindow.isFocused();
  if (!attachMediaPortalViewToMain(view)) return false;
  view.setBounds(bounds);
  view.setVisible(true);
  view.webContents.setAudioMuted(true);
  try { view.webContents.focus(); } catch {}
  runtimeLog(`${label} embedded compositor wake`);
  setTimeout(() => {
    if (view !== mediaPortalView || view.webContents.isDestroyed() || mediaPortalRequestedVisible) return;
    keepMediaPortalWorkerVisible(view);
    if (restoreMainFocus && mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.focus(); } catch {}
    }
  }, Math.max(160, Number(durationMs || 0)));
  return true;
}

function activateMediaPortalForTrustedSubmit(view = mediaPortalView, durationMs = MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS) {
  return activateMediaPortalInContentRegion(view, Math.max(300, Number(durationMs || 0)), 'video parser trusted submit');
}

async function dispatchTrustedMediaPortalDownloadClick(view, fallbackPoint = {}) {
  if (!view || view.webContents.isDestroyed()) return false;
  activateMediaPortalInContentRegion(view, MEDIA_PORTAL_VIDEO_SUBMIT_WAKE_MS, 'video download trusted click');
  await new Promise((resolve) => setTimeout(resolve, 90));
  const refreshedPoint = await view.webContents.executeJavaScript(`(() => {
    const action = document.querySelector('[data-xuannian-download-action="true"]');
    if (!action) return null;
    action.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = action.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`, true).catch(() => null);
  const point = refreshedPoint || fallbackPoint || {};
  const bounds = view.getBounds();
  const x = Math.max(1, Math.min(Math.max(1, Number(bounds?.width || MEDIA_PORTAL_WORKER_WIDTH) - 1), Math.round(Number(point.x || 0))));
  const y = Math.max(1, Math.min(Math.max(1, Number(bounds?.height || MEDIA_PORTAL_WORKER_HEIGHT) - 1), Math.round(Number(point.y || 0))));
  view.webContents.focus();
  view.webContents.sendInputEvent({ type: 'mouseMove', x, y, movementX: 0, movementY: 0 });
  view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  runtimeLog(`media portal trusted download click point=${x},${y}`);
  return true;
}

function hideMediaPortalView(view = mediaPortalView) {
  if (!view || view.webContents.isDestroyed() || mediaPortalRequestedVisible) return;
  view.setVisible(false);
}

function inspectSeekinProviderResponse(view, protocolRequestId) {
  const readResponse = async (attempt = 0) => {
    if (!view || view !== mediaPortalView || view.webContents.isDestroyed()) return;
    const state = mediaPortalInputState;
    if (!state || state.completing || state.requestId !== mediaPortalRequestId || state.automationMode !== 'video-parse') return;
    try {
      const response = await view.webContents.debugger.sendCommand('Network.getResponseBody', { requestId: protocolRequestId });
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
      if (Number(state.seekinProviderRetryCount || 0) < 1) {
        state.seekinProviderRetryCount = 1;
        state.providerRetryPending = true;
        state.phase = 'input';
        state.retryCount = 0;
        state.loadRetryCount = 0;
        state.videoResultWaitCount = 0;
        clearMediaPortalInputTimer();
        clearMediaPortalResultSyncTimer();
        clearMediaPortalVisibilityNudgeTimer();
        emitMediaPortalProgress(state, {
          percent: 72,
          message: 'Seekin 已返回下载失败，正在激活主站并自动重试一次',
          reason: '',
        });
        activateMediaPortalForTrustedSubmit(view, 1400);
        setTimeout(() => {
          if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
          loadMediaPortalPage(view, state, state.portalUrl, { reload: true, reason: 'seekin-provider-retry' });
        }, 1150);
        return;
      }
      completeMediaPortalAutomation(state, { ok: false, reason: 'provider-server-failed' }).catch((error) => {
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
  if (!mainWindow || mainWindow.isDestroyed()) return null;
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
  configureMediaDownloadSession(view.webContents.session);
  view.webContents.session.webRequest.onResponseStarted(details => {
    if (details.webContentsId !== view.webContents.id || details.resourceType !== 'mainFrame') return;
    const mitigation = Object.entries(details.responseHeaders || {}).find(([name]) => name.toLowerCase() === 'cf-mitigated')?.[1];
    view.webContents.musicManagedChallenge = [].concat(mitigation || []).some(value => String(value).toLowerCase() === 'challenge');
    const verificationResume = mediaPortalVerificationResume;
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
      retireMusicVerificationDocument(view);
    }
    const state = mediaPortalInputState;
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
      emitMediaPortalProgress(state, { message: '音乐站正在进行自动安全检查，完成后继续读取结果', reason: 'automatic-security-check' });
      if (!state.musicSecurityCheckTimer) {
        state.musicSecurityCheckTimer = setTimeout(() => {
          state.musicSecurityCheckTimer = null;
          if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)
            || view.webContents.isDestroyed() || !view.webContents.musicManagedChallenge || state.musicSecurityCheckShown) return;
          state.musicSecurityCheckShown = true;
          view.webContents.musicVerificationDocumentId = state.requestId;
          suspendMusicForVerification(state, true);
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
    const disposition = isExpectedMusicDownload(view.webContents, url) ? 'download' : classifyMediaPortalPopup(url, view.webContents.getURL());
    if (disposition === 'download') {
      consumeMediaPortalPopupDownload(view.webContents);
      runtimeLog('captured media portal download popup from ' + URL.parse(url)?.host);
      setImmediate(() => startCapturedMediaPortalDownload(view.webContents, url));
    } else if (disposition === 'same-site') {
      setImmediate(() => view.webContents.loadURL(url).catch(() => {}));
    } else {
      runtimeLog(`blocked media portal popup: ${String(url || '').slice(0, 300)}`);
      setImmediate(() => notifyMediaBrowserState({ popupBlocked: true }));
    }
    return { action: 'deny' };
  });
  view.webContents.on('will-navigate', (event, url) => {
    if (view.webContents.musicDownloadExpired) { event.preventDefault(); return; }
    const disposition = isExpectedMusicDownload(view.webContents, url) ? 'download' : classifyMediaPortalPopup(url, view.webContents.getURL());
    if (disposition === 'download') {
      consumeMediaPortalPopupDownload(view.webContents);
      event.preventDefault();
      startCapturedMediaPortalDownload(view.webContents, url);
    } else if (disposition === 'block') {
      event.preventDefault();
      runtimeLog(`blocked media portal navigation: ${String(url || '').slice(0, 300)}`);
      notifyMediaBrowserState({ popupBlocked: true });
    }
  });
  view.webContents.on('will-prevent-unload', (event) => event.preventDefault());
  view.webContents.on('did-start-navigation', (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    view.webContents.portalFailedUrl = '';
    view.webContents.portalNavigationError = '';
    notifyMediaBrowserState();
  });
  view.webContents.on('did-fail-load', (_event, code, description, failedUrl, mainFrame) => {
    if (!mainFrame || code === -3 || view !== mediaPortalView) return;
    view.webContents.portalFailedUrl = failedUrl;
    view.webContents.portalNavigationError = description || String(code);
    notifyMediaBrowserState();
    const state = mediaPortalInputState;
    const loadError = new Error(String(description || code) + ': ' + String(failedUrl || ''));
    loadError.code = Number(code);
    if (state && isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) {
      handleMediaPortalLoadError(view, state, failedUrl || state.portalUrl, loadError, 'did-fail-load');
      return;
    }
    const resume = mediaPortalVerificationResume;
    if (resume && resume.requestId === mediaPortalRequestId && isAllowedPortalUrl(failedUrl)) {
      resume.loadRetryCount = Number(resume.loadRetryCount || 0) + 1;
      if (resume.loadRetryCount <= 2) {
        const retryDelay = 450 * resume.loadRetryCount;
        runtimeLog('retrying verification page load request=' + resume.requestId
          + ' attempt=' + resume.loadRetryCount + ': ' + String(description || code));
        setTimeout(() => {
          if (mediaPortalVerificationResume !== resume || mediaPortalView !== view || view.webContents.isDestroyed()) return;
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
  view.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) view.webContents.musicDomReadyFrame = null;
  });
  view.webContents.on('dom-ready', () => {
    view.webContents.musicDomReadyFrame = view.webContents.mainFrame;
    const state = mediaPortalInputState;
    if (state?.automationMode === 'music-search' && state.requestId === mediaPortalRequestId) {
      state.musicSearchDocumentUrl = view.webContents.getURL();
      runtimeLog(`music search document ready request=${state.requestId} url=${state.musicSearchDocumentUrl}`);
      startMediaPortalMusicResultSync(state, view);
    } else if (state?.automationMode === 'music-download' && state.requestId === mediaPortalRequestId) {
      scheduleMediaPortalInput();
    }
  });
  view.webContents.on('did-finish-load', scheduleMediaPortalInput);
  view.webContents.on('render-process-gone', () => notifyMediaBrowserState({ crashed: true }));
  view.webContents.on('enter-html-full-screen', () => {
    mediaPortalHtmlFullscreen = true;
    const content = mainWindow?.getContentBounds();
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
  if (visible && requestId && Number(requestId) !== mediaPortalRequestId) return false;
  if (mode === 'verification') {
    const resume = mediaPortalVerificationResume;
    if (!resume || Number(requestId || 0) !== Number(resume.requestId || 0)
      || !mediaPortalView || mediaPortalView.webContents.musicVerificationDocumentId !== Number(requestId || 0)) {
      return false;
    }
  }
  const view = visible ? ensureMediaPortalView() : mediaPortalView;
  if (!view || view.webContents.isDestroyed()) return false;
  const content = mainWindow?.getContentBounds();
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
  const previewUrl = mediaPortalParsedVideo?.capturedDownloadUrl || mediaPortalParsedVideo?.previewUrl || '';
  const presentation = shouldShow && mode === 'preview'
    ? 'preview'
    : (shouldShow && mode === 'verification' ? 'verification' : 'browser');
  setMediaPortalPresentationMode(presentation, previewUrl);
  const keepWorkerActive = !shouldShow && (!!mediaPortalInputState || !!mediaPortalVerificationResume || !!mediaPortalPreviewCapture || activeMediaPortalDownloads > 0);
  if (shouldShow) {
    attachMediaPortalViewToMain(view);
    if (mediaPortalLastVisibleBounds) view.setBounds(mediaPortalLastVisibleBounds);
    view.setVisible(!view.webContents.portalNavigationError);
    if (!wasRequestedVisible && mainWindow?.isFocused()) view.webContents.focus();
  } else if (keepWorkerActive) keepMediaPortalWorkerVisible(view);
  else hideMediaPortalView(view);
  view.webContents.setAudioMuted(!shouldShow);
  if (shouldShow) {
    cancelMediaPortalIdleDestroy();
    enforceMediaPortalCacheLimit(view.webContents);
  } else if (mediaPortalInputState || mediaPortalPreviewCapture || activeMediaPortalDownloads) {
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
    activeState: mediaPortalInputState,
    activeRequestId: mediaPortalRequestId,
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
    emitMediaPortalProgress(state, {
      percent: Math.min(42, 10 + state.navigationAbortCount * 4),
      message: '下载站正在跳转，继续等待最终页面',
      reason: '',
    });
    setTimeout(() => {
      if (isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) scheduleMediaPortalInput();
    }, 650);
    return;
  }
  if (action === 'retry') {
    state.loadRetryCount = Number(state.loadRetryCount || 0) + 1;
    runtimeLog(`retrying media portal load request=${state.requestId} attempt=${state.loadRetryCount} reason=${reason}: ${message}`);
    emitMediaPortalProgress(state, {
      percent: Math.min(36, 8 + state.loadRetryCount * 6),
      message: `下载站连接波动，正在自动重连（${state.loadRetryCount}/2）`,
      reason: '',
    });
    setTimeout(() => {
      if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
      loadMediaPortalPage(view, state, value, { reload: true, reason: 'load-retry' });
    }, 450 * state.loadRetryCount);
    return;
  }
  runtimeLog(`media portal load failed request=${state.requestId} after retries: ${message}`);
  completeMediaPortalAutomation(state, { ok: false, reason: 'load-error' }).catch((automationError) => {
    runtimeLog(`media portal load failure completion failed: ${automationError?.message || automationError}`);
  });
  notifyMediaBrowserState({ loadError: true, opening: false });
}

function loadMediaPortalPage(view, state, value, { reload = false, reason = 'open' } = {}) {
  if (!view || view.webContents.isDestroyed() || !isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return false;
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
      if (!isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) return;
      state.loadRetryCount = 0;
      scheduleMediaPortalInput();
    }).catch((error) => handleMediaPortalLoadError(view, state, value, error, reason));
  }
  setTimeout(() => {
    if (isCurrentMediaPortalRequest(state, mediaPortalInputState, mediaPortalRequestId)) scheduleMediaPortalInput();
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
    && mediaPortalParsedVideo?.sourceUrl === automationValue
    ? mediaPortalParsedVideo
    : null;
  const activePreviewCache = activeParsedVideo && (
    mediaPortalPreviewPromises.has(activeParsedVideo)
    || mediaPortalPreviewCapture?.sourceUrl === automationValue
  );
  if (activePreviewCache) {
    runtimeLog(`media portal ignored duplicate parse while preview cache is active request=${activeParsedVideo.requestId}`);
    updatePublishedMediaPortalVideo(activeParsedVideo);
    return { ok: true, requestId: activeParsedVideo.requestId, reusedActivePreview: true };
  }
  // A timed-out page can still deliver a delayed native download. New jobs
  // use a fresh WebContents while continuing to share the provider's session.
  if (mediaPortalView?.webContents.musicDownloadExpired) destroyMediaPortalView({ notify: false });
  const view = ensureMediaPortalView();
  if (!view) return false;
  configureMediaPortalResponseObserver(view, value);
  mediaPortalInputState?.musicAbortController?.abort();
  failMediaPortalPendingTask(view.webContents, 'cancelled');
  if (automationMode) clearMediaPortalVerificationMonitor();
  if (normalizedAutomationMode.startsWith('music-')) {
    mediaPortalRequestedVisible = false;
    mediaPortalPresentationMode = 'browser';
    view.webContents.musicVerificationDocumentId = 0;
  }
  mediaPortalRequestId += 1;
  const previousParsedVideo = normalizedAutomationMode === 'video-parse'
    && mediaPortalParsedVideo?.sourceUrl === automationValue
    ? mediaPortalParsedVideo
    : null;
  const cachedPreview = normalizedAutomationMode === 'video-parse' && automationValue
    ? findMediaPreviewCache(automationValue)
    : null;
  if (normalizedAutomationMode === 'video-parse') mediaPortalParsedVideo = null;
  mediaPortalDownloadTargets.set(view.webContents, {
    location: downloadTarget === 'favorite' ? 'favorite' : 'download',
    collection: String(collection || '').trim(),
  });
  mediaPortalInputState = automationValue || normalizedAutomationMode === 'music-search' || normalizedAutomationMode === 'music-preview' || normalizedAutomationMode === 'music-download'
    ? {
      requestId: mediaPortalRequestId,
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
  clearMediaPortalInputTimer();
  clearMediaPortalResultSyncTimer();
  clearMediaPortalMusicResultSyncTimer();
  clearMediaPortalVisibilityNudgeTimer();
  if (mediaPortalInputState) {
    keepMediaPortalWorkerVisible(view);
    startMediaPortalProgress(mediaPortalInputState);
  }
  if (cachedPreview && mediaPortalInputState && normalizedAutomationMode === 'video-parse') {
    const state = mediaPortalInputState;
    const parsed = {
      ...(previousParsedVideo || {}),
      requestId: mediaPortalRequestId,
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
      requestId: mediaPortalRequestId,
      destroyed: false,
      opening: true,
      autoFilled: true,
      autoSubmitted: true,
      autoDownloadStarted: false,
      autoActionMissing: false,
      qualityLabel: parsed.qualityLabel,
    });
    setTimeout(() => {
      if (state.requestId !== mediaPortalRequestId) return;
      runtimeLog('media portal reused cached preview for repeated source');
      publishMediaPortalVideo(state, parsed);
    }, 40);
    return { ok: true, requestId: mediaPortalRequestId, cachedPreview: true };
  }
  const navigationState = mediaPortalInputState;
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
    requestId: mediaPortalRequestId,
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
  return { ok: true, requestId: mediaPortalRequestId };
}

function resizeBoundsFromPointer(session, point) {
  const start = session.bounds;
  const dx = point.x - session.cursor.x;
  const dy = point.y - session.cursor.y;
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const next = { ...start };

  if (session.edge.includes('w')) {
    next.x = Math.min(start.x + dx, right - MAIN_WINDOW_MIN_WIDTH);
    next.width = right - next.x;
  } else if (session.edge.includes('e')) {
    next.width = Math.max(MAIN_WINDOW_MIN_WIDTH, start.width + dx);
  }

  if (session.edge.includes('n')) {
    next.y = Math.min(start.y + dy, bottom - MAIN_WINDOW_MIN_HEIGHT);
    next.height = bottom - next.y;
  } else if (session.edge.includes('s')) {
    next.height = Math.max(MAIN_WINDOW_MIN_HEIGHT, start.height + dy);
  }

  return next;
}

function resizeStickyBoundsFromPointer(session, point) {
  const start = session.bounds;
  const dx = point.x - session.cursor.x;
  const dy = point.y - session.cursor.y;
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const minWidth = 180;
  const minHeight = 140;
  const next = { ...start };

  if (session.edge.includes('w')) {
    next.x = Math.min(start.x + dx, right - minWidth);
    next.width = right - next.x;
  } else if (session.edge.includes('e')) {
    next.width = Math.max(minWidth, start.width + dx);
  }

  if (session.edge.includes('n')) {
    next.y = Math.min(start.y + dy, bottom - minHeight);
    next.height = bottom - next.y;
  } else if (session.edge.includes('s')) {
    next.height = Math.max(minHeight, start.height + dy);
  }

  const layout = normalizeStickyImageLayout(session.aspectRatio);
  const ratio = Number(layout?.ratio) || 0;
  if (ratio > 0) {
    const horizontalExtra = Number(layout.horizontalExtra) || 0;
    const extraHeight = Number(layout.extraHeight) || 0;
    const changedWidth = session.edge.includes('e') || session.edge.includes('w');
    const changedHeight = session.edge.includes('n') || session.edge.includes('s');
    if (layout.textFlexible && changedHeight && !changedWidth) {
      return next;
    }
    const preferWidth = changedWidth || !changedHeight;
    const area = session.area;
    const minContentWidth = Math.max(80, minWidth - horizontalExtra, (minHeight - extraHeight) * ratio);
    const minFlexibleExtra = layout.textFlexible ? Math.min(extraHeight, 36) : extraHeight;
    const maxContentWidth = area ? Math.max(minContentWidth, Math.min(
      area.width - 24 - horizontalExtra,
      (area.height - 24 - minFlexibleExtra) * ratio,
    )) : Number.POSITIVE_INFINITY;
    const requestedContentWidth = preferWidth
      ? next.width - horizontalExtra
      : (next.height - extraHeight) * ratio;
    const contentWidth = Math.min(maxContentWidth, Math.max(minContentWidth, requestedContentWidth));
    const effectiveExtraHeight = layout.textFlexible && area
      ? Math.min(extraHeight, Math.max(minFlexibleExtra, area.height - 24 - contentWidth / ratio))
      : extraHeight;
    next.width = Math.round(contentWidth + horizontalExtra);
    next.height = Math.round(contentWidth / ratio + effectiveExtraHeight);
    if (session.edge.includes('w')) next.x = right - next.width;
    if (session.edge.includes('n')) next.y = bottom - next.height;
  }

  return next;
}

function defaultData() {
  return {
    records: [],
    inspirationCategories: [],
    noteProjects: [
      { id: 'cp1', name: '常用回复', description: '' },
      { id: 'cp2', name: '工作模板', description: '' },
      { id: 'cp3', name: '提示词库', description: '' },
    ],
    stickyProjects: [],
    notes: [],
    inspirations: [],
    stickyNotes: [],
    settings: {
      theme: 'light',
      storagePath: app.getPath('userData'),
      retentionDays: 30,
      quickMenuHotkey: 'Ctrl+Alt+X',
      screenshotHotkey: 'Ctrl+Alt+D',
      quickStickyHotkey: 'Ctrl+Alt+S',
      fileSearchHotkey: 'Ctrl+Alt+A',
      ...(process.platform === 'darwin' ? macHotkeys.defaults : {}),
      stickyMirrorHotkey: 'X',
      stickyRotateHotkey: 'R',
      stickyOpacityHotkey: 'Shift+Wheel',
      inspirationSendHotkey: 'Ctrl+Enter',
      hideWindowOnScreenshot: false,
      alwaysOnTop: false,
    },
  };
}

function sanitizeSettings(settings = {}) {
  const { __error, ...clean } = settings || {};
  return clean;
}

function storageFileForData(data) {
  const storagePath = data?.settings?.storagePath;
  if (storagePath && path.isAbsolute(storagePath)) {
    return path.join(storagePath, 'xuannian-data.json');
  }
  return userDataFile();
}

function mergeStickyNotesIntoNotes(data) {
  const next = { ...data };
  next.notes = Array.isArray(next.notes) ? [...next.notes] : [];
  next.noteProjects = Array.isArray(next.noteProjects) && next.noteProjects.length ? [...next.noteProjects] : defaultData().noteProjects;
  const stickyProjects = Array.isArray(next.stickyProjects) ? next.stickyProjects : [];
  const stickyNotes = Array.isArray(next.stickyNotes) ? next.stickyNotes : [];
  if (!stickyNotes.length) return next;
  const projectMap = new Map();
  for (const project of stickyProjects) {
    const name = String(project?.name || '').trim() || '便签收藏';
    let target = next.noteProjects.find((item) => String(item.name || '') === name);
    if (!target) {
      target = { id: `cp_from_${project.id || crypto.createHash('sha1').update(name).digest('hex').slice(0, 8)}`, name, description: project.description || '' };
      next.noteProjects.push(target);
    }
    if (project?.id) projectMap.set(project.id, target.id);
  }
  const existingStickyIds = new Set(next.notes.map((item) => item.sourceStickyId || item.id));
  for (const sticky of stickyNotes) {
    if (!sticky?.id || existingStickyIds.has(sticky.id)) continue;
    if (sticky.ordinary || sticky.sourceRecordId || sticky.sourceRecordDigest) continue;
    const attachments = Array.isArray(sticky.attachments) ? sticky.attachments : [];
    const content = String(sticky.content || '').trim();
    const firstAttachment = attachments[0];
    next.notes.push({
      id: sticky.id,
      projectId: projectMap.get(sticky.projectId) || next.noteProjects[0]?.id || 'cp1',
      order: Number(sticky.order || 0) || next.notes.length + 1,
      type: 'text',
      title: sticky.title || (content ? content.slice(0, 18) : (firstAttachment?.name || '置顶便签')),
      content,
      note: sticky.note || '',
      attachments,
      sourceStickyId: sticky.id,
      createdAt: sticky.createdAt || Date.now(),
      updatedAt: sticky.updatedAt || sticky.createdAt || Date.now(),
    });
  }
  return next;
}

function normalizeLegacyStickyData(data) {
  const next = mergeStickyNotesIntoNotes(data);
  next.stickyProjects = [];
  next.stickyNotes = Array.isArray(next.stickyNotes)
    ? next.stickyNotes.filter((item) => item?.ordinary || item?.sourceRecordId || item?.sourceRecordDigest)
    : [];
  return next;
}

function uniqueProjectId(prefix, used, seed = '') {
  let id = `${prefix}_${crypto.createHash('sha1').update(`${seed}|${Date.now()}|${Math.random()}`).digest('hex').slice(0, 10)}`;
  while (used.has(id)) {
    id = `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
  }
  used.add(id);
  return id;
}

function repairProjectList(projects = [], items = [], prefix = 'cp') {
  const source = Array.isArray(projects) && projects.length ? projects : defaultData().noteProjects;
  const used = new Set();
  const repaired = [];
  for (let index = 0; index < source.length; index += 1) {
    const project = source[index] || {};
    let id = String(project.id || '').trim();
    const name = String(project.name || '').trim() || `分类 ${index + 1}`;
    if (!id || used.has(id)) {
      id = uniqueProjectId(prefix, used, `${name}|${index}`);
    } else {
      used.add(id);
    }
    repaired.push({ ...project, id, name });
  }
  const fallbackId = repaired[0]?.id || '';
  const valid = new Set(repaired.map((item) => item.id));
  const fixedItems = Array.isArray(items)
    ? items.map((item) => (item && item.projectId && !valid.has(item.projectId) ? { ...item, projectId: fallbackId } : item))
    : [];
  return { projects: repaired, items: fixedItems };
}

function updateUninstallStoragePath(data) {
  if (process.platform !== 'win32') return;
  const storagePath = appStorageRoot(data);
  if (!storagePath) return;
  execFile('reg.exe', [
    'ADD',
    'HKCU\\Software\\XuanNian2.0',
    '/v',
    'StoragePath',
    '/t',
    'REG_SZ',
    '/d',
    storagePath,
    '/f',
  ], { windowsHide: true }, () => {});
}

function recordsJournalTargets(data) {
  return dataPersistenceTargets(data).map((file) => path.join(path.dirname(file), RECORDS_JOURNAL_FILE));
}

function applyRecordsJournal(data) {
  const currentRevision = Number(data?.persistence?.recordsRevision || 0);
  let latest = null;
  for (const file of recordsJournalTargets(data)) {
    const journal = readDataJson(file, null);
    const revision = Number(journal?.revision || 0);
    if (!Array.isArray(journal?.records) || revision <= currentRevision || revision <= Number(latest?.revision || 0)) continue;
    latest = journal;
  }
  if (!latest) return data;
  return {
    ...data,
    records: latest.records,
    persistence: { ...(data.persistence || {}), recordsRevision: latest.revision },
  };
}

function loadData(options = {}) {
  if (!options.localizeAssets && dataCache) return options.clone === false ? dataCache : cloneDataSnapshot(dataCache);
  const base = options.primary || readDataJson(userDataFile(), defaultData());
  const storageFile = storageFileForData(base);
  const data = storageFile === userDataFile() ? base : readDataJson(storageFile, base);
  const rawSettings = process.platform === 'darwin'
    ? macHotkeys.migrate(sanitizeSettings(data.settings))
    : sanitizeSettings(data.settings);
  const settings = { ...defaultData().settings, ...rawSettings };
  if (process.platform !== 'darwin' && (!rawSettings.quickMenuHotkey || rawSettings.quickMenuHotkey === 'Shift+X')) {
    settings.quickMenuHotkey = 'Ctrl+Alt+X';
  }
  if (process.platform !== 'darwin' && (!rawSettings.quickStickyHotkey || rawSettings.quickStickyHotkey === 'Ctrl+Alt+B')) {
    settings.quickStickyHotkey = 'Ctrl+Alt+S';
  }
  if (!rawSettings.fileSearchHotkey) {
    settings.fileSearchHotkey = 'Ctrl+Alt+A';
    if (!rawSettings.screenshotHotkey || rawSettings.screenshotHotkey === 'Ctrl+Alt+A') {
      settings.screenshotHotkey = 'Ctrl+Alt+D';
    }
  }
  let merged = normalizeLegacyStickyData({ ...defaultData(), ...data, settings });
  const repairedNotes = repairProjectList(merged.noteProjects, merged.notes, 'cp');
  merged.noteProjects = repairedNotes.projects;
  merged.notes = repairedNotes.items;
  merged.stickyProjects = [];
  const defaultStickyProjectId = '';
  merged.stickyNotes = Array.isArray(merged.stickyNotes)
    ? merged.stickyNotes.map((item, index) => ({
      ...item,
      projectId: item.projectId || defaultStickyProjectId,
      order: Number(item.order || 0) || index + 1,
    }))
    : [];
  const prepared = applyRecordsJournal(options.localizeAssets ? localizePersistentContent(merged) : merged);
  prepared.records = (prepared.records || []).map(normalizeClipboardRecord);
  if (!options.localizeAssets) dataCache = prepared;
  return options.clone === false ? prepared : cloneDataSnapshot(prepared);
}

function normalizeRetentionDays(value, fallback = DEFAULT_RECORD_RETENTION_DAYS) {
  const days = Number(value || fallback);
  if (!Number.isFinite(days)) return fallback;
  return Math.max(1, Math.min(365, Math.round(days)));
}

function recordRetentionDays(record) {
  return normalizeRetentionDays(record?.retentionDays || record?.retentionDaysAtCreate || DEFAULT_RECORD_RETENTION_DAYS);
}

function withRecordRetention(record, settings = {}) {
  return { ...record, retentionDays: normalizeRetentionDays(settings.retentionDays) };
}

// Full text and file lists are immutable for the lifetime of a row. A reused
// id with changed content has a new object and must get fresh metadata.
const clipboardFacts = new WeakMap();
function recordFacts(record) {
  let facts = clipboardFacts.get(record);
  if (facts) return facts;
  const digest = String(record.clipboardDigest || '');
  const match = digest.match(/:seq:(\d+)$/i);
  const key = digest ? (match ? digest.slice(0, match.index) : digest) : fallbackRecordKey(record);
  facts = { key, sequence: Number(match?.[1]) || 0 };
  clipboardFacts.set(record, facts);
  return facts;
}

function recordTextKey(record) {
  const facts = recordFacts(record);
  return facts.textDigest ??= textDigestForContent(record.content);
}

function burstDedupeClipboardKey(record) {
  return record && typeof record === 'object' ? recordFacts(record).key : '';
}

function fallbackRecordKey(record) {
  if (!record) return '';
  if (record.type === 'image' && record.imageHash) return `image:${record.imageHash}`;
  if (Array.isArray(record.files) && record.files.length) return `${record.type}:${record.files.join('|')}`;
  return `${record.type}:${String(record.content || record.preview || '').trim()}`;
}

function moveExistingClipboardRecordToTop(data, record, digest) {
  if (!data || !record) return false;
  const nextRecord = {
    id: `rec_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
    createdAt: Date.now(),
    ...withRecordRetention(record, data.settings),
    clipboardDigest: digest,
  };
  const key = burstDedupeClipboardKey(nextRecord);
  const records = Array.isArray(data.records) ? data.records : [];
  const withoutCompositeTextShadow = (items) => {
    if (!Array.isArray(nextRecord.files) || !nextRecord.files.length) return items;
    const text = String(nextRecord.content || '').trim();
    if (!text) return items;
    const textDigest = `text:${crypto.createHash('sha256').update(text).digest('hex')}`;
    const now = Number(nextRecord.createdAt) || Date.now();
    return items.filter((item) => {
      if (!item || (item.type !== 'text' && item.type !== 'link')) return true;
      if (String(item.content || '').trim() !== text) return true;
      if (String(item.clipboardDigest || '').replace(/:seq:\d+$/i, '') !== textDigest) return true;
      const createdAt = Number(item.createdAt || item.updatedAt || 0);
      return createdAt && Math.abs(now - createdAt) > 10000;
    });
  };
  const existingIndex = key ? records.findIndex((item) => burstDedupeClipboardKey(item) === key) : -1;
  if (existingIndex < 0) {
    data.records = [nextRecord, ...withoutCompositeTextShadow(records)];
    markUniqueTextInsertion(records, data.records, nextRecord);
    return false;
  }
  const existing = records[existingIndex];
  const updated = {
    ...existing,
    ...withRecordRetention(record, data.settings),
    id: existing.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    clipboardDigest: digest,
  };
  data.records = [updated, ...withoutCompositeTextShadow([...records.slice(0, existingIndex), ...records.slice(existingIndex + 1)])];
  return true;
}

function removeBurstDuplicateRecords(records = []) {
  const seen = new Map();
  const result = [];
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const { key, sequence } = recordFacts(record);
    const createdAt = Number(record?.createdAt) || 0;
    const last = key ? seen.get(key) : null;
    if (key && last) {
      const sameSequence = sequence && last.sequence && sequence === last.sequence;
      const missingSequencePair = !sequence || !last.sequence;
      const isTextLike = record?.type === 'text' || record?.type === 'link';
      const windowMs = isTextLike ? 30 * 60 * 1000 : (missingSequencePair ? 15000 : 2000);
      if (Math.abs(last.createdAt - createdAt) <= windowMs && (isTextLike || sameSequence || missingSequencePair)) continue;
    }
    if (key && createdAt) seen.set(key, { createdAt, sequence });
    result.push(record);
  }
  return result;
}

function removeCompositeTextShadowRecords(records = []) {
  const compositeTextRecords = new Map();
  let earliest = Infinity;
  let latest = -Infinity;
  const lengths = new Set();
  for (const record of records) {
    if (!Array.isArray(record?.files) || !record.files.length) continue;
    const digest = recordTextKey(record);
    if (!digest) continue;
    const createdAt = Number(record.createdAt || record.updatedAt || 0);
    if (!createdAt) continue;
    earliest = Math.min(earliest, createdAt);
    latest = Math.max(latest, createdAt);
    lengths.add(String(record.content || '').trim().length);
    const entries = compositeTextRecords.get(digest);
    if (entries) entries.push(createdAt);
    else compositeTextRecords.set(digest, [createdAt]);
  }
  if (!compositeTextRecords.size) return records;
  return records.filter((record) => {
    if (record?.type !== 'text' && record?.type !== 'link') return true;
    const createdAt = Number(record.createdAt || record.updatedAt || 0);
    if (!createdAt || createdAt < earliest - 45000 || createdAt > latest + 45000) return true;
    if (!lengths.has(String(record.content || '').trim().length)) return true;
    const digest = recordTextKey(record);
    if (!digest) return true;
    const entries = compositeTextRecords.get(digest);
    return !entries?.some((itemCreatedAt) => Math.abs(itemCreatedAt - createdAt) <= 45000);
  });
}

// A new, unmatched plain-text row cannot introduce a duplicate into an
// already unique snapshot. Reuse that proof only until the first expiration.
// Recopies, composites, imports and arbitrary replacements take the full path.
const prunedRecords = new WeakMap();
function markUniqueTextInsertion(previous, next, row) {
  if ((row.type !== 'text' && row.type !== 'link') || row.files?.length || !row.createdAt) return;
  const facts = prunedRecords.get(previous);
  if (!facts || !facts.unique || next.length !== previous.length + 1) return;
  const created = Number(row.createdAt);
  if (!Number.isFinite(created)) return;
  if (created <= facts.lastComposite + 45000 && facts.compositeLengths.has(String(row.content || '').trim().length)) return;
  prunedRecords.set(next, {
    ...facts,
    expires: Math.min(facts.expires, created + recordRetentionDays(row) * 86400000),
  });
}

function pruneSavedData(data) {
  const next = { ...data, records: Array.isArray(data.records) ? data.records : [] };
  const now = Date.now();
  const known = prunedRecords.get(next.records);
  if (known?.unique && now <= known.expires) {
    if (next.records.length > MAX_CLIPBOARD_RECORDS) {
      next.records = next.records.slice(0, MAX_CLIPBOARD_RECORDS);
      prunedRecords.set(next.records, known);
    }
    return next;
  }
  next.records = removeCompositeTextShadowRecords(removeBurstDuplicateRecords(next.records))
    .filter((item) => {
      if (!item.createdAt) return true;
      const cutoff = now - recordRetentionDays(item) * 24 * 60 * 60 * 1000;
      return Number(item.createdAt) >= cutoff;
    })
    .slice(0, MAX_CLIPBOARD_RECORDS);
  const keys = new Set();
  const facts = { expires: Infinity, lastComposite: -Infinity, compositeLengths: new Set(), unique: true };
  for (const row of next.records) {
    const key = recordFacts(row).key;
    if (!key || keys.has(key)) facts.unique = false;
    keys.add(key);
    if (row.createdAt) facts.expires = Math.min(facts.expires, Number(row.createdAt) + recordRetentionDays(row) * 86400000);
    if (row.files?.length) {
      facts.lastComposite = Math.max(facts.lastComposite, Number(row.createdAt || row.updatedAt) || 0);
      facts.compositeLengths.add(String(row.content || '').trim().length);
    }
  }
  prunedRecords.set(next.records, facts);
  return next;
}

function dataPersistenceTargets(data) {
  const primaryFile = userDataFile();
  const storageFile = storageFileForData(data);
  const targets = [primaryFile];
  if (storageFile !== primaryFile && physicalKey(path.dirname(storageFile)) !== physicalKey(path.dirname(primaryFile))) {
    targets.push(storageFile);
  }
  return targets;
}

function loadMutableData() {
  if (!dataCache) loadData({ clone: false });
  return dataCache;
}

function saveRecordsDataWithPersistence(data) {
  const revision = Math.max(Date.now(), Number(data?.persistence?.recordsRevision || 0) + 1);
  const next = pruneSavedData({
    ...data,
    persistence: { ...(data.persistence || {}), recordsRevision: revision },
  });
  const targets = recordsJournalTargets(next);
  const serialized = encodeRecordSnapshot({ version: 1, revision, records: next.records });
  lastPreparedRecordsWrite = { targets, serialized };
  const persistence = recordsWriter.enqueue(targets, serialized);
  persistence.catch(() => {});
  dataCache = next;
  return { data: next, persistence };
}

function saveRecordsData(data) {
  return saveRecordsDataWithPersistence(data).data;
}

async function saveRecordsDataDurable(data) {
  const saved = saveRecordsDataWithPersistence(data);
  await saved.persistence;
  return saved.data;
}

function saveDataWithPersistence(data, options = {}) {
  const base = normalizeLegacyStickyData({ ...data, settings: { ...defaultData().settings, ...sanitizeSettings(data.settings) } });
  const currentRecordsRevision = Number(dataCache?.persistence?.recordsRevision || 0);
  base.persistence = {
    ...(base.persistence || {}),
    recordsRevision: Math.max(Date.now(), currentRecordsRevision + 1, Number(base.persistence?.recordsRevision || 0) + 1),
  };
  const repairedNotes = repairProjectList(base.noteProjects, base.notes, 'cp');
  base.noteProjects = repairedNotes.projects;
  base.notes = repairedNotes.items;
  const persistent = options.skipLocalizeAssets ? base : localizePersistentContent(base);
  const next = options.preserveRecords ? persistent : pruneSavedData(persistent);
  const serialized = options.sync ? JSON.stringify(next) : encodeRecordSnapshot(next);
  const targets = dataPersistenceTargets(next);
  lastPreparedDataWrite = { targets, serialized };
  let persistence;
  if (options.sync) {
    for (const target of targets) writeJsonAtomicSync(target, serialized);
    persistence = Promise.resolve();
  } else {
    persistence = dataWriter.enqueue(targets, serialized);
    persistence.catch(() => {});
  }
  dataCache = next;
  return { data: options.clone === false ? next : cloneDataSnapshot(next), persistence };
}

function saveData(data, options = {}) {
  return saveDataWithPersistence(data, options).data;
}

async function saveDataDurable(data, options = {}) {
  const saved = saveDataWithPersistence(data, options);
  await saved.persistence;
  return saved.data;
}

async function flushDataWrites(timeoutMs = 5000) {
  if (!dataWriter.hasPending() && !recordsWriter.hasPending()) return;
  let timeout;
  try {
    await Promise.race([
      Promise.all([dataWriter.flush(), recordsWriter.flush()]),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Timed out while flushing user data')), timeoutMs);
      }),
    ]);
  } catch (error) {
    runtimeLog(`data flush fallback: ${error?.stack || error}`);
    // A timed out writer can still rename an older file over a synchronous
    // fallback. Leave the app open until all outstanding writes have settled.
    if (dataWriter.running || recordsWriter.running) throw error;
    const retry = [[dataWriter, lastPreparedDataWrite], [recordsWriter, lastPreparedRecordsWrite]]
      .filter(([writer, write]) => writer.hasPending() && write);
    if (!retry.length) throw error;
    await Promise.all(retry.map(([writer, write]) => writer.enqueue(write.targets, write.serialized)));
  } finally {
    clearTimeout(timeout);
  }
}

function flushMainWindowRefresh() {
  if ((!pendingMainRefresh && !mainNotesDirty) || !mainWindowDataReady || !mainWindow || mainWindow.isDestroyed()
    || mainWindow.webContents.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized()) return;
  // A queued durable write may finish after a newer capture. Always diff
  // against the current cache, never against an earlier write's snapshot.
  const latest = loadData({ clone: false });
  if (pendingMainRefresh === 'all') {
    mainRecordFeed.prime(latest.records);
    mainNoteFeed.prime(latest.notes);
    mainWindow.webContents.send('native-data-refresh');
  } else {
    if (pendingMainRefresh === 'records') {
      mainWindow.webContents.send('native-clipboard-records', mainRecordFeed.read(latest.records));
    }
    if (mainNotesDirty) mainWindow.webContents.send('native-note-rows', mainNoteFeed.read(latest.notes));
  }
  pendingMainRefresh = '';
  mainNotesDirty = false;
}

function broadcastDataRefresh(_data = null, options = {}) {
  dataRevision += 1;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents !== options.excludeSender) {
    if (options.notesOnly) mainNotesDirty = true;
    else if (!options.recordsOnly) pendingMainRefresh = 'all';
    else if (!pendingMainRefresh) pendingMainRefresh = 'records';
    flushMainWindowRefresh();
  }
  scheduleQuickWindowWarmRefresh(options);
  if (!options.recordsOnly && options.notifySticky !== false) notifyStickyWindowsDataRefresh();
}

function flushQuickWindowRefresh() {
  if (!quickWindowDataDirty && quickWindowRevision === dataRevision) return;
  // A burst while hidden costs one diff at show time, with no hidden DOM work.
  const sent = quickWindowNeedsSnapshot
    ? sendQuickWindow('quick:refresh')
    : sendQuickWindow('quick:records', quickRecordFeed.read(loadData({ clone: false }).records));
  if (!sent) {
    quickWindowNeedsSnapshot = true;
    quickWindowDataDirty = true;
    return;
  }
  quickWindowRevision = dataRevision;
  quickWindowNeedsSnapshot = false;
  quickWindowDataDirty = false;
}

function scheduleQuickWindowWarmRefresh(options = {}) {
  if (!isQuickWindowUsable()) return;
  if (quickWindow.webContents === options.excludeSender) {
    quickWindowRevision = dataRevision;
    return;
  }
  quickWindowDataDirty = true;
  if (!options.recordsOnly) quickWindowNeedsSnapshot = true;
  if (quickWindow.webContents.isLoading() || !quickWindow.isVisible()) return;
  flushQuickWindowRefresh();
}

function stopClipboardWatcher() {
  clearInterval(clipboardTimer);
  clearInterval(fileClipboardTimer);
  clearInterval(imageClipboardTimer);
  clipboardTimer = null;
  fileClipboardTimer = null;
  imageClipboardTimer = null;
  const process = clipboardWatcherProcess;
  clipboardWatcherProcess = null;
  clipboardWatcherBuffer = '';
  if (process && !process.killed) process.kill();
}

function startClipboardPollingTimers({ nativeBackstop = false } = {}) {
  pollFileClipboard();
  if (!nativeBackstop) pollImageClipboard();
  clipboardTimer = setInterval(() => {
    // Files and images have their own watchers. Passing null here requests
    // a full rescan and can replay the clipboard from the previous session.
    const payload = readFastClipboardPayload();
    if (payload && (payload.type !== 'text' || payload.text)) {
      captureClipboardToData(payload).catch(() => {});
    }
  }, nativeBackstop ? 5000 : 1000);
  fileClipboardTimer = setInterval(pollFileClipboard, nativeBackstop ? 12000 : 2500);
  imageClipboardTimer = setInterval(pollImageClipboard, nativeBackstop ? 15000 : 3500);
}

function copyFileToClipboard(filePaths, action = 'copy', text = '', options = {}) {
  return new Promise((resolve) => {
    const files = normalizeExistingFilePaths(filePaths);
    if (!files.length) {
      resolve(false);
      return;
    }
    const effect = String(action || '').toLowerCase() === 'cut' ? 'cut' : 'copy';
    const rawText = String(text || '');
    const clipboardText = process.platform === 'darwin' ? rawText : rawText.trim();
    const richImageComposite = process.platform !== 'darwin' && !!clipboardText
      && files.length === 1
      && isImageFile(files[0])
      && (() => {
        try { return fs.statSync(files[0]).size <= 4 * 1024 * 1024; } catch { return false; }
      })();
    const textHash = clipboardText ? crypto.createHash('sha256').update(clipboardText).digest('hex') : '';
    const clipboardDigest = `file:${effect}:${richImageComposite ? 'rich-image:' : ''}${files.join('|')}${textHash ? `:text:${textHash}` : ''}`;
    if (process.platform === 'darwin') {
      writeMacFilesToClipboard(files, clipboardText).then((copied) => {
        if (copied) {
          rememberSelfClipboardDigest(clipboardDigest, 1200);
          lastClipboardDigest = clipboardDigest;
          suppressTextClipboardUntil = Date.now() + 2500;
          suppressFileClipboardUntil = Date.now() + 2500;
        }
        resolve(copied);
      }, () => resolve(false));
      return;
    }
    if (clipboardText && files.length && options.stagePaste !== false) {
      pendingCompositePaste = {
        files,
        action: effect,
        text: clipboardText,
        createdAt: Date.now(),
      };
    } else if (!clipboardText && options.stagePaste !== false) {
      pendingCompositePaste = null;
    }
    const encodedFiles = files.map((filePath) => Buffer.from(filePath, 'utf8').toString('base64'));
    const encodedText = clipboardText ? Buffer.from(clipboardText, 'utf8').toString('base64') : '';
    rememberSelfClipboardDigest(clipboardDigest, 1200);

    const helper = clipboardHelperPath();
    if (process.platform === 'win32' && fs.existsSync(helper)) {
      execFile(helper, ['write-files', effect, ...(richImageComposite ? ['--rich-image'] : []), ...(encodedText ? ['--text', encodedText] : []), ...encodedFiles], {
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 4096,
      }, (error, stdout) => {
        if (!error) {
          const match = String(stdout || '').match(/^OK\t(\d+)/);
          const sequence = match ? Number(match[1]) || 0 : 0;
          if (sequence) {
            rememberSelfClipboardSequence(sequence, 30000);
            rememberClipboardSequence(sequence);
            lastCapturedClipboardSequence = sequence;
          }
          lastClipboardDigest = sequence ? `${clipboardDigest}:seq:${sequence}` : clipboardDigest;
        }
        resolve(!error);
      });
      return;
    }

    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '$action = $env:XUANNIAN_CLIPBOARD_ACTION',
      '$richImage = $env:XUANNIAN_CLIPBOARD_RICH_IMAGE -eq "1"',
      '$encodedPaths = @()',
      'if ($env:XUANNIAN_CLIPBOARD_FILES) { $encodedPaths = ConvertFrom-Json -InputObject $env:XUANNIAN_CLIPBOARD_FILES }',
      '$paths = New-Object System.Collections.Specialized.StringCollection',
      'foreach ($encodedPath in $encodedPaths) {',
      '  $decoded = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$encodedPath))',
      '  if (Test-Path -LiteralPath $decoded) { $paths.Add((Resolve-Path -LiteralPath $decoded).Path) | Out-Null }',
      '}',
      'if ($paths.Count -lt 1) { exit 2 }',
      '$data = New-Object System.Windows.Forms.DataObject',
      '$data.SetFileDropList($paths)',
      'if ($env:XUANNIAN_CLIPBOARD_TEXT) {',
      '  $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:XUANNIAN_CLIPBOARD_TEXT))',
      '  if (-not [string]::IsNullOrWhiteSpace($text)) {',
      '    $data.SetText($text, [System.Windows.Forms.TextDataFormat]::UnicodeText)',
      '    $data.SetText($text, [System.Windows.Forms.TextDataFormat]::Text)',
      '    $escaped = [System.Net.WebUtility]::HtmlEncode($text).Replace("`r`n","`n").Replace("`r","`n").Replace("`n","<br>")',
      '    $fragment = "<div>" + $escaped + "</div>"',
      '    foreach ($p in $paths) {',
      '      $ext = [System.IO.Path]::GetExtension([string]$p).ToLowerInvariant()',
      '      if (@(".png",".jpg",".jpeg",".gif",".webp",".bmp") -contains $ext) {',
      '        $uri = [Uri]([System.IO.Path]::GetFullPath([string]$p))',
      '        $fragment += "<div><img src=`"" + [System.Net.WebUtility]::HtmlEncode($uri.AbsoluteUri) + "`" /></div>"',
      '      } else {',
      '        $uri = [Uri]([System.IO.Path]::GetFullPath([string]$p))',
      '        $name = [System.IO.Path]::GetFileName([string]$p)',
      '        $fragment += "<div><a href=`"" + [System.Net.WebUtility]::HtmlEncode($uri.AbsoluteUri) + "`">" + [System.Net.WebUtility]::HtmlEncode($name) + "</a></div>"',
      '      }',
      '    }',
      '    $html = "<html><body><!--StartFragment-->" + $fragment + "<!--EndFragment--></body></html>"',
      '    $headerTemplate = "Version:0.9`r`nStartHTML:{0:D10}`r`nEndHTML:{1:D10}`r`nStartFragment:{2:D10}`r`nEndFragment:{3:D10}`r`n"',
      '    $header = [string]::Format($headerTemplate,0,0,0,0)',
      '    $enc = [System.Text.Encoding]::UTF8',
      '    $startHtml = $enc.GetByteCount($header)',
      '    $startFragment = $startHtml + $enc.GetByteCount("<html><body><!--StartFragment-->")',
      '    $endFragment = $startFragment + $enc.GetByteCount($fragment)',
      '    $endHtml = $startHtml + $enc.GetByteCount($html)',
      '    $data.SetData([System.Windows.Forms.DataFormats]::Html, [string]::Format($headerTemplate,$startHtml,$endHtml,$startFragment,$endFragment) + $html)',
      '  }',
      '}',
      'if ($richImage) {',
      '  try {',
      '    $img = [System.Drawing.Image]::FromFile([string]$paths[0])',
      '    $bmp = New-Object System.Drawing.Bitmap($img)',
      '    $img.Dispose()',
      '    $data.SetImage($bmp)',
      '  } catch {}',
      '}',
      '$dropEffect = if ($action -eq "cut") { 2 } else { 1 }',
      '$bytes = [BitConverter]::GetBytes([Int32]$dropEffect)',
      '$stream = New-Object System.IO.MemoryStream',
      '$stream.Write($bytes, 0, $bytes.Length)',
      '$stream.Position = 0',
      '$data.SetData("Preferred DropEffect", $stream)',
      '[System.Windows.Forms.Clipboard]::Clear()',
      '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)',
      '$check = [System.Windows.Forms.Clipboard]::GetFileDropList()',
      'if (-not $check -or $check.Count -ne $paths.Count) { exit 3 }',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
      windowsHide: true,
      env: {
        ...process.env,
        XUANNIAN_CLIPBOARD_ACTION: effect,
        XUANNIAN_CLIPBOARD_RICH_IMAGE: richImageComposite ? '1' : '0',
        XUANNIAN_CLIPBOARD_FILES: JSON.stringify(encodedFiles),
        XUANNIAN_CLIPBOARD_TEXT: encodedText,
      },
    }, async (error) => {
      if (!error) {
        const sequence = await readClipboardSequence().catch(() => 0);
        lastClipboardDigest = sequence ? `${clipboardDigest}:seq:${sequence}` : clipboardDigest;
        if (sequence) {
          rememberSelfClipboardSequence(sequence, 30000);
          rememberClipboardSequence(sequence);
          lastCapturedClipboardSequence = sequence;
        }
        rememberSelfClipboardDigest(lastClipboardDigest, 1200);
        suppressTextClipboardUntil = Date.now() + 2500;
        suppressFileClipboardUntil = Date.now() + 2500;
      }
      resolve(!error);
    });
  });
}

function nativeImageFromStickyAttachment(item) {
  if (!item || item.kind !== 'image') return null;
  try {
    const directPath = item.path && path.isAbsolute(String(item.path)) ? String(item.path) : '';
    const previewPath = parseFileUrl(item.preview || '');
    const sourcePath = directPath || previewPath;
    if (sourcePath && fs.existsSync(sourcePath)) {
      const image = nativeImage.createFromPath(sourcePath);
      return image.isEmpty() ? null : image;
    }
    const dataUrl = String(item.dataUrl || item.preview || '');
    if (dataUrl.startsWith('data:image/')) {
      const image = nativeImage.createFromDataURL(dataUrl);
      return image.isEmpty() ? null : image;
    }
  } catch {}
  return null;
}

function stickyAttachmentFilePathForClipboard(item) {
  if (!item) return '';
  const directPath = item.path && path.isAbsolute(String(item.path)) ? String(item.path) : '';
  const previewPath = parseFileUrl(item.preview || '');
  const sourcePath = directPath || previewPath;
  if (sourcePath && fs.existsSync(sourcePath)) {
    return isImageFile(sourcePath) ? (cacheImageFile(sourcePath) || sourcePath) : sourcePath;
  }
  const image = nativeImageFromStickyAttachment(item);
  if (!image) return '';
  const buffer = image.toPNG();
  if (!buffer?.length) return '';
  return saveClipboardImageBuffer(buffer, imageHashFromBuffer(buffer));
}

function stickyAttachmentFilesForClipboard(attachments = []) {
  const seen = new Set();
  const files = [];
  for (const item of attachments) {
    const filePath = stickyAttachmentFilePathForClipboard(item);
    if (!filePath || seen.has(filePath)) continue;
    seen.add(filePath);
    files.push(filePath);
  }
  return files;
}

async function backupStickyDraftToClipboard(payload = {}) {
  const text = String(payload?.content || '').trim();
  const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
  const attachmentFiles = stickyAttachmentFilesForClipboard(attachments);
  const attachment = attachments.find((item) => item?.kind === 'image');
  const image = nativeImageFromStickyAttachment(attachment);
  if (!text && !image && !attachmentFiles.length) return { ok: false };

  const imageBuffer = image ? image.toPNG() : null;
  const imageHash = imageBuffer?.length ? imageHashFromBuffer(imageBuffer) : '';
  const textDigest = text ? `text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
  const imageDigest = imageHash ? `image:${imageHash}` : '';
  const hasCompositeAttachments = attachmentFiles.length > 1 || attachmentFiles.some((filePath) => !isImageFile(filePath));
  const useFileClipboard = attachmentFiles.length > 0 && (text || hasCompositeAttachments);
  const fileDigest = useFileClipboard
    ? `file:copy:${attachmentFiles.join('|')}${text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : ''}`
    : '';
  if (textDigest) rememberSelfClipboardDigest(textDigest, 4000);
  if (imageDigest) rememberSelfClipboardDigest(imageDigest, 4000);
  if (fileDigest) rememberSelfClipboardDigest(fileDigest, 4000);
  suppressTextClipboardUntil = Date.now() + 2500;
  suppressImageClipboardUntil = Date.now() + SELF_IMAGE_SUPPRESS_MS;
  suppressFileClipboardUntil = Date.now() + 2500;

  if (useFileClipboard) {
    const copied = await copyFileToClipboard(attachmentFiles, 'copy', text);
    if (!copied) return { ok: false };
  } else {
    const clipboardPayload = {};
    if (text) clipboardPayload.text = text;
    if (image) clipboardPayload.image = image;
    clipboard.write(clipboardPayload);
  }

  const sequence = await readClipboardSequence().catch(() => 0);
  if (sequence) {
    rememberSelfClipboardSequence(sequence, 30000);
    rememberClipboardSequence(sequence);
    lastCapturedClipboardSequence = sequence;
  }
  lastClipboardDigest = fileDigest || imageDigest || textDigest;

  const data = loadMutableData();
  if (useFileClipboard) {
    const record = clipboardRecordFromPayload({ type: 'files', files: attachmentFiles, action: 'copy', text });
    if (record) {
      moveExistingClipboardRecordToTop(data, {
        ...record,
        content: text || record.content,
        source: 'sticky-backup',
      }, record.clipboardDigest || fileDigest);
    }
  } else if (text) {
    moveExistingClipboardRecordToTop(data, {
      type: /^https?:\/\//i.test(text) ? 'link' : 'text',
      content: text,
      source: 'sticky-backup',
    }, textDigest);
  }
  if (!useFileClipboard && imageBuffer?.length) {
    const cachedPath = saveClipboardImageBuffer(imageBuffer, imageHash);
    moveExistingClipboardRecordToTop(data, {
      type: 'image',
      content: '图片内容',
      preview: filePreviewUrl(cachedPath),
      files: [cachedPath],
      fileBacked: false,
      cachedImage: true,
      imageHash,
      source: 'sticky-backup',
    }, imageDigest);
  }
  const saved = await saveRecordsDataDurable(data);
  sendDataChanged(saved);
  return { ok: true, text: !!text, image: !!image, files: attachmentFiles.length };
}

function imageClipboardPayload() {
  if (Date.now() < suppressImageClipboardUntil) return null;
  const image = clipboard.readImage();
  if (image.isEmpty()) return null;
  const png = image.toPNG();
  const hash = imageHashFromBuffer(png);
  return {
    type: 'image',
    buffer: png,
    hash,
    imageHash: hash,
    text: clipboardTextForComposite(),
  };
}

function readClipboardSequence() {
  const helper = clipboardHelperPath();
  if (process.platform === 'win32' && fs.existsSync(helper)) {
    return new Promise((resolve) => {
      execFile(helper, ['sequence'], {
        windowsHide: true,
        timeout: 1200,
        maxBuffer: 1024,
      }, (_error, stdout) => {
        resolve(Number(String(stdout || '').trim()) || 0);
      });
    });
  }
  return new Promise((resolve) => {
    const script = [
      'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianClipboardSeqOnly { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
      '[Console]::Out.Write([XuanNianClipboardSeqOnly]::GetClipboardSequenceNumber())',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 1500 }, (_error, stdout) => {
      resolve(Number(String(stdout || '').trim()) || 0);
    });
  });
}

function isImageFile(filePath) {
  return /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(filePath || '');
}

function isVideoFile(filePath) {
  return /\.(mp4|mov|m4v|avi|mkv|webm|wmv|flv|mpeg|mpg)$/i.test(filePath || '');
}

function isAudioFile(filePath) {
  return /\.(mp3|wav|m4a|aac|flac|ogg|wma)$/i.test(filePath || '');
}

function attachmentKindFromPath(filePath) {
  if (isImageFile(filePath)) return 'image';
  if (isVideoFile(filePath)) return 'video';
  if (isAudioFile(filePath)) return 'audio';
  return 'file';
}

function filePreviewUrl(filePath) {
  return pathToFileURL(filePath).href;
}

function appStorageRoot(data = null) {
  const storagePath = data?.settings?.storagePath;
  if (storagePath && path.isAbsolute(storagePath)) return storagePath;
  return app.getPath('userData');
}

function currentStorageRoot() {
  return appStorageRoot(loadData({ clone: false }));
}

function exportFileNameStamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
}

async function exportUserDataPackage(ownerWindow = mainWindow) {
  const result = await dialog.showSaveDialog(ownerWindow || mainWindow, {
    title: '导出玄念收藏数据包',
    defaultPath: path.join(app.getPath('desktop'), '玄念收藏备份-' + exportFileNameStamp() + '.zip'),
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    const data = loadData({ clone: false });
    const storageRoot = appStorageRoot(data);
    const counts = await exportFavoritesArchive(data, result.filePath, app.getPath('temp'), storageRoot);
    return { ok: true, filePath: result.filePath, storageRoot, counts };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

async function importUserDataPackage(ownerWindow = mainWindow) {
  const result = await dialog.showOpenDialog(ownerWindow || mainWindow, {
    title: '导入玄念收藏数据包',
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: false, canceled: true };
  const filePath = result.filePaths[0];
  try {
    const current = loadData({ clone: false });
    const storageRoot = appStorageRoot(current);
    const imported = await importFavoritesArchive(filePath, app.getPath('temp'), attachmentStorageDir(current, 'imported'));
    const latest = loadData({ clone: false });
    if (appStorageRoot(latest) !== storageRoot) throw Error('收藏存储目录已更改，请重新导入。');
    const saved = await saveDataDurable(mergeImportedFavorites(latest, imported), { skipLocalizeAssets: true, clone: false });
    broadcastDataRefresh(saved);
    return { ok: true, filePath, storageRoot, counts: favoriteContentCounts(imported) };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

function attachmentStorageDir(data = null, scope = 'attachments') {
  return path.join(appStorageRoot(data), 'xuannian-assets', scope);
}

function safeBaseName(value = 'attachment') {
  const base = path.basename(String(value || 'attachment')).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  return base || 'attachment';
}

function extensionFromMime(mime = '') {
  const map = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/wav': '.wav',
    'audio/webm': '.webm',
    'application/pdf': '.pdf',
  };
  return map[String(mime || '').toLowerCase()] || '';
}

function parseFileUrl(value = '') {
  if (!/^file:\/\//i.test(String(value || ''))) return '';
  try {
    const url = String(value).replace(/^file:\/{5}(?=[^/])/i, 'file://').replace(/^file:\/{4}(?=[^/])/i, 'file:///')
      .replace(/%(?![\da-f]{2})/gi, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F');
    return fileURLToPath(url);
  } catch {
    return '';
  }
}

function parseDataUrl(value = '') {
  const match = String(value || '').match(/^data:([^;,]+)?(?:;[^,]*)?,(.*)$/s);
  if (!match) return null;
  try {
    return {
      mime: match[1] || '',
      buffer: Buffer.from(match[2] || '', 'base64'),
    };
  } catch {
    return null;
  }
}

function decodeHtmlAttribute(value = '') {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function textFromHtmlFragment(html = '') {
  const value = String(html || '')
    .replace(/<!--StartFragment-->|<!--EndFragment-->/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlAttribute(value)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function htmlImageFiles(html = '') {
  const files = [];
  const seen = new Set();
  const addFile = (filePath) => {
    if (!filePath || !path.isAbsolute(String(filePath)) || !fs.existsSync(filePath)) return;
    const cached = isImageFile(filePath) ? (cacheImageFile(filePath) || filePath) : filePath;
    const key = cached.toLocaleLowerCase('en-US');
    if (seen.has(key)) return;
    seen.add(key);
    files.push(cached);
  };
  const addBuffer = (buffer, name = 'html-image.png') => {
    if (!buffer?.length) return;
    const hash = imageHashFromBuffer(buffer);
    const filePath = saveClipboardImageBuffer(buffer, hash);
    const key = filePath.toLocaleLowerCase('en-US');
    if (seen.has(key)) return;
    seen.add(key);
    files.push(filePath);
  };
  const handleSource = (sourceValue) => {
    const source = decodeHtmlAttribute(sourceValue || '').trim();
    if (!source) return;
    if (/^data:image\//i.test(source)) {
      const parsed = parseDataUrl(source);
      addBuffer(parsed?.buffer, 'html-image.png');
      return;
    }
    if (/^file:\/\//i.test(source)) {
      addFile(parseFileUrl(source));
      return;
    }
    if (path.isAbsolute(source)) {
      addFile(source);
      return;
    }
    try {
      const decoded = decodeURIComponent(source);
      if (path.isAbsolute(decoded)) addFile(decoded);
    } catch {}
  };
  const imageTagRe = /<img\b[^>]*>/gis;
  const attrRe = /\b(?:src|data-src|data-original|origin-src|file)\s*=\s*(["'])(.*?)\1/gis;
  for (const tagMatch of String(html || '').matchAll(imageTagRe)) {
    const tag = tagMatch[0] || '';
    for (const attrMatch of tag.matchAll(attrRe)) {
      handleSource(attrMatch[2] || '');
    }
  }
  const allFileAttrRe = /\b(?:href|src|data-href|data-url|file)\s*=\s*(["'])(file:\/\/.*?|[a-zA-Z]:\\.*?|\\\\.*?)(?:\1)/gis;
  for (const match of String(html || '').matchAll(allFileAttrRe)) {
    handleSource(match[2] || '');
  }
  const fileUriRe = /file:\/\/\/?[^\s"'<>]+/gis;
  for (const match of String(html || '').matchAll(fileUriRe)) {
    handleSource(match[0] || '');
  }
  return files;
}

function clipboardTextForComposite() {
  if (Date.now() < suppressTextClipboardUntil) return '';
  try {
    return String(clipboard.readText() || '').trim();
  } catch {
    return '';
  }
}

function readRichHtmlClipboardPayload() {
  try {
    const html = clipboard.readHTML();
    if (!html) return null;
    const files = htmlImageFiles(html);
    if (!files.length) return null;
    return {
      type: 'files',
      files,
      text: clipboardTextForComposite() || textFromHtmlFragment(html),
      action: 'copy',
      richHtml: true,
    };
  } catch {
    return null;
  }
}

function isPathInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const relative = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

function localAttachmentTarget(data, sourceName, fingerprint, ext = '', scope = 'attachments') {
  const folder = attachmentStorageDir(data, scope);
  fs.mkdirSync(folder, { recursive: true });
  const safeName = safeBaseName(sourceName || `attachment${ext || ''}`);
  const currentExt = path.extname(safeName);
  const finalName = currentExt || !ext ? safeName : `${safeName}${ext}`;
  const stem = path.basename(finalName, path.extname(finalName)).slice(0, 80) || 'attachment';
  const suffix = fingerprint.slice(0, 16);
  return path.join(folder, `${stem}-${suffix}${path.extname(finalName) || ext || ''}`);
}

function localizeAttachment(item, data, scope = 'attachments') {
  if (!item || typeof item !== 'object') return item;
  const next = { ...item };
  let sourcePath = next.path || parseFileUrl(next.preview || '') || '';
  if (sourcePath && path.isAbsolute(String(sourcePath)) && fs.existsSync(sourcePath)) {
    if (scope === 'sticky-notes' && next.kind !== 'image') {
      return {
        ...next,
        path: sourcePath,
        originalPath: next.originalPath || sourcePath,
        localCopy: false,
        dataUrl: '',
      };
    }
    const assetRoot = attachmentStorageDir(data, scope);
    if (isPathInside(sourcePath, assetRoot)) {
      return { ...next, path: sourcePath, localCopy: true, dataUrl: '' };
    }
    try {
      const stat = fs.statSync(sourcePath);
      if (!stat.isFile()) return next;
      const detectedKind = next.kind || attachmentKindFromPath(sourcePath);
      if (detectedKind !== 'image' && stat.size > MAX_LOCALIZED_BINARY_BYTES) {
        return {
          ...next,
          path: sourcePath,
          originalPath: next.originalPath || sourcePath,
          localCopy: false,
          size: next.size || stat.size,
          ext: next.ext || path.extname(sourcePath).slice(1).toLowerCase(),
          kind: detectedKind,
          dataUrl: '',
        };
      }
      const fingerprint = crypto
        .createHash('sha256')
        .update(`${sourcePath}|${stat.size}|${stat.mtimeMs}`)
        .digest('hex');
      const target = localAttachmentTarget(data, next.name || sourcePath, fingerprint, path.extname(sourcePath), scope);
      if (!fs.existsSync(target)) fs.copyFileSync(sourcePath, target);
      return {
        ...next,
        path: target,
        originalPath: next.originalPath || sourcePath,
        localCopy: true,
        size: next.size || stat.size,
        ext: next.ext || path.extname(target).slice(1).toLowerCase(),
        kind: detectedKind,
        dataUrl: '',
      };
    } catch {
      return next;
    }
  }

  const dataUrl = next.dataUrl || (String(next.preview || '').startsWith('data:') ? next.preview : '');
  const parsed = parseDataUrl(dataUrl);
  if (parsed?.buffer?.length) {
    try {
      const hash = imageHashFromBuffer(parsed.buffer);
      const ext = path.extname(next.name || '') || extensionFromMime(next.mime || parsed.mime) || '.bin';
      const target = localAttachmentTarget(data, next.name || `attachment${ext}`, hash, ext, scope);
      if (!fs.existsSync(target)) fs.writeFileSync(target, parsed.buffer);
      return {
        ...next,
        path: target,
        localCopy: true,
        size: next.size || parsed.buffer.length,
        mime: next.mime || parsed.mime,
        ext: next.ext || path.extname(target).slice(1).toLowerCase(),
        kind: next.kind || attachmentKindFromPath(target),
        dataUrl: '',
        preview: '',
      };
    } catch {
      return next;
    }
  }
  return next;
}

function localizePersistentContent(data) {
  const next = { ...data };
  next.notes = Array.isArray(next.notes)
    ? next.notes.map((note) => ({
      ...note,
      attachments: Array.isArray(note.attachments)
        ? note.attachments.map((item) => localizeAttachment(item, next, 'notes'))
        : [],
    }))
    : [];
  next.inspirations = Array.isArray(next.inspirations) ? next.inspirations : [];
  next.stickyNotes = Array.isArray(next.stickyNotes)
    ? next.stickyNotes.map((note) => ({
      ...note,
      attachments: Array.isArray(note.attachments)
        ? note.attachments.map((item) => localizeAttachment(item, next, 'sticky-notes'))
        : [],
    }))
    : [];
  return next;
}

function clipboardImageCacheDir() {
  return path.join(app.getPath('userData'), 'clipboard-images');
}

function saveClipboardImageBuffer(buffer, imageHash = '') {
  if (!buffer || !buffer.length) return '';
  const hash = imageHash || imageHashFromBuffer(buffer);
  const folder = clipboardImageCacheDir();
  fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, `image-${hash.slice(0, 24)}.png`);
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buffer);
  return filePath;
}

function imageHashFromBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function imageHashFromNativeImage(image) {
  if (!image || image.isEmpty()) return '';
  return imageHashFromBuffer(image.toPNG());
}

function imageHashFromFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const image = nativeImage.createFromPath(filePath);
  return imageHashFromNativeImage(image);
}

function cacheImageFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) return '';
  const buffer = image.toPNG();
  return saveClipboardImageBuffer(buffer, imageHashFromBuffer(buffer));
}

async function readSystemImageClipboardPayload() {
  if (Date.now() < suppressImageClipboardUntil) return Promise.resolve(null);
  const direct = imageClipboardPayload();
  if (direct) return { ...direct, sequence: await readClipboardSequence() };
  return new Promise((resolve) => {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianClipboardSeqImage { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
      '$image = [System.Windows.Forms.Clipboard]::GetImage()',
      'if ($image) {',
      '  $ms = New-Object System.IO.MemoryStream',
      '  $image.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
      '  [Console]::Out.Write("__SEQ__=" + [XuanNianClipboardSeqImage]::GetClipboardSequenceNumber() + "`n")',
      '  if ([System.Windows.Forms.Clipboard]::ContainsText()) {',
      '    $text = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText)',
      '    if (-not [string]::IsNullOrWhiteSpace($text)) { [Console]::Out.Write("__TEXT64__=" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text)) + "`n") }',
      '  }',
      '  [Console]::Out.Write("data:image/png;base64," + [Convert]::ToBase64String($ms.ToArray()))',
      '}',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, maxBuffer: 25 * 1024 * 1024 }, (error, stdout) => {
      const dataUrl = !error ? String(stdout || '').trim() : '';
      const sequenceMatch = dataUrl.match(/__SEQ__=(\d+)/);
      const textMatch = dataUrl.match(/__TEXT64__=([A-Za-z0-9+/=]+)/);
      const text = textMatch ? Buffer.from(textMatch[1], 'base64').toString('utf8').trim() : '';
      const cleanDataUrl = dataUrl.replace(/__SEQ__=\d+\s*/,'').replace(/__TEXT64__=[A-Za-z0-9+/=]+\s*/,'');
      if (cleanDataUrl.startsWith('data:image/')) {
        const raw = cleanDataUrl.split(',')[1] || cleanDataUrl;
        const buffer = Buffer.from(raw, 'base64');
        const hash = imageHashFromBuffer(buffer);
        resolve({
          type: 'image',
          buffer,
          hash,
          imageHash: hash,
          text,
          sequence: sequenceMatch ? Number(sequenceMatch[1]) || 0 : 0,
        });
        return;
      }
      resolve(null);
    });
  });
}

function readFastClipboardPayload() {
  if (Date.now() < suppressTextClipboardUntil) return { type: 'text', text: '' };
  const richPayload = readRichHtmlClipboardPayload();
  if (richPayload) return richPayload;
  const formats = availableClipboardFormats();
  if (mayContainFileClipboard(formats) || mayContainImageClipboard(formats)) return null;
  return { type: 'text', text: clipboard.readText() };
}

function availableClipboardFormats() {
  try {
    return clipboard.availableFormats().map((format) => String(format || ''));
  } catch {
    return [];
  }
}

function mayContainFileClipboard(formats = availableClipboardFormats()) {
  return formats.some((format) => /file|drop|shell|filename|FileNameW|FileName|FileDrop/i.test(format));
}

function mayContainImageClipboard(formats = availableClipboardFormats()) {
  return formats.some((format) => /^image\//i.test(format) || /png|bitmap|dib|image/i.test(format));
}

function parseFileClipboardSnapshotOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  if (!lines.length || lines.some((line) => line.startsWith('__CHANGED__='))) return null;
  const seqLine = lines.find((line) => line.startsWith('__SEQ__='));
  const sequence = seqLine ? Number(seqLine.split('=')[1] || 0) : 0;
  const effectLine = lines.find((line) => line.startsWith('__DROPEFFECT__='));
  const dropEffect = effectLine ? Number(effectLine.split('=')[1] || 0) : 0;
  const files = lines
    .filter((line) => line.startsWith('__PATH64__='))
    .map((line) => {
      try {
        return Buffer.from(line.slice('__PATH64__='.length), 'base64').toString('utf8');
      } catch {
        return '';
      }
    })
    .filter(Boolean);
  const textLine = lines.find((line) => line.startsWith('__TEXT64__='));
  const text = textLine ? Buffer.from(textLine.slice('__TEXT64__='.length), 'base64').toString('utf8').trim() : '';
  return files.length ? { type: 'files', files, text, action: (dropEffect & 2) ? 'cut' : 'copy', sequence } : null;
}

function readFileClipboardPayload() {
  if (Date.now() < suppressFileClipboardUntil) return Promise.resolve(null);
  return new Promise((resolve) => {
    const helper = clipboardHelperPath();
    if (process.platform === 'win32' && fs.existsSync(helper)) {
      execFile(helper, ['read-files'], {
        windowsHide: true,
        timeout: 12000,
        maxBuffer: 6 * 1024 * 1024,
      }, (error, stdout) => {
        if (!error) {
          const payload = parseFileClipboardSnapshotOutput(stdout);
          if (payload) {
            resolve(payload);
            return;
          }
        }
        resolve(null);
      });
      return;
    }
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianClipboardSeq { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
      '$seqStart = [XuanNianClipboardSeq]::GetClipboardSequenceNumber()',
      '$data = [System.Windows.Forms.Clipboard]::GetDataObject()',
      '$dropEffect = 0',
      'if ($data) {',
      '  $effect = $data.GetData("Preferred DropEffect")',
      '  if ($effect -is [System.IO.MemoryStream]) { $bytes = $effect.ToArray(); if ($bytes.Length -ge 4) { $dropEffect = [BitConverter]::ToInt32($bytes, 0) } }',
      '  elseif ($effect -is [byte[]] -and $effect.Length -ge 4) { $dropEffect = [BitConverter]::ToInt32($effect, 0) }',
      '  elseif ($effect -is [int]) { $dropEffect = $effect }',
      '}',
      '[Console]::Out.WriteLine("__DROPEFFECT__=" + $dropEffect)',
      '$allPaths = New-Object System.Collections.Generic.List[string]',
      '$hasFileDrop = $false',
      '$files = [System.Windows.Forms.Clipboard]::GetFileDropList()',
      'if ($files -and $files.Count -gt 0) {',
      '  $hasFileDrop = $true',
      '  $files | ForEach-Object { if ($_ -and (Test-Path -LiteralPath ([string]$_))) { $allPaths.Add([System.IO.Path]::GetFullPath([string]$_)) } }',
      '}',
      'if ($data -and -not $hasFileDrop) {',
      '  foreach ($fmt in @("FileNameW","FileName")) {',
      '    try {',
      '      $value = $data.GetData($fmt)',
      '      if ($value -is [System.Array]) { foreach ($p in $value) { if ($p -and (Test-Path -LiteralPath ([string]$p))) { $allPaths.Add([System.IO.Path]::GetFullPath([string]$p)) } } }',
      '      elseif ($value -and (Test-Path -LiteralPath ([string]$value))) { $allPaths.Add([System.IO.Path]::GetFullPath([string]$value)) }',
      '    } catch {}',
      '  }',
      '}',
      'if ($allPaths.Count -gt 0) {',
      '  $allPaths | Select-Object -Unique | ForEach-Object { [Console]::Out.WriteLine("__PATH64__=" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$_))) }',
      '}',
      'if ([System.Windows.Forms.Clipboard]::ContainsText()) {',
      '  $text = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText)',
      '  if (-not [string]::IsNullOrWhiteSpace($text)) { [Console]::Out.WriteLine("__TEXT64__=" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text))) }',
      '}',
      '$seqEnd = [XuanNianClipboardSeq]::GetClipboardSequenceNumber()',
      'if ($seqStart -ne $seqEnd) { [Console]::Out.WriteLine("__CHANGED__=1"); exit 0 }',
      '[Console]::Out.WriteLine("__SEQ__=" + $seqEnd)',
    ].join('\n');
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (!error && stdout.trim()) {
        const payload = parseFileClipboardSnapshotOutput(stdout);
        if (payload) {
          resolve(payload);
          return;
        }
      }
      resolve(null);
    });
  });
}

function uniqueExistingFiles(files = []) {
  const seen = new Set();
  const result = [];
  for (const filePath of normalizeExistingFilePaths(files)) {
    const key = filePath.toLocaleLowerCase('en-US');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(filePath);
  }
  return result;
}

async function readClipboardPayload() {
  const formats = availableClipboardFormats();
  const mayHaveFiles = mayContainFileClipboard(formats);
  const mayHaveImages = mayContainImageClipboard(formats);
  const filePayload = mayHaveFiles ? await readFileClipboardPayload() : null;
  const richPayload = readRichHtmlClipboardPayload();
  const needsImagePayload = !filePayload?.files?.length && mayHaveImages;
  const imagePayload = needsImagePayload ? await readSystemImageClipboardPayload() : null;
  const text = String(
    filePayload?.text ||
    richPayload?.text ||
    imagePayload?.text ||
    clipboardTextForComposite() ||
    ''
  ).trim();
  const mergedFiles = uniqueExistingFiles([
    ...(filePayload?.files || []),
    ...(richPayload?.files || []),
  ]);
  if (mergedFiles.length) {
    return {
      type: 'files',
      files: mergedFiles,
      text,
      action: filePayload?.action || richPayload?.action || 'copy',
      sequence: filePayload?.sequence || imagePayload?.sequence || 0,
      composite: !!text,
    };
  }
  if (imagePayload) return { ...imagePayload, text };
  return readFastClipboardPayload();
}

function clipboardRecordFromPayload(payload) {
  if (payload?.type === 'files' && payload.files?.length) {
    const files = normalizeExistingFilePaths(payload.files);
    if (!files.length) return null;
    const first = files[0];
    const text = String(payload.text || '').trim();
    const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
    if (files.every(isImageFile)) {
      const cachedFiles = files.map((filePath) => cacheImageFile(filePath) || filePath);
      const imageHashes = cachedFiles.map(imageHashFromFile).filter(Boolean);
      const imageHash = imageHashes.length ? imageHashes.join('|') : '';
      return {
        type: 'image',
        content: text || '\u56fe\u7247\u5185\u5bb9',
        preview: filePreviewUrl(cachedFiles[0] || first),
        files: cachedFiles,
        originalFiles: files,
        fileBacked: false,
        cachedImage: true,
        imageHash,
        clipboardAction: payload.action || 'copy',
        clipboardDigest: `image-file:${payload.action || 'copy'}:${files.join('|')}:${imageHash || ''}${textDigestPart}`,
        sizeText: files.length > 1 ? `${files.length} \u4e2a\u56fe\u7247\u6587\u4ef6` : '',
      };
    }
    const storedFiles = files.map((filePath) => (isImageFile(filePath) ? (cacheImageFile(filePath) || filePath) : filePath));
    return {
      type: 'file',
      content: text || storedFiles[0] || first,
      files: storedFiles,
      originalFiles: files,
      fileBacked: true,
      clipboardAction: payload.action || 'copy',
      clipboardDigest: `file:${payload.action || 'copy'}:${files.join('|')}${textDigestPart}`,
      sizeText: files.length > 1 ? `${files.length} \u4e2a\u6587\u4ef6` : '',
    };
  }
  if (payload?.type === 'image' && payload.dataUrl) {
    const text = String(payload.text || '').trim();
    const raw = String(payload.dataUrl).split(',')[1] || '';
    const buffer = raw ? Buffer.from(raw, 'base64') : null;
    const imageHash = payload.imageHash || payload.hash || (buffer ? imageHashFromBuffer(buffer) : crypto.createHash('sha256').update(payload.dataUrl).digest('hex'));
    const filePath = buffer ? saveClipboardImageBuffer(buffer, imageHash) : '';
    const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
    return {
      type: 'image',
      content: text || '图片内容',
      preview: filePath ? filePreviewUrl(filePath) : payload.dataUrl,
      files: filePath ? [filePath] : [],
      fileBacked: false,
      cachedImage: !!filePath,
      imageHash,
      clipboardDigest: `image:${imageHash}${textDigestPart}`,
    };
  }
  if (payload?.type === 'image' && payload.buffer) {
    const text = String(payload.text || '').trim();
    const buffer = Buffer.isBuffer(payload.buffer) ? payload.buffer : Buffer.from(payload.buffer);
    const imageHash = payload.imageHash || payload.hash || imageHashFromBuffer(buffer);
    const filePath = saveClipboardImageBuffer(buffer, imageHash);
    const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
    return {
      type: 'image',
      content: text || '图片内容',
      preview: filePreviewUrl(filePath),
      files: [filePath],
      fileBacked: false,
      cachedImage: true,
      imageHash,
      clipboardDigest: `image:${imageHash}${textDigestPart}`,
    };
  }
  const text = String(payload?.text || clipboard.readText() || '').trim();
  if (!text) return null;
  return {
    type: /^https?:\/\//i.test(text) ? 'link' : 'text',
    content: text,
    clipboardDigest: `text:${crypto.createHash('sha256').update(text).digest('hex')}`,
  };
}

function clipboardDigestFromPayload(payload) {
  if (!payload) return '';
  if (payload?.type === 'files' && payload.files?.length) {
    const files = normalizeExistingFilePaths(payload.files);
    if (!files.length) return '';
    const effect = payload.action || 'copy';
    const images = files.every(isImageFile);
    // Same canonical key as normalizeClipboardRecord for cached image files.
    const imageHash = images ? files.map(imageHashFromFile).filter(Boolean).join('|') : '';
    if (imageHash) return 'image:' + imageHash;
    const text = String(payload.text || '').trim();
    const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
    return `${images ? 'image-file' : 'file'}:${effect}:${files.join('|')}${images ? ':' : ''}${textDigestPart}`;
  }
  if (payload?.type === 'image') {
    const hash = payload.imageHash || payload.hash || (payload.buffer ? imageHashFromBuffer(Buffer.isBuffer(payload.buffer) ? payload.buffer : Buffer.from(payload.buffer)) : '');
    const text = String(payload.text || '').trim();
    const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
    if (hash) return `image:${hash}${textDigestPart}`;
    if (payload.dataUrl) return `image:${crypto.createHash('sha256').update(String(payload.dataUrl)).digest('hex')}${textDigestPart}`;
    return '';
  }
  return textDigestForContent(payload.text);
}

function seedClipboardDigest(payload) {
  const digest = clipboardDigestFromPayload(payload);
  if (!digest) return;
  lastClipboardDigest = digest;
  rememberDigest(digest);
  if (payload.sequence) {
    lastCapturedClipboardSequence = Number(payload.sequence);
    rememberClipboardSequence(lastCapturedClipboardSequence);
  }
}

function sendDataChanged(data) {
  broadcastDataRefresh(data, { recordsOnly: true });
}

function hasMojibake(value) {
  return /[\u00c3\u00c2\u00e2\u00a5\u00ba\u00bb]/.test(String(value || ''));
}

function normalizeClipboardRecord(record) {
  if (!record) return record;
  if (record.type === 'image') {
    const isScreenshot = record.sizeText === '\u622a\u56fe' || (record.files || []).some((filePath) => /screenshots/i.test(String(filePath)));
    let sizeText = record.sizeText || '';
    if (hasMojibake(sizeText)) {
      sizeText = isScreenshot ? '\u622a\u56fe' : ((record.files || []).length > 1 ? `${record.files.length} \u4e2a\u56fe\u7247\u6587\u4ef6` : '');
    }
    let imageHash = record.imageHash || '';
    if (!imageHash && /^data:image\//i.test(String(record.preview || ''))) {
      try {
        imageHash = imageHashFromBuffer(Buffer.from(String(record.preview).split(',')[1] || '', 'base64'));
      } catch {}
    }
    let preview = record.preview;
    let files = Array.isArray(record.files) ? record.files : [];
    if (/^data:image\//i.test(String(record.preview || ''))) {
      try {
        const buffer = Buffer.from(String(record.preview).split(',')[1] || '', 'base64');
        const hash = imageHash || imageHashFromBuffer(buffer);
        const filePath = saveClipboardImageBuffer(buffer, hash);
        preview = filePreviewUrl(filePath);
        files = [filePath];
        imageHash = hash;
      } catch {}
    }
    if (!imageHash && (record.files || []).length === 1 && isImageFile(record.files[0])) {
      try {
        const stat = fs.statSync(record.files[0]);
        if (stat.size <= 2 * 1024 * 1024) imageHash = imageHashFromFile(record.files[0]);
      } catch {}
    }
    const clipboardDigest = imageHash && !record.fileBacked && (!record.clipboardDigest || record.clipboardDigest.startsWith('image-file:'))
      ? `image:${imageHash}`
      : record.clipboardDigest;
    const content = String(record.content || '').trim();
    const normalizedContent = content && !hasMojibake(content) ? content : '\u56fe\u7247\u5185\u5bb9';
    return { ...record, content: normalizedContent, preview, files, sizeText, imageHash, clipboardDigest, cachedImage: record.cachedImage || (!record.fileBacked && files.length > 0) };
  }
  if (record.type === 'file' && hasMojibake(record.sizeText)) {
    return { ...record, sizeText: (record.files || []).length > 1 ? `${record.files.length} \u4e2a\u6587\u4ef6` : '' };
  }
  return record;
}

function trimMapSize(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function rememberDigest(digest) {
  if (!digest) return;
  const now = Date.now();
  recentClipboardDigests.set(digest, now);
  for (const [key, ts] of recentClipboardDigests) {
    if (now - ts > 60000) recentClipboardDigests.delete(key);
  }
  trimMapSize(recentClipboardDigests, RECENT_CACHE_LIMIT);
}

function pruneRecentClipboardSequences(now = Date.now()) {
  for (const [key, expiresAt] of recentClipboardSequences) {
    if (expiresAt <= now) recentClipboardSequences.delete(key);
  }
}

function rememberClipboardSequence(sequence, ttl = 60000) {
  const value = Number(sequence) || 0;
  if (!value) return;
  pruneRecentClipboardSequences();
  recentClipboardSequences.set(value, Date.now() + ttl);
  trimMapSize(recentClipboardSequences, RECENT_CACHE_LIMIT);
}

function hasRecentClipboardSequence(sequence) {
  const value = Number(sequence) || 0;
  if (!value) return false;
  pruneRecentClipboardSequences();
  return recentClipboardSequences.has(value);
}

function claimClipboardSequence(sequence) {
  const value = Number(sequence) || 0;
  if (!value) return 0;
  if (
    pendingClipboardSequences.has(value) ||
    hasRecentClipboardSequence(value) ||
    value === lastCapturedClipboardSequence ||
    isSelfClipboardSequence(value)
  ) {
    return 0;
  }
  pendingClipboardSequences.add(value);
  return value;
}

function rememberSelfClipboardDigest(digest, ttl = 1500) {
  if (!digest) return;
  selfClipboardDigests.set(digest, Date.now() + ttl);
  trimMapSize(selfClipboardDigests, SELF_CACHE_LIMIT);
  rememberDigest(digest);
}

function rememberSelfClipboardSequence(sequence, ttl = 30000) {
  const value = Number(sequence) || 0;
  if (!value) return;
  selfClipboardSequences.set(value, Date.now() + ttl);
  trimMapSize(selfClipboardSequences, SELF_CACHE_LIMIT);
}

function textDigestForContent(value = '') {
  const text = String(value || '').trim();
  return text ? `text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
}

function rememberCompositeTextSuppression(text, ttl = 30000) {
  const digest = textDigestForContent(text);
  if (!digest) return;
  const now = Date.now();
  compositeTextSuppressions.set(digest, now + ttl);
  for (const [key, expiresAt] of compositeTextSuppressions) {
    if (expiresAt <= now) compositeTextSuppressions.delete(key);
  }
  trimMapSize(compositeTextSuppressions, SELF_CACHE_LIMIT);
}

function isCompositeTextSuppressed(text) {
  if (!compositeTextSuppressions.size) return false;
  const digest = textDigestForContent(text);
  if (!digest) return false;
  const now = Date.now();
  for (const [key, expiresAt] of compositeTextSuppressions) {
    if (expiresAt <= now) compositeTextSuppressions.delete(key);
  }
  return (compositeTextSuppressions.get(digest) || 0) > now;
}

function isSelfClipboardSequence(sequence) {
  const value = Number(sequence) || 0;
  if (!value) return false;
  const now = Date.now();
  for (const [key, expiresAt] of selfClipboardSequences) {
    if (expiresAt <= now) selfClipboardSequences.delete(key);
  }
  return (selfClipboardSequences.get(value) || 0) > now;
}

function isSelfClipboardDigest(digest) {
  if (!digest) return false;
  const now = Date.now();
  for (const [key, expiresAt] of selfClipboardDigests) {
    if (expiresAt <= now) selfClipboardDigests.delete(key);
  }
  return (selfClipboardDigests.get(digest) || 0) > now;
}

async function captureClipboardToData(payload = null, options = {}) {
  const trustedNativePayload = options.trustedNativePayload === true;
  let claimedSequence = 0;
  const initialSequence = Number(payload?.sequence) || (!payload ? await readClipboardSequence().catch(() => 0) : 0);
  if (initialSequence) {
    if (isSelfClipboardSequence(initialSequence)) return false;
    if (!trustedNativePayload) {
      claimedSequence = claimClipboardSequence(initialSequence);
      if (!claimedSequence) return false;
    }
  }
  try {
    payload = payload || await readClipboardPayload();
    const sequence = Number(payload?.sequence) || initialSequence || 0;
    if (sequence && isSelfClipboardSequence(sequence)) return false;
    if (sequence && !trustedNativePayload && sequence !== claimedSequence) {
      if (claimedSequence) pendingClipboardSequences.delete(claimedSequence);
      claimedSequence = claimClipboardSequence(sequence);
      if (!claimedSequence) return false;
    }
    const record = normalizeClipboardRecord(clipboardRecordFromPayload(payload));
    if (!record) return false;
    if ((record.type === 'text' || record.type === 'link') && isCompositeTextSuppressed(record.content)) {
      return false;
    }
    if (Array.isArray(record.files) && record.files.length && String(record.content || '').trim()) {
      rememberCompositeTextSuppression(record.content);
    }
    const baseDigest = record.clipboardDigest || `${record.type}:${record.files?.join('|') || record.preview || record.content}`;
    const digest = sequence ? `${baseDigest}:seq:${sequence}` : baseDigest;
    if (sequence && !trustedNativePayload && (hasRecentClipboardSequence(sequence) || sequence === lastCapturedClipboardSequence || isSelfClipboardSequence(sequence))) {
      return false;
    }
    if (isSelfClipboardDigest(baseDigest) || isSelfClipboardDigest(digest)) return false;
    // The native event includes a sequence, while the polling backstop
    // only knows the content. A real new sequence still counts as a copy.
    if (!sequence && baseDigest === lastClipboardDigest.replace(/:seq:\d+$/i, '')) return false;
    const data = loadMutableData();
    lastClipboardDigest = digest;
    if (sequence) {
      lastCapturedClipboardSequence = sequence;
      rememberClipboardSequence(sequence);
    }
    rememberDigest(digest);
    moveExistingClipboardRecordToTop(data, record, digest);
    const saved = saveRecordsData(data);
    sendDataChanged(saved);
    return true;
  } finally {
    if (claimedSequence) pendingClipboardSequences.delete(claimedSequence);
  }
}

function handleNativeClipboardSnapshot(line) {
  const parts = String(line || '').trim().split('\t');
  if (parts[0] === 'READY') {
    lastCapturedClipboardSequence = Number(parts[1]) || 0;
    rememberClipboardSequence(lastCapturedClipboardSequence);
    return;
  }
  const sequence = Number(parts[0]) || 0;
  const kind = parts[1] || '';
  const dropEffect = Number(parts[2]) || 0;
  const textPart = parts.find((value) => String(value || '').startsWith('__TEXT64__='));
  const compositeText = textPart
    ? Buffer.from(String(textPart).slice('__TEXT64__='.length), 'base64').toString('utf8').trim()
    : '';
  if (
    !sequence ||
    sequence === lastCapturedClipboardSequence ||
    pendingClipboardSequences.has(sequence) ||
    hasRecentClipboardSequence(sequence) ||
    isSelfClipboardSequence(sequence)
  ) return;

  const nativeFilePayload = kind === 'files' ? (() => {
    const files = normalizeExistingFilePaths(parts.slice(3).filter((value) => !String(value || '').startsWith('__TEXT64__=')).map((value) => {
      try {
        return Buffer.from(value, 'base64').toString('utf8');
      } catch {
        return '';
      }
    }));
    return files.length ? {
      type: 'files',
      files,
      text: compositeText,
      action: (dropEffect & 2) ? 'cut' : 'copy',
      sequence,
    } : null;
  })() : null;

  if (nativeFilePayload) {
    captureClipboardToData(nativeFilePayload, { trustedNativePayload: true }).catch(() => {});
    return;
  }

  readClipboardPayload()
    .then((payload) => {
      if (!payload) return;
      const merged = {
        ...payload,
        sequence: Number(payload.sequence) || sequence,
        text: String(payload.text || compositeText || '').trim(),
        action: payload.action || 'copy',
      };
      captureClipboardToData(merged).catch(() => {});
    })
    .catch(() => {});
  return;
}

function startNativeClipboardWatcher() {
  if (process.platform !== 'win32') return false;
  const helper = clipboardHelperPath();
  runtimeLog(`startNativeClipboardWatcher helper=${helper} exists=${fs.existsSync(helper)}`);
  if (!fs.existsSync(helper)) return false;

  let child;
  try {
    child = spawn(helper, ['watch'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    runtimeLog(`clipboard helper spawn failed: ${error?.message || error}`);
    return false;
  }
  clipboardWatcherProcess = child;
  clipboardWatcherBuffer = '';
  child.stdout.setEncoding('utf8');
  clipboardHelperRetryCount = 0;
  child.stdout.on('data', (chunk) => {
    clipboardWatcherBuffer += chunk;
    const lines = clipboardWatcherBuffer.split(/\r?\n/);
    clipboardWatcherBuffer = lines.pop() || '';
    for (const line of lines) handleNativeClipboardSnapshot(line);
  });
  child.on('exit', () => {
    runtimeLog('clipboard helper exited');
    if (clipboardWatcherProcess !== child) return;
    clipboardWatcherProcess = null;
    if (!isQuitting) setTimeout(() => startClipboardWatcher(), 800);
  });
  child.on('error', (error) => {
    runtimeLog(`clipboard helper error: ${error?.message || error}`);
    if (clipboardWatcherProcess === child) clipboardWatcherProcess = null;
    if (!isQuitting && !clipboardTimer) startClipboardPollingTimers();
  });
  runtimeLog(`clipboard helper spawned pid=${child.pid || 0}`);
  return true;
}

function startClipboardWatcher() {
  stopClipboardWatcher();
  if (startNativeClipboardWatcher()) {
    // READY covers sequence-bearing snapshots. Seed the plain text / HTML
    // backstop too, without inserting the clipboard left over at launch.
    try { seedClipboardDigest(readFastClipboardPayload()); } catch {}
    setTimeout(() => {
      if (clipboardWatcherProcess && !isQuitting) startClipboardPollingTimers({ nativeBackstop: true });
    }, 500);
    return;
  }
  const helperExists = process.platform === 'win32' && fs.existsSync(clipboardHelperPath());
  if (!helperExists && process.platform === 'win32' && app.isPackaged && clipboardHelperRetryCount < 12) {
    clipboardHelperRetryCount += 1;
    runtimeLog(`clipboard helper missing, retry=${clipboardHelperRetryCount}`);
    setTimeout(() => startClipboardWatcher(), 500);
    return;
  }
  runtimeLog('using fallback clipboard polling');
  readClipboardPayload()
    .then(seedClipboardDigest)
    .catch(() => {})
    .finally(() => {
      startClipboardPollingTimers();
    });
}

function pollFileClipboard() {
  if (fileClipboardReadInFlight) return;
  const formats = availableClipboardFormats();
  if (!mayContainFileClipboard(formats)) return;
  fileClipboardReadInFlight = true;
  readFileClipboardPayload()
    .then((payload) => payload && captureClipboardToData(payload))
    .catch(() => {})
    .finally(() => { fileClipboardReadInFlight = false; });
}

function pollImageClipboard() {
  if (imageClipboardReadInFlight) return;
  imageClipboardReadInFlight = true;
  Promise.resolve()
    .then(() => {
    const formats = availableClipboardFormats();
    imageClipboardPollCount = (imageClipboardPollCount + 1) % 10;
    if (mayContainFileClipboard(formats)) return null;
    if (!mayContainImageClipboard(formats) && imageClipboardPollCount !== 0) return null;
    return readSystemImageClipboardPayload().then((payload) => payload && captureClipboardToData(payload));
    })
    .catch(() => {})
    .finally(() => { imageClipboardReadInFlight = false; });
}

function selectInspirationFiles(ownerWindow) {
  return dialog.showOpenDialog(ownerWindow || mainWindow, {
    title: '选择要加入灵感的图片或文件',
    properties: ['openFile', 'multiSelections'],
  }).then((result) => result.canceled ? [] : result.filePaths.map((filePath) => {
    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).slice(1).toLowerCase();
    return {
      kind: attachmentKindFromPath(filePath),
      name: path.basename(filePath),
      path: filePath,
      ext,
      size: stat.size,
    };
  }));
}

function triggerWechatScreenshot() {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '[System.Windows.Forms.SendKeys]::SendWait("%a")',
  ].join('; ');
  execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true }, () => {});
}

function isWechatRunning() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', 'Get-Process -Name WeChat -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty ProcessName'], { windowsHide: true }, (_error, stdout) => {
      resolve(stdout.trim().length > 0);
    });
  });
}

function warmUpScreenCapturer() {
  if (screenCapturerWarmup) return screenCapturerWarmup;
  screenCapturerWarmup = getScreenCapture({ skipWarmupCache: true }).then((image) => {
    if (image && !image.isEmpty()) screenCapturerWarmupImage = { image, at: Date.now() };
    return image;
  }).catch(() => null).finally(() => {
    setTimeout(() => {
      screenCapturerWarmup = null;
    }, 500);
  });
  return screenCapturerWarmup;
}

async function getScreenCapture(options = {}) {
  const now = Date.now();
  if (!options.skipWarmupCache && screenCapturerWarmupImage && now - screenCapturerWarmupImage.at < 1200) {
    return screenCapturerWarmupImage.image;
  }
  const primary = screen.getPrimaryDisplay();
  const width = Math.round(primary.bounds.width * (primary.scaleFactor || 1));
  const height = Math.round(primary.bounds.height * (primary.scaleFactor || 1));
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height },
  });
  const source = sources.find((item) => String(item.display_id || '') === String(primary.id)) || sources[0];
  if (!source || source.thumbnail.isEmpty()) return null;
  return source.thumbnail;
}

async function captureScreenFallback() {
  const image = await getScreenCapture();
  if (!image) return null;
  const folder = path.join(app.getPath('userData'), 'screenshots');
  fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, `screenshot-${Date.now()}.png`);
  fs.writeFileSync(filePath, image.toPNG());
  return { kind: 'image', name: path.basename(filePath), path: filePath };
}

function addClipboardRecord(record) {
  record = normalizeClipboardRecord(record);
  const data = loadMutableData();
  const digest = record.clipboardDigest || `${record.type}:${record.preview || record.content || Date.now()}`;
  const exists = data.records.some((item) => (
    item.clipboardDigest === digest ||
    (record.type === 'image' && record.imageHash && item.imageHash === record.imageHash) ||
    (record.type === 'image' && record.imageHash && item.clipboardDigest === `image:${record.imageHash}`) ||
    (record.preview && item.preview === record.preview)
  ));
  lastClipboardDigest = digest;
  rememberDigest(digest);
  if (!exists) {
    data.records = [{
      id: `rec_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
      createdAt: Date.now(),
      ...withRecordRetention(record, data.settings),
      clipboardDigest: digest,
    }, ...data.records];
    const saved = saveRecordsData(data);
    sendDataChanged(saved);
  }
  return data.records;
}

function createOrdinaryStickyFromScreenshot(result, imageDigest = '') {
  if (!result?.path || !fs.existsSync(result.path)) return null;
  const data = loadData({ clone: false });
  const projectId = '';
  const note = {
    id: `sticky_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    projectId,
    order: Math.max(0, ...data.stickyNotes.filter((item) => item.projectId === projectId).map((item) => Number(item.order || 0))) + 1,
    title: '截图便签',
    content: '',
    attachments: [{
      kind: 'image',
      name: path.basename(result.path),
      path: result.path,
      ext: 'png',
    }],
    sourceRecordDigest: imageDigest,
    ordinary: true,
  };
  const saved = saveData({ ...data, stickyProjects: [], stickyNotes: [note, ...data.stickyNotes] },
    { skipLocalizeAssets: true, clone: false });
  broadcastDataRefresh(saved, { notifySticky: false });
  showStickyNoteWindow({ noteId: note.id, source: 'sticky' });
  return note;
}

async function captureScreenshotToClipboard(options = {}, ownerWindow = null) {
  const target = options.hideWindow ? (ownerWindow || mainWindow) : null;
  const shouldRestore = target && !target.isDestroyed() && target.isVisible();
  const previousOpacity = shouldRestore && typeof target.getOpacity === 'function' ? target.getOpacity() : 1;
  if (shouldRestore) {
    screenCapturerWarmupImage = null;
    target.setOpacity(0);
    await new Promise((resolve) => setTimeout(resolve, 28));
  }
  try {
    const result = await captureScreenSelection();
    if (!result?.path) return result;
    const image = nativeImage.createFromPath(result.path);
    const png = image.isEmpty() ? null : image.toPNG();
    const imageHash = png ? imageHashFromBuffer(png) : '';
    const imageDigest = imageHash ? `image:${imageHash}` : `screenshot:${result.path}`;
    if (!image.isEmpty()) {
      suppressImageClipboardUntil = Date.now() + SELF_IMAGE_SUPPRESS_MS;
      clipboard.writeImage(image);
      lastClipboardDigest = imageDigest;
      rememberSelfClipboardDigest(imageDigest, SELF_IMAGE_SUPPRESS_MS);
      rememberDigest(imageDigest);
      rememberDigest(`image:${crypto.createHash('sha256').update(png.toString('base64')).digest('hex')}`);
    }
    const preview = filePreviewUrl(result.path);
    addClipboardRecord({
      type: 'image',
      content: '\u56fe\u7247\u5185\u5bb9',
      preview,
      files: [result.path],
      imageHash,
      sizeText: '\u622a\u56fe',
      clipboardDigest: imageDigest,
    });
    if (result.pin) createOrdinaryStickyFromScreenshot(result, imageDigest);
    return { ...result, preview };
  } finally {
    if (shouldRestore) {
      target.setOpacity(previousOpacity || 1);
      target.focus();
    }
    setTimeout(() => warmUpScreenCapturer(), 800);
  }
}

async function captureScreenSelection() {
  const display = screen.getPrimaryDisplay();
  const bounds = display.bounds;
  const imagePromise = getScreenCapture();

  return new Promise((resolve) => {
    let settled = false;
    let loaded = false;
    let initPayload = null;
    let image = null;
    let size = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      ipcMain.removeHandler('screenshot-selector:ready');
      ipcMain.removeHandler('screenshot-selector:done');
      if (screenshotWindow && !screenshotWindow.isDestroyed()) screenshotWindow.close();
      screenshotWindow = null;
      resolve(result);
    };
    const trySendInit = () => {
      if (!loaded || !initPayload || settled || !screenshotWindow || screenshotWindow.isDestroyed()) return;
      screenshotWindow.webContents.send('screenshot-selector:init', initPayload);
    };

    imagePromise.then((captured) => {
      if (!captured || captured.isEmpty()) {
        finish(null);
        return;
      }
      image = captured;
      size = image.getSize();
      const previewScale = Math.min(1, 1024 / size.width, 640 / size.height);
      const previewImage = previewScale < 1
        ? image.resize({ width: Math.round(size.width * previewScale), height: Math.round(size.height * previewScale), quality: 'good' })
        : image;
      initPayload = {
        dataUrl: `data:image/jpeg;base64,${previewImage.toJPEG(48).toString('base64')}`,
        width: size.width,
        height: size.height,
      };
      trySendInit();
    }).catch(() => finish(null));

    screenshotWindow = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      fullscreenable: false,
      skipTaskbar: true,
      transparent: false,
      backgroundColor: '#101010',
      hasShadow: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    screenshotWindow.setMenuBarVisibility(false);
    screenshotWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    screenshotWindow.on('closed', () => finish(null));
    screenshotWindow.webContents.once('did-finish-load', () => {
      loaded = true;
      trySendInit();
    });
    ipcMain.handle('screenshot-selector:ready', () => {
      if (screenshotWindow && !screenshotWindow.isDestroyed() && !screenshotWindow.isVisible()) {
        screenshotWindow.show();
        screenshotWindow.focus();
      }
      return true;
    });
    ipcMain.handle('screenshot-selector:done', async (_event, rect) => {
      if (!rect || rect.canceled) {
        finish(null);
        return null;
      }
      const crop = {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      };
      crop.width = Math.min(crop.width, size.width - crop.x);
      crop.height = Math.min(crop.height, size.height - crop.y);
      const cropped = image.crop(crop);
      const folder = path.join(app.getPath('userData'), 'screenshots');
      fs.mkdirSync(folder, { recursive: true });
      const filePath = path.join(folder, `screenshot-${Date.now()}.png`);
      fs.writeFileSync(filePath, cropped.toPNG());
      const result = { kind: 'image', name: path.basename(filePath), path: filePath, pin: !!rect.pin };
      finish(result);
      return result;
    });
    loadAppHtml(screenshotWindow, 'screenshot-select.html');
  });
}

if (gotSingleInstanceLock) {
app.whenReady().then(async () => {
  runtimeLog(`app ready platform=${process.platform} arch=${process.arch} packaged=${app.isPackaged} appPath=${app.getAppPath()} resources=${process.resourcesPath || ''}`);
  Menu.setApplicationMenu(null);
  if (app.isPackaged && ['darwin', 'win32'].includes(process.platform)) {
    try { applyOpenAtLogin(readOpenAtLogin()); } catch (error) {
      runtimeLog(`login item setup failed: ${error.message}`);
    }
  }
  try {
    if (app.isPackaged) {
      const profile = app.getPath('userData');
      await prepareUpgradeCheckpoint({
        profile,
        vault: path.join(profile, 'upgrade-checkpoints'),
        version: app.getVersion(),
        includeAssets: process.platform !== 'win32' || !!process.env.PORTABLE_EXECUTABLE_FILE,
      });
    }
    protectUserDataOnStartup();
  } catch (error) {
    startupDataProtectionComplete = false;
    runtimeLog('profile preflight failed: ' + error.message);
    dialog.showErrorBox('玄念已暂停启动', '原资料或升级备份未通过校验。请确认存储目录可用、磁盘空间充足，再重新打开玄念。\n' + error.message);
    app.quit();
    return;
  }
  cleanupMediaPreviewCache();
  createWindow();
  createTray();
  scheduleQuickWindowPrewarm(40);
  scheduleStickyDraftPrewarm(80);
  const data = loadData({ clone: false });
  updateUninstallStoragePath(data);
  alwaysOnTop = !!data.settings.alwaysOnTop;
  mainWindow.setAlwaysOnTop(alwaysOnTop);
  registerAppHotkeys(data.settings);
  startClipboardWatcher();
  initializeAutoUpdater();
  setTimeout(() => {
    if (!isQuitting) getFileSearchService().prewarm().catch((error) => runtimeLog(`file search prewarm failed: ${error?.message || error}`));
  }, 1800);
});
}

app.on('before-quit', (event) => {
  runtimeLog('before-quit');
  isQuitting = true;
  if (quitAfterDataFlush || (!dataWriter.hasPending() && !recordsWriter.hasPending())) return;
  event.preventDefault();
  stopClipboardWatcher();
  if (quitFlushInProgress) return;
  quitFlushInProgress = true;
  flushDataWrites(15000)
    .then(() => {
      if (dataWriter.hasPending() || recordsWriter.hasPending()) throw Error('资料仍在保存');
      quitAfterDataFlush = true;
      app.quit();
    })
    .catch(error => {
      runtimeLog('data flush before quit failed: ' + error.message);
      quitFlushInProgress = false;
      isQuitting = false;
      startClipboardWatcher();
      showMainWindow();
      dialog.showErrorBox('玄念暂未退出', '有资料尚未保存，请检查存储目录和磁盘空间后重试。');
    });
});

app.on('will-quit', () => {
  runtimeLog('will-quit');
  localAudioPreview.release();
  if (updateCheckTimer) {
    clearTimeout(updateCheckTimer);
    updateCheckTimer = null;
  }
  globalShortcut.unregisterAll();
  stopKeyboardHotkeyHook();
  stopMouseHotkeyHook();
  stopNativeHotkeyHook();
  stopClipboardWatcher();
  fileSearchService?.shutdown();
  destroyVideoThumbnailWindow();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

ipcMain.on('main:dataReady', (event) => {
  if (event.sender !== mainWindow?.webContents) return;
  mainWindowDataReady = true;
  flushMainWindowRefresh();
});

ipcMain.handle('data:load', (event) => {
  const data = loadData({ clone: false });
  if (!mainWindowDataReady && event?.sender && event.sender === mainWindow?.webContents) {
    mainRecordFeed = createQuickRecordFeed();
    mainRecordFeed.prime(data.records);
    mainNoteFeed = createQuickRecordFeed();
    mainNoteFeed.prime(data.notes);
    pendingMainRefresh = '';
    mainNotesDirty = false;
  }
  return data;
});
ipcMain.handle('quick:snapshot', (event, version, firstPageSize, noteVersion) => {
  if (!isQuickWindowUsable() || quickWindow.webContents !== event.sender) return null;
  const data = loadData({ clone: false });
  const meta = {
    noteProjects: data.noteProjects, stickyProjects: data.stickyProjects, settings: data.settings,
    pinnedIds: pinnedStickyNoteIds(),
    stickyNotes: (data.stickyNotes || []).map(({ id, sourceRecordId }) => ({ id, sourceRecordId })),
  };
  // When an unprepared window is already visible, let users copy the first
  // rows while the rest of the history crosses IPC. Never save this page.
  const limit = Math.min(24, Number(firstPageSize) || 0);
  if (!version && limit > 0 && quickWindow.isVisible() && data.records.length > limit) {
    return { ...meta, initialRecords: data.records.slice(0, limit) };
  }
  const records = quickRecordFeed.read(data.records, Number(version || 0));
  quickWindowRevision = dataRevision;
  quickWindowDataDirty = false;
  quickWindowNeedsSnapshot = false;
  if (!Number.isSafeInteger(noteVersion)) return { ...meta, records, notes: data.notes };
  return { ...meta, records, notePacket: quickNoteFeed.read(data.notes, noteVersion) };
});
ipcMain.handle('sticky:noteContext', (event, id, source) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !stickyWindows.has(win) || (id && stickyNoteWindows.get(id) !== win)) return null;
  const data = loadData({ clone: false });
  const sticky = source === 'sticky';
  return {
    settings: data.settings,
    projects: (sticky ? data.stickyProjects : data.noteProjects).map(({ id, name }) => ({ id, name })),
    note: (sticky ? data.stickyNotes : data.notes).find(item => item.id === id) || null,
  };
});
ipcMain.handle('sticky:draftContext', () => {
  const data = loadData({ clone: false });
  return { settings: data.settings, projects: data.noteProjects.map(({ id, name }) => ({ id, name })) };
});
ipcMain.handle('notes:change', async (event, request) => {
  const current = loadData({ clone: false });
  const { data, id } = changeNote(current, request, localizeAttachment);
  if (data !== current) {
    const changedRecords = data.records !== current.records;
    await saveDataDurable(data, { skipLocalizeAssets: true, clone: false, preserveRecords: !changedRecords });
    // The editing window already receives its updated list. A deletion can
    // also add a clipboard backup, in which case it needs both collections.
    const skipSender = !changedRecords && (request.collection === 'notes' || request.single);
    broadcastDataRefresh(null, {
      excludeSender: skipSender ? event.sender : null,
      notesOnly: !changedRecords && request.collection === 'notes',
    });
  }
  const latest = loadData({ clone: false })[request.collection];
  if (request.single) {
    const item = latest.find(row => row.id === id);
    if (!item) throw Error('便签已被移除，请刷新后重试');
    return item;
  }
  return latest;
});
ipcMain.handle('notes:reorder', async (event, projectId, orderedIds) => {
  const data = loadData({ clone: false });
  if (!Array.isArray(orderedIds) || !orderedIds.length) return data.notes;
  const notes = applyNoteOrder(data.notes, projectId, orderedIds);
  await saveDataDurable({ ...data, notes }, { skipLocalizeAssets: true, clone: false, preserveRecords: true });
  const latest = loadData({ clone: false });
  broadcastDataRefresh(latest, { notesOnly: true, notifySticky: false, excludeSender: event.sender });
  return latest.notes;
});

ipcMain.handle('search:status', (_event, force) => getFileSearchService().getStatus({ force: force === true }));
ipcMain.handle('search:initialize', () => getFileSearchService().initialize());
ipcMain.handle('search:query', (_event, query, options = {}) => getFileSearchService().search(query, options));
ipcMain.handle('search:cancel', () => getFileSearchService().cancel());
ipcMain.handle('media:resolveVideoProvider', (_event, value) => {
  const provider = detectVideoProvider(value);
  if (!provider) return null;
  return {
    id: provider.id,
    label: provider.label,
    portalUrl: provider.portalUrl,
    fallbackUrl: provider.fallbackUrl || '',
    sourceUrl: provider.sourceUrl,
    autoDownloadQuality: provider.autoDownloadQuality || '',
  };
});
ipcMain.handle('media:musicSearchUrl', (_event, keyword) => musicSearchUrl(keyword));
ipcMain.handle('media:getConfig', () => ({
  ...mediaDirectories(),
  downloadHistory: mediaDownloads().history(),
}));
const mediaSnapshot = require('./media-snapshot').createMediaSnapshot();
ipcMain.handle('media:listLocal', async (_event, options = {}) => {
  const directories = mediaDirectories();
  const listOptions = { force: options?.force === true };
  const [verified, favoriteCollections] = await Promise.all([
    mediaDownloads().list(listOptions),
    listMediaCollections(directories.favoritePath, listOptions),
  ]);
  const items = await listMediaFiles(verified, directories.favoritePath, { ...listOptions, reuseVerified: true });
  return {
    ok: true,
    ...directories,
    ...mediaSnapshot(items, verified, listOptions.force ? undefined : options?.knownRevision),
    collections: { downloads: { audio: [], video: [], image: [] }, favorites: favoriteCollections },
  };
});
ipcMain.handle('media:favoriteLocal', async (_event, filePath, collection = '') => {
  const { favoritePath } = mediaDirectories();
  const result = await runMediaFileOperation('favorite media', () => copyMediaToFavorites(filePath, favoritePath, collection));
  if (result.ok) notifyMediaDownloadsChanged({ status: 'favorited', path: result.path });
  return result;
});
ipcMain.handle('media:createCollection', async (_event, location, kind, name) => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const result = await runMediaFileOperation('create media collection', () => createMediaCollection(root, kind, name));
  if (result.ok) invalidateMediaListCache();
  return result;
});
ipcMain.handle('media:renameCollection', async (_event, location, kind, currentName, nextName) => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const result = await runMediaFileOperation('rename media collection', () => renameMediaCollection(root, kind, currentName, nextName));
  if (result.ok) invalidateMediaListCache();
  return result;
});
ipcMain.handle('media:deleteCollection', async (_event, location, kind, name) => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const result = await runMediaFileOperation('delete media collection', () => deleteMediaCollection(root, kind, name));
  if (result.ok) invalidateMediaListCache();
  return result;
});
ipcMain.handle('media:openCollection', async (_event, location, kind, name) => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const collection = sanitizeCollectionName(name);
  if (!collection || collection !== String(name || '').trim()) return { ok: false, reason: '收藏夹名称无效' };
  const target = mediaCollectionDirectory(root, kind, collection);
  if (!target || !isPathInside(target, root)) return { ok: false, reason: '收藏夹路径无效' };
  try {
    const stat = await fs.promises.stat(target);
    if (!stat.isDirectory()) return { ok: false, reason: '收藏夹已不存在' };
    const reason = await shell.openPath(target);
    return reason ? { ok: false, reason } : { ok: true, path: target };
  } catch {
    return { ok: false, reason: '收藏夹已不存在' };
  }
});
ipcMain.handle('media:moveLocal', async (_event, filePath, location, collection = '') => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const result = await runMediaFileOperation('move media file', () => moveMediaToCollection(filePath, root, collection));
  if (result.ok) invalidateMediaListCache();
  return result;
});
function canDeleteLocalMedia(value, location, root) {
  if (!value || !path.isAbsolute(value) || !mediaKindForPath(value)) return false;
  if (location !== 'favorites') return mediaDownloads().isCurrent(value);
  return isPathInside(value, root) && fs.existsSync(value);
}

ipcMain.handle('media:deleteLocal', async (_event, filePath, location) => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const value = String(filePath || '').trim();
  if (!canDeleteLocalMedia(value, location, root)) {
    return { ok: false, reason: '文件已被移动或删除' };
  }
  const result = await runMediaFileOperation('delete media file', async () => {
    await shell.trashItem(value);
    mediaDownloads().forget([value]);
    notifyMediaDownloadsChanged({ status: 'deleted', path: value });
    return { ok: true };
  });
  if (result.ok) invalidateMediaListCache();
  return result;
});
ipcMain.handle('media:deleteLocalBatch', async (_event, filePaths, location) => {
  const directories = mediaDirectories();
  const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
  const uniquePaths = new Map();
  for (const candidate of Array.isArray(filePaths) ? filePaths : []) {
    const value = String(candidate || '').trim();
    if (!value || !path.isAbsolute(value)) continue;
    const resolved = path.resolve(value);
    uniquePaths.set(process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved, resolved);
  }
  if (!uniquePaths.size) return { ok: false, reason: '没有可删除的媒体文件', deletedPaths: [] };
  const result = await runMediaFileOperation('batch delete media files', async () => {
    const deletedPaths = [];
    const skippedPaths = [];
    const failedPaths = [];
    for (const value of uniquePaths.values()) {
      if (!canDeleteLocalMedia(value, location, root)) {
        skippedPaths.push(value);
        continue;
      }
      try {
        await shell.trashItem(value);
        deletedPaths.push(value);
      } catch (error) {
        failedPaths.push(value);
        runtimeLog(`batch delete media file failed ${value}: ${error?.message || error}`);
      }
    }
    if (deletedPaths.length) {
      mediaDownloads().forget(deletedPaths);
      notifyMediaDownloadsChanged({ status: 'batch-deleted', count: deletedPaths.length, paths: deletedPaths });
    }
    return {
      ok: deletedPaths.length > 0,
      reason: deletedPaths.length ? '' : '所选文件已被移动、删除或暂时无法访问',
      deletedPaths,
      skippedPaths,
      failedPaths,
    };
  });
  if (result.ok) invalidateMediaListCache();
  return result;
});
async function removeMediaTasks(ids, recordOnly) {
  return runMediaFileOperation('remove completed media downloads', async () => {
    const result = await mediaDownloads().removeCompleted(ids, recordOnly === true, file => shell.trashItem(file));
    if (result.ok) notifyMediaDownloadsChanged({
      status: 'history-removed', ids: result.removedIds, paths: result.deletedPaths,
    });
    return result;
  });
}

ipcMain.handle('media:deleteDownloadHistoryItem', (_event, taskId, recordOnly = false) =>
  removeMediaTasks([taskId], recordOnly));
ipcMain.handle('media:deleteDownloadHistoryBatch', (_event, taskIds, recordOnly = false) =>
  removeMediaTasks(taskIds, recordOnly));

async function isVerifiedMediaFile(filePath, taskId, location) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !mediaKindForPath(filePath)) return false;
  if (taskId) return typeof taskId === 'string' && mediaDownloads().isCurrent(filePath, taskId);
  if (location !== 'favorites') return false;
  const root = mediaDirectories().favoritePath;
  if (!isPathInside(filePath, root)) return false;
  try {
    const [stat, file, directory] = await Promise.all([
      fs.promises.lstat(filePath), fs.promises.realpath(filePath), fs.promises.realpath(root),
    ]);
    return stat.isFile() && isPathInside(file, directory);
  } catch { return false; }
}

ipcMain.handle('media:fileAction', async (event, action, filePath, taskId, location) => {
  if (event.sender !== mainWindow?.webContents || !['copy', 'cut', 'play', 'reveal', 'audio-preview', 'release-preview'].includes(action)) {
    return { ok: false, reason: '不支持此操作' };
  }
  if (action === 'release-preview') {
    localAudioPreview.release();
    return { ok: true };
  }
  return runMediaFileOperation('local media action', async () => {
    if (!await isVerifiedMediaFile(filePath, taskId, location)) {
      return { ok: false, reason: '原文件已移动、删除或被替换，请刷新列表' };
    }
    if (action === 'play' || action === 'audio-preview') {
      if (mediaKindForPath(filePath) !== 'audio' || isLyricsPath(filePath)) return { ok: false, reason: '请选择音频文件' };
      if (action === 'audio-preview') {
        return localAudioPreview.prepare(filePath, process.env.SHENSI_FFMPEG_PATH, app.getPath('temp'));
      }
      return { ok: true, url: pathToFileURL(filePath).href };
    }
    if (action === 'reveal') {
      shell.showItemInFolder(filePath);
      return { ok: true };
    }
    const copied = await copyFileToClipboard(filePath, action);
    if (!copied) return { ok: false, reason: '写入剪贴板失败，请重试' };
    const macMove = process.platform === 'darwin' && action === 'cut';
    return { ok: true, message: macMove ? '已复制文件，在访达中按 ⌥⌘V 移动到目标文件夹'
      : action === 'cut' ? '已剪切文件，请在目标文件夹粘贴' : '已复制文件' };
  });
});
ipcMain.handle('media:clearDownloadHistory', () => {
  const result = clearCompletedMediaDownloadHistory();
  if (result.ok) notifyMediaDownloadsChanged({ status: 'history-cleared', count: result.cleared });
  return result;
});
ipcMain.handle('media:setDownloadTaskPaused', (_event, taskId, shouldPause = true) => {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, reason: '下载任务不存在' };
  const handle = activeMediaDownloadItems.get(id);
  if (!handle) return { ok: false, reason: '下载任务已结束或无法控制' };
  const paused = !!shouldPause;
  const ok = paused ? handle.pause?.() : handle.resume?.();
  return ok
    ? { ok: true, paused: paused ? !!handle.isPaused?.() : false }
    : { ok: false, reason: paused ? '当前下载暂时无法暂停' : '当前下载暂时无法继续' };
});
ipcMain.handle('media:cancelDownloadTask', (_event, taskId) => {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, reason: '下载任务不存在' };
  const queued = musicDownloadQueue.remove(id);
  if (queued) {
    notifyMediaDownloadProgress(mediaPortalPendingTask(queued, 'cancelled'));
    return { ok: true, cancelled: true };
  }
  if (musicDownloadQueue.isPreparing(id)) return { ok: false, reason: '此项已开始准备下载' };
  const handle = activeMediaDownloadItems.get(id);
  if (handle) {
    dismissedMediaDownloadTaskIds.add(id);
    try { handle.cancel?.(); } catch {}
  }
  return { ok: true, cancelled: !!handle };
});
ipcMain.handle('media:openPortal', (_event, url, downloadTarget = 'download', sourceText = '', autoSubmit = false, collection = '', qualityPreference = '', automationMode = '', originalSourceText = '') => (
  openForegroundMediaPortal(url, downloadTarget, sourceText, autoSubmit, collection, qualityPreference, automationMode, originalSourceText)
));
ipcMain.handle('media:resetPortal', (_event, kind = '') => resetMediaPortalAutomation(kind));
ipcMain.handle('media:bilibiliSessionStatus', () => bilibiliSessionStatus(mediaPortalView?.webContents));
ipcMain.handle('media:downloadParsedVideo', (_event, downloadTarget = 'download', collection = '', selection = 0) => {
  runtimeLog(`media:downloadParsedVideo invoked target=${downloadTarget === 'favorite' ? 'favorite' : 'download'} selection=${String(selection).slice(0, 32)}`);
  return downloadParsedMediaVideo(downloadTarget, collection, selection);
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
ipcMain.on('media:browserBounds', (event, bounds = {}, visible = false, mode = 'browser', requestId = 0) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  setMediaPortalBounds(bounds, visible, mode, requestId);
});
ipcMain.handle('media:browserState', () => mediaBrowserState());
ipcMain.handle('media:browserAction', (event, action) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !mediaPortalView || mediaPortalView.webContents.isDestroyed()) return false;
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
ipcMain.handle('main:openNoteEditor', (_event, noteId) => {
  const id = String(noteId || '').trim();
  if (!id || !mainWindow || mainWindow.isDestroyed()) return false;
  showMainWindow();
  const send = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    mainWindow.webContents.send('main:navigate', 'notes');
    mainWindow.webContents.send('main:editNote', id);
  };
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
  else setTimeout(send, 40);
  return true;
});

ipcMain.handle('update:getState', () => publicUpdateState());
ipcMain.handle('update:check', () => checkForAppUpdates());
ipcMain.handle('update:download', () => downloadAppUpdate());
ipcMain.handle('update:install', () => installAppUpdate());

ipcMain.handle('records:edit', async (_event, action, value) => {
  const current = loadData({ clone: false });
  let records;
  if (action === 'remove' && Array.isArray(value)) {
    // Do not replace a busy clipboard with a renderer's earlier snapshot.
    const ids = new Set(value);
    records = current.records.filter(item => !ids.has(item.id));
    if (records.length === current.records.length) return records;
  } else if (action === 'add' && value && typeof value === 'object') {
    const row = normalizeClipboardRecord({
      id: 'rec_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
      createdAt: Date.now(), retentionDays: normalizeRetentionDays(current.settings.retentionDays), ...value,
    });
    records = [row, ...current.records];
  } else throw Error('无效的剪贴板修改');
  await saveRecordsDataDurable({ ...current, records });
  const latest = loadData({ clone: false });
  sendDataChanged(latest);
  return latest.records;
});

ipcMain.handle('records:save', async (_event, records = []) => {
  const data = loadData({ clone: false });
  await saveRecordsDataDurable({ ...data, records: Array.isArray(records) ? records.map(normalizeClipboardRecord) : [] });
  const latest = loadData({ clone: false });
  sendDataChanged(latest);
  return latest.records;
});

// Other windows can have an older snapshot. A settings edit must read the
// current library and a note edit must never restore an obsolete shortcut.
let macSettingsQueue = Promise.resolve();
ipcMain.handle('settings:shortcutIssues', () => macShortcuts?.issues() || {});
ipcMain.handle('settings:save', (event, patch) => {
  if (!macShortcuts || event.sender !== mainWindow?.webContents) throw Error('请在主窗口保存设置。');
  const save = macSettingsQueue.then(async () => {
    const current = loadData({ clone: false });
    const settings = { ...current.settings, ...sanitizeSettings(patch), macHotkeysVersion: 1 };
    for (const key of Object.keys(macHotkeys.labels)) settings[key] = macHotkeys.normalize(settings[key]);
    const transaction = macShortcuts.stage(settings, current.settings);
    if (!transaction.ok) return { ...current.settings, __error: transaction.reason };
    let saved;
    try {
      saved = await saveDataDurable({ ...current, settings }, { clone: false, preserveRecords: true });
    } catch (error) {
      transaction.rollback();
      // Preserve any clipboard or note edits made while the write was pending.
      const restored = { ...loadData({ clone: false }), settings: current.settings };
      dataCache = restored;
      lastPreparedDataWrite = { targets: dataPersistenceTargets(restored), serialized: JSON.stringify(restored) };
      runtimeLog('settings write failed: ' + error.message);
      return { ...current.settings, __error: '设置写入失败，原快捷键仍然有效。请检查存储目录权限和可用空间。' };
    }
    commitMacShortcuts(transaction, saved.settings);
    broadcastDataRefresh(loadData({ clone: false }), { notifySticky: false });
    notifySettingsChanged(saved.settings);
    return saved.settings;
  });
  macSettingsQueue = save.catch(() => {});
  return save;
});

ipcMain.handle('data:save', async (_event, changes) => {
  const current = loadData({ clone: false });
  // Only transfer the collection being edited. Settings and category changes
  // must never write an older copy of the clipboard or unrelated favorites.
  const fields = ['noteProjects', 'notes', 'stickyProjects', 'stickyNotes', 'inspirations', 'inspirationCategories'];
  const changed = fields.filter(key => Array.isArray(changes?.[key]));
  const data = { ...current };
  for (const key of changed) data[key] = changes[key];
  const incomingSettings = macShortcuts || !changes?.settings
    ? current.settings : { ...current.settings, ...sanitizeSettings(changes.settings) };
  const settingsChanged = incomingSettings !== current.settings && JSON.stringify(incomingSettings) !== JSON.stringify(current.settings);
  const stickyRefreshNeeded = changed.some(key => ['noteProjects', 'notes', 'stickyProjects', 'stickyNotes'].includes(key));
  const hotkeysChanged =
    incomingSettings.quickMenuHotkey !== current.settings.quickMenuHotkey ||
    incomingSettings.screenshotHotkey !== current.settings.screenshotHotkey ||
    incomingSettings.quickStickyHotkey !== current.settings.quickStickyHotkey ||
    incomingSettings.fileSearchHotkey !== current.settings.fileSearchHotkey;
  if (hotkeysChanged) {
    const result = registerAppHotkeys(incomingSettings);
    if (!result.quickOk) {
      registerAppHotkeys(current.settings);
      return { ok: false, reason: '快捷窗口快捷键已被其他软件占用，请换一个组合键。', data: current };
    }
    if (!result.screenshotOk) {
      registerAppHotkeys(current.settings);
      return { ok: false, reason: '截图快捷键已被其他软件占用，或与快捷窗口快捷键重复，请换一个组合键。', data: current };
    }
    if (!result.stickyOk) {
      registerAppHotkeys(current.settings);
      return { ok: false, reason: '快捷便签快捷键已被其他软件占用，或与其他玄念快捷键重复，请换一个组合键。', data: current };
    }
    if (!result.searchOk) {
      registerAppHotkeys(current.settings);
      return { ok: false, reason: '全盘查找快捷键已被其他软件占用，或与其他玄念快捷键重复，请换一个组合键。', data: current };
    }
  }
  const storageChanged = incomingSettings.storagePath !== current.settings.storagePath;
  await saveDataDurable({ ...data, settings: incomingSettings }, {
    clone: false, preserveRecords: true,
    skipLocalizeAssets: !storageChanged && !changed.includes('notes') && !changed.includes('stickyNotes'),
  });
  const latest = loadData({ clone: false });
  if (storageChanged) updateUninstallStoragePath(latest);
  if (changed.length || storageChanged) broadcastDataRefresh(latest, { notifySticky: stickyRefreshNeeded || storageChanged });
  if (settingsChanged) notifySettingsChanged(latest.settings);
  const response = { settings: latest.settings };
  for (const key of changed) response[key] = latest[key];
  return { ok: true, data: response };
});

ipcMain.handle('settings:getOpenAtLogin', () => readOpenAtLogin());
ipcMain.handle('settings:setOpenAtLogin', (_event, enabled) => {
  if (typeof enabled !== 'boolean') throw Error('开机自启动设置无效。');
  const previous = readOpenAtLogin();
  try {
    const result = applyOpenAtLogin(enabled);
    writeJsonAtomicSync(loginPreferenceFile(), JSON.stringify({ enabled }));
    return result;
  } catch (error) {
    try { applyOpenAtLogin(previous); } catch {}
    runtimeLog(`login item change failed: ${error.message}`);
    throw Error('开机自启动设置未保存，请检查系统登录项设置后重试。');
  }
});

ipcMain.handle('window:setAlwaysOnTop', (_event, enabled) => {
  alwaysOnTop = !!enabled;
  if (mainWindow) mainWindow.setAlwaysOnTop(alwaysOnTop);
  const data = loadData({ clone: false });
  if (!!data.settings.alwaysOnTop !== alwaysOnTop) {
    saveData({ ...data, settings: { ...data.settings, alwaysOnTop } }, { skipLocalizeAssets: true, clone: false });
  }
  return alwaysOnTop;
});

ipcMain.handle('window:minimize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (process.platform === 'win32') mainWindow.setSkipTaskbar(false);
  mainWindow.minimize();
  return true;
});

ipcMain.handle('window:toggleMaximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});

ipcMain.handle('window:close', () => {
  hideMainToTray();
  return true;
});

ipcMain.handle('window:moveStart', (event, point) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false;
  if (mainWindow.isMaximized()) return false;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  mainWindowMoveSession = {
    cursor: { x: point.x, y: point.y },
    bounds: mainWindow.getBounds(),
    lastAt: 0,
  };
  return true;
});

ipcMain.on('window:moveMove', (event, point) => {
  if (!mainWindowMoveSession || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
  const now = Date.now();
  if (mainWindowMoveSession.lastAt && now - mainWindowMoveSession.lastAt < 10) return;
  mainWindowMoveSession.lastAt = now;
  mainWindow.setPosition(
    mainWindowMoveSession.bounds.x + Math.round(point.x - mainWindowMoveSession.cursor.x),
    mainWindowMoveSession.bounds.y + Math.round(point.y - mainWindowMoveSession.cursor.y),
    false,
  );
});

ipcMain.on('window:moveEnd', (event) => {
  if (mainWindow && !mainWindow.isDestroyed() && event.sender !== mainWindow.webContents) return;
  mainWindowMoveSession = null;
});

ipcMain.handle('window:resizeStart', (event, edge, point) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false;
  if (!RESIZE_EDGES.has(edge) || mainWindow.isMaximized() || !mainWindow.isResizable()) return false;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  mainWindowResizeSession = {
    edge,
    cursor: { x: point.x, y: point.y },
    bounds: mainWindow.getBounds(),
  };
  return true;
});

ipcMain.on('window:resizeMove', (event, point) => {
  if (!mainWindowResizeSession || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
  mainWindow.setBounds(resizeBoundsFromPointer(mainWindowResizeSession, point), false);
});

ipcMain.on('window:resizeEnd', (event) => {
  if (mainWindow && !mainWindow.isDestroyed() && event.sender !== mainWindow.webContents) return;
  mainWindowResizeSession = null;
});

ipcMain.handle('sticky:open', (_event, noteId) => {
  const win = showStickyNoteWindow({ noteId: String(noteId || '') });
  return { ok: !!win };
});

ipcMain.handle('sticky:getPinnedIds', () => pinnedStickyNoteIds());

ipcMain.handle('sticky:toggle', (_event, noteId) => {
  const id = String(noteId || '');
  if (!id) return { pinned: false, reason: '便签不存在。' };
  const existing = stickyNoteWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    existing.close();
    return { pinned: false };
  }
  const win = showStickyNoteWindow({ noteId: id });
  return { pinned: !!win };
});

ipcMain.handle('sticky:create', (_event, options = {}) => {
  const win = showStickyNoteWindow({ editNew: true, source: options?.source || 'sticky' });
  return { ok: !!win };
});

ipcMain.handle('sticky:canPin', () => true);

ipcMain.handle('sticky:backupClipboard', (_event, payload) => backupStickyDraftToClipboard(payload));

ipcMain.handle('sticky:closeAll', () => {
  let closed = 0;
  for (const win of [...stickyNoteWindows.values()]) {
    if (!win || win.isDestroyed()) continue;
    closed += 1;
    win.close();
  }
  return { closed };
});

ipcMain.handle('sticky:registerSaved', (event, noteId) => {
  const id = String(noteId || '');
  const win = applicationWindowForWebContents(event.sender);
  if (!id || !win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  const existing = stickyNoteWindows.get(id);
  if (existing && existing !== win && !existing.isDestroyed()) {
    existing.close();
  }
  stickyDraftWindows.delete(win);
  stickyNoteWindows.set(id, win);
  notifyStickyPinState();
  return true;
});

ipcMain.handle('sticky:focusTop', (event) => focusStickyWindowByWebContents(event.sender));

ipcMain.handle('sticky:pointerStatus', (event) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) {
    return { insideWindow: false, x: -1, y: -1 };
  }
  const point = screen.getCursorScreenPoint();
  const bounds = win.getBounds();
  const insideWindow = (
    point.x >= bounds.x
    && point.x <= bounds.x + bounds.width
    && point.y >= bounds.y
    && point.y <= bounds.y + bounds.height
  );
  return {
    insideWindow,
    x: point.x - bounds.x,
    y: point.y - bounds.y,
  };
});

ipcMain.handle('sticky:setAspectRatio', (event, ratio = 0) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  const value = normalizeStickyImageLayout(ratio);
  if (value) stickyAspectRatios.set(event.sender.id, value);
  else stickyAspectRatios.delete(event.sender.id);
  return true;
});

ipcMain.handle('sticky:fitImageLayout', (event, layout) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  const value = normalizeStickyImageLayout(layout);
  if (!value) return false;
  stickyAspectRatios.set(event.sender.id, value);
  return fitStickyWindowToImageLayout(win, value);
});

ipcMain.handle('sticky:expandVertical', (event) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  const current = win.getBounds();
  const area = screen.getDisplayMatching(current).workArea;
  const margin = 18;
  const width = Math.min(Math.max(current.width, 180), Math.max(180, area.width - margin * 2));
  const height = Math.max(140, area.height - margin * 2);
  const x = Math.min(Math.max(current.x, area.x + margin), area.x + area.width - width - margin);
  const layout = normalizeStickyImageLayout(stickyAspectRatios.get(event.sender.id));
  if (layout?.ratio) {
    const contentWidth = Math.max(80, width - (layout.horizontalExtra || 0));
    stickyAspectRatios.set(event.sender.id, {
      ...layout,
      textFlexible: true,
      extraHeight: Math.max(layout.extraHeight || 0, Math.round(height - contentWidth / layout.ratio)),
    });
  }
  win.setBounds({ x, y: area.y + margin, width, height }, false);
  return true;
});

ipcMain.handle('sticky:collapseVertical', (event, layout) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  const current = win.getBounds();
  const area = screen.getDisplayMatching(current).workArea;
  const value = normalizeStickyImageLayout(layout) || normalizeStickyImageLayout(stickyAspectRatios.get(event.sender.id));
  const explicitHeight = Number(layout?.defaultHeight);
  let height = explicitHeight > 0
    ? explicitHeight
    : Math.min(Math.max(140, current.width), Math.max(140, area.height - 24));
  if (value?.ratio) {
    const contentWidth = Math.max(80, current.width - (value.horizontalExtra || 0));
    height = Math.round(contentWidth / value.ratio + (value.extraHeight || 0));
    stickyAspectRatios.set(event.sender.id, value);
  } else {
    stickyAspectRatios.delete(event.sender.id);
  }
  const next = clampBoundsToArea({
    x: current.x,
    y: current.y,
    width: current.width,
    height,
  }, area);
  win.setBounds(next, false);
  return true;
});

ipcMain.handle('sticky:close', (event) => {
  const win = applicationWindowForWebContents(event.sender);
  if (win && !win.isDestroyed()) win.close();
  return true;
});

ipcMain.handle('sticky:resizeStart', (event, edge, point) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  if (!RESIZE_EDGES.has(edge)) return false;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  const bounds = win.getBounds();
  stickyResizeSessions.set(event.sender.id, {
    edge,
    cursor: { x: point.x, y: point.y },
    bounds,
    area: screen.getDisplayMatching(bounds).workArea,
    aspectRatio: stickyAspectRatios.get(event.sender.id) || 0,
    lastAt: 0,
  });
  return true;
});

ipcMain.handle('sticky:moveStart', (event, point) => {
  const win = applicationWindowForWebContents(event.sender);
  if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  const sessionId = event.sender.id;
  const previous = stickyMoveSessions.get(sessionId);
  if (previous?.timer) clearTimeout(previous.timer);
  const session = {
    cursor: { x: point.x, y: point.y },
    bounds: win.getBounds(),
    area: screen.getDisplayMatching(win.getBounds()).workArea,
    lastAt: 0,
    timer: null,
  };
  session.timer = setTimeout(() => {
    const current = stickyMoveSessions.get(sessionId);
    if (current === session) stickyMoveSessions.delete(sessionId);
  }, 12000);
  stickyMoveSessions.set(sessionId, session);
  return true;
});

ipcMain.on('sticky:moveMove', (event, point) => {
  const session = stickyMoveSessions.get(event.sender.id);
  const win = applicationWindowForWebContents(event.sender);
  if (!session || !win || win.isDestroyed() || !stickyWindows.has(win)) return;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
  const now = Date.now();
  if (session.lastAt && now - session.lastAt < 16) return;
  session.lastAt = now;
  if (session.timer) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      const current = stickyMoveSessions.get(event.sender.id);
      if (current === session) stickyMoveSessions.delete(event.sender.id);
    }, 12000);
  }
  const next = clampBoundsToArea({
    x: session.bounds.x + Math.round(point.x - session.cursor.x),
    y: session.bounds.y + Math.round(point.y - session.cursor.y),
    width: session.bounds.width,
    height: session.bounds.height,
  }, session.area);
  win.setBounds(next, false);
});

ipcMain.on('sticky:moveEnd', (event) => {
  const session = stickyMoveSessions.get(event.sender.id);
  if (session?.timer) clearTimeout(session.timer);
  stickyMoveSessions.delete(event.sender.id);
});

ipcMain.on('sticky:resizeMove', (event, point) => {
  const session = stickyResizeSessions.get(event.sender.id);
  const win = applicationWindowForWebContents(event.sender);
  if (!session || !win || win.isDestroyed() || !stickyWindows.has(win)) return;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
  const now = Date.now();
  if (session.lastAt && now - session.lastAt < 16) return;
  session.lastAt = now;
  win.setBounds(resizeStickyBoundsFromPointer(session, point), false);
});

ipcMain.on('sticky:resizeEnd', (event) => {
  stickyResizeSessions.delete(event.sender.id);
});

ipcMain.handle('dialog:selectStorageFolder', async (_event, currentPath = '') => {
  const requested = String(currentPath || '').trim();
  let defaultPath = requested && path.isAbsolute(requested) ? requested : app.getPath('userData');
  if (!fs.existsSync(defaultPath)) {
    const parent = path.dirname(defaultPath);
    defaultPath = fs.existsSync(parent) ? parent : app.getPath('userData');
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择玄念数据存储文件夹',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? '' : result.filePaths[0];
});

ipcMain.handle('dialog:selectMediaFolder', async (_event, kind = 'download', currentPath = '') => {
  const directories = mediaDirectories();
  const requested = String(currentPath || '').trim();
  const fallback = kind === 'favorite' ? directories.favoritePath : directories.downloadPath;
  const defaultPath = requested && path.isAbsolute(requested) && fs.existsSync(requested) ? requested : fallback;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: kind === 'favorite' ? '选择媒体收藏文件夹' : '选择媒体下载文件夹',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? '' : result.filePaths[0];
});

ipcMain.handle('data:exportPackage', async (event) => {
  const result = await exportUserDataPackage(applicationWindowForWebContents(event.sender));
  if (result?.ok && result.filePath) shell.showItemInFolder(result.filePath);
  return result;
});

ipcMain.handle('data:importPackage', async (event) => {
  return importUserDataPackage(applicationWindowForWebContents(event.sender));
});

ipcMain.handle('data:revealFolder', () => {
  const storageRoot = currentStorageRoot();
  fs.mkdirSync(storageRoot, { recursive: true });
  const dataFile = path.join(storageRoot, 'xuannian-data.json');
  if (fs.existsSync(dataFile)) shell.showItemInFolder(dataFile);
  else shell.openPath(storageRoot);
  return { ok: true, folder: storageRoot, dataFile };
});

ipcMain.handle('dialog:pickInspirationFiles', (event) => {
  return selectInspirationFiles(applicationWindowForWebContents(event.sender));
});

function openLyricsInTextEditor(filePath) {
  const target = String(filePath || '');
  const launch = process.platform === 'win32'
    ? { command: 'notepad.exe', args: [target] }
    : process.platform === 'darwin'
      ? { command: 'open', args: ['-a', 'TextEdit', target] }
      : { command: 'xdg-open', args: [target] };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (opened) => {
      if (settled) return;
      settled = true;
      resolve(!!opened);
    };
    try {
      const child = spawn(launch.command, launch.args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.once('spawn', () => {
        child.unref();
        finish(true);
      });
      child.once('error', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

async function openLocalFile(filePath) {
  const target = String(filePath || '');
  if (!target || !path.isAbsolute(target) || !fs.existsSync(target)) return false;
  if (isLyricsPath(target) && await openLyricsInTextEditor(target)) return true;
  const error = await shell.openPath(target);
  return !error;
}

ipcMain.handle('file:open', async (_event, filePath, taskId) => {
  if (taskId && !mediaDownloads().isCurrent(filePath, taskId)) return false;
  return openLocalFile(filePath);
});

ipcMain.handle('shell:openExternal', async (_event, url) => {
  const value = String(url || '').trim();
  if (!/^https?:\/\//i.test(value)) return false;
  await shell.openExternal(value);
  return true;
});

ipcMain.handle('file:showInFolder', (_event, filePath) => {
  if (!filePath || !path.isAbsolute(String(filePath)) || !fs.existsSync(filePath)) return false;
  shell.showItemInFolder(String(filePath));
  return true;
});

ipcMain.on('ui:setNativeTheme', (_event, theme) => {
  nativeTheme.themeSource = theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'system';
});

ipcMain.handle('file:startDrag', (event, filePath, taskId) => {
  if (taskId && !mediaDownloads().isCurrent(filePath, taskId)) return false;
  const value = String(filePath || '').trim();
  if (!value || !path.isAbsolute(value) || !fs.existsSync(value) || event.sender.isDestroyed()) return false;
  try {
    const pngIcon = path.join(__dirname, 'xuannian-logo-256.png');
    const iconPath = fs.existsSync(pngIcon) ? pngIcon : appIconPath();
    let icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    if (icon && !icon.isEmpty()) icon = icon.resize({ width: 64, height: 64, quality: 'best' });
    event.sender.startDrag({ file: value, files: [value], icon });
    return true;
  } catch (error) {
    runtimeLog(`native file drag failed: ${error?.message || error}`);
    return false;
  }
});

ipcMain.handle('file:showContextMenu', (event, filePath, taskId) => {
  if (taskId && !mediaDownloads().isCurrent(filePath, taskId)) return false;
  const value = String(filePath || '').trim();
  if (!value || !path.isAbsolute(value) || !fs.existsSync(value)) return false;
  let directory = false;
  try {
    directory = fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
  const owner = applicationWindowForWebContents(event.sender);
  const menu = Menu.buildFromTemplate([
    {
      label: directory ? '打开文件夹' : '打开文件',
      click: () => { void openLocalFile(value); },
    },
    {
      label: '打开所在文件夹',
      click: () => shell.showItemInFolder(value),
    },
  ]);
  menu.popup({ window: owner || undefined });
  return true;
});

ipcMain.handle('ui:showItemContextMenu', (event, kind, options = {}) => {
  const owner = applicationWindowForWebContents(event.sender);
  const items = [];
  const action = (id, label, extra = {}) => ({ id, label, ...extra });
  if (kind === 'clipboard') {
    items.push(action('pin', options.pinned ? '取消置顶' : '置顶'));
    items.push(action('favorite', options.saved ? '已收藏' : '收藏', { enabled: !options.saved }));
    if (options.hasFile) {
      items.push({ type: 'separator' });
      items.push(action('open', '打开文件'));
      items.push(action('reveal', '打开所在文件夹'));
    }
    items.push({ type: 'separator' });
    items.push(action('batch-delete', '批量删除'));
    items.push(action('delete', '删除'));
  } else if (kind === 'note') {
    items.push(action('pin', options.pinned ? '取消置顶' : '置顶'));
    items.push(action('edit', '修改'));
    if (options.hasFile) {
      items.push({ type: 'separator' });
      items.push(action('open', '打开文件'));
      items.push(action('reveal', '打开所在文件夹'));
    }
    items.push({ type: 'separator' });
    items.push(action('delete', '删除'));
  } else if (kind === 'media-task' && options.cancellable) {
    items.push(action('cancel', options.queued ? '取消排队' : '删除下载任务'));
  } else if (kind === 'media' || kind === 'media-task') {
    const task = kind === 'media-task';
    const available = !task || options.available === true;
    if (available) {
      if (options.audio) items.push(action('play', options.playing ? '暂停播放' : '播放音频'));
      items.push(action('open', '打开文件'));
      items.push(action('reveal', '打开所在文件夹'));
      items.push({ type: 'separator' });
      items.push(action('copy', '复制'));
      items.push(action('cut', process.platform === 'darwin' ? '剪切（在访达中移动）' : '剪切'));
    }
    if (!task && options.location !== 'favorites' && options.canFavorite !== false) {
      items.push(action('favorite', options.favorite ? '已收藏' : '收藏', { enabled: !options.favorite }));
    }
    if (!task && options.location === 'favorites') {
      const collections = Array.isArray(options.collections)
        ? options.collections.map((name) => String(name || '').trim()).filter(Boolean).slice(0, 50)
        : [];
      items.push({
        label: '移动到收藏夹',
        submenu: [
          action('move:', '未分类', { type: 'checkbox', checked: !options.collection }),
          ...collections.map((name) => action(`move:${name}`, name.slice(0, 48), { type: 'checkbox', checked: name === options.collection })),
        ],
      });
    }
    if (available) items.push({ type: 'separator' });
    if (task) items.push(action('remove', '仅移除记录'));
    items.push(action('batch-delete', '批量删除'));
    if (available) items.push(action('delete', task ? '删除文件' : '删除'));
  } else if (kind === 'media-folder') {
    items.push(action('open-folder', '打开文件夹'));
    items.push({ type: 'separator' });
    items.push(action('rename', '修改收藏夹名称'));
    items.push(action('delete', '删除收藏夹'));
  } else if (kind === 'music-search-result') {
    items.push(action('play', '播放'));
    items.push({ type: 'separator' });
    items.push(action('download', '下载'));
    items.push(action('favorite', '下载并收藏'));
    items.push(action('lyrics', '下载歌词', { enabled: !options.lyricsPending }));
  } else if (kind === 'note-category') {
    items.push(action('rename', '修改'));
    items.push(action('delete', '删除', { enabled: options.canDelete !== false }));
  } else if (kind === 'note-category-empty') {
    items.push(action('create', '新建分类'));
  } else {
    return '';
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value = '') => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const bind = (template) => template.map((item) => {
      if (item.type === 'separator') return item;
      if (Array.isArray(item.submenu)) return { ...item, submenu: bind(item.submenu) };
      const { id, ...menuItem } = item;
      return { ...menuItem, click: () => finish(id) };
    });
    const menu = Menu.buildFromTemplate(bind(items));
    menu.popup({ window: owner || undefined, callback: () => finish('') });
  });
});

ipcMain.handle('file:getIcon', async (_event, filePath) => {
  if (!filePath || !path.isAbsolute(String(filePath)) || !fs.existsSync(filePath)) return '';
  const resolvedPath = path.resolve(String(filePath));
  const cacheKey = resolvedPath.toLocaleLowerCase('en-US');
  const cached = fileIconCache.get(cacheKey);
  if (cached) {
    fileIconCache.delete(cacheKey);
    fileIconCache.set(cacheKey, cached);
    return cached;
  }
  // Electron's native macOS icon loader supports only small and normal.
  const iconSize = process.platform === 'darwin' ? 'normal' : 'large';
  const pending = app.getFileIcon(resolvedPath, { size: iconSize })
    .then((image) => {
      if (!image || image.isEmpty()) return '';
      const size = image.getSize();
      const target = 128;
      const normalized = (size.width < target || size.height < target)
        ? image.resize({ width: target, height: target, quality: 'best' })
        : image;
      return normalized && !normalized.isEmpty() ? normalized.toDataURL() : image.toDataURL();
    })
    .catch(() => '');
  fileIconCache.set(cacheKey, pending);
  trimMapSize(fileIconCache, FILE_ICON_CACHE_LIMIT);
  const dataUrl = await pending;
  if (!dataUrl) {
    if (fileIconCache.get(cacheKey) === pending) fileIconCache.delete(cacheKey);
    return '';
  }
  fileIconCache.delete(cacheKey);
  fileIconCache.set(cacheKey, dataUrl);
  trimMapSize(fileIconCache, FILE_ICON_CACHE_LIMIT);
  return dataUrl;
});

function destroyVideoThumbnailWindow() {
  if (videoThumbnailIdleTimer) {
    clearTimeout(videoThumbnailIdleTimer);
    videoThumbnailIdleTimer = null;
  }
  const win = videoThumbnailWindow;
  videoThumbnailWindow = null;
  videoThumbnailWindowReady = null;
  if (win && !win.isDestroyed()) win.destroy();
}

function scheduleVideoThumbnailWindowCleanup() {
  if (videoThumbnailIdleTimer) clearTimeout(videoThumbnailIdleTimer);
  if (videoThumbnailActive > 0) return;
  videoThumbnailIdleTimer = setTimeout(destroyVideoThumbnailWindow, VIDEO_THUMBNAIL_IDLE_MS);
}

async function getVideoThumbnailWindow() {
  if (videoThumbnailWindow && !videoThumbnailWindow.isDestroyed() && videoThumbnailWindowReady) {
    await videoThumbnailWindowReady;
    return videoThumbnailWindow;
  }
  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 180,
    skipTaskbar: true,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  videoThumbnailWindow = win;
  videoThumbnailWindowReady = win.loadFile(path.join(__dirname, 'video-thumbnail.html'));
  win.on('closed', () => {
    if (videoThumbnailWindow === win) {
      videoThumbnailWindow = null;
      videoThumbnailWindowReady = null;
    }
  });
  await videoThumbnailWindowReady;
  return win;
}

async function createVideoFrameThumbnail(filePath, width, height) {
  videoThumbnailActive += 1;
  if (videoThumbnailIdleTimer) {
    clearTimeout(videoThumbnailIdleTimer);
    videoThumbnailIdleTimer = null;
  }
  try {
    const win = await getVideoThumbnailWindow();
    if (!win || win.isDestroyed()) return '';
    const source = pathToFileURL(filePath).href;
    const dataUrl = await win.webContents.executeJavaScript(
      `window.captureVideoThumbnail(${JSON.stringify(source)},${width},${height},${VIDEO_THUMBNAIL_TIMEOUT_MS})`,
      true,
    );
    return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : '';
  } catch (error) {
    runtimeLog(`video thumbnail fallback failed: ${error?.message || error}`);
    return '';
  } finally {
    videoThumbnailActive = Math.max(0, videoThumbnailActive - 1);
    scheduleVideoThumbnailWindowCleanup();
  }
}

async function createImageFrameThumbnail(filePath, width, height) {
  videoThumbnailActive += 1;
  if (videoThumbnailIdleTimer) {
    clearTimeout(videoThumbnailIdleTimer);
    videoThumbnailIdleTimer = null;
  }
  try {
    const win = await getVideoThumbnailWindow();
    if (!win || win.isDestroyed()) return '';
    const source = pathToFileURL(filePath).href;
    const dataUrl = await win.webContents.executeJavaScript(
      `window.captureImageThumbnail(${JSON.stringify(source)},${width},${height},${VIDEO_THUMBNAIL_TIMEOUT_MS})`,
      true,
    );
    return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : '';
  } catch (error) {
    runtimeLog(`image thumbnail fallback failed: ${error?.message || error}`);
    return '';
  } finally {
    videoThumbnailActive = Math.max(0, videoThumbnailActive - 1);
    scheduleVideoThumbnailWindowCleanup();
  }
}

async function createSystemFileThumbnail(filePath, width, height) {
  let timeoutId = null;
  try {
    return await Promise.race([
      nativeImage.createThumbnailFromPath(filePath, { width, height }).catch(() => null),
      new Promise((resolve) => {
        timeoutId = setTimeout(() => resolve(null), SYSTEM_THUMBNAIL_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

ipcMain.handle('file:getThumbnail', async (_event, filePath, requestedSize = {}) => {
  const input = String(filePath || '').trim();
  const fileType = fileTypeForPath(input);
  if (!input || !path.isAbsolute(input) || !['image', 'video'].includes(fileType)) return '';
  const resolvedPath = path.resolve(input);
  let stat;
  try {
    stat = await fs.promises.stat(resolvedPath);
  } catch {
    return '';
  }
  if (!stat.isFile()) return '';
  const width = Math.max(40, Math.min(160, Math.round(Number(requestedSize?.width) || 96)));
  const height = Math.max(32, Math.min(120, Math.round(Number(requestedSize?.height) || 64)));
  const cacheKey = `${resolvedPath.toLocaleLowerCase('en-US')}|${stat.size}|${Math.round(stat.mtimeMs)}|${width}x${height}`;
  if (fileThumbnailCache.has(cacheKey)) {
    const cached = fileThumbnailCache.get(cacheKey);
    if (cached) {
      fileThumbnailCache.delete(cacheKey);
      fileThumbnailCache.set(cacheKey, cached);
      return cached;
    }
    fileThumbnailCache.delete(cacheKey);
  }
  const pending = (async () => {
    const image = await createSystemFileThumbnail(resolvedPath, width, height);
    if (image && !image.isEmpty()) return image.toDataURL();
    if (fileType === 'video') return createVideoFrameThumbnail(resolvedPath, width, height);
    if (fileType === 'image') return createImageFrameThumbnail(resolvedPath, width, height);
    return '';
  })();
  fileThumbnailCache.set(cacheKey, pending);
  trimMapSize(fileThumbnailCache, FILE_THUMBNAIL_CACHE_LIMIT);
  const dataUrl = await pending;
  if (!dataUrl) {
    if (fileThumbnailCache.get(cacheKey) === pending) fileThumbnailCache.delete(cacheKey);
    return '';
  }
  fileThumbnailCache.delete(cacheKey);
  fileThumbnailCache.set(cacheKey, dataUrl);
  trimMapSize(fileThumbnailCache, FILE_THUMBNAIL_CACHE_LIMIT);
  return dataUrl;
});

ipcMain.handle('attachments:localizeForCopy', (_event, attachments = [], scope = 'notes') => {
  if (!Array.isArray(attachments)) return [];
  try {
    const data = loadData({ clone: false });
    const targetScope = scope === 'sticky-notes' ? 'sticky-notes' : 'notes';
    return attachments.map((item) => localizeAttachment(item, data, targetScope));
  } catch {
    return attachments;
  }
});

ipcMain.handle('clipboard:copyFile', (_event, filePath, action, text) => copyFileToClipboard(filePath, action, text));

ipcMain.handle('clipboard:readPayload', () => readClipboardPayload());

ipcMain.handle('clipboard:captureNow', () => captureClipboardToData());

ipcMain.handle('clipboard:copyText', (_event, text) => {
  const value = String(text || '');
  const digest = `text:${crypto.createHash('sha256').update(value.trim()).digest('hex')}`;
  rememberSelfClipboardDigest(digest, 1200);
  suppressTextClipboardUntil = Date.now() + 2500;
  clipboard.writeText(value);
  lastClipboardDigest = digest;
  readClipboardSequence().then((sequence) => {
    if (sequence) {
      rememberSelfClipboardSequence(sequence, 30000);
      rememberClipboardSequence(sequence);
      lastCapturedClipboardSequence = sequence;
    }
  }).catch(() => {});
  return true;
});

function imageFromCopySource(value = '') {
  const source = String(value || '');
  if (!source) return { image: nativeImage.createEmpty(), sourceFilePath: '' };
  if (/^file:\/\//i.test(source)) {
    const filePath = parseFileUrl(source) || decodeURIComponent(source.replace(/^file:\/\/\/?/i, '')).replace(/\//g, path.sep);
    return { image: nativeImage.createFromPath(filePath), sourceFilePath: filePath };
  }
  if (path.isAbsolute(source)) {
    return { image: nativeImage.createFromPath(source), sourceFilePath: source };
  }
  return { image: nativeImage.createFromDataURL(source), sourceFilePath: '' };
}

function saveDragImageSource(value = '', name = '') {
  const { image, sourceFilePath } = imageFromCopySource(value);
  if (sourceFilePath && fs.existsSync(sourceFilePath) && isImageFile(sourceFilePath)) {
    return { filePath: sourceFilePath, image: image && !image.isEmpty() ? image : nativeImage.createFromPath(sourceFilePath) };
  }
  if (!image || image.isEmpty()) return null;
  const buffer = image.toPNG();
  if (!buffer?.length) return null;
  const hash = imageHashFromBuffer(buffer);
  const folder = path.join(app.getPath('userData'), 'drag-images');
  fs.mkdirSync(folder, { recursive: true });
  const base = safeBaseName(name || 'image.png');
  const stem = (path.basename(base, path.extname(base)) || 'image').slice(0, 80);
  const filePath = path.join(folder, `${stem}-${hash.slice(0, 12)}.png`);
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buffer);
  return { filePath, image };
}

function startStickyImageDrag(event, dataUrl, name) {
  const result = saveDragImageSource(dataUrl, name);
  if (!result?.filePath) return false;
  const icon = result.image.resize({ width: 96, height: 96, quality: 'best' });
  event.sender.startDrag({
    file: result.filePath,
    icon: icon && !icon.isEmpty() ? icon : nativeImage.createFromPath(result.filePath),
  });
  return true;
}

ipcMain.on('sticky:startImageDrag', (event, dataUrl, name) => {
  try {
    startStickyImageDrag(event, dataUrl, name);
  } catch (error) {
    runtimeLog(`sticky image drag failed: ${error?.message || error}`);
  }
});

ipcMain.handle('clipboard:copyImage', async (_event, dataUrl) => {
  if (!dataUrl) return false;
  const { image } = imageFromCopySource(dataUrl);
  if (image.isEmpty()) return false;
  const buffer = image.toPNG();
  const imageHash = imageHashFromBuffer(buffer);
  const imageDigest = `image:${imageHash}`;
  rememberSelfClipboardDigest(imageDigest, 1200);
  suppressImageClipboardUntil = Date.now() + SELF_IMAGE_SUPPRESS_MS;
  clipboard.writeImage(image);
  const sequence = await readClipboardSequence().catch(() => 0);
  lastClipboardDigest = sequence ? `${imageDigest}:seq:${sequence}` : imageDigest;
  if (sequence) {
    rememberSelfClipboardSequence(sequence, 30000);
    rememberClipboardSequence(sequence);
    lastCapturedClipboardSequence = sequence;
  }
  rememberSelfClipboardDigest(lastClipboardDigest, 1200);
  return true;
});

ipcMain.handle('quick:hide', () => {
  hideQuickWindow();
  return true;
});

ipcMain.handle('quick:show', () => {
  showQuickWindow();
  return true;
});

ipcMain.handle('quick:setEditorMode', (_event, enabled) => setQuickEditorMode(enabled));

ipcMain.handle('quick:moveStart', (event, point) => {
  if (!quickWindow || quickWindow.isDestroyed() || event.sender !== quickWindow.webContents) return false;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  stopQuickOutsideCloseWatcher();
  quickWindowMoveSession = {
    cursor: { x: point.x, y: point.y },
    bounds: quickWindow.getBounds(),
    lastAt: 0,
  };
  return true;
});

ipcMain.on('quick:moveMove', (event, point) => {
  if (!quickWindowMoveSession || !quickWindow || quickWindow.isDestroyed() || event.sender !== quickWindow.webContents) return;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
  const now = Date.now();
  if (quickWindowMoveSession.lastAt && now - quickWindowMoveSession.lastAt < 10) return;
  quickWindowMoveSession.lastAt = now;
  quickWindow.setPosition(
    quickWindowMoveSession.bounds.x + Math.round(point.x - quickWindowMoveSession.cursor.x),
    quickWindowMoveSession.bounds.y + Math.round(point.y - quickWindowMoveSession.cursor.y),
    false,
  );
});

ipcMain.on('quick:moveEnd', (event) => {
  if (quickWindow && !quickWindow.isDestroyed() && event.sender !== quickWindow.webContents) return;
  quickWindowMoveSession = null;
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) startQuickOutsideCloseWatcher();
});

ipcMain.handle('quick:pasteToActiveTarget', () => pasteClipboardToActiveTarget());

ipcMain.handle('screenshot:capture', async (event, options = {}) => {
  if (!options.forceInternal && await isWechatRunning()) {
    triggerWechatScreenshot();
    return { delegatedToWechat: true };
  }
  return captureScreenshotToClipboard(options, applicationWindowForWebContents(event.sender));
});

ipcMain.handle('screenshot:warmup', () => {
  warmUpScreenCapturer();
  return true;
});

// Shared background parser; resources resolve inside this installed product.
const yunxRoot = path.join(__dirname, '..', 'integration');
const yunxResources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build', 'media-resources');
process.env.SHENSI_YUNX_ROOT = path.join(yunxResources, 'yunx', 'runtime');
process.env.SHENSI_YUNX_CLASSES = path.join(yunxResources, 'yunx', 'classes');
process.env.SHENSI_FFMPEG_PATH ||= path.join(yunxResources, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
process.env.SHENSI_FFPROBE_PATH ||= path.join(yunxResources, 'ffmpeg', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
require('./yunx-hooks.cjs').install({
  app, ipcMain, owner: () => mainWindow,
  parserModule: pathToFileURL(path.join(yunxRoot, 'apps/desktop/yunx-video-parser.mjs')).href,
  shareModule: pathToFileURL(path.join(yunxRoot, 'packages/ui/share-link.js')).href,
  directory: (favorite, kind) => {
    const dirs = mediaDirectories();
    return mediaCollectionDirectory(favorite ? dirs.favoritePath : dirs.downloadPath, ['image','audio','video'].includes(kind) ? kind : 'video', '');
  },
  progress: notifyMediaDownloadProgress,
  completed: task => {
    const record = {id:task.id,kind:task.kind,videoJobId:task.videoJobId,fromCache:task.fromCache,name:task.name,path:task.path,location:task.favorite?'favorites':'downloads',status:'completed',receivedBytes:task.size,totalBytes:task.size,percent:100,updatedAt:Date.now()};
    rememberCompletedMediaDownload(record);
    notifyMediaDownloadProgress(record);
    notifyMediaDownloadsChanged({status:'completed',path:task.path,favorite:task.favorite});
  }
});
