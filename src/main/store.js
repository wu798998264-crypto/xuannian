'use strict';

const macHotkeys = require('../mac-hotkeys');
const path = require('path');
const crypto = require('crypto');
const { legacyStickyNotesAsFavorites, isLegacySticky } = require('../favorites-backup');
const { app } = require('electron');
const { execFile } = require('child_process');
const { CoalescedAtomicJsonWriter, writeJsonAtomicSync } = require('../data-persistence');
const { createRecordEncoder } = require('../record-encoding');
const { physicalKey, readProfile, applyJournal } = require('../upgrade-checkpoint');
const { userDataFile, runtimeLog } = require('./platform');
const { pruneSavedData } = require('./clipboard-history');

module.exports = function createStore(services) {
  const encodeRecordSnapshot = createRecordEncoder();

  let dataCache = null;
  const dataWriter = new CoalescedAtomicJsonWriter({
    onError: (error) => runtimeLog(`data persistence failed: ${error?.stack || error}`),
  });
  const recordsWriter = new CoalescedAtomicJsonWriter({
    onError: (error) => runtimeLog(`clipboard journal persistence failed: ${error?.stack || error}`),
  });
  let lastPreparedDataWrite = null;
  let lastPreparedRecordsWrite = null;

  const RECORDS_JOURNAL_FILE = 'xuannian-records.json';

  function defaultData() {
    return {
      records: [],
      inspirationCategories: [],
      noteProjects: [
        { id: 'cp1', name: '常用回复', description: '' },
        { id: 'cp2', name: '工作模板', description: '' },
        { id: 'cp3', name: '提示词库', description: '' },
      ],
      stickyProjects: [],
      notes: [],
      inspirations: [],
      stickyNotes: [],
      settings: {
        theme: 'light',
        storagePath: app.getPath('userData'),
        retentionDays: 30,
        quickMenuHotkey: 'Ctrl+Alt+X',
        screenshotHotkey: 'Ctrl+Alt+D',
        quickStickyHotkey: 'Ctrl+Alt+S',
        fileSearchHotkey: 'Ctrl+Alt+A',
        ...(process.platform === 'darwin' ? macHotkeys.defaults : {}),
        stickyMirrorHotkey: 'X',
        stickyRotateHotkey: 'R',
        stickyOpacityHotkey: 'Shift+Wheel',
        inspirationSendHotkey: 'Ctrl+Enter',
        hideWindowOnScreenshot: false,
        alwaysOnTop: false,
      },
    };
  }

  function sanitizeSettings(settings = {}) {
    const { __error, ...clean } = settings || {};
    return clean;
  }

  function storageFileForData(data) {
    const storagePath = data?.settings?.storagePath;
    if (storagePath && path.isAbsolute(storagePath)) {
      return path.join(storagePath, 'xuannian-data.json');
    }
    return userDataFile();
  }

  // Legacy unmarked stickies were saved favorites. Keep current sticky notes
  // and their categories intact, including an empty category created today.
  function migrateLegacyNotes(data) {
    if (!data.stickyNotes?.some(isLegacySticky)) return data;
    const { notes, noteProjects } = legacyStickyNotesAsFavorites(data, data.noteProjects, data.notes);
    return { ...data, noteProjects, notes, stickyNotes: data.stickyNotes.filter(item => !isLegacySticky(item)) };
  }

  function repairProjectList(projects = [], items = [], prefix = 'cp') {
    const source = Array.isArray(projects) && projects.length ? projects : defaultData().noteProjects;
    const used = new Set();
    const repaired = [];
    for (let index = 0; index < source.length; index += 1) {
      const project = source[index] || {};
      let id = String(project.id || '').trim();
      const name = String(project.name || '').trim() || `分类 ${index + 1}`;
      if (!id || used.has(id)) {
        do { id = prefix + '_' + crypto.randomUUID(); } while (used.has(id));
      }
      used.add(id);
      repaired.push({ ...project, id, name });
    }
    const fallbackId = repaired[0]?.id || '';
    const valid = new Set(repaired.map((item) => item.id));
    const fixedItems = Array.isArray(items)
      ? items.map((item) => (item && !valid.has(item.projectId) ? { ...item, projectId: fallbackId } : item))
      : [];
    return { projects: repaired, items: fixedItems };
  }

  function updateUninstallStoragePath(data) {
    if (process.platform !== 'win32') return;
    const storagePath = services.assets.appStorageRoot(data);
    if (!storagePath) return;
    execFile('reg.exe', [
      'ADD',
      'HKCU\\Software\\XuanNian2.0',
      '/v',
      'StoragePath',
      '/t',
      'REG_SZ',
      '/d',
      storagePath,
      '/f',
    ], { windowsHide: true }, () => {});
  }

  function recordsJournalTargets(data) {
    return dataPersistenceTargets(data).map((file) => path.join(path.dirname(file), RECORDS_JOURNAL_FILE));
  }

  function loadData(options = {}) {
    if (dataCache) return options.clone === false ? dataCache : structuredClone(dataCache);
    const profile = options.profile || readProfile(path.dirname(userDataFile()));
    const data = profile.selected || defaultData();
    const rawSettings = process.platform === 'darwin'
      ? macHotkeys.migrate(sanitizeSettings(data.settings))
      : sanitizeSettings(data.settings);
    const settings = { ...defaultData().settings, ...rawSettings };
    if (process.platform !== 'darwin' && (!rawSettings.quickMenuHotkey || rawSettings.quickMenuHotkey === 'Shift+X')) {
      settings.quickMenuHotkey = 'Ctrl+Alt+X';
    }
    if (process.platform !== 'darwin' && (!rawSettings.quickStickyHotkey || rawSettings.quickStickyHotkey === 'Ctrl+Alt+B')) {
      settings.quickStickyHotkey = 'Ctrl+Alt+S';
    }
    if (!rawSettings.fileSearchHotkey) {
      settings.fileSearchHotkey = 'Ctrl+Alt+A';
      if (!rawSettings.screenshotHotkey || rawSettings.screenshotHotkey === 'Ctrl+Alt+A') {
        settings.screenshotHotkey = 'Ctrl+Alt+D';
      }
    }
    const merged = migrateLegacyNotes({ ...defaultData(), ...data, settings });
    const repairedNotes = repairProjectList(merged.noteProjects, merged.notes, 'cp');
    merged.noteProjects = repairedNotes.projects;
    merged.notes = repairedNotes.items;
    merged.stickyNotes = Array.isArray(merged.stickyNotes)
      ? merged.stickyNotes.map((item, index) => ({
        ...item,
        projectId: item.projectId || '',
        order: Number(item.order || 0) || index + 1,
      }))
      : [];
    const prepared = applyJournal(merged, profile.journal);
    prepared.records = (prepared.records || []).map(services.clipboard.normalizeClipboardRecord);
    dataCache = prepared;
    return options.clone === false ? prepared : structuredClone(prepared);
  }

  function dataPersistenceTargets(data) {
    const primaryFile = userDataFile();
    const storageFile = storageFileForData(data);
    const targets = [primaryFile];
    if (storageFile !== primaryFile && physicalKey(path.dirname(storageFile)) !== physicalKey(path.dirname(primaryFile))) {
      targets.push(storageFile);
    }
    return targets;
  }

  function loadMutableData() {
    if (!dataCache) loadData({ clone: false });
    return dataCache;
  }

  function saveRecordsDataWithPersistence(data) {
    const revision = Math.max(Date.now(), Number(data?.persistence?.recordsRevision || 0) + 1);
    const next = pruneSavedData({
      ...data,
      persistence: { ...(data.persistence || {}), recordsRevision: revision },
    });
    const targets = recordsJournalTargets(next);
    const serialized = encodeRecordSnapshot({ version: 1, revision, records: next.records });
    lastPreparedRecordsWrite = { targets, serialized };
    const persistence = recordsWriter.enqueue(targets, serialized);
    persistence.catch(() => {});
    dataCache = next;
    return { data: next, persistence };
  }

  function saveRecordsData(data) {
    return saveRecordsDataWithPersistence(data).data;
  }

  async function saveRecordsDataDurable(data) {
    const saved = saveRecordsDataWithPersistence(data);
    await saved.persistence;
    return saved.data;
  }

  function saveDataWithPersistence(data, options = {}) {
    const base = { ...data, settings: { ...defaultData().settings, ...sanitizeSettings(data.settings) } };
    const currentRecordsRevision = Number(dataCache?.persistence?.recordsRevision || 0);
    base.persistence = {
      ...(base.persistence || {}),
      recordsRevision: Math.max(Date.now(), currentRecordsRevision + 1, Number(base.persistence?.recordsRevision || 0) + 1),
    };
    if (data.noteProjects !== dataCache?.noteProjects || data.notes !== dataCache?.notes) {
      const repaired = repairProjectList(base.noteProjects, base.notes);
      base.noteProjects = repaired.projects;
      base.notes = repaired.items;
    }
    const persistent = options.skipLocalizeAssets ? base : services.assets.localizePersistentContent(base);
    const next = options.preserveRecords ? persistent : pruneSavedData(persistent);
    const serialized = options.sync ? JSON.stringify(next) : encodeRecordSnapshot(next);
    const targets = dataPersistenceTargets(next);
    lastPreparedDataWrite = { targets, serialized };
    let persistence;
    if (options.sync) {
      for (const target of targets) writeJsonAtomicSync(target, serialized);
      persistence = Promise.resolve();
    } else {
      persistence = dataWriter.enqueue(targets, serialized);
      persistence.catch(() => {});
    }
    dataCache = next;
    return { data: options.clone === false ? next : structuredClone(next), persistence };
  }

  function saveData(data, options = {}) {
    return saveDataWithPersistence(data, options).data;
  }

  async function saveDataDurable(data, options = {}) {
    const saved = saveDataWithPersistence(data, options);
    await saved.persistence;
    return saved.data;
  }

  async function flushDataWrites(timeoutMs = 5000) {
    if (!dataWriter.hasPending() && !recordsWriter.hasPending()) return;
    let timeout;
    try {
      await Promise.race([
        Promise.all([dataWriter.flush(), recordsWriter.flush()]),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Timed out while flushing user data')), timeoutMs);
        }),
      ]);
    } catch (error) {
      runtimeLog(`data flush fallback: ${error?.stack || error}`);
      // A timed out writer can still rename an older file over a synchronous
      // fallback. Leave the app open until all outstanding writes have settled.
      if (dataWriter.running || recordsWriter.running) throw error;
      const retry = [[dataWriter, lastPreparedDataWrite], [recordsWriter, lastPreparedRecordsWrite]]
        .filter(([writer, write]) => writer.hasPending() && write);
      if (!retry.length) throw error;
      await Promise.all(retry.map(([writer, write]) => writer.enqueue(write.targets, write.serialized)));
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    dataWriter, recordsWriter, defaultData, sanitizeSettings, storageFileForData,
    updateUninstallStoragePath, loadData, dataPersistenceTargets,
    loadMutableData, saveRecordsData, saveRecordsDataDurable, saveData, saveDataDurable,
    flushDataWrites,
  };
};
