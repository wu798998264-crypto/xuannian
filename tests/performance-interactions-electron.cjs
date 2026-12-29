'use strict';
// Run against either source tree or its packaged ASAR with the same Electron.
// No network, global shortcuts, personal files, real clipboard or real index.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const child=require('node:child_process');
if(!process.versions.electron){
  const tmp=fs.realpathSync.native(os.tmpdir());
  const profile=fs.mkdtempSync(path.join(tmp,'xn-interactions-'));
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  try{
    const r=child.spawnSync(require('electron'),[__filename,profile],{env,windowsHide:true,stdio:'inherit',timeout:210000});
    if(r.error)throw r.error;
    process.exitCode=r.status??1;
  }finally{
    if(path.dirname(profile)===tmp&&path.basename(profile).startsWith('xn-interactions-')){
      fs.rmSync(profile,{recursive:true,force:true,maxRetries:6,retryDelay:180});
    }
  }
  return;
}
const {app,BaseWindow,session,ipcMain,clipboard,globalShortcut}=require('electron');
const profile=process.argv[2];
assert.equal(path.dirname(profile),fs.realpathSync.native(os.tmpdir()));
assert(path.basename(profile).startsWith('xn-interactions-'));
const bundle=process.env.XUANNIAN_TEST_BUNDLE||path.resolve(__dirname,'..');
const report={version:require(path.join(bundle,'package.json')).version,platform:process.platform,
  electron:process.versions.electron,seed:{records:500,charsPerRecord:10000,favorites:1500,charsPerFavorite:2600,completed:3000},metrics:{}};
const before=process.env.XUANNIAN_PERF_BASELINE==='1';
const surface=process.env.XUANNIAN_PERF_CLIPBOARD_UI;
if(surface){
  assert.equal(process.platform,'win32');
  assert(['short','long'].includes(surface));
  report.surface=surface;
  report.seed.completed=0;
  if(surface==='short')Object.assign(report.seed,{charsPerRecord:200,favorites:40,charsPerFavorite:300});
}
app.setName('XuanNianInteractionTests');app.setAppPath(bundle);
require('./isolate-media-probe')(profile,bundle);
app.setPath('temp',profile);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const errors=[],handlers=new Map(),shortcuts=new Map();
const handle=ipcMain.handle.bind(ipcMain);
const reads={};
let holdProfile;
ipcMain.handle=(channel,fn)=>{
  handlers.set(channel,fn);
  handle(channel,(event,...args)=>{
    const key=event.sender.getURL().split('?')[0].split('/').pop()+':'+channel;
    reads[key]=(reads[key]||0)+1;
    if(key==='index.html:data:load'&&holdProfile){
      const value=fn(event,...args);
      holdProfile.started=true;
      return holdProfile.promise.then(()=>value);
    }
    return fn(event,...args);
  });
};
globalShortcut.register=(key,fn)=>{shortcuts.set(key,fn);return true;};
let text='';
clipboard.write=clipboard.writeText=clipboard.clear=()=>{};
clipboard.readText=()=>text;
clipboard.availableFormats=()=>['text/plain'];
const spawn=child.spawn;
let watch;
const exists=fs.existsSync;
// A standalone test host loads ASAR code without app.isPackaged. Simulate
// discovery of the watch helper only, never start or read the OS clipboard.
fs.existsSync=file=>/XuanNianClipboardHelper\.exe$/i.test(String(file))||exists(file);
child.spawn=(exe,args,...rest)=>{
  if(!/XuanNianClipboardHelper\.exe$/i.test(exe)||!['hotkeys','watch'].includes(args[0]))return spawn(exe,args,...rest);
  const stub=new (require('node:events').EventEmitter)();
  stub.stdout=new (require('node:stream').PassThrough)();
  stub.kill=()=>{stub.stdout.end();stub.killed=true;};
  if(args[0]==='watch')watch=stub.stdout;
  return stub;
};
const search=require(path.join(bundle,'src/file-search')).FileSearchService.prototype;
search.getStatus=async()=>({ready:true,status:'ready'});
search.search=async q=>({status:'ready',ready:true,results:Array.from({length:300},(_,i)=>({
  kind:'file',fileType:'document',name:q+i+'.txt',path:'D:/test/'+q+i+'.txt',directory:'D:/test',size:900+i,modifiedAt:1680000000000+i,
}))});
const windows=require(path.join(bundle,'src/application-window'));
const create=windows.createApplicationWindow;
windows.createApplicationWindow=options=>create({...options,show:false,opacity:0,focusable:false,skipTaskbar:true,
  webPreferences:{...options.webPreferences,backgroundThrottling:false}});
app.on('browser-window-created',(_,win)=>{
  win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setFocusable(false);win.setSkipTaskbar(true);
  win.webContents.on('preload-error',(_,p,e)=>errors.push(String(e)));
  win.webContents.on('render-process-gone',(_,i)=>errors.push(i.reason));
});
const user=app.getPath('userData');
const copy='长文配图项目草稿 Example / Design REF\n每一行包含检索用文字与中英文字母。'.repeat(300);
const row=i=>String(i).padStart(4,'0');
const now=Date.now();
const records=Array.from({length:500},(_,i)=>({id:'r'+i,type:'text',createdAt:now-i*10000,
  clipboardDigest:'text:sample-'+i,content:i+' '+copy.slice(0,report.seed.charsPerRecord)+' | 交付编号K-'+row(i)}));
// A file with a text description exercises deduplication of composite records.
records[5]={...records[5],type:'file',content:'配图备注',files:[path.join(profile,'example.txt')],clipboardDigest:'file:example'};
const notes=Array.from({length:report.seed.favorites},(_,i)=>({id:'n'+i,projectId:'cp1',order:i+1,title:'分镜 '+i,
  content:i+' '+copy.slice(0,report.seed.charsPerFavorite)+' | 归档编号Z-'+row(i),createdAt:now-i*2000,attachments:[]}));
fs.writeFileSync(path.join(user,'xuannian-data.json'),JSON.stringify({records,notes,noteProjects:[{id:'cp1',name:'工作'}],settings:{theme:'light'}}));
app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})));
const readFileSync=fs.readFileSync;
const mainFile=path.join(user,'xuannian-data.json');
let primaryReads=0;
fs.readFileSync=function(file,...args) {
  if(file===mainFile)primaryReads++;
  return readFileSync.call(this,file,...args);
};
const launchStart=performance.now();
const startupOnly = process.env.XUANNIAN_STARTUP_METRICS === '1';
const stages = {};
function mark(name) {
  stages[name] = +(performance.now() - launchStart).toFixed(1);
}
if (startupOnly) {
  app.on('browser-window-created', (_, win) => {
    const page = win.webContents;
    const prefix = 'window' + Object.keys(stages).filter(key => key.endsWith('Created')).length;
    mark(prefix + 'Created');
    for (const event of ['dom-ready', 'did-finish-load']) {
      page.once(event, () => mark(path.basename(page.getURL().split('?')[0]) + '-' + event));
    }
  });
  ipcMain.once('main:dataReady', () => mark('mainSubscribed'));
  app.whenReady().then(() => mark('runtimeReady'));
}
require(path.join(bundle,'src/main'));
if (startupOnly) mark('bootstrap');
const find=name=>BaseWindow.getAllWindows().find(w=>w.webContents?.getURL().split('?')[0].endsWith('/'+name+'.html')&&!w.webContents.isLoading());
async function until(read,label,timeout=25000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=await read();if(result)return result;await pause(12);}
  throw Error('Timed out '+label+JSON.stringify(errors));
}
const execute=w=>(fn,...args)=>w.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
function metric(name,values){
  const list=[...values].sort((a,b)=>a-b);
  assert(list.length&&list.every(x=>Number.isFinite(x)&&x>=0));
  report.metrics[name]={median:+list[Math.floor(list.length/2)].toFixed(3),p95:+list[Math.ceil(list.length*.95)-1].toFixed(3),n:list.length};
  console.log(name,JSON.stringify(report.metrics[name]));
}
// Time each notification through the real main process, IPC, preload, list
// update and layout. No real user clipboard content or synthetic paint clock.
async function verifyClipboardSurface(win,main){
  assert(watch);
  win.setSize(1180,780);
  win.showInactive();
  await main(async()=>{
    localStorage.setItem('xuannian.onboarding.first-run.v1','seen');
    localStorage.setItem('xuannian.quick-guide.v4','seen');
    closeModal();hidePageCoach();
    await switchView('clipboard',{skipCoach:true});
    const list=document.querySelector('#clipboardList');
    list.scrollTop=0;
    return list.clientHeight;
  });
  await pause(250);
  const timings=[],sent=[];
  for(let i=0;i<27;i++){
    const marker='前台复制-'+row(i)+'-';
    text=marker+copy.slice(0,surface==='short'?180:1000).trim();
    sent.unshift(text);
    await main(marker=>{
      const list=document.querySelector('#clipboardList');
      window.observedCard=new Promise((resolve,reject)=>{
        const observer=new MutationObserver(()=>{
          const first=list.querySelector('[data-record-card]');
          if(!first||first.dataset.recordCard!==state.records[0].id||!first.textContent.includes(marker))return;
          const box=first.getBoundingClientRect(),viewport=list.getBoundingClientRect();
          if(!box.height||box.top>=viewport.bottom||box.bottom<=viewport.top)return;
          clearTimeout(timer);observer.disconnect();resolve(state.records[0].id);
        });
        const timer=setTimeout(()=>{observer.disconnect();reject(Error('card never appeared '+marker));},6000);
        observer.observe(list,{childList:true,subtree:true,characterData:true});
      });
      return true;
    },marker);
    const t=performance.now();
    watch.write((4900+i)+'\ttext\t0\n');
    const id=await main(()=>window.observedCard);
    const elapsed=performance.now()-t;
    const newest=handlers.get('data:load')().records[0];
    assert.equal(newest.id,id);
    assert.equal(newest.content,text);
    if(i>=2)timings.push(elapsed);
    await pause(55);
  }
  metric('notificationToVisibleCardMs',timings);
  const journal=path.join(user,'xuannian-records.json');
  await until(()=>{
    let fd;
    try{
      fd=fs.openSync(journal,'r');
      const prefix=Buffer.alloc(8192);
      const bytes=fs.readSync(fd,prefix,0,prefix.length,0);
      return prefix.toString('utf8',0,bytes).includes(JSON.stringify(text));
    } catch {return false;}
    finally{if(fd!==undefined)fs.closeSync(fd);}
  },'foreground journal');
  const {records:stored}=JSON.parse(fs.readFileSync(journal,'utf8'));
  assert.equal(stored.length,500);
  assert.deepEqual(stored.slice(0,27).map(row=>row.content),sent);
  assert.deepEqual(await main(()=>state.records.map(row=>row.id)),stored.map(row=>row.id));
  assert.deepEqual(errors,[]);
  report.samples=timings.map(n=>+n.toFixed(3));
  report.verifiedRows=stored.length;
  if(process.env.XUANNIAN_PERF_REPORT)fs.writeFileSync(process.env.XUANNIAN_PERF_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log('CLIPBOARD_SURFACE_OK',JSON.stringify(report));
}
async function verify(){
  await app.whenReady();
  const win=await until(()=>find('index'),'main');
  const main=execute(win);
  await until(()=>main(n=>state.records?.length===500&&state.notes?.length===n&&!!document.querySelector('[data-record-card]'),notes.length),'main rows');
  report.mainReadyMs=Math.round(performance.now()-launchStart);
  fs.readFileSync=readFileSync;
  report.primaryReads=primaryReads;
  if(!before)assert.equal(primaryReads,1,'read the primary vault once during a normal startup');
  const panel=await until(()=>find('quick'),'quick');
  const quick=execute(panel);
  await until(()=>quick(n=>state.records?.length===500&&state.notes?.length===n,notes.length),'panel rows');
  report.allDataReadyMs=Math.round(performance.now()-launchStart);
  if (startupOnly) {
    const details = () => {
      const nav = performance.getEntriesByType('navigation')[0];
      const scripts = performance.getEntriesByType('resource').filter(item => item.initiatorType === 'script');
      return {
        scripts: scripts.length, parsed: nav.domInteractive, dom: nav.domContentLoadedEventEnd, loaded: nav.loadEventEnd,
        scriptSpan: scripts.length ? Math.max(...scripts.map(x => x.responseEnd)) - Math.min(...scripts.map(x => x.startTime)) : 0,
      };
    };
    const pages = { main: await main(details), quick: await quick(details) };
    assert.deepEqual(errors, []);
    console.log('STARTUP_METRICS_OK', JSON.stringify({ ...report, stages, pages }));
    return;
  }
  if(surface)return verifyClipboardSurface(win,main);
  win.hide();
  await main(()=>{localStorage.setItem('xuannian.onboarding.first-run.v1','seen');localStorage.setItem('xuannian.quick-guide.v4','seen');closeModal();hidePageCoach();});
  const captures=[];
  const capture=handlers.get('clipboard:captureNow');
  let start=performance.now();
  for(let i=0;i<27;i++){
    text='本次合成复制 '+i+' '+copy.slice(0,1000);
    const t=performance.now();
    assert(await capture(),'new text was captured');
    const elapsed=performance.now()-t;
    if(i===0)report.firstCaptureMs=+elapsed.toFixed(3);
    if(i>1)captures.push(elapsed);
  }
  report.captureBurstMs=+(performance.now()-start).toFixed(2);
  metric('clipboardCaptureMs',captures);
  const journal=path.join(user,'xuannian-records.json');
  // Observe the final atomic rename without reparsing megabytes of JSON
  // every 12 ms on the very main thread that we are trying to measure.
  const prefix=Buffer.alloc(8192);
  await until(()=>{
    let fd;
    try{
      fd=fs.openSync(journal,'r');
      const size=fs.readSync(fd,prefix,0,prefix.length,0);
      return prefix.toString('utf8',0,size).includes(JSON.stringify(text));
    }catch{return false;}
    finally{if(fd!==undefined)fs.closeSync(fd);}
  },'journal catch-up');
  report.burstDurableMs=Math.round(performance.now()-start);
  const disk=JSON.parse(fs.readFileSync(journal,'utf8'));
  assert.equal(disk.records.length,500);assert.deepEqual(disk.records.slice(0,27).map(r=>r.content.split(' ')[1]),Array.from({length:27},(_,i)=>String(26-i)));
  assert.equal(disk.records.at(-1).content,records[472].content);
  const sender={sender:win.webContents};
  const asset=path.join(user,'xuannian-assets','notes','中文 样本.txt');
  fs.mkdirSync(path.dirname(asset),{recursive:true});fs.writeFileSync(asset,'收藏中的现有附件');
  const copies=[];
  for(let i=0;i<17;i++){
    const t=performance.now();
    const result=handlers.get('attachments:localizeForCopy')(sender,[{kind:'file',path:asset}],'notes');
    assert.equal(result[0].path,asset);assert.equal(result[0].localCopy,true);
    copies.push(performance.now()-t);
  }
  metric('attachmentContextMs',copies);
  const toggle=[...shortcuts].find(([key])=>key.endsWith('+X'))?.[1];
  assert(toggle);toggle();
  await until(()=>quick(()=>state.records[0]?.content.startsWith('本次合成复制 26 ')),'fresh panel');
  const tabs=await quick(()=>{
    const times=[],searches=[];
    for(let i=0;i<18;i++){
      const t=performance.now();switchTab(i%2?'clipboard':'notes');
      const el=document.querySelector(i%2?'[data-record]':'[data-note]');
      if(!el?.offsetHeight)throw Error('tab did not render');
      if(i>=2)times.push(performance.now()-t);
    }
    switchTab('notes');
    for(let i=0;i<14;i++){
      const t=performance.now();state.quickSearch='归档编号Z-'+(1110+i);renderNotes();
      if(!document.querySelector('[data-note="n'+(1110+i)+'"]')?.offsetHeight)throw Error('incorrect favorite');
      searches.push(performance.now()-t);
    }
    state.quickSearch='';switchTab('clipboard');
    return {times,searches};
  });
  metric('quickTabMs',tabs.times);metric('quickFavoriteSearchMs',tabs.searches);
  handlers.get('quick:hide')();
  const mainReads=()=>reads['index.html:data:load']||0;
  const readsBefore=mainReads();
  const resume=performance.now();
  app.emit('second-instance');
  await until(()=>main(()=>state.records[0]?.content.startsWith('本次合成复制 26 ')
    &&document.querySelector('[data-record-card]')?.dataset.recordCard===state.records[0].id),'main records');
  report.resumeWithChangesMs=+(performance.now()-resume).toFixed(2);
  report.reloadsAfterBurst=mainReads()-readsBefore;
  const beforeClean=mainReads();
  win.hide();app.emit('second-instance');
  await pause(240);
  report.reloadsUnchanged=mainReads()-beforeClean;
  if(!before){
    assert.equal(report.reloadsAfterBurst,0,'a hidden clipboard burst must use one delta');
    assert.equal(report.reloadsUnchanged,0,'unchanged restores must not reload the vault');
  }
  const tabSwitch=await main(async()=>{
    const timings=[];
    for(let i=0;i<16;i++){
      const start=performance.now();
      await switchView(i%2?'clipboard':'notes',{skipCoach:true});
      if(!document.querySelector(i%2?'[data-record-card]':'[data-note-card]')?.offsetHeight)throw Error('no visible rows');
      if(i>1)timings.push(performance.now()-start);
    }
    return timings;
  });
  metric('mainTabMs',tabSwitch);
  await main(()=>switchView('notes',{skipCoach:true}));
  const resumeGroups=[],beforeGroups=mainReads();
  for(let i=0;i<6;i++){
    const name=i===5?'工作':'分类改名 '+i;
    win.hide();
    await handlers.get('data:save')(sender,{noteProjects:[{id:'cp1',name}]});
    await main(expected=>{
      const list=document.querySelector('#noteProjectList');
      window.categoryLayout=new Promise((resolve,reject)=>{
        const observer=new MutationObserver(()=>{
          const first=list.querySelector('[data-project-id]');
          if(first?.textContent!==expected||!first.getBoundingClientRect().height)return;
          clearTimeout(timer);observer.disconnect();resolve(state.notes.length);
        });
        const timer=setTimeout(()=>{observer.disconnect();reject(Error('missing category '+expected));},7000);
        observer.observe(list,{childList:true,subtree:true,characterData:true});
      });
      return true;
    },name);
    const t=performance.now();
    app.emit('second-instance');
    assert.equal(await main(()=>window.categoryLayout),1500);
    if(i)resumeGroups.push(performance.now()-t);
  }
  metric('categoryResumeMs',resumeGroups);
  report.categoryReloads=mainReads()-beforeGroups;
  if(!before)assert.equal(report.categoryReloads,0,'category edits do not require any full IPC reload');
  await main(()=>switchView('clipboard',{skipCoach:true}));
  const warmDraft=await until(()=>BaseWindow.getAllWindows().find(w=>w.webContents?.getURL().includes('/sticky.html?')
    &&!w.webContents.isLoading()&&!w.isVisible()),'warm draft');
  const openExisting=performance.now();
  const oldStickyReads=reads['sticky.html:data:load']||0;
  assert(handlers.get('sticky:open')(sender,'n1111').ok);
  const pinned=await until(()=>BaseWindow.getAllWindows().find(w=>w.webContents?.getURL().includes('sticky.html?id=n1111')
    &&!w.webContents.isLoading()&&w.isVisible()),'saved sticky');
  await until(()=>execute(pinned)(()=>state.note?.id==='n1111'&&state.note.content.includes('归档编号Z-1111')
    &&state.projects[0]?.name==='工作'),'correct sticky');
  report.savedStickyReadyMs=+(performance.now()-openExisting).toFixed(1);
  report.stickyReloads=(reads['sticky.html:data:load']||0)-oldStickyReads;
  report.reusedDraft=pinned===warmDraft;
  if(!before){
    assert.equal(report.stickyReloads,0,'a single note must not read every clipboard and attachment');
    assert(report.reusedDraft,'the unused, preheated window should be reused');
    assert(await execute(pinned)(()=>!document.querySelector('#textInput')&&document.querySelector('#body').textContent.includes('归档编号Z-1111')),
      'do not show a draft in place of the pinned note');
    assert.equal(reads['sticky.html:sticky:noteContext'],1,'do not reload the saved note page when preheated');
    assert(handlers.get('sticky:open')(sender,'n1111').ok);
    assert(handlers.get('sticky:open')(sender,'n1112').ok);
    assert(handlers.get('sticky:create')(sender,{source:'sticky'}).ok);
    const sibling=await until(()=>BaseWindow.getAllWindows().find(w=>w.isVisible()
      &&w.webContents?.getURL().includes('sticky.html?id=n1112')&&!w.webContents.isLoading()),'second pinned note');
    const blank=await until(()=>BaseWindow.getAllWindows().find(w=>w.isVisible()
      &&w.webContents?.getURL().includes('sticky.html?id=&edit=1')&&!w.webContents.isLoading()),'independent draft');
    await until(()=>execute(sibling)(()=>state.note?.content.includes('归档编号Z-1112')&&!!document.querySelector('#editBtn')),'independent second pin');
    await until(()=>execute(blank)(()=>!state.id&&!state.text&&document.querySelector('#textInput')?.value===''),'empty editor still available');
    assert.equal(BaseWindow.getAllWindows().filter(w=>w.webContents?.getURL().includes('sticky.html?id=n1111')).length,1);
    assert(await execute(pinned)(()=>state.id==='n1111'&&state.note.content.includes('归档编号Z-1111')));
    sibling.destroy();blank.destroy();
  }
  pinned.destroy();
  await until(()=>main(()=>!state.pinnedStickyIds.has('n1111')),'unpin');
  const mainTiming=await main(()=>{
    closeModal();hidePageCoach();
    const input=document.querySelector('#clipboardSearch'),query=[],filter=[],paint=[];
    for(let i=0;i<18;i++){
      input.value='交付编号K-'+String(300+i).padStart(4,'0');
      const start=performance.now(),r=filteredRecords();
      filter.push(performance.now()-start);renderClipboard();
      if(r.length!==1||!document.querySelector('[data-record-card="r'+(300+i)+'"]')?.offsetHeight)throw Error('incorrect clipboard');
      query.push(performance.now()-start);
    }
    input.value='';state.clipboardRenderLimit=500;renderClipboard();
    const list=document.querySelector('#clipboardList');list.scrollTop=4000;
    const keep=list.querySelector('[data-record-card=r300]');
    for(let i=0;i<10;i++){
      const item={...state.records[0],id:'local'+i,content:'临时测试 '+i};
      state.records=[item,...state.records.slice(0,499)];
      const t=performance.now();renderClipboard();
      if(!list.offsetHeight||list.firstElementChild?.dataset.recordCard!==item.id)throw Error('clipboard rows not rendered');
      paint.push(performance.now()-t);
    }
    const retained=keep.isConnected;
    list.scrollTop=0;state.clipboardRenderLimit=60;
    return {query,filter,paint,retained};
  });
  metric('clipboardSearchMs',mainTiming.query);metric('clipboardFilterMs',mainTiming.filter);
  metric('deepClipboardUpdateMs',mainTiming.paint);report.retainedRow=mainTiming.retained;
  await main(async()=>{await switchView('search',{skipCoach:true});});
  await until(()=>main(()=>state.fileSearch.engineStatus==='ready'),'index status');
  const searchMs=await main(async()=>{
    const results=[],input=document.querySelector('#fileSearchInput');
    for(let i=0;i<12;i++){
      input.value='文件检索'+i;const start=performance.now();
      await new Promise((resolve,reject)=>{
        const list=document.querySelector('#fileResultList');
        const obs=new MutationObserver(()=>{
          if(state.fileSearch.engineStatus!=='ready'||state.fileSearch.results[0]?.name!==input.value+'0.txt')return;
          if(!list.querySelector('.file-row')?.offsetHeight)return;
          obs.disconnect();clearTimeout(timer);results.push(performance.now()-start);resolve();
        });
        const timer=setTimeout(()=>{obs.disconnect();reject(Error('no result'));},4000);
        obs.observe(list,{subtree:true,childList:true,attributes:true});
        input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));
      });
    }
    return results;
  });
  metric('fileInputToLayoutMs',searchMs);
  await main(async count=>{
    await switchView('media',{skipCoach:true});setMediaTab('downloads');
    await refreshMediaLibrary({quiet:true,force:true});stopMediaRefreshTimer();
    state.media.downloadTasks=Array.from({length:count},(_,i)=>({id:'task-'+i,name:'测试音频 '+i+'.mp3',
      kind:'audio',path:'D:/test/sample-'+i+'.mp3',status:'completed',totalBytes:700000+i,updatedAt:Date.now()-i}));
    state.media.downloadTasks.unshift({id:'running',name:'下载中.mp4',status:'downloading',receivedBytes:11,totalBytes:100});
  },report.seed.completed);
  const tasks=await main(()=>{
    const list=document.querySelector('#mediaDownloadTaskList');
    const values=[],all=[],single=[];
    state.media.downloadsExpanded=true;
    for(let i=0;i<9;i++){
      const t=performance.now();
      setTaskSelection(i%2===1);
      if(!list.querySelector('[data-download-task-id="task-0"]')?.offsetHeight)throw Error('missing first row');
      values.push(performance.now()-t);
      if(taskSelection.active){
        const s=performance.now();
        toggleSelectedTask('task-0');void list.offsetHeight;single.push(performance.now()-s);
        const z=performance.now();document.querySelector('#mediaTaskSelectAll').click();void list.offsetHeight;
        if(taskSelection.ids.size!==3000||taskSelection.ids.has('running'))throw Error('selection mismatch');
        all.push(performance.now()-z);
      }
    }
    const mounted=list.querySelectorAll('[data-download-task-id]').length;
    setTaskSelection(true);document.querySelector('#mediaTaskSelectAll').click();
    list.scrollTop=list.scrollHeight;list.dispatchEvent(new Event('scroll'));
    return {first:values.shift(),values,all,single,mounted};
  });
  report.openTasksMs=tasks.first;report.mountedTasks=tasks.mounted;
  metric('taskModeSwitchMs',tasks.values);metric('taskSelectAllMs',tasks.all);metric('taskSelectOneMs',tasks.single);
  await until(()=>main(()=>document.querySelector('[data-task-select="task-2999"]')?.getAttribute('aria-checked')==='true'),'last selectable task');
  assert(await main(()=>{
    const list=document.querySelector('#mediaDownloadTaskList');
    list.querySelector('[data-task-select="task-2999"]').click();
    return taskSelection.ids.size===2999&&!taskSelection.ids.has('task-2999');
  }));
  if(process.platform==='win32'){
    win.hide();
    assert(watch,'isolated helper stream was not connected');
    const dispatch=[];
    for(let i=0;i<25;i++){
      text='监听事件 '+i+' '+copy.slice(0,1000);
      const line=(3001+i)+'\ttext\t0\n';
      const start=performance.now();
      watch.write(line);
      await Promise.resolve();
      await Promise.resolve();
      const result=handlers.get('data:load')().records[0];
      assert.equal(result.content,text);
      assert(result.clipboardDigest.endsWith(':seq:'+(3001+i)));
      dispatch.push(performance.now()-start);
    }
    metric('watcherDispatchMs',dispatch);
    await until(()=>{
      let fd;
      try{
        fd=fs.openSync(journal,'r');
        const n=fs.readSync(fd,prefix,0,prefix.length,0);
        return prefix.toString('utf8',0,n).includes(JSON.stringify(text));
      }catch{return false;}
      finally{if(fd!==undefined)fs.closeSync(fd);}
    },'native watcher journal');
    assert.deepEqual(JSON.parse(fs.readFileSync(journal,'utf8')).records.slice(0,25).map(r=>r.content.split(' ')[1]),
      Array.from({length:25},(_,i)=>String(24-i)));
    if(!before){
      win.showInactive();
      await until(()=>main(()=>state.records[0].content.startsWith('监听事件 24 ')),'restored watcher changes');
    }
  }
  if(!before){
    assert(tasks.mounted<100,'download history must stay bounded');
    assert(mainTiming.retained,'clipboard nodes must be reused');
    for(const [width,height] of [[650,560],[1180,780]]){
      win.setSize(width,height);
      await pause(200);
      console.log('TASK_RESIZE',await main(()=>{
        const list=document.querySelector('#mediaDownloadTaskList');
        const last=list.querySelector('[data-download-task-id="task-2999"]');
        return {innerWidth,expanded:state.media.downloadsExpanded,scrollHeight:list.scrollHeight,top:list.scrollTop,
          visible:list.clientHeight,records:state.media.downloadTasks.length,height:last?.offsetHeight,last:last?.querySelector('[data-task-select]')?.getAttribute('aria-checked'),
          prior:list.querySelector('[data-task-select="task-2998"]')?.getAttribute('aria-checked'),
          range:typeof taskHistoryView==='object'?[taskHistoryView?.start,taskHistoryView?.end]:[]};
      }));
      await until(()=>main(h=>{
        const list=document.querySelector('#mediaDownloadTaskList');
        const last=list.querySelector('[data-download-task-id="task-2999"]');
        if(!last||last.offsetHeight!==h||list.scrollHeight-list.scrollTop-list.clientHeight>2)return false;
        return last.querySelector('[data-task-select]')?.getAttribute('aria-checked')==='false'
          &&list.querySelector('[data-task-select="task-2998"]')?.getAttribute('aria-checked')==='true';
      },width<=700?61:67),'resized tasks retain last visible row and selection at '+width,3500);
    }
    const progress=await main(()=>{
      const list=document.querySelector('#mediaDownloadTaskList');
      const row=list.querySelector('[data-download-task-id="running"]');
      const last=list.querySelector('[data-download-task-id="task-2999"]');
      state.media.downloadTasks[0].receivedBytes=77;
      renderMediaDownloadBubble(true);
      return row.isConnected&&last.isConnected&&row.querySelector('.media-download-track')?.getAttribute('aria-valuenow')==='77';
    });
    assert(progress,'progress updates keep the active and last rows mounted');
    await verifyConcurrentEdits({main,win,quick,panel,capture,sender,asset});
    report.concurrentEdits=true;
  }
  assert.deepEqual(errors,[]);
  if(process.env.XUANNIAN_PERF_REPORT)fs.writeFileSync(process.env.XUANNIAN_PERF_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log('INTERACTION_METRICS_OK',JSON.stringify(report));
}
async function verifyConcurrentEdits({main,win,quick,panel,capture,sender,asset}){
  const current=()=>handlers.get('data:load')();
  const saved=path.join(user,'xuannian-data.json');
  const journal=path.join(user,'xuannian-records.json');
  const readDisk=()=>{
    const data=JSON.parse(fs.readFileSync(saved,'utf8'));
    const j=JSON.parse(fs.readFileSync(journal,'utf8'));
    if(j.revision>data.persistence.recordsRevision)data.records=j.records;
    return data;
  };
  const now=Date.now(),head=current().records.slice(0,10);
  const mixed=[
    {id:'expired',type:'text',content:'上月',createdAt:now-2*86400000,retentionDays:1},
    {id:'file',type:'file',content:'带说明的附件',files:[asset],createdAt:now-1000},
    {id:'old-shadow',type:'text',content:'带说明的附件',createdAt:now-2000},
    {id:'keep',type:'text',content:'保留',createdAt:now-4000},
    {id:'duplicate',type:'text',content:'保留',createdAt:now-4100},
    ...head,
  ];
  await handlers.get('records:save')(sender,mixed);
  const ids=()=>current().records.map(r=>r.id);
  assert.deepEqual(ids(),['file','keep',...head.map(r=>r.id)]);
  text='带说明的附件';await capture();
  assert.equal(current().records.filter(r=>r.content===text).length,1,'composite shadows must still be suppressed');
  const initialLoads=reads['index.html:data:load']||0;
  win.hide();
  const second={sender:panel.webContents};
  const first=handlers.get('notes:change')(second,{collection:'notes',action:'update',id:'n31',patch:{content:'并行编辑甲'},single:true});
  text='编辑时新复制';assert(await capture());
  const originalId=current().records[0].id;
  const other=handlers.get('notes:change')(second,{collection:'notes',action:'update',id:'n32',patch:{content:'并行编辑乙'},single:true});
  const remove=handlers.get('records:edit')(sender,'remove',[head[1].id,head[2].id]);
  text='批量删除期间复制';assert(await capture());
  const [savedA,savedB]=await Promise.all([first,other,remove]);
  assert.equal(savedA.content,'并行编辑甲');assert.equal(savedB.content,'并行编辑乙');
  assert(!ids().includes(head[1].id)&&!ids().includes(head[2].id));
  assert(ids().includes(originalId));
  text='编辑时新复制';assert(await capture());
  assert.equal(current().records[0].id,originalId);
  assert.equal(ids().filter(id=>id===originalId).length,1);
  app.emit('second-instance');
  await until(()=>main(id=>state.records[0]?.id===id&&state.notes.find(n=>n.id==='n31')?.content==='并行编辑甲'
    &&state.notes.find(n=>n.id==='n32')?.content==='并行编辑乙',originalId),'simultaneous note and clipboard deltas');
  assert.equal(reads['index.html:data:load']||0,initialLoads,'hidden edits should not reload a full vault');
  await handlers.get('data:save')(sender,{settings:{retentionDays:29}});
  const disk=readDisk();
  assert.equal(disk.notes.length,1500);
  assert.equal(disk.settings.retentionDays,29);
  assert.deepEqual(disk.records.map(r=>r.id),ids());
  assert.equal(disk.notes.find(n=>n.id==='n31').content,'并行编辑甲');
  assert.equal(disk.notes.find(n=>n.id==='n32').content,'并行编辑乙');
  // Another note can change between a group notification and an old full
  // refresh returning. A newer edit must not hide the earlier edit by id.
  await main(async()=>{
    await switchView('settings',{skipCoach:true});
    document.querySelector('#settingRetention').value='123';
  });
  win.hide();
  await handlers.get('notes:change')(second,{collection:'notes',action:'update',id:'n33',patch:{content:'元数据刷新前'},single:true});
  await handlers.get('data:save')(second,{noteProjects:[{id:'cp1',name:'新分类名称'}]});
  text='分类更新后复制';assert(await capture());
  holdProfile=Promise.withResolvers();
  app.emit('second-instance');
  await until(()=>holdProfile.started||main(()=>state.noteProjects[0].name==='新分类名称'),'category notification');
  await handlers.get('notes:change')(second,{collection:'notes',action:'update',id:'n34',patch:{content:'元数据刷新后'},single:true});
  await until(()=>main(()=>state.notes.find(n=>n.id==='n34')?.content==='元数据刷新后'),'second update before old snapshot');
  holdProfile.resolve();
  holdProfile=null;
  await until(()=>main(()=>state.noteProjects[0].name==='新分类名称'&&state.records[0]?.content==='分类更新后复制'),'category and clipboard');
  assert.deepEqual(await main(()=>state.notes.filter(n=>['n33','n34'].includes(n.id)).map(n=>n.content.slice(0,12))),
    ['元数据刷新前','元数据刷新后'],'category and both overlapping edits must be visible together');
  assert.equal(reads['index.html:data:load']||0,initialLoads,'metadata and row edits must not reload the entire library');
  assert.equal(await main(()=>document.querySelector('#settingRetention').value),'123','a collection edit must not reset an unsaved setting');
  // Simulate a missed packet and make sure the next one forces recovery.
  const send=win.webContents.send.bind(win.webContents);
  let dropped=false;
  win.webContents.send=(channel,...args)=>{
    if(!dropped&&channel==='native-note-rows'){dropped=true;return;}
    return send(channel,...args);
  };
  try{
    for(const id of ['n35','n36'])await handlers.get('notes:change')(second,
      {collection:'notes',action:'update',id,patch:{content:'漏包恢复'+id},single:true});
  }finally{win.webContents.send=send;}
  assert(dropped);
  await until(()=>main(()=>['n35','n36'].every(id=>state.notes.find(n=>n.id===id)?.content==='漏包恢复'+id)),'recover a missed packet');
  assert.equal(reads['index.html:data:load'],initialLoads+1,'exactly one full recovery for a missed message');
  assert.equal(await main(()=>document.querySelector('#settingRetention').value),'123','recovery must preserve unsaved settings');
  console.log('GROUP_SYNC_OK',JSON.stringify({edits:4,ordinaryReloads:0,recoveryReloads:1}));
  // A new hidden capture, deletion and restart must not resurrect an old clipboard.
  const removal=handlers.get('notes:change')(sender,{collection:'notes',action:'delete',id:'n31'});
  text='删除收藏同时复制';assert(await capture());
  await removal;
  assert(current().records.some(r=>r.sourceNoteId==='n31'&&r.content==='并行编辑甲'));
  await handlers.get('records:edit')(sender,'remove',['keep']);
  const restored=readDisk();
  assert.equal(restored.records[0].content,text);
  assert(!restored.notes.some(n=>n.id==='n31'));
  assert.equal(restored.notes.find(n=>n.id==='n32').content,'并行编辑乙');
  assert(!restored.records.some(r=>r.id==='keep'));
  assert(restored.records.some(r=>r.sourceNoteId==='n31'));
  await until(()=>main(()=>!state.notes.some(n=>n.id==='n31')&&state.records[0].content==='删除收藏同时复制'),'main after concurrent removal');
  assert(await quick(()=>state.records.length>0));
  console.log('CONCURRENT_EDIT_OK two simultaneous edits, new copy during deletion, recopy, expiration, composite, settings, category, backup and disk contents');
}
verify().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
setTimeout(()=>{console.error('Timed out',errors);app.exit(2);},185000).unref();
