'use strict';

const fs = require('fs');
const path = require('path');
const { app, ipcMain, dialog, Menu, nativeImage, shell, nativeTheme } = require('electron');
const { spawn } = require('child_process');
const { isLyricsPath, mapWithConcurrency } = require('../media-library');
const { appIconPath, runtimeLog, attachmentKindFromPath } = require('./platform');
const sourceDir = path.dirname(__dirname);

module.exports = function createFiles(services) {
  async function inspectPath(value, taskId) {
    if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) return null;
    try {
      if (!taskId) return await fs.promises.stat(value);
      const stat = await fs.promises.lstat(value, { bigint: true });
      // Consult the current index after I/O, including when a menu was open
      // during a move, a replacement, or a second download to this path.
      return services.downloads.mediaDownloads().isCurrent(value, taskId, stat) ? stat : null;
    } catch { return null; }
  }

  async function selectInspirationFiles(ownerWindow) {
    const result = await dialog.showOpenDialog(ownerWindow || services.windows.mainWindow, {
      title: '选择要加入灵感的图片或文件',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled) return [];
    const entries = await mapWithConcurrency(result.filePaths, 8, async filePath => {
      const stat = await inspectPath(filePath);
      if (!stat?.isFile()) return null;
      return {
        kind: attachmentKindFromPath(filePath), name: path.basename(filePath), path: filePath,
        ext: path.extname(filePath).slice(1).toLowerCase(), size: stat.size,
      };
    });
    return entries.filter(Boolean);
  }

  ipcMain.handle('dialog:selectStorageFolder', async (_event, currentPath = '') => {
    const requested = String(currentPath || '');
    let defaultPath = requested && path.isAbsolute(requested) ? requested : app.getPath('userData');
    if (!(await inspectPath(defaultPath))?.isDirectory()) {
      const parent = path.dirname(defaultPath);
      defaultPath = (await inspectPath(parent))?.isDirectory() ? parent : app.getPath('userData');
    }
    const result = await dialog.showOpenDialog(services.windows.mainWindow, {
      title: '选择玄念数据存储文件夹',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? '' : result.filePaths[0];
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

  async function openLocalFile(target, taskId) {
    if (!await inspectPath(target, taskId)) return false;
    try {
      if (isLyricsPath(target) && await openLyricsInTextEditor(target)) return true;
      return !await shell.openPath(target);
    } catch { return false; }
  }

  async function revealFile(target, taskId) {
    if (!await inspectPath(target, taskId)) return false;
    try { shell.showItemInFolder(target); return true; }
    catch { return false; }
  }

  ipcMain.handle('file:open', async (_event, filePath, taskId, folder) => {
    if (folder && !taskId && typeof filePath === 'string' && path.isAbsolute(filePath)) {
      const roots = services.downloads.mediaDirectories();
      const target = folder === 'downloads' ? roots.downloadPath : folder === 'favorites' ? roots.favoritePath : '';
      if (target && path.resolve(filePath) === path.resolve(target)) {
        try { await fs.promises.mkdir(target, { recursive: true }); }
        catch { return false; }
      }
    }
    return openLocalFile(filePath, taskId);
  });

  ipcMain.handle('shell:openExternal', async (_event, url) => {
    const value = String(url || '').trim();
    if (!/^https?:\/\//i.test(value)) return false;
    await shell.openExternal(value);
    return true;
  });

  ipcMain.handle('file:showInFolder', (_event, value, taskId) => revealFile(value, taskId));

  ipcMain.on('ui:setNativeTheme', (_event, theme) => {
    nativeTheme.themeSource = theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'system';
  });

  let dragIcon;
  function fileDragIcon() {
    if (dragIcon) return dragIcon;
    let icon = nativeImage.createFromPath(path.join(sourceDir, 'xuannian-logo-256.png'));
    if (icon.isEmpty()) icon = nativeImage.createFromPath(appIconPath() || '');
    dragIcon = icon.isEmpty() ? icon : icon.resize({ width: 64, height: 64, quality: 'best' });
    return dragIcon;
  }

  ipcMain.handle('file:startDrag', async (event, value, taskId) => {
    if (!await inspectPath(value, taskId) || event.sender.isDestroyed()) return false;
    try {
      event.sender.startDrag({ file: value, files: [value], icon: fileDragIcon() });
      return true;
    } catch (error) {
      runtimeLog('native file drag failed: ' + error.message);
      return false;
    }
  });

  ipcMain.handle('file:showContextMenu', async (event, value, taskId) => {
    const stat = await inspectPath(value, taskId);
    if (!stat || event.sender.isDestroyed()) return false;
    const owner = services.windows.applicationWindowForWebContents(event.sender);
    const menu = Menu.buildFromTemplate([
      { label: stat.isDirectory() ? '打开文件夹' : '打开文件', click: () => openLocalFile(value, taskId) },
      { label: '打开所在文件夹', click: () => revealFile(value, taskId) },
    ]);
    menu.popup({ window: owner || undefined });
    return true;
  });

  ipcMain.handle('ui:showItemContextMenu', (event, kind, options = {}) => {
    const owner = services.windows.applicationWindowForWebContents(event.sender);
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

  return {
    selectInspirationFiles,
  };
};
