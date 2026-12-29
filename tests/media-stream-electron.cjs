'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
const { createMediaDownloadControl } = require(path.join(bundle, 'src/media-download-control'));
const createTransfer = require(path.join(bundle, 'src/main/media-transfer'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-transfer-'));
app.setPath('userData', root);
const samples = Buffer.alloc(131072, 0xa7);
samples.write('synthetic-transfer');
const requests = [];
const server = http.createServer((req, res) => {
  requests.push({ path: req.url, agent: req.headers['user-agent'], referer: req.headers.referer });
  if (req.url === '/start') return res.end('ok');
  if (req.url === '/redirect.mp4') return res.writeHead(302, { Location: '/ok.mp4' }).end();
  if (req.url === '/loop.mp4') return res.writeHead(302, { Location: req.url }).end();
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Disposition', 'attachment; filename="record.mp4"');
  if (req.url === '/partial.mp4') {
    res.writeHead(206, { 'Content-Range': 'bytes 256-511/1024', 'Content-Length': 256 });
    return res.end(samples.subarray(0,256));
  }
  if (req.url === '/html.mp4') {
    res.write('<');
    return setTimeout(() => res.end('html><body>not a movie</body></html>'), 25);
  }
  if (req.url === '/short.mp4') {
    res.writeHead(200, { 'Content-Length': 1048576 });
    res.write(samples);
    return setTimeout(() => res.destroy(), 30);
  }
  if (req.url !== '/unknown.mp4') res.setHeader('Content-Length', samples.length);
  res.write(samples.subarray(0,1024));
  setTimeout(() => res.end(samples.subarray(1024)), req.url === '/slow.mp4' ? 250 : 10);
});

async function run(){
  await app.whenReady();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'xn-media-transfer-test' } });
  const web = win.webContents;
  const tasks = [], recorded = [], pending = new Map();
  const services = {
    downloads: {
      sanitizeDownloadFilename: name => path.basename(name), uniqueMediaDownloadPath: (dir, name) => path.join(dir,name),
      mediaDirectories: () => ({ downloadPath: root, favoritePath: path.join(root, 'favorites') }),
      activeMediaDownloadItems: pending, dismissedMediaDownloadTaskIds: new Set(),
      claimMediaPortalTaskId: () => 'local-' + tasks.length,
      notifyMediaDownloadProgress: task => tasks.push(task), rememberCompletedMediaDownload: task => recorded.push(task),
      notifyMediaDownloadsChanged() {}, showMediaDownloadNotification() {},
    },
    provider: { markMediaPortalDownloadStarted() {} },
    browser: { cancelMediaPortalIdleDestroy() {}, scheduleMediaPortalIdleDestroy() {} },
  };
  const transfer = createTransfer(services);
  const send = (name, file, options = {}, sender = web) =>
    transfer.streamMediaPortalUrlToFile(sender, base + '/' + name + '.mp4', path.join(root,file), options);
  const noParts = () => assert.deepEqual(fs.readdirSync(root, { recursive:true }).filter(name => name.endsWith('.part')), []);
  try {
    await win.loadURL(base + '/start');
    const events = [];
    const hello = await send('unknown', '第一份.mp4', {
      onStarted: d => events.push(d.totalBytes), onProgress: d => events.push(d.receivedBytes),
    });
    assert.equal(events[0],0);
    assert.equal(events.at(-1),samples.length);
    assert.deepEqual(fs.readFileSync(hello.path),samples);
    const retry = { session: { fetch: async () => { throw Error('simulated offline Chromium'); } }, getUserAgent: () => 'synthetic-test' };
    const referer = base + '/page';
    const second = await send('redirect', '第一份.mp4', { referer }, retry);
    assert.equal(path.basename(second.path), '第一份 (2).mp4');
    assert.deepEqual(fs.readFileSync(second.path),samples);
    assert.deepEqual(requests.at(-1), { path:'/ok.mp4', agent:'synthetic-test', referer });
    await assert.rejects(send('loop','loop.mp4',{},retry), /too many/);
    for (const route of ['html','partial','short']) {
      await assert.rejects(send(route,route+'.mp4'));
      assert(!fs.existsSync(path.join(root,route+'.mp4')));
    }
    await assert.rejects(send('ok','limit.mp4',{maxBytes:500}), {code:'MEDIA_PREVIEW_TOO_LARGE'});
    await assert.rejects(send('unknown','limit.mp4',{maxBytes:500}), {code:'MEDIA_PREVIEW_TOO_LARGE'});
    for(const sender of [web,retry]){
      const control = createMediaDownloadControl();
      const file = path.join(root,'已存在.mp4');
      fs.writeFileSync(file,'other application');
      const result = send('slow', path.basename(file), { control, onStarted: () => control.cancel() }, sender);
      await assert.rejects(result,{code:'MEDIA_DOWNLOAD_CANCELLED'});
      assert.equal(fs.readFileSync(file,'utf8'),'other application');
      const paused = createMediaDownloadControl();
      let resumed=false;
      const moved = await send('slow','恢复.mp4',{
        control: paused, onStarted: () => {
          paused.pause();
          setTimeout(()=>{resumed=true;paused.resume();},350);
        },
      },sender);
      assert(resumed);
      assert.deepEqual(fs.readFileSync(moved.path),samples);
    }
    noParts();

    // Drive Chromium's native DownloadItem end to end, racing another writer.
    transfer.configureMediaDownloadSession(web.session);
    async function native(url, action) {
      const begin=tasks.length;
      const event = once(web.session, 'will-download');
      web.downloadURL(base + '/' + url + '.mp4');
      const [, item] = await event;
      const stage = item.getSavePath();
      assert.match(path.basename(stage),/^\.xuannian-[0-9a-f-]{36}\.part$/);
      assert.equal(tasks[begin].status,'downloading');
      if(action) await action(tasks[begin]);
      for(let i=0;i<500 && pending.size;i++) await delay(20);
      assert.equal(pending.size,0,'native download did not finish');
      assert.equal(transfer.activeMediaPortalDownloads,0);
      assert(!fs.existsSync(stage));
      return tasks.slice(begin);
    }
    const done = await native('slow', task => fs.writeFileSync(task.path,'keep'));
    assert.equal(done.at(-1).status,'completed');
    assert.equal(done.at(-1).name,'record (2).mp4');
    assert.equal(fs.readFileSync(done[0].path,'utf8'),'keep');
    assert.deepEqual(fs.readFileSync(done.at(-1).path),samples);
    assert.equal(recorded.length,1);
    const invalid = await native('html');
    assert.equal(invalid.at(-1).status,'error');
    const cancelled = await native('slow', task => pending.get(task.id).cancel());
    assert.equal(cancelled.at(-1).status,'cancelled');
    assert.equal(recorded.length,1);
    assert.equal(fs.readFileSync(done[0].path,'utf8'),'keep');
    const preview=transfer.mediaPreviewCachePath('fixture');
    fs.mkdirSync(path.dirname(preview),{recursive:true});
    fs.writeFileSync(preview+'.part','incomplete');
    assert.equal(transfer.findMediaPreviewCache('fixture'),null);
    fs.unlinkSync(preview+'.part');
    fs.writeFileSync(preview,samples);
    assert.equal(transfer.findMediaPreviewCache('fixture').localPath,preview);
    noParts();
    const previous = requests.length;
    const failed = [];
    services.downloads.mediaDirectories=()=>({ downloadPath:hello.path });
    services.downloads.notifyMediaDownloadsChanged=payload=>failed.push(payload);
    services.downloads.failMediaPortalPendingTask=sender=>failed.push(transfer.mediaPortalDownloadTargets.get(sender).taskId);
    services.provider.sanitizeRemoteMediaUrl=value=>value;
    const owner={isDestroyed:()=>false,getURL:()=>base,downloadURL:()=>failed.push('retry')};
    transfer.mediaPortalDownloadTargets.set(owner,{taskId:'no-folder',kindHint:'video'});
    const denied=await transfer.startCapturedMediaPortalDownload(owner,base+'/denied.mp4');
    assert.equal(denied.terminal,true);
    assert.equal(failed.length,2);
    assert.equal(failed[0],'no-folder');
    assert.match(failed[1].message,/目录/);
    assert.equal(pending.size,0);
    assert.equal(requests.length,previous,'must not fetch after a permanent folder failure');
    console.log('TRANSFER_INTEGRITY_OK real session fetch and native DownloadItem, bounded fallback redirects, split HTML, truncated body, range, collision, cancellation, pause/resume, preview cache');
  } finally {
    win.destroy();
    server.closeAllConnections();
    server.close();
  }
}
const guard = setTimeout(()=>{console.error('Transfer timeout',requests.slice(-5));app.exit(1);},60000);
run().catch(error => { console.error(error); process.exitCode=1; }).finally(()=>{
  clearTimeout(guard);
  try { fs.rmSync(root,{recursive:true,force:true,maxRetries:3}); } catch {}
  app.exit(process.exitCode||0);
});
