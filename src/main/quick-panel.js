'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const {
  quickWindowPlatformOptions, configureQuickWindowPlatform, showQuickWindowPlatform,
} = require('../quick-window-policy');
const { appIconPath, loadAppHtml, attachPageDiagnostics } = require('./platform');
const { windowGestures } = require('./window-gestures');
const sourceDir = path.dirname(__dirname);

module.exports = function createQuick(services) {
  let quickWindow;
  let quickWindowEditorMode = false;
  let quickWindowNormalBounds = null;

  let quickWindowPrewarmTimer = null;

  let presentation = 0;

  let quickWindowFocusedOnce = false;

  let lastQuickToggleAt = 0;

  const gestures = windowGestures(() => quickWindow);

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

  function scheduleQuickWindowPrewarm(delay = 80) {
    if (quickWindowPrewarmTimer) clearTimeout(quickWindowPrewarmTimer);
    quickWindowPrewarmTimer = setTimeout(() => {
      quickWindowPrewarmTimer = null;
      if (services.session.isQuitting) return;
      if (!quickWindow || quickWindow.isDestroyed()) createQuickWindow();
    }, delay);
  }

  function hideQuickWindow() {
    if (!quickWindow || quickWindow.isDestroyed()) return false;
    presentation++;
    setQuickEditorMode(false);
    quickWindowFocusedOnce = false;
    try {
      if (quickWindow.isVisible()) quickWindow.hide();
    } catch (_error) {
      return false;
    }
    return true;
  }

  function createQuickWindow() {
    services.sync.resetQuick();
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
        preload: path.join(sourceDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: true,
      },
    });
    configureQuickWindowPlatform(quickWindow);
    attachPageDiagnostics(quickWindow, 'quick', services.session);
    const panel = quickWindow;
    gestures.watch(panel);
    quickWindow.on('focus', () => {
      if (panel !== quickWindow) return;
      quickWindowFocusedOnce = true;
    });
    quickWindow.on('blur', () => {
      const active = presentation;
      setTimeout(() => {
        if (panel !== quickWindow || presentation !== active) return;
        if (!quickWindow || quickWindow.isDestroyed() || !quickWindow.isVisible()) return;
        if (!quickWindowFocusedOnce || Date.now() - lastQuickToggleAt < 260) return;
        if (!quickWindow.isFocused()) hideQuickWindow();
      }, 80);
    });
    quickWindow.on('closed', () => {
      if (panel !== quickWindow) return;
      presentation++;
      services.sync.resetQuick();
      quickWindowFocusedOnce = false;
      quickWindow = null;
      scheduleQuickWindowPrewarm(240);
    });
    panel.webContents.on('did-finish-load', () => {
      if (panel !== quickWindow || !isQuickWindowUsable()) return;
      sendQuickWindow('quick:hotkey', services.shortcuts.hotkeyParts());
      if (panel.isVisible()) services.sync.flushQuickWindowRefresh();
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
    const active = ++presentation;
    lastQuickToggleAt = Date.now();
    const explicitTarget = services.focus.rememberPasteTarget(targetHwnd);
    if (!explicitTarget) {
      services.focus.readForegroundWindowHandleAsync()
        .then(hwnd => { if (active === presentation) services.focus.rememberPasteTarget(hwnd); })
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
    if (!quickWindow.webContents.isLoading()) services.sync.flushQuickWindowRefresh();
    showQuickWindowPlatform(quickWindow);
    sendQuickWindow('quick:hotkey', services.shortcuts.hotkeyParts());
  }

  ipcMain.handle('quick:hide', () => {
    hideQuickWindow();
    return true;
  });

  ipcMain.handle('quick:show', () => {
    showQuickWindow();
    return true;
  });

  ipcMain.handle('quick:setEditorMode', (_event, enabled) => setQuickEditorMode(enabled));

  ipcMain.handle('quick:moveStart', gestures.moveStart);
  ipcMain.on('quick:moveMove', gestures.moveMove);
  ipcMain.on('quick:moveEnd', gestures.moveEnd);

  ipcMain.handle('quick:pasteToActiveTarget', () => services.focus.pasteClipboardToActiveTarget());

  return {
    isQuickWindowUsable, sendQuickWindow, scheduleQuickWindowPrewarm, hideQuickWindow,
    showQuickWindow,
    get quickWindow() { return quickWindow; },
    get lastQuickToggleAt() { return lastQuickToggleAt; },
  };
};
