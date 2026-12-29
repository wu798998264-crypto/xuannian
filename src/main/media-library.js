'use strict';

const fs = require('fs');
const path = require('path');
const { app, ipcMain, shell, Notification } = require('electron');
const { pathToFileURL } = require('url');
const {
  copyMediaToFavorites, createMediaCollection, deleteMediaCollection, detectVideoProvider,
  isLyricsPath, invalidateMediaListCache, listMediaCollections, listMediaFiles,
  managedDirectory, mediaCollectionDirectory, mediaKindForPath, moveMediaToCollection, musicSearchUrl,
  renameMediaCollection, sanitizeCollectionName,
} = require('../media-library');
const { createMediaDownloads } = require('../media-downloads');
const { runtimeLog } = require('./platform');

module.exports = function createDownloads(services) {
  const localAudioPreview = require('../media-audio-preview').createAudioPreview();

  const activeMediaDownloadNotifications = new Set();
  const activeMediaDownloadItems = new Map();
  const dismissedMediaDownloadTaskIds = new Set();

  const MEDIA_DOWNLOAD_HISTORY_FILE = 'xuannian-media-download-history.json';

  function mediaDirectories() {
    const settings = services.store.loadData({ clone: false }).settings || {};
    const configuredDownload = String(settings.mediaDownloadPath || '').trim();
    const configuredFavorite = String(settings.mediaFavoritePath || '').trim();
    const downloadPath = configuredDownload && path.isAbsolute(configuredDownload)
      ? configuredDownload
      : app.getPath('downloads');
    const favoritePath = configuredFavorite && path.isAbsolute(configuredFavorite)
      ? configuredFavorite
      : path.join(app.getPath('documents'), '玄念收藏', '媒体');
    // Reading settings must work even when a removable drive is offline.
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

  function clearCompletedMediaDownloadHistory(snapshot) {
    try { return mediaDownloads().clearHistory(snapshot); }
    catch (error) {
      runtimeLog('media download history clear failed: ' + error.message);
      return { ok: false, cleared: 0, reason: '下载记录清除失败' };
    }
  }

  function notifyMediaDownloadsChanged(payload = {}) {
    invalidateMediaListCache();
    if (!services.windows.mainWindow || services.windows.mainWindow.isDestroyed() || services.windows.mainWindow.webContents.isDestroyed()) return;
    services.windows.mainWindow.webContents.send('media:downloadsChanged', payload || {});
  }

  function notifyMediaDownloadProgress(payload = {}) {
    if (!payload.videoJobId && ['downloading', 'completed', 'error', 'cancelled'].includes(payload.status)) services.provider.musicDownloadQueue.advance(payload.id);
    if (!services.windows.mainWindow || services.windows.mainWindow.isDestroyed() || services.windows.mainWindow.webContents.isDestroyed()) return;
    services.windows.mainWindow.webContents.send('media:downloadProgress', payload || {});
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
    const target = services.transfer.mediaPortalDownloadTargets.get(webContents) || {};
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
        services.windows.showMainWindow();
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

  ipcMain.handle('media:resolveVideoProvider', (_event, value) => {
    const provider = detectVideoProvider(value);
    if (!provider) return null;
    return {
      id: provider.id,
      label: provider.label,
      portalUrl: provider.portalUrl,
      portals: provider.portals,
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
  const mediaSnapshot = require('../media-snapshot').createMediaSnapshot();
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
  function trackMoves(label, source, operation) {
    return runMediaFileOperation(label, () => mediaDownloads().trackMoves(source, operation, changes =>
      notifyMediaDownloadsChanged({ status: 'moved', changes })));
  }

  ipcMain.handle('media:renameCollection', (_event, location, kind, currentName, nextName) => {
    const root = mediaDirectories()[location === 'favorites' ? 'favoritePath' : 'downloadPath'];
    return trackMoves('rename media collection', mediaCollectionDirectory(root, kind, currentName),
      moved => renameMediaCollection(root, kind, currentName, nextName, moved));
  });
  ipcMain.handle('media:deleteCollection', (_event, location, kind, name) => {
    const root = mediaDirectories()[location === 'favorites' ? 'favoritePath' : 'downloadPath'];
    return trackMoves('delete media collection', mediaCollectionDirectory(root, kind, name),
      moved => deleteMediaCollection(root, kind, name, moved));
  });
  ipcMain.handle('media:openCollection', async (_event, location, kind, name) => {
    const directories = mediaDirectories();
    const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
    const collection = sanitizeCollectionName(name);
    if (!collection || collection !== String(name || '').trim()) return { ok: false, reason: '收藏夹名称无效' };
    const target = mediaCollectionDirectory(root, kind, collection);
    if (!target || !services.assets.isPathInside(target, root)) return { ok: false, reason: '收藏夹路径无效' };
    try {
      if (!await managedDirectory(root, target)) return { ok: false, reason: '收藏夹已不存在' };
      const reason = await shell.openPath(target);
      return reason ? { ok: false, reason } : { ok: true, path: target };
    } catch {
      return { ok: false, reason: '收藏夹已不存在' };
    }
  });
  ipcMain.handle('media:moveLocal', async (_event, filePath, location, collection = '') => {
    const directories = mediaDirectories();
    const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
    if (!await canDeleteLocalMedia(filePath, location, root)) return { ok: false, reason: '文件已被移动或删除' };
    return trackMoves('move media file', filePath, moved => moveMediaToCollection(filePath, root, collection, moved));
  });

  async function canDeleteLocalMedia(value, location, root) {
    if (typeof value !== 'string' || !path.isAbsolute(value) || !mediaKindForPath(value)) return false;
    if (location === 'downloads') return mediaDownloads().isCurrent(value);
    return location === 'favorites' && services.assets.isPathInside(value, root)
      && isVerifiedMediaFile(value, '', location);
  }

  ipcMain.handle('media:deleteLocal', async (_event, filePath, location) => {
    const directories = mediaDirectories();
    const root = location === 'favorites' ? directories.favoritePath : directories.downloadPath;
    const value = String(filePath || '').trim();
    const removal = mediaDownloads().beginRemoval([value]);
    if (!await canDeleteLocalMedia(value, location, root) || !removal.current(value)) {
      return { ok: false, reason: '文件已被移动或删除' };
    }
    const result = await runMediaFileOperation('delete media file', async () => {
      await shell.trashItem(value);
      const [deleted] = removal.finish([value]);
      if (deleted) notifyMediaDownloadsChanged({ status: 'deleted', path: deleted });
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
      const removal = mediaDownloads().beginRemoval([...uniquePaths.values()]);
      const deletedPaths = [];
      const skippedPaths = [];
      const failedPaths = [];
      for (const value of uniquePaths.values()) {
        if (!await canDeleteLocalMedia(value, location, root) || !removal.current(value)) {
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
        const paths = removal.finish(deletedPaths);
        if (paths.length) notifyMediaDownloadsChanged({ status: 'batch-deleted', count: paths.length, paths });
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
  async function removeMediaTasks(ids, recordOnly, snapshot) {
    return runMediaFileOperation('remove completed media downloads', async () => {
      const result = await mediaDownloads().removeCompleted(ids, recordOnly === true, file => shell.trashItem(file), snapshot);
      if (result.ok) notifyMediaDownloadsChanged({
        status: 'history-removed', ids: result.removedIds, paths: result.deletedPaths, snapshot,
      });
      return result;
    });
  }

  ipcMain.handle('media:deleteDownloadHistoryItem', (_event, taskId, recordOnly = false, snapshot) =>
    removeMediaTasks([taskId], recordOnly, snapshot));
  ipcMain.handle('media:deleteDownloadHistoryBatch', (_event, taskIds, recordOnly = false, snapshot) =>
    removeMediaTasks(taskIds, recordOnly, snapshot));

  async function isVerifiedMediaFile(filePath, taskId, location) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !mediaKindForPath(filePath)) return false;
    if (taskId) return typeof taskId === 'string' && mediaDownloads().isCurrent(filePath, taskId);
    if (location !== 'favorites') return false;
    const root = mediaDirectories().favoritePath;
    if (!services.assets.isPathInside(filePath, root)) return false;
    try {
      const [stat, file, directory] = await Promise.all([
        fs.promises.lstat(filePath), fs.promises.realpath(filePath), fs.promises.realpath(root),
      ]);
      return stat.isFile() && services.assets.isPathInside(file, directory);
    } catch { return false; }
  }

  ipcMain.handle('media:fileAction', async (event, action, filePath, taskId, location) => {
    if (event.sender !== services.windows.mainWindow?.webContents || !['copy', 'cut', 'play', 'reveal', 'audio-preview', 'release-preview'].includes(action)) {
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
      const copied = await services.clipboard.copyFileToClipboard(filePath, action);
      if (!copied) return { ok: false, reason: '写入剪贴板失败，请重试' };
      const macMove = process.platform === 'darwin' && action === 'cut';
      return { ok: true, message: macMove ? '已复制文件，在访达中按 ⌥⌘V 移动到目标文件夹'
        : action === 'cut' ? '已剪切文件，请在目标文件夹粘贴' : '已复制文件' };
    });
  });
  ipcMain.handle('media:clearDownloadHistory', (_event, snapshot) => {
    const result = clearCompletedMediaDownloadHistory(snapshot);
    if (result.ok) notifyMediaDownloadsChanged({ status: 'history-cleared', count: result.cleared });
    return result;
  });
  ipcMain.handle('media:setDownloadTaskPaused', (_event, taskId, shouldPause = true) => {
    const id = String(taskId || '').trim();
    if (!id) return { ok: false, reason: '下载任务不存在' };
    const handle = activeMediaDownloadItems.get(id);
    if (!handle || handle.finishing) return { ok: false, reason: '下载任务已结束或无法控制' };
    const paused = !!shouldPause;
    const ok = paused ? handle.pause?.() : handle.resume?.();
    return ok
      ? { ok: true, paused: paused ? !!handle.isPaused?.() : false }
      : { ok: false, reason: paused ? '当前下载暂时无法暂停' : '当前下载暂时无法继续' };
  });
  ipcMain.handle('media:cancelDownloadTask', (_event, taskId) => {
    const id = String(taskId || '').trim();
    if (!id) return { ok: false, reason: '下载任务不存在' };
    const queued = services.provider.musicDownloadQueue.remove(id);
    if (queued) {
      notifyMediaDownloadProgress(mediaPortalPendingTask(queued, 'cancelled'));
      return { ok: true, cancelled: true };
    }
    if (services.provider.musicDownloadQueue.isPreparing(id)) return { ok: false, reason: '此项已开始准备下载' };
    const handle = activeMediaDownloadItems.get(id);
    if (!handle || handle.finishing) return { ok: false, cancelled: false, reason: '任务已结束或正在保存' };
    dismissedMediaDownloadTaskIds.add(id);
    try { if (handle.cancel()) return { ok: true, cancelled: true }; } catch {}
    dismissedMediaDownloadTaskIds.delete(id);
    return { ok: false, cancelled: false, reason: '未能取消下载' };
  });

  return {
    localAudioPreview, activeMediaDownloadItems, dismissedMediaDownloadTaskIds,
    mediaDirectories, mediaDownloads, rememberCompletedMediaDownload,
    notifyMediaDownloadsChanged, notifyMediaDownloadProgress, mediaPortalPendingTask,
    failMediaPortalPendingTask, claimMediaPortalTaskId, sanitizeDownloadFilename,
    uniqueMediaDownloadPath, showMediaDownloadNotification,
  };
};
