'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRecordEncoder } = require('../src/record-encoding');
const { CoalescedAtomicJsonWriter, readJsonWithRecoverySync, writeJsonAtomic } = require('../src/data-persistence');

async function test(root) {
  const encode = createRecordEncoder();
  const decode = async value => JSON.parse(typeof value === 'function' ? Buffer.concat(await value()).toString('utf8') : value);
  const row = { id: 'same', content: '第一次复制\n✨\u0000', files: ['D:\\示例\\编辑.txt'] };
  const changed = { ...row, content: '重新复制🔤', files: [] };
  const replacement = { records: [changed], notes: [{ ...row, attachments: [{ name: '测试' }] }] };
  const original = { version: 1, revision: 1, records: [row] };
  const first = encode(original);
  original.revision = 2;
  original.records.splice(0, 1, changed);
  assert.deepEqual(await decode(encode(replacement)), replacement);
  assert.deepEqual(await decode(first), { version: 1, revision: 1, records: [row] });
  const once = (await encode({ records: [changed, row] })()).find(buf => buf.includes('第一次复制'));
  const twice = (await encode({ records: [changed, row] })()).find(buf => buf.includes('第一次复制'));
  assert(once && once === twice, 'the same immutable object should reuse its UTF-8 bytes');
  for (const value of [{}, { records: [] }, { notes: [], stickyNotes: [], records: [] },
    { records: [null, undefined, '', false, 0, '引号"反斜线\\', '\ud800'], extra: undefined },
    { settings: { theme: 'dark' }, records: null, notes: [row], stickyNotes: [changed] }]) {
    assert.deepEqual(await decode(encode(value)), JSON.parse(JSON.stringify(value)));
  }

  const primary = path.join(root, 'primary.json');
  const mirror = path.join(root, 'mirror.json');
  const targets = [primary, mirror];
  const writer = new CoalescedAtomicJsonWriter();
  const large = Array.from({ length: 1289 }, (_, i) => ({ id: i, content: i + '中文🌳'.repeat(30) }));
  const snapshots = [];
  let calls = 0;
  for (let revision = 1; revision <= 65; revision++) {
    const job = encode({ revision, records: [row, ...large.slice(0, 499)], notes: large, stickyNotes: [] });
    snapshots.push(writer.enqueue(targets, () => { calls++; return job(); }));
  }
  await Promise.all([...snapshots, writer.flush()]);
  assert.equal(writer.writeCount, 1);
  assert.equal(calls, 1, 'only encode one snapshot for a burst and both destinations');
  const previous = JSON.parse(fs.readFileSync(primary, 'utf8'));
  assert.deepEqual(previous.notes, large);
  assert.equal(previous.revision, 65);
  assert.equal(previous.records.length, 500);
  assert.deepEqual(JSON.parse(fs.readFileSync(mirror, 'utf8')), previous);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const saving = writer.enqueue(targets, async () => { await gate; return first(); });
  await new Promise(resolve => setImmediate(resolve));
  const next = writer.enqueue(targets, encode(replacement));
  release();
  await Promise.all([saving, next, writer.flush()]);
  assert(!writer.hasPending());
  for (const file of targets) {
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), replacement);
    assert.deepEqual(JSON.parse(fs.readFileSync(file + '.bak', 'utf8')), await decode(first));
  }

  const open = fs.promises.open;
  const rename = fs.promises.rename;
  let partial = true;
  try {
    fs.promises.open = async (...args) => {
      const handle = await open(...args);
      const write = handle.writev.bind(handle);
      handle.writev = async buffers => {
        if (!partial) return { bytesWritten: 0 };
        return write([Buffer.concat(buffers).subarray(0, 11)]);
      };
      return handle;
    };
    await writeJsonAtomic(primary, await first());
    assert.deepEqual(JSON.parse(fs.readFileSync(primary, 'utf8')), await decode(first));
    partial = false;
    await assert.rejects(writeJsonAtomic(primary, await encode(replacement)()), /Incomplete/);
    assert.deepEqual(JSON.parse(fs.readFileSync(primary, 'utf8')), await decode(first));
    fs.promises.open = open;
    fs.promises.rename = async (a, b) => {
      if (b === primary) throw Object.assign(Error('fixture locked'), { code: 'EPERM' });
      return rename(a, b);
    };
    await assert.rejects(writer.enqueue([primary], encode(replacement)), /locked/);
    await assert.rejects(writer.flush(), /locked/);
    assert(writer.hasPending());
    assert.deepEqual(JSON.parse(fs.readFileSync(primary, 'utf8')), await decode(first));
  } finally {
    fs.promises.open = open;
    fs.promises.rename = rename;
  }
  await writer.enqueue([primary], encode(replacement));
  await writer.flush();
  assert(!writer.hasPending());
  // Fail the first primary write while its mirror is still in progress.
  // The next generation must not overtake the delayed mirror rename.
  const events = [];
  let notifyFirst, releaseMirror;
  const started = new Promise(resolve => { notifyFirst = resolve; });
  const delayed = new Promise(resolve => { releaseMirror = resolve; });
  let primaryCalls = 0, mirrorCalls = 0;
  const racing = new CoalescedAtomicJsonWriter();
  try {
    fs.promises.rename = async (from, to) => {
      if (to === primary && ++primaryCalls === 1) {
        notifyFirst();
        throw Object.assign(Error('synthetic unavailable primary'), { code: 'EIO' });
      }
      if (to === mirror) {
        const turn = ++mirrorCalls;
        if (turn === 1) await delayed;
        events.push(turn);
      }
      return rename(from, to);
    };
    const earlier = racing.enqueue(targets, encode({ revision: 1, records: [row] }));
    earlier.catch(() => {});
    await started;
    const later = racing.enqueue(targets, encode({ revision: 2, records: [changed] }));
    await new Promise(resolve => setTimeout(resolve, 50));
    releaseMirror();
    await Promise.all([earlier, later, racing.flush()]);
    assert.deepEqual(events, [1, 2]);
    for (const file of targets) {
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { revision: 2, records: [changed] });
    }
  } finally {
    releaseMirror();
    fs.promises.rename = rename;
  }
  await writer.enqueue([primary], first);
  await writer.enqueue([primary], encode(replacement));
  fs.writeFileSync(primary, '{');
  assert.deepEqual(readJsonWithRecoverySync(primary, null), await decode(first));
  assert.deepEqual(JSON.parse(fs.readFileSync(primary, 'utf8')), await decode(first));
  assert.deepEqual(fs.readdirSync(root).filter(f => f.includes('.tmp-')), []);
  console.log('RECORD_ENCODING_OK immutable rows, Unicode, partial writes, mirrors, burst, lock retry, recovery');
}

const tmp = path.resolve(os.tmpdir());
const root = fs.mkdtempSync(path.join(tmp, 'xn-encoding-'));
test(root).catch(e => { console.error(e); process.exitCode = 1; }).finally(() => {
  if (path.dirname(root) === tmp && path.basename(root).startsWith('xn-encoding-')) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
