'use strict';
// A separate Electron profile keeps the real clipboard, favorites and shortcuts untouched.
// --live uses the installed local index for actual filename lookups, never logs file paths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BaseWindow, session, clipboard } = require('electron');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-search-probe-'));
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
const live = process.argv.includes('--live');
const catalog = process.argv.includes('--catalog');
const localSmoke = catalog || process.argv.includes('--local-smoke');
const output = process.env.XUANNIAN_SEARCH_SCREENSHOTS;
app.setName('XuanNianSearchProbe');
app.setAppPath(bundle);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { FileSearchService } = require(path.join(bundle, 'src/file-search'));
require('./isolate-media-probe')(root, bundle);
clipboard.write = clipboard.writeText = clipboard.clear = () => {};
const proto = FileSearchService.prototype;
let service;
const setup = proto.ensureWindowsEngineFiles;
const requests = [];
const original = proto.search;
let ready = false;
if (live) {
  assert.equal(process.platform, 'win32');
  proto.ensureWindowsEngineFiles = function() {
    service = this;
    if (bundle.endsWith('.asar')) {
      this.isPackaged = true;
      this.resourcesPath = path.dirname(bundle);
    }
    return setup.call(this);
  };
  // Never launch a new machine-wide search instance from a test profile.
  proto.startManagedClient = function() { throw Error('The installed index must be running for --live'); };
  const testIndex=process.env.XUANNIAN_TEST_READONLY_INDEX;
  if(testIndex){
    assert.match(testIndex,/^XnQa[0-9a-f]{32}$/);
    assert(!catalog&&process.argv.includes('--paired'));
    const check=proto.windowsIndexStatus, get=proto.getWindowsStatus;
    proto.windowsIndexStatus=function(engine){return check.call(this,engine,testIndex);};
    proto.getWindowsStatus=async function(options){
      const result=await get.call(this,options);
      this.activeWindowsInstance=testIndex;
      return result;
    };
  }
  if (catalog) {
    // Only simulate the primary outage. The native catalog and files are real.
    proto.windowsIndexStatus = async function(_engine, instance) {
      this.catalogSupported = true;
      return { connected:!!instance, loaded:false, timedOut:!!instance };
    };
  }
} else {
  proto.getStatus = async () => {
    await pause(210);
    return ready ? {status:'ready',ready:true} : {status:'indexing',ready:false,message:'测试索引加载'};
  };
}
proto.search = async function(query, options) {
  requests.push(query);
  if (live) return original.call(this, query, options);
  await pause(query === '旧请求' ? 420 : 20);
  return {status:'ready', ready:true, results:[{path:'D:/'+query+'.txt',name:query+'.txt',kind:'file'}]};
};
const windows = require(path.join(bundle,'src/application-window'));
const create = windows.createApplicationWindow;
windows.createApplicationWindow = opts => create({...opts, show:false, opacity:0, focusable:false, skipTaskbar:true,
  webPreferences:{...opts.webPreferences,backgroundThrottling:false}});
const errors = [];
app.on('browser-window-created', (_,win) => {
  win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setFocusable(false);win.setSkipTaskbar(true);
  win.webContents.on('preload-error',(_,p,e)=>errors.push(String(e)));
  win.webContents.on('render-process-gone',(_,info)=>errors.push(info.reason));
});
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})));
require(path.join(bundle,'src/main'));
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(read,label,ms=20000) {
  const start=Date.now();
  while(Date.now()-start<ms) {
    const value=await read();
    if(value)return value;
    await pause(35);
  }
  throw Error('Timeout '+label+' '+JSON.stringify(errors));
}
async function verify() {
  await app.whenReady();
  const win=await until(()=>BaseWindow.getAllWindows().find(w=>w.webContents?.getURL().endsWith('/index.html')&&!w.webContents.isLoading()),'main window');
  const run=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  await until(()=>run(()=>typeof state==='object' && !!state.settings.theme),'ready');
  win.setSize(1180,780);
  if(output) {
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  }
  await run(()=>{
    localStorage.setItem('xuannian.onboarding.first-run.v1','seen');
    localStorage.setItem('xuannian.quick-guide.v4','seen');
    closeModal();
    hidePageCoach();
    return switchView('media',{skipCoach:true});
  });
  if(output)fs.mkdirSync(output,{recursive:true});
  for(const key of ['downloads','favorites']) {
    for(const dark of [false,true]) {
      const result=await run((key,dark)=>{
        document.body.classList.toggle('dark',dark);
        setMediaTab(key,{focus:false});
        const box=document.querySelector('[data-media-panel="'+key+'"] .media-search-toolbar');
        const input=box.querySelector('input'),clear=box.querySelector('button');
        input.value='山川';
        input.dispatchEvent(new Event('input',{bubbles:true}));
        box.querySelector('svg').dispatchEvent(new MouseEvent('click',{bubbles:true}));
        const b=box.getBoundingClientRect(),i=input.getBoundingClientRect();
        return {focused:input===document.activeElement,whole:b.width>i.width+60 && clear.getBoundingClientRect().right<=b.right,
          border:getComputedStyle(box).outlineWidth,inner:getComputedStyle(input).outlineStyle,
          region:{x:Math.floor(b.x)-10,y:Math.floor(b.y)-10,width:Math.ceil(b.width)+20,height:Math.ceil(b.height)+20}};
      },key,dark);
      assert(result.focused && result.whole && result.inner==='none' && result.border==='2px',JSON.stringify(result));
      if(output){
        await pause(180);
        const capture=await win.webContents.capturePage(result.region);
        assert(!capture.isEmpty());
        fs.writeFileSync(path.join(output,key+(dark?'-dark':'')+'.png'),capture.toPNG());
      }
      assert(await run(()=>{
        const input=document.activeElement;
        input.parentElement.querySelector('button').click();
        return input===document.activeElement && !input.value;
      }));
    }
  }
  console.log('FOCUS_OK downloads and favorites, light and dark, icon click, clear button');
  await run(()=>{document.body.classList.remove('dark');return switchView('search',{skipCoach:true});});
  const enter=q=>run(value=>{
    const input=document.querySelector('#fileSearchInput');
    input.value=value;
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },q);
  const waitResults=q=>until(()=>run(value=>{
    const s=state.fileSearch;
    if(s.engineStatus==='error')return {failed:true,message:s.message};
    return s.engineStatus==='ready' && s.query===value && s.results.length>0 && !!document.querySelector('.file-row');
  },q),'rows',live?60000:10000).then(result=>assert(!result.failed,result.message));
  if(live&&process.argv.includes('--paired')){
    // The controller alternates the order of the same two real filename
    // lookups between isolated app instances. Only accept fixed fixture IDs.
    const pairing=path.resolve(process.env.XUANNIAN_PAIR_ROOT);
    const side=process.env.XUANNIAN_PAIR_ROLE;
    assert.equal(path.dirname(pairing),path.resolve(os.tmpdir()));
    assert(path.basename(pairing).startsWith('xn-paired-index-'));
    assert(['old','current'].includes(side));
    const signal=(key,value)=>fs.writeFileSync(path.join(pairing,key),JSON.stringify(value),{flag:'wx'});
    const waitSignal=key=>until(()=>fs.existsSync(path.join(pairing,key)),key,28000);
    const terms=process.env.XUANNIAN_TEST_READONLY_INDEX?JSON.parse(process.env.XUANNIAN_PAIR_TERMS)
      :['xuannian-logo-256.png','XuanNian-9.3.4-Setup.exe'];
    assert(terms.length===2&&terms.every(term=>/^(xuannian-logo-256\.png|XuanNian-9\.3\.\d+-(Setup|Portable)\.exe)$/.test(term)));
    await until(()=>run(()=>state.fileSearch.engineStatus==='ready'),'ready for paired queries');
    signal(side+'-ready',true);
    await waitSignal(side==='current'?'old-ready':'current-ready');
    for(let k=0;k<22;k++){
      const first=k%4===1||k%4===2?'current':'old';
      const turn=2*k+Number(first!==side);
      if(turn>0)await waitSignal('step-'+(turn-1));
      const term=terms[k%2];
      const result=await run(async value=>{
        const input=document.querySelector('#fileSearchInput'), list=document.querySelector('#fileResultList');
        const original=api.searchFiles;
        let sent,received;
        api.searchFiles=async(...args)=>{
          sent=performance.now();
          const result=await original(...args);
          received=performance.now();
          return result;
        };
        try{
          return await new Promise((resolve,reject)=>{
            let start;
            const observer=new MutationObserver(()=>{
              const stateNow=state.fileSearch;
              if(stateNow.query!==value)return;
              if(stateNow.partial){observer.disconnect();clearTimeout(timer);reject(Error('Partial results cannot be used to time the full index'));return;}
              if(stateNow.engineStatus==='error'){
                observer.disconnect();clearTimeout(timer);reject(Error(stateNow.message));return;
              }
              if(!received||stateNow.engineStatus!=='ready'||!stateNow.results.length)return;
              const first=list.querySelector('.file-row');
              if(!first?.getBoundingClientRect().height)return;
              const end=performance.now();
              observer.disconnect();clearTimeout(timer);
              resolve({count:stateNow.results.length,rendered:list.querySelectorAll('.file-row').length,
                namesMatch:stateNow.results.every(item=>item.name.toLowerCase().includes(value.toLowerCase())),
                paths:stateNow.results.map(item=>item.path),engineMs:stateNow.elapsedMs,
                uiMs:end-start,dispatchMs:sent-start,bridgeMs:received-sent,layoutMs:end-received});
            });
            const timer=setTimeout(()=>{observer.disconnect();reject(Error('No new result page'));},15000);
            observer.observe(document.querySelector('#searchView'),{subtree:true,childList:true,attributes:true,characterData:true});
            input.value=value;start=performance.now();
            input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));
          });
        }finally{api.searchFiles=original;}
      },term);
      assert(result.namesMatch&&result.count&&result.rendered);
      for(const file of result.paths)fs.accessSync(file,fs.constants.R_OK);
      delete result.paths;
      for(const key of ['uiMs','dispatchMs','bridgeMs','layoutMs'])result[key]=+result[key].toFixed(2);
      signal('step-'+turn,{k,side,first,result});
      console.log('PAIR_RESULT',k,side,result.uiMs,result.engineMs);
    }
    assert.deepEqual(errors,[]);
    return;
  }
  if(live){
    const q=process.env.XUANNIAN_LIVE_QUERY || 'xuannian-logo-256.png';
    for(const term of localSmoke?['desktop.ini','XuanNian','desktop.ini']:[q,'XuanNian-9.3.4-Setup.exe',q]){
      const start=Date.now();
      await enter(term);
      await waitResults(term);
      const metrics=await run(value=>{
        const s=state.fileSearch;
        const summary=document.querySelector('#fileSearchSummary');
        return {partial:!!s.partial,scopeLabel:summary.textContent.includes('Windows 索引（部分）'),
          retry:!!summary.querySelector('#retryFullIndex'),count:s.results.length,rendered:document.querySelectorAll('.file-row').length,
          namesMatch:s.results.every(row=>row.name.toLowerCase().includes(value.toLowerCase())),
          paths:s.results.map(row=>row.path),engineMs:s.elapsedMs};
      },term);
      const uiMs=Date.now()-start;
      const readable=metrics.paths.filter(p=>{
        try { fs.accessSync(p, fs.constants.R_OK); return true; }
        catch { return false; }
      }).length;
      delete metrics.paths;
      assert(metrics.namesMatch && metrics.rendered>0 && readable>0);
      assert.equal(metrics.scopeLabel,metrics.partial);
      assert.equal(metrics.retry,metrics.partial);
      if(!localSmoke)assert(!metrics.partial,'A full search must use the primary index');
      if(catalog)assert(metrics.partial);
      console.log('LIVE_SEARCH_OK',JSON.stringify({...metrics,readable,uiMs}));
    }
  } else {
    await enter('前一个词');await pause(140);await enter('山川');
    await until(()=>run(()=>state.fileSearch.engineStatus==='indexing'),'indexing');
    ready=true;
    await waitResults('山川');
    assert.deepEqual(requests,['山川']);
    await enter('旧请求');await until(()=>requests.includes('旧请求'),'old query');
    await enter('新请求');await waitResults('新请求');await pause(450);
    assert(await run(()=>document.querySelector('.file-name').textContent==='新请求.txt'));
    await enter('旧请求');await pause(180);
    await run(()=>document.querySelector('#clearFileSearch').click());await pause(520);
    assert(await run(()=>!state.fileSearch.query&&!state.fileSearch.results.length&&state.fileSearch.engineStatus==='ready'));
    await enter('返回后搜索');await run(()=>switchView('clipboard',{skipCoach:true}));await pause(260);
    assert(!requests.includes('返回后搜索'));
    await run(()=>switchView('search',{skipCoach:true}));await waitResults('返回后搜索');
    console.log('SEARCH_RACE_OK waiting for index, rapid input, stale responses, clear, leave and return');
    const checks=await run(async()=>{
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const input=document.querySelector('#fileSearchInput'),s=state.fileSearch;
      const type=value=>{
        input.value=value;
        input.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste',bubbles:true}));
      };
      const settle=async()=>{
        for(let i=0;i<100;i++){
          if(s.engineStatus==='ready')return;
          await wait(10);
        }
        throw Error('Preview never settled');
      };
      const sample=name=>({name,kind:'file',path:'D:/'+name,size:10,modifiedAt:1});
      const words=[],copied=[];
      let files=['明月.txt','明天.txt','明月照山.txt'];
      api.searchFiles=async(q,options)=>{
        words.push([q,options.type]);
        await wait(55);
        const rows=options.type==='folder'?[]:files.filter(v=>v.includes(q)).map(sample);
        return {status:'ready',ready:true,results:rows,elapsedMs:50};
      };
      api.copyFileToClipboard=async path=>{copied.push(path);return true;};
      type('明');
      input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      await settle();
      const once=words.length===1;
      type('明月');
      const narrow=s.engineStatus==='searching'&&s.results.length===2&&s.results.every(x=>x.name.includes('明月'))
        &&document.querySelectorAll('.file-row').length===2;
      const oldRow=document.querySelector('.file-row');
      await settle();
      const stable=oldRow===document.querySelector('.file-row');
      type('明');
      const back=s.results.length===3;
      selectFileSearchResult(1);
      document.querySelector('.file-row[data-file-index="1"]').click();
      files=['明天.txt','明月照山.txt'];
      await settle();await wait(240);
      const refreshed=s.results.length===2&&s.results[0].name==='明天.txt'&&s.selectedIndex===0
        &&copied.length===1&&copied[0]==='D:/明天.txt';
      const documents=previewFileResults({...s,type:'document'},'明');
      const sortPreview=previewFileResults({...s,sort:'name',direction:'desc'},'明');
      const typed=documents.length===2&&documents.every(item=>item.name.endsWith('.txt'))
        &&previewFileResults({...s,type:'image'},'明').length===0;
      const sorted=sortPreview.length===2&&sortPreview[0].name==='明月照山.txt'&&s.results[0].name==='明天.txt';
      type('明*');
      const syntax=s.results.length===0;
      await settle();
      type('明');
      await settle();
      document.querySelector('[data-file-type="folder"]').click();
      const separate=s.results.length===0;
      await settle();
      const folder=s.results.length===0&&words.at(-1)[1]==='folder';
      document.querySelector('[data-file-type="all"]').click();
      await settle();
      await switchView('clipboard',{skipCoach:true});
      await switchView('search',{skipCoach:true});
      await settle();
      const revisit=s.query==='明'&&s.results.length===2&&document.querySelectorAll('#fileResultList .file-row').length===2
        &&!document.querySelector('#fileResultList .file-search-spinner');
      await switchView('clipboard',{skipCoach:true});
      await switchView('search',{skipCoach:true});
      const retained=s.engineStatus==='checking'&&document.querySelectorAll('#fileResultList .file-row').length===2;
      type('新词');
      const cleared=s.engineStatus==='checking'&&!s.results.length&&!document.querySelector('#fileResultList .file-row');
      await settle();
      const changedWhileChecking=retained&&cleared&&s.query==='新词'&&!s.results.length&&words.at(-1)[0]==='新词';
      type('明');await settle();
      const liveSearch=api.searchFiles;
      api.searchFiles=async()=>({status:'error',message:'测试索引超时',results:[]});
      type('明');
      for(let i=0;i<80&&s.engineStatus!=='error';i++)await wait(10);
      const timeoutPreview=s.engineStatus==='error'&&s.previewOnly&&s.results.length===2
        &&document.querySelectorAll('#fileResultList .file-row').length===2
        &&document.querySelector('#fileSearchSummary').textContent.includes('上次结果');
      api.searchFiles=liveSearch;
      document.querySelector('#retryFileSearch').click();await settle();
      const recovered=!s.previewOnly&&s.results.length===2&&!document.querySelector('#retryFileSearch');
      const key=fileSearchKey(s,'明');
      recentFileSearches.get(key).at-=31000;
      const beforeExpiry=previewFileResults(s,'明');
      const expired=!recentFileSearches.has(key)&&beforeExpiry.length<3;
      for(let n=0;n<25;n++)rememberFileResults({...s,query:'测试'+n,results:[sample('测试'+n)]});
      const bounded=recentFileSearches.size<=16;
      return {once,narrow,stable,back,refreshed,typed,sorted,syntax,separate,folder,revisit,changedWhileChecking,timeoutPreview,recovered,expired,bounded};
    });
    assert(Object.values(checks).every(Boolean),JSON.stringify(checks));
    console.log('SEARCH_PREVIEW_OK',checks);
    const recovery=await run(async()=>{
      let full=false;
      const seen=[];
      const input=document.querySelector('#fileSearchInput');
      api.getFileSearchStatus=async()=>({status:'ready',ready:true,partial:!full});
      api.searchFiles=async value=>{
        seen.push([value,full]);
        const name=value+(full?'-全盘':'-部分')+'.txt';
        return {status:'ready',partial:!full,results:[{path:'D:/'+name,name,kind:'file'}]};
      };
      const type=async value=>{
        input.value=value;
        input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));
        await new Promise(resolve=>setTimeout(resolve,50));
      };
      await type('旧的备用查询');
      await type('当前备用查询');
      const partial=!!document.querySelector('#retryFullIndex')&&state.fileSearch.partial;
      const key=fileSearchKey(state.fileSearch,input.value);
      const uncached=!recentFileSearches.has(key);
      full=true;
      for(let i=0;i<85&&state.fileSearch.partial;i++)await new Promise(resolve=>setTimeout(resolve,100));
      return {partial,uncached,seen,current:state.fileSearch.results[0]?.name,full:!state.fileSearch.partial,
        labelCleared:!document.querySelector('#retryFullIndex')};
    });
    assert.deepEqual(recovery,{partial:true,uncached:true,full:true,labelCleared:true,
      seen:[['旧的备用查询',false],['当前备用查询',false],['当前备用查询',true]],current:'当前备用查询-全盘.txt'});
    console.log('CATALOG_RECOVERY_OK latest query resumed after full index recovered');
  }
  assert.deepEqual(errors,[]);
}
function finish(code) {
  service?.shutdown();
  if(path.dirname(root)===path.resolve(os.tmpdir()) && path.basename(root).startsWith('xuannian-search-probe-')){
    try{fs.rmSync(root,{recursive:true,force:true,maxRetries:2});}catch{}
  }
  app.exit(code);
}
verify().then(()=>finish(0),e=>{console.error(e);finish(1)});
setTimeout(()=>finish(2),process.argv.includes('--paired')?260000:115000).unref();
