'use strict';

const fs = require('fs');
const path = require('path');
const { app, Menu, nativeImage } = require('electron');
const { attachEditableContextMenu } = require('../editable-context-menu');
const { pathToFileURL, fileURLToPath } = require('url');
const { readJsonWithRecoverySync } = require('../data-persistence');
const sourceDir = path.dirname(__dirname);
const packedResources = path.basename(path.dirname(sourceDir)) === 'app.asar'
  ? path.dirname(path.dirname(sourceDir)) : null;

const STABLE_USER_DATA_DIR_NAME = '玄念';

function configureStableUserDataPath() {
  try {
    const stableUserDataPath = path.join(app.getPath('appData'), STABLE_USER_DATA_DIR_NAME);
    app.setPath('userData', stableUserDataPath);
  } catch {}
}

// Pin the same identity as the installed shortcut before the first native window.
const WINDOWS_APP_ID = 'app.xuannian.desktop';

function userDataFile() {
  return path.join(app.getPath('userData'), 'xuannian-data.json');
}

let taskbarIcon;
function windowsIcon() {
  return taskbarIcon ||= require('../windows-taskbar').windowsTaskbarIcon({
    nativeImage, source: sourceDir, resources: packedResources || process.resourcesPath,
    userData: app.getPath('userData'), executable: startupExecutablePath(),
    portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
  });
}

function windowsLaunchDetails() {
  if (process.platform !== 'win32') return null;
  return {
    appId: WINDOWS_APP_ID,
    ...(app.isPackaged ? {
      appIconPath: windowsIcon().resource, appIconIndex: 0,
      relaunchCommand: '"' + startupExecutablePath() + '"', relaunchDisplayName: '玄念',
    } : {}),
  };
}

function appIconPath() {
  const ico = path.join(sourceDir, 'xuannian-logo.ico');
  if (fs.existsSync(ico)) return ico;
  const png = path.join(sourceDir, 'xuannian-logo-256.png');
  return fs.existsSync(png) ? png : undefined;
}

function trayIconImage() {
  if (process.platform === 'win32') {
    // Preserve the ICO path: Electron requests the exact Windows small-icon
    // size from it. Resizing a NativeImage here would discard the hinted frames.
    const folder = packedResources ? path.join(packedResources, 'icons') : sourceDir;
    const file = path.join(folder, 'xuannian-tray-win.ico');
    if (fs.existsSync(file)) {
      const tray = nativeImage.createFromPath(file);
      if (!tray.isEmpty()) return tray;
    }
    const image = windowsIcon().image;
    if (image) return image;
  }
  for (const name of ['xuannian-tray.ico', 'xuannian-tray.png']) {
    const file = path.join(sourceDir, name);
    if (!fs.existsSync(file)) continue;
    const image = nativeImage.createFromPath(file);
    if (!image.isEmpty()) return image;
  }
  const fallback = appIconPath();
  return fallback ? nativeImage.createFromPath(fallback) : nativeImage.createEmpty();
}

function startupExecutablePath() {
  const portableExecutable = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (portableExecutable && fs.existsSync(portableExecutable)) return portableExecutable;
  return process.execPath;
}

function loginPreferenceFile() {
  // A login item belongs to this OS account, even if the user shares a storage folder.
  return path.join(app.getPath('userData'), 'login-preference.json');
}

function readOpenAtLogin() {
  return readJsonWithRecoverySync(loginPreferenceFile(), { enabled: true })?.enabled !== false;
}

function applyOpenAtLogin(enabled) {
  const options = process.platform === 'win32' ? { path: startupExecutablePath() } : {};
  app.setLoginItemSettings({ ...options, openAtLogin: enabled });
  const status = app.getLoginItemSettings(options);
  const requiresApproval = enabled && status.status === 'requires-approval';
  if (status.openAtLogin !== enabled && !requiresApproval) {
    throw Error('系统未能更新玄念的登录启动项。');
  }
  return { enabled, requiresApproval };
}

function appHtmlPath(fileName) {
  const candidates = [
    path.join(sourceDir, '..', fileName),
    path.join(app.getAppPath(), fileName),
    path.join(process.resourcesPath || '', 'app', fileName),
  ];
  return candidates.find((filePath) => {
    try {
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  }) || candidates[0];
}

async function loadAppHtml(win, fileName, options = {}) {
  for (const target of new Set([appHtmlPath(fileName), path.join(app.getAppPath(), fileName)])) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
    try {
      runtimeLog(`load ${fileName}: ${target}`);
      await win.webContents.loadFile(target, options);
      return true;
    } catch (error) {
      runtimeLog(`load ${fileName} failed: ${error?.message || error}`);
    }
  }
  return false;
}

function attachPageDiagnostics(win, label, session) {
  const contents = win.webContents;
  attachEditableContextMenu(win, Menu);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // These windows have the desktop preload. Opening even a local document
  // belongs in the system viewer, never in a privileged application page.
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    runtimeLog(`${label} did-fail-load ${errorCode} ${errorDescription} ${validatedURL}`);
  });
  let recovery, last = 0;
  const restore = () => {
    clearTimeout(recovery);
    recovery = null;
    if (session.isQuitting || win.isDestroyed() || contents.isDestroyed() || !contents.isCrashed()) return;
    last = Date.now();
    contents.reload();
  };
  contents.on('render-process-gone', (_event, details) => {
    runtimeLog(`${label} render-process-gone ${JSON.stringify(details || {})}`);
    if (details?.reason === 'clean-exit' || session.isQuitting || Date.now() - last < 30000 || recovery) return;
    recovery = setTimeout(restore, 120);
  });
  // A repeat failure waits for a deliberate re-open instead of crash-looping.
  win.on('show', () => { if (last && !recovery) restore(); });
  win.once('closed', () => clearTimeout(recovery));
  if (process.env.XUANNIAN_DEBUG_LOG !== '1') return;
  win.webContents.on('dom-ready', () => {
    runtimeLog(`${label} dom-ready ${win.webContents.getURL()}`);
  });
  win.webContents.on('did-finish-load', () => {
    runtimeLog(`${label} did-finish-load ${win.webContents.getURL()}`);
  });
  win.webContents.on('console-message', ({ level, message, lineNumber: line, sourceId }) => {
    runtimeLog(`${label} console ${level} ${sourceId}:${line} ${message}`);
  });
}

let preparedHelper;
function clipboardHelperPath() {
  const name = 'XuanNianClipboardHelper.exe';
  if (!app.isPackaged) return path.join(sourceDir, 'native', name);
  if (preparedHelper) return preparedHelper;
  const primary = path.join(process.resourcesPath, 'native', name);
  const source = fs.existsSync(primary) ? primary : path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'native', name);
  // Keep the long-running watcher outside the installation. Compare once per
  // launch, including updates of equal size or carrying an older build date.
  const folder = path.join(app.getPath('userData'), 'native');
  const stable = path.join(folder, name);
  let temp;
  try {
    const bytes = fs.readFileSync(source);
    fs.mkdirSync(folder, { recursive:true });
    if (fs.lstatSync(folder).isSymbolicLink()) return preparedHelper = source;
    const stat = fs.lstatSync(stable, { throwIfNoEntry:false });
    if (!stat?.isFile() || stat.size !== bytes.length || !fs.readFileSync(stable).equals(bytes)) {
      temp = stable + '.' + require('node:crypto').randomUUID() + '.tmp';
      fs.writeFileSync(temp, bytes, { flag:'wx' });
      fs.renameSync(temp, stable);
    }
    return preparedHelper = stable;
  } catch {
    if (temp) { try { fs.unlinkSync(temp); } catch {} }
    return preparedHelper = source;
  }
}

let logTimer, logPending = '', logWriting = false;
function runtimeLog(message) {
  if (!app.isPackaged && process.env.XUANNIAN_DEBUG_LOG !== '1') return;
  logPending = (logPending + '[' + new Date().toISOString() + '] ' + message + '\n').slice(-65536);
  if (!logTimer && !logWriting) logTimer = setTimeout(flushLog, 80);
}

async function flushLog() {
  logTimer = null;
  logWriting = true;
  try {
    const file = path.join(app.getPath('userData'), 'xuannian-runtime.log');
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat?.size > 1024 * 1024) await fs.promises.rename(file, path.join(path.dirname(file), 'xuannian-runtime.old.log'));
    const batch = logPending;
    logPending = '';
    if (batch) await fs.promises.appendFile(file, batch);
  } catch { logPending = ''; }
  finally {
    logWriting = false;
    if (logPending && !logTimer) logTimer = setTimeout(flushLog, 80);
  }
}

function flushExitLog() {
  clearTimeout(logTimer);
  if (!logPending) return;
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'xuannian-runtime.log'), logPending); } catch {}
  logPending = '';
}

function normalizeExistingFilePaths(filePaths) {
  const seen = new Set();
  const files = [];
  for (const value of Array.isArray(filePaths) ? filePaths : [filePaths]) {
    const raw = String(value || '');
    const input = process.platform === 'darwin' ? raw : raw.trim();
    if (!input || !path.isAbsolute(input) || !fs.existsSync(input)) continue;
    let normalized = path.normalize(input);
    try {
      normalized = fs.realpathSync.native(normalized);
    } catch {}
    const key = process.platform === 'darwin' ? normalized : normalized.toLocaleLowerCase('en-US');
    if (seen.has(key)) continue;
    seen.add(key);
    files.push(normalized);
  }
  return files;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readDataJson(file, fallback) {
  return readJsonWithRecoverySync(file, fallback, {
    onRecover: ({ backupFile }) => runtimeLog(`restored data file from backup: ${backupFile}`),
  });
}

function isImageFile(filePath) {
  return /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(filePath || '');
}

function isVideoFile(filePath) {
  return /\.(mp4|mov|m4v|avi|mkv|webm|wmv|flv|mpeg|mpg)$/i.test(filePath || '');
}

function isAudioFile(filePath) {
  return /\.(mp3|wav|m4a|aac|flac|ogg|wma)$/i.test(filePath || '');
}

function attachmentKindFromPath(filePath) {
  if (isImageFile(filePath)) return 'image';
  if (isVideoFile(filePath)) return 'video';
  if (isAudioFile(filePath)) return 'audio';
  return 'file';
}

function filePreviewUrl(filePath) {
  return pathToFileURL(filePath).href;
}

function parseFileUrl(value = '') {
  if (!/^file:\/\//i.test(String(value || ''))) return '';
  try {
    const url = String(value).replace(/^file:\/{5}(?=[^/])/i, 'file://').replace(/^file:\/{4}(?=[^/])/i, 'file:///')
      .replace(/%(?![\da-f]{2})/gi, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F');
    return fileURLToPath(url);
  } catch {
    return '';
  }
}

function trimMapSize(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

module.exports = {
  configureStableUserDataPath, WINDOWS_APP_ID, userDataFile, windowsIcon,
  windowsLaunchDetails, appIconPath, trayIconImage, loginPreferenceFile, readOpenAtLogin,
  applyOpenAtLogin, loadAppHtml, attachPageDiagnostics, clipboardHelperPath, runtimeLog, flushExitLog,
  normalizeExistingFilePaths, sleep, readDataJson, isImageFile,
  attachmentKindFromPath, filePreviewUrl, parseFileUrl, trimMapSize,
};
