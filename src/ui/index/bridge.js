// Use the browser API as the allowlist, with explicit desktop-only methods.
// Binding preserves the receiver for both native methods and preview adapters.
function createUnifiedAPI(nativeApi, fallback) {
  if (!nativeApi) return fallback;
  const api = {
    ...fallback,
    downloadParsedMediaVideo: async () => ({ ok:false, reason:'当前环境不支持媒体下载' }),
    downloadMediaMusicResult: async () => false,
    previewMediaMusicResult: async () => false,
    openStickyNote: async () => ({ ok:false }),
    getPinnedStickyIds: async () => [],
    toggleStickyNote: async () => ({ pinned:false }),
    createStickyNoteWindow: async () => ({ ok:false }),
    closeAllStickyNotes: async () => ({ closed:0 }),
    exportUserDataPackage: async () => ({ ok:false, reason:'预览环境不支持导出' }),
    importUserDataPackage: async () => ({ ok:false, reason:'预览环境不支持导入' }),
    revealUserDataFolder: async () => ({ ok:false, reason:'预览环境不支持打开文件夹' }),
    readClipboardPayload: () => null, captureSystemClipboard: () => null, captureScreenshot: () => null,
  };
  const desktop = ['yunxInspect','yunxParse','yunxBrowse','yunxDownload','yunxPreview','yunxStatus','yunxStop','yunxAccount',
    'reorderNoteProjects','reorderStickyProjects','reorderInspirationCategories'];
  for (const key of [...Object.keys(api), ...desktop]) {
    if (typeof nativeApi[key] === 'function') api[key] = nativeApi[key].bind(nativeApi);
    else if (typeof fallback[key] === 'function') api[key] = fallback[key].bind(fallback);
  }
  const save = api.saveRecords;
  api.saveRecords = (records, removedIds) => Array.isArray(removedIds) && nativeApi.deleteRecords
    ? nativeApi.deleteRecords(removedIds) : save(records);
  const list = api.listLocalMedia;
  api.listLocalMedia = options => list(options || {});
  const pause = api.setMediaDownloadTaskPaused;
  api.setMediaDownloadTaskPaused = (id, paused = true) => pause(id, paused);
  const download = api.downloadParsedMediaVideo;
  api.downloadParsedMediaVideo = (target, group, quality = 0) => download(target, group, quality);
  const open = api.createStickyNoteWindow;
  api.createStickyNoteWindow = options => open(options || {});
  return api;
}
