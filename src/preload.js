const { contextBridge, ipcRenderer, clipboard, webUtils } = require('electron');

let cache = null;
let cacheLoadPromise = null;
let cacheGeneration = 0;

function invalidateCache() {
  cacheGeneration += 1;
  cache = null;
  cacheLoadPromise = null;
}

async function load() {
  if (cache) return cache;
  if (cacheLoadPromise) return cacheLoadPromise;
  const generation = cacheGeneration;
  let trackedPromise;
  trackedPromise = ipcRenderer.invoke('data:load')
    .then((data) => {
      if (generation !== cacheGeneration) return load();
      cache ??= data;
      return cache;
    })
    .finally(() => {
      if (cacheLoadPromise === trackedPromise) cacheLoadPromise = null;
    });
  cacheLoadPromise = trackedPromise;
  return trackedPromise;
}

// The page can only call the explicit methods below, never choose a channel.
const invoke = channel => (...args) => ipcRenderer.invoke(channel, ...args);
async function mutate(channel, ...args) {
  try { return await ipcRenderer.invoke(channel, ...args); }
  finally { invalidateCache(); }
}
const readField = key => async () => (await load())[key] || [];
const saveField = key => async rows => Array.isArray(rows)
  ? (await mutate('data:save', { [key]: rows })).data[key] : readField(key)();
function changeNote(collection, action, id, patch, single = false) {
  return mutate('notes:change', { collection, action, id, patch, single });
}
const editGroup = field => (action, id, patch) => mutate('collections:change', { field, action, id, patch });
const categories = editGroup('noteProjects');
const stickyGroups = editGroup('stickyProjects');
const ideaGroups = editGroup('inspirationCategories');
const ideas = editGroup('inspirations');

// Do not leak Electron's privileged IPC event through the bridge. The same
// cleanup handle works for an ordinary listener and a one-shot subscription.
function listen(channel, callback, { invalidate = false, once = false } = {}) {
  const listener = (_event, ...args) => {
    if (invalidate) invalidateCache();
    return callback(...args);
  };
  ipcRenderer[once ? 'once' : 'on'](channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
const subscribe = (channel, map = value => value) => callback =>
  listen(channel, value => callback(map(value)));
const payload = channel => subscribe(channel, value => value || {});

contextBridge.exposeInMainWorld('nativeAPI', {
  platform: process.platform,
  getRecords: readField('records'),
  saveRecords: records => mutate('records:save', records),
  addRecord: record => mutate('records:edit', 'add', record),
  deleteRecord: id => mutate('records:edit', 'remove', [id]),
  deleteRecords: ids => mutate('records:edit', 'remove', ids),
  copyText: (text) => ipcRenderer.invoke('clipboard:copyText', String(text || '')),
  copyFileToClipboard:
    (filePath, action = 'copy', text = '') => ipcRenderer.invoke('clipboard:copyFile', filePath, action, text || ''),
  copyImage: invoke('clipboard:copyImage'),
  startImageDrag(dataUrl, name = '') {
    ipcRenderer.send('sticky:startImageDrag', dataUrl || '', name || '');
    return true;
  },
  localizeAttachmentsForCopy:
    (attachments = [], scope = 'notes') => ipcRenderer.invoke('attachments:localizeForCopy', Array.isArray(attachments) ? attachments : [], scope || 'notes'),
  getFileIcon: (filePath) => ipcRenderer.invoke('file:getIcon', filePath || ''),
  getFileThumbnail: (filePath, size = {}) => ipcRenderer.invoke('file:getThumbnail', filePath || '', size || {}),
  showFileContextMenu:
    (filePath, taskId = '') => ipcRenderer.invoke('file:showContextMenu', filePath || '', taskId),
  showItemContextMenu:
    (kind, options = {}) => ipcRenderer.invoke('ui:showItemContextMenu', String(kind || ''), options || {}),
  startFileDrag: (filePath, taskId = '') => ipcRenderer.invoke('file:startDrag', filePath || '', taskId),
  setNativeTheme(theme = 'system') {
    ipcRenderer.send('ui:setNativeTheme', String(theme || 'system'));
    return true;
  },
  getNoteProjects: readField('noteProjects'),
  addNoteProject: project => categories('add', null, project),
  updateNoteProject: (id, patch) => categories('update', id, patch),
  deleteNoteProject: id => categories('delete', id),
  reorderNoteProjects: ids => categories('reorder', null, ids),
  getNotes: readField('notes'),
  saveNotes: saveField('notes'),
  addNote: note => changeNote('notes', 'add', '', note),
  updateNote: (id, patch) => changeNote('notes', 'update', id, patch),
  deleteNote: id => changeNote('notes', 'delete', id),
  reorderNotes: (projectId, ids) => mutate('notes:reorder', projectId, ids),

  saveStickyEditor: (source, id, patch) => changeNote(source === 'sticky' ? 'stickyNotes' : 'notes',
    id ? 'update' : 'add', id, patch, true),
  getStickyNotes: readField('stickyNotes'),
  saveStickyNotes: saveField('stickyNotes'),
  addStickyNote: note => changeNote('stickyNotes', 'add', '', note),
  updateStickyNote: (id, patch) => changeNote('stickyNotes', 'update', id, patch),
  deleteStickyNote: id => changeNote('stickyNotes', 'delete', id),
  getStickyProjects: readField('stickyProjects'),
  addStickyProject: project => stickyGroups('add', null, project),
  updateStickyProject: (id, patch) => stickyGroups('update', id, patch),
  deleteStickyProject: id => stickyGroups('delete', id),
  reorderStickyProjects: ids => stickyGroups('reorder', null, ids),
  reorderStickyNotes: (projectId, ids) => mutate('collections:change',
    { field: 'stickyNotes', action: 'reorder', id: projectId, patch: ids }),

  getInspirations: readField('inspirations'),
  saveInspirations: saveField('inspirations'),
  getInspirationCategories: readField('inspirationCategories'),
  addInspirationCategory: category => ideaGroups('add', null, category),
  updateInspirationCategory: (id, patch) => ideaGroups('update', id, patch),
  deleteInspirationCategory: id => ideaGroups('delete', id),
  reorderInspirationCategories: ids => ideaGroups('reorder', null, ids),
  addInspiration: (content, attachments = [], categoryId = null) =>
    ideas('add', null, { content, attachments, categoryId }),
  updateInspiration: (id, content, expandedContent, attachments) =>
    ideas('update', id, { content, expandedContent, attachments }),
  toggleInspirationFavorite: id => ideas('toggle', id),
  moveInspiration: (id, categoryId) => ideas('move', id, categoryId),
  reorderInspirations: ids => ideas('reorder', null, ids),
  deleteInspiration: id => ideas('delete', id),

  async getSettings() {
    return (await load()).settings;
  },
  getOpenAtLogin: () => ipcRenderer.invoke('settings:getOpenAtLogin'),
  getShortcutIssues: () => ipcRenderer.invoke('settings:shortcutIssues'),
  setOpenAtLogin: (enabled) => ipcRenderer.invoke('settings:setOpenAtLogin', enabled),
  saveSettings: patch => mutate('settings:save', patch),
  getUpdateState: invoke('update:getState'),
  getFileSearchStatus: (force = false) => ipcRenderer.invoke('search:status', force === true),
  initializeFileSearch: invoke('search:initialize'),
  searchFiles: (query, options = {}) => ipcRenderer.invoke('search:query', String(query || ''), options || {}),
  cancelFileSearch: invoke('search:cancel'),
  yunxInspect: body => ipcRenderer.invoke('yunx:inspect', body || {}),
  yunxParse: body => ipcRenderer.invoke('yunx:parse', body || {}),
  yunxBrowse: body => ipcRenderer.invoke('yunx:browse', body || {}),
  yunxDownload: body => ipcRenderer.invoke('yunx:download', body || {}),
  yunxPreview: body => ipcRenderer.invoke('yunx:preview', body || {}),
  yunxStatus: body => ipcRenderer.invoke('yunx:status', body || {}),
  yunxStop: body => ipcRenderer.invoke('yunx:stop', body || {}),
  yunxAccount: body => ipcRenderer.invoke('yunx:account', body || {}),
  resolveMediaVideoProvider: (value) => ipcRenderer.invoke('media:resolveVideoProvider', value || ''),
  getMediaMusicSearchUrl: (keyword) => ipcRenderer.invoke('media:musicSearchUrl', keyword || ''),
  getMediaConfig: invoke('media:getConfig'),
  listLocalMedia: (options = {}) => ipcRenderer.invoke('media:listLocal', options || {}),
  favoriteLocalMedia:
    (filePath, collection = '') => ipcRenderer.invoke('media:favoriteLocal', filePath || '', collection || ''),
  createMediaCollection:
    (location, kind, name) => ipcRenderer.invoke('media:createCollection', location || 'downloads', kind || 'video', name || ''),
  renameMediaCollection:
    (location, kind, currentName, nextName) => ipcRenderer.invoke('media:renameCollection', location || 'downloads', kind || 'video', currentName || '', nextName || ''),
  deleteMediaCollection:
    (location, kind, name) => ipcRenderer.invoke('media:deleteCollection', location || 'downloads', kind || 'video', name || ''),
  openMediaCollection:
    (location, kind, name) => ipcRenderer.invoke('media:openCollection', location || 'downloads', kind || 'video', name || ''),
  moveLocalMedia:
    (filePath, location, collection = '') => ipcRenderer.invoke('media:moveLocal', filePath || '', location || 'downloads', collection || ''),
  deleteLocalMedia:
    (filePath, location) => ipcRenderer.invoke('media:deleteLocal', filePath || '', location || 'downloads'),
  deleteLocalMediaBatch:
    (filePaths, location) => ipcRenderer.invoke('media:deleteLocalBatch', Array.isArray(filePaths) ? filePaths : [], location || 'downloads'),
  deleteMediaDownloadHistoryItem:
    (taskId, recordOnly = false, snapshot) => ipcRenderer.invoke('media:deleteDownloadHistoryItem', taskId || '', !!recordOnly, snapshot),
  deleteMediaDownloadHistoryBatch:
    (taskIds, recordOnly = false, snapshot) => ipcRenderer.invoke('media:deleteDownloadHistoryBatch', Array.isArray(taskIds) ? taskIds : [], !!recordOnly, snapshot),
  mediaFileAction: invoke('media:fileAction'),
  clearMediaDownloadHistory: invoke('media:clearDownloadHistory'),
  cancelMediaDownloadTask: (taskId) => ipcRenderer.invoke('media:cancelDownloadTask', taskId || ''),
  setMediaDownloadTaskPaused:
    (taskId, paused = true) => ipcRenderer.invoke('media:setDownloadTaskPaused', taskId || '', !!paused),
  openMediaPortal:
    (url, downloadTarget = 'download', sourceText = '', autoSubmit = false, collection = '', qualityPreference = '', automationMode = '', originalSourceText = '') => ipcRenderer.invoke('media:openPortal', url || '', downloadTarget || 'download', sourceText || '', !!autoSubmit, collection || '', qualityPreference || '', automationMode || '', originalSourceText || ''),
  resetMediaPortal: (kind = '') => ipcRenderer.invoke('media:resetPortal', kind === 'audio' ? 'audio' : 'video'),
  getBilibiliSessionStatus: invoke('media:bilibiliSessionStatus'),
  async downloadParsedMediaVideo(downloadTarget = 'download', collection = '', selection = 0) {
    const normalizedSelection = typeof selection === 'string' ? selection : Math.max(0, Number(selection) || 0);
    return ipcRenderer.invoke('media:downloadParsedVideo', downloadTarget || 'download', collection || '', normalizedSelection);
  },
  resumeMediaPortalAfterVerification: invoke('media:resumeAfterVerification'),
  downloadMediaMusicResult:
    (url, downloadTarget = 'download', collection = '', preferredName = '') => ipcRenderer.invoke('media:downloadMusicResult', url || '', downloadTarget || 'download', collection || '', preferredName || ''),
  previewMediaMusicResult: (url) => ipcRenderer.invoke('media:previewMusicResult', url || ''),
  downloadMediaMusicLyrics:
    (url, preferredName = '') => ipcRenderer.invoke('media:downloadMusicLyrics', url || '', preferredName || ''),
  openHighQualityMusic:
    (query = '', downloadTarget = 'download', collection = '') => ipcRenderer.invoke('media:openHighQualityMusic', query || '', downloadTarget || 'download', collection || ''),
  setMediaBrowserBounds(bounds = {}, visible = false, mode = 'browser', requestId = 0) {
    ipcRenderer.send('media:browserBounds', bounds || {}, !!visible, ['preview','verification'].includes(mode) ? mode : 'browser', Number(requestId)||0);
    return true;
  },
  getMediaBrowserState: invoke('media:browserState'),
  mediaBrowserAction: (action) => ipcRenderer.invoke('media:browserAction', action || ''),
  openMainNoteEditor: (noteId) => ipcRenderer.invoke('main:openNoteEditor', noteId || ''),
  selectMediaFolder:
    (kind, currentPath) => ipcRenderer.invoke('dialog:selectMediaFolder', kind || 'download', currentPath || ''),
  checkForUpdates: invoke('update:check'),
  downloadUpdate: invoke('update:download'),
  installUpdate: invoke('update:install'),
  onUpdateState: payload('update:state'),
  setAlwaysOnTop: invoke('window:setAlwaysOnTop'),
  minimizeWindow: invoke('window:minimize'),
  toggleMaximizeWindow: invoke('window:toggleMaximize'),
  closeWindow: invoke('window:close'),
  beginWindowMove: invoke('window:moveStart'),
  updateWindowMove(point) {
    ipcRenderer.send('window:moveMove', point);
  },
  endWindowMove() {
    ipcRenderer.send('window:moveEnd');
  },
  beginWindowResize: invoke('window:resizeStart'),
  updateWindowResize(point) {
    ipcRenderer.send('window:resizeMove', point);
  },
  endWindowResize() {
    ipcRenderer.send('window:resizeEnd');
  },
  selectStorageFolder: (currentPath) => ipcRenderer.invoke('dialog:selectStorageFolder', currentPath || ''),
  async exportUserDataPackage() {
    try {
      return await ipcRenderer.invoke('data:exportPackage');
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  },
  async importUserDataPackage() {
    try {
      const result = await ipcRenderer.invoke('data:importPackage');
      if (result?.ok) invalidateCache();
      return result;
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  },
  revealUserDataFolder: invoke('data:revealFolder'),
  pickInspirationFiles: invoke('dialog:pickInspirationFiles'),
  getPathForFile(file) {
    try {
      return webUtils?.getPathForFile ? webUtils.getPathForFile(file) : '';
    } catch {
      return '';
    }
  },
  openPath: (filePath, taskId = '', folder) => ipcRenderer.invoke('file:open', filePath, taskId, folder),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url || ''),
  showItemInFolder: invoke('file:showInFolder'),
  openStickyNote: (noteId) => ipcRenderer.invoke('sticky:open', noteId || ''),
  getPinnedStickyIds: invoke('sticky:getPinnedIds'),
  toggleStickyNote: (noteId) => ipcRenderer.invoke('sticky:toggle', noteId || ''),
  createStickyNoteWindow: (options = {}) => ipcRenderer.invoke('sticky:create', options || {}),
  onPrepareStickyNote(callback) {
    return listen('sticky:prepareNote', async (id, source) => {
      let ready = false;
      try { ready = !!(await callback(id, source)); }
      catch { /* A normal load will retry with the requested note. */ }
      ipcRenderer.send('sticky:prepared', ready);
    });
  },
  getStickyNoteContext: (id, source) => ipcRenderer.invoke('sticky:noteContext', id || '', source),
  getStickyDraftContext: invoke('sticky:draftContext'),
  rememberStickyEdit: patch => ipcRenderer.send('sticky:rememberEdit',patch),
  canPinStickyNote: invoke('sticky:canPin'),
  async backupStickyToClipboard(payload) {
    const result = await ipcRenderer.invoke('sticky:backupClipboard', payload || {});
    invalidateCache();
    return result;
  },
  closeAllStickyNotes: invoke('sticky:closeAll'),
  registerSavedStickyNote: (noteId) => ipcRenderer.invoke('sticky:registerSaved', noteId || ''),
  focusStickyWindow: invoke('sticky:focusTop'),
  getStickyPointerStatus: invoke('sticky:pointerStatus'),
  setStickyAspectRatio: (ratio) => ipcRenderer.invoke('sticky:setAspectRatio', ratio || 0),
  fitStickyToImageLayout: (layout) => ipcRenderer.invoke('sticky:fitImageLayout', layout || {}),
  expandStickyVertically: invoke('sticky:expandVertical'),
  collapseStickyVertically: (layout) => ipcRenderer.invoke('sticky:collapseVertical', layout || {}),
  closeStickyWindow: invoke('sticky:close'),
  beginStickyResize: invoke('sticky:resizeStart'),
  updateStickyResize(point) {
    ipcRenderer.send('sticky:resizeMove', point);
  },
  endStickyResize() {
    ipcRenderer.send('sticky:resizeEnd');
  },
  beginStickyMove: invoke('sticky:moveStart'),
  updateStickyMove(point) {
    ipcRenderer.send('sticky:moveMove', point);
  },
  endStickyMove() {
    ipcRenderer.send('sticky:moveEnd');
  },
  captureScreenshot: (options) => ipcRenderer.invoke('screenshot:capture', options || {}),
  warmupScreenshot: invoke('screenshot:warmup'),
  onScreenshotCaptured: subscribe('native-screenshot-captured'),
  onScreenshotSelectorInit: callback => listen('screenshot-selector:init', callback, { once: true }),
  screenshotSelectorReady: invoke('screenshot-selector:ready'),
  finishScreenshotSelection: invoke('screenshot-selector:done'),
  async readSystemClipboard() {
    const payload = await ipcRenderer.invoke('clipboard:readPayload');
    if (payload?.type === 'files' && payload.files?.length) {
      return payload.files.join('\n');
    }
    return clipboard.readText();
  },
  readClipboardPayload: () => ipcRenderer.invoke('clipboard:readPayload', 'dataUrl'),
  captureSystemClipboard: invoke('clipboard:captureNow'),
  onClipboardRecords: callback => listen('native-clipboard-records', callback, { invalidate: true }),
  onNoteRows: callback => listen('native-note-rows', callback, { invalidate: true }),
  getQuickSnapshot: invoke('quick:snapshot'),
  onQuickRecords: callback => listen('quick:records', callback, { invalidate: true }),
  onQuickRefresh: callback => listen('quick:refresh', callback, { invalidate: true }),
  onDataRefresh(callback) {
    const dispose = listen('native-data-refresh', callback, { invalidate: true });
    if (globalThis.location?.pathname.endsWith('/index.html')) ipcRenderer.send('main:dataReady');
    return dispose;
  },
  onSettingsChanged: callback => listen('settings:changed', settings => callback(settings || {}), { invalidate: true }),
  onMediaDownloadsChanged: payload('media:downloadsChanged'),
  onMediaDownloadProgress: payload('media:downloadProgress'),
  onMediaBrowserState: payload('media:browserState'),
  onMediaVideoParsed: payload('media:videoParsed'),
  onMediaMusicResults: payload('media:musicResults'),
  onMediaMusicPreviewReady: payload('media:musicPreviewReady'),
  onMediaPortalProgress: payload('media:portalProgress'),
  onStickyPinState: subscribe('native-sticky-pin-state', ids => Array.isArray(ids) ? ids : []),
  onStickyLimit: subscribe('sticky:limit', message => String(message || '便签数量已达到上限。')),
  onMainNavigate: subscribe('main:navigate'),
  onMainEditNote: subscribe('main:editNote', id => String(id || '')),
  onFileSearchFocus: subscribe('search:focus'),
  onMainSuspend: subscribe('main:suspend'),
  onQuickHotkey: subscribe('quick:hotkey'),
  hideQuickPanel: invoke('quick:hide'),
  showQuickPanel: invoke('quick:show'),
  setQuickEditorMode: (enabled) => ipcRenderer.invoke('quick:setEditorMode', !!enabled),
  beginQuickWindowMove: invoke('quick:moveStart'),
  updateQuickWindowMove(point) {
    ipcRenderer.send('quick:moveMove', point);
  },
  endQuickWindowMove() {
    ipcRenderer.send('quick:moveEnd');
  },
  pasteClipboardToActiveTarget: invoke('quick:pasteToActiveTarget'),
});
