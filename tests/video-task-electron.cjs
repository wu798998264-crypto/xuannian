'use strict';
// Exercise real transfers, verification and the production task drawer with a
// synthetic MP4. Only the server and isolated host integrations are test fixtures.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {spawnSync}=require('node:child_process'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url'),crypto=require('node:crypto');
const root=process.env.XUANNIAN_TEST_BUNDLE||path.resolve(__dirname,'..');
const capture=process.env.XUANNIAN_VIDEO_TASK_SCREENSHOTS;
const binary=name=>path.join(root.endsWith('.asar')?path.dirname(root):path.join(root,'build','media-resources'),'ffmpeg',name+(process.platform==='win32'?'.exe':''));
if(!process.versions.electron){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'xn-live-task-'));
  try{
    const make=spawnSync(binary('ffmpeg'),['-v','error','-f','lavfi','-i','testsrc2=size=960x540:rate=25','-f','lavfi','-i','sine=frequency=310:sample_rate=44100','-t','6','-c:v','libx264','-preset','ultrafast','-crf','20','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',path.join(tmp,'fixture.mp4')],
      {encoding:'utf8',windowsHide:true,timeout:60000});
    assert.equal(make.status,0,make.stderr||make.error?.message);
    const proc=spawnSync(require('electron'),[__filename],{env:{...process.env,XUANNIAN_VIDEO_TASK_TEMP:tmp,XUANNIAN_VIDEO_TEST_ROOT:root,SHENSI_FFMPEG_PATH:binary('ffmpeg'),SHENSI_FFPROBE_PATH:binary('ffprobe')},stdio:'inherit',windowsHide:true,timeout:165000});
    if(proc.error)throw proc.error;
    process.exitCode=proc.status??1;
  }finally{
    if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('xn-live-task-'))fs.rmSync(tmp,{force:true,recursive:true,maxRetries:10,retryDelay:100});
  }
  return;
}
const {app,BaseWindow,session,clipboard,Notification}=require('electron');
const temp=process.env.XUANNIAN_VIDEO_TASK_TEMP;
assert(temp&&path.basename(temp).startsWith('xn-live-task-'));
const sample=fs.readFileSync(path.join(temp,'fixture.mp4'));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const events=[],requests=[],errors=[];
const server=http.createServer((req,res)=>{
  const url=decodeURIComponent(req.url);
  const range=/^bytes=0-(\d+)$/.exec(req.headers.range||'');
  const item={url,range:!!range,sent:0};
  requests.push(item);
  res.setHeader('Content-Type','video/mp4');
  if(range&&!url.includes('ignore')){
    const n=Math.min(sample.length,Number(range[1])+1);
    res.writeHead(206,{'Content-Range':'bytes 0-'+(n-1)+'/'+sample.length,'Content-Length':n});
    item.sent=n;
    if(url.includes('slow-frame'))setTimeout(()=>res.end(sample.subarray(0,n)),850);
    else res.end(sample.subarray(0,n));
    return;
  }
  if(!url.includes('unknown'))res.setHeader('Content-Length',sample.length);
  res.writeHead(200);res.flushHeaders();
  if(!range&&(url.includes('broken')||(url.includes('retry-once')&&requests.filter(r=>!r.range&&r.url===url).length===1))){
    res.write(sample.subarray(0,65536));setTimeout(()=>res.destroy(),150);return;
  }
  const step=Math.ceil(sample.length/(url.includes('fast')?4:58));
  const timer=setInterval(()=>{
    if(res.destroyed){clearInterval(timer);return;}
    const end=Math.min(sample.length,item.sent+step);
    res.write(sample.subarray(item.sent,end));item.sent=end;
    if(end===sample.length){clearInterval(timer);res.end();}
  },url.includes('fast')?10:44);
  res.once('close',()=>clearInterval(timer));
});
app.setName('XuanNianVideoTransferProbe');app.setAppPath(root);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
require('./isolate-media-probe')(temp,root);
clipboard.write=clipboard.writeText=clipboard.clear=()=>{};
Notification.isSupported=()=>false;
const windows=require(path.join(root,'src/application-window'));
const make=windows.createApplicationWindow;
windows.createApplicationWindow=opts=>make({...opts,show:false,opacity:0,focusable:false,skipTaskbar:true,webPreferences:{...opts.webPreferences,backgroundThrottling:false}});
app.on('browser-window-created',(_,w)=>{
  w.setOpacity(0);w.setIgnoreMouseEvents(true);w.setFocusable(false);w.setSkipTaskbar(true);
  w.webContents.on('preload-error',(_e,_p,err)=>errors.push(err.message));
  w.webContents.on('render-process-gone',(_e,info)=>errors.push(info.reason));
});
const hooks=require(path.join(root,'src/yunx-hooks.cjs'));
const install=hooks.install;
hooks.install=options=>install({...options,parserModule:pathToFileURL(path.join(__dirname,'video-task-parser.mjs')).href,
  progress:p=>{events.push({...p});options.progress(p);},
  completed:t=>{events.push({...t,status:'completed'});return options.completed(t);}});
app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})));
app.setPath('temp',temp);
const storeModule=require.resolve(path.join(root,'src/main/store'));
const createStore=require(storeModule);
let store;
require.cache[storeModule].exports=services=>(store=createStore(services));
require(path.join(root,'src/main'));
let win;
async function until(read,key,timeout=14000){
  const start=Date.now();
  while(Date.now()-start<timeout){const v=await read();if(v)return v;await wait(32);}
  const stage=win&&await ui(()=>document.querySelector('[data-yunx-status]')?.textContent).catch(()=>'');
  throw Error('Timed out at '+key+' '+JSON.stringify({stage,errors,requests:requests.slice(-3),events:events.slice(-3)}));
}
const ui=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
const click=s=>ui(sel=>document.querySelector(sel).click(),s);
async function checkPublication(){
  const {publishVideoFile}=require(path.join(root,'src/yunx-download.cjs'));
  const folder=path.join(temp,'save-check');
  fs.mkdirSync(folder);
  const name='同名视频.mp4',existing=path.join(folder,name);
  fs.writeFileSync(existing,'keep');
  const source={name,path:path.join(temp,'fixture.mp4'),size:sample.length,sha256:sha(sample)};
  const save=(out=source,controller=new AbortController(),onProgress=()=>{})=>
    publishVideoFile(out,folder,{signal:controller.signal,onProgress});
  const [one,two]=await Promise.all([save(),save()]);
  assert.notEqual(one.path,two.path);
  assert.equal(fs.readFileSync(existing,'utf8'),'keep');
  for(const file of [one,two])assert.equal(sha(fs.readFileSync(file.path)),source.sha256);
  assert.deepEqual([one.name,two.name].sort(),['(1) '+name,'(2) '+name]);
  if(process.platform==='win32'){
    const nativeDir=root.endsWith('.asar')?path.dirname(root):path.join(root,'src');
    const hasMove=fs.existsSync(path.join(nativeDir,'native','XuanNianMediaMove.exe'));
    if(root.endsWith('.asar'))assert(hasMove,'Windows installer must include the rename helper');
    const ops=require('node:fs/promises'),link=ops.link,copy=ops.copyFile;
    let renamed;
    try{
      ops.link=async()=>assert.fail('A hard link would leave a stale Everything entry');
      if(hasMove)ops.copyFile=async()=>assert.fail('The native helper must move without copying twice');
      renamed=await save({...source,name:'临时 🎞️ & 影片 (样例).mp4'});
      assert.equal(sha(fs.readFileSync(renamed.path)),source.sha256);
      await assert.rejects(save({...source,name:'bad:stream.mp4'}),/文件名/);
    }finally{
      ops.link=link;ops.copyFile=copy;
    }
    fs.unlinkSync(renamed.path);
    console.log('WINDOWS_PUBLISH_OK',hasMove?'exclusive rename':'exclusive copy fallback');
  }
  await assert.rejects(save({...source,sha256:'0'.repeat(64)}),/校验失败/);
  await assert.rejects(save({...source,size:source.size-1}),/大小发生变化/);
  const stop=new AbortController();
  await assert.rejects(save(source,stop,n=>{if(n>0)stop.abort();}),{name:'AbortError'});
  assert.deepEqual(fs.readdirSync(folder).sort(),[name,one.name,two.name].sort());
  console.log('PUBLISH_OK concurrent names kept, cancelled and corrupt copies discarded');
}
async function shot(name,selector){
  if(!capture)return;
  await wait(45);
  const region=await ui(sel=>{const r=document.querySelector(sel).getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height)}},selector);
  const img=await win.webContents.capturePage(region);assert(!img.isEmpty());
  fs.mkdirSync(capture,{recursive:true});fs.writeFileSync(path.join(capture,name+'.png'),img.toPNG());
}
async function run(){
  await app.whenReady();
  await checkPublication();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  win=await until(()=>BaseWindow.getAllWindows().find(w=>w.webContents?.getURL().endsWith('/index.html')&&!w.webContents.isLoading()),'index');
  await until(()=>ui(()=>typeof state==='object'&&!!state.settings.theme),'renderer');
  win.setSize(1180,780);if(capture)win.showInactive();
  await ui(async()=>{
    localStorage.setItem('xuannian.onboarding.first-run.v1','seen');
    localStorage.setItem('xuannian.quick-guide.v4','seen');
    closeModal();hidePageCoach();await switchView('media',{skipCoach:true});setMediaKind('video',{showPortal:true});
  });
  const parse=async(name,stayBusy=false)=>{
    await ui(async url=>{setMediaTasksExpanded(false);document.querySelector('#mediaVideoInput').value=url;await parseMediaVideo();},'http://127.0.0.1:'+server.address().port+'/'+name+'.mp4');
    await until(()=>ui(()=>!!document.querySelector('.yunx-play-preview')&&!document.querySelector('[data-yunx-download]').disabled),'play surface');
    if(!stayBusy)await until(()=>ui(()=>document.querySelector('.yunx-panel progress').hidden),'poster ready');
  };
  const task=()=>ui(()=>{
    const row=document.querySelector('#mediaDownloadTaskList [data-download-task-id]');
    const track=row?.querySelector('[role=progressbar]');
    const p=document.querySelector('.yunx-panel progress');
    return {title:row?.querySelector('.media-download-task-name')?.textContent,detail:row?.querySelector('.media-download-task-status')?.textContent,
      percent:track?.getAttribute('aria-valuenow'),indeterminate:track?.classList.contains('indeterminate'),
      count:document.querySelector('#mediaDownloadCount').textContent,
      value:p.hasAttribute('value')?p.value:null,max:p.max,native:document.querySelector('[data-yunx-status]').textContent,
      pause:!!row?.querySelector('[data-download-task-pause]'),rows:state.media.downloadTasks.length};
  });
  const finished=async(start,expected='completed')=>{
    await until(()=>events.slice(start).some(e=>e.status===expected),expected,25000);
    const latest=events.slice(start);
    const id=latest[0].id;
    assert(latest.every(e=>e.id===id));assert.equal(latest.filter(t=>t.status===expected).length,1);
    assert.equal(latest[0].status,'preparing');
    await until(()=>ui((id,status)=>state.media.downloadTasks.find(t=>t.id===id)?.status===status,id,expected),'event applied');
    if(expected==='cancelled'){
      await until(()=>ui(()=>document.querySelector('[data-yunx-actions]').hidden&&!document.querySelector('[data-yunx-retry]').hidden),'cancelled and ready to retry');
    }else await until(()=>ui(()=>!document.querySelector('[data-yunx-download]').disabled),'ready for next action');
    const last=latest.at(-1);assert.equal(last.status,expected);
    if(expected==='completed'){
      assert(last.path.startsWith(temp));assert.equal(fs.statSync(last.path).size,last.size);
      if(last.kind==='video')assert.equal(sha(fs.readFileSync(last.path)),sha(sample));
    }
    return latest;
  };
  await ui(async url=>{
    const input=document.querySelector('#mediaVideoInput');
    window.probeCalls={inspect:0,parse:0,stop:0};
    for(const [key,name] of [['inspect','yunxInspect'],['parse','yunxParse'],['stop','yunxStop']]){
      const old=api[name];
      api[name]=async body=>{
        window.probeCalls[key]++;
        const value=await old(body);
        if(key==='parse'&&window.probeCalls.parse===1)await new Promise(r=>setTimeout(r,160));
        return value;
      };
    }
    input.value=url;
    input.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste',bubbles:true}));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  },'http://127.0.0.1:'+server.address().port+'/山川行旅.mp4');
  const navigate=()=>ui(async()=>{
    await switchView('clipboard',{skipCoach:true});
    await switchView('media',{skipCoach:true});
    setMediaKind('video',{showPortal:true});
  });
  await until(()=>ui(()=>window.probeCalls.parse===1),'one parse started');
  await navigate();
  await until(()=>ui(()=>!!document.querySelector('.yunx-play-preview img')?.naturalWidth&&document.querySelector('.yunx-panel progress').hidden),'one poster');
  await navigate();
  assert.deepEqual(await ui(()=>window.probeCalls),{inspect:1,parse:1,stop:0});
  console.log('PARSE_REENTRY_OK duplicate Enter and returning to media kept a single live request');
  assert.equal(requests.filter(r=>!r.range).length,0);assert.equal(events.length,0);
  const sampled=requests.reduce((n,r)=>n+r.sent,0);
  assert(sampled<=512*1024+1&&sampled<sample.length/2);
  assert(await ui(()=>!!document.querySelector('.yunx-play-preview img')?.naturalWidth),'poster failed');
  console.log('POSTER_OK',sampled,'of',sample.length,'no full requests or new library files');
  await shot('preview','#mediaView');
  await click('[data-yunx-download]');await click('#mediaDownloadToggle');
  await until(async()=>{const t=await task();return Number(t.percent)>15&&Number(t.percent)<75;},'visible real progress');
  const mid=await task();
  assert.equal(mid.rows,1);assert.equal(mid.pause,false);assert.equal(mid.max,sample.length);assert(mid.value>0&&mid.value<sample.length);
  assert.match(mid.count,/^\d+%$/);assert.match(mid.detail,/正在下载.+\//);
  await shot('ongoing','#mediaView');await shot('drawer','#mediaDownloadPopover');
  await click('#mediaDownloadClose');await shot('page','#mediaView');
  await navigate();
  assert.deepEqual(await ui(()=>window.probeCalls),{inspect:1,parse:1,stop:0},'navigating must not cancel a transfer');
  const first=await finished(0);
  assert(first.some(e=>e.phase==='verifying')&&first.some(e=>e.phase==='finalizing'));
  const bytes=first.filter(e=>e.phase==='transfer').map(e=>e.receivedBytes);
  assert(bytes.length>6&&bytes.every((n,i)=>!i||n>=bytes[i-1]));
  assert(first.slice(0,-1).every(e=>e.percent!==100));
  assert.equal(requests.filter(r=>!r.range).length,1);
  console.log('KNOWN_TRANSFER_OK',JSON.stringify(mid),bytes.length,'updates and exact decoded output');
  let start=events.length;
  await click('[data-yunx-favorite]');
  const saved=await finished(start);
  assert(saved.at(-1).fromCache&&saved.at(-1).favorite);assert(saved.some(e=>e.phase==='saving'));
  assert.equal(requests.filter(r=>!r.range).length,1);
  console.log('CACHE_SAVE_OK no duplicate HTTP transfer');
  await parse('unknown-ignore');
  start=events.length;
  await click('[data-yunx-download]');await click('#mediaDownloadToggle');
  await until(async()=>{const t=await task();return t.indeterminate&&/KB|MB/.test(t.detail);},'unknown size');
  const unknown=await task();assert.equal(unknown.percent,null);assert.equal(unknown.value,null);assert(!unknown.native.includes('%'));
  await shot('unknown','#mediaDownloadPopover');
  await finished(start);
  console.log('UNKNOWN_LENGTH_OK',JSON.stringify(unknown));
  await parse('broken');
  start=events.length;
  await click('[data-yunx-download]');const broken=await finished(start,'error');assert(!broken.some(e=>e.status==='completed'));
  assert(await ui(()=>!document.querySelector('[data-yunx-retry]').hidden));
  const parsedBefore=await ui(()=>window.probeCalls.parse);
  await click('[data-yunx-retry]');
  await until(()=>ui(n=>window.probeCalls.parse===n+1&&!!document.querySelector('.yunx-play-preview'),parsedBefore),'refresh failed transfer URL');
  await parse('cancel');
  start=events.length;
  await click('[data-yunx-download]');await until(()=>events.slice(start).some(e=>e.receivedBytes>0),'started');
  await click('[data-yunx-stop]');await finished(start,'cancelled');
  console.log('FAILED_AND_CANCELLED_OK no completed event');
  await parse('fast-retry-once');
  start=events.length;
  await click('[data-yunx-download]');
  const recovered=await finished(start);
  assert(recovered.some(e=>e.phase==='reconnecting'));
  assert.equal(requests.filter(r=>r.url==='/fast-retry-once.mp4'&&!r.range).length,2);
  console.log('RECOVERED_OK one reset, one task, complete output');
  await parse('fast-slow-frame',true);
  start=events.length;
  await click('[data-yunx-download]');await finished(start);
  await wait(950);
  assert(await ui(()=>!!document.querySelector('[data-yunx-preview] video')&&document.querySelector('[data-yunx-status]').textContent.startsWith('已下载')));
  console.log('IMMEDIATE_CLICK_OK stale poster did not replace the saved video');
  await parse('fast-audio');
  await ui(()=>{document.querySelector('[data-yunx-output]').value='audio'});
  start=events.length;await click('[data-yunx-download]');
  const audio=await finished(start);assert.equal(audio.at(-1).kind,'audio');assert(audio.some(t=>t.phase==='converting'));
  // A real quit request can be declined if the durable save fails. The same
  // renderer and parser must still work after the error dialog is dismissed.
  const dialog=require('electron').dialog;
  const before=dialog.showErrorBox,flush=store.flushDataWrites,pending=store.dataWriter.hasPending;
  let rejected=false;
  try{
    dialog.showErrorBox=title=>{rejected=title==='玄念暂未退出';};
    store.dataWriter.hasPending=()=>true;
    store.flushDataWrites=async()=>{throw Error('synthetic write failure');};
    app.quit();
    await until(()=>rejected,'blocked quit');
  }finally{
    store.dataWriter.hasPending=pending;
    store.flushDataWrites=flush;
    dialog.showErrorBox=before;
  }
  assert(!win.isDestroyed());
  console.log('CANCELLED_QUIT_OK same renderer alive after a rejected save');
  await parse('fast-play');
  start=events.length;
  await click('.yunx-play-preview');
  await until(()=>ui(()=>!!document.querySelector('[data-yunx-preview] video')&&!document.querySelector('[data-yunx-download]').disabled),'explicit playback');
  assert.equal(events.length,start,'preview must never be recorded as a download');
  assert.equal(requests.filter(t=>t.url==='/fast-play.mp4'&&!t.range).length,1);
  await click('[data-yunx-download]');
  const fromPreview=await finished(start);
  const previewUrl=await ui(()=>document.querySelector('[data-yunx-preview] video').src);
  const previewFile=require('node:url').fileURLToPath(previewUrl);
  assert(previewFile.startsWith(temp+path.sep));
  const originalFile=path.join(path.dirname(previewFile),'source.bin');
  if(fs.existsSync(originalFile)&&process.platform==='win32'){
    assert.equal(fs.statSync(originalFile,{bigint:true}).ino,fs.statSync(previewFile,{bigint:true}).ino);
  }
  await until(()=>ui(()=>document.querySelector('[data-yunx-preview] video')?.videoWidth>0),'playable preview metadata');
  await ui(()=>{window.retiredVideo=document.querySelector('[data-yunx-preview] video');});

  assert.equal(requests.filter(t=>t.url==='/fast-play.mp4'&&!t.range).length,1);
  assert(fromPreview.at(-1).fromCache&&fromPreview.some(t=>t.phase==='saving'&&t.receivedBytes>0));
  await click('#mediaClearVideoInput');
  await until(()=>ui(()=>!window.retiredVideo.isConnected&&!window.retiredVideo.hasAttribute('src')),'released old player');
  await until(()=>!fs.readdirSync(temp).some(name=>name.startsWith('xuannian-video-')),'released private workspaces');
  assert(!fs.existsSync(previewFile));
  assert(fs.existsSync(fromPreview.at(-1).path));
  console.log('PREVIEW_STORAGE_OK released player, private folders and source aliases, preserved all published files');
  const history=JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'xuannian-media-download-history.json'),'utf8'));
  assert.equal(history.items.length,7);assert(history.items.every(t=>t.status==='completed'&&fs.existsSync(t.path)));
  assert.deepEqual(errors,[]);
  console.log('VIDEO_TASK_OK 7 completed records, explicit playback, separate audio, no phantom history or incomplete files');
}
function done(code){server.closeAllConnections();server.close();app.exit(code);}
run().then(()=>done(0),e=>{console.error(e);done(1)});
setTimeout(()=>done(2),125000).unref();
