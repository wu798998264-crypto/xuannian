'use strict';

const path = require('path');
const { app, ipcMain, dialog, globalShortcut, Menu, shell } = require('electron');
const { pathToFileURL } = require('url');
const { ensureMediaDestination } = require('./media-library');
const { prepareUpgradeCheckpoint } = require('./upgrade-checkpoint');
const {
  configureStableUserDataPath, WINDOWS_APP_ID, readOpenAtLogin, applyOpenAtLogin,
  runtimeLog, sleep, flushExitLog,
} = require('./main/platform');

if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_ID);
configureStableUserDataPath();
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  start();
}

function start() {
  const services = { session: { isQuitting: false } };
  function activate() {
    if (services.migration?.startupDataProtectionComplete && !services.session.isQuitting) services.windows.showMainWindow();
  }
  app.on('second-instance', activate);
  app.on('activate', activate);
  services.store = require('./main/store')(services);
  services.migration = require('./main/migration')(services);
  services.assets = require('./main/attachments')(services);
  services.sync = require('./main/sync')(services);
  services.windows = require('./main/windows')(services);
  services.focus = require('./main/paste-target')(services);
  services.shortcuts = require('./main/shortcuts')(services);
  services.quick = require('./main/quick-panel')(services);
  services.sticky = require('./main/sticky-windows')(services);
  services.clipboard = require('./main/clipboard')(services);
  services.capture = require('./main/screenshot')(services);
  require('./main/file-actions')(services);
  services.thumbnails = require('./main/thumbnails')(services);
  services.downloads = require('./main/media-library')(services);
  services.transfer = require('./main/media-transfer')(services);
  services.browser = require('./main/embedded-browser')(services);
  services.preview = require('./main/video-preview')(services);
  services.provider = require('./main/media-automation')(services);
  services.updates = require('./main/updates')(services, {
    app, ipcMain, shell, runtimeLog, sleep,
  });
  Object.freeze(services);

  const pendingWrites = () => services.shortcuts.preferences.isSaving() || services.store.dataWriter.hasPending() || services.store.recordsWriter.hasPending();
  let quitFlushInProgress = false;

  process.on('uncaughtException', (error) => {
    runtimeLog(`uncaughtException ${error?.stack || error?.message || error}`);
  });

  process.on('unhandledRejection', (reason) => {
    runtimeLog(`unhandledRejection ${reason?.stack || reason?.message || reason}`);
  });

  app.whenReady().then(async () => {
    runtimeLog(`app ready platform=${process.platform} arch=${process.arch} packaged=${app.isPackaged} appPath=${app.getAppPath()} resources=${process.resourcesPath || ''}`);
    Menu.setApplicationMenu(null);
    if (app.isPackaged && ['darwin', 'win32'].includes(process.platform)) {
      try { applyOpenAtLogin(readOpenAtLogin()); } catch (error) {
        runtimeLog(`login item setup failed: ${error.message}`);
      }
    }
    try {
      let verified;
      if (app.isPackaged) {
        const profile = app.getPath('userData');
        verified = await prepareUpgradeCheckpoint({
          profile,
          vault: path.join(profile, 'upgrade-checkpoints'),
          version: app.getVersion(),
          includeAssets: process.platform !== 'win32' || !!process.env.PORTABLE_EXECUTABLE_FILE,
        });
      }
      services.migration.protectUserDataOnStartup(verified?.state);
    } catch (error) {
      runtimeLog('profile preflight failed: ' + error.message);
      dialog.showErrorBox('玄念已暂停启动', '原资料或升级备份未通过校验。请确认存储目录可用、磁盘空间充足，再重新打开玄念。\n' + error.message);
      app.quit();
      return;
    }
    services.transfer.cleanupMediaPreviewCache();
    services.windows.createWindow();
    services.windows.createTray();
    services.quick.scheduleQuickWindowPrewarm(40);
    services.sticky.scheduleStickyDraftPrewarm(80);
    const data = services.store.loadData({ clone: false });
    services.store.updateUninstallStoragePath(data);
    services.windows.alwaysOnTop = !!data.settings.alwaysOnTop;
    services.windows.mainWindow.setAlwaysOnTop(services.windows.alwaysOnTop);
    services.shortcuts.registerAppHotkeys(data.settings);
    services.clipboard.startClipboardWatcher();
    services.updates.initializeAutoUpdater();
    setTimeout(() => {
      if (!services.session.isQuitting) services.windows.getFileSearchService().prewarm().catch((error) => runtimeLog(`file search prewarm failed: ${error?.message || error}`));
    }, 1800);
  });

  async function flushBeforeQuit() {
    let timer;
    try {
      const flush = async () => {
        await services.shortcuts.preferences.flush();
        await services.store.flushDataWrites(15000);
      };
      await Promise.race([flush(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('等待保存设置和资料超时')), 15000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  app.on('before-quit', (event) => {
    runtimeLog('before-quit');
    services.session.isQuitting = true;
    if (!pendingWrites()) return;
    event.preventDefault();
    services.clipboard.stopClipboardWatcher();
    if (quitFlushInProgress) return;
    quitFlushInProgress = true;
    flushBeforeQuit()
      .then(() => {
        if (pendingWrites()) throw Error('资料仍在保存');
        quitFlushInProgress = false;
        app.quit();
      })
      .catch(error => {
        runtimeLog('data flush before quit failed: ' + error.message);
        quitFlushInProgress = false;
        services.session.isQuitting = false;
        services.clipboard.startClipboardWatcher();
        services.windows.showMainWindow();
        dialog.showErrorBox('玄念暂未退出', '有资料尚未保存，请检查存储目录和磁盘空间后重试。');
      });
  });

  app.on('will-quit', () => {
    runtimeLog('will-quit');
    services.downloads.localAudioPreview.release();
    services.updates.dispose();
    globalShortcut.unregisterAll();
    services.shortcuts.stopKeyboardHotkeyHook();
    services.shortcuts.stopMouseHotkeyHook();
    services.shortcuts.stopNativeHotkeyHook();
    services.clipboard.stopClipboardWatcher();
    services.windows.fileSearchService?.shutdown();
    services.thumbnails.destroyVideoThumbnailWindow();
    if (services.windows.tray) {
      services.windows.tray.destroy();
      services.windows.tray = null;
    }
    flushExitLog();
  });

  // Shared background parser; resources resolve inside this installed product.
  const yunxRoot = path.join(__dirname, '..', 'integration');
  const yunxResources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build', 'media-resources');
  process.env.SHENSI_YUNX_ROOT = path.join(yunxResources, 'yunx', 'runtime');
  process.env.SHENSI_YUNX_CLASSES = path.join(yunxResources, 'yunx', 'classes');
  process.env.SHENSI_FFMPEG_PATH ||= path.join(yunxResources, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  process.env.SHENSI_FFPROBE_PATH ||= path.join(yunxResources, 'ffmpeg', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  require('./yunx-hooks.cjs').install({
    app, ipcMain, owner: () => services.windows.mainWindow,
    parserModule: pathToFileURL(path.join(yunxRoot, 'apps/desktop/yunx-video-parser.mjs')).href,
    shareModule: pathToFileURL(path.join(yunxRoot, 'packages/ui/share-link.js')).href,
    directory: (favorite, kind) => {
      const dirs = services.downloads.mediaDirectories();
      return ensureMediaDestination(favorite ? dirs.favoritePath : dirs.downloadPath, ['image','audio','video'].includes(kind) ? kind : 'video', '');
    },
    progress: services.downloads.notifyMediaDownloadProgress,
    completed: task => {
      const record = {id:task.id,kind:task.kind,videoJobId:task.videoJobId,fromCache:task.fromCache,name:task.name,path:task.path,location:task.favorite?'favorites':'downloads',status:'completed',receivedBytes:task.size,totalBytes:task.size,percent:100,updatedAt:Date.now()};
      services.downloads.rememberCompletedMediaDownload(record);
      services.downloads.notifyMediaDownloadProgress(record);
      services.downloads.notifyMediaDownloadsChanged({status:'completed',path:task.path,favorite:task.favorite});
    }
  });
}
