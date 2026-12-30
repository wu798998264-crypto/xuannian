// Real production renderer/preload/main with a private profile and no network.
// --drop adds a local OS file-drop receiver. It never posts or sends a message.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { app, BaseWindow, WebContentsView, session, shell } = require('electron');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-filedrop-'));
const root = process.env.XUANNIAN_TEST_BUNDLE || path.join(__dirname, '..');
const drop = process.argv.includes('--drop');
const systemOpen = process.argv.includes('--system-open');
app.setName('XuanNianDownloadProbe');
require('./isolate-media-probe')(dir, root);
app.setAppPath(root);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await pause(50);
  }
  throw Error('Timeout ' + label);
}
const wav = Buffer.alloc(8044, 128);
wav.write('RIFF'); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32);
wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40);
const audio = path.join(app.getPath('downloads'), '玄念 拖拽验证.wav');
const image = path.join(app.getPath('downloads'), '图片验证.png');
fs.writeFileSync(audio, wav);
fs.copyFileSync(path.join(root, 'src/xuannian-logo-256.png'), image);
const other = path.join(app.getPath('downloads'), '其他应用.mp4');
fs.writeFileSync(other, 'not a download');
const { createMediaDownloads } = require(path.join(root, 'src/media-downloads'));
const store = createMediaDownloads(path.join(app.getPath('userData'), 'xuannian-media-download-history.json'));
for (const [i, target] of [image, audio].entries()) {
  store.record({ id: 'probe-' + i, path: target, name: path.basename(target), status: 'completed', location: 'downloads',
    updatedAt: Date.now() + i, receivedBytes: fs.statSync(target).size });
}
const openRequests = [];
const launch = shell.openPath.bind(shell);
shell.openPath = async file => {
  assert.equal(file, audio);
  openRequests.push(file);
  return systemOpen ? launch(file) : '';
};
const child = require('node:child_process');
const originalSpawn = child.spawn;
child.spawn = (binary, args, ...rest) => {
  if (path.basename(binary) !== 'XuanNianClipboardHelper.exe' || !['hotkeys', 'watch'].includes(args[0])) return originalSpawn(binary, args, ...rest);
  const stub = new (require('node:events').EventEmitter)();
  stub.stdout = new (require('node:stream').PassThrough)();
  stub.kill = () => { stub.stdout.end(); stub.killed = true; };
  return stub;
};
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true })));
// Observe the image used to create the real tray, independently of the window icon.
let trayImage;
if (process.platform === 'win32') {
  const platform = require(path.join(root, 'src/main/platform'));
  const load = platform.trayIconImage;
  platform.trayIconImage = () => (trayImage = load());
}
require(path.join(root, 'src/main'));
async function run() {
  await app.whenReady();
  const win = await until(() => BaseWindow.getAllWindows().find(w => w.webContents?.getURL().endsWith('/index.html') && !w.webContents.isLoading()), 'main');
  const evaluate = script => win.webContents.executeJavaScript(script, true);
  await evaluate("localStorage.setItem('xuannian.onboarding.first-run.v1','seen');localStorage.setItem('xuannian.quick-guide.v4','seen')");
  await until(() => evaluate('state.media.downloadTasks.length===2'), 'seed');
  await evaluate("closeModal();document.querySelector('#windowMinBtn').click()");
  await until(() => win.isMinimized(), 'taskbar minimize');
  win.restore();
  await until(() => win.isVisible() && !win.isMinimized(), 'restore');
  await evaluate("document.querySelector('#windowCloseBtn').click()");
  await until(() => !win.isVisible() && !win.isMinimized(), 'tray close');
  if (process.platform === 'win32') {
    assert(trayImage && !trayImage.isEmpty(), 'missing Windows notification icon');
    const iconFolder = root.endsWith('.asar') ? path.join(path.dirname(root), 'icons') : path.join(root, 'src');
    const trayPath = path.join(iconFolder, 'xuannian-tray-win.ico');
    const expected = require('electron').nativeImage.createFromPath(trayPath);
    assert(!expected.isEmpty() && trayImage.toBitmap().equals(expected.toBitmap()), 'wrong Windows tray artwork');
    for (const width of [16, 20, 24, 28, 32, 40, 48]) {
      const pixels = trayImage.resize({ width, height: width }).toBitmap({ scaleFactor: 1 });
      let dark = 0, light = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 144) continue;
        if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 105) dark++;
        if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 165) light++;
      }
      assert(dark > pixels.length / 4 * .28 && light > pixels.length / 4 * .06,
        'tray icon must keep dark and light details at ' + width + 'px');
    }
    console.log('TRAY_CONTRAST_OK 16-48px');
  }
  app.emit('second-instance', {}, [], dir);
  await until(() => win.isVisible() && !win.isMinimized(), 'tray reopen');
  const list = await evaluate(`(async()=>{
    await switchView('media',{skipCoach:true}); setMediaTab('downloads');
    await refreshMediaLibrary({force:true});
    return filteredMediaItems('downloads').map(item=>item.name);
  })()`);
  assert.deepEqual(list, [path.basename(audio), path.basename(image)]);
  assert.equal(await evaluate("api.deleteLocalMedia(" + JSON.stringify(other) + ",'downloads').then(result=>result.ok)"), false);
  assert(fs.existsSync(other));
  await evaluate("document.querySelector('#mediaDownloadsList [data-media-action=open]').click()");
  await until(() => openRequests.length === 1, 'system file opener');
  if (systemOpen) {
    await pause(1500);
    assert(!await evaluate("document.body.innerText.includes('无法打开文件')"));
  }
  console.log('WINDOW_AND_OPEN_OK', JSON.stringify({ minimized: true, closedToTray: true, restored: true, systemOpen, items: list.length }));
  if (drop) {
    win.setContentSize(970, 640);
    win.center();
    win.setTitle('玄念 · 文件拖放验证');
    const receiver = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    win.contentView.addChildView(receiver);
    receiver.setBounds({ x: 92, y: 425, width: 335, height: 138 });
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#f0f8ff;font:16px "Microsoft YaHei";display:grid;place-content:center;text-align:center;color:#1b507b;border:2px dashed #8ab5da;border-radius:12px;height:calc(100vh - 4px)}small{margin-top:8px}</style>本地对话框 · 拖到这里<small>只校验文件，不发送</small><script>
        window.received=[];
        ondragover=event=>{event.preventDefault();event.dataTransfer.dropEffect='copy'};
        ondrop=async event=>{
          event.preventDefault();
          const f=event.dataTransfer.files[0];
          if(!f)return;
          const bytes=new Uint8Array(await f.arrayBuffer());
          received.push([f.name,bytes.length,String.fromCharCode(...bytes.slice(0,4)),event.dataTransfer.types.includes('Files')]);
          document.querySelector('small').innerText='已接收 '+received.length+' 次 · '+f.name;
        };
      </script>`;
    await receiver.webContents.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(html));
    win.show(); win.focus();
    for (const count of [1, 2]) {
      if (count === 2) await evaluate('setMediaTasksExpanded(true)');
      console.log('DROP_READY', count);
      const received = await until(async () => {
        const entries = await receiver.webContents.executeJavaScript('received');
        return entries.length >= count && entries[count - 1];
      }, 'native file drop ' + count, 240000);
      const expected = received[0] === path.basename(image)
        ? [path.basename(image), fs.statSync(image).size, String.fromCharCode(137) + 'PNG']
        : [path.basename(audio), wav.length, 'RIFF'];
      assert.deepEqual(received.slice(0, 3), expected);
      console.log('REAL_FILE_DROP_OK', count, JSON.stringify(received));
    }
  }
  await evaluate("setMediaTasksExpanded(false);api.clearMediaDownloadHistory()");
  assert.equal(await evaluate("api.getMediaConfig().then(result=>result.downloadHistory.length)"), 0);
  assert.equal(await evaluate("api.listLocalMedia({force:true}).then(result=>result.items.length)"), 2);
  fs.renameSync(audio, path.join(dir, 'original.wav'));
  fs.writeFileSync(audio, wav);
  assert.equal(await evaluate("api.openPath(" + JSON.stringify(audio) + ",'probe-1')"), false);
  assert.equal(await evaluate("api.listLocalMedia({force:true}).then(result=>result.items.length)"), 1);
  assert.equal(openRequests.length, 1);
  console.log('DOWNLOAD_NATIVE_OK');
}
function done(code) {
  if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('xuannian-filedrop-')) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); } catch {}
  }
  app.exit(code);
}
run().then(() => done(0), error => { console.error(error); done(1); });
setTimeout(() => done(2), drop ? 540000 : 60000).unref();
