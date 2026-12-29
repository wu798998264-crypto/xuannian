const MEDIA_FAVORITE_ORDER_KEY='xuannian.media.favorite-order.v1';

function loadMediaFavoriteOrders(){
  try{
    const value=JSON.parse(localStorage.getItem(MEDIA_FAVORITE_ORDER_KEY)||'{}');
    if(!value||typeof value!=='object'||Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([,names])=>Array.isArray(names)).map(([key,names])=>[
      key,
      [...new Set(names.map(name=>String(name||'').trim()).filter(Boolean))].slice(0,10000),
    ]));
  }catch{
    return {};
  }
}

function saveMediaFavoriteOrders(){
  try{ localStorage.setItem(MEDIA_FAVORITE_ORDER_KEY,JSON.stringify(state.media.favoriteOrders||{})); }catch{}
}

function mediaFavoriteOrderKey(kind,collection=''){
  return `${['video','audio','image'].includes(kind)?kind:'video'}\n${String(collection||'')}`;
}

function orderedFavoriteItems(items,kind,collection=''){
  const key=mediaFavoriteOrderKey(kind,collection);
  const saved=Array.isArray(state.media.favoriteOrders?.[key])?state.media.favoriteOrders[key]:[];
  // A legacy loose file and a managed file can share a basename. Never
  // collapse either of them into the other when restoring a saved order.
  if (!saved.length) return items.slice();
  const ranks = new Map(saved.map((name, index) => [name, index]));
  const groups = new Array(saved.length + 1);
  for (const item of items) (groups[ranks.get(item.name) ?? saved.length] ??= []).push(item);
  return groups.flat();
}

function updateMediaFavoriteOrder(kind,collection,names){
  const key=mediaFavoriteOrderKey(kind,collection);
  state.media.favoriteOrders[key]=[...new Set((names||[]).map(name=>String(name||'').trim()).filter(Boolean))];
  saveMediaFavoriteOrders();
  state.media.renderVersion+=1;
}

function moveMediaFavoriteOrder(item,targetCollection,targetPath=''){
  if(!item) return;
  const kind=['video','audio','image'].includes(item.kind)?item.kind:'video';
  const sourceCollection=String(item.collection||'');
  const target=String(targetCollection||'');
  const sourceKey=mediaFavoriteOrderKey(kind,sourceCollection);
  const targetKey=mediaFavoriteOrderKey(kind,target);
  const sourceNames=(state.media.favoriteOrders[sourceKey]||orderedFavoriteItems(
    state.media.items.filter(candidate=>candidate.location==='favorites'&&candidate.kind===kind&&String(candidate.collection||'')===sourceCollection),
    kind,
    sourceCollection,
  ).map(candidate=>candidate.name)).filter(name=>name!==item.name);
  state.media.favoriteOrders[sourceKey]=sourceNames;
  const targetName=String(targetPath||'').split(/[\\/]/).pop()||item.name;
  const targetNames=(state.media.favoriteOrders[targetKey]||orderedFavoriteItems(
    state.media.items.filter(candidate=>candidate.location==='favorites'&&candidate.kind===kind&&String(candidate.collection||'')===target),
    kind,
    target,
  ).map(candidate=>candidate.name)).filter(name=>name!==targetName);
  targetNames.push(targetName);
  state.media.favoriteOrders[targetKey]=targetNames;
  saveMediaFavoriteOrders();
  state.media.renderVersion+=1;
}

function appendMediaFavoriteOrder(kind,collection,targetPath=''){
  const key=mediaFavoriteOrderKey(kind,collection);
  const name=String(targetPath||'').split(/[\\/]/).pop();
  if(!name) return;
  const names=(state.media.favoriteOrders[key]||[]).filter(item=>item!==name);
  names.push(name);
  state.media.favoriteOrders[key]=names;
  saveMediaFavoriteOrders();
  state.media.renderVersion+=1;
}

function removeMediaFavoriteOrder(item) { removeMediaFavoriteOrders([item]); }

function removeMediaFavoriteOrders(items) {
  const removed = new Map();
  for (const item of items) {
    if (!item) continue;
    const key = mediaFavoriteOrderKey(item.kind, item.collection);
    if (!removed.has(key)) removed.set(key, new Set());
    removed.get(key).add(item.name);
  }
  for (const [key, names] of removed) {
    const previous = state.media.favoriteOrders[key];
    if (previous) state.media.favoriteOrders[key] = previous.filter(name => !names.has(name));
  }
  if (removed.size) {
    saveMediaFavoriteOrders();
    state.media.renderVersion++;
  }
}

function renameMediaFavoriteOrderCollection(kind,currentName,nextName){
  const currentKey=mediaFavoriteOrderKey(kind,currentName);
  const nextKey=mediaFavoriteOrderKey(kind,nextName);
  if(state.media.favoriteOrders[currentKey]) state.media.favoriteOrders[nextKey]=state.media.favoriteOrders[currentKey];
  delete state.media.favoriteOrders[currentKey];
  saveMediaFavoriteOrders();
  state.media.renderVersion+=1;
}

function renderMediaKindSelector(){
  const {kind,tab}=state.media;
  $('#mediaView').dataset.workspace=tab==='portal'?kind:tab;
  $$('#mediaNav .media-tab').forEach(button=>{
    const selected=tab==='portal'?button.dataset.mediaKind===kind:button.dataset.mediaTab===tab;
    button.classList.toggle('active',selected);
    if(selected) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  $$('[data-media-launcher]').forEach(element=>{element.hidden=element.dataset.mediaLauncher!==kind;});
}

// The two online shortcuts always go to their inputs. Local filters are owned
// by the individual list, independent of the active parser or music search.
function setMediaKind(kind){
  const next=kind==='audio'?'audio':'video';
  const changed=state.media.kind!==next;
  state.media.kind=next;
  if(changed) clearMediaManualPortal(next);
  setMediaTab('portal',{focus:true});
}

function setMediaTab(tab,{focus=false}={}){
  if(!['portal','downloads','favorites'].includes(tab)) tab='portal';
  clearTimeout(state.media.clickTimer);
  if(state.media.downloadsExpanded) setMediaTasksExpanded(false);
  state.media.tab=tab;
  if(tab!=='portal'||state.media.kind!=='audio') $('#mediaMusicPlayerAudio')?.pause();
  renderMediaKindSelector();
  $$('[data-media-panel]').forEach(panel=>panel.classList.toggle('active',panel.dataset.mediaPanel===tab));
  startMediaRefreshTimer();
  if(tab==='portal'){
    renderMediaPortalWorkspace();
  }else{
    renderMediaLists();
    refreshMediaLibrary({quiet:state.media.loaded,passive:true});
  }
  renderMediaBrowserState();
  if(focus&&tab==='portal'&&!mediaBrowserShouldShow()){
    const field=$(state.media.kind==='video'?'#mediaVideoInput':'#mediaMusicInput');
    field?.focus({preventScroll:true});
    field?.select();
  }
}

function mediaLocalKind(tab){
  return state.media.localKinds[tab]||'all';
}

function setMediaLocalKind(tab,kind){
  if(!['downloads','favorites'].includes(tab)||!['all','video','audio','image'].includes(kind)) return;
  clearTimeout(state.media.clickTimer);
  state.media.localKinds[tab]=kind;
  const select=document.querySelector('[data-media-filter="'+tab+'"]');
  if(select) select.value=kind;
  resetMediaListViewport(tab);
  if(tab==='favorites') renderMediaCollections();
  renderMediaList(tab,{force:true});
}

function mediaCollectionsFor(location,kind=mediaLocalKind(location)){
  const collections=state.media.collections?.[location]?.[kind];
  return Array.isArray(collections)?collections:[];
}

function activeMediaCollection(location,kind=mediaLocalKind(location)){
  // null = all folders, '' = only uncategorized files.
  return state.media.activeCollections?.[location]?.[kind]??null;
}

function setActiveMediaCollection(location,collection,owner=mediaLocalKind(location)){
  const kind=mediaLocalKind(location);
  state.media.activeCollections[location][kind]=collection===null?null:String(collection||'');
  if(kind==='all') state.media.allCollectionKind=collection?owner:'all';
  resetMediaListViewport(location);
  renderMediaCollections(location);
  renderMediaList(location,{force:true});
}

async function showMediaCollectionPicker(kind=state.media.kind){
  if(!state.media.loaded) await refreshMediaLibrary({quiet:true});
  while(true){
    const collections=mediaCollectionsFor('favorites',kind);
    const choice=await new Promise(resolve=>{
      showModal(`
        <div class="modal-header"><h3>选择收藏夹</h3><button class="modal-close" id="closeModal">×</button></div>
        <label class="modal-message" for="mediaCollectionPicker">收藏到</label>
        <select id="mediaCollectionPicker">
          <option value="">未分类</option>
          ${collections.map(name=>`<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}
        </select>
        <button class="modal-option media-picker-create" id="createMediaCollectionFromPicker" type="button"><span>＋ 新建分类</span><span>›</span></button>
        <div class="modal-actions"><button class="ghost-btn" id="cancelModal">取消</button><button class="black-btn" id="confirmModal">确定收藏</button></div>`);
      const finish=modalAnswer(resolve,null);
      $('#createMediaCollectionFromPicker').onclick=()=>finish('__create_media_collection__');
      $('#confirmModal').onclick=()=>finish(String($('#mediaCollectionPicker')?.value||''));
      setTimeout(()=>$('#mediaCollectionPicker')?.focus(),30);
    });
    if(choice!=='__create_media_collection__') return choice;
    const name=await showTextInputModal({title:'新建收藏夹',label:`${mediaKindLabel(kind)}收藏夹名称`,confirmText:'新建'});
    if(!name) continue;
    const result=await api.createMediaCollection('favorites',kind,name);
    toast(result?.ok?'收藏夹已新建':(result?.reason||'新建失败'));
    if(!result?.ok) continue;
    await refreshMediaLibrary({quiet:true});
    return String(result.name||name);
  }
}

// Retain only the current library revision, never an unbounded set of
// search queries. Sorting a folder is independent of typing in its search box.
let mediaIndex;
const mediaSearch = createTextSearch(item => [[item.name, item.path, item.directory, item.collection].join('\0')]);
function mediaViews() {
  const { items, renderVersion } = state.media;
  if (mediaIndex?.items !== items || mediaIndex.version !== renderVersion) {
    mediaIndex = { items, version: renderVersion, orders: new Map(), totals: new Map() };
  }
  return mediaIndex;
}

function mediaGroupCounts(location, kind) {
  const cache = mediaViews().totals;
  const key = location + '/' + kind;
  if (cache.has(key)) return cache.get(key);
  const counts = { total: 0, loose: 0, totals: new Map() };
  for (const item of state.media.items) {
    if (item.location !== location || (kind !== 'all' && item.kind !== kind)) continue;
    if (!['video', 'audio', 'image'].includes(item.kind)) continue;
    counts.total++;
    if (!item.collection) counts.loose++;
    const id = mediaFavoriteOrderKey(item.kind, item.collection);
    counts.totals.set(id, (counts.totals.get(id) || 0) + 1);
  }
  cache.set(key, counts);
  return counts;
}

function filteredMediaItems(tab) {
  const location = tab === 'favorites' ? 'favorites' : 'downloads';
  const kind = mediaLocalKind(location);
  const collection = location === 'favorites' ? activeMediaCollection(location) : null;
  const folderKind = kind === 'all' ? state.media.allCollectionKind : kind;
  const query = String($(location === 'favorites' ? '#mediaFavoritesSearch' : '#mediaDownloadsSearch')?.value || '').trim().toLowerCase();
  const sort = state.media.sort[location];
  const source = state.media.items;
  const index = mediaViews();
  const group = JSON.stringify([location, kind, collection, folderKind, sort]);
  const key = JSON.stringify([index.version, group, query]);
  const cached = state.media.filtered[location];
  if (cached?.source === source && cached.key === key) return cached.items;
  if (!index.orders.has(group)) {
    if (index.orders.size >= 12) index.orders.delete(index.orders.keys().next().value);
    index.orders.set(group, orderedMediaView(location, kind, collection, folderKind, sort));
  }
  const rows = index.orders.get(group);
  const candidates = cached?.rows === rows && cached.query && query.startsWith(cached.query) ? cached.items : rows;
  const items = query ? candidates.filter(mediaSearch(query)) : rows;
  state.media.filtered[location] = { source, key, items, rows, query };
  return items;
}

function orderedMediaView(location, kind, collection, folderKind, sort) {
  let items=state.media.items.filter(item=>{
    if(item.location!==location||!['audio','video','image'].includes(item.kind)||(kind!=='all'&&item.kind!==kind)) return false;
    if(collection!==null&&(String(item.collection||'')!==collection||(folderKind!=='all'&&item.kind!==folderKind))) return false;
    return true;
  });
  if(location==='favorites'&&sort==='custom'){
    // Preserve the order within every existing typed folder, also in the mixed view.
    const groups=new Map();
    for(const item of items){
      const k=mediaFavoriteOrderKey(item.kind,item.collection);
      if(!groups.has(k)) groups.set(k,{items:[],index:0});
      groups.get(k).items.push(item);
    }
    let orderChanged=false;
    for(const [key,group] of groups){
      const first=group.items[0];
      group.items=orderedFavoriteItems(group.items,first.kind,first.collection);
      const saved=state.media.favoriteOrders[key];
      if(!saved||saved.length!==group.items.length||group.items.some((item,i)=>item.name!==saved[i])){
        state.media.favoriteOrders[key]=group.items.map(item=>item.name);
        orderChanged=true;
      }
    }
    if(orderChanged) saveMediaFavoriteOrders();
    items=items.map(item=>{
      const group=groups.get(mediaFavoriteOrderKey(item.kind,item.collection));
      return group.items[group.index++];
    });
  }else{
    const sign=sort==='oldest'?1:-1;
    items.sort((a,b)=>sign*((Number(a.modifiedAt)||0)-(Number(b.modifiedAt)||0)));
  }
  return items;
}

function mediaBatchState(tab,kind=mediaLocalKind(tab)){
  return state.media.batchDelete[tab][kind];
}

function mediaBatchItems(tab,kind=mediaLocalKind(tab)){
  return state.media.items.filter(item=>item.location===tab&&['video','audio','image'].includes(item.kind)&&(kind==='all'||item.kind===kind)&&item.path);
}

function selectedMediaBatchItems(tab,kind=mediaLocalKind(tab)){
  const batch=mediaBatchState(tab,kind);
  return mediaBatchItems(tab,kind).filter(item=>batch.selectedPaths.has(item.path));
}
