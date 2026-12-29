'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { execFileSync } = require('child_process');
const { physicalKey, readProfile } = require('../upgrade-checkpoint');
const { writeJsonAtomicSync } = require('../data-persistence');
const { userDataFile, readDataJson } = require('./platform');

module.exports = function createMigration(services) {
  let startupDataProtectionComplete = false;

  const STARTUP_MIGRATION_STATE_FILE = 'xuannian-migration-state.json';

  function startupMigrationStateFile() {
    return path.join(app.getPath('userData'), STARTUP_MIGRATION_STATE_FILE);
  }

  function startupMigrationFingerprint(filePath) {
    try {
      const stat = fs.statSync(filePath);
      return `${stat.size}:${Math.round(stat.mtimeMs)}`;
    } catch {
      return '';
    }
  }

  function dataContentWeight(data = {}) {
    return ['records', 'notes', 'stickyNotes', 'inspirations'].reduce((sum, key) => (
      sum + (Array.isArray(data[key]) ? data[key].length : 0)
    ), 0);
  }

  function recordMergeKey(item = {}) {
    if (item.id) return `id:${item.id}`;
    if (item.clipboardDigest) return `digest:${item.clipboardDigest}`;
    const files = Array.isArray(item.files) ? item.files.join('|') : '';
    return `record:${item.type || ''}:${String(item.content || '')}:${files}`;
  }

  function noteMergeKey(item = {}) {
    if (item.id) return `id:${item.id}`;
    const attachments = Array.isArray(item.attachments)
      ? item.attachments.map((attachment) => attachment?.path || attachment?.preview || attachment?.name || '').join('|')
      : '';
    return `note:${String(item.title || '').trim()}:${String(item.content || '')}:${attachments}`;
  }

  function projectMergeKey(item = {}) {
    return item.id ? `id:${item.id}` : `name:${String(item.name || '').trim()}`;
  }

  function mergeArrayByKey(current = [], incoming = [], keyFn, preferLatest = false) {
    const map = new Map();
    for (const item of [...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])]) {
      if (!item) continue;
      const key = keyFn(item);
      if (!key) continue;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, item);
        continue;
      }
      if (preferLatest) {
        const existingAt = Number(existing.updatedAt || existing.createdAt || 0);
        const itemAt = Number(item.updatedAt || item.createdAt || 0);
        if (itemAt > existingAt) map.set(key, { ...existing, ...item });
      }
    }
    return [...map.values()];
  }

  function mergeDataSnapshots(base = services.store.defaultData(), incoming = null) {
    if (!incoming || typeof incoming !== 'object') return base;
    const baseHasContent = dataContentWeight(base) > 0;
    const next = {
      ...base,
      settings: baseHasContent
        ? { ...services.store.defaultData().settings, ...services.store.sanitizeSettings(base.settings) }
        : { ...services.store.defaultData().settings, ...services.store.sanitizeSettings(incoming.settings), ...services.store.sanitizeSettings(base.settings) },
    };
    next.records = mergeArrayByKey(next.records, incoming.records, recordMergeKey, true)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    next.noteProjects = mergeArrayByKey(next.noteProjects, incoming.noteProjects, projectMergeKey, false);
    next.notes = mergeArrayByKey(next.notes, incoming.notes, noteMergeKey, true)
      .sort((a, b) => (Number(a.order || 0) - Number(b.order || 0)) || (Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)));
    next.stickyProjects = mergeArrayByKey(next.stickyProjects, incoming.stickyProjects, projectMergeKey, false);
    next.stickyNotes = mergeArrayByKey(next.stickyNotes, incoming.stickyNotes, noteMergeKey, true)
      .sort((a, b) => (Number(a.order || 0) - Number(b.order || 0)) || (Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)));
    next.inspirationCategories = mergeArrayByKey(next.inspirationCategories, incoming.inspirationCategories, projectMergeKey, false);
    next.inspirations = mergeArrayByKey(next.inspirations, incoming.inspirations, noteMergeKey, true)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    return next;
  }

  function registryStoragePaths() {
    if (process.platform !== 'win32') return [];
    try {
      const output = execFileSync('reg.exe', ['QUERY', 'HKCU\\Software\\XuanNian2.0', '/v', 'StoragePath'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 1200,
      });
      const match = String(output || '').match(/StoragePath\s+REG_SZ\s+(.+)/i);
      const value = match ? match[1].trim() : '';
      return value && path.isAbsolute(value) ? [value] : [];
    } catch {
      return [];
    }
  }

  function candidateUserDataFiles(primaryFile, primary, mirrors) {
    const appData = app.getPath('appData');
    const names = new Set([
      'xuannian',
      'XuanNian',
      'XuanNian2.0',
      'XuanNian3.0',
      'XuanNian4.0',
      'XuanNian5.0',
      'XuanNian6.0',
      'XuanNian6.0.1',
      'XuanNian6.0.2',
      '玄念',
      '玄念2.0',
      '玄念3.0',
      '玄念4.0',
      '玄念5.0',
      '玄念6.0',
      '玄念6.0.1',
      '玄念6.0.2',
      'app.xuannian.desktop',
      app.getName(),
    ].filter(Boolean));
    const dirs = new Set([app.getPath('userData')]);
    for (const name of names) dirs.add(path.join(appData, name));
    for (const registryPath of registryStoragePaths()) dirs.add(registryPath);
    const primaryStorage = primary?.settings?.storagePath;
    if (primaryStorage && path.isAbsolute(primaryStorage)) dirs.add(primaryStorage);
    for (const dir of [...dirs]) {
      // This synchronous scan only needs the storage path. Avoid reparsing
      // the current vault for every startup check, including the common case
      // where userData is already one of the named migration directories.
      const file = path.join(dir, 'xuannian-data.json');
      const key = physicalKey(dir);
      if (mirrors.has(key)) continue;
      const data = file === primaryFile ? primary : readDataJson(file, null);
      const storagePath = data?.settings?.storagePath;
      if (storagePath && path.isAbsolute(storagePath)) dirs.add(storagePath);
    }
    return [...dirs].map((dir) => path.join(dir, 'xuannian-data.json'));
  }

  function backupStartupData(filePath, required = false) {
    if (!filePath) return;
    const stamp = new Date().toISOString().replace(/\D/g, '') + '-' + require('node:crypto').randomUUID();
    const dir = path.dirname(filePath);
    // A recent clipboard entry may only exist in the separate journal.
    for (const source of [filePath, path.join(dir, 'xuannian-records.json')]) {
      try {
        const prefix = path.basename(source, '.json');
        const backup = path.join(dir, prefix + '.startup-backup-' + stamp + '.json');
        fs.copyFileSync(source, backup, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      } catch (error) {
        if (error.code === 'ENOENT' && (source !== filePath || !required)) continue;
        if (required) throw error;
      }
    }
  }

  function protectUserDataOnStartup(verified) {
    if (startupDataProtectionComplete) return;
    const primaryFile = userDataFile();
    const profile = verified || readProfile(path.dirname(primaryFile));
    const currentRaw = profile.mirrored ? profile.selected : profile.primary;
    const mirrors = new Set((profile.mirrored ? profile.roots : [profile.roots[0]]).map(physicalKey));
    const candidates = new Set(candidateUserDataFiles(primaryFile, currentRaw, mirrors).map(file => path.resolve(file)));
    const migrationState = readDataJson(startupMigrationStateFile(), null);
    const migratedFiles = migrationState?.files && typeof migrationState.files === 'object' ? migrationState.files : {};
    const pendingCandidates = [];
    for (const file of candidates) {
      const key = file.toLocaleLowerCase('en-US');
      if (mirrors.has(physicalKey(path.dirname(file)))) continue;
      const fingerprint = startupMigrationFingerprint(file);
      if (!fingerprint || (currentRaw && migratedFiles[key] === fingerprint)) continue;
      const incoming = readDataJson(file, null);
      if (!incoming || typeof incoming !== 'object') continue;
      pendingCandidates.push({ file, key, fingerprint, incoming });
    }
    if (!currentRaw || pendingCandidates.length) backupStartupData(primaryFile);
    let merged = currentRaw && typeof currentRaw === 'object' ? currentRaw : services.store.defaultData();
    let changed = false;
    for (const { file, key, fingerprint, incoming } of pendingCandidates) {
      backupStartupData(file);
      const beforeSerialized = JSON.stringify(merged);
      merged = mergeDataSnapshots(merged, incoming);
      if (JSON.stringify(merged) !== beforeSerialized) changed = true;
      migratedFiles[key] = fingerprint;
    }
    if (!currentRaw || changed) {
      // Run the same normalization on a first migration as on a normal restart.
      merged = services.store.loadData({ clone: false, profile: { selected: merged, journal: profile.journal } });
      services.store.saveData(merged, { skipLocalizeAssets: true, sync: true, clone: false, preserveRecords: true });
    } else {
      services.store.loadData({ profile, clone: false });
    }
    if (pendingCandidates.length) {
      writeJsonAtomicSync(startupMigrationStateFile(), JSON.stringify({ version: 1, files: migratedFiles }));
    }
    startupDataProtectionComplete = true;
  }

  return {
    backupStartupData, protectUserDataOnStartup,
    get startupDataProtectionComplete() { return startupDataProtectionComplete; },
  };
};
