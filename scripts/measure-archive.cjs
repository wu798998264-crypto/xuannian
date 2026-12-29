'use strict';

// node scripts/measure-archive.cjs <trusted previous source tree> [rounds]
// Emit JSON to stdout. The old tree must have its own runtime dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const rounds = Number(process.argv[3] || 5);
assert(process.argv[2] && Number.isSafeInteger(rounds) && rounds > 0, 'Expected a baseline directory and positive rounds');
const roots = [path.resolve(process.argv[2]), path.resolve(__dirname, '..')];
const versions = roots.map(root => ({
  version: require(path.join(root, 'package.json')).version,
  ...require(path.join(root, 'src/favorites-package')),
}));
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const parent = fs.realpathSync(tmpdir());
const folder = fs.mkdtempSync(path.join(parent, 'xn-archive-metrics-'));

async function measure(action) {
  await delay(30);
  let longest = 0, last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 10);
  try {
    const start = performance.now();
    const result = await action();
    const ms = performance.now() - start;
    await delay(24);
    return { result, time: { ms: +ms.toFixed(2), longestTickMs: +longest.toFixed(2) } };
  } finally {
    clearInterval(timer);
  }
}

async function round(slot, data, index, side) {
  const { version, exportFavoritesArchive, importFavoritesArchive } = versions[side];
  const target = path.join(folder, [slot, index, side].join('-') + '.zip');
  const saved = await measure(() => exportFavoritesArchive(data, target, folder, folder));
  const loaded = await measure(() => importFavoritesArchive(target, folder, target + '-out'));
  assert.equal(loaded.result.notes.length, data.notes.length);
  for (const [i, item] of loaded.result.notes.entries()) {
    const expected = data.notes[i];
    assert.equal(item.content, expected.content);
    assert.equal(item.title, expected.title);
    assert.equal(item.attachments?.length || 0, expected.attachments?.length || 0);
    for (const [j, file] of (item.attachments || []).entries()) {
      assert.equal(digest(file.path), digest(expected.attachments[j].path));
    }
  }
  return { version, slot, index, side, notes: data.notes.length, bytes: fs.statSync(target).size,
    export: saved.time, import: loaded.time, totalMs: +(saved.time.ms + loaded.time.ms).toFixed(2) };
}

async function compare() {
  const results = [];
  const data = {
    noteProjects: [{ id: 'base', name: '项目' }],
    notes: Array.from({ length: 120 }, (_, i) => ({
      id: 'n' + i, projectId: 'base', title: '标题' + i, content: '    中文与缩进\n' + i + '\n',
    })),
  };
  for (const slot of ['plain', 'assets', 'binary']) {
    if (slot !== 'plain') {
      for (let i = 0; i < 12; i++) {
        const name = '中文 #' + i + '.bin';
        const file = path.join(folder, name);
        const bytes = Buffer.alloc(128 * 1024, 80 + i);
        if (slot === 'binary') {
          // The second data set is reproducible and difficult to compress.
          for (let offset = 0; offset < bytes.length; offset += 32) {
            createHash('sha256').update(i + '-' + offset).digest().copy(bytes, offset);
          }
        }
        fs.writeFileSync(file, bytes);
        data.notes[i].attachments = [{ name, path: file, kind: 'file' }];
      }
    }
    for (let i = 0; i < rounds; i++) {
      for (const side of i % 2 ? [1, 0] : [0, 1]) {
        results.push(await round(slot, data, i + 1, side));
      }
    }
  }
  console.log(JSON.stringify(results, null, 2));
}

compare().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  assert.equal(path.dirname(folder), parent);
  assert(path.basename(folder).startsWith('xn-archive-metrics-'));
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
});
