'use strict';

const path = require('node:path');
const { physicalKey } = require('../upgrade-checkpoint');
const { assetMigration } = require('./asset-migration');
const { runtimeLog } = require('./platform');

// A settings change spans the live shortcut registry and up to two files.
// Serialize these edits, but never block clipboard capture or note editing.
module.exports = function createPreferences(services, stageShortcuts) {
  const { store } = services;
  let queue = Promise.resolve();
  let pending = 0;

  async function persist(patch) {
    const current = store.loadData({ clone: false });
    const previous = current.settings;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('无效的设置');
    const settings = { ...previous, ...store.sanitizeSettings(patch) };
    if (!settings.storagePath) settings.storagePath = store.defaultData().settings.storagePath;
    if (typeof settings.storagePath !== 'string' || !path.isAbsolute(settings.storagePath)) {
      return { ...previous, __error: '请选择有效的绝对存储路径。' };
    }
    const storageChanged = settings.storagePath !== previous.storagePath &&
      physicalKey(settings.storagePath) !== physicalKey(previous.storagePath);
    const options = { clone: false, preserveRecords: true, skipLocalizeAssets: true };
    const read = () => store.loadData({ clone: false });
    let migration, transaction;
    try {
      if (storageChanged) migration = assetMigration(previous.storagePath,settings.storagePath);
      const commit = data => {
        transaction = stageShortcuts(settings,previous);
        if (!transaction.ok) throw Error(transaction.reason);
        return store.saveDataDurable({ ...data, settings },options);
      };
      if (migration) await migration.prepare(read,commit);
      else await commit(current);
    } catch (error) {
      if (!transaction?.ok) return { ...previous, __error: transaction?.reason || ('设置未更改。'+error.message) };
      runtimeLog('settings write failed: ' + error.message);
      try { transaction.rollback?.(); } catch (failure) { runtimeLog('shortcut rollback: ' + failure.message); }
      // One of the two files may already have committed. Compensate using a
      // newer revision, preserving any intervening captures and note changes.
      try {
        if (migration) {
          // Concurrent edits may have added new attachments in the new
          // directory. Bring only those back. Existing files keep their paths.
          const reverse = assetMigration(settings.storagePath,previous.storagePath);
          await reverse.prepare(() => migration.rollback(read()), latest =>
            store.saveDataDurable({ ...latest,settings: previous },options));
        } else await store.saveDataDurable({ ...read(), settings: previous },options);
      } catch (failure) {
        // The writer retains this correction for the quit guard to retry.
        runtimeLog('settings repair pending: ' + failure.message);
        if (migration && read().settings.storagePath !== previous.storagePath) {
          await store.saveDataDurable({ ...migration.rollback(read()), settings: previous },options)
            .catch(error => runtimeLog('settings reset pending: ' + error.message));
        }
      }
      if (storageChanged && store.recordsWriter.hasPending()) {
        // Re-target a journal captured while the failed directory was active.
        await store.saveRecordsDataDurable(store.loadData({ clone: false })).catch(failure =>
          runtimeLog('records repair pending: ' + failure.message));
      }
      if (storageChanged) services.sync.broadcastDataRefresh(read());
      return { ...previous, __error: '设置写入失败，已恢复原设置。请检查存储目录权限和可用空间。' };
    }
    transaction.commit?.();
    const latest = store.loadData({ clone: false });
    if (storageChanged) {
      store.updateUninstallStoragePath(latest);
      services.sync.broadcastDataRefresh(latest);
    }
    services.sync.notifySettingsChanged(latest.settings);
    return latest.settings;
  }

  function save(patch) {
    pending++;
    const result = queue.then(() => persist(patch));
    queue = result.catch(() => {}).finally(() => { pending--; });
    return result;
  }

  return { save, isSaving: () => pending > 0, flush: () => queue };
};
