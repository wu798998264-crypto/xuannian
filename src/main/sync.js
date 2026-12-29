'use strict';

const { changeCollection } = require('../collection-commands');

const crypto = require('crypto');
const { ipcMain } = require('electron');
const { applyNoteOrder } = require('../note-order');
const { createFeed: createQuickRecordFeed } = require('../quick-records');
const { validAttachments } = require('../upgrade-checkpoint');
const { changeNote } = require('../note-changes');
const { normalizeRetentionDays } = require('./clipboard-history');

module.exports = function createSync(services) {
  function mainFeeds() {
    return { records: createQuickRecordFeed(), notes: createQuickRecordFeed(), stickyNotes: createQuickRecordFeed() };
  }
  let feeds = mainFeeds();
  let mainWindowDataReady = false;
  let pendingNavigation = null;
  let pendingMainRefresh = '';
  let mainNotesDirty = false;
  let quickNoteFeed = createQuickRecordFeed();

  let dataRevision = 0;
  let quickWindowRevision = -1;
  let quickRecordFeed = createQuickRecordFeed();
  let quickWindowNeedsSnapshot = false;

  let quickWindowDataDirty = false;

  function notifySettingsChanged(settings = {}) {
    const cleanSettings = { ...services.store.defaultData().settings, ...services.store.sanitizeSettings(settings) };
    if (services.windows.mainWindow && !services.windows.mainWindow.isDestroyed() && !services.windows.mainWindow.webContents.isDestroyed()) {
      services.windows.mainWindow.webContents.send('settings:changed', cleanSettings);
    }
    services.quick.sendQuickWindow('settings:changed', cleanSettings);
    for (const win of [...services.sticky.stickyWindows]) {
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
        services.sticky.stickyWindows.delete(win);
        continue;
      }
      win.webContents.send('settings:changed', cleanSettings);
    }
  }

  function flushMainWindowRefresh() {
    if ((!pendingMainRefresh && !mainNotesDirty) || !mainWindowDataReady || !services.windows.mainWindow || services.windows.mainWindow.isDestroyed()
      || services.windows.mainWindow.webContents.isDestroyed() || !services.windows.mainWindow.isVisible() || services.windows.mainWindow.isMinimized()) return;
    // A queued durable write may finish after a newer capture. Always diff
    // against the current cache, never against an earlier write's snapshot.
    const latest = services.store.loadData({ clone: false });
    const page = services.windows.mainWindow.webContents;
    if (pendingMainRefresh === 'all') {
      // Deliver metadata and rows from one revision. Advancing the delta base
      // before the page received new rows could silently skip overlapping edits.
      page.send('native-data-refresh', {
        noteProjects: latest.noteProjects, stickyProjects: latest.stickyProjects,
        records: feeds.records.read(latest.records), notes: feeds.notes.read(latest.notes),
        stickyNotes: feeds.stickyNotes.read(latest.stickyNotes),
      });
    } else {
      if (pendingMainRefresh === 'records') page.send('native-clipboard-records', feeds.records.read(latest.records));
      if (mainNotesDirty) page.send('native-note-rows', feeds.notes.read(latest.notes));
    }
    pendingMainRefresh = '';
    mainNotesDirty = false;
  }

  function broadcastDataRefresh(_data = null, options = {}) {
    dataRevision += 1;
    if (services.windows.mainWindow && !services.windows.mainWindow.isDestroyed() && services.windows.mainWindow.webContents !== options.excludeSender) {
      if (options.notesOnly) mainNotesDirty = true;
      else if (!options.recordsOnly) pendingMainRefresh = 'all';
      else if (!pendingMainRefresh) pendingMainRefresh = 'records';
      flushMainWindowRefresh();
    }
    scheduleQuickWindowWarmRefresh(options);
    if (!options.recordsOnly && options.notifySticky !== false) services.sticky.notifyStickyWindowsDataRefresh();
  }

  function flushQuickWindowRefresh() {
    if (!quickWindowDataDirty && quickWindowRevision === dataRevision) return;
    // A burst while hidden costs one diff at show time, with no hidden DOM work.
    const sent = quickWindowNeedsSnapshot
      ? services.quick.sendQuickWindow('quick:refresh')
      : services.quick.sendQuickWindow('quick:records', quickRecordFeed.read(services.store.loadData({ clone: false }).records));
    if (!sent) {
      quickWindowNeedsSnapshot = true;
      quickWindowDataDirty = true;
      return;
    }
    quickWindowRevision = dataRevision;
    quickWindowNeedsSnapshot = false;
    quickWindowDataDirty = false;
  }

  function scheduleQuickWindowWarmRefresh(options = {}) {
    if (!services.quick.isQuickWindowUsable()) return;
    if (services.quick.quickWindow.webContents === options.excludeSender) {
      quickWindowRevision = dataRevision;
      return;
    }
    quickWindowDataDirty = true;
    if (!options.recordsOnly) quickWindowNeedsSnapshot = true;
    if (services.quick.quickWindow.webContents.isLoading() || !services.quick.quickWindow.isVisible()) return;
    flushQuickWindowRefresh();
  }

  // did-finish-load can precede the first profile IPC response. Keep only the
  // latest request while the renderer has no navigation listeners yet.
  function whenMainReady(navigate) {
    if (mainWindowDataReady) navigate();
    else pendingNavigation = navigate;
  }

  ipcMain.on('main:dataReady', (event) => {
    if (event.sender !== services.windows.mainWindow?.webContents) return;
    mainWindowDataReady = true;
    flushMainWindowRefresh();
    const navigate = pendingNavigation;
    pendingNavigation = null;
    navigate?.();
  });

  ipcMain.handle('data:load', (event) => {
    const data = services.store.loadData({ clone: false });
    if (!mainWindowDataReady && event?.sender && event.sender === services.windows.mainWindow?.webContents) {
      feeds = mainFeeds();
      for (const [key, feed] of Object.entries(feeds)) feed.prime(data[key]);
      pendingMainRefresh = '';
      mainNotesDirty = false;
    }
    return data;
  });
  ipcMain.handle('quick:snapshot', (event, version, firstPageSize, noteVersion) => {
    if (!services.quick.isQuickWindowUsable() || services.quick.quickWindow.webContents !== event.sender) return null;
    const data = services.store.loadData({ clone: false });
    const meta = {
      noteProjects: data.noteProjects, stickyProjects: data.stickyProjects, settings: data.settings,
      pinnedIds: services.sticky.pinnedStickyNoteIds(),
      stickyNotes: (data.stickyNotes || []).map(({ id, sourceRecordId }) => ({ id, sourceRecordId })),
    };
    // When an unprepared window is already visible, let users copy the first
    // rows while the rest of the history crosses IPC. Never save this page.
    const limit = Math.min(24, Number(firstPageSize) || 0);
    if (!version && limit > 0 && services.quick.quickWindow.isVisible() && data.records.length > limit) {
      return { ...meta, initialRecords: data.records.slice(0, limit) };
    }
    const records = quickRecordFeed.read(data.records, Number(version || 0));
    quickWindowRevision = dataRevision;
    quickWindowDataDirty = false;
    quickWindowNeedsSnapshot = false;
    if (!Number.isSafeInteger(noteVersion)) return { ...meta, records, notes: data.notes };
    return { ...meta, records, notePacket: quickNoteFeed.read(data.notes, noteVersion) };
  });

  // Support older preload clients which used data:save for settings.
  ipcMain.handle('data:save', async (event, changes) => {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Error('资料格式无效');
    const fields = ['noteProjects', 'notes', 'stickyProjects', 'stickyNotes', 'inspirations', 'inspirationCategories'];
    const changed = fields.filter(key => Object.hasOwn(changes, key));
    // Validate the whole legacy request before mutating even one preference.
    for (const key of changed) {
      if (!Array.isArray(changes[key]) || changes[key].some(row => !row || typeof row !== 'object' || Array.isArray(row) || !validAttachments(row))) {
        throw Error('资料格式无效');
      }
    }
    if (changes.settings) {
      if (event.sender !== services.windows.mainWindow?.webContents) throw Error('请在主窗口保存设置。');
      const { __error, ...settings } = await services.shortcuts.preferences.save(changes.settings);
      if (__error) return { ok: false, reason: __error, data: { settings } };
    }
    if (changed.length) {
      const data = { ...services.store.loadData({ clone: false }) };
      for (const key of changed) {
        data[key] = key === 'stickyNotes' ? changes[key].map(row => ({ ...row, ordinary: true })) : changes[key];
      }
      await services.store.saveDataDurable(data, {
        clone: false, preserveRecords: true,
        skipLocalizeAssets: !changed.includes('notes') && !changed.includes('stickyNotes'),
      });
      broadcastDataRefresh(null, { notifySticky: changed.some(key => !key.startsWith('inspiration')) });
    }
    const latest = services.store.loadData({ clone: false });
    const data = { settings: latest.settings };
    for (const key of changed) data[key] = latest[key];
    return { ok: true, data };
  });

  ipcMain.handle('collections:change', async (_event, request) => {
    const current = services.store.loadData({ clone: false });
    const { data, added } = changeCollection(current, request);
    if (data !== current) {
      await services.store.saveDataDurable(data, { clone: false, preserveRecords: true, skipLocalizeAssets: true });
      broadcastDataRefresh(null, { notifySticky: !request.field.startsWith('inspiration') });
    }
    return added || services.store.loadData({ clone: false })[request.field];
  });

  ipcMain.handle('notes:change', async (event, request) => {
    const current = services.store.loadData({ clone: false });
    const { data, id } = changeNote(current, request, services.assets.localizeAttachment);
    if (data !== current) {
      const changedRecords = data.records !== current.records;
      await services.store.saveDataDurable(data, { skipLocalizeAssets: true, clone: false, preserveRecords: !changedRecords });
      // The editing window already receives its updated list. A deletion can
      // also add a clipboard backup, in which case it needs both collections.
      const skipSender = !changedRecords && (request.collection === 'notes' || request.single);
      broadcastDataRefresh(null, {
        excludeSender: skipSender ? event.sender : null,
        notesOnly: !changedRecords && request.collection === 'notes',
      });
    }
    const latest = services.store.loadData({ clone: false })[request.collection];
    if (request.single) {
      const item = latest.find(row => row.id === id);
      if (!item) throw Error('便签已被移除，请刷新后重试');
      return item;
    }
    return latest;
  });
  ipcMain.handle('notes:reorder', async (event, projectId, orderedIds) => {
    const data = services.store.loadData({ clone: false });
    if (!Array.isArray(orderedIds) || !orderedIds.length) return data.notes;
    const notes = applyNoteOrder(data.notes, projectId, orderedIds);
    await services.store.saveDataDurable({ ...data, notes }, { skipLocalizeAssets: true, clone: false, preserveRecords: true });
    const latest = services.store.loadData({ clone: false });
    broadcastDataRefresh(latest, { notesOnly: true, notifySticky: false, excludeSender: event.sender });
    return latest.notes;
  });

  ipcMain.handle('records:edit', async (_event, action, value) => {
    const current = services.store.loadData({ clone: false });
    let records;
    if (action === 'remove' && Array.isArray(value)) {
      // Do not replace a busy clipboard with a renderer's earlier snapshot.
      const ids = new Set(value);
      records = current.records.filter(item => !ids.has(item.id));
      if (records.length === current.records.length) return records;
    } else if (action === 'add' && value && typeof value === 'object' && !Array.isArray(value)) {
      const row = services.clipboard.normalizeClipboardRecord({
        id: 'rec_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
        createdAt: Date.now(), retentionDays: normalizeRetentionDays(current.settings.retentionDays), ...value,
      });
      records = [row, ...current.records];
    } else throw Error('无效的剪贴板修改');
    await services.store.saveRecordsDataDurable({ ...current, records });
    const latest = services.store.loadData({ clone: false });
    services.clipboard.sendDataChanged(latest);
    return latest.records;
  });

  ipcMain.handle('records:save', async (_event, records) => {
    if (!Array.isArray(records) || records.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw Error('剪贴板格式无效，已保留现有记录');
    }
    const data = services.store.loadData({ clone: false });
    await services.store.saveRecordsDataDurable({ ...data, records: records.map(services.clipboard.normalizeClipboardRecord) });
    const latest = services.store.loadData({ clone: false });
    services.clipboard.sendDataChanged(latest);
    return latest.records;
  });

  // Navigation invalidates both delta bases. The next renderer must receive a full snapshot.
  function resetMain() {
    feeds = mainFeeds();
    mainWindowDataReady = false;
    pendingMainRefresh = '';
    mainNotesDirty = false;
  }

  function resetQuick() {
    quickRecordFeed = createQuickRecordFeed();
    quickNoteFeed = createQuickRecordFeed();
    quickWindowDataDirty = false;
    quickWindowNeedsSnapshot = false;
    quickWindowRevision = dataRevision;
  }

  return {
    resetMain, resetQuick, whenMainReady, notifySettingsChanged, flushMainWindowRefresh, broadcastDataRefresh,
    flushQuickWindowRefresh,
  };
};
