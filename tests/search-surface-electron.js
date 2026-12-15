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
windows.createApplicationWindow = opts => create({...opts, show:false, opacity:0, focusable:false, skipTaskbar:true});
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
    if(s.engineStatus==='error')throw Error(s.message);
    return s.engineStatus==='ready' && s.query===value && s.results.length>0 && !!document.querySelector('.file-row');
  },q),'rows',live?60000:10000);
  if(live){
    const q=process.env.XUANNIAN_LIVE_QUERY || 'xuannian-logo-256.png';
    for(const term of [q,'XuanNian-9.3.4-Setup.exe',q]){
      const start=Date.now();
      await enter(term);
      await waitResults(term);
      const metrics=await run(value=>{
        const s=state.fileSearch;
        return {count:s.results.length,rendered:document.querySelectorAll('.file-row').length,
          namesMatch:s.results.every(row=>row.name.toLowerCase().includes(value.toLowerCase())),
          paths:s.results.map(row=>row.path),engineMs:s.elapsedMs};
      },term);
      const readable=metrics.paths.filter(p=>fs.existsSync(p)).length;
      delete metrics.paths;
      assert(metrics.namesMatch && metrics.rendered>0 && readable>0);
      console.log('LIVE_SEARCH_OK',JSON.stringify({...metrics,readable,uiMs:Date.now()-start}));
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
setTimeout(()=>finish(2),115000).unref();
