'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const load = require('./load-service.cjs');
const { parseFileSnapshot } = require('../src/mac-file-clipboard');

const { pruneSavedData } = require('../src/main/clipboard-history');
const tick = () => new Promise(resolve => setImmediate(resolve));
const encoded = text => Buffer.from(text).toString('base64');

async function verify(root) {
  const events = new Map();
  const reads = [];
  const watchers = [];
  const data = { records: [], settings: { retentionDays: 30 } };
  const image = value => ({ isEmpty: () => false, toPNG: () => Buffer.from(value) });
  let decodes = 0;
  let text = 'existing', pixels = '', broadcasts = 0;
  const clipboard = {
    availableFormats: () => pixels ? ['image/png'] : ['text/plain'],
    writeImage: () => {}, readImage: () => image(pixels), readText: () => text, writeText: v => { text = v; },
  };
  const child = {
    spawn() {
      const watcher = new EventEmitter();
      watcher.stdout = new EventEmitter();
      watcher.stdout.setEncoding = () => {};
      watcher.kill = () => { watcher.killed = true; watcher.emit('exit'); };
      watchers.push(watcher);
      return watcher;
    },
    execFile(_file, args, _opts, callback) {
      assert.equal(args[0], 'sequence');
      reads.push(seq => callback(null, String(seq)));
    },
  };
  const create = load('clipboard', {
    'child_process': child,
    // Simulate two same-size writes within one filesystem timestamp tick.
    fs: { ...fs, statSync(file, options) {
      const stat = fs.statSync(file, options);
      if (options?.bigint && stat && file.endsWith('.png')) stat.mtimeNs = stat.ctimeNs = 1n;
      return stat;
    } },
    electron: {
      clipboard, app: { getPath: () => root }, nativeImage: { createFromDataURL: image,createFromPath(file){decodes++;return image(fs.readFileSync(file));} },
      ipcMain: { on() {}, handle: (key, fn) => events.set(key, fn) },
    },
    './platform': {
      runtimeLog() {}, clipboardHelperPath: () => __filename, isImageFile: file => file.endsWith('.png'),
      filePreviewUrl: value => value, normalizeExistingFilePaths: files => files.filter(file => fs.existsSync(file)),
      trimMapSize: (map, size) => { while (map.size > size) map.delete(map.keys().next().value); },
    },
  });
  const control = create({
    session: {}, focus: {}, sync: { broadcastDataRefresh() { broadcasts++; } },
    assets: { readRichHtmlClipboardPayload: () => null, clipboardTextForComposite: () => '' },
    store: { loadMutableData: () => data, saveRecordsData: next => Object.assign(data,pruneSavedData(next)) },
  });
  const put = (seq, value) => seq + '\ttext\t0\t__TEXT64__=' + encoded(value) + '\n';
  const send = (text, watcher = watchers.at(-1)) => watcher.stdout.emit('data', text);
  try {
    control.startClipboardWatcher();
    send('READY\t100\n');
    send(put(100, 'old'));
    text = 'later clipboard';
    const burst = Array.from({ length: 40 }, (_, i) => put(101 + i, '第' + i + '条\n🚀')).join('');
    send(burst.slice(0, 23));
    send(burst.slice(23));
    assert.equal(broadcasts, 40);
    assert.deepEqual(data.records.map(item => item.content),
      Array.from({ length: 40 }, (_, i) => '第' + (39 - i) + '条\n🚀'));
    send(put(140, 'duplicate sequence'));
    assert.equal(broadcasts, 40);
    control.copyText('软件自己复制');
    send(put(141, '软件自己复制') + put(142, '紧接着的复制'));
    assert.equal(broadcasts, 41);
    assert.equal(data.records[0].content, '紧接着的复制');
    const file = path.join(root, '本地样本.txt');
    fs.writeFileSync(file, 'synthetic');
    send('143\tfiles\t2\t' + encoded(file) + '\t__TEXT64__=' + encoded('说明') + '\n');
    assert.equal(data.records[0].clipboardAction, 'cut');
    assert.equal(data.records[0].content, '说明');
    send(put(144, '说明'));
    assert.equal(data.records[0].type, 'text', 'a new copy of a caption is intentional');
    assert.equal(data.records[1].type, 'file');
    await events.get('clipboard:copyImage')({}, 'own pixels');
    pixels = 'next image';
    send('145\timage\t0\n');
    assert.equal(reads.length, 1);
    reads.shift()(145);
    await tick();
    assert.equal(data.records[0].type, 'image');
    assert.equal(fs.readFileSync(data.records[0].files[0], 'utf8'), pixels);
    const rendered = events.get('clipboard:readPayload')({}, 'dataUrl');
    reads.shift()(145);
    const result = await rendered;
    assert.equal(result.dataUrl, 'data:image/png;base64,' + encoded(pixels));
    assert.equal(result.buffer, undefined, 'do not ship two copies of the same pixels');
    const original = events.get('clipboard:readPayload')({});
    reads.shift()(145);
    assert.equal((await original).buffer.toString(), pixels);
    pixels = 'image delivered too late';
    send('146\timage\t0\n');
    const sampled = broadcasts;
    pixels = '';
    control.startClipboardWatcher();
    send('READY\t150\n');
    reads.shift()(146);
    send(put(147, 'obsolete'), watchers[0]);
    await tick();
    assert.equal(broadcasts, sampled, 'a stopped watcher must not publish late data');
    send(put(151, 'current'));
    assert.equal(data.records[0].content, 'current');
    const picture=path.join(root,'same.png');
    fs.writeFileSync(picture,'pixels');
    const sendImage=(seq,caption)=>send(seq+'\tfiles\t1\t'+encoded(picture)+'\t__TEXT64__='+encoded(caption)+'\n');
    sendImage(152,'配文 1');
    sendImage(153,'配文 2');
    assert.deepEqual(data.records.slice(0,2).map(x=>x.content),['配文 2','配文 1']);
    assert.equal(data.records[0].files[0],data.records[1].files[0]);
    assert.equal(decodes,1,'same image decoded more than once');
    const copy=data.records[0].files[0];
    fs.writeFileSync(copy,'broken');
    sendImage(154,'新配文');
    assert.equal(fs.readFileSync(data.records[0].files[0],'utf8'),'pixels');
    assert.equal(fs.readFileSync(copy,'utf8'),'broken','do not overwrite another file');
    fs.writeFileSync(picture,'Pixels');
    sendImage(155,'新配文');
    assert.notEqual(data.records[0].imageHash,data.records[1].imageHash);
    assert.equal(decodes,3);
    const current = data.records[0];
    control.addClipboardRecord({type:'image',files:current.files,preview:current.preview,
      imageHash:current.imageHash,content:'图片内容'});
    assert.equal(data.records[0].content,'图片内容','captionless screenshot must not hide behind a caption');
    assert.equal(data.records[1],current);
    const invalid = control.normalizeClipboardRecord({type:'image', imageHash:[1], clipboardDigest:{}, preview:7});
    assert.equal(invalid.imageHash,'');
    assert.equal(invalid.clipboardDigest,'');
    assert.equal(invalid.preview,'');
    assert.equal(control.cacheImageFile(picture+'\0'),'');
    const repaired = control.normalizeClipboardRecord({ type: 'file', files: [null, 10, file, ''] });
    assert.deepEqual(repaired.files, [file]);
    assert.equal(control.normalizeClipboardRecord([]), null);
    const code = '    print("保留缩进")  \r\n\t# 结尾\r\n';
    send(put(156,code) + put(157,code.trim()) + put(158,' \n\t'));
    assert.deepEqual(data.records.slice(0,2).map(row=>row.content),[code.trim(),code]);
    assert.notEqual(data.records[0].clipboardDigest.split(':seq:')[0],data.records[1].clipboardDigest.split(':seq:')[0]);
    control.copyText(data.records[1].content);
    assert.equal(text,code,'round trip retains whitespace');
    sendImage(159,code);
    assert.equal(data.records[0].content,code,'attachment captions must retain whitespace');
    assert.equal(data.records.filter(row=>row.content===code).length,2,'two independent copy events must survive journal pruning');
    const shadow = { ...data.records.find(row=>row.type==='text'&&row.content===code), clipboardDigest:'same:seq:159' };
    const rows = pruneSavedData({ records:[data.records[0],shadow] }).records;
    assert.equal(rows.length,1,'two representations of the same copy must still collapse');
  } finally { control.stopClipboardWatcher(); }
}

(async () => {
  const sample = { files: ['/Users/a/音乐 1.wav', '/Volumes/data/照片.jpg'], text: '两份', sequence: 301 };
  assert.deepEqual(parseFileSnapshot(JSON.stringify(sample)), { ...sample, type: 'files', action: 'copy' });
  for (const payload of [null, {}, { files: [] }, { files: [42] }, { files: ['../no'] }]) {
    assert.equal(parseFileSnapshot(JSON.stringify(payload)), null);
  }
  assert.equal(parseFileSnapshot('{'), null);
  if (process.platform !== 'win32') return console.log('MAC_SNAPSHOT_OK, Windows helper events skipped');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-clipboard-events-'));
  try { await verify(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('CLIPBOARD_EVENTS_OK 40 copies, partial frames, duplicate sequences, own copy, files, mixed captions, images, restart, Mac payload');
})().catch(error => { console.error(error); process.exitCode = 1; });
