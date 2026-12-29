'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const {
  windowsIcon, windowsLaunchDetails, appIconPath, loadAppHtml, attachPageDiagnostics,
} = require('./platform');
const {
  clampBoundsToArea, stickyWindowLayoutForNote, initialStickyImageLayout,
  normalizeStickyImageLayout, fitStickyWindowToImageLayout, stickyInitialBoundsForSize,
  resizeStickyBoundsFromPointer,
} = require('./sticky-layout');
const { windowGestures } = require('./window-gestures');
const sourceDir = path.dirname(__dirname);

module.exports = function createSticky(services) {
  const stickyWindows = new Set();
  const stickyDraftWindows = new Set();
  const stickyAspectRatios = new Map();
  const stickyNoteWindows = new Map();
  let prewarmedStickyDraftWindow = null;
  let stickyDraftPrewarmTimer = null;

  function notifyStickyWindowsDataRefresh() {
    for (const win of [...stickyWindows]) {
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
        stickyWindows.delete(win);
        continue;
      }
      win.webContents.send('native-data-refresh');
    }
  }

  function pinnedStickyNoteIds() {
    const ids = [];
    for (const [noteId, win] of stickyNoteWindows) {
      if (!win || win.isDestroyed()) {
        stickyNoteWindows.delete(noteId);
        continue;
      }
      ids.push(noteId);
    }
    return ids;
  }

  function notifyStickyPinState() {
    const ids = pinnedStickyNoteIds();
    if (services.windows.mainWindow && !services.windows.mainWindow.isDestroyed() && !services.windows.mainWindow.webContents.isDestroyed()) {
      services.windows.mainWindow.webContents.send('native-sticky-pin-state', ids);
    }
    services.quick.sendQuickWindow('native-sticky-pin-state', ids);
  }

  function scheduleStickyDraftPrewarm(delay = 180) {
    if (stickyDraftPrewarmTimer) clearTimeout(stickyDraftPrewarmTimer);
    stickyDraftPrewarmTimer = setTimeout(() => {
      stickyDraftPrewarmTimer = null;
      if (services.session.isQuitting) return;
      if (prewarmedStickyDraftWindow && !prewarmedStickyDraftWindow.isDestroyed()) return;
      createStickyNoteWindow({ editNew: true, source: 'sticky', prewarm: true });
    }, delay);
  }

  // A prepared, never-shown draft can also become a saved note. Claim it
  // synchronously and wait for the renderer to replace the editor before show.
  const preparingStickyWindows = new WeakSet();
  function openPreparedSticky(win, note, source, bounds) {
    prewarmedStickyDraftWindow = null;
    stickyDraftWindows.delete(win);
    stickyNoteWindows.set(note.id, win);
    preparingStickyWindows.add(win);
    const contents = win.webContents;
    const layout = initialStickyImageLayout(note, bounds);
    if (layout) stickyAspectRatios.set(contents.id, layout);
    win.setBounds(bounds, false);
    notifyStickyPinState();
    const show = () => {
      preparingStickyWindows.delete(win);
      if (win.isDestroyed() || stickyNoteWindows.get(note.id) !== win) return;
      win.show();
      win.moveTop();
      win.focus();
    };
    const finish = (_event, ok) => {
      clearTimeout(timer);
      if (win.isDestroyed() || contents.isDestroyed()) return;
      contents.ipc.removeListener('sticky:prepared', finish);
      if (ok) return show();
      // A window in the middle of a reload may miss the prepare message.
      loadAppHtml(win, 'sticky.html', { query: { id: note.id, edit: '0', source } }).then(loaded => {
        if (loaded) show();
        else if (!win.isDestroyed()) win.destroy();
      });
    };
    const timer = setTimeout(() => finish(null, false), 1200);
    win.once('closed', () => clearTimeout(timer));
    contents.ipc.once('sticky:prepared', finish);
    contents.send('sticky:prepareNote', note.id, source);
    scheduleStickyDraftPrewarm(90);
    return win;
  }

  function createStickyNoteWindow({ noteId = '', editNew = false, source = '', prewarm = false } = {}) {
    const existing = noteId ? stickyNoteWindows.get(noteId) : null;
    if (existing && !existing.isDestroyed()) {
      if (preparingStickyWindows.has(existing)) return existing;
      existing.show();
      existing.setAlwaysOnTop(true);
      existing.moveTop();
      existing.focus();
      return existing;
    }
    if (editNew && !noteId && source === 'sticky' && !prewarm && prewarmedStickyDraftWindow && !prewarmedStickyDraftWindow.isDestroyed()) {
      const win = prewarmedStickyDraftWindow;
      prewarmedStickyDraftWindow = null;
      const bounds = stickyInitialBoundsForSize({ width: 360, height: 360 });
      win.setBounds(bounds, false);
      const showDraft = () => {
        if (win.isDestroyed()) return;
        win.showInactive();
        win.moveTop();
        win.focus();
        scheduleStickyDraftPrewarm(90);
      };
      // ready-to-show may have fired already. DOM readiness is enough to type.
      if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', showDraft);
      else showDraft();
      return win;
    }
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const area = display.workArea;
    const data = noteId ? services.store.loadData({ clone: false }) : null;
    const sourceNote = noteId ? data?.notes?.find((item) => item.id === noteId) : null;
    const sourceSticky = noteId ? data?.stickyNotes?.find((item) => item.id === noteId) : null;
    const noteSource = source || (sourceNote ? 'note' : 'sticky');
    const note = noteSource === 'sticky' ? sourceSticky : (sourceNote || sourceSticky);
    const size = editNew ? { width: 360, height: 360 } : stickyWindowLayoutForNote(note, area);
    const initialBounds = prewarm
      ? { width: size.width, height: size.height, x: area.x - size.width - 80, y: area.y - size.height - 80 }
      : stickyInitialBoundsForSize(size);
    const prepared = prewarmedStickyDraftWindow;
    if (note && !editNew && !prewarm && prepared && !prepared.isDestroyed() && !prepared.isVisible()
      && !prepared.webContents.isDestroyed() && !prepared.webContents.isLoadingMainFrame()
      && prepared.webContents.getURL().includes('/sticky.html?')) {
      return openPreparedSticky(prepared, note, noteSource, initialBounds);
    }
    const win = new BrowserWindow({
      width: initialBounds.width,
      height: initialBounds.height,
      minWidth: 180,
      minHeight: 140,
      x: initialBounds.x,
      y: initialBounds.y,
      show: false,
      frame: false,
      // Resizing is handled by the in-page handles so DPI scaling cannot bypass
      // the image aspect-ratio calculation through the native Windows border.
      resizable: false,
      thickFrame: false,
      skipTaskbar: false,
      alwaysOnTop: true,
      icon: process.platform === 'win32' ? windowsIcon().image : appIconPath(),
      title: `玄念${app.getVersion()}便签`,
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
    if (process.platform === 'win32') win.setAppDetails(windowsLaunchDetails());
    const contents = win.webContents;
    const webContentsId = contents.id;
    gestures.watch(win);
    contents.on('did-start-navigation', (event, _url, inPlace, mainFrame) => {
      if ((event.isMainFrame ?? mainFrame) && !(event.isSameDocument ?? inPlace)) freshPages.add(contents);
    });
    stickyWindows.add(win);
    const initialImageLayout = !editNew ? initialStickyImageLayout(note, size) : null;
    if (initialImageLayout) stickyAspectRatios.set(webContentsId, initialImageLayout);
    if (editNew) stickyDraftWindows.add(win);
    if (prewarm) {
      prewarmedStickyDraftWindow = win;
    }
    if (noteId) {
      stickyNoteWindows.set(noteId, win);
      notifyStickyPinState();
    }
    attachPageDiagnostics(win, prewarm ? 'sticky-prewarm' : 'sticky', services.session);
    win.on('closed', () => {
      if (prewarmedStickyDraftWindow === win) {
        prewarmedStickyDraftWindow = null;
      }
      edits.delete(contents);
      stickyWindows.delete(win);
      stickyDraftWindows.delete(win);
      stickyAspectRatios.delete(webContentsId);
      for (const [id, stickyWindow] of stickyNoteWindows) {
        if (stickyWindow !== win) continue;
        stickyNoteWindows.delete(id);
        notifyStickyPinState();
        break;
      }
      if (!prewarmedStickyDraftWindow && !stickyDraftPrewarmTimer) scheduleStickyDraftPrewarm(120);
    });
    loadAppHtml(win, 'sticky.html', {
      query: { id: noteId || '', edit: editNew ? '1' : '0', source: editNew ? (source || 'sticky') : noteSource },
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (prewarm) return;
      win.show();
      win.moveTop();
      win.focus();
      if (editNew && !noteId) scheduleStickyDraftPrewarm(90);
    });
    return win;
  }

  function showStickyNoteWindow(options = {}) {
    return createStickyNoteWindow(options);
  }

  function focusStickyWindowByWebContents(webContents) {
    const win = services.windows.applicationWindowForWebContents(webContents);
    if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
    win.setAlwaysOnTop(true);
    win.moveTop();
    win.focus();
    return true;
  }

  // Only the owning WebContents can see its unsaved edit. Keep it in memory
  // across renderer reloads, never in the clipboard or the profile on disk.
  const edits = new WeakMap();
  const freshPages = new WeakSet();
  function pendingEdit(contents) {
    if (freshPages.delete(contents)) return edits.get(contents);
  }
  ipcMain.on('sticky:rememberEdit', (event, patch) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !stickyWindows.has(win)) return;
    if (!patch) return edits.delete(event.sender);
    if (typeof patch.text !== 'string' || typeof patch.id !== 'string') return;
    const previous = edits.get(event.sender);
    const attachments = Array.isArray(patch.attachments) ? patch.attachments :
      previous?.id === patch.id ? previous.attachments : [];
    edits.set(event.sender, { id:patch.id, source:patch.source, text:patch.text, temporary:!!patch.temporary,
      projectId:patch.projectId, attachments, start:patch.start, end:patch.end });
  });

  ipcMain.handle('sticky:noteContext', (event, id, source) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !stickyWindows.has(win) || (id && stickyNoteWindows.get(id) !== win)) return null;
    const data = services.store.loadData({ clone: false });
    const sticky = source === 'sticky';
    return {
      settings: data.settings, draft:pendingEdit(event.sender),
      projects: (sticky ? data.stickyProjects : data.noteProjects).map(({ id, name }) => ({ id, name })),
      note: (sticky ? data.stickyNotes : data.notes).find(item => item.id === id) || null,
    };
  });
  ipcMain.handle('sticky:draftContext', event => {
    const data = services.store.loadData({ clone: false });
    return { settings: data.settings, draft:pendingEdit(event.sender), projects: data.noteProjects.map(({ id, name }) => ({ id, name })) };
  });

  ipcMain.handle('sticky:open', (_event, noteId) => {
    const win = showStickyNoteWindow({ noteId: String(noteId || '') });
    return { ok: !!win };
  });

  ipcMain.handle('sticky:getPinnedIds', () => pinnedStickyNoteIds());

  ipcMain.handle('sticky:toggle', (_event, noteId) => {
    const id = String(noteId || '');
    if (!id) return { pinned: false, reason: '便签不存在。' };
    const existing = stickyNoteWindows.get(id);
    if (existing && !existing.isDestroyed()) {
      existing.close();
      return { pinned: false };
    }
    const win = showStickyNoteWindow({ noteId: id });
    return { pinned: !!win };
  });

  ipcMain.handle('sticky:create', (_event, options = {}) => {
    const win = showStickyNoteWindow({ editNew: true, source: options?.source || 'sticky' });
    return { ok: !!win };
  });

  ipcMain.handle('sticky:canPin', () => true);

  ipcMain.handle('sticky:backupClipboard', (_event, payload) => services.clipboard.backupStickyDraftToClipboard(payload));

  ipcMain.handle('sticky:closeAll', () => {
    let closed = 0;
    for (const win of [...stickyNoteWindows.values()]) {
      if (!win || win.isDestroyed()) continue;
      closed += 1;
      win.close();
    }
    return { closed };
  });

  ipcMain.handle('sticky:registerSaved', (event, noteId) => {
    const id = String(noteId || '');
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (!id || !win || win.isDestroyed() || !stickyWindows.has(win)) return false;
    const existing = stickyNoteWindows.get(id);
    if (existing && existing !== win && !existing.isDestroyed()) {
      existing.close();
    }
    stickyDraftWindows.delete(win);
    stickyNoteWindows.set(id, win);
    notifyStickyPinState();
    return true;
  });

  ipcMain.handle('sticky:focusTop', (event) => focusStickyWindowByWebContents(event.sender));

  ipcMain.handle('sticky:pointerStatus', (event) => {
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (!win || win.isDestroyed() || !stickyWindows.has(win)) {
      return { insideWindow: false, x: -1, y: -1 };
    }
    const point = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const insideWindow = (
      point.x >= bounds.x
      && point.x <= bounds.x + bounds.width
      && point.y >= bounds.y
      && point.y <= bounds.y + bounds.height
    );
    return {
      insideWindow,
      x: point.x - bounds.x,
      y: point.y - bounds.y,
    };
  });

  ipcMain.handle('sticky:setAspectRatio', (event, ratio = 0) => {
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
    const value = normalizeStickyImageLayout(ratio);
    if (value) stickyAspectRatios.set(event.sender.id, value);
    else stickyAspectRatios.delete(event.sender.id);
    return true;
  });

  ipcMain.handle('sticky:fitImageLayout', (event, layout) => {
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
    const value = normalizeStickyImageLayout(layout);
    if (!value) return false;
    stickyAspectRatios.set(event.sender.id, value);
    return fitStickyWindowToImageLayout(win, value);
  });

  ipcMain.handle('sticky:expandVertical', (event) => {
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
    const current = win.getBounds();
    const area = screen.getDisplayMatching(current).workArea;
    const margin = 18;
    const width = Math.min(Math.max(current.width, 180), Math.max(180, area.width - margin * 2));
    const height = Math.max(140, area.height - margin * 2);
    const x = Math.min(Math.max(current.x, area.x + margin), area.x + area.width - width - margin);
    const layout = normalizeStickyImageLayout(stickyAspectRatios.get(event.sender.id));
    if (layout?.ratio) {
      const contentWidth = Math.max(80, width - (layout.horizontalExtra || 0));
      stickyAspectRatios.set(event.sender.id, {
        ...layout,
        textFlexible: true,
        extraHeight: Math.max(layout.extraHeight || 0, Math.round(height - contentWidth / layout.ratio)),
      });
    }
    win.setBounds({ x, y: area.y + margin, width, height }, false);
    return true;
  });

  ipcMain.handle('sticky:collapseVertical', (event, layout) => {
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (!win || win.isDestroyed() || !stickyWindows.has(win)) return false;
    const current = win.getBounds();
    const area = screen.getDisplayMatching(current).workArea;
    const value = normalizeStickyImageLayout(layout) || normalizeStickyImageLayout(stickyAspectRatios.get(event.sender.id));
    const explicitHeight = Number(layout?.defaultHeight);
    let height = explicitHeight > 0
      ? explicitHeight
      : Math.min(Math.max(140, current.width), Math.max(140, area.height - 24));
    if (value?.ratio) {
      const contentWidth = Math.max(80, current.width - (value.horizontalExtra || 0));
      height = Math.round(contentWidth / value.ratio + (value.extraHeight || 0));
      stickyAspectRatios.set(event.sender.id, value);
    } else {
      stickyAspectRatios.delete(event.sender.id);
    }
    const next = clampBoundsToArea({
      x: current.x,
      y: current.y,
      width: current.width,
      height,
    }, area);
    win.setBounds(next, false);
    return true;
  });

  ipcMain.handle('sticky:close', (event) => {
    const win = services.windows.applicationWindowForWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
    return true;
  });

  const gestures = windowGestures(sender => {
    const win = services.windows.applicationWindowForWebContents(sender);
    return stickyWindows.has(win) ? win : null;
  }, {
    prepare: (win, bounds, edge) => edge && ({
      area: screen.getDisplayMatching(bounds).workArea,
      aspectRatio: stickyAspectRatios.get(win.webContents.id) || 0,
    }),
    move(win, bounds, point) {
      const cursor = { x: Math.round(point.x), y: Math.round(point.y) };
      win.setBounds(clampBoundsToArea(bounds, screen.getDisplayNearestPoint(cursor).workArea), false);
    },
    resize: resizeStickyBoundsFromPointer,
  });
  ipcMain.handle('sticky:moveStart', gestures.moveStart);
  ipcMain.on('sticky:moveMove', gestures.moveMove);
  ipcMain.on('sticky:moveEnd', gestures.moveEnd);
  ipcMain.handle('sticky:resizeStart', gestures.resizeStart);
  ipcMain.on('sticky:resizeMove', gestures.resizeMove);
  ipcMain.on('sticky:resizeEnd', gestures.resizeEnd);

  return {
    stickyWindows, notifyStickyWindowsDataRefresh, pinnedStickyNoteIds,
    scheduleStickyDraftPrewarm, showStickyNoteWindow,
  };
};
