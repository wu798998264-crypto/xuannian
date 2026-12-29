'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, Menu, nativeImage, shell, Tray } = require('electron');
const { createApplicationWindow } = require('../application-window');
const { FileSearchService } = require('../file-search');
const {
  WINDOWS_APP_ID, windowsIcon, windowsLaunchDetails, appIconPath, trayIconPath, loadAppHtml,
  attachPageDiagnostics, runtimeLog,
} = require('./platform');
const { windowGestures, resizeBounds } = require('./window-gestures');
const sourceDir = path.dirname(__dirname);

module.exports = function createWindows(services) {
  let mainWindow;

  let tray;

  let alwaysOnTop = false;

  let fileSearchService = null;

  const MAIN_WINDOW_MIN_WIDTH = 560;
  const MAIN_WINDOW_MIN_HEIGHT = 560;

  const gestures = windowGestures(() => mainWindow, {
    allowed: (win, edge) => !win.isMaximized() && (!edge || win.isResizable()),
    resize: (session, point) => resizeBounds(session, point, MAIN_WINDOW_MIN_WIDTH, MAIN_WINDOW_MIN_HEIGHT),
  });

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
      services.sync.flushMainWindowRefresh();
    }
  }

  function applicationWindowForWebContents(contents) {
    if (mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents) return mainWindow;
    return BrowserWindow.fromWebContents(contents);
  }

  function navigate(view, followUp, id) {
    showMainWindow();
    const target = mainWindow;
    services.sync.whenMainReady(() => {
      if (target !== mainWindow || target.isDestroyed() || target.webContents.isDestroyed()) return;
      target.webContents.send('main:navigate', view);
      if (followUp) target.webContents.send(followUp, ...(id ? [id] : []));
    });
  }

  function showSettingsWindow() { navigate('settings'); }
  function showFileSearchWindow() { navigate('search', 'search:focus'); }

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

  function hideMainToTray() {
    notifyMainSuspend();
    services.quick.hideQuickWindow();
    createTray();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (process.platform === 'win32' && !tray) { mainWindow.minimize(); return; }
      mainWindow.hide();
    }
  }

  function createTray() {
    if (tray) return tray;
    const iconPath = trayIconPath();
    const trayImage = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    tray = new Tray(trayImage.isEmpty() ? nativeImage.createEmpty() : trayImage);
    tray.setToolTip(`玄念${app.getVersion()}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `打开玄念${app.getVersion()}`, click: showMainWindow },
      { label: '打开快捷面板', click: services.quick.showQuickWindow },
      { label: '全盘查找', click: showFileSearchWindow },
      { label: '设置', click: showSettingsWindow },
      { type: 'separator' },
      {
        label: `退出玄念${app.getVersion()}`,
        click: () => {
          services.session.isQuitting = true;
          app.quit();
        },
      },
    ]));
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
    return tray;
  }

  function createWindow() {
    services.sync.resetMain();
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
        preload: path.join(sourceDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: true,
      },
    });
    const owner = mainWindow;
    gestures.watch(owner);
    const layoutApplicationView = () => {
      if (mainWindow !== owner || owner.isDestroyed()) return;
      if (services.browser.mediaPortalViewHost === 'main-background' && services.browser.mediaPortalView && !services.browser.mediaPortalView.webContents.isDestroyed()) {
        services.browser.attachMediaPortalViewToMainBackground(services.browser.mediaPortalView);
      }
    };
    layoutApplicationView();
    mainWindow.on('resize', layoutApplicationView);
    attachPageDiagnostics(mainWindow, 'main', services.session);
    const mainSession = mainWindow.webContents.session;
    const canUseMainPermission = (webContents, permission) => (
      webContents === mainWindow?.webContents && (permission === 'media' || permission === 'fullscreen')
    );
    mainSession.setPermissionCheckHandler((webContents, permission) => canUseMainPermission(webContents, permission));
    mainSession.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(canUseMainPermission(webContents, permission));
    });
    mainWindow.setResizable(true);
    mainWindow.setMinimumSize(MAIN_WINDOW_MIN_WIDTH, MAIN_WINDOW_MIN_HEIGHT);
    mainWindow.on('close', (event) => {
      if (services.session.isQuitting) return;
      event.preventDefault();
      hideMainToTray();
    });
    mainWindow.on('minimize', notifyMainSuspend);
    mainWindow.on('show', services.sync.flushMainWindowRefresh);
    mainWindow.on('restore', services.sync.flushMainWindowRefresh);
    mainWindow.webContents.on('render-process-gone', () => {
      if (mainWindow === owner) services.sync.resetMain();
    });
    mainWindow.webContents.on('did-start-navigation', (event, _url, inPlace, mainFrame) => {
      if (mainWindow === owner && (event.isMainFrame ?? mainFrame) && !(event.isSameDocument ?? inPlace)) services.sync.resetMain();
    });
    if (process.platform === 'win32') {
      const showInTaskbar = () => {
        if (mainWindow !== owner || owner.isDestroyed()) return;
        mainWindow.setSkipTaskbar(false);
        const icon = windowsIcon().image;
        if (icon) mainWindow.setIcon(icon);
      };
      mainWindow.on('restore', showInTaskbar);
      mainWindow.on('show', showInTaskbar);
      if (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) {
        setImmediate(() => require('../windows-taskbar').refreshInstalledIcons({
          shell, executable: process.execPath, appId: WINDOWS_APP_ID, resource: windowsIcon().resource,
          links: [path.join(app.getPath('desktop'), '玄念.lnk'),
            path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', '玄念.lnk')],
        }));
      }
    }
    mainWindow.on('closed', () => {
      if (mainWindow !== owner) return;
      services.browser.destroyMediaPortalView({ notify: false });
    });
    loadAppHtml(mainWindow, 'index.html');
  }

  ipcMain.handle('search:status', (_event, force) => getFileSearchService().getStatus({ force: force === true }));
  ipcMain.handle('search:initialize', () => getFileSearchService().initialize());
  ipcMain.handle('search:query', (_event, query, options = {}) => getFileSearchService().search(query, options));
  ipcMain.handle('search:cancel', () => getFileSearchService().cancel());

  ipcMain.handle('main:openNoteEditor', (_event, noteId) => {
    const id = String(noteId || '').trim();
    if (!id) return false;
    navigate('notes', 'main:editNote', id);
    return true;
  });

  ipcMain.handle('window:setAlwaysOnTop', async (_event, enabled) => {
    const settings = await services.shortcuts.preferences.save({ alwaysOnTop: !!enabled });
    alwaysOnTop = !!settings.alwaysOnTop;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(alwaysOnTop);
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

  ipcMain.handle('window:moveStart', gestures.moveStart);
  ipcMain.on('window:moveMove', gestures.moveMove);
  ipcMain.on('window:moveEnd', gestures.moveEnd);
  ipcMain.handle('window:resizeStart', gestures.resizeStart);
  ipcMain.on('window:resizeMove', gestures.resizeMove);
  ipcMain.on('window:resizeEnd', gestures.resizeEnd);

  return {
    showMainWindow, applicationWindowForWebContents, showFileSearchWindow,
    getFileSearchService, createTray, createWindow,
    get mainWindow() { return mainWindow; },
    get tray() { return tray; },
    set tray(value) { tray = value; },
    get alwaysOnTop() { return alwaysOnTop; },
    set alwaysOnTop(value) { alwaysOnTop = value; },
    get fileSearchService() { return fileSearchService; },
  };
};
