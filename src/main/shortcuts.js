'use strict';

const macHotkeys = require('../mac-hotkeys');
const fs = require('fs');
const macDesktop = require('./mac-desktop');
const { ipcMain, globalShortcut } = require('electron');
const { createMacShortcutRegistry } = require('../mac-shortcut-registry');
const { spawn } = require('child_process');
const { writeJsonAtomicSync } = require('../data-persistence');
const {
  loginPreferenceFile, readOpenAtLogin, applyOpenAtLogin, clipboardHelperPath, runtimeLog,
} = require('./platform');

module.exports = function createShortcuts(services) {
  let quickHotkey = 'Ctrl+Alt+X';
  let screenshotHotkey = 'Ctrl+Alt+D';
  let quickStickyHotkey = 'Ctrl+Alt+S';
  let fileSearchHotkey = 'Ctrl+Alt+A';

  let mouseHotkeyProcess;
  let keyboardHotkeyProcess;
  let nativeHotkeyProcess;
  let lastStickyHotkeyAt = 0;

  function normalizeAccelerator(hotkey) {
    return String(hotkey || 'Ctrl+Alt+X').replace(/\bCtrl\b/g, 'CommandOrControl');
  }

  function isMouseHotkey(hotkey) {
    return /(?:^|\+)(MouseLeft|MouseRight|MouseMiddle)$/i.test(String(hotkey || ''));
  }

  function isKeyboardHotkey(hotkey) {
    const value = String(hotkey || '').trim();
    return !!value && !isMouseHotkey(value) && !/(?:^|\+)Wheel$/i.test(value);
  }

  function watchHook(child, active, clear) {
    // Buffers belong to one helper. Never use a late event from a retired hook.
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (!active()) return;
      const lines = (buffer + chunk).split(/\r?\n/);
      buffer = lines.pop();
      for (const line of lines) {
        const [action, hwnd, x, y] = line.trim().split(/\t+/);
        if (action === 'QUICK') services.quick.showQuickWindow(hwnd);
        else if (action === 'SCREENSHOT') triggerScreenshotHotkey().catch(() => {});
        else if (action === 'STICKY') triggerQuickStickyHotkey();
        else if (action === 'CLICK') handleGlobalMouseClick(hwnd, x, y);
      }
    });
    child.once('error', error => {
      if (active()) clear();
      runtimeLog('hotkey helper: ' + error.message);
    });
    child.once('exit', () => { if (active()) clear(); });
  }

  function stopMouseHotkeyHook() {
    const process = mouseHotkeyProcess;
    mouseHotkeyProcess = null;
    if (process && !process.killed) process.kill();
  }

  function stopKeyboardHotkeyHook() {
    const process = keyboardHotkeyProcess;
    keyboardHotkeyProcess = null;
    if (process && !process.killed) process.kill();
  }

  function stopNativeHotkeyHook() {
    const process = nativeHotkeyProcess;
    nativeHotkeyProcess = null;
    if (process && !process.killed) process.kill();
  }

  function pointInBounds(point, bounds, padding = 0) {
    if (!point || !bounds) return false;
    return point.x >= bounds.x - padding
      && point.x <= bounds.x + bounds.width + padding
      && point.y >= bounds.y - padding
      && point.y <= bounds.y + bounds.height + padding;
  }

  function handleGlobalMouseClick(hwnd, x, y) {
    if (!services.quick.quickWindow || services.quick.quickWindow.isDestroyed() || !services.quick.quickWindow.isVisible()) return;
    if (Date.now() - services.quick.lastQuickToggleAt < 220) return;
    const point = { x: Number(x), y: Number(y) };
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    if (pointInBounds(point, services.quick.quickWindow.getBounds(), 1)) return;
    services.quick.hideQuickWindow();
  }

  async function triggerScreenshotHotkey() {
    const data = services.store.loadData({ clone: false });
    const result = await services.capture.captureScreenshotToClipboard({
      forceInternal: true,
      hideWindow: !!data.settings?.hideWindowOnScreenshot,
    }, services.windows.mainWindow);
    if (services.windows.mainWindow && !services.windows.mainWindow.isDestroyed()) {
      services.windows.mainWindow.webContents.send('native-screenshot-captured', result);
    }
  }

  function triggerQuickStickyHotkey() {
    if (Date.now() - lastStickyHotkeyAt < 350) return;
    lastStickyHotkeyAt = Date.now();
    services.sticky.showStickyNoteWindow({ editNew: true, source: 'sticky' });
  }

  function nativeBindings(settings, mouse = false) {
    return [settings.quickMenuHotkey, settings.screenshotHotkey, settings.quickStickyHotkey].map(value => {
      if (mouse) return isMouseHotkey(value) ? value : '';
      return isKeyboardHotkey(value) ? normalizeAccelerator(value).replace(/\bCommandOrControl\b/g, 'Ctrl') : '';
    });
  }

  function startKeyboardHotkeyHook(settings = {}) {
    stopKeyboardHotkeyHook();
    if (process.platform !== 'win32') return true;
    const [quickKey, screenshotKey, stickyKey] = nativeBindings(settings);
    if (!quickKey && !screenshotKey && !stickyKey) return true;

    const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class XuanNianKeyboardHook {
  private const int WH_KEYBOARD_LL = 13;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_SYSKEYDOWN = 0x0104;
  private const int VK_CONTROL = 0x11;
  private const int VK_MENU = 0x12;
  private const int VK_SHIFT = 0x10;
  private const int VK_LWIN = 0x5B;
  private const int VK_RWIN = 0x5C;

  private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
  private static readonly LowLevelKeyboardProc Proc = HookCallback;
  private static IntPtr HookId = IntPtr.Zero;
  private static string Quick = "";
  private static string Screenshot = "";
  private static string Sticky = "";
  private static string LastAction = "";
  private static int LastTick = 0;

  [StructLayout(LayoutKind.Sequential)]
  private struct KeyboardEvent {
    public int VkCode;
    public int ScanCode;
    public int Flags;
    public int Time;
    public IntPtr ExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Point {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Message {
    public IntPtr HWnd;
    public uint Value;
    public UIntPtr WParam;
    public IntPtr LParam;
    public uint Time;
    public Point Position;
    public uint Private;
  }

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")]
  private static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  private static bool Down(int key) {
    return (GetAsyncKeyState(key) & 0x8000) != 0;
  }

  private static string KeyName(int vk) {
    if (vk >= 0x30 && vk <= 0x39) return ((char)vk).ToString();
    if (vk >= 0x41 && vk <= 0x5A) return ((char)vk).ToString();
    if (vk >= 0x70 && vk <= 0x87) return "F" + (vk - 0x6F).ToString();
    switch (vk) {
      case 0x08: return "Backspace";
      case 0x09: return "Tab";
      case 0x0D: return "Enter";
      case 0x1B: return "Escape";
      case 0x20: return "Space";
      case 0x21: return "PageUp";
      case 0x22: return "PageDown";
      case 0x23: return "End";
      case 0x24: return "Home";
      case 0x25: return "ArrowLeft";
      case 0x26: return "ArrowUp";
      case 0x27: return "ArrowRight";
      case 0x28: return "ArrowDown";
      case 0x2D: return "Insert";
      case 0x2E: return "Delete";
      default: return "";
    }
  }

  private static string Current(int vk) {
    string key = KeyName(vk);
    if (String.IsNullOrEmpty(key)) return "";
    var parts = new List<string>();
    if (Down(VK_CONTROL)) parts.Add("Ctrl");
    if (Down(VK_LWIN) || Down(VK_RWIN)) parts.Add("Meta");
    if (Down(VK_MENU)) parts.Add("Alt");
    if (Down(VK_SHIFT)) parts.Add("Shift");
    parts.Add(key);
    return string.Join("+", parts);
  }

  private static bool Emit(string action) {
    int now = Environment.TickCount;
    if (action == LastAction && Math.Abs(now - LastTick) < 260) return true;
    LastAction = action;
    LastTick = now;
    Console.WriteLine(action + "\t" + GetForegroundWindow().ToInt64().ToString());
    Console.Out.Flush();
    return true;
  }

  private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    int message = wParam.ToInt32();
    if (nCode >= 0 && (message == WM_KEYDOWN || message == WM_SYSKEYDOWN)) {
      KeyboardEvent evt = (KeyboardEvent)Marshal.PtrToStructure(lParam, typeof(KeyboardEvent));
      string combo = Current(evt.VkCode);
      if (!String.IsNullOrEmpty(combo)) {
        if (!String.IsNullOrEmpty(Quick) && combo == Quick) { Emit("QUICK"); return (IntPtr)1; }
        if (!String.IsNullOrEmpty(Screenshot) && combo == Screenshot) { Emit("SCREENSHOT"); return (IntPtr)1; }
        if (!String.IsNullOrEmpty(Sticky) && combo == Sticky) { Emit("STICKY"); return (IntPtr)1; }
      }
    }
    return CallNextHookEx(HookId, nCode, wParam, lParam);
  }

  public static void Run(string quick, string screenshot, string sticky) {
    Quick = quick ?? "";
    Screenshot = screenshot ?? "";
    Sticky = sticky ?? "";
    using (Process process = Process.GetCurrentProcess())
    using (ProcessModule module = process.MainModule) {
      HookId = SetWindowsHookEx(WH_KEYBOARD_LL, Proc, GetModuleHandle(module.ModuleName), 0);
    }
    if (HookId == IntPtr.Zero) Environment.Exit(2);
    Console.WriteLine("READY");
    Console.Out.Flush();
    Message message;
    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref message);
      DispatchMessage(ref message);
    }
    UnhookWindowsHookEx(HookId);
  }
}
"@
[XuanNianKeyboardHook]::Run($env:XUANNIAN_KEY_QUICK, $env:XUANNIAN_KEY_SCREENSHOT, $env:XUANNIAN_KEY_STICKY)
`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        XUANNIAN_KEY_QUICK: quickKey,
        XUANNIAN_KEY_SCREENSHOT: screenshotKey,
        XUANNIAN_KEY_STICKY: stickyKey,
      },
    });
    keyboardHotkeyProcess = child;
    watchHook(child, () => keyboardHotkeyProcess === child, () => { keyboardHotkeyProcess = null; });
    return true;
  }

  function startMouseHotkeyHook(settings = {}) {
    stopMouseHotkeyHook();
    const [quickMouse, screenshotMouse, stickyMouse] = nativeBindings(settings, true);
    if (!quickMouse && !screenshotMouse && !stickyMouse) return true;

    const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class XuanNianMouseHook {
  private const int WH_MOUSE_LL = 14;
  private const int WM_LBUTTONDOWN = 0x0201;
  private const int WM_LBUTTONUP = 0x0202;
  private const int WM_RBUTTONDOWN = 0x0204;
  private const int WM_RBUTTONUP = 0x0205;
  private const int WM_MBUTTONDOWN = 0x0207;
  private const int WM_MBUTTONUP = 0x0208;
  private const int VK_CONTROL = 0x11;
  private const int VK_MENU = 0x12;
  private const int VK_SHIFT = 0x10;
  private const int VK_LWIN = 0x5B;
  private const int VK_RWIN = 0x5C;

  private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
  private static readonly LowLevelMouseProc Proc = HookCallback;
  private static IntPtr HookId = IntPtr.Zero;
  private static string Quick = "";
  private static string Screenshot = "";
  private static string Sticky = "";
  private static bool SuppressLeft = false;
  private static bool SuppressRight = false;
  private static bool SuppressMiddle = false;

  [StructLayout(LayoutKind.Sequential)]
  private struct Point {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Message {
    public IntPtr HWnd;
    public uint Value;
    public UIntPtr WParam;
    public IntPtr LParam;
    public uint Time;
    public Point Position;
    public uint Private;
  }

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")]
  private static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref Message message);
  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  private static bool Down(int key) {
    return (GetAsyncKeyState(key) & 0x8000) != 0;
  }

  private static string Current(string mouse) {
    var parts = new List<string>();
    if (Down(VK_CONTROL)) parts.Add("Ctrl");
    if (Down(VK_LWIN) || Down(VK_RWIN)) parts.Add("Meta");
    if (Down(VK_MENU)) parts.Add("Alt");
    if (Down(VK_SHIFT)) parts.Add("Shift");
    parts.Add(mouse);
    return string.Join("+", parts);
  }

  private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    int message = wParam.ToInt32();
    if (nCode >= 0) {
      if (message == WM_LBUTTONUP && SuppressLeft) {
        SuppressLeft = false;
        return (IntPtr)1;
      }
      if (message == WM_RBUTTONUP && SuppressRight) {
        SuppressRight = false;
        return (IntPtr)1;
      }
      if (message == WM_MBUTTONUP && SuppressMiddle) {
        SuppressMiddle = false;
        return (IntPtr)1;
      }
      if (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN || message == WM_MBUTTONDOWN) {
        string mouse = message == WM_LBUTTONDOWN ? "MouseLeft" : (message == WM_RBUTTONDOWN ? "MouseRight" : "MouseMiddle");
        string combo = Current(mouse);
        if (!String.IsNullOrEmpty(Quick) && combo == Quick) {
          if (mouse == "MouseLeft") SuppressLeft = true; else if (mouse == "MouseRight") SuppressRight = true; else SuppressMiddle = true;
          Console.WriteLine("QUICK\t" + GetForegroundWindow().ToInt64().ToString());
          Console.Out.Flush();
          return (IntPtr)1;
        }
        if (!String.IsNullOrEmpty(Screenshot) && combo == Screenshot) {
          if (mouse == "MouseLeft") SuppressLeft = true; else if (mouse == "MouseRight") SuppressRight = true; else SuppressMiddle = true;
          Console.WriteLine("SCREENSHOT\t" + GetForegroundWindow().ToInt64().ToString());
          Console.Out.Flush();
          return (IntPtr)1;
        }
        if (!String.IsNullOrEmpty(Sticky) && combo == Sticky) {
          if (mouse == "MouseLeft") SuppressLeft = true; else if (mouse == "MouseRight") SuppressRight = true; else SuppressMiddle = true;
          Console.WriteLine("STICKY\t" + GetForegroundWindow().ToInt64().ToString());
          Console.Out.Flush();
          return (IntPtr)1;
        }
      }
    }
    return CallNextHookEx(HookId, nCode, wParam, lParam);
  }

  public static void Run(string quick, string screenshot, string sticky) {
    Quick = quick ?? "";
    Screenshot = screenshot ?? "";
    Sticky = sticky ?? "";
    using (Process process = Process.GetCurrentProcess())
    using (ProcessModule module = process.MainModule) {
      HookId = SetWindowsHookEx(WH_MOUSE_LL, Proc, GetModuleHandle(module.ModuleName), 0);
    }
    if (HookId == IntPtr.Zero) Environment.Exit(2);
    Message message;
    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref message);
      DispatchMessage(ref message);
    }
    UnhookWindowsHookEx(HookId);
  }
}
"@
[XuanNianMouseHook]::Run($env:XUANNIAN_MOUSE_QUICK, $env:XUANNIAN_MOUSE_SCREENSHOT, $env:XUANNIAN_MOUSE_STICKY)
`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        XUANNIAN_MOUSE_QUICK: quickMouse,
        XUANNIAN_MOUSE_SCREENSHOT: screenshotMouse,
        XUANNIAN_MOUSE_STICKY: stickyMouse,
      },
    });
    mouseHotkeyProcess = child;
    watchHook(child, () => mouseHotkeyProcess === child, () => { mouseHotkeyProcess = null; });
    return true;
  }

  function startNativeHotkeyHook(settings = {}) {
    stopNativeHotkeyHook();
    if (process.platform !== 'win32') return false;
    const helper = clipboardHelperPath();
    if (!helper || !fs.existsSync(helper)) return false;
    const child = spawn(helper, ['hotkeys', ...nativeBindings(settings), ...nativeBindings(settings, true)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    nativeHotkeyProcess = child;
    watchHook(child, () => nativeHotkeyProcess === child, () => { nativeHotkeyProcess = null; });
    return true;
  }

  const macShortcuts = process.platform === 'darwin' ? createMacShortcutRegistry(globalShortcut, {
    quickMenuHotkey: () => services.quick.showQuickWindow(),
    screenshotHotkey: () => triggerScreenshotHotkey().catch(() => {}),
    quickStickyHotkey: triggerQuickStickyHotkey,
    fileSearchHotkey: services.windows.showFileSearchWindow,
  }, macDesktop.available) : null;

  function commitMacShortcuts(transaction, settings) {
    transaction.commit();
    quickHotkey = settings.quickMenuHotkey;
    screenshotHotkey = settings.screenshotHotkey;
    quickStickyHotkey = settings.quickStickyHotkey;
    fileSearchHotkey = settings.fileSearchHotkey;
  }

  function registerAppHotkeys(settings = {}) {
    if (macShortcuts) {
      commitMacShortcuts(macShortcuts.stage(settings), settings);
      return;
    }
    globalShortcut.unregisterAll();
    stopKeyboardHotkeyHook();
    stopMouseHotkeyHook();
    stopNativeHotkeyHook();
    quickHotkey = settings.quickMenuHotkey || quickHotkey || 'Ctrl+Alt+X';
    screenshotHotkey = settings.screenshotHotkey || screenshotHotkey || 'Ctrl+Alt+D';
    quickStickyHotkey = settings.quickStickyHotkey || quickStickyHotkey || 'Ctrl+Alt+S';
    fileSearchHotkey = settings.fileSearchHotkey || fileSearchHotkey || 'Ctrl+Alt+A';
    const quickOk = isMouseHotkey(quickHotkey) || globalShortcut.register(normalizeAccelerator(quickHotkey), () => {
      services.quick.showQuickWindow();
    });
    let screenshotOk = true;
    if (screenshotHotkey && screenshotHotkey !== quickHotkey) {
      screenshotOk = isMouseHotkey(screenshotHotkey) || globalShortcut.register(normalizeAccelerator(screenshotHotkey), () => {
        triggerScreenshotHotkey().catch(() => {});
      });
    } else {
      screenshotOk = false;
    }
    let stickyOk = true;
    if (quickStickyHotkey && quickStickyHotkey !== quickHotkey && quickStickyHotkey !== screenshotHotkey) {
      stickyOk = isMouseHotkey(quickStickyHotkey) || globalShortcut.register(normalizeAccelerator(quickStickyHotkey), triggerQuickStickyHotkey);
    } else {
      stickyOk = false;
    }
    let searchOk = true;
    if (fileSearchHotkey && !isMouseHotkey(fileSearchHotkey) && ![quickHotkey, screenshotHotkey, quickStickyHotkey].includes(fileSearchHotkey)) {
      searchOk = globalShortcut.register(normalizeAccelerator(fileSearchHotkey), services.windows.showFileSearchWindow);
    } else {
      searchOk = false;
    }
    const nativeOk = startNativeHotkeyHook({ quickMenuHotkey: quickHotkey, screenshotHotkey, quickStickyHotkey });
    if (!nativeOk) {
      const keyboardOk = startKeyboardHotkeyHook({ quickMenuHotkey: quickHotkey, screenshotHotkey, quickStickyHotkey });
      const mouseOk = startMouseHotkeyHook({ quickMenuHotkey: quickHotkey, screenshotHotkey, quickStickyHotkey });
      if (!keyboardOk) return { quickOk: false, screenshotOk: false, stickyOk: false, searchOk: false };
      if (!mouseOk) return { quickOk: false, screenshotOk: false, stickyOk: false, searchOk: false };
    }
    return { quickOk, screenshotOk, stickyOk, searchOk };
  }

  function hotkeyParts(hotkey) {
    return String(hotkey || quickHotkey || 'Ctrl+Alt+X').split('+').map((part) => part.trim()).filter(Boolean);
  }

  function stageShortcuts(settings, previous) {
    if (macShortcuts) {
      for (const key of Object.keys(macHotkeys.labels)) settings[key] = macHotkeys.normalize(settings[key]);
      settings.macHotkeysVersion = 1;
      const tx = macShortcuts.stage(settings, previous);
      return { ok: tx.ok, reason: tx.reason, rollback: tx.rollback, commit: () => commitMacShortcuts(tx, settings) };
    }
    if (!Object.keys(macHotkeys.labels).some(key => settings[key] !== previous[key])) return { ok: true };
    const rollback = () => registerAppHotkeys(previous);
    try {
      const { quickOk, screenshotOk, stickyOk, searchOk } = registerAppHotkeys(settings);
      const conflict = !quickOk ? '快捷窗口' : !screenshotOk ? '截图' : !stickyOk ? '快捷便签' : !searchOk ? '全盘查找' : '';
      if (!conflict) return { ok: true, rollback };
      rollback();
      return { ok: false, reason: conflict + '快捷键已被占用或与其他快捷键重复，请换一个组合键。' };
    } catch (error) {
      rollback();
      runtimeLog('shortcut rejected: ' + error.message);
      return { ok: false, reason: '无法注册快捷键，请换一个组合键。' };
    }
  }

  const preferences = require('./preferences')(services, stageShortcuts);
  ipcMain.handle('settings:shortcutIssues', () => macShortcuts?.issues() || {});
  ipcMain.handle('settings:save', (event, patch) => {
    if (event.sender !== services.windows.mainWindow?.webContents) throw Error('请在主窗口保存设置。');
    return preferences.save(patch);
  });

  ipcMain.handle('settings:getOpenAtLogin', () => readOpenAtLogin());
  ipcMain.handle('settings:setOpenAtLogin', (_event, enabled) => {
    if (typeof enabled !== 'boolean') throw Error('开机自启动设置无效。');
    const previous = readOpenAtLogin();
    try {
      const result = applyOpenAtLogin(enabled);
      writeJsonAtomicSync(loginPreferenceFile(), JSON.stringify({ enabled }));
      return result;
    } catch (error) {
      try { applyOpenAtLogin(previous); } catch {}
      runtimeLog(`login item change failed: ${error.message}`);
      throw Error('开机自启动设置未保存，请检查系统登录项设置后重试。');
    }
  });

  return {
    stopMouseHotkeyHook, stopKeyboardHotkeyHook, stopNativeHotkeyHook, registerAppHotkeys,
    hotkeyParts, preferences,
  };
};
