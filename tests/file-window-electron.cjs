'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const {app,BrowserWindow,session} = require('electron');
const root = fs.mkdtempSync(path.join(os.tmpdir(),'xn-file-window-'));
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname,'..');
app.setPath('userData',root);

async function exercise(metricsOnly) {
  const assert = (ok, text) => { if (!ok) throw Error(text); };
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
  const list = document.querySelector('#fileResultList');
  const search = state.fileSearch;
  const calls = [];
  for (const name of ['copyFileToClipboard','openPath','showItemInFolder','startFileDrag','showFileContextMenu']) {
    api[name] = async file => { calls.push([name,file]); return true; };
  }
  api.getFileThumbnail = async () => '';
  await switchView('search',{skipCoach:true});
  closeModal();
  hidePageCoach();
  await wait(50);
  const rows = (scope,n=300) => Array.from({length:n},(_,i)=>{
    const name = scope + '「' + i + '」& <x>' + ['.md','.mp4','.jpg','.mp3',''][i%5];
    const directory='C:/fixtures/'+scope;
    return {name,path:directory+'/'+name,directory,kind:i%5===4?'folder':'file',size:i+7,modifiedAt:1700000000000+i};
  });
  Object.assign(search,{query:'测试',engineStatus:'ready',selectedIndex:0,results:rows('甲')});
  renderFileSearch();
  const rowAt=i=>list.querySelector('.file-row[data-file-index="'+i+'"]');
  function render(i) {
    list.scrollTop = i*FILE_RESULT_ROW_HEIGHT;
    renderFileSearchResults();
    void list.scrollHeight;
  }
  function check(i) {
    const mounted = [...list.querySelectorAll('.file-row')];
    assert(mounted.length && mounted.length < 75 && rowAt(i), 'requested index missing: ' + i);
    const first = +mounted[0].dataset.fileIndex;
    for (const [j,row] of mounted.entries()) {
      const index = first+j, item = search.results[index];
      assert(+row.dataset.fileIndex===index&&row.title===item.path, 'path rebound to wrong row '+index);
      const buttons = [...row.querySelectorAll('button')];
      assert(buttons.length===3 && buttons.every(b=>+b.dataset.fileIndex===index), 'button index mismatch '+index);
      assert(row.querySelector('.file-name').textContent===item.name&&!row.querySelector('x'), 'escaped filename changed');
      const marker = row.querySelector('[data-file-thumbnail-path]');
      if (marker) assert(marker.dataset.fileThumbnailPath===item.path, 'thumbnail assigned to different path');
      assert(row.classList.contains('selected')===(index===search.selectedIndex),'selection drift at '+index);
    }
  }
  const measure = fn => {
    const ms=[];
    for (let i=0;i<65;i++) {
      const row=fn(i),start=performance.now();
      render(row);
      if(i>=4) ms.push(performance.now()-start);
      if(i%5===0) check(row);
    }
    ms.sort((a,b)=>a-b);
    return {median:+ms[30].toFixed(3),p95:+ms[57].toFixed(3),n:ms.length};
  };
  const metrics = {scrollMs:measure(i=>20+i),jumpMs:measure(i=>(i*107)%300)};
  if (metricsOnly) return metrics;
  for (const i of [0,7,8,10,15,66,62,61,58,30,13,299,290,270,260,269,268,299,12]) { render(i);check(i); }
  const key=(key,ctrlKey=false)=>list.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey,bubbles:true,cancelable:true}));
  for (const [k,i] of [['Home',0],['ArrowDown',1],['End',299],['ArrowUp',298],['Home',0]]) {
    key(k); check(i); assert(search.selectedIndex===i,'wrong keyboard target');
  }
  render(25);
  const oldEnd = search.virtualEnd;
  selectFileSearchResult(oldEnd-1);
  selectFileSearchResult(oldEnd,{ensureVisible:true});
  check(oldEnd);
  const old = search.results, active = oldEnd;
  const path = old[active].path;
  const verify = (action, expected=path) => {
    const [actual, value]=calls.shift() || [];
    assert(actual===action && value===expected, JSON.stringify({action,expected,actual,value}));
  };
  for (const [action,method] of [['open','openPath'],['reveal','showItemInFolder'],['copy','copyFileToClipboard']]) {
    rowAt(active).querySelector('[data-file-action="'+action+'"]').click();verify(method);
  }
  key('Enter');verify('openPath');
  key('Enter',true);verify('showItemInFolder');
  key('c',true);verify('copyFileToClipboard');
  rowAt(active).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  verify('showFileContextMenu');
  rowAt(active).dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true}));
  verify('startFileDrag');
  rowAt(active).click();
  rowAt(active+1).querySelector('[data-file-action="open"]').click();
  verify('openPath',old[active+1].path);
  await wait(270);
  assert(!calls.length,'a stale click copied the previous file after an explicit action');
  render(1);
  const stale = fileThumbnailKey(old[2]);
  markFileThumbnailUnavailable(stale);
  assert(rowAt(2).querySelector('.file-preview-unavailable'),'missing preview failure indicator');
  rowAt(2).click();
  search.results = rows('乙'); search.selectedIndex=0;
  render(1);check(1);
  applyFileThumbnail(stale,'data:image/png;base64,AA==');
  assert(!rowAt(2).querySelector('.file-preview-unavailable, .file-thumbnail'),'stale thumbnail after replacement');
  await wait(270);
  assert(!calls.length,'rebound path used by old click');
  render(280);
  search.results = rows('丙',3);search.selectedIndex=1;
  renderFileSearchResults();check(1);
  search.results = []; renderFileSearchResults();
  assert(!list.querySelector('.file-row')&&!fileThumbnailNodes.size,'empty search retained old nodes');
  return metrics;
}

async function run() {
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}));
  const win = new BrowserWindow({show:false,width:1230,height:860,webPreferences:{backgroundThrottling:false}});
  try {
    await win.loadFile(path.join(bundle,'index.html'));
    const metrics=await win.webContents.executeJavaScript('('+exercise.toString()+')('+process.argv.includes('--metrics-only')+')',true);
    console.log('FILE_WINDOW_OK '+JSON.stringify({version:require(path.join(bundle,'package.json')).version,...metrics}));
  } finally { win.destroy(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  try { fs.rmSync(root,{recursive:true,force:true,maxRetries:3}); } catch {}
  app.exit(process.exitCode||0);
});
