'use strict';

const { copyContent } = require('../copy-content');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { inside: isPathInside } = require('./asset-migration');
const { app, ipcMain, dialog, clipboard, shell } = require('electron');
const { mergeImportedFavorites, favoriteContentCounts } = require('../favorites-backup');
const { exportFavoritesArchive, importFavoritesArchive } = require('../favorites-package');
const { isImageFile, attachmentKindFromPath, parseFileUrl } = require('./platform');

module.exports = function createAssets(services) {
  const MAX_LOCALIZED_BINARY_BYTES = 64 * 1024 * 1024;

  function appStorageRoot(data = null) {
    const storagePath = data?.settings?.storagePath;
    if (storagePath && path.isAbsolute(storagePath)) return storagePath;
    return app.getPath('userData');
  }

  function currentStorageRoot() {
    return appStorageRoot(services.store.loadData({ clone: false }));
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

  async function exportUserDataPackage(ownerWindow = services.windows.mainWindow) {
    const result = await dialog.showSaveDialog(ownerWindow || services.windows.mainWindow, {
      title: '导出玄念收藏数据包',
      defaultPath: path.join(app.getPath('desktop'), '玄念收藏备份-' + exportFileNameStamp() + '.zip'),
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      const data = services.store.loadData({ clone: false });
      const storageRoot = appStorageRoot(data);
      const counts = await exportFavoritesArchive(data, result.filePath, app.getPath('temp'), storageRoot);
      return { ok: true, filePath: result.filePath, storageRoot, counts };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  async function importUserDataPackage(ownerWindow = services.windows.mainWindow) {
    const result = await dialog.showOpenDialog(ownerWindow || services.windows.mainWindow, {
      title: '导入玄念收藏数据包',
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths?.[0]) return { ok: false, canceled: true };
    const filePath = result.filePaths[0];
    try {
      const current = services.store.loadData({ clone: false });
      const storageRoot = appStorageRoot(current);
      const imported = await importFavoritesArchive(filePath, app.getPath('temp'), attachmentStorageDir(current, 'imported'));
      const latest = services.store.loadData({ clone: false });
      if (appStorageRoot(latest) !== storageRoot) throw Error('收藏存储目录已更改，请重新导入。');
      const saved = await services.store.saveDataDurable(mergeImportedFavorites(latest, imported), { skipLocalizeAssets: true, clone: false });
      services.sync.broadcastDataRefresh(saved);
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
      const cached = isImageFile(filePath) ? (services.clipboard.cacheImageFile(filePath) || filePath) : filePath;
      const key = cached.toLocaleLowerCase('en-US');
      if (seen.has(key)) return;
      seen.add(key);
      files.push(cached);
    };
    const addBuffer = (buffer, name = 'html-image.png') => {
      if (!buffer?.length) return;
      const hash = services.clipboard.imageHashFromBuffer(buffer);
      const filePath = services.clipboard.saveClipboardImageBuffer(buffer, hash);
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
    try {
      return copyContent(clipboard.readText());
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
      const assetRoot = attachmentStorageDir(data, '');
      if (isPathInside(sourcePath, assetRoot)) {
        return { ...next, path: sourcePath, localCopy: true, dataUrl: '' };
      }
      try {
        const stat = fs.statSync(sourcePath, { bigint: true });
        if (!stat.isFile()) return next;
        const detectedKind = next.kind || attachmentKindFromPath(sourcePath);
        if (detectedKind !== 'image' && stat.size > MAX_LOCALIZED_BINARY_BYTES) {
          return {
            ...next,
            path: sourcePath,
            originalPath: next.originalPath || sourcePath,
            localCopy: false,
            size: Number(stat.size),
            ext: next.ext || path.extname(sourcePath).slice(1).toLowerCase(),
            kind: detectedKind,
            dataUrl: '',
          };
        }
        const fingerprint = crypto
          .createHash('sha256')
          .update(`${sourcePath}|${stat.dev}|${stat.ino}|${stat.size}|${stat.mtimeNs}|${stat.ctimeNs}`)
          .digest('hex');
        const target = localAttachmentTarget(data, next.name || sourcePath, fingerprint, path.extname(sourcePath), scope);
        if (!fs.existsSync(target)) fs.copyFileSync(sourcePath, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        return {
          ...next,
          path: target,
          originalPath: next.originalPath || sourcePath,
          localCopy: true,
          size: Number(stat.size),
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
        const hash = services.clipboard.imageHashFromBuffer(parsed.buffer);
        const ext = path.extname(next.name || '') || extensionFromMime(next.mime || parsed.mime) || '.bin';
        const target = localAttachmentTarget(data, next.name || `attachment${ext}`, hash, ext, scope);
        if (!fs.existsSync(target)) fs.writeFileSync(target, parsed.buffer, { flag: 'wx' });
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

  ipcMain.handle('dialog:selectMediaFolder', async (_event, kind = 'download', currentPath = '') => {
    const directories = services.downloads.mediaDirectories();
    const requested = String(currentPath || '').trim();
    const fallback = kind === 'favorite' ? directories.favoritePath : directories.downloadPath;
    const defaultPath = requested && path.isAbsolute(requested) && fs.existsSync(requested) ? requested : fallback;
    const result = await dialog.showOpenDialog(services.windows.mainWindow, {
      title: kind === 'favorite' ? '选择媒体收藏文件夹' : '选择媒体下载文件夹',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? '' : result.filePaths[0];
  });

  ipcMain.handle('data:exportPackage', async (event) => {
    const result = await exportUserDataPackage(services.windows.applicationWindowForWebContents(event.sender));
    if (result?.ok && result.filePath) shell.showItemInFolder(result.filePath);
    return result;
  });

  ipcMain.handle('data:importPackage', async (event) => {
    return importUserDataPackage(services.windows.applicationWindowForWebContents(event.sender));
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
    return services.files.selectInspirationFiles(services.windows.applicationWindowForWebContents(event.sender));
  });

  ipcMain.handle('attachments:localizeForCopy', (_event, attachments = [], scope = 'notes') => {
    if (!Array.isArray(attachments)) return [];
    try {
      const data = services.store.loadData({ clone: false });
      const targetScope = scope === 'sticky-notes' ? 'sticky-notes' : 'notes';
      return attachments.map((item) => localizeAttachment(item, data, targetScope));
    } catch {
      return attachments;
    }
  });

  return {
    appStorageRoot, safeBaseName, clipboardTextForComposite, readRichHtmlClipboardPayload,
    isPathInside, localizeAttachment, localizePersistentContent,
  };
};
