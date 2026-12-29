// Exercise the real polling backstop with a full history and an existing
// clipboard item that was never copied during this session.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { app, BaseWindow, clipboard, nativeImage, session, dialog } = require('electron');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-clipboard-boot-'));
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
app.setName('XuannianClipboardBootTest');
app.setAppPath(bundle);
require('./isolate-media-probe')(root, bundle);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const dataDir = app.getPath('userData');
process.env.XUANNIAN_DEBUG_LOG = '1';
let text = '旧会话留在系统剪贴板中的内容';
const rich = process.argv.includes('--rich');
const fallback = process.argv.includes('--fallback');
let image = process.argv.includes('--image');
let file = process.argv.includes('--file');
const seedFile = path.join(root, '已有文件.txt');
fs.writeFileSync(seedFile, '仅用于隔离的剪贴板测试');
let html = rich ? '<p>测试富文本</p><img src="data:image/png;base64,' +
  fs.readFileSync(path.join(bundle, 'src/xuannian-logo-256.png')).toString('base64') + '">' : '';
clipboard.readText = () => text;
clipboard.readHTML = () => html;
clipboard.availableFormats = () => image ? ['image/png'] : file ? ['FileDrop'] : html ? ['text/html', 'text/plain'] : ['text/plain'];
clipboard.readImage = () => image ? nativeImage.createFromPath(path.join(bundle, 'src/xuannian-logo-256.png')) : nativeImage.createEmpty();
const child = require('node:child_process');
const execFile = child.execFile;
let snapshotReads = 0;
child.execFile = (binary, args, ...rest) => {
  if (/XuanNianClipboardHelper\.exe$/i.test(binary) && ['sequence','read-files'].includes(args[0])) {
    const message = args[0] === 'sequence' ? '501' :
      '__SEQ__=501\n__PATH64__=' + Buffer.from(seedFile).toString('base64') + '\n';
    snapshotReads++;
    return setImmediate(rest.at(-1), null, message);
  }
  return execFile(binary, args, ...rest);
};
// Packaged helpers sit next to app.asar. Only simulate discovery of the
// matching helper for the mocked child process below, never launch it.
const exists = fs.existsSync;
fs.existsSync = file => /XuanNianClipboardHelper\.exe$/i.test(String(file)) ? true : exists(file);
const original = require('node:child_process').spawn;
let watch;
require('node:child_process').spawn = (file, args, ...options) => {
  if (!/XuanNianClipboardHelper\.exe$/i.test(file) || !['hotkeys','watch'].includes(args[0])) return original(file, args, ...options);
  if (fallback && args[0] === 'watch') throw new Error('Simulated watcher failure');
  const stub = new EventEmitter();
  stub.stdout = new PassThrough();
  stub.kill = () => { stub.stdout.end(); stub.killed = true; };
  if (args[0] === 'watch') {
    watch = stub;
    setImmediate(() => stub.stdout.write('READY\t501\n'));
  }
  return stub;
};
const windows = require(path.join(bundle, 'src/application-window'));
const create = windows.createApplicationWindow;
windows.createApplicationWindow = options => create({ ...options, show: false, focusable: false, opacity: 0, skipTaskbar: true });
app.on('browser-window-created', (_, w) => { w.setOpacity(0); w.setIgnoreMouseEvents(true); w.setSkipTaskbar(true); });
const notes = [{ id: 'a', projectId: 'p', content: '原始收藏' }];
const records = Array.from({ length: 500 }, (_, n) => ({
  id: 'record-' + n, type: 'text', content: '保留记录-' + n, createdAt: Date.now() - n * 1000,
}));
const mainFile = path.join(dataDir, 'xuannian-data.json');
const logFile = path.join(dataDir, 'xuannian-records.json');
const preflight = process.argv.find(arg => arg.startsWith('--preflight='))?.slice('--preflight='.length);
const custom = path.join(root, '独立存储');
const settings = preflight === 'custom' ? { storagePath: custom } : {};
const initial = JSON.stringify({ notes, noteProjects: [{ id: 'p', name: '收藏' }], records: [], settings, persistence: { recordsRevision: 1 } });
const twoJournals = preflight === 'two-journals';
const log = JSON.stringify({ version: 1, revision: 2, records: twoJournals ? records.slice(1) : records });
fs.writeFileSync(mainFile, initial);
fs.writeFileSync(logFile, log);
if (preflight === 'custom') {
  fs.mkdirSync(custom);
  const file = path.join(custom, 'xuannian-data.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(initial), notes: [{ ...notes[0], content: '自定义目录中的收藏' }] }));
  const { size, mtimeMs } = fs.statSync(file);
  const files = { [file.toLocaleLowerCase('en-US')]: size + ':' + Math.round(mtimeMs) };
  fs.writeFileSync(path.join(dataDir, 'xuannian-migration-state.json'), JSON.stringify({ version: 1, files }));
  const fresh = [{ ...records[0], id: 'in-custom' }, ...records.slice(1)];
  fs.writeFileSync(path.join(custom, 'xuannian-records.json'), JSON.stringify({ revision: 3, records: fresh }));
} else if (preflight === 'migration' || twoJournals) {
  const legacy = path.join(root, '玄念6.0.2');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'xuannian-data.json'), JSON.stringify({
    ...JSON.parse(initial), notes: [{ ...notes[0], id: 'b', content: '历史收藏' }],
    records: twoJournals ? [{ ...records[0], id:'obsolete' }] : [],
  }));
  if (twoJournals) {
    fs.writeFileSync(path.join(legacy, 'xuannian-records.json'), JSON.stringify({ revision:3, records:[records[0]] }));
  }
} else if (preflight === 'recovery') {
  fs.writeFileSync(mainFile + '.bak', initial);
  fs.writeFileSync(mainFile, '{');
  fs.writeFileSync(logFile + '.bak', log);
  fs.writeFileSync(logFile, '{');
} else if (preflight) throw Error('Unknown startup scenario');
dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(2); };
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true })));
require(path.join(bundle, 'src/main'));
async function until(read, label) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const value = await read();
    if (value) return value;
    await pause(60);
  }
  throw Error('Timeout ' + label);
}
async function run() {
  await app.whenReady();
  const win = await until(() => BaseWindow.getAllWindows().find(w => w.webContents?.getURL().endsWith('/index.html') && !w.webContents.isLoading()), 'main');
  const evaluate = code => win.webContents.executeJavaScript(code, true);
  await until(() => evaluate('state.records.length===500'), 'records');
  assert.equal(!!watch, !fallback);
  if (preflight) {
    const visible = await evaluate('({ notes: state.notes.map(n=>n.content).sort(), rows: state.records.map(r=>r.id) })');
    const expected = records.map(row => row.id);
    if (preflight === 'custom') expected[0] = 'in-custom';
    assert.deepEqual(visible.rows, expected);
    assert.equal(fs.readFileSync(logFile, 'utf8'), log);
    if (preflight === 'migration' || twoJournals) {
      assert.deepEqual(visible.notes, ['原始收藏', '历史收藏'].sort());
      const merged = JSON.parse(fs.readFileSync(mainFile, 'utf8'));
      assert.deepEqual(merged.records.map(row => row.id), expected);
      assert.deepEqual(merged.notes.map(row => row.id).sort(), ['a', 'b']);
      const backup = fs.readdirSync(dataDir).find(name => name.startsWith('xuannian-data.startup-backup-'));
      assert(backup && fs.readFileSync(path.join(dataDir, backup), 'utf8') === initial);
    } else {
      assert.deepEqual(visible.notes, [preflight === 'custom' ? '自定义目录中的收藏' : '原始收藏']);
      assert.equal(fs.readFileSync(mainFile, 'utf8'), initial);
    }
    console.log('STARTUP_PREFLIGHT_OK', preflight, 'favorites and 500 records verified');
    return;
  }
  const mode = image ? 'image' : file ? 'file' : rich ? 'rich' : 'plain';
  await pause(image ? 16500 : 6300);
  if (image || file) assert(snapshotReads > 0, 'expected a real polling interval to run');
  assert.equal(fs.readFileSync(mainFile, 'utf8') === initial, true, 'startup changed favorites');
  assert.equal(fs.readFileSync(logFile, 'utf8') === log, true, 'startup replayed the existing clipboard over a full 500-row history');
  assert.deepEqual(await evaluate('state.records.map(r=>r.id)'), records.map(r => r.id));
  html = '';
  image = file = false;
  text = '用户启动之后真正复制的内容';
  if (watch) watch.stdout.write('502\ttext\t0\n');
  await until(() => JSON.parse(fs.readFileSync(logFile)).records[0].content === text, 'first new copy');
  const after = fs.readFileSync(logFile, 'utf8');
  assert.equal(JSON.parse(after).records[1].id, records[0].id);
  await pause(5700);
  assert.equal(fs.readFileSync(logFile, 'utf8') === after, true, 'polling rewrote a just-captured native record');
  if (!watch) {
    console.log('CLIPBOARD_FALLBACK_OK 500/500 unchanged at startup, first change saved once');
    return;
  }
  watch.stdout.write('503\ttext\t0\n');
  await until(() => JSON.parse(fs.readFileSync(logFile)).records[0].clipboardDigest.endsWith(':seq:503'), 'intentional repeat copy');
  const repeated = JSON.parse(fs.readFileSync(logFile));
  assert.equal(repeated.records[0].id, JSON.parse(after).records[0].id);
  assert.equal(repeated.records.filter(x => x.content === text).length, 1);
  console.log('CLIPBOARD_BOOT_OK', mode, '500/500 unchanged at startup, new copy saved once, no timestamp churn, deliberate re-copy recognized');
}
function done(code) {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('xuannian-clipboard-boot-')) {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 2 }); } catch {}
  }
  app.exit(code);
}
run().then(() => done(0), error => {
  console.error(error);
  const runtime = path.join(dataDir, 'xuannian-runtime.log');
  if (fs.existsSync(runtime)) console.error(fs.readFileSync(runtime, 'utf8').split(/\r?\n/).filter(line => /clipboard helper|uncaught|unhandled|fallback clipboard/i.test(line)).slice(-10));
  done(1);
});
setTimeout(() => done(2), 60000).unref();
