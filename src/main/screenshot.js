'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  app, BrowserWindow, ipcMain, clipboard, desktopCapturer, nativeImage, screen,
} = require('electron');
const { execFile } = require('child_process');
const { loadAppHtml, filePreviewUrl, runtimeLog } = require('./platform');
const { quickWindowPlatformOptions, configureQuickWindowPlatform, showQuickWindowPlatform } = require('../quick-window-policy');
const sourceDir = path.dirname(__dirname);

// A NativeImage can use logical points for getSize/crop even when its only
// representation is a Retina bitmap. Use one physical pixel space throughout.
function captureFrame(image) {
  const scaleFactor = Math.max(...image.getScaleFactors());
  const size = image.getSize(scaleFactor);
  if (!size.width || !size.height) throw Error('Empty screen frame');
  // Avoid a large raw IPC message on 6K/8K screens. PNG also preserves odd
  // physical dimensions that cannot be reconstructed from logical points.
  if (scaleFactor !== 1 || size.width * size.height > 16 * 1024 * 1024) {
    const png = image.toPNG({ scaleFactor });
    if (scaleFactor !== 1) image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) throw Error('Invalid display image');
    return { image, size: image.getSize(), pixels: { png } };
  }
  return { image, size, pixels: { bitmap: image.toBitmap() } };
}

function clipRectangle({ x, y, width, height }, size) {
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const right = Math.min(size.width, Math.round(x + width));
  const bottom = Math.min(size.height, Math.round(y + height));
  x = Math.max(0, Math.round(x));
  y = Math.max(0, Math.round(y));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

module.exports = function createCapture(services) {
  let busy = false;
  let selection;
  let warmup;

  function triggerWechatScreenshot() {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.SendKeys]::SendWait("%a")',
    ].join('; ');
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true }, () => {});
  }

  function isWechatRunning() {
    if (process.platform !== 'win32') return false;
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-Command', 'Get-Process -Name WeChat -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty ProcessName'], { windowsHide: true, timeout: 1800 }, (error, stdout) => {
        resolve(!error && !!stdout?.trim());
      });
    });
  }

  // A warmup may run before the main window is hidden. Never retain those
  // pixels or return an image from an earlier screen, window or display.
  function warmUpScreenCapturer() {
    if (warmup || busy) return;
    warmup = desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .catch(() => {}).finally(() => { warmup = null; });
  }

  async function getScreenCapture(display) {
    const width = Math.round(display.bounds.width * display.scaleFactor);
    const height = Math.round(display.bounds.height * display.scaleFactor);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width, height },
    });
    const source = sources.find(item => String(item.display_id) === String(display.id)) ||
      (sources.length === 1 && !sources[0].display_id && screen.getAllDisplays().length === 1 ? sources[0] : null);
    if (!source?.thumbnail || source.thumbnail.isEmpty()) return null;
    return captureFrame(source.thumbnail);
  }

  function createOrdinaryStickyFromScreenshot(result, imageDigest = '') {
    if (!result?.path || !fs.existsSync(result.path)) return null;
    const data = services.store.loadData({ clone: false });
    const projectId = '';
    const note = {
      id: `sticky_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      projectId,
      order: Math.max(0, ...data.stickyNotes.filter((item) => item.projectId === projectId).map((item) => Number(item.order || 0))) + 1,
      title: '截图便签',
      content: '',
      attachments: [{
        kind: 'image',
        name: path.basename(result.path),
        path: result.path,
        ext: 'png',
      }],
      sourceRecordDigest: imageDigest,
      ordinary: true,
    };
    const saved = services.store.saveData({ ...data, stickyNotes: [note, ...data.stickyNotes] },
      { skipLocalizeAssets: true, clone: false });
    services.sync.broadcastDataRefresh(saved, { notifySticky: false });
    services.sticky.showStickyNoteWindow({ noteId: note.id, source: 'sticky' });
    return note;
  }

  async function captureScreenshotToClipboard(options = {}, ownerWindow = null) {
    if (busy) return null;
    busy = true;
    const target = options.hideWindow ? (ownerWindow || services.windows.mainWindow) : null;
    let previousOpacity;
    let focused = false;
    try {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      if (target && !target.isDestroyed() && target.isVisible()) {
        previousOpacity = target.getOpacity?.() ?? 1;
        focused = !!target.isFocused?.();
        target.setOpacity(0);
        await new Promise(resolve => setTimeout(resolve, 28));
      }
      const selected = await captureScreenSelection(display);
      if (!selected) return null;
      const { image, png, result } = selected;
      const imageHash = png ? services.clipboard.imageHashFromBuffer(png) : '';
      const imageDigest = imageHash ? `image:${imageHash}` : `screenshot:${result.path}`;
      if (!image.isEmpty()) {
        clipboard.writeImage(image);
        services.clipboard.rememberSelfClipboardDigest(imageDigest, services.clipboard.SELF_IMAGE_SUPPRESS_MS);
      }
      const preview = filePreviewUrl(result.path);
      services.clipboard.addClipboardRecord({
        type: 'image',
        content: '\u56fe\u7247\u5185\u5bb9',
        preview,
        files: [result.path],
        imageHash,
        sizeText: '\u622a\u56fe',
        clipboardDigest: imageDigest,
      });
      if (result.pin && createOrdinaryStickyFromScreenshot(result, imageDigest)) focused = false;
      return { ...result, preview };
    } finally {
      busy = false;
      if (previousOpacity !== undefined && !target.isDestroyed()) {
        target.setOpacity(previousOpacity);
        if (focused && target.isVisible() && !target.isMinimized()) target.focus();
      }
    }
  }

  function captureScreenSelection(display) {
    const { bounds } = display;
    const win = new BrowserWindow({
      ...quickWindowPlatformOptions(),
      ...bounds,
      show: false,
      frame: false,
      thickFrame: false,
      roundedCorners: false,
      useContentSize: true,
      enableLargerThanScreen: true,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      fullscreenable: false,
      skipTaskbar: true,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        preload: path.join(sourceDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: 'screenshot-selector',
        backgroundThrottling: false,
      },
    });
    return new Promise(resolve => {
      // Only startup is bounded. Once visible, the user has unlimited time.
      const timer = setTimeout(() => finish(null), 15000);
      const displayChanged = (_event, changed, metrics) => {
        if (changed.id === display.id && (!metrics || metrics.some(key =>
          ['bounds', 'rotation', 'scaleFactor'].includes(key)))) finish(null);
      };
      const finish = value => {
        if (selection?.win !== win) return;
        selection = null;
        clearTimeout(timer);
        screen.removeListener('display-removed', displayChanged);
        screen.removeListener('display-metrics-changed', displayChanged);
        resolve(value);
        if (!win.isDestroyed()) win.destroy();
      };
      const fail = error => {
        runtimeLog('screenshot: ' + error.message);
        finish(null);
      };
      selection = { win, timer, finish, fail };
      try {
        screen.on('display-removed', displayChanged);
        screen.on('display-metrics-changed', displayChanged);
        configureQuickWindowPlatform(win);
        win.setAlwaysOnTop(true, 'screen-saver');
        win.setMenuBarVisibility(false);
        // The constructor can clamp even a frameless window to the work area.
        // Restore the complete display, including the menu bar and taskbar.
        win.setBounds(bounds, false);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', event => event.preventDefault());
        win.once('closed', () => finish(null));
        win.webContents.once('render-process-gone', () => finish(null));
        Promise.all([getScreenCapture(display), loadAppHtml(win, 'screenshot-select.html')])
          .then(([frame, loaded]) => {
            if (selection?.win !== win) return;
            if (loaded === false || !frame || win.isDestroyed() || win.webContents.isDestroyed()) return finish(null);
            const { image, size, pixels } = frame;
            Object.assign(selection, { image, size });
            win.webContents.send('screenshot-selector:init', { ...size, ...pixels });
          }).catch(fail);
      } catch (error) { fail(error); }
    });
  }

  function ownsSelection(event) {
    return selection && !selection.win.isDestroyed() && event.sender === selection.win.webContents;
  }

  ipcMain.handle('screenshot-selector:ready', event => {
    if (!ownsSelection(event) || !selection.image) return false;
    const { win, timer, fail } = selection;
    try {
      showQuickWindowPlatform(win);
      clearTimeout(timer);
      return true;
    } catch (error) { fail(error); return false; }
  });

  ipcMain.handle('screenshot-selector:done', (event, rect) => {
    if (!ownsSelection(event)) return null;
    const { finish, fail, image, size } = selection;
    if (!rect || rect.canceled || !size) { finish(null); return null; }
    try {
      const crop = clipRectangle(rect, size);
      if (!crop) { finish(null); return null; }
      const cropped = image.crop(crop);
      const png = cropped.toPNG();
      if (!png.length) throw Error('Empty screenshot');
      const folder = path.join(app.getPath('userData'), 'screenshots');
      fs.mkdirSync(folder, { recursive: true });
      const name = 'screenshot-' + Date.now() + '-' + crypto.randomUUID().slice(0, 8) + '.png';
      const file = path.join(folder, name);
      fs.writeFileSync(file, png, { flag: 'wx' });
      const result = { kind: 'image', name, path: file, pin: !!rect.pin };
      finish({ result, image: cropped, png });
      return result;
    } catch (error) { fail(error); return null; }
  });

  ipcMain.handle('screenshot:capture', async (event, options = {}) => {
    if (!options.forceInternal && await isWechatRunning()) {
      triggerWechatScreenshot();
      return { delegatedToWechat: true };
    }
    return captureScreenshotToClipboard(options, services.windows.applicationWindowForWebContents(event.sender));
  });

  ipcMain.handle('screenshot:warmup', () => {
    warmUpScreenCapturer();
    return true;
  });

  return {
    captureScreenshotToClipboard,
  };
};
