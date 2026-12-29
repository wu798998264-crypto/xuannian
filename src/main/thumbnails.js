'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const { pathToFileURL } = require('url');
const { fileTypeForPath } = require('../file-search');
const { runtimeLog, trimMapSize } = require('./platform');
const sourceDir = path.dirname(__dirname);

module.exports = function createThumbnails(services) {
  const fileIconCache = new Map();
  const fileThumbnailCache = new Map();
  let videoThumbnailWindow = null;
  let videoThumbnailWindowReady = null;
  let videoThumbnailIdleTimer = null;
  let videoThumbnailActive = 0;

  const FILE_ICON_CACHE_LIMIT = 256;
  const FILE_THUMBNAIL_CACHE_LIMIT = 192;
  const SYSTEM_THUMBNAIL_TIMEOUT_MS = 1200;
  const VIDEO_THUMBNAIL_TIMEOUT_MS = 2800;
  const VIDEO_THUMBNAIL_IDLE_MS = 15000;

  const keyFor = file => process.platform === 'win32' ? file.toLowerCase() : file;

  async function bounded(work, ms) {
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(work), new Promise(resolve => {
        timer = setTimeout(() => resolve(null), ms);
      })]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  }

  // In-flight calls and decoded results share one bounded LRU. A failed
  // request must not poison the cache or displace a newer retry.
  async function loadCached(cache, key, limit, work) {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const pending = bounded(work, 6000).then(value => value || '');
    cache.set(key, pending);
    trimMapSize(cache, limit);
    const value = await pending;
    if (cache.get(key) === pending) {
      cache.delete(key);
      if (value) cache.set(key, value);
    }
    return value;
  }

  ipcMain.handle('file:getIcon', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return '';
    const file = path.resolve(filePath);
    return loadCached(fileIconCache, keyFor(file), FILE_ICON_CACHE_LIMIT, async () => {
      await fs.promises.access(file);
      const size = process.platform === 'darwin' ? 'normal' : 'large';
      const image = await app.getFileIcon(file, { size });
      if (!image || image.isEmpty()) return '';
      const { width, height } = image.getSize();
      const normalized = width < 128 || height < 128
        ? image.resize({ width:128, height:128, quality:'best' }) : image;
      return normalized && !normalized.isEmpty() ? normalized.toDataURL() : image.toDataURL();
    });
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
      const win = videoThumbnailWindow;
      return await videoThumbnailWindowReady && win === videoThumbnailWindow ? win : null;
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
    win.on('closed', () => {
      if (videoThumbnailWindow === win) {
        videoThumbnailWindow = null;
        videoThumbnailWindowReady = null;
      }
    });
    win.webContents.once('render-process-gone', () => {
      if (videoThumbnailWindow === win) destroyVideoThumbnailWindow();
    });
    const ready = videoThumbnailWindowReady = bounded(async () => {
      await win.loadFile(path.join(sourceDir, 'video-thumbnail.html'));
      return true;
    }, 3000);
    if (!await ready) {
      if (videoThumbnailWindow === win) destroyVideoThumbnailWindow();
      return null;
    }
    return win;
  }

  async function captureFrame(file, type, width, height) {
    videoThumbnailActive++;
    clearTimeout(videoThumbnailIdleTimer);
    try {
      const win = await getVideoThumbnailWindow();
      if (!win || win.isDestroyed()) return '';
      const method = type === 'image' ? 'captureImageThumbnail' : 'captureVideoThumbnail';
      const args = [pathToFileURL(file).href, width, height, VIDEO_THUMBNAIL_TIMEOUT_MS].map(value => JSON.stringify(value));
      const data = await bounded(() => win.webContents.executeJavaScript(
        'window.' + method + '(' + args.join(',') + ')', true), VIDEO_THUMBNAIL_TIMEOUT_MS + 400);
      if (data === null && win === videoThumbnailWindow) destroyVideoThumbnailWindow();
      return typeof data === 'string' && data.startsWith('data:image/') ? data : '';
    } catch (error) {
      runtimeLog('thumbnail fallback failed: ' + error.message);
      return '';
    } finally {
      videoThumbnailActive--;
      if (videoThumbnailWindow) scheduleVideoThumbnailWindowCleanup();
    }
  }

  function createSystemFileThumbnail(file, width, height) {
    return bounded(() => nativeImage.createThumbnailFromPath(file, { width, height }), SYSTEM_THUMBNAIL_TIMEOUT_MS);
  }

  ipcMain.handle('file:getThumbnail', async (_event, filePath, requestedSize = {}) => {
    const input = String(filePath || '').trim();
    const fileType = fileTypeForPath(input);
    if (!input || !path.isAbsolute(input) || !['image', 'video'].includes(fileType)) return '';
    const resolvedPath = path.resolve(input);
    const stat = await bounded(() => fs.promises.stat(resolvedPath, { bigint:true }), 2000);
    if (!stat?.isFile()) return '';
    const width = Math.max(40, Math.min(160, Math.round(Number(requestedSize?.width) || 96)));
    const height = Math.max(32, Math.min(120, Math.round(Number(requestedSize?.height) || 64)));
    const key = [keyFor(resolvedPath), stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, width, height].join('|');
    return loadCached(fileThumbnailCache, key, FILE_THUMBNAIL_CACHE_LIMIT, async () => {
      const image = await createSystemFileThumbnail(resolvedPath, width, height);
      if (image && !image.isEmpty()) return image.toDataURL();
      return captureFrame(resolvedPath, fileType, width, height);
    });
  });

  return {
    destroyVideoThumbnailWindow,
  };
};
