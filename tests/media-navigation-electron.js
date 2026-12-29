// Run with Electron. No real downloads, profile, web access or media directories are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, session } = require('electron');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-media-nav-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.on('window-all-closed',()=>{});
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const output = process.env.XUANNIAN_MEDIA_SCREENSHOTS;
const errors = [];
let win;
const run = (fn,...args) => win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
const frame = () => run(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
const click = selector => run(s=>document.querySelector(s).click(),selector);
const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const open = key=>click('[data-media-'+(['audio','video'].includes(key)?'kind':'tab')+'="'+key+'"]');
const select = (tab,value)=>run((tab,value)=>{
  const filter=document.querySelector('[data-media-filter="'+tab+'"]');
  filter.value=value;
  filter.dispatchEvent(new Event('change',{bubbles:true}));
},tab,value);
async function shot(name){
  if(!output) return;
  await frame();
  await wait(90);
  const image=await win.webContents.capturePage();
  assert(!image.isEmpty());
  fs.writeFileSync(path.join(output,name+'.png'),image.toPNG());
}
function silence(){
  const samples=8000*15;
  const wav=Buffer.alloc(44+samples,128);
  wav.write('RIFF',0); wav.writeUInt32LE(36+samples,4);
  wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(1,22); wav.writeUInt32LE(8000,24); wav.writeUInt32LE(8000,28);
  wav.writeUInt16LE(1,32); wav.writeUInt16LE(8,34); wav.write('data',36); wav.writeUInt32LE(samples,40);
  const file=path.join(profile,'本地试听.wav');
  fs.writeFileSync(file,wav);
  return pathToFileURL(file).href;
}
async function seed(){
  await run(async previewUrl=>{
    window.testAudioUrl=previewUrl;
    const names=['溪谷晨雾与远山.mp4','月光 - 胡彦斌.mp3','雨后的城市 · 延时摄影.mp4','夜的钢琴曲五 - 石进.mp3','海边日落的十分钟.mp4','月光下的凤尾竹.flac','穿过森林的列车.mp4','风吹麦浪 - 李健.mp3','江南小镇的清晨.mov','山野与风.wav','日出前的蓝调时刻.mp4','春江花月夜.mp3'];
    const namesByFolder=['旅行灵感','剪辑配乐','街头摄影','剪辑配乐','旅行灵感','纯音乐','','','街头摄影','纯音乐','',''];
    const sizes=[168.4,8.7,94.2,4.2,325.8,9.3,186.7,8.9,202.6,51.2,136.2,9.8];
    const downloads=names.map((name,i)=>({name,kind:i%2?'audio':'video',path:'D:/下载/'+name,directory:'D:/下载',size:Math.round(sizes[i]*1048576),modifiedAt:Date.now()-(i*310+10)*60000,location:'downloads',collection:'',favorite:i!==1&&i!==6&&i<11}));
    downloads.splice(2,0,{name:'远山 · 封面.png',kind:'image',path:'D:/下载/远山 · 封面.png',directory:'D:/下载',size:520102,modifiedAt:Date.now()-400*60000,location:'downloads',collection:'',favorite:false});
    namesByFolder.splice(2,0,'');
    downloads.forEach((item,i)=>item.taskId='done-'+i);
    const favorites=downloads.flatMap((item,i)=>item.favorite?[{...item,location:'favorites',collection:namesByFolder[i],path:'D:/收藏/'+item.kind+'/'+namesByFolder[i]+'/'+item.name}]:[]);
    const collections={downloads:{audio:[],video:[]},favorites:{audio:['剪辑配乐','纯音乐'],video:['旅行灵感','街头摄影']}};
    window.testMedia={ok:true,items:[...downloads,...favorites],collections,downloadPath:'D:/下载',favoritePath:'D:/收藏'};
    window.testPaths=[];window.testMenu=[];window.testBrowser=[];
    api.listLocalMedia=async()=>testMedia;
    api.setMediaBrowserBounds=(_rect,visible,mode)=>{testBrowser.push({visible,mode});return true;};
    api.showItemContextMenu=async(...args)=>{testMenu.push(args);return '';};
    window.testDrags=[];
    api.startFileDrag=async(file,id)=>{testDrags.push([file,id]);return true;};
    api.openPath=async file=>{testPaths.push('open:'+file);return true;};
    api.yunxInspect=async()=>({ok:true,share:null});
    api.yunxStop=async()=>({ok:true});
    document.querySelector('#mediaVideoInput').dispatchEvent(new Event('input',{bubbles:true}));
    await switchView('media',{skipCoach:true});
    setMediaTab('downloads');
    await refreshMediaLibrary({quiet:true});
    state.media.downloadTasks=[
      {id:'video-task',name:'海岸线 · 航拍素材.mp4',status:'downloading',kind:'video',percent:64,totalBytes:200*1048576,receivedBytes:128*1048576},
      {id:'audio-task',name:'月光 - 李健.mp3',sourceUrl:'https://www.gequbao.com/music/102',status:'queued',kind:'audio',totalBytes:8*1048576},
      ...downloads.slice(0,4).map((item,i)=>({id:'done-'+i,name:item.name,kind:item.kind,path:item.path,receivedBytes:item.size,totalBytes:item.size,status:'completed',percent:100})),
    ];
    renderMediaDownloadBubble();
    window.testTracks=[['月光','胡彦斌'],['月光','王心凌'],['月光','李健'],['城里的月光','许美静'],['月光下的凤尾竹','纯音乐'],['月光奏鸣曲（第一乐章）','贝多芬']].map(([title,artist],i)=>({title,artist,url:'https://www.gequbao.com/music/'+(100+i)}));
    document.querySelector('#mediaMusicInput').value='月光';
    syncMediaLaunchClearButtons();
    state.media.musicSearch={status:'ready',results:testTracks,query:'月光',requestId:0,error:''};
    state.media.musicPreview={status:'ready',index:0,resultUrl:testTracks[0].url,previewUrl:testAudioUrl,requestId:0,error:''};
    renderMediaPortalWorkspace();
  },silence());
  await frame();
}
async function geometry(width,tab){
  const result=await run(()=>{
    const nav=document.querySelector('#mediaNav'),panel=document.querySelector('#mediaView .media-panel.active');
    const buttons=[...nav.querySelectorAll('.media-tab,#mediaDownloadToggle')].map(el=>el.getBoundingClientRect());
    const issues=[];
    for(let i=0;i<buttons.length;i++){
      const b=buttons[i];
      if(!b.width||b.left<0||b.right>innerWidth||i&&b.left<buttons[i-1].right-1) issues.push('tab '+i);
    }
    if(nav.querySelectorAll('[aria-current=page]').length!==1)issues.push('active nav');
    if(nav.scrollWidth>nav.clientWidth+1) issues.push('nav overflow '+(nav.scrollWidth-nav.clientWidth));
    for(const el of panel.querySelectorAll('.media-search-row, .media-table-head, .media-row, .media-music-result, .media-music-preview, .media-launch-band, .media-list-footer, .media-local-player, .media-direct-shell')){
      if(el.offsetWidth&&(el.scrollWidth>el.clientWidth+2||el.getBoundingClientRect().right>innerWidth+1))issues.push(el.className+' overflow '+(el.scrollWidth-el.clientWidth));
    }
    if(panel.getBoundingClientRect().bottom>innerHeight+1)issues.push('vertical clipping');
    const drawer=document.querySelector('#mediaDownloadPopover');
    if(drawer.offsetWidth){
      const d=drawer.getBoundingClientRect();
      if(d.right>innerWidth+1||d.bottom>innerHeight+1||d.top<nav.getBoundingClientRect().bottom-1||d.left<nav.getBoundingClientRect().left-32)issues.push('drawer position');
      if(!document.querySelector('.media-panels').inert)issues.push('background interaction');
    }
    return {issues,width:innerWidth,workspace:document.querySelector('#mediaView').dataset.workspace};
  });
  assert.equal(result.width,width);
  assert.equal(result.workspace,tab);
  assert.deepEqual(result.issues,[],JSON.stringify(result));
}
async function verify(){
  await app.whenReady();
  if(output)fs.mkdirSync(output,{recursive:true});
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}));
  const preload=path.join(profile,'isolate.cjs');
  fs.writeFileSync(preload,'localStorage.setItem("xuannian.onboarding.first-run.v1","seen");localStorage.setItem("xuannian.quick-guide.v4","seen");');
  win=new BrowserWindow({width:1180,height:780,frame:false,show:false,webPreferences:{preload,backgroundThrottling:false,contextIsolation:true}});
  win.webContents.on('render-process-gone',(_,info)=>errors.push(info.reason));
  win.webContents.on('preload-error',(_,file,error)=>errors.push(String(error)));
  await win.loadFile(path.join(process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..'), 'index.html'));
  await wait(120);
  await seed();
  assert.deepEqual(await run(()=>[filteredMediaItems('downloads').length,filteredMediaItems('favorites').length,mediaLocalKind('downloads'),mediaLocalKind('favorites')]),[13,9,'all','all']);
  await shot('01-downloaded');
  await click('#mediaDownloadsList [data-media-action="more"]');
  assert.equal(await run(()=>testMenu[0][0]),'media');
  assert(await run(()=>document.querySelector('#mediaNowPlaying').hidden &&
    document.querySelectorAll('#mediaDownloadsList [data-media-action=play]').length===6 &&
    document.querySelectorAll('#mediaDownloadsList [data-media-action=open]').length===13));
  for(const [kind,count] of [['audio',6],['image',1],['video',6]]){
    await select('downloads',kind);
    assert.equal(await run(()=>filteredMediaItems('downloads').length),count);
    const result=await run(()=>{
      const row=document.querySelector('#mediaDownloadsList .media-row');
      const button=row.querySelector('[data-media-action=open]');
      const first=filteredMediaItems('downloads')[0];
      button.click();
      row.dispatchEvent(new Event('dragstart',{bubbles:true,cancelable:true}));
      return [button.title,testPaths.at(-1)==='open:'+first.path,testDrags.at(-1)?.join() === [first.path,first.taskId].join(),document.querySelector('#mediaDownloadsCounts').textContent];
    });
    assert.deepEqual(result.slice(0,3),['打开文件',true,true]);
    if(kind==='image'){
      assert.equal(result[3],'1 张图片');
      await shot('09-images');
      await click('[data-media-batch-start=downloads]');
      await click('[data-media-batch-select-all=downloads]');
      assert(await run(()=>selectedMediaBatchItems('downloads').length===1&&!document.querySelector('#mediaDownloadsList .media-row').draggable));
      await click('[data-media-batch-cancel=downloads]');
    }
  }
  await open('audio');
  assert(await run(()=>document.activeElement.id==='mediaMusicInput'&&document.querySelector('#mediaBrowserShell').hidden));
  await click('[data-music-preview="0"]');
  await frame();
  assert(await run(()=>!document.querySelector('#mediaMusicPlayerAudio').paused));
  await run(()=>{document.querySelector('#mediaMusicInput').blur();window.testRow=document.querySelector('.media-music-result');document.querySelector('#mediaMusicPlayerAudio').currentTime=4;});
  await shot('02-music');
  await run(()=>{for(let i=0;i<100;i++) updateMediaDownloadTask({id:'video-task',status:'downloading',receivedBytes:128*1048576+i});});
  await frame();
  assert(await run(()=>testRow===document.querySelector('.media-music-result')&&!document.querySelector('#mediaMusicPlayerAudio').paused&&document.querySelector('#mediaMusicPlayerAudio').currentTime>=4));
  await click('[data-music-index="2"] [data-music-action="download"]');
  assert(await run(()=>state.media.downloadsExpanded&&state.media.tab==='portal'&&document.querySelector('.media-panels').inert));
  await run(()=>{
    window.pauseTarget=document.querySelector('[data-download-task-pause="video-task"]');
    window.historyRow=document.querySelector('[data-download-task-id="done-0"]');
    pauseTarget.focus();
    for(let i=1;i<=20;++i)updateMediaDownloadTask({id:'video-task',status:'downloading',receivedBytes:(128+i)*1048576});
  });
  await frame();
  assert(await run(()=>pauseTarget===document.activeElement&&historyRow.isConnected&&pauseTarget.closest('[data-download-task-id]').querySelector('.media-download-track').getAttribute('aria-valuenow')==='74'),'keeping the drawer open must not replace the active control or completed rows');
  await open('video');
  assert(await run(()=>!state.media.downloadsExpanded&&document.activeElement.id==='mediaVideoInput'&&document.querySelector('.yunx-panel').offsetWidth>0&&document.querySelector('#mediaMusicPlayerAudio').paused));
  assert(await run(()=>document.querySelector('.yunx-status').textContent.includes('粘贴完整分享链接后自动解析')));
  await run(()=>document.activeElement.blur());
  await shot('03-video-original');
  await open('favorites');
  await shot('04-favorites');
  await select('favorites','audio');
  assert(await run(()=>filteredMediaItems('favorites').every(row=>row.kind==='audio')&&mediaLocalKind('downloads')==='video'));
  await open('downloads');
  assert(await run(()=>mediaLocalKind('downloads')==='video'&&document.querySelector('[data-media-filter=downloads]').value==='video'));
  await select('downloads','all');
  await click('#mediaDownloadToggle');
  await shot('05-tasks');
  assert.deepEqual(await run(()=>{
    const drags=testDrags.length;
    const completed=document.querySelector('[data-download-task-id=done-2]');
    const pending=document.querySelector('[data-download-task-id=video-task]');
    for(const target of [completed,pending,completed.querySelector('button')])target.dispatchEvent(new Event('dragstart',{bubbles:true,cancelable:true}));
    return [completed.draggable,pending.draggable,testDrags.length-drags,testDrags.at(-1)];
  }),[true,false,1,['D:/下载/远山 · 封面.png','done-2']]);
  await run(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  assert(await run(()=>!state.media.downloadsExpanded&&!document.querySelector('.media-panels').inert&&document.activeElement.id==='mediaDownloadToggle'));
  await run(()=>{
    const search=document.querySelector('#mediaDownloadsSearch');
    search.value='晨雾';search.dispatchEvent(new Event('input',{bubbles:true}));
  });
  assert.equal(await run(()=>filteredMediaItems('downloads').length),1);
  await click('#mediaDownloadToggle');
  await click('#mediaDownloadViewAll');
  assert.equal(await run(()=>filteredMediaItems('downloads').length),13);
  await open('favorites');
  await select('favorites','all');
  await frame();
  assert.deepEqual(await run(()=>{
    const row=document.querySelector('#mediaFavoritesList [data-media-row]');
    const item=filteredMediaItems('favorites')[0];
    const count=testDrags.length;
    const transfer=new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
    const pending=testDrags.length===count&&transfer.getData('text/x-xuannian-media-path')===item.path;
    for(let i=0;i<2;i++)document.dispatchEvent(new DragEvent('dragleave',{clientX:0,clientY:10}));
    row.dispatchEvent(new DragEvent('dragend',{bubbles:true}));
    return [pending,testDrags.length-count,testDrags.at(-1)?.[0]===item.path,state.media.draggedFavoritePath];
  }),[true,1,true,''],'drag an item out of favorites only once, then clear the internal drop target');
  await run(async()=>{
    for(const type of ['audio','video']){
      testMedia.collections.favorites[type].push('同名');
      const item=testMedia.items.find(item=>item.kind===type&&item.location==='favorites');
      testMedia.items.push({...item,name:'同名.'+(type==='audio'?'mp3':'mp4'),collection:'同名',path:'D:/收藏/'+type+'/同名/'+item.name});
    }
    state.media.renderVersion++;
    await refreshMediaLibrary({quiet:true});
  });
  for(const kind of ['audio','video']){
    await click('[data-media-collection="同名"][data-folder-kind="'+kind+'"]');
    assert.deepEqual(await run(()=>filteredMediaItems('favorites').map(item=>item.kind)),[kind]);
  }
  await click('[data-media-all-folders]');
  assert.equal(await run(()=>filteredMediaItems('favorites').length),11);
  const layouts=[];
  for(const [width,height] of [[1180,780],[935,670],[820,600],[735,560],[660,560],[620,560],[560,560]]){
    console.log('checking navigation at',width,height);
    win.setSize(width,height);
    const deadline=Date.now()+3500;
    while(!await run((w,h)=>innerWidth===w&&innerHeight===h,width,height)){
      if(Date.now()>=deadline)throw Error('Renderer did not resize to '+width+' x '+height);
      await wait(16);
    }
    await frame();
    for(const tab of ['downloads','favorites','audio','video']){
      await open(tab);
      await geometry(width,tab);
      if(width===620&&tab==='downloads')await shot('06-compact');
      if(width===560&&tab==='audio')await shot('07-music-compact');
      if(tab==='downloads'){
        await click('#mediaDownloadToggle');
        await geometry(width,tab);
        await click('#mediaDownloadClose');
      }
      if(tab==='favorites'){
        await click('[data-media-batch-start="favorites"]');
        await geometry(width,tab);
        await click('[data-media-batch-cancel="favorites"]');
      }
    }
    layouts.push(width);
  }
  win.setSize(1180,780);
  await run(()=>document.body.classList.add('dark'));
  await open('downloads');
  await shot('08-dark');
  const race=await run(async()=>{
    const requests=[];
    let release;
    const first=document.querySelector('#mediaDownloadsList [data-media-row]');
    api.listLocalMedia=options=>{
      requests.push(options.force);
      if(requests.length===1)return new Promise(resolve=>{release=()=>resolve(testMedia);});
      return Promise.resolve({...testMedia,items:[...testMedia.items,{...testMedia.items[0],name:'刚下载.mp4',path:'D:/下载/刚下载.mp4'}]});
    };
    const scan=refreshMediaLibrary({quiet:true,passive:true});
    const passive=refreshMediaLibrary({quiet:true,passive:true});
    const manual=refreshMediaLibrary({force:true});
    const change=refreshMediaLibrary({quiet:true});
    release();
    const unchanged=first.isConnected;
    await Promise.all([scan,passive,manual,change]);
    return [requests,unchanged,filteredMediaItems('downloads').some(item=>item.name==='刚下载.mp4')];
  });
  assert.deepEqual(race,[[false,true],true,true],'coalesce passive scans and retain file changes during an active read');
  assert.deepEqual(errors,[]);
  console.log('MEDIA_NAV_OK '+JSON.stringify({layouts,workspaces:4,perWidth:['task drawer','batch management'],audio:'system open + online preview',imageFilter:true,drag:'rows and completed tasks',sameNameFolders:true,errors}));
}
async function quit(code){
  if(win&&!win.isDestroyed())win.destroy();
  try{await session.defaultSession.clearStorageData();}catch{}
  try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:2,retryDelay:100});}catch{}
  app.exit(code);
}
verify().then(()=>quit(0),error=>{console.error(error);quit(1);});
setTimeout(()=>{console.error('Timed out');app.exit(2);},100000).unref();
