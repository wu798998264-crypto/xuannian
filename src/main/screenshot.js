'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  app, BrowserWindow, ipcMain, clipboard, desktopCapturer, screen,
} = require('electron');
const { execFile } = require('child_process');
const { loadAppHtml, filePreviewUrl, runtimeLog } = require('./platform');
const sourceDir = path.dirname(__dirname);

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

  async function getScreenCapture(primary) {
    const width = Math.round(primary.bounds.width * (primary.scaleFactor || 1));
    const height = Math.round(primary.bounds.height * (primary.scaleFactor || 1));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width, height },
    });
    const source = sources.find((item) => String(item.display_id ?? '') === String(primary.id)) || sources[0];
    if (!source || source.thumbnail.isEmpty()) return null;
    return source.thumbnail;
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
      if (target && !target.isDestroyed() && target.isVisible()) {
        previousOpacity = target.getOpacity?.() ?? 1;
        focused = !!target.isFocused?.();
        target.setOpacity(0);
        await new Promise(resolve => setTimeout(resolve, 28));
      }
      const selected = await captureScreenSelection();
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

  function captureScreenSelection() {
    const display = screen.getPrimaryDisplay();
    const { bounds } = display;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      fullscreenable: false,
      skipTaskbar: true,
      transparent: false,
      backgroundColor: '#101010',
      hasShadow: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        preload: path.join(sourceDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    return new Promise(resolve => {
      // Only startup is bounded. Once visible, the user has unlimited time.
      const timer = setTimeout(() => finish(null), 15000);
      const finish = value => {
        if (selection?.win !== win) return;
        selection = null;
        clearTimeout(timer);
        resolve(value);
        if (!win.isDestroyed()) win.destroy();
      };
      const fail = error => {
        runtimeLog('screenshot: ' + error.message);
        finish(null);
      };
      selection = { win, timer, finish, fail };
      try {
        win.setMenuBarVisibility(false);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.once('closed', () => finish(null));
        win.webContents.once('render-process-gone', () => finish(null));
        Promise.all([getScreenCapture(display), loadAppHtml(win, 'screenshot-select.html')])
          .then(([image, loaded]) => {
            if (selection?.win !== win) return;
            if (loaded === false || !image || win.isDestroyed() || win.webContents.isDestroyed()) return finish(null);
            const size = image.getSize();
            const scale = Math.min(1, 1024 / size.width, 640 / size.height);
            const preview = scale === 1 ? image : image.resize({
              width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good',
            });
            Object.assign(selection, { image, size });
            win.webContents.send('screenshot-selector:init', {
              ...size, dataUrl: 'data:image/jpeg;base64,' + preview.toJPEG(48).toString('base64'),
            });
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
      win.show();
      win.focus();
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
