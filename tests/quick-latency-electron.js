// Run with node tests/quick-latency-electron.js. Uses the registered handlers but never installs OS shortcuts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-speed-'));
  const env = { ...process.env };
  if (process.argv.includes('--gestures')) env.XUANNIAN_TEST_GEOMETRY='1';
  if (process.argv.includes('--recover')) env.XUANNIAN_TEST_RECOVER='1';
  if (process.argv.includes('--navigation')) env.XUANNIAN_TEST_NAVIGATION='1';
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const job = require('node:child_process').spawnSync(require('electron'), [__filename,profile], {env,stdio:'inherit',windowsHide:true,timeout:120000});
    if (job.error) throw job.error;
    process.exitCode = job.status ?? 1;
  } finally {
    assert.equal(path.dirname(profile), os.tmpdir());
    assert(path.basename(profile).startsWith('xuannian-speed-'));
    fs.rmSync(profile, {recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
  return;
}
const { app, clipboard, globalShortcut, ipcMain, BaseWindow, session } = require('electron');
const profile = process.argv[2];
assert.equal(path.dirname(profile), os.tmpdir());
assert(path.basename(profile).startsWith('xuannian-speed-'));
app.setName('XuanNianQuickLatencyTest');
const bundle=process.env.XUANNIAN_TEST_BUNDLE||path.resolve(__dirname,'..');
const baseline=process.env.XUANNIAN_PERF_BASELINE==='1';
app.setAppPath(bundle);
require('./isolate-media-probe')(profile,bundle,{stubWindowsClipboard:true});
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const errors = [], handlers = new Map(), shortcuts = new Map(), counters = {};
let lastCopy = '';
clipboard.write = () => {};
clipboard.writeText = text => { lastCopy = text; };
clipboard.clear = () => {};
globalShortcut.register = (key,fn) => { shortcuts.set(key,fn); return true; };
const child = require('node:child_process');
const isolatedSpawn = child.spawn;
child.spawn = (binary,args,...rest) => {
  if (path.basename(binary) !== 'XuanNianClipboardHelper.exe' || !['hotkeys','watch'].includes(args[0])) return isolatedSpawn(binary,args,...rest);
  const stub = new (require('node:events').EventEmitter)();
  stub.stdout = new (require('node:stream').PassThrough)();
  stub.kill = () => { stub.stdout.end(); stub.killed=true; };
  return stub;
};
const originalHandle = ipcMain.handle.bind(ipcMain);
const navigation = process.env.XUANNIAN_TEST_NAVIGATION === '1';
let releaseVault;
const vaultGate = navigation && new Promise(resolve => { releaseVault = resolve; });
if (navigation) {
  const service = require(path.join(bundle, 'src/file-search')).FileSearchService.prototype;
  service.getStatus = async () => ({ ready:true, status:'ready' });
}
ipcMain.handle = (channel,fn) => {
  handlers.set(channel,fn);
  originalHandle(channel,(event,...args)=>{
    const page = event.sender.getURL().split('?')[0].split('/').pop();
    const key = page+':'+channel;
    counters[key] = (counters[key]||0)+1;
    if (navigation && key === 'index.html:data:load') return vaultGate.then(() => fn(event,...args));
    return fn(event,...args);
  });
};
app.on('browser-window-created',(_,win)=>{
  win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setFocusable(false);win.setSkipTaskbar(true);
  win.webContents.on('preload-error',(_,p,e)=>errors.push(String(e)));
  win.webContents.on('render-process-gone',(_,info)=>errors.push(info.reason));
});
const windows = require(path.join(bundle,'src/application-window'));
const make = windows.createApplicationWindow;
windows.createApplicationWindow = opts => make({...opts,show:false,opacity:0,focusable:false,skipTaskbar:true});
const seed = '剪贴板长文本，输入与检索耗时测量。'.repeat(600).slice(0,10000);
const records = Array.from({length:500},(_,i)=>({id:'r'+i,content:i+seed+'尾部标记'+i,type:'text',createdAt:Date.now()-i*10000,clipboardDigest:'text:benchmark-'+i}));
const notes = Array.from({length:1000},(_,i)=>({id:'n'+i,content:'示例收藏'+i,title:'收藏'+i,type:'text',projectId:'cp1',createdAt:Date.now(),order:i+1}));
fs.writeFileSync(path.join(app.getPath('userData'),'xuannian-data.json'),JSON.stringify({records,notes,noteProjects:[{id:'cp1',name:'测试分类'}],settings:{theme:'light'}}));
app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})));
require(path.join(bundle,'src/main'));
let pastes=0;
ipcMain.removeHandler('quick:pasteToActiveTarget');
ipcMain.handle('quick:pasteToActiveTarget',()=>{pastes++;return true});
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,timeout=15000){
  const until=Date.now()+timeout;
  do { const result=await fn(); if(result)return result; await pause(12); } while(Date.now()<until);
  throw Error('Timeout '+label+' '+JSON.stringify(errors));
}
const find=(name,hidden=false)=>BaseWindow.getAllWindows().find(win=>win.webContents?.getURL().split('?')[0].endsWith('/'+name+'.html')&&(!hidden||!win.isVisible())&&!win.webContents.isLoading());
const stats = a=>{const v=a.map(ms=>Math.round(ms*10)/10).sort((a,b)=>a-b);return {median:v[Math.floor(v.length/2)],p95:v[Math.ceil(.95*v.length)-1],max:v.at(-1),n:v.length}};
async function verify(){
  await app.whenReady();
  const main=await until(()=>find('index'),'main');
  main.hide();
  const quick=await until(()=>find('quick'),'quick');
  const read=js=>quick.webContents.executeJavaScript(js);
  const ready=()=>read('document.querySelector("[data-record]")?.dataset.record');
  await until(ready,'first quick render');
  const shortcut=letter=>[...shortcuts].find(([k])=>k.endsWith('+'+letter))?.[1];
  const show=shortcut('X'),showDraft=shortcut('S');
  assert(show&&showDraft,[...shortcuts.keys()].join(','));
  const hide=()=>handlers.get('quick:hide')();
  if (navigation) {
    await until(() => counters['index.html:data:load'], 'pending initial profile');
    const sent = [], page = main.webContents;
    const send = page.send.bind(page);
    page.send = (name,...args) => {
      if (['main:navigate','main:editNote','search:focus'].includes(name)) sent.push([name,...args]);
      return send(name,...args);
    };
    const search = shortcut('A');
    assert(search);
    handlers.get('main:openNoteEditor')({}, 'n2');
    search();
    search();
    ipcMain.emit('main:dataReady',{sender:quick.webContents});
    assert.deepEqual(sent, [], 'navigation must wait until the main page has subscribed');
    releaseVault();
    await until(() => page.executeJavaScript("state.view==='search'&&state.fileSearch.engineStatus==='ready'"), 'startup shortcut');
    assert.deepEqual(sent, [['main:navigate','search'],['search:focus']]);
    ipcMain.emit('main:dataReady',{sender:page});
    assert.equal(sent.length, 2);
    handlers.get('main:openNoteEditor')({}, 'n3');
    assert.deepEqual(sent.slice(2), [['main:navigate','notes'],['main:editNote','n3']]);
    assert.deepEqual(errors, []);
    console.log('STARTUP_NAVIGATION_OK queued, coalesced, wrong window ignored, immediate after startup');
    return;
  }
  if(process.env.XUANNIAN_TEST_GEOMETRY==='1'){
    await require('./window-owners.cjs')({ main, quick, show, hide, showDraft, find, until, pause });
    assert.deepEqual(errors, []);
    return;
  }
  if(process.env.XUANNIAN_TEST_RECOVER==='1'){
    assert(app.getPath('userData').startsWith(profile+path.sep));
    const checkRecovery=async(win,expression)=>{
      const contents=win.webContents;
      await until(()=>contents.executeJavaScript(expression),'initial rows before recovery');
      const loaded=new Promise(resolve=>contents.once('did-finish-load',resolve));
      const gone=new Promise(resolve=>contents.once('render-process-gone',(_,details)=>resolve(details.reason)));
      contents.forcefullyCrashRenderer();
      const reason=await gone;
      assert.notEqual(reason,'clean-exit');
      await loaded;
      await until(()=>contents.executeJavaScript(expression),'restored rows');
      assert.equal(contents.isCrashed(),false);
      const index=errors.indexOf(reason);
      if(index>=0)errors.splice(index,1);
    };
    const accessible='state.records?.length===500&&state.notes?.length===1000&&state.records[0].content.includes("尾部标记0")';
    await checkRecovery(quick,accessible);
    show();
    await until(ready,'visible panel after recovery');
    hide();
    await checkRecovery(main,accessible);
    const result=await handlers.get('sticky:open')({sender:main.webContents},'n512');
    assert(result.ok);
    const saved=await until(()=>BaseWindow.getAllWindows().find(win=>win.webContents?.getURL().includes('sticky.html?id=n512')),'saved sticky');
    await checkRecovery(saved,'state.note?.id==="n512"&&state.note?.content==="示例收藏512"');
    const draft=await until(()=>find('sticky',true),'prepared draft');
    showDraft();
    await until(()=>draft.webContents.executeJavaScript('!!document.querySelector("#textInput")'),'draft ready');
    await draft.webContents.executeJavaScript(`(()=>{
      const input=document.querySelector('#textInput');
      input.value='未保存的草稿';
      input.setSelectionRange(2,4);
      input.dispatchEvent(new Event('input'));
      document.querySelector('#closeNewBtn').click();
      if(!document.querySelector('#discardConfirm.show'))throw Error('discarded without confirmation');
      document.querySelector('#keepEditingBtn').click();
      return true;
    })()`);
    await checkRecovery(draft,'state.text==="未保存的草稿"&&document.querySelector("#textInput")?.selectionEnd===4');
    assert.equal(await saved.webContents.executeJavaScript('state.note.content'),'示例收藏512');
    assert.equal(await draft.webContents.executeJavaScript('isEditDirty()'),true);
    await draft.webContents.executeJavaScript(`(async()=>{
      await receiveEditorAttachments(async()=>[{kind:'file',path:'C:/fixtures/draft.dat',name:'draft.dat'}]);
      return true;
    })()`);
    const reloaded=new Promise(resolve=>draft.webContents.once('did-finish-load',resolve));
    draft.webContents.reload();await reloaded;
    await until(()=>draft.webContents.executeJavaScript('state.text==="未保存的草稿"&&state.attachments[0]?.name==="draft.dat"'),'attachments restored');
    assert.equal(await main.webContents.executeJavaScript('state.records.some(row=>row.content.includes("未保存的草稿"))'),false);
    assert.equal(await main.webContents.executeJavaScript('state.notes.some(row=>row.content.includes("未保存的草稿"))'),false);
    assert.deepEqual(errors,[]);
    console.log('RECOVERY_RENDERER_OK main, quick, saved sticky, unsaved text, selection, attachments and window isolation');
    return;
  }
  if(['1','rapid'].includes(process.env.XUANNIAN_PERF_CADENCE)){
    const paced=process.env.XUANNIAN_PERF_CADENCE==='1';
    if(paced){
      await until(()=>read('state.records.length===500&&state.notes.length===1000'),'complete background load');
      await until(()=>find('sticky',true),'prewarmed sticky');
      await pause(800);
    }
    const samples=[],native=[],methods={};
    for(const name of ['getBounds','setBounds','show','focus']){
      const original=quick[name].bind(quick);
      const values=methods[name]=[];
      quick[name]=(...args)=>{
        const start=performance.now();
        try{return original(...args);}finally{values.push(performance.now()-start);}
      };
    }
    const warmups=paced?2:1;
    for(let i=0;i<12+warmups;i++){
      const start=performance.now();
      show();
      const end=performance.now();
      const current=await read('(()=>{const row=document.querySelector("#recordList [data-record]");return row?.getBoundingClientRect().height>0&&row.dataset.record==="r0";})()');
      const laidOut=performance.now();
      assert(quick.isVisible()&&current,'the first card must be readable');
      if(i>=warmups){samples.push(laidOut-start);native.push(end-start);}
      if(paced)await pause(90);
      hide();
      if(paced)await pause(260);
    }
    const calls=Object.fromEntries(Object.entries(methods).filter(([,v])=>v.length)
      .map(([k,v])=>[k,stats(v.length>warmups?v.slice(warmups):v)]));
    assert.deepEqual(errors,[]);
    console.log('CADENCE_METRICS '+JSON.stringify({warmQuickMs:stats(samples),nativeShowMs:stats(native),calls}));
    return;
  }
  const warm=[],dirty=[],drafts=[],nativeShow=[],checks=[];
  const first=performance.now(); show();
  assert.equal(await ready(),'r0');
  const firstQuick=performance.now()-first;
  hide();
  const readCurrent=marker=>read('new Promise((resolve,reject)=>{const list=document.querySelector("#recordList");const observer=new MutationObserver(check);function check(){const row=list.querySelector("[data-record]");if(row?.textContent.includes('+JSON.stringify(marker)+')&&row.getBoundingClientRect().height){observer.disconnect();resolve(row.dataset.record)}}observer.observe(list,{childList:true,subtree:true,characterData:true});check()})');
  for(let i=0;i<12;i++){
    const t=performance.now();show();nativeShow.push(performance.now()-t);
    assert.equal(await ready(),'r0');assert(quick.isVisible());
    warm.push(performance.now()-t);hide();
  }
  const readsBefore=counters['quick.html:data:load']||0;
  for(let i=0;i<12;i++){
    const marker='新内容'+i+'：';
    const content=marker+seed+'全文保留'+i;
    const response=await handlers.get('sticky:backupClipboard')({sender:main.webContents},{content,attachments:[]});
    assert(response.ok);assert(!quick.isVisible());
    const t=performance.now();show();
    await readCurrent(marker);dirty.push(performance.now()-t);
    assert.equal(await read('state.records[0].content.length'),content.length);
    if(i===11){
      await read('document.querySelector("#recordList [data-record]").click()');
      await until(()=>pastes===1,'copy');
      assert.equal(lastCopy,content,'long text must copy intact');
    }
    hide();
  }
  const dirtyReads=(counters['quick.html:data:load']||0)-readsBefore;
  const maxPreview=await read('Math.max(...Array.from(document.querySelectorAll("#recordList .text"),x=>x.textContent.length))');
  const initialRows=await read('document.querySelectorAll("#recordList [data-record]").length');
  assert.equal(dirtyReads,0,'changed clipboard rows must not reload all data');
  assert(initialRows>0&&initialRows<=12&&maxPreview>0&&maxPreview<=385,'keep only the first batch and bounded text on screen');
  assert(await read('(()=>{state.quickSearch="尾部标记420";renderRecords();const ok=!!document.querySelector("[data-record=r420]");state.quickSearch="";renderRecords();return ok})()'),'search must scan complete records, including beyond first screen');
  assert(await read(`(() => {
    state.quickSearch='找不到的记录-9a38c1';renderRecords();
    const empty=document.querySelector('#recordList .empty')?.textContent.includes('没有匹配');
    state.quickSearch='';renderRecords();
    return empty && !!document.querySelector('#recordList [data-record]');
  })()`),'an empty result must show feedback and allow clearing the query');
  await read('window.pinRedraws=0;new MutationObserver(()=>window.pinRedraws++).observe(document.querySelector("#recordList"),{childList:true});true');
  for(let i=0;i<8;i++){
    const win=await until(()=>find('sticky',true),'draft prewarm');
    await until(()=>win.webContents.executeJavaScript('!!document.querySelector("#textInput")'),'draft editor');
    const t=performance.now();showDraft();
    const outcome=await win.webContents.executeJavaScript('(()=>{const el=document.querySelector("#textInput");return [el?.getBoundingClientRect().height>0,document.activeElement===el,el?.value===""]})()');
    drafts.push(performance.now()-t);checks.push(outcome);
    assert(win.isVisible()&&outcome.every(Boolean),'warm sticky visible with a clean, focused editor');
    if(i===0){
      await win.webContents.executeJavaScript('(()=>{const el=document.querySelector("#textInput");el.value="输入中的便签";el.dispatchEvent(new Event("input"));el.setSelectionRange(2,3);window.testEditor=el;return true})()');
      win.webContents.send('native-data-refresh');
      await pause(130);
      assert(await win.webContents.executeJavaScript('window.testEditor===document.querySelector("#textInput")&&testEditor.value==="输入中的便签"&&testEditor.selectionStart===2&&testEditor.selectionEnd===3'),'category refresh preserves the live selection and buffer');
    }
    win.destroy();await pause(360);
  }
  const pinRedraws=await read('window.pinRedraws');
  assert.equal(pinRedraws,0,'blank sticky lifecycle must not repaint the quick panel');
  assert.equal(counters['sticky.html:data:load']||0,0,'blank drafts need only settings and category names');
  const report={platform:process.platform,firstQuickMs:+firstQuick.toFixed(1),warmQuickMs:stats(warm),nativeShowMs:stats(nativeShow),changedQuickMs:stats(dirty),draftMs:stats(drafts),draftFocus:checks.filter(v=>v[1]).length,dirtyReads,draftReads:counters['sticky.html:data:load']||0,pinRedraws,initialRows,maxPreview,errors};
  console.log('QUICK_METRICS '+JSON.stringify(report));
  const before=await read('recordVersion');
  const burst=Array.from({length:24},(_,i)=>'连续复制第'+i+'条：'+seed);
  for(const content of burst){
    assert((await handlers.get('sticky:backupClipboard')({sender:main.webContents},{content,attachments:[]})).ok);
  }
  assert.equal(await read('recordVersion'),before,'hidden panel must not process a burst');
  const start=performance.now();
  show();
  await readCurrent('连续复制第23条：');
  const burstMs=+(performance.now()-start).toFixed(1);
  assert.equal(await read('recordVersion'),before+1,'a whole burst needs one update');
  assert.deepEqual(await read('state.records.slice(0,24).map(row=>row.content.slice(0,10))'),[...burst].reverse().map(s=>s.slice(0,10)));
  await read('document.querySelector("#recordList").scrollTop=99999;true');
  await until(()=>read('document.querySelectorAll("#recordList [data-record]").length>=24'),'more clipboard rows');
  await read('document.querySelector("#recordList").scrollTop=0;true');
  // Move a duplicate to the top while the panel is visible.
  await handlers.get('sticky:backupClipboard')({sender:main.webContents},{content:burst[2],attachments:[]});
  await readCurrent('连续复制第2条：');
  assert.equal(await read('state.records.filter(row=>row.content.startsWith("连续复制第2条：")).length'),1);
  hide();
  const saved=[];
  for(const project of ['', 'cp1','cp1']){
    const win=await until(()=>find('sticky',true),'fresh sticky');
    const run=code=>win.webContents.executeJavaScript(code);
    await until(()=>run('!!document.querySelector("#stickyProjectSelect option[value=cp1]")'),'category options');
    showDraft();
    const text='便签保存验证 '+saved.length;
    assert(await run('(()=>{const el=document.querySelector("#textInput");if(!el||el.value)return false;el.value='+JSON.stringify(text)+';el.dispatchEvent(new Event("input"));const project='+JSON.stringify(project)+';if(project){const select=document.querySelector("#stickyProjectSelect");select.value=project;select.dispatchEvent(new Event("change"))}document.querySelector("#saveBtn").click();return true})()'));
    await until(()=>run('!document.querySelector("#textInput")'),'saved sticky');
    const data=handlers.get('data:load')();
    assert.equal(data.records[0].content,text);
    const matches=data.notes.filter(note=>note.content===text);
    assert.equal(matches.length,project?1:0);
    if(project) assert.equal(matches[0].projectId,project);
    saved.push(text);
    win.destroy();
  }
  show();
  await readCurrent(saved.at(-1));
  assert.deepEqual(await read('state.records.slice(0,3).map(row=>row.content)'),saved.slice().reverse());
  assert.equal(await read('state.notes.filter(n=>n.content.startsWith("便签保存验证 ")).length'),2);
  assert.equal(await read('state.notes.filter(n=>/^n[0-9]+$/.test(n.id)).length'),1000,'existing favorites preserved');
  hide();
  console.log('QUICK_INTEGRITY '+JSON.stringify({burst:burst.length,burstMs,combinedUpdates:1,temporaryDrafts:1,savedFavorites:2}));
  // In normal use the main window can also be on screen. Verify both consumers
  // receive the identical head row, and measure IPC time on the hotkey thread.
  const foreground=[],dispatch=[],sentRows=[],sentNotes=[];
  const fullLoads=counters['index.html:data:load']||0;
  const send=main.webContents.send.bind(main.webContents);
  main.webContents.send=(channel,...args)=>{
    const start=performance.now();
    const result=send(channel,...args);
    if(channel==='native-note-rows')sentNotes.push(args[0].changed?.length??args[0].records?.length);
    if(channel.startsWith('native-clipboard-')){
      dispatch.push(performance.now()-start);
      sentRows.push(args[0].changed?.length??args[0].records?.length);
    }
    return result;
  };
  main.showInactive();
  assert(main.isVisible());
  if(baseline)main.webContents.send('native-data-refresh');
  const mainHas=text=>main.webContents.executeJavaScript('state.records[0]?.content.startsWith('+JSON.stringify(text)+')');
  await until(()=>mainHas(saved.at(-1)),'main window sync');
  await until(()=>main.webContents.executeJavaScript('state.notes.length===1002'),'main favorites sync');
  if(!baseline){
    assert.deepEqual(sentNotes,[2],'only the two new favorites cross the bridge on restore');
    assert.deepEqual(sentRows,[39],'12 new rows, 24 copies and 3 saved drafts synchronize at once');
    assert.equal(counters['index.html:data:load']||0,fullLoads,'restore must not reload the full vault');
    console.log('MAIN_DELTA_OK '+JSON.stringify({rows:sentRows[0],notes:sentNotes[0],fullLoads:0}));
  }
  sentRows.length=dispatch.length=0;
  for(let i=0;i<8;i++){
    const marker='双窗口'+i+'：';
    await handlers.get('sticky:backupClipboard')({sender:main.webContents},{content:marker+seed,attachments:[]});
    const t=performance.now();
    show();
    await readCurrent(marker);
    foreground.push(performance.now()-t);
    await until(()=>mainHas(marker),'both clipboard views reflect the same update');
    hide();
  }
  main.hide();
  assert.equal(dispatch.length,8);
  assert.deepEqual(sentRows,Array(8).fill(1),'main window must receive only the newly copied rows');
  assert.deepEqual(await main.webContents.executeJavaScript('state.records.map(r=>r.id)'),await read('state.records.map(r=>r.id)'));
  assert.equal(await main.webContents.executeJavaScript('state.records[0].content'),await read('state.records[0].content'));
  console.log('QUICK_WITH_MAIN '+JSON.stringify({mainSendMs:stats(dispatch),changedQuickMs:stats(foreground)}));
  // A heavily scrolled panel must retain unchanged nodes, even with a full history.
  await read('(()=>{const list=document.querySelector("#recordList");list.scrollTop=1000;recordLimit=500;renderRecords();list.scrollTop=list.scrollHeight;window.keptRow=list.querySelector("[data-record=r420]");return true;})()');
  assert.equal(await read('document.querySelectorAll("#recordList [data-record]").length'),500);
  const movedText=await read('state.records[1].content');
  await handlers.get('sticky:backupClipboard')({sender:main.webContents},{content:movedText,attachments:[]});
  const deepStart=performance.now();
  show();
  await readCurrent('双窗口6：');
  const deepMs=+(performance.now()-deepStart).toFixed(1);
  assert(await read('keptRow.isConnected&&keptRow===document.querySelector("[data-record=r420]")'));
  assert(await read('Array.from(document.querySelectorAll("#recordList [data-record]")).every((row,i)=>row.dataset.record===state.records[i].id)'));
  hide();
  console.log('QUICK_SCROLLED '+JSON.stringify({rows:500,deepMs}));
  // A renderer can be closed or lost. Force the fallback path before its
  // scheduled prewarm and measure until a current row has real layout.
  const rebuilds=[];
  let current=quick;
  for(let i=0;i<3;i++){
    await new Promise(resolve=>{current.once('closed',resolve);current.destroy();});
    const created=new Promise(resolve=>app.once('browser-window-created',(_,win)=>resolve(win)));
    const t=performance.now();
    show();
    current=await created;
    const row=await current.webContents.executeJavaScript(`new Promise(resolve=>{
      const observer=new MutationObserver(check);
      function check(){
        const node=document.querySelector('#recordList [data-record]');
        if(node?.getBoundingClientRect().height){
          observer.disconnect();
          resolve([node.textContent.includes('双窗口6：'),state.records[0].content.length]);
        }
      }
      observer.observe(document,{childList:true,subtree:true});
      check();
    })`);
    rebuilds.push(performance.now()-t);
    assert(current.isVisible());
    assert.deepEqual(row,[true,('双窗口6：'+seed).length]);
    await current.webContents.executeJavaScript(`(()=>{
      const field=document.querySelector('#quickSearchInput');
      field.value='尾部标记420';field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await until(()=>current.webContents.executeJavaScript('state.records.length===500&&state.notes.length===1002&&!!document.querySelector("[data-record=r420]")'),'search beyond the early page after rebuilding');
    hide();
  }
  console.log('QUICK_REBUILD '+JSON.stringify(stats(rebuilds)));
  assert.deepEqual(errors,[]);
}
verify().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
setTimeout(()=>{console.error('Latency test timed out',errors,counters);app.exit(2)},105000).unref();
