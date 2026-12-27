const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createMediaDownloads } = require('../src/media-downloads');
const { listMediaFiles } = require('../src/media-library');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-downloads-'));
  try {
    const shared = path.join(root, 'Downloads');
    const favorites = path.join(root, 'Favorites');
    const history = path.join(root, 'history.json');
    const create = (name, id, location = 'downloads') => {
      const file = path.join(location === 'favorites' ? favorites : shared, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.alloc(32, 65));
      return { id, path: file, name: path.basename(file), status: 'completed', location, receivedBytes: 32, updatedAt: Date.now() };
    };
    const music = create('音乐/玄念音乐.flac', 'music-1');
    const video = create('视频/视频.mp4', 'yunx-2');
    const photo = create('视频/旧封面.png', 'media-cover-3');
    const external = create('音乐/第三方.mp3', 'external-media-4');
    const favorite = create('图片/参考/示例.webp', 'yunx-5', 'favorites');
    const wrongSize = create('音乐/同名新文件.wav', 'music-6');
    const unavailable = create('待移动.mov', 'media-7');
    const newer = create('已覆盖.mp4', 'yunx-8');
    const unrelated = create('浏览器.mp4', 'browser');
    create('图片/网页.jpg', 'browser-2');
    create('音乐/玄念音乐 (2).flac', 'other');
    fs.writeFileSync(wrongSize.path, Buffer.alloc(48));
    fs.renameSync(unavailable.path, path.join(root, 'moved.mov'));
    newer.updatedAt -= 30000;
    const v1 = [music, video, photo, external, favorite, wrongSize, unavailable, newer,
      { ...music, updatedAt: music.updatedAt - 500, id: 'music-older' }, { ...unrelated, status: 'downloading' }];
    fs.writeFileSync(history, JSON.stringify({ version: 1, items: v1 }));
    let store = createMediaDownloads(history);
    const downloads = async () => (await listMediaFiles(await store.list({ force: true }), favorites, { force: true }))
      .filter(item => item.location === 'downloads').map(item => item.name).sort();
    assert.deepEqual(await downloads(), [music.name, video.name, photo.name].sort());
    assert(!store.history().some(item => item.id === external.id));
    assert.equal(store.isCurrent(unrelated.path), false);
    assert.equal(store.isCurrent(music.path, 'music-older'), false);
    assert.equal(store.isCurrent(music.path, music.id), true);
    assert.equal(store.isCurrent(favorite.path), false);
    assert.equal(store.isCurrent(favorite.path, favorite.id), true);
    assert.equal(JSON.parse(fs.readFileSync(history)).version, 2);
    const fresh = create('图片/测试照片.PNG', 'yunx-10');
    store.record(fresh);
    store.record(fresh);
    assert.equal(store.history().filter(t => t.id === fresh.id).length, 1);
    store.clearHistory();
    store = createMediaDownloads(history);
    assert.equal(store.history().length, 0);
    assert.deepEqual(await downloads(), [fresh.name, music.name, video.name, photo.name].sort());
    const previous = fs.statSync(music.path);
    fs.renameSync(music.path, path.join(root, 'saved.flac'));
    fs.writeFileSync(music.path, Buffer.alloc(32, 66));
    fs.utimesSync(music.path, previous.atime, previous.mtime);
    assert(!store.isCurrent(music.path), 'same path, size and time must not authorize a replacement file');
    assert.deepEqual(await downloads(), [fresh.name, video.name, photo.name].sort());
    store.forget([fresh.path, video.path]);
    assert.deepEqual(await downloads(), [photo.name]);
    assert(fs.existsSync(unrelated.path) && fs.existsSync(fresh.path) && fs.existsSync(external.path));
    const beforeClear = path.join(root, 'clear-first.json');
    fs.writeFileSync(beforeClear, JSON.stringify({ version: 1, items: [photo, external] }));
    createMediaDownloads(beforeClear).clearHistory();
    assert.deepEqual((await createMediaDownloads(beforeClear).list()).map(item => item.name), [photo.name]);
    const empty = createMediaDownloads(path.join(root, 'new.json'));
    assert.equal((await empty.list()).length, 0);
    assert.equal((await listMediaFiles(shared, favorites)).filter(item => item.location === 'downloads').length, 0);
    const tasksFile = path.join(root, 'batch.json');
    const batch = createMediaDownloads(tasksFile);
    const copy = create('仅移除.wav', 'keep');
    const first = create('一.wav', 'one');
    const second = create('二.wav', 'two');
    const replaced = create('三.wav', 'three');
    const latest = create('四.wav', 'four');
    for (const file of [copy, first, second, replaced, latest]) batch.record(file);
    const move = value => fs.renameSync(value, path.join(root, path.basename(value)));
    const removed = await batch.removeCompleted(['keep', 'keep', 'unknown'], true, () => assert.fail('must not trash'));
    assert.deepEqual(removed.removedIds, ['keep']);
    assert(createMediaDownloads(tasksFile).isCurrent(copy.path, 'keep'));
    assert(fs.existsSync(copy.path));
    move(replaced.path);
    fs.writeFileSync(replaced.path, Buffer.alloc(32, 66));
    const trashed = [];
    const result = await batch.removeCompleted(['one', 'two', 'three', 'four', 'one', '../browser'], false, async file => {
      assert.notEqual(file, replaced.path);
      if (file === second.path) throw Error('busy');
      trashed.push(file);
      move(file);
      if (file === latest.path) batch.record(create(latest.name, 'four-new'));
    });
    assert.deepEqual(trashed.sort(), [first.path, latest.path].sort());
    assert.deepEqual(result.skippedIds, ['three']);
    assert.deepEqual(result.failedIds, ['two']);
    assert.deepEqual(result.removedIds.sort(), ['four', 'one']);
    const saved = createMediaDownloads(tasksFile);
    assert.deepEqual(saved.history().map(t => t.id).sort(), ['four-new', 'three', 'two']);
    assert(saved.isCurrent(latest.path, 'four-new'));
    assert(!saved.isCurrent(replaced.path, 'three') && fs.existsSync(replaced.path));
    assert(saved.isCurrent(copy.path) && fs.existsSync(second.path));
    assert.deepEqual((await saved.list()).map(item => item.taskId).sort(), ['four-new', 'keep', 'two']);
    console.log('Batch removal, duplicate IDs, partial failures, replacements and concurrent completions passed');
    console.log('Download ownership, v1 migration, images, history clearing, moved files and replacement guards passed');
  } finally {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('xuannian-downloads-')) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
