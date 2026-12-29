function fileActionIcon(action){
  if(action==='open') return '<svg viewBox="0 0 24 24"><path d="M8 5H5v14h14v-3"></path><path d="M12 5h7v7"></path><path d="m19 5-9 9"></path></svg>';
  if(action==='reveal') return '<svg viewBox="0 0 24 24"><path d="M3.5 7.5h6l2-2h9v13h-17Z"></path><path d="M3.5 9h17"></path></svg>';
  return iconSvg('copy');
}

function formatFileSize(value){
  if(value===null || value===undefined || value==='') return '—';
  const size=Math.max(0,Number(value)||0);
  if(size<1024) return `${size} B`;
  const units=['KB','MB','GB','TB'];
  let amount=size/1024;
  let unit=0;
  while(amount>=1024 && unit<units.length-1){ amount/=1024; unit+=1; }
  const decimals=amount>=100?0:(amount>=10?1:2);
  return `${amount.toFixed(decimals)} ${units[unit]}`;
}

function formatFileModified(value){
  const timestamp=Number(value||0);
  if(!timestamp) return '—';
  const date=new Date(timestamp);
  if(Number.isNaN(date.getTime())) return '—';
  const pad=value=>String(value).padStart(2,'0');
  return `${date.getFullYear()}/${pad(date.getMonth()+1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fileSearchStateMarkup(kind,title,message,button=''){
  const icon=kind==='loading'
    ? '<span class="file-search-spinner" aria-hidden="true"></span>'
    : `<span class="file-search-state-icon">${kind==='error'?'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v6"></path><path d="M12 17h.01"></path></svg>':'<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5"></circle><path d="m15 15 5 5"></path></svg>'}</span>`;
  return `<div class="file-search-state"><div class="file-search-state-inner">${icon}<h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p>${button}</div></div>`;
}

function updateFileSearchControls(){
  const searchState=state.fileSearch;
  $$('#fileSearchFilters [data-file-type]').forEach(button=>button.classList.toggle('active',button.dataset.fileType===searchState.type));
  $$('#fileResultHead [data-file-sort]').forEach(button=>{
    const active=button.dataset.fileSort===searchState.sort;
    button.classList.toggle('active',active);
    const arrow=button.querySelector('.file-sort-arrow');
    if(arrow) arrow.textContent=active?(searchState.direction==='desc'?'↓':'↑'):'';
  });
  const shortcut=$('#fileSearchShortcutLabel');
  if(shortcut) shortcut.textContent=hotkeyDisplay(state.settings.fileSearchHotkey||'Ctrl+Alt+A');
}

function renderFileSearch({keepRows=false}={}){
  updateFileSearchControls();
  const searchState=state.fileSearch;
  const list=$('#fileResultList');
  const head=$('#fileResultHead');
  const summary=$('#fileSearchSummary');
  if(!list || !head || !summary) return;
  const status=searchState.engineStatus;
  summary.title=searchState.partial?'全盘索引未响应，Windows 文件名索引只覆盖部分目录。恢复后将自动重查。':'';
  if(status==='error'&&searchState.previewOnly&&searchState.results.length){
    head.hidden=false;
    summary.innerHTML='仅显示上次结果 · <button type="button" id="retryFileSearch">重试</button>';
    $('#retryFileSearch').onclick=()=>scheduleFileSearch({immediate:true});
    if(!keepRows||!list.querySelector('.file-row')) renderFileSearchResults();
    return;
  }
  if(['needs-initialization','initializing','indexing','checking','error','unsupported'].includes(status)){
    head.hidden=true;
    list.fileWindow=null;
    fileThumbnailNodes.clear();
    if(status==='needs-initialization'){
      summary.textContent='索引未启用';
      list.innerHTML=fileSearchStateMarkup('setup','启用极速全盘搜索','Windows 将请求一次系统授权，用于建立只包含文件信息的本机索引。','<button class="black-btn" id="initializeFileSearch" type="button">立即启用</button>');
      $('#initializeFileSearch')?.addEventListener('click',initializeFileSearch);
    }else if(['initializing','indexing','checking'].includes(status)){
      summary.textContent=status==='indexing'?'正在加载索引':'正在连接索引';
      list.innerHTML=fileSearchStateMarkup('loading',status==='indexing'?'正在加载文件索引':'正在连接本机索引',searchState.message||'请稍候');
    }else{
      summary.textContent='搜索不可用';
      list.innerHTML=fileSearchStateMarkup('error','暂时无法搜索',searchState.message||'请稍后重试','<button class="ghost-btn" id="retryFileSearch" type="button">重试</button>');
      $('#retryFileSearch')?.addEventListener('click',()=>loadFileSearchStatus({force:true}));
    }
    return;
  }
  head.hidden=false;
  if(status==='searching') summary.textContent=searchState.results.length?'正在核对最新结果…':'正在搜索…';
  else if(searchState.results.length) summary.textContent=`${searchState.results.length}${searchState.truncated?'+':''} 条 · ${Math.max(0,Math.round(searchState.elapsedMs||0))} ms`;
  else summary.textContent=searchState.query?'没有找到结果':'等待搜索';
  if(searchState.partial){
    const retry=document.createElement('button');
    retry.type='button';
    retry.id='retryFullIndex';
    retry.textContent='重试全盘';
    retry.onclick=()=>loadFileSearchStatus({force:true});
    summary.replaceChildren('Windows 索引（部分） · '+summary.textContent+' · ',retry);
  }
  // The same in-memory rows may follow an index status or an error screen.
  // Keep DOM nodes only when those rows are still mounted.
  if(!keepRows||(searchState.results.length&&!list.querySelector('.file-row'))) renderFileSearchResults();
}

let fileRowTemplate;
function createFileRow(){
  if(!fileRowTemplate){
    const row=fileRowTemplate=document.createElement('div');
    row.className='file-row file-grid';
    row.draggable=true;
    const button=(name,title)=>'<button class="file-action" data-file-action="'+name+'" title="'+title+
      '" aria-label="'+title+'">'+fileActionIcon(name)+'</button>';
    row.innerHTML='<div class="file-primary"><span class="file-kind-icon"></span>'+
      '<span class="file-name-wrap"><span class="file-name"></span><span class="file-extension"></span></span></div>'+
      '<div class="file-path file-col-path"></div><div class="file-size file-col-size"></div>'+
      '<div class="file-modified file-col-modified"></div><div class="file-actions">'+
      button('open','打开')+button('reveal','定位到文件夹')+button('copy','复制文件')+'</div>';
  }
  const row=fileRowTemplate.cloneNode(true);
  const [primary,folder,size,modified,actions]=row.children;
  const [icon,labels]=primary.children;
  const [name,extension]=labels.children;
  row.parts={primary,icon,name,extension,folder,size,modified,buttons:[...actions.children]};
  return row;
}
function bindFileRow(row,index){
  const item=state.fileSearch.results[index];
  const parts=row.parts, icon=parts.icon;
  const kind=item.kind==='folder'?'folder':fileSearchResultType(item);
  const key=kind==='image'||kind==='video'?fileThumbnailKey(item):'';
  if(row.title!==item.path&&row.contains(document.activeElement)) document.activeElement.blur();
  row.title=item.path||'';
  row.dataset.fileIndex=index;
  for(const button of parts.buttons) button.dataset.fileIndex=index;
  row.classList.toggle('selected',index===state.fileSearch.selectedIndex);
  if(parts.kind!==kind||parts.key!==key){
    parts.kind=kind;
    parts.key=key;
    parts.primary.querySelector('.file-preview-unavailable')?.remove();
    icon.className='file-kind-icon '+kind;
    icon.innerHTML=fileSearchIcon(item.kind,kind);
    delete icon.dataset.thumbnailLoaded;
    if(key){
      icon.dataset.fileThumbnailKey=key;
      icon.dataset.fileThumbnailPath=item.path||'';
    }else{
      delete icon.dataset.fileThumbnailKey;
      delete icon.dataset.fileThumbnailPath;
    }
  }
  parts.name.textContent=item.name||item.path||'';
  parts.extension.textContent=kind==='folder'?'文件夹':(String(item.name||'').split('.').pop()||'文件').toUpperCase();
  parts.folder.textContent=item.directory||'';
  parts.size.textContent=formatFileSize(item.size);
  parts.modified.textContent=formatFileModified(item.modifiedAt);
}

function renderFileSearchResults(){
  hideFileThumbnailPreview();
  const searchState=state.fileSearch;
  const list=$('#fileResultList');
  if(!list) return;
  if(!searchState.results.length){ list.fileWindow=null; fileThumbnailNodes.clear(); }
  if(searchState.engineStatus==='searching' && !searchState.results.length){
    list.innerHTML=fileSearchStateMarkup('loading','正在搜索','');
    return;
  }
  if(!searchState.query){
    list.innerHTML=fileSearchStateMarkup('idle','输入关键词','');
    return;
  }
  if(!searchState.results.length){
    list.innerHTML=searchState.partial
      ?fileSearchStateMarkup('idle','Windows 索引中没有匹配项','目前只搜索部分目录的文件名。全盘索引恢复后会自动重查。')
      :fileSearchStateMarkup('idle','没有找到结果','请尝试更短的文件名或切换文件类型');
    return;
  }
  const total=searchState.results.length;
  const start=Math.max(0,Math.min(total-1,Math.floor(list.scrollTop/FILE_RESULT_ROW_HEIGHT))-FILE_RESULT_OVERSCAN);
  const thumbnailRange=fileThumbnailWindowRange(list,total);
  const end=Math.min(total,Math.max(start+FILE_RESULT_WINDOW_SIZE,thumbnailRange.end));
  searchState.virtualStart=start;
  searchState.virtualEnd=end;
  const previous=list.fileWindow;
  mountRowWindow(list,{start,end,count:total,height:FILE_RESULT_ROW_HEIGHT,spacer:'virtual-spacer',
    previous:previous?.rows===searchState.results?previous:null,create:createFileRow,bind:bindFileRow});
  list.fileWindow={start,end,rows:searchState.results};
  fileThumbnailNodes.clear();
  for(const row of list.children){
    const key=row.parts?.key;
    if(!key) continue;
    const icons=fileThumbnailNodes.get(key);
    if(icons) icons.push(row.parts.icon);
    else fileThumbnailNodes.set(key,[row.parts.icon]);
    if(fileThumbnailUnavailableKeys.has(key)) markFileThumbnailUnavailable(key);
  }
  scheduleVisibleFileThumbnails();
}

function stopFileSearchPolling(){
  clearTimeout(state.fileSearch.statusPollTimer);
  state.fileSearch.statusPollTimer=null;
}

function pollFileSearchStatus(){
  stopFileSearchPolling();
  const search=state.fileSearch;
  if(state.view!=='search') return;
  if(search.engineStatus==='indexing'){
    search.statusPollTimer=setTimeout(()=>loadFileSearchStatus({force:true}),1200);
  }else if(search.partial){
    const id=search.statusId;
    search.statusPollTimer=setTimeout(async()=>{
      const request=search.requestId;
      let result;
      try{ result=await api.getFileSearchStatus(true); }catch{}
      if(id!==search.statusId||state.view!=='search'||!search.partial) return;
      if(request!==search.requestId||!result?.ready||result.partial) return pollFileSearchStatus();
      search.partial=false;
      search.engineStatus='ready';
      scheduleFileSearch({immediate:true});
    },5000);
  }
}

async function loadFileSearchStatus({force=false}={}){
  stopFileSearchPolling();
  const search=state.fileSearch;
  if(!force && ['ready','searching','checking','initializing'].includes(search.engineStatus)) return search.engineStatus;
  const id=++search.statusId;
  if(search.engineStatus!=='indexing'){
    const mounted=!force&&search.results.length&&search.query===$('#fileSearchInput')?.value.trim()
      &&$('#fileResultList .file-row');
    search.engineStatus='checking';
    search.message='正在连接本机索引';
    if(mounted) $('#fileSearchSummary').textContent='正在核对最新结果…';
    else renderFileSearch();
  }
  let result;
  try{
    result=await api.getFileSearchStatus(force);
  }catch(error){
    result={status:'error',message:'无法连接本机文件索引，请稍后重试'};
  }
  if(id!==search.statusId || state.view!=='search') return;
  if(search.engineStatus==='indexing' && result?.status==='indexing' && search.message===result.message){
    pollFileSearchStatus();
    return 'indexing';
  }
  search.engineStatus=result?.status||'error';
  search.partial=!!result?.partial;
  search.message=result?.message||'';
  if(search.partial) pollFileSearchStatus();
  if(result?.ready && $('#fileSearchInput')?.value.trim()){
    scheduleFileSearch({immediate:true});
    return 'ready';
  }
  renderFileSearch();
  if(search.engineStatus==='indexing') pollFileSearchStatus();
  return search.engineStatus;
}

async function initializeFileSearch(){
  const confirmed=await showConfirmModal({
    title:'启用极速全盘搜索',
    message:'Windows 会弹出一次系统授权窗口，用于安装本机文件名索引服务。索引只记录文件名、路径、大小和修改时间，不读取或上传文件内容。',
    confirmText:'继续启用',
  });
  if(!confirmed || state.view!=='search') return;
  const id=++state.fileSearch.statusId;
  state.fileSearch.engineStatus='initializing';
  state.fileSearch.message='请在 Windows 授权窗口中选择“是”';
  renderFileSearch();
  let result;
  try{
    result=await api.initializeFileSearch();
  }catch(error){
    result={status:'error',message:'文件索引初始化失败，请确认系统授权后重试。'};
  }
  if(id!==state.fileSearch.statusId || state.view!=='search') return;
  state.fileSearch.engineStatus=result?.status||'error';
  state.fileSearch.partial=!!result?.partial;
  state.fileSearch.message=result?.message||'';
  if(result?.status==='needs-initialization'){
    state.fileSearch.engineStatus='error';
    state.fileSearch.message='未完成系统授权，极速全盘搜索尚未启用。';
  }
  renderFileSearch();
  if(state.fileSearch.engineStatus==='indexing'||state.fileSearch.partial) pollFileSearchStatus();
  if(result?.ready){
    $('#fileSearchInput')?.focus();
    scheduleFileSearch({immediate:true});
  }
}

// Retain only a few, short-lived in-memory result pages. A preview never
// substitutes for a fresh query, even if the last page was complete.
const recentFileSearches=new Map();
const filePreviewCollator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
function fileSearchKey(search,query){
  return [search.type,search.sort,search.direction,query].join('\n');
}

function rememberFileResults(search){
  const key=fileSearchKey(search,search.query);
  recentFileSearches.delete(key);
  recentFileSearches.set(key,{at:performance.now(),query:search.query,rows:search.results,
    type:search.type,sort:search.sort,direction:search.direction});
  while(recentFileSearches.size>16) recentFileSearches.delete(recentFileSearches.keys().next().value);
}

function previewFileResults(search,query){
  const now=performance.now();
  for(const [key,entry] of recentFileSearches){
    if(now-entry.at>30000) recentFileSearches.delete(key);
  }
  const exact=recentFileSearches.get(fileSearchKey(search,query));
  if(exact) return exact.rows;
  // Don't guess how Everything/Spotlight interpret paths, operators or quotes.
  const literal=/^[\p{L}\p{N}._-]+$/u;
  const lower=query.toLowerCase();
  let best=[],origin=null;
  for(const entry of Array.from(recentFileSearches.values()).reverse()){
    if(entry.type!==search.type&&entry.type!=='all') continue;
    const sameQuery=entry.query===query;
    if(!sameQuery){
      if(!literal.test(query)||!literal.test(entry.query)) continue;
      const prior=entry.query.toLowerCase();
      if(!lower.startsWith(prior)&&!prior.startsWith(lower)) continue;
    }
    const hits=entry.rows.filter(item=>{
      if(!sameQuery&&!String(item.name||'').toLowerCase().includes(lower)) return false;
      if(entry.type===search.type||search.type===item.kind) return true;
      return item.kind==='file'&&fileSearchResultType(item)===search.type;
    });
    if(hits.length>best.length){best=hits;origin=entry;}
    if(best.length>=300) break;
  }
  // Sort only the small matching preview. Everything or Spotlight still
  // determines the final order and can return matches beyond the cached page.
  if(origin&&(origin.sort!==search.sort||origin.direction!==search.direction)){
    const key={path:'directory',name:'name',size:'size',modified:'modifiedAt'}[search.sort];
    const numeric=search.sort==='modified'||search.sort==='size';
    const direction=search.direction==='desc'?-1:1;
    best.sort((a,b)=>{
      const order=numeric?Number(a[key]??-1)-Number(b[key]??-1):filePreviewCollator.compare(a[key]||'',b[key]||'');
      return direction*(order||filePreviewCollator.compare(a.path,b.path));
    });
  }
  return best;
}

function sameFileResults(a,b){
  return a===b||(a.length===b.length&&a.every((r,i)=>r.path===b[i].path&&r.kind===b[i].kind
    &&r.directory===b[i].directory&&r.mediaKind===b[i].mediaKind
    &&r.size===b[i].size&&r.modifiedAt===b[i].modifiedAt&&r.name===b[i].name&&r.fileType===b[i].fileType));
}

function scheduleFileSearch({immediate=false}={}){
  const search=state.fileSearch;
  const query=String($('#fileSearchInput')?.value||'').trim();
  const key=fileSearchKey(search,query);
  // An IME commit can emit compositionend, input and Enter together.
  if(query&&search.engineStatus==='searching'&&search.pendingKey===key
    &&(!immediate||!search.debounceTimer)) return;
  const busy=search.engineStatus==='searching'&&!search.debounceTimer;
  if(search.previewOnly&&search.engineStatus==='error') search.engineStatus='ready';
  search.previewOnly=false;
  clearTimeout(search.debounceTimer);
  clearTimeout(search.clickTimer);
  search.debounceTimer=null;
  search.requestId+=1;
  search.pendingKey=key;
  search.query=query;
  // On re-entry the previous rows may still be mounted during a status check.
  // Once the input or filter changes, only that check should resume the search.
  if(!query||search.engineStatus==='checking'){
    hideFileThumbnailPreview();
    resetFileThumbnailQueue();
    search.results=[];
    search.truncated=false;
    search.selectedIndex=-1;
    search.virtualStart=-1;
    if(search.engineStatus==='searching') search.engineStatus='ready';
    if(!query) Promise.resolve(api.cancelFileSearch()).catch(()=>{});
    renderFileSearch();
    return;
  }
  if(['ready','searching'].includes(search.engineStatus)){
    const preview=previewFileResults(search,query);
    const unchanged=sameFileResults(search.results,preview)&&(!preview.length||!!$('#fileResultList .file-row'));
    const wasSearching=search.engineStatus==='searching';
    search.engineStatus='searching';
    search.truncated=false;
    if(!unchanged||(!wasSearching&&!preview.length)){
      hideFileThumbnailPreview();
      resetFileThumbnailQueue();
      search.results=preview;
      search.selectedIndex=preview.length?0:-1;
      search.virtualStart=-1;
      $('#fileResultList').scrollTop=0;
      renderFileSearch();
    }else{
      renderFileSearch({keepRows:true});
    }
  }
  const now=performance.now();
  // A short first-key grace period absorbs navigation. Once results are
  // coming back faster than typing there is no need for another delay.
  const elapsed=now-search.lastInputAt;
  const delay=busy&&elapsed<160 ? 32 : elapsed>200 ? 10 : 0;
  search.lastInputAt=now;
  if(immediate) void runFileSearch();
  else search.debounceTimer=setTimeout(runFileSearch,delay);
}

async function runFileSearch(){
  const search=state.fileSearch;
  search.debounceTimer=null;
  const query=search.query;
  if(!query || state.view!=='search') return;
  if(search.engineStatus!=='ready' && search.engineStatus!=='searching'){
    // Only the pending status request may resume the latest input.
    if(!['checking','initializing','indexing'].includes(search.engineStatus)) await loadFileSearchStatus({force:true});
    return;
  }
  const requestId=++search.requestId;
  let result;
  try{
    result=await api.searchFiles(query,{type:search.type,sort:search.sort,direction:search.direction,limit:300});
  }catch(error){
    result={status:'error',message:'搜索服务暂时不可用，请稍后重试'};
  }
  if(requestId!==search.requestId || state.view!=='search') return;
  search.pendingKey='';
  search.engineStatus=result?.status==='canceled'?'ready':result?.status||'error';
  search.partial=!!result?.partial;
  search.message=result?.message||'';
  // Do not erase a matching page on a slow-index timeout or pass an old
  // preview off as a fresh result. A new query always recomputes its rows.
  search.previewOnly=result?.status==='error'&&search.results.length>0;
  const rows=search.previewOnly?search.results:(result?.status==='ready'&&Array.isArray(result.results)?result.results:[]);
  const keepRows=rows.length>0&&sameFileResults(search.results,rows);
  if(!keepRows){
    const selected=search.results[search.selectedIndex]?.path;
    const next=selected?rows.findIndex(item=>item.path===selected):-1;
    // Keep keyboard selection on the same file as the preview is replaced.
    resetFileThumbnailQueue();
    search.results=rows;
    search.selectedIndex=rows.length?Math.max(0,next):-1;
    const list=$('#fileResultList');
    if(list) list.scrollTop=next<0?0:Math.min(list.scrollTop,Math.max(0,rows.length*FILE_RESULT_ROW_HEIGHT-list.clientHeight));
  }
  search.truncated=!!result?.truncated;
  search.elapsedMs=Number(result?.elapsedMs||0);
  if(result?.status==='ready'&&!search.partial) rememberFileResults(search);
  renderFileSearch({keepRows});
  if(search.engineStatus==='indexing'||search.partial) pollFileSearchStatus();
}

async function performFileSearchAction(action,index,clickedPath=''){
  clearTimeout(state.fileSearch.clickTimer);
  state.fileSearch.clickTimer=null;
  // The index may have changed during the single/double-click delay.
  const item=clickedPath?state.fileSearch.results.find(row=>row.path===clickedPath):state.fileSearch.results[Number(index)];
  if(!item?.path) return;
  try{
    if(action==='copy'){
      const copied=api.copyFileToClipboard
        ? await api.copyFileToClipboard(item.path,'copy','')
        : await api.copyText(item.path);
      toast(copied===false?'复制失败':(item.kind==='folder'?'文件夹已复制':'文件已复制'));
      return;
    }
    if(action==='reveal'){
      const shown=await api.showItemInFolder(item.path);
      if(!shown) toast('文件已移动或无法定位');
      return;
    }
    const opened=await api.openPath(item.path);
    if(!opened) toast('文件已移动或无法打开');
  }catch(error){
    toast('文件已移动或操作失败');
  }
}

function selectFileSearchResult(index,{ensureVisible=false}={}){
  const total=state.fileSearch.results.length;
  if(!total) return;
  const next=Math.max(0,Math.min(total-1,Number(index)||0));
  const previous=state.fileSearch.selectedIndex;
  state.fileSearch.selectedIndex=next;
  const list=$('#fileResultList');
  if(ensureVisible && list){
    const top=next*FILE_RESULT_ROW_HEIGHT;
    const bottom=top+FILE_RESULT_ROW_HEIGHT;
    if(top<list.scrollTop) list.scrollTop=top;
    else if(bottom>list.scrollTop+list.clientHeight) list.scrollTop=bottom-list.clientHeight;
  }
  const nextRow=list?.querySelector(`[data-file-index="${next}"]`);
  // The old selection may survive in the overlap even if the next row
  // is outside the mounted window. Clear it before moving any nodes.
  if(previous!==next) list?.querySelector(`[data-file-index="${previous}"]`)?.classList.remove('selected');
  if(!list||!nextRow){
    renderFileSearchResults();
    return;
  }
  nextRow.classList.add('selected');
}
