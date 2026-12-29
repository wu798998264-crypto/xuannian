const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const path = require('path');

const listeners = new Map();
const pendingLoads = [];
let exposedApi = null;

const ipcRenderer = {
  invoke(channel) {
    if (channel === 'data:load') {
      return new Promise((resolve) => pendingLoads.push(resolve));
    }
    if (channel === 'sticky:getPinnedIds') return Promise.resolve([]);
    return Promise.resolve(null);
  },
  on(channel, callback) {
    listeners.set(channel, callback);
  },
  once(channel, callback) {
    listeners.set(channel, callback);
  },
  send() {},
};

const electronMock = {
  contextBridge: {
    exposeInMainWorld(_name, api) {
      exposedApi = api;
    },
  },
  ipcRenderer,
  clipboard: { readText: () => '' },
  webUtils: { getPathForFile: () => '' },
};

const originalModuleLoad = Module._load;
Module._load = function mockModuleLoad(request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalModuleLoad.call(this, request, parent, isMain);
};

function snapshot(recordId) {
  return {
    records: [{ id: recordId }],
    noteProjects: [{ id: 'project-1' }],
    notes: [{ id: 'note-1' }],
    stickyProjects: [],
    stickyNotes: [],
    inspirationCategories: [],
    inspirations: [],
    settings: { theme: 'light' },
  };
}

async function nextMicrotask() {
  await Promise.resolve();
}

async function run() {
  require('../src/preload.js');
  Module._load = originalModuleLoad;
  assert(exposedApi, 'preload API was not exposed');
  assert.strictEqual(typeof exposedApi.openMediaCollection, 'function', 'preload must expose opening a media collection folder');
  exposedApi.onQuickRefresh(() => {});

  const initial = Promise.all([
    exposedApi.getRecords(),
    exposedApi.getNoteProjects(),
    exposedApi.getNotes(),
    exposedApi.getSettings(),
  ]);
  await nextMicrotask();
  assert.strictEqual(pendingLoads.length, 1, 'concurrent getters must share one data load');
  pendingLoads[0](snapshot('initial'));
  const [records, projects, notes, settings] = await initial;
  assert.strictEqual(records[0].id, 'initial');
  assert.strictEqual(projects[0].id, 'project-1');
  assert.strictEqual(notes[0].id, 'note-1');
  assert.strictEqual(settings.theme, 'light');

  listeners.get('quick:refresh')({});
  const staleRequest = exposedApi.getRecords();
  await nextMicrotask();
  listeners.get('quick:refresh')({});
  const freshRequest = exposedApi.getRecords();
  await nextMicrotask();
  assert.strictEqual(pendingLoads.length, 3, 'each invalidation should create at most one replacement load');
  pendingLoads[1](snapshot('stale'));
  await nextMicrotask();
  pendingLoads[2](snapshot('fresh'));
  assert.strictEqual((await staleRequest)[0].id, 'fresh', 'stale data must not replace a newer request');
  assert.strictEqual((await freshRequest)[0].id, 'fresh');

  const { mainSources, pageSources } = require('./source-reader.cjs');
  const mainSource = mainSources();
  const mediaLibrarySource = fs.readFileSync(path.join(__dirname, '..', 'src', 'media-library.js'), 'utf8');
  const favoritesBackupSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'favorites-backup.js'), 'utf8');
  const favoritesPackageSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'favorites-package.js'), 'utf8');
  const videoThumbnailSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'video-thumbnail.html'), 'utf8');
  const packageMetadata = require('../package.json');
  assert(mainSource.includes(`const WINDOWS_APP_ID = '${packageMetadata.build.appId}'`) && mainSource.includes('app.setAppUserModelId(WINDOWS_APP_ID)') && mainSource.includes('appId: WINDOWS_APP_ID') && mainSource.includes('mainWindow.setSkipTaskbar(false)'), 'the Windows runtime identity must match the packaged shortcut so the taskbar uses the XuanNian logo');
  assert(!mainSource.includes('app.xuannian.desktop.rounded'), 'the obsolete rounded taskbar identity must not return');
  assert(favoritesBackupSource.includes("FAVORITES_BACKUP_FORMAT = 'xuannian-favorites-backup'"), 'favorites backup must use a dedicated portable format');
  assert(favoritesPackageSource.includes("favorites-data.json") && favoritesPackageSource.includes("manifest.json")
    && favoritesPackageSource.includes("await io.rename(archive, destination)"), 'favorites export must use a manifest, a favorites-only data file, and an atomic replacement');
  assert(favoritesPackageSource.includes('normalizeImportedFavorites') && mainSource.includes('broadcastDataRefresh(saved)'), 'favorites import must normalize the package and refresh all data views');
  assert(/function createQuickWindow\(\)[\s\S]*?backgroundThrottling:\s*true/.test(mainSource), 'hidden quick window must allow Chromium background throttling');
  const warmRefreshStart = mainSource.indexOf('function scheduleQuickWindowWarmRefresh');
  const warmRefreshEnd = mainSource.indexOf('\n  }', warmRefreshStart);
  const warmRefreshSource = mainSource.slice(warmRefreshStart, warmRefreshEnd);
  assert(warmRefreshStart >= 0 && warmRefreshEnd > warmRefreshStart, 'quick-window refresh policy was not found');
  assert(!warmRefreshSource.includes('setTimeout('), 'hidden quick-window data refresh must not schedule background renderer work');
  assert(!warmRefreshSource.includes(".once('did-finish-load'"), 'loading quick window must not accumulate refresh listeners');
  assert(warmRefreshSource.includes('quickWindowDataDirty = true'), 'hidden quick window must retain a dirty marker for next show');
  assert(mainSource.includes("type === 'image' ? 'captureImageThumbnail' : 'captureVideoThumbnail'") &&
    mainSource.includes('return captureFrame(resolvedPath, fileType, width, height)'), 'both image and video paths must use the internal decoder on system failure');
  assert(mainSource.includes('if (cache.get(key) === pending)') && mainSource.includes('if (value) cache.set(key, value);'),
    'failed or obsolete requests must not repopulate the cache');
  assert(mainSource.includes('SYSTEM_THUMBNAIL_TIMEOUT_MS = 1200'), 'system thumbnail requests must have a bounded deadline');
  assert(mainSource.includes('function createSystemFileThumbnail('), 'system thumbnail timeout wrapper must be present');
  assert(videoThumbnailSource.includes('window.captureImageThumbnail'), 'media decoder page must expose its image fallback');
  assert(videoThumbnailSource.includes('window.captureVideoThumbnail'), 'video thumbnail decoder page must expose its capture function');
  assert(videoThumbnailSource.includes("canvas.toDataURL('image/jpeg', 0.82)"), 'video fallback must return a compressed still frame');
  assert(/function ensureMediaPortalView\([\s\S]*?new WebContentsView[\s\S]*?partition:\s*'persist:xuannian-media-portals'[\s\S]*?nodeIntegration:\s*false[\s\S]*?sandbox:\s*true/.test(mainSource), 'third-party media sites must run in an isolated sandboxed view');
  assert(mainSource.includes('classifyMediaPortalPopup(url, view.webContents.getURL())') && mainSource.includes('popupBlocked: true') && mainSource.includes("return { action: 'deny' }"), 'unexpected third-party popups must be denied without replacing the active parser page');
  assert(mainSource.includes('expectMediaPortalPopupDownload(view.webContents') && mainSource.includes('dispatchTrustedMediaPortalDownloadClick') && mainSource.includes("if (disposition === 'download')"), 'an explicitly clicked result must use a trusted click and capture only verified media popups');
  assert(mainSource.includes('MEDIA_PORTAL_WORKER_WIDTH = 1280') && mainSource.includes('MEDIA_PORTAL_WORKER_HEIGHT = 900') && mainSource.includes('mainWindow.contentView.addChildView(view, 0)') && !mainSource.includes('workerWindow.showInactive()'), 'background media pages need a full rendering viewport below the application without a separate native window');
  assert(mainSource.includes('MEDIA_PORTAL_VIDEO_WAKE_MAX = 4') && mainSource.includes('MEDIA_PORTAL_VIDEO_WAKE_VISIBLE_MS = 520') && mainSource.includes("const videoResult = state?.automationMode === 'video-parse' && state?.phase === 'result'") && mainSource.includes("const wakeKind = musicSearch ? 'music search' : 'video result'"), 'video result pages must receive staged background visibility wakes just like delayed music pages');
  assert(mainSource.includes("nativeSubmit: state.automationMode === 'video-parse' && state.phase !== 'result'") && mainSource.includes('dispatchTrustedMediaPortalDownloadClick(view, current, state)') && mainSource.includes("sendInputEvent({ type: 'mouseDown'") && mainSource.includes('button.contains(document.elementFromPoint(x,y))'), 'video parser submission must use a trusted Chromium input event without requiring a manual click');
  assert(mainSource.includes("ipcMain.handle('file:showContextMenu'"), 'local file rows need a native open/reveal context menu');
  assert(mainSource.includes("ipcMain.handle('file:startDrag'") && mainSource.includes('event.sender.startDrag({ file: value'), 'local search and media rows need a native OS file drag bridge');
  assert(!mainSource.includes("ipcMain.handle('media:clearCache'"), 'media temporary files must not expose a destructive bulk cleanup action');
  assert(mainSource.includes('MEDIA_PORTAL_IDLE_DESTROY_MS = 3 * 60 * 1000'), 'idle media websites must release their renderer process');
  assert(mainSource.includes('MEDIA_PORTAL_HISTORY_LIMIT = 20'), 'embedded media navigation history must remain bounded');
  assert(mainSource.includes('MEDIA_PORTAL_CACHE_LIMIT_BYTES = 128 * 1024 * 1024'), 'embedded website HTTP cache must remain bounded');
  assert(mainSource.includes("MEDIA_DOWNLOAD_HISTORY_FILE = 'xuannian-media-download-history.json'"), 'completed download history must be stored outside the main favorites data');
  const downloadsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'media-downloads.js'), 'utf8');
  const historySanitizer = downloadsSource.slice(downloadsSource.indexOf('function sanitizeMediaDownloadHistory('), downloadsSource.indexOf('function fingerprint('));
  assert(historySanitizer.includes("status === 'completed'") && !historySanitizer.slice(historySanitizer.lastIndexOf('.sort(')).includes('.slice('), 'completed download history must preserve every completed record');
  assert(downloadsSource.includes('fingerprint(stat) === entry.fingerprint') && mainSource.includes('mediaDownloads().list(listOptions)'), 'downloaded files require a matching completion and file identity');
  assert(mainSource.includes('rememberCompletedMediaDownload(completedTask);'), 'completed downloads must be persisted before the renderer is notified');
  assert(mainSource.includes('showMediaDownloadNotification({ status: \'completed\'') && mainSource.includes("new Notification({ title, body, silent: false })"), 'completed downloads must trigger a native XuanNian notification from the real download completion event');
  assert(mainSource.includes("mode: 'video-download'") && mainSource.includes('downloadParsedMediaVideo'), 'video automation must parse before an explicit highest-quality download action');
  assert(mainSource.includes('!isDouyin') && mainSource.includes("automationStage: 'video-download-reparse'"), 'Douyin downloads must never reparse after the original capture session, while other providers retain their existing fallback');
  assert(mainSource.includes('promoteMediaPreviewToLibrary') && mainSource.includes('parsed.capturedLocalPath'), 'a completed temporary preview must become the tracked download fallback when higher qualities fail');
  assert(mainSource.includes('media portal reused cached preview for repeated source'), 'repeated video links should reuse the valid preview cache instead of re-triggering a rate-limited parse');
  assert(mainSource.includes('streamMediaPortalUrlToFile') && mainSource.includes('webContents.session.fetch'), 'captured CDN responses must have a session-aware streaming path when Electron downloadURL does not emit will-download');
  assert(mainSource.includes('fetchNodeMedia') && mainSource.includes('retrying with Node HTTP'), 'Chromium-blocked signed CDN URLs must retry through a streaming Node HTTP transport');
  assert(mainSource.includes('const navigationState = services.provider.mediaPortalInputState;') && mainSource.includes("action === 'ignore-stale'") && mainSource.includes("action === 'wait-for-navigation'"), 'portal navigation failures must stay bound to their original request and must not fail a newer parse');
  assert(mainSource.includes('continueMediaPortalVideoResultWait') && mainSource.includes('shouldExtendMediaPortalVideoResultWait') && mainSource.includes('recoverMediaPortalVideoAutomation') && mainSource.includes('shouldRetryMediaPortalVideoAutomation'), 'long video parses must continue reading the existing result page before a destructive reload recovery');
  assert(mainSource.includes("xhscdn\\.com$/i.test(parsed.hostname)) return 'https://www.xiaohongshu.com/'"), 'XHS CDN downloads must use a Xiaohongshu referer instead of the Seekin page referer rejected by the CDN');
  assert(mainSource.includes('if (referer) headers.Referer = referer;') && mainSource.includes("'User-Agent': userAgent") && mainSource.includes('fetchNodeMedia(url, headers, signal)'), 'the XHS Node HTTP fallback must retain referer and user-agent values outside the Electron fetch try block');
  assert(mainSource.includes('douyinvod\\.com|bytev\\.com|douyinpic\\.com') && mainSource.includes("return 'https://www.douyin.com/'"), 'Douyin CDN downloads must use a Douyin referer instead of the Seekin page referer');
  assert(mainSource.includes('startDirectMediaPortalPreview') && mainSource.includes('startDirectTrackedMediaDownload'), 'direct CDN streaming must support both temporary previews and tracked final downloads');
  assert(mainSource.includes("const hintedKind = ['video', 'audio', 'image']") && mainSource.includes('const textualResponse ='), 'typed media actions must accept generic binary streams without accepting HTML or JSON error pages');
  assert(mainSource.includes('ignored non-media portal download source=') && mainSource.includes('!isDirectMediaActionUrl(safeUrl) && !services.provider.isExpectedMusicDownload(webContents, safeUrl)'), 'only direct media or the active song’s confirmed download link may enter the transfer path');
  assert(mainSource.includes('MEDIA_PREVIEW_MAX_BYTES = 0'), 'Douyin preview caching must retain the selected full media source instead of forcing a lower-quality size-limited file');
  assert(mainSource.includes('isUsableMediaResponseChunk') && mainSource.includes('looksLikeTextualMediaPayload'), 'media streaming must reject HTML or JSON payloads even when a provider labels them as binary');
  assert(mainSource.includes('control: createMediaDownloadControl()') && mainSource.includes('capture.control?.cancel?.()'), 'cancelling a preview must abort its direct network stream');
  assert(mainSource.includes('后台搜索已提交，正在等待下载站返回结果'), 'video parsing must expose the submitted background-search state');
  assert(mainSource.includes('falling back to header-free Electron downloadURL') && mainSource.includes('webContents.downloadURL(safeUrl);'), 'CDN fallback must avoid custom Referer headers that Chromium blocks for XHS signed media URLs');
  assert(mainSource.includes("mode === 'music-search'") && mainSource.includes('sanitizeMusicResults') && mainSource.includes('downloadMediaMusicResult'), 'music automation must return multiple results before downloading the selected version');
  assert(mainSource.includes('media:portalProgress') && mainSource.includes('waitForMediaPortalDownload'), 'media parsing and delayed music downloads must expose real progress states');
  assert(mainSource.includes('findInstalledMusicClient') && mainSource.includes('openHighQualityMusic'), 'high-quality music must prefer an installed cloud-drive client');
  assert(mainSource.includes('resumeMediaPortalAfterVerification') && mainSource.includes('verificationPending: true'), 'music human verification must resume the interrupted task after the user completes the challenge');
  assert(mainSource.includes('preferredName') && mainSource.includes('displayName') && mainSource.includes('receivedFilename'), 'music downloads must use the selected page title instead of provider-generated code filenames');
  assert(mainSource.includes('activeMediaPortalDownloads') && mainSource.includes('backgroundThrottling: false'), 'hidden media workers must remain responsive while active and release after completion');
  assert(mainSource.includes('function destroyMediaPortalView('), 'embedded media browser must have an explicit destruction path');
  assert(mainSource.includes("kind === 'note-category'") && mainSource.includes("action('rename', '修改')") && mainSource.includes("action('delete', '删除'"), 'favorite category names need native rename and delete context-menu actions');
  assert(mainSource.includes("ipcMain.on('ui:setNativeTheme'") && mainSource.includes('nativeTheme.themeSource'), 'native context menus must follow the app color mode');
  assert(mainSource.includes("kind === 'note-category-empty'") && mainSource.includes("action('create', '新建分类')"), 'favorite category blank space needs a native create menu');
  assert(mainSource.includes('history.removeEntryAtIndex(removeIndex)'), 'embedded media history must prune old entries');
  assert(mainSource.includes('await portalSession.clearCache()'), 'oversized embedded website cache must be cleared');
  assert(mainSource.includes("action('batch-delete'"), 'clipboard native context menus need a batch-delete entry');
  assert(mainSource.includes("ipcMain.handle('media:deleteLocalBatch'") && mainSource.includes("status: 'batch-deleted'"), 'media batch deletion must use one native operation and one refresh notification');
  assert(/kind === 'media'[\s\S]*?action\('batch-delete', '批量删除'\)/.test(mainSource), 'media native context menus need a batch-delete entry');
  assert(mainSource.includes("ipcMain.handle('media:openCollection'") && /kind === 'media-folder'[\s\S]*?action\('open-folder', '打开文件夹'\)/.test(mainSource), 'media collection context menus must open their managed folder');
  assert(mediaLibrarySource.includes('async function scanMediaDirectory'), 'local media files must be derived from the selected folders');
  assert(mediaLibrarySource.includes('async function listManagedMediaFiles'), 'media scanning must enumerate only supported media files');
  assert(mediaLibrarySource.includes("MEDIA_LIBRARY_KINDS = Object.freeze(['video', 'audio', 'image'])"), 'the local media library includes downloaded images');
  assert(mediaLibrarySource.includes('async function deleteMediaCollection'), 'media collections need a file-preserving delete path');
  assert(mediaLibrarySource.includes('movePathAcrossVolumes') && mediaLibrarySource.includes('preserved, folders, otherFiles'), 'deleting a media collection must preserve nested folders and non-media files');
  assert(!mediaLibrarySource.includes('收藏夹中包含子文件夹或非媒体文件'), 'complex collection contents must no longer block collection deletion');
  const { VIDEO_PROVIDERS } = require('../src/media-library');
  assert(VIDEO_PROVIDERS.filter(provider => provider.id !== 'douyin').every(provider =>
    provider.portals[0].label === 'Seekin' && provider.portalUrl === provider.portals[0].url));
  assert.equal(VIDEO_PROVIDERS.find(provider => provider.id === 'douyin').autoDownloadQuality, 'highest');
  assert.equal(VIDEO_PROVIDERS.find(provider => provider.id === 'tiktok').portals[1].label, 'DLPanda');
  assert(mainSource.includes("reason: 'provider-server-failed'") && mainSource.includes('seekinProviderRetryCount'), 'the primary provider must retry its explicit server failure before fallback routing begins');
  assert(mediaLibrarySource.includes('function scoreMediaDownloadQualityLabel('), 'highest-quality download selection must use a deterministic quality scorer');
  assert(!mediaLibrarySource.includes('fetch('), 'media library must not call third-party private download APIs');

  const indexSource = pageSources('index.html');
  assert(!indexSource.includes('data-media-kind="image"'), 'the redundant image category must be removed from the media-library selector');
  assert(mainSource.includes("ensureMediaDestination(rootPath, 'image'") && indexSource.includes('<option value="image">图片</option>'), 'cover downloads need the local image filter');
  assert(mainSource.includes("ipcMain.handle('media:clearDownloadHistory'") && indexSource.includes('clearMediaDownloadHistory()'), 'completed download history must support one-click clearing without touching media files');
  assert(indexSource.includes('id="mediaDownloadViewAll"') && indexSource.includes('async function openAllMediaDownloads()') && indexSource.includes("state.media.tab='downloads'") && indexSource.includes("switchView('media',{skipCoach:true})"), 'download history must offer a direct route to the complete downloaded-media list');
  const quickSource = pageSources('quick.html');
  const stickySource = pageSources('sticky.html');
  const wheelSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'wheel-scroll.js'), 'utf8');
  const packageVersion = require('../package.json').version;
  assert(indexSource.includes(`<title>玄念${packageVersion}</title>`), 'main window title must match the packaged version');
  assert(quickSource.includes(`<title>玄念${packageVersion}快捷面板</title>`), 'quick window title must match the packaged version');
  assert(mainSource.includes('autoUpdater.disableDifferentialDownload = true'), 'installed updates must avoid fragile multi-range differential downloads');
  assert(mainSource.includes("retryAction: 'download'") && mainSource.includes('正在自动重试'), 'transient update failures must remain retryable and retry once automatically');
  assert(mainSource.includes('revision = Math.max(0, Number(updateState.revision || 0)) + 1'), 'update state broadcasts must carry a monotonically increasing revision');
  assert(mainSource.includes('hasKnownAppUpdate()'), 'a known newer version must remain directly downloadable even if its status is stale');
  assert(indexSource.includes("const retryDownload=status==='error'&&update.retryAction==='download'&&!!update.version") && indexSource.includes("retryDownload?'重试下载'"), 'an interrupted update download must render a retry-download action');
  assert(indexSource.includes("const shouldDownload=status==='available'||(status==='error'&&state.update?.retryAction==='download'"), 'retry-download must call the download path instead of checking again');
  assert(indexSource.includes('function effectiveUpdateStatus(') && indexSource.includes('function applyUpdateState('), 'the update dialog must normalize newer versions and reject stale asynchronous state');
  const mediaStyleSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'media-library.css'), 'utf8');
  assert(indexSource.includes('id="mediaBrowserSurface"'), 'media download sites must have an embedded browser surface');
  assert(indexSource.includes('id="mediaDirectShell"') && /id="mediaBrowserShell" hidden/.test(indexSource), 'download websites must be hidden behind the background task status by default');
  assert(indexSource.includes('id="mediaVideoPreview"') && indexSource.includes('id="mediaDownloadVideo"') && indexSource.includes('id="mediaDownloadFavoriteVideo"'), 'parsed videos need an inline preview with download actions below it');
  assert(/id="mediaVideoPreview"[^>]*\bcontrols\b/.test(indexSource) && !indexSource.includes('id="mediaVideoSeek"') && !mediaStyleSource.includes('.media-video-progress'), 'video previews must use the native media control bar without a duplicate custom control');
  assert(indexSource.includes('id="mediaVideoSourceDuration"') && indexSource.includes('下载站实际返回文件的总时长'), 'video previews must identify the actual duration supplied by the download provider');
  assert(indexSource.includes('controlslist="nodownload noremoteplayback"'), 'native preview downloads must not bypass XuanNian download tracking');
  assert(mainSource.includes('video.controls = true;') && mainSource.includes("video.setAttribute('aria-label', '预览视频')") && !mainSource.includes("const progress = document.createElement('div')"), 'embedded previews must use the browser-native video controls');
  assert(mainSource.includes("view.webContents.on('enter-html-full-screen'") && mainSource.includes('mediaPortalHtmlFullscreen'), 'embedded native fullscreen must expand the media view to the full application window');
  assert(mainSource.includes("permission === 'fullscreen'") && mainSource.includes('setPermissionCheckHandler') && mainSource.includes("mediaPortalPresentationMode === 'preview'"), 'native fullscreen permission must be granted only to the main app and active embedded preview');
  assert(mediaStyleSource.includes('.media-portal-stage{position:relative;flex:1;min-height:0') && mediaStyleSource.includes('.media-video-frame{flex:1 1 0;min-height:96px') && mediaStyleSource.includes('@media (max-height:650px)'), 'video preview and lower actions must shrink into the available small-window height');
  assert(mainSource.includes("url.startsWith('blob:')") && mainSource.includes("electronSession.on('will-download', (event, item, webContents)") && mainSource.includes('target.pendingStart?.finish({ ok: true, filename })'), 'parsed blob videos must start through the tracked Electron download session');
  assert(indexSource.includes('id="mediaVideoQualitySelect"') && indexSource.includes('selectedActionId') && indexSource.includes("downloadParsedMediaVideo(favorite?'favorite':'download',collection,selectedAction?.id||selectedQualityIndex)"), 'Douyin media actions and legacy quality choices must reach the native download bridge');
  assert(mainSource.includes("{ id: 'video', label: '视频', kind: 'video' }") && mainSource.includes("{ id: 'backup', label: '备用下载', kind: 'video' }") && mainSource.includes("{ id: 'audio', label: '音频', kind: 'audio' }") && mainSource.includes("{ id: 'image', label: '封面图片', kind: 'image' }"), 'Douyin results must expose four plain download item labels');
  assert(mainSource.includes('await movePathAcrossVolumes(sourcePath, destination);') && mainSource.includes("parsed.capturedLocalPath = '';"), 'completed preview caches must move into the selected library instead of being downloaded or copied again');
  assert(mainSource.includes('resolveBilibiliProgressiveOptions') && mainSource.includes('bilibiliProgressiveOptions') && mainSource.includes('selectedQualityIndex'), 'Bilibili downloads must expose only actually returned qualities and honor the selected option');
  assert(mainSource.includes('bilibiliPlaybackAccess') && mainSource.includes("cookies.get({ url: 'https://www.bilibili.com/' })") && mainSource.includes('bilibili-login-required'), 'Bilibili member videos must use the persistent authenticated session and reject preview-only responses');
  assert(mainSource.includes("ipcMain.handle('media:bilibiliSessionStatus'") && indexSource.includes('startBilibiliLoginMonitor') && indexSource.includes('已自动返回并重新解析'), 'Bilibili login completion must automatically return to the operation page and retry the original link');
  assert(mainSource.includes('redirect_url') && mainSource.includes('Bilibili BV maps to episode'), 'Bilibili BV links that redirect to bangumi episodes must use the episode playback endpoint');
  assert(mainSource.includes("ipcMain.handle('media:deleteDownloadHistoryItem'"), 'completed download records must support deleting their local files');
  assert(mainSource.includes("ipcMain.handle('media:setDownloadTaskPaused'") && indexSource.includes('data-download-task-pause'), 'active downloads must expose pause/resume before deletion');
  assert(!indexSource.includes('id="mediaMusicFormats"') && indexSource.includes('id="mediaMusicResults"'), 'music results must not restore obsolete global format controls');
  assert(indexSource.includes('data-music-action="lyrics"') && indexSource.includes('data-music-action="download"') && indexSource.includes('data-music-action="favorite"') && !indexSource.includes('data-music-format-choice'), 'each music result must expose lyrics, direct download and favorite-download actions without a misleading quality chooser');
  assert(indexSource.includes('class="black-btn media-music-favorite-button"') && indexSource.includes('aria-label="下载并收藏"') && indexSource.includes("iconSvg('bookmark')"), 'favorite-download must use an accessible bookmark icon without changing its action');
  assert(indexSource.includes("api.showItemContextMenu('music-search-result'") && mainSource.includes("kind === 'music-search-result'"), 'right-clicking a music search result must expose playback, download, favorite-download and lyrics actions');
  assert(mainSource.includes("ipcMain.handle('media:downloadMusicLyrics'") && mainSource.includes('extractGequbaoLyrics') && mainSource.includes("ensureMediaDestination(downloadPath, 'audio')"), 'lyrics must be extracted from the selected result and saved beside downloaded music');
  assert(mainSource.includes('rememberCompletedMediaDownload(completedTask)') && mainSource.includes("taskId = `lyrics-${Date.now()}") && mainSource.includes("notifyMediaDownloadProgress(progressTask('downloading'))"), 'lyrics downloads must use the visible tracked-download pipeline and persist completed history');
  assert(mediaLibrarySource.includes("'ape', 'lrc'") && mediaLibrarySource.includes('lyrics: isLyricsPath(entry.name)') && indexSource.includes("?'lyrics':item.kind") && indexSource.includes('mediaKindLabel(kind)') && indexSource.includes("lyrics:'歌词'"), 'downloaded LRC files must appear in the music list as lyrics');
  assert(indexSource.includes('canFavorite:!(item.lyrics') && mainSource.includes("options.canFavorite !== false") && mediaLibrarySource.includes("if (isLyricsPath(source)) return { ok: false"), 'lyrics must not expose or accept favorite actions');
  assert(indexSource.includes('mediaKindIcon(kind)') && indexSource.includes("lyrics?'打开歌词':'打开文件'") && indexSource.includes("kind==='lyrics'") && mediaStyleSource.includes('.media-kind.lyrics'), 'lyrics rows must use a distinct document icon and color treatment');
  assert(mainSource.includes('async function openLocalFile(target, taskId)') && mainSource.includes("{ command: 'notepad.exe'") && mainSource.includes("args: ['-a', 'TextEdit', target]") && mainSource.includes('if (isLyricsPath(target) && await openLyricsInTextEditor(target))'), 'lyrics must open in a text editor without relying on an LRC file association');
  assert(indexSource.includes('data-music-preview=') && indexSource.includes('data-music-preview-audio') && indexSource.includes('previewMediaMusicVersion'), 'each music result must support inline playback with a seekable native audio control');
  assert(indexSource.includes('MEDIA_PORTAL_HEALTH_KEY') && indexSource.includes('recordMediaPortalFailure') && indexSource.includes('MEDIA_PORTAL_IMMEDIATE_DAILY_FAILURES') && indexSource.includes('nextHealthyMediaPortalIndex'), 'verified site failures must be skipped for the rest of the local day without treating one content failure as a site outage');
  assert(!indexSource.includes('高清音质') && indexSource.includes('handleMediaMusicResultAction(Number(action.dataset.musicIndex),action.dataset.musicAction)'), 'music result actions must route directly without exposing an unverified high-quality option');
  assert(!mainSource.includes('startMediaExternalAudioTracker') && !mainSource.includes('importExternalAudioTracker') && !mainSource.includes('listMediaCollections(directories.downloadPath'), 'never import browser or client downloads');
  assert(mainSource.includes("mediaPortalPendingTask(job, 'queued'") && mainSource.includes("mediaPortalPendingTask(job, 'preparing'") && mainSource.includes('claimMediaPortalTaskId'), 'ordinary music downloads must use one visible task from enqueue through the real file transfer');
  assert(!mediaLibrarySource.includes('scanMediaDirectory(downloadDirectory') && downloadsSource.includes('external-media-'), 'shared folders and old external imports must stay out of downloads');
  assert(indexSource.includes('id="mediaVideoManualPortal"') && indexSource.includes('id="mediaMusicManualPortal"') && indexSource.includes('offerMediaManualPortal'), 'media pages must expose a conditional original-site control after automatic handling fails');
  assert(indexSource.includes("const nextIndex=currentIndex+1<routes.length?currentIndex+1:-1") && indexSource.includes("let portalIndex=Number.isInteger(routeSelection)?routeSelection:0"), 'each video request must actually try the primary route and every configured fallback before manual handling');
  assert(mediaStyleSource.includes('.media-manual-portal{width:28px;height:28px;margin-left:auto') && indexSource.includes("video.hidden=false") && indexSource.includes("music.hidden=false"), 'manual-site controls must remain visible at the right edge without changing automatic fallback behavior');
  assert(indexSource.includes('id="mediaAutomationProgress"') && indexSource.includes('onMediaPortalProgress'), 'native media pages must display parser and countdown progress');
  assert(mediaStyleSource.includes('.media-music-results{flex:1;min-height:0;overflow:auto;') && indexSource.includes('id="mediaMusicPlayer"') && indexSource.includes('id="mediaMusicPlayerAudio"'), 'music results must scroll above the persistent audio controls');
  assert(indexSource.includes('id="mediaClearVideoInput"') && indexSource.includes('id="mediaClearMusicInput"') && indexSource.includes('clearMediaLaunchInput') && mediaStyleSource.includes('.media-launch-clear'), 'video and music inputs must expose in-field clear actions that reset stale results');
  assert(indexSource.includes('id="noteSidebarResizeHandle"') && indexSource.includes('bindNoteSidebarResize') && indexSource.includes('NOTE_SIDEBAR_WIDTH_KEY'), 'the favorite-category divider must resize horizontally and persist its width');
  assert(stickySource.includes('.project-slot{flex:1;min-width:0;height:100%') && stickySource.includes('-webkit-app-region:drag') && stickySource.includes('button,input,textarea,select'), 'the sticky title bar must remain draggable around the interactive category selector and action buttons');
  assert(indexSource.includes('.modal-backdrop.note-editor-backdrop{inset:1px 1px 1px 63px') && indexSource.includes('class="center-title-modal note-editor-pane"') && indexSource.includes("`,'note-editor')"), 'the favorite editor must fill the workspace to the right of the main navigation rail');
  assert(/id="mediaDirectShell"[\s\S]*?id="mediaAutomationProgress"/.test(indexSource) && indexSource.includes("const visible=progress.status==='running'"), 'media progress must stay in the content area and disappear immediately after success or failure');
  assert(indexSource.includes('id="mediaDownloadBubble"'), 'download progress must remain visible in the main window');
  assert(['downloads','favorites'].every(tab=>indexSource.includes('data-media-filter="'+tab+'"')) && indexSource.includes('function setMediaLocalKind(') && indexSource.includes('<option value="all">全部类型</option>'), 'each local list needs its own type filter with an all option');
  assert(!/id="mediaKind(Home|Toggle|Menu)"/.test(indexSource) && /data-media-kind="audio"[\s\S]*?搜音乐[\s\S]*?data-media-kind="video"[\s\S]*?解析视频/.test(indexSource) && indexSource.includes("setMediaTab('portal',{focus:true})"), 'both online shortcuts must open their inputs directly from every local view');
  assert(/class="media-nav-left"[\s\S]*?id="mediaTabs"[\s\S]*?data-media-tab="downloads"[\s\S]*?data-media-tab="favorites"/.test(indexSource), 'downloaded media and favorites must form a left-side group in that order');
  assert(/data-media-tab="downloads"[\s\S]*?<svg[\s\S]*?<span>已下载<\/span>/.test(indexSource) && /data-media-tab="favorites"[\s\S]*?<svg[\s\S]*?<span>我的收藏<\/span>/.test(indexSource), 'downloaded and favorite tabs must include distinguishing icons');
  assert(indexSource.includes('data-download-task-delete') && indexSource.includes('handleMediaDownloadTaskDoubleClick') && indexSource.includes('handleMediaDownloadTaskContextMenu'), 'download history must support delete, double-click open, and file context actions');
  assert(indexSource.includes("action('open','打开文件',fileActionIcon('open'))") && indexSource.includes("p.open.title=lyrics?'打开歌词':'打开文件'") && indexSource.includes('api.openPath(filePath,taskId)') && indexSource.includes('id="mediaInlineAudio"'), 'inline audio must keep the separate system open action');
  assert(indexSource.includes("['queued','paused','interrupted'].includes(task.status)") && indexSource.includes('api.cancelMediaDownloadTask(task.id)') && indexSource.includes('knownSize'), 'queued, paused and interrupted downloads must expose a removable task action and show the size when known');
  assert(indexSource.includes('bindReliableMediaButton') && mainSource.includes('!parsed.embeddedPreview') && mediaStyleSource.includes('display:inline-flex;align-items:center;justify-content:center'), 'video actions must hide the native browser layer and use their full visible button bounds');
  assert(indexSource.includes('id="createMediaCollectionFromPicker"') && indexSource.includes("api.createMediaCollection('favorites',kind,name)"), 'the favorite collection picker must support creating and selecting a new category');
  assert(indexSource.includes("api.setMediaBrowserBounds({},false,'browser')") && indexSource.includes('collection=await showMediaCollectionPicker'), 'embedded video must yield to the favorite collection picker');
  assert(/class="media-nav-right"[\s\S]*?id="mediaDownloadBubble"/.test(indexSource), 'the download record bubble must remain in the right-side navigation group');
  assert(!indexSource.includes('data-media-tab="portal"'), 'the redundant media download tab must be removed');
  assert(indexSource.includes('id="mediaDownloadsSearch"') && indexSource.includes('id="mediaFavoritesSearch"'), 'downloaded and favorite media lists need search fields');
  assert(/class="media-list-footer"><span[^>]+id="mediaDownloadsSummary"/.test(indexSource) && /class="media-list-footer"><span[^>]+id="mediaFavoritesSummary"/.test(indexSource), 'each library list needs its own count footer');
  assert(indexSource.includes('function normalizeMediaDownloadHistory('), 'renderer must restore persisted completed-download history');
  assert(indexSource.includes("api.showItemContextMenu('note-category'"), 'right-clicking a favorite category must open its management menu');
  assert(indexSource.includes("api.showItemContextMenu('note-category-empty')"), 'right-clicking favorite category blank space must open its create menu');
  assert(indexSource.includes('api.setNativeTheme(actual)'), 'theme changes must be forwarded to native context menus');
  assert(indexSource.includes('async function deleteCategory(') && indexSource.includes('return deleteCategory(false,id)'), 'favorite category deletion must reuse a guarded data operation');
  assert(indexSource.includes('id="settingMediaDownloadPath"') && indexSource.includes('id="settingMediaFavoritePath"'), 'media paths must live in settings');
  assert(!indexSource.includes('id="clearMediaCache"') && !indexSource.includes('function clearMediaCache('), 'media temporary storage must not expose bulk cache deletion');
  assert(!indexSource.includes('id="mediaDownloadCollections"'), 'downloaded media must not be split into categories');
  assert(indexSource.includes('function showMediaCollectionPicker('), 'favoriting media must ask for a target category');
  assert(indexSource.includes("const MEDIA_LIBRARY_OVERSCAN=10"), 'media lists must render a bounded viewport buffer');
  assert(indexSource.includes("spacer:'media-virtual-spacer'") && indexSource.includes("function mountRowWindow("), 'media lists must use virtual top and bottom spacers');
  assert(indexSource.includes("addEventListener('drop',handleMediaFavoriteDrop)") && indexSource.includes("addEventListener('drop',handleMediaFavoriteListDrop)"), 'favorite media must support drag-and-drop categorization and ordering');
  assert(indexSource.includes('MEDIA_FAVORITE_ORDER_KEY') && indexSource.includes('updateMediaFavoriteOrder('), 'favorite media order must persist across view changes and restarts');
  const createBridge = require('node:vm').runInNewContext(
    fs.readFileSync(path.join(__dirname, '../src/ui/index/bridge.js'), 'utf8') + '\ncreateUnifiedAPI');
  const native = { getFileThumbnail(file, size) { assert.equal(this, native); return [file, size.width]; } };
  const fallback = { getFileThumbnail() { return 'preview'; } };
  assert.deepStrictEqual(createBridge(native, fallback).getFileThumbnail('test.png', { width: 96 }), ['test.png', 96]);
  assert.equal(createBridge({}, fallback).getFileThumbnail(), 'preview');
  assert(indexSource.includes('<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5"></circle><path d="m15 15 5 5"></path></svg>'), 'full-disk search navigation must use a plain magnifying-glass icon');
  assert(!indexSource.includes('<path d="M4 4h5"></path><path d="M4 4v5"></path>'), 'full-disk search navigation must not include the old corner mark');
  assert(indexSource.includes('id="mediaView"'), 'main window must expose the media library view');
  assert(mainSource.includes('keepMediaPortalWorkerVisible') && mainSource.includes('visibilityRetryCount'), 'hidden media automation must emulate a visible page and retry delayed music results without a manual toggle');
  assert(mainSource.includes('mediaPortalPreviewCapture'), 'video parsing must capture same-session previews from provider download actions');
  assert(mainSource.includes('scheduleMediaPortalVisibilityNudge') && mainSource.includes('MEDIA_PORTAL_MUSIC_WAKE_MAX = 3') && mainSource.includes('view.webContents.capturePage'), 'first music search must visibly paint and wake the provider up to three times without user interaction');
  assert(mainSource.includes('CAPTCHA cannot and must not be automated') && mainSource.includes('verificationPending: true') && !mainSource.includes('music verification visibility retry'), 'first-use Cloudflare verification must be handed to the user immediately and resume the preserved portal session afterward');
  assert(mainSource.includes('Number(state.visibilityRetryCount || 0) < 2'), 'music search must retry result extraction twice after the staged visibility wakeups');
  assert(indexSource.includes("addEventListener('dblclick',event=>") && indexSource.includes('.media-music-result[data-music-index]'), 'music search rows must support double-click preview playback');
  assert(mainSource.includes('MEDIA_PREVIEW_MAX_AGE_MS') && mainSource.includes('mediaPreviewCachePath') && mainSource.includes('setMediaPortalPresentationMode'), 'captured previews must use a one-day managed cache and render inside the media stage');
  assert(indexSource.includes("state.fileSearch.clickTimer=setTimeout(()=>performFileSearchAction('copy',index,clickedPath),220)"), 'single-click copy must stay bound to the original file while rows refresh');
  assert(indexSource.includes("api.showFileContextMenu(item.path)"), 'full-disk results must expose the local file context menu');
  assert(indexSource.includes('row.draggable=true;') && indexSource.includes('row.dataset.fileIndex=index;'), 'full-disk result rows must be draggable');
  assert(indexSource.includes("[['downloads','Downloads'],['favorites','Favorites']]") &&
    indexSource.includes("addEventListener('dragstart',event=>handleMediaFileDragStart(event,tab))") &&
    indexSource.includes("addEventListener('dragleave',handleMediaFavoriteWindowDragLeave)"),
    'both media lists must use the native drag handler, with internal favorite drag support');
  assert(indexSource.includes('function beginNativeFileDrag(') && indexSource.includes('api.startFileDrag?.(filePath,taskId)') && indexSource.includes('handleMediaDownloadTaskDragStart'), 'renderer file drags must cross the preload bridge');
  assert(indexSource.includes('id="startClipboardBatchDelete"') && indexSource.includes('id="selectAllClipboardBatchDelete"') && indexSource.includes('id="confirmClipboardBatchDelete"') && indexSource.includes('id="cancelClipboardBatchDelete"'), 'clipboard toolbar must expose select-all, enter, confirm, and cancel batch-delete controls');
  assert(indexSource.includes('clipboardBatchDelete: {active:false,selectedIds:new Set(),revision:0,busy:false}'), 'clipboard batch selection must use persistent in-memory state');
  assert(indexSource.includes('function toggleClipboardBatchSelectAll()') && indexSource.includes('const visibleIds=filteredRecords().map'), 'clipboard select-all must operate on the current filtered result set');
  assert(indexSource.includes("else if(action==='batch-delete') startClipboardBatchDelete(record?.id)"), 'right-click batch delete must enter selection mode with the clicked record selected');
  assert(indexSource.includes('state.records=await api.saveRecords(state.records.filter(item=>!selectedSet.has(item.id)),selectedIds)')
    && indexSource.includes('nativeApi.deleteRecords(removedIds)'), 'batch deletion must remove only selected ids in one write');
  assert(indexSource.includes('data-media-batch-select-all="downloads"') && indexSource.includes('data-media-batch-select-all="favorites"'), 'downloaded and favorite media panels must expose select-all controls');
  assert(indexSource.includes('function confirmMediaBatchDelete(tab)') && indexSource.includes('api.deleteLocalMediaBatch('), 'media batch deletion must persist through the native bulk API');
  assert(indexSource.includes('batchDelete:{') && indexSource.includes('selectedPaths:new Set()'), 'media batch selection must persist independently of virtual rows');
  assert(indexSource.includes("state.media.refreshTimer=setInterval"), 'local media deletion checks must run only while the local media view is active');
  const rowHeight=Number(indexSource.match(/const MEDIA_LIBRARY_ROW_HEIGHT=(\d+);/)?.[1]);
  assert(rowHeight>=56&&mediaStyleSource.includes('.media-row{height:'+rowHeight+'px'), 'virtual media row height must equal the CSS row height');
  assert(indexSource.includes('const FILE_THUMBNAIL_PREFETCH_ROWS = 10'), 'file thumbnails must prefetch exactly ten rows below the viewport');
  assert(indexSource.includes('const FILE_THUMBNAIL_MAX_PENDING_REQUESTS = 9'), 'abandoned native thumbnail requests must remain bounded');
  assert(indexSource.includes('function fileThumbnailWindowRange('), 'file thumbnail loading must use a bounded result-index window');
  assert(indexSource.includes('scheduleVisibleFileThumbnails();'), 'thumbnail work must be deferred until after result rendering');
  const thumbnailQueueStart = indexSource.indexOf('function queueVisibleFileThumbnails()');
  const thumbnailQueueEnd = indexSource.indexOf('\nfunction scheduleVisibleFileThumbnails', thumbnailQueueStart);
  const thumbnailQueueSource = indexSource.slice(thumbnailQueueStart, thumbnailQueueEnd);
  assert(thumbnailQueueStart >= 0 && thumbnailQueueEnd > thumbnailQueueStart, 'file thumbnail queue implementation was not found');
  assert(!thumbnailQueueSource.includes('querySelectorAll'), 'thumbnail scheduling must not scan rendered DOM nodes');
  assert(thumbnailQueueSource.includes('fileThumbnailQueue.length=0'), 'scrolling must rebuild the queue around the latest viewport');
  assert(thumbnailQueueSource.includes('fileThumbnailActiveReleases.entries()'), 'active tasks outside the latest viewport must release their scheduling slots');
  assert(indexSource.includes('scheduleFileThumbnailRetry(task);'), 'visible thumbnail failures must automatically retry without user scrolling');
  assert(indexSource.includes('FILE_THUMBNAIL_RETRY_DELAYS_MS'), 'thumbnail retries must use bounded backoff');
  assert(indexSource.includes("marker.textContent='不可预览';"), 'failed media previews must show an explicit unavailable label');
  assert(indexSource.includes('fileThumbnailUnavailableKeys.delete(key);'), 'a later successful preview must clear its unavailable label');
  assert(indexSource.includes("if(!fileThumbnailDesiredKeys.has(task.key)) return;"), 'ignored thumbnail results must not enter cache');
  for (const [name, source] of [['main', indexSource], ['quick', quickSource], ['sticky', stickySource]]) {
    assert(source.includes('<script src="src/wheel-scroll.js"></script>'), `${name} window must load wheel scrolling support`);
    assert(source.includes('XuanNianWheelScroll?.bind'), `${name} window must bind wheel scrolling support`);
  }
  assert(wheelSource.includes('event.defaultPrevented'), 'wheel fallback must preserve handlers that already consumed the event');
  assert(wheelSource.includes('surface.scrollTop !== pending.before'), 'wheel fallback must not duplicate native browser scrolling');
  assert(!wheelSource.includes('event.preventDefault()'), 'wheel fallback must remain passive and preserve native smooth scrolling');

  console.log('performance smoke checks passed');
}

run().catch((error) => {
  Module._load = originalModuleLoad;
  console.error(error);
  process.exitCode = 1;
});
