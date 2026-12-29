'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const loadService = require('./load-service.cjs');
const { CoalescedAtomicJsonWriter, writeJsonAtomic } = require('../src/data-persistence');
const { createMediaDownloads } = require('../src/media-downloads');
const { changeNote } = require('../src/note-changes');
const { readProfile, applyJournal } = require('../src/upgrade-checkpoint');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-recovery-'));
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const fault = () => Object.assign(Error('Injected failure'), { code: 'ENOSPC' });

async function writerFailures() {
  const filename = path.join(root, 'writer.json');
  const writer = new CoalescedAtomicJsonWriter({ onError: () => { throw Error('Broken logger'); } });
  const good = writer.enqueue([filename, filename], '{"saved":true}');
  for (const targets of [[], null, [''], [filename, null]]) await assert.rejects(writer.enqueue(targets, '{}'), /target/);
  await good;
  assert(json(filename).saved);
  const fail = writer.enqueue([filename], () => { throw fault(); });
  await Promise.all([assert.rejects(fail, /Injected/), assert.rejects(writer.flush(), /Injected/)]);
  assert(writer.hasPending());
  await writer.enqueue([filename], '{"again":true}');
  assert(!writer.hasPending());
  const access = fs.promises.access;
  try {
    fs.promises.access = async () => { throw fault(); };
    await assert.rejects(writeJsonAtomic(filename, '{}'), /Injected/);
  } finally { fs.promises.access = access; }
  assert(json(filename).again);
  assert(!fs.readdirSync(root).some(file => file.includes('.tmp-')));
}

async function settingsFailures() {
  const primary = path.join(root, 'xuannian-data.json');
  const secondary = path.join(root, 'other');
  fs.mkdirSync(secondary);
  const mocks = {
    electron: { app: { getPath: () => root } },
    './platform': { runtimeLog() {}, userDataFile: () => primary },
    child_process: { execFile() { assert.fail('unexpected OS write'); } },
  };
  const services = {
    assets: { localizePersistentContent: data => data, appStorageRoot: () => '' },
    clipboard: { normalizeClipboardRecord: row => row },
    sync: { notifySettingsChanged() {}, broadcastDataRefresh() {} },
  };
  const store = services.store = loadService('store', mocks)(services);
  const data = store.defaultData();
  data.stickyProjects = [{ id: 's', name: '便签' }];
  data.stickyNotes = [{ id: 'legacy', projectId: 's', content: '从旧版迁移' }];
  fs.writeFileSync(primary, JSON.stringify(data));
  const live = () => store.loadData({ clone: false });
  assert.equal(live().notes[0].id, 'legacy');
  assert.equal(live().stickyNotes.length, 0);
  const { data: fresh } = changeNote(live(),
    { collection: 'stickyNotes', action: 'add', patch: { projectId: 's', id: 'new', content: '新便签' } }, a => a);
  await store.saveDataDurable(fresh);
  let binding = live().settings.quickMenuHotkey;
  const stage = (settings, old) => {
    if (settings.quickMenuHotkey === 'conflict') return { ok: false, reason: 'conflict' };
    binding = settings.quickMenuHotkey;
    return { ok: true, rollback: () => { binding = old.quickMenuHotkey; } };
  };
  const preferences = loadService('preferences', mocks)(services, stage);
  const conflict = await preferences.save({ quickMenuHotkey: 'conflict' });
  assert.equal(conflict.__error, 'conflict');
  assert((await preferences.save({ storagePath: 'relative' })).__error);
  const before = live().settings;
  const rename = fs.promises.rename;
  let fail, start;
  const started = new Promise(resolve => { start = resolve; });
  const hold = new Promise(resolve => { fail = resolve; });
  try {
    fs.promises.rename = async (from, to) => {
      if (path.dirname(to) === secondary) { start(); await hold; throw fault(); }
      return rename(from, to);
    };
    const saving = preferences.save({ storagePath: secondary, quickMenuHotkey: 'Ctrl+Alt+7' });
    await started;
    assert(preferences.isSaving());
    const note = { id: 'concurrent', projectId: 'cp1', content: '另一窗口' };
    const noteWrite = store.saveDataDurable({ ...live(), notes: [...live().notes, note] });
    store.saveRecordsData({ ...live(), records: [{ id: 'r', content: '刚刚复制', createdAt: Date.now(), type: 'text' }] });
    fail();
    const [result] = await Promise.all([saving, assert.rejects(noteWrite, /Injected/)]);
    assert(result.__error);
    assert.equal(binding, before.quickMenuHotkey);
    assert.equal(live().settings.storagePath, root);
    assert.equal(json(primary).settings.storagePath, root);
    assert.equal(json(primary).settings.quickMenuHotkey, before.quickMenuHotkey);
    assert(live().notes.some(row => row.id === 'concurrent'));
    assert.equal(live().records[0].id, 'r');
  } finally {
    fail();
    fs.promises.rename = rename;
  }
  await preferences.flush();
  await store.flushDataWrites();
  assert(!store.recordsWriter.hasPending() && !store.dataWriter.hasPending());
  await Promise.all([preferences.save({ theme: 'dark' }), preferences.save({ retentionDays: 44 })]);
  const profile = readProfile(root);
  const disk = applyJournal(profile.selected, profile.journal);
  assert.equal(disk.settings.theme, 'dark');
  assert.equal(disk.settings.retentionDays, 44);
  assert.equal(disk.records[0].id, 'r');
  assert(disk.notes.some(row => row.id === 'concurrent'));
  const reload = loadService('store', mocks)(services).loadData();
  assert.deepEqual(reload.stickyProjects, data.stickyProjects);
  assert.equal(reload.stickyNotes[0].id, 'new');
  assert.equal(reload.notes.filter(row => row.id === 'legacy').length, 1);
  assert(!reload.notes.some(row => row.id === 'new'));
}

async function mediaFailures() {
  const index = path.join(root, 'index.json');
  const a = { id: 'a', status: 'completed', path: path.join(root, 'a.wav') };
  const b = { ...a, id: 'b', path: path.join(root, 'b.wav') };
  for (const entry of [a, b]) fs.writeFileSync(entry.path, Buffer.alloc(32));
  const media = createMediaDownloads(index);
  media.record(a);
  const rename = fs.renameSync;
  try {
    fs.renameSync = () => { throw fault(); };
    for (const call of [() => media.record(b), () => media.forget([a.path]), () => media.clearHistory()]) {
      assert.throws(call, /Injected/);
      assert.deepEqual(media.history().map(item => item.id), ['a']);
      assert(media.isCurrent(a.path) && !media.isCurrent(b.path));
    }
    await assert.rejects(media.removeCompleted(['a'], true, () => {}), /Injected/);
  } finally { fs.renameSync = rename; }
  assert.deepEqual(createMediaDownloads(index).history().map(item => item.id), ['a']);
  const reading = media.list({ force: true });
  media.record(b);
  assert.deepEqual((await reading).map(row => row.taskId).sort(), ['a', 'b']);
  await media.removeCompleted(['a'], false, async () => { media.record(a); });
  assert(media.isCurrent(a.path, 'a'), 'a concurrent completion owns the new metadata');
  const moved = { ...a, path: path.join(root, 'new.wav') };
  fs.writeFileSync(moved.path, Buffer.alloc(64));
  media.record(moved);
  media.forget([a.path], a.id);
  assert(media.isCurrent(moved.path, 'a') && !media.isCurrent(a.path));
  assert(media.history().some(row => row.path === moved.path));
  const snap = {id:'a',path:moved.path,updatedAt:0};
  media.record(b);
  const first = media.clearHistory([snap]);
  assert.deepEqual(first.removedIds,['a']);
  assert.deepEqual(media.history().map(row=>row.id),['b']);
  assert(media.isCurrent(moved.path,'a'));
  media.record({...moved,updatedAt:123});
  const rejectOld = await media.removeCompleted(['a'],false,() => assert.fail('trashed replacement'),[snap]);
  assert.equal(rejectOld.ok,false);
  assert.deepEqual(media.clearHistory([snap]).removedIds,[]);
  assert.equal(createMediaDownloads(index).history().length,2);

}

const deadline = setTimeout(() => { console.error('Failure recovery timed out'); process.exit(1); }, 20000);
(async () => {
  await writerFailures();
  await settingsFailures();
  await mediaFailures();
  console.log('RECOVERY_OK invalid targets, logger failure, backup denial, two-volume failure, concurrent edits, sticky restart and download transactions');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  clearTimeout(deadline);
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert(path.basename(root).startsWith('xn-recovery-'));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});
