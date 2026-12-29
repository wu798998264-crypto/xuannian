'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  copyMediaToFavorites, listMediaFiles, moveMediaToCollection, invalidateMediaListCache,
  createMediaCollection, renameMediaCollection, deleteMediaCollection, listMediaCollections, movePathAcrossVolumes,
} = require('../src/media-library');
const { createMediaDownloads } = require('../src/media-downloads');

async function checkFolderSafety(root) {
  const library = path.join(root, '受控目录');
  const group = await createMediaCollection(library, 'audio', '资料');
  const sample = path.join(group.path, 'one.wav');
  fs.writeFileSync(sample, 'original');
  assert.equal((await deleteMediaCollection(library, 'audio', '资/料')).ok, false);
  assert.equal((await renameMediaCollection(library, 'audio', '资料.', '其它')).ok, false);
  assert.equal(fs.readFileSync(sample, 'utf8'), 'original');
  const other = path.join(root, 'outside');
  fs.mkdirSync(other);
  const outside = path.join(other, 'other.wav');
  fs.writeFileSync(outside, 'external');
  const link = path.join(library, '音乐', '镜像');
  fs.symlinkSync(other, link, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    assert.equal((await deleteMediaCollection(library, 'audio', '镜像')).ok, false);
    assert.equal((await moveMediaToCollection(path.join(link,'other.wav'),library,'资料')).ok,false);
    await assert.rejects(moveMediaToCollection(sample, library, '镜像'), /分类目录不可用/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'external');
    assert(!fs.existsSync(path.join(other, 'one.wav')));
    assert(!(await listMediaCollections(library, {force:true})).audio.includes('镜像'));
  } finally { fs.unlinkSync(link); }
  const large = path.join(group.path, '大文件.flac');
  fs.writeFileSync(large, 'payload');
  fs.truncateSync(large, 20 * 1024 * 1024);
  const old = fs.statSync(large, {bigint:true});
  const moved = await moveMediaToCollection(large,library);
  assert(moved.ok);
  const next = fs.statSync(moved.path, {bigint:true});
  assert.equal(old.size,next.size);
  const native = path.join(__dirname, '../src/native/XuanNianMediaMove.exe');
  if (process.platform === 'win32' && fs.existsSync(native)) assert.equal(old.ino,next.ino,'a local move should keep the Windows file ID');
  assert(!fs.existsSync(large));
  // A missing lower number is not evidence that higher suffixes are free.
  const numbered = path.join(root, 'numbered');
  const file = path.join(other,'sample.mp4');
  fs.writeFileSync(file, 'same content');
  const first = await copyMediaToFavorites(file,numbered);
  const gap = path.join(path.dirname(first.path),'sample (4).mp4');
  fs.renameSync(first.path,gap);
  const again = await copyMediaToFavorites(file,numbered);
  assert.equal(again.alreadyFavorite,true);
  assert.equal(again.path,gap);
  assert(!fs.existsSync(first.path));
  if(process.platform==='win32'){
    const dest = path.join(library,'before-delete.wav');
    const copy = fs.promises.copyFile;
    fs.promises.copyFile = async (...args)=>{
      await copy(...args);
      if(args[0]===sample){
        fs.renameSync(sample, path.join(group.path,'archive.wav'));
        fs.writeFileSync(sample,'replaced');
      }
    };
    try { await assert.rejects(movePathAcrossVolumes(sample,dest),/原文件发生变化/); }
    finally { fs.promises.copyFile=copy; }
    assert.equal(fs.readFileSync(sample,'utf8'),'replaced');
    assert.equal(fs.readFileSync(dest,'utf8'),'original');
  }
  console.log('MEDIA_FOLDERS_OK invalid aliases, junction outside root, 20 MiB local move, numbered gap, source replacement');
}

async function checkConcurrentDownloads(root) {
  const index = path.join(root, 'overlap.json');
  const store = createMediaDownloads(index);
  const file = path.join(root, 'overlap.mp4');
  const complete = (text,id='same-id')=>{
    fs.writeFileSync(file,text);
    store.record({id,status:'completed',name:path.basename(file),path:file,updatedAt:Date.now()});
  };
  complete('initial');
  const original = store.beginRemoval([file]);
  fs.unlinkSync(file);
  complete('second');
  assert.equal(original.current(file),false);
  assert.deepEqual(original.finish([file]),[]);
  assert(store.isCurrent(file,'same-id'));
  const removed = await store.removeCompleted(['same-id'],false,async target=>{
    fs.unlinkSync(target);
    complete('third');
  });
  assert.deepEqual(removed.removedIds,[]);
  assert.deepEqual(removed.deletedPaths,[]);
  assert(createMediaDownloads(index).isCurrent(file,'same-id'));
  const originalStat=fs.promises.lstat;
  let unblock,signal,reads=0;
  const ready=new Promise(resolve=>{signal=resolve;});
  fs.promises.lstat=async (target,...args)=>{
    const stat=await originalStat(target,...args);
    if(target===file && ++reads===1){
      signal();
      await new Promise(resolve=>{unblock=resolve;});
    }
    return stat;
  };
  try {
    const prior=store.list({force:true});
    const same=store.list();
    await ready;
    fs.renameSync(file,path.join(root,'gone.mp4'));
    assert.deepEqual(await store.list({force:true}),[]);
    unblock();
    assert.deepEqual(await prior,[]);
    assert.deepEqual(await same,[]);
    assert.deepEqual(await store.list(),[]);
    assert.equal(reads,1,'the concurrent passive scan should be coalesced');
  } finally {unblock?.();fs.promises.lstat=originalStat;}
  complete('fourth');
  await store.trackMoves(file,async moved=>{
    const other=path.join(root,'replacement.mp4');
    fs.writeFileSync(other,'equall');
    moved(file,other);
  },()=>assert.fail('an equal-size replacement was wrongly enrolled'));
  assert(store.isCurrent(file,'same-id'));
  console.log('DOWNLOAD_GENERATIONS_OK superseded trash, same ID/path, scan ordering, shared reads, counterfeit move');
}

async function checkTrackedMoves(root) {
  const dir = path.join(root, 'move');
  const db = path.join(root, 'moves.json');
  const file = path.join(dir, '音乐', '原', 'track.wav');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'track');
  const other = path.join(path.dirname(file), 'other.mp3');
  fs.writeFileSync(other, 'local');
  const store = createMediaDownloads(db);
  const progress = [];
  store.record({ id: 'track', path: file, name: 'track.wav', status: 'completed', location: 'favorites' });
  const run = (from, op) => store.trackMoves(from, op, changes => progress.push(...changes));
  const verify = (dest, count) => {
    assert.equal(progress.length, count);
    const saved = createMediaDownloads(db);
    assert.equal(saved.history().length, 1);
    assert.equal(saved.history()[0].path, dest);
    assert.equal(saved.isCurrent(dest, 'track'), true);
    assert.equal(saved.isCurrent(dest), false);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'track');
  };
  const rename = await run(path.dirname(file), onMove => renameMediaCollection(dir, 'audio', '原', '新', onMove));
  assert(rename.ok);
  let target = path.join(rename.path, 'track.wav');
  verify(target, 1);
  const moved = await run(target, onMove => moveMediaToCollection(target, dir, '归档', onMove));
  assert(moved.ok);
  verify(moved.path, 2);
  const parent = path.join(dir, '音乐', 'track.wav');
  fs.writeFileSync(parent, 'other');
  const deleted = await run(path.dirname(moved.path), onMove => deleteMediaCollection(dir, 'audio', '归档', onMove));
  assert.equal(deleted.moved, 1);
  assert.equal(fs.readFileSync(parent, 'utf8'), 'other');
  target = path.join(dir, '音乐', 'track (2).wav');
  verify(target, 3);
  // A replacement at the same location has no right to the old task.
  fs.renameSync(target, path.join(dir, 'old.wav'));
  fs.writeFileSync(target, 'xxxxx');
  const external = await run(target, onMove => moveMediaToCollection(target, dir, '其他', onMove));
  assert.equal(store.isCurrent(external.path, 'track'), false);
  assert.equal(progress.length, 3);
  console.log('TRACKED_MOVES_OK moved file and folder, preserved conflicts, untracked replacement, restart');
}

async function exercise(root) {
  const fav = path.join(root, 'favorites');
  const store = createMediaDownloads(path.join(root, 'index.json'));
  const source = (dir, text) => {
    const file = path.join(root, dir, '同一名称.wav');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    store.record({ path: file, name: path.basename(file), status: 'completed', id: dir, updatedAt: Date.now() });
    return file;
  };
  const a = source('first', '1111');
  const b = source('second', '2222');
  const c = source('third', '1111');
  const first = await copyMediaToFavorites(a, fav);
  const registry = await store.list();
  async function check(id, expected) {
    const rows = await listMediaFiles(registry, fav, { force: true });
    assert.equal(rows.find(item => item.taskId === id)?.favorite, expected, id);
  }
  await check('first', true);
  await check('second', false);
  await check('third', true);
  const copies = await Promise.all([b, b, c, a, b].map(file => copyMediaToFavorites(file, fav)));
  assert.equal(copies.filter(item => !item.alreadyFavorite).length, 1);
  assert.equal(new Set(copies.map(item => item.path)).size, 2);
  assert.equal(fs.readFileSync(first.path, 'utf8'), '1111');
  assert.equal(fs.readFileSync(copies[0].path, 'utf8'), '2222');
  await check('second', true);
  await new Promise(resolve => setTimeout(resolve, 15));
  fs.writeFileSync(first.path, '3333');
  await check('first', false);
  await check('third', false);
  const destination = path.dirname(first.path);
  await assert.rejects(movePathAcrossVolumes(copies[0].path, first.path), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(first.path, 'utf8'), '3333');
  assert.equal(fs.readFileSync(copies[0].path, 'utf8'), '2222');
  const missing = await moveMediaToCollection(path.join(destination, 'missing.wav'), fav);
  assert.equal(missing.ok, false);
  await createMediaCollection(fav, 'audio', '临时');
  const moved = await moveMediaToCollection(first.path, fav, '临时');
  fs.writeFileSync(first.path, 'keep');
  await deleteMediaCollection(fav, 'audio', '临时');
  assert.equal(fs.existsSync(moved.path), false);
  assert.equal(fs.readFileSync(first.path, 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(destination).map(file => fs.readFileSync(path.join(destination, file), 'utf8')).sort(),
    ['2222', '3333', 'keep']);
  // Finish an old scan *after* a new one and then read from the cache.
  const original = fs.promises.readdir;
  let unblock, signal;
  const ready = new Promise(resolve => { signal = resolve; });
  let blocked = true;
  fs.promises.readdir = async (dir, ...args) => {
    const entries = await original(dir, ...args);
    if (dir === destination && blocked) {
      blocked = false;
      signal();
      await new Promise(resolve => { unblock = resolve; });
    }
    return entries;
  };
  try {
    const pending = listMediaCollections(fav, { force: true });
    await ready;
    await createMediaCollection(fav, 'audio', '新的');
    assert.deepEqual((await listMediaCollections(fav)).audio, ['新的']);
    unblock();
    await pending;
    assert.deepEqual((await listMediaCollections(fav)).audio, ['新的']);
  } finally { unblock?.(); fs.promises.readdir = original; }
  const large = path.join(destination, '新的');
  for (let i = 0; i < 2510; i++) fs.writeFileSync(path.join(large, i + '.wav'), String(i));
  invalidateMediaListCache();
  const all = await listMediaFiles(registry, fav, { reuseVerified: true });
  assert.equal(all.filter(item => item.location === 'favorites').length, 2513);
  assert.equal(all, await listMediaFiles(registry, fav, { reuseVerified: true }));
  console.log('MEDIA_INTEGRITY_OK same-size names, renumbering, parallel copies, replacements, no clobber, stale scan, 2513 favorites');
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-media-safety-'));
  try {
    await checkFolderSafety(root);
    await checkConcurrentDownloads(root);
    await checkTrackedMoves(root);
    await exercise(root);
  }
  finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
