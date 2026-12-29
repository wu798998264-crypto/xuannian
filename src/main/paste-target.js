'use strict';

const { copyContent } = require('../copy-content');
const fs = require('fs');
const macDesktop = require('./mac-desktop');
const { clipboard } = require('electron');
const { execFile } = require('child_process');
const { clipboardHelperPath, normalizeExistingFilePaths, sleep } = require('./platform');

module.exports = function createFocus(services) {
  let lastPasteTargetHwnd = '';
  let lastPasteTargetAt = 0;
  let pendingCompositePaste = null;

  function readForegroundWindowHandleAsync() {
    if (process.platform === 'darwin') return Promise.resolve(String(macDesktop.frontmost?.() || ''));
    if (process.platform !== 'win32') return Promise.resolve('');
    return new Promise((resolve) => {
      const helper = clipboardHelperPath();
      if (process.platform === 'win32' && fs.existsSync(helper)) {
        execFile(helper, ['foreground'], {
          windowsHide: true,
          timeout: 700,
          maxBuffer: 1024,
        }, (_error, stdout) => {
          const value = String(stdout || '').trim();
          resolve(/^\d+$/.test(value) && value !== '0' ? value : '');
        });
        return;
      }
      const script = [
        'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class XuanNianForegroundAsync { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }\'',
        '[Console]::Out.Write([XuanNianForegroundAsync]::GetForegroundWindow().ToInt64())',
      ].join('\n');
      execFile('powershell.exe', ['-NoProfile', '-Command', script], {
        windowsHide: true,
        timeout: 1200,
        maxBuffer: 1024,
      }, (_error, stdout) => {
        const value = String(stdout || '').trim();
        resolve(/^\d+$/.test(value) && value !== '0' ? value : '');
      });
    });
  }

  function normalizeWindowHandle(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
      return BigInt(text).toString();
    } catch (_error) {
      return text.replace(/^0+/, '') || '0';
    }
  }

  function nativeWindowHandleString(win) {
    if (!win || win.isDestroyed()) return '';
    try {
      const handle = win.getNativeWindowHandle();
      if (!Buffer.isBuffer(handle) || !handle.length) return '';
      if (process.platform === 'win32') {
        return normalizeWindowHandle(handle.readBigUInt64LE(0).toString());
      }
      return normalizeWindowHandle(handle.readUInt32LE(0).toString());
    } catch (_error) {
      return '';
    }
  }

  function rememberPasteTarget(hwnd) {
    const normalized = normalizeWindowHandle(hwnd);
    lastPasteTargetHwnd = '';
    lastPasteTargetAt = 0;
    if (!/^[1-9]\d*$/.test(normalized)) return false;
    if (process.platform === 'darwin' && Number(normalized) === process.pid) return false;
    const quickHwnd = nativeWindowHandleString(services.quick.quickWindow);
    const mainHwnd = nativeWindowHandleString(services.windows.mainWindow);
    if (normalized === quickHwnd || normalized === mainHwnd) return false;
    lastPasteTargetHwnd = normalized;
    lastPasteTargetAt = Date.now();
    return true;
  }

  function activateWindowAndPaste(hwnd) {
    return new Promise((resolve) => {
      const helper = clipboardHelperPath();
      if (process.platform === 'win32' && fs.existsSync(helper)) {
        execFile(helper, ['paste', String(hwnd || '')], {
          windowsHide: true,
          timeout: 900,
          maxBuffer: 1024,
        }, (error) => {
          resolve(!error);
        });
        return;
      }
      const script = [
        'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class XuanNianPasteFast { [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo); }\'',
        '$KEYUP = 2',
        '$raw = $env:XUANNIAN_TARGET_HWND',
        'if ($raw -and $raw -ne "0") {',
        '  $hwnd = [IntPtr][Int64]$raw',
        '  if ([XuanNianPasteFast]::IsIconic($hwnd)) { [XuanNianPasteFast]::ShowWindowAsync($hwnd, 9) | Out-Null; Start-Sleep -Milliseconds 35 }',
        '  [XuanNianPasteFast]::BringWindowToTop($hwnd) | Out-Null',
        '  [XuanNianPasteFast]::SetForegroundWindow($hwnd) | Out-Null',
        '  Start-Sleep -Milliseconds 35',
        '} else { Start-Sleep -Milliseconds 15 }',
        '[XuanNianPasteFast]::keybd_event(0x11, 0, 0, 0)',
        'Start-Sleep -Milliseconds 6',
        '[XuanNianPasteFast]::keybd_event(0x56, 0, 0, 0)',
        'Start-Sleep -Milliseconds 6',
        '[XuanNianPasteFast]::keybd_event(0x56, 0, $KEYUP, 0)',
        'Start-Sleep -Milliseconds 6',
        '[XuanNianPasteFast]::keybd_event(0x11, 0, $KEYUP, 0)',
      ].join('\n');
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        windowsHide: true,
        timeout: 1600,
        env: { ...process.env, XUANNIAN_TARGET_HWND: String(hwnd || '') },
      }, (error) => {
        resolve(!error);
      });
    });
  }

  async function activateWindowAndPasteWithRetry(hwnd, retries = 1) {
    if (!hwnd) return false;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const ok = await activateWindowAndPaste(hwnd);
      if (ok) return true;
      await sleep(90 + attempt * 60);
    }
    return false;
  }

  async function pasteClipboardToActiveTarget() {
    const original = lastPasteTargetHwnd;
    services.quick.hideQuickWindow();
    await sleep(35);
    if (original !== lastPasteTargetHwnd || services.quick.quickWindow?.isVisible()) return false;
    const targetFresh = lastPasteTargetHwnd && (!lastPasteTargetAt || Date.now() - lastPasteTargetAt < 120000);
    if (pendingCompositePaste?.text && pendingCompositePaste.files?.length) {
      const pending = pendingCompositePaste;
      pendingCompositePaste = null;
      const hwnd = lastPasteTargetHwnd;
      if (!hwnd || !targetFresh) return false;
      if (process.platform === 'win32') {
        return pasteCompositeToTarget(hwnd, pending);
      }
    }
    if (process.platform === 'win32') {
      if (!lastPasteTargetHwnd || !targetFresh) return false;
      return activateWindowAndPasteWithRetry(lastPasteTargetHwnd, 1);
    }
    return !!(targetFresh && macDesktop.paste?.(Number(lastPasteTargetHwnd)));
  }

  async function pasteCompositeToTarget(hwnd, pending) {
    const files = normalizeExistingFilePaths(pending?.files || []);
    const text = copyContent(pending?.text);
    if (!hwnd || !files.length) return false;
    if (text) {
      services.clipboard.copyText(text, 4000);
      if (!await activateWindowAndPasteWithRetry(hwnd, 1)) return false;
      await sleep(90);
      if (clipboard.readText() !== text) return false;
      if (!await services.clipboard.copyFileToClipboard(files, pending.action || 'copy', '', { stagePaste: false })) return false;
      const sequence = await services.clipboard.readClipboardSequence();
      const pastedFiles = await activateWindowAndPasteWithRetry(hwnd, 1);
      if (sequence) setTimeout(async () => {
        try {
          if (sequence === await services.clipboard.readClipboardSequence()) {
            await services.clipboard.copyFileToClipboard(files, pending.action || 'copy', text, { stagePaste: false });
          }
        } catch {}
      }, 160);
      return pastedFiles;
    }
    return activateWindowAndPasteWithRetry(hwnd, 1);
  }

  return {
    readForegroundWindowHandleAsync, rememberPasteTarget, pasteClipboardToActiveTarget,
    get pendingCompositePaste() { return pendingCompositePaste; },
    set pendingCompositePaste(value) { pendingCompositePaste = value; },
  };
};
