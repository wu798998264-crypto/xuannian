const MEDIA_LIBRARY_ROW_HEIGHT=61;
const MEDIA_LIBRARY_OVERSCAN=10;

function resetMediaListRenderRange(tab){
  if(state.media.virtualRanges?.[tab]) state.media.virtualRanges[tab]={key:'',start:-1,end:-1};
}

function resetMediaListViewport(tab){
  const list=$(tab==='favorites'?'#mediaFavoritesList':'#mediaDownloadsList');
  if(list) list.scrollTop=0;
  resetMediaListRenderRange(tab);
}

function scheduleMediaListRender(tab){
  scheduleRenderFrame(`media-${tab}-scroll`,()=>renderMediaList(tab));
}

// Rows have no private event listeners. Keep buttons and SVGs mounted as
// the viewport changes, rebinding every path/index before a row is reused.
function createMediaRow(tab){
  const row=document.createElement('div');
  row.className='media-row';
  row.dataset.mediaList=tab;
  const action=(name,label,svg)=>'<button class="media-row-action" type="button" data-media-action="'+name
    +'" data-media-list="'+tab+'" title="'+label+'" aria-label="'+label+'">'+svg+'</button>';
  const more='<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g></svg>';
  row.innerHTML='<div class="media-primary"><span class="media-name-wrap"><span class="media-name"></span><span class="media-type-label"></span></span></div>'
    +'<div class="media-size"></div><div class="media-date"></div><div class="media-row-actions">'
    +action('open','打开文件',fileActionIcon('open'))+action('favorite','收藏',iconSvg('bookmark'))+action('more','更多操作',more)+'</div>';
  const [primary,size,date,actions]=row.children;
  const [name,detail]=primary.firstElementChild.children;
  const [open,favorite,menu]=actions.children;
  row.parts={primary,size,date,name,detail,open,favorite,menu};
  return row;
}

function bindMediaRow(row,item,index,tab,batch,calendar){
  const p=row.parts;
  const selected=batch.selectedPaths.has(item.path);
  const playing=isLibraryPlaying(item.path);
  const playable=!batch.active&&isLibraryAudio(item);
  const kind=item.lyrics||/\.lrc$/i.test(item.name||item.path||'')?'lyrics':item.kind;
  const mode=playable?'play':kind;
  if(row.dataset.mediaPath!==item.path){
    if(row.contains(document.activeElement)) document.activeElement.blur();
    row.classList.remove('dragging','drop-before','drop-after');
    row.dataset.mediaPath=item.path;
  }
  if(row.dataset.mediaRow!==String(index)){
    row.dataset.mediaRow=index;
    p.open.dataset.mediaIndex=p.favorite.dataset.mediaIndex=p.menu.dataset.mediaIndex=index;
  }
  row.classList.toggle('batch-selectable',batch.active);
  row.classList.toggle('batch-selected',selected);
  row.draggable=!batch.active;
  row.title=batch.active?(selected?'点击取消选择':'点击选择'):item.path;
  if(p.mode!==mode){
    p.icon?.remove();
    const icon=playable ? localAudioButton(item,'data-media-action="play" data-media-list="'+tab+'"')
      : '<span class="media-kind '+escapeHtml(kind)+'">'+mediaKindIcon(kind)+'</span>';
    p.name.parentElement.insertAdjacentHTML('beforebegin',icon);
    p.icon=p.name.parentElement.previousElementSibling;
    p.mode=mode;
  }
  if(playable){
    p.icon.dataset.mediaIndex=index;
    p.icon.dataset.playPath=item.path;
    if(p.icon.getAttribute('aria-pressed')!==String(playing)){
      p.icon.innerHTML=iconSvg(playing?'pause':'play');
      p.icon.setAttribute('aria-pressed',String(playing));
    }
    p.icon.title=playing?'暂停播放':'播放音频';
    p.icon.setAttribute('aria-label',p.icon.title+' · '+(item.name||'音频'));
  }
  if(batch.active){
    if(!p.check){
      p.primary.insertAdjacentHTML('afterbegin','<span class="media-batch-check" role="checkbox"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"></path></svg></span>');
      p.check=p.primary.firstElementChild;
    }
    p.check.title=selected?'取消选择':'选择';
    p.check.classList.toggle('selected',selected);
    p.check.setAttribute('aria-checked',String(selected));
  }else if(p.check){ p.check.remove();p.check=null; }
  const lyrics=kind==='lyrics';
  if(lyrics) p.favorite.remove();
  else if(!p.favorite.parentNode) p.menu.before(p.favorite);
  const starred=tab==='favorites'||!!item.favorite;
  p.favorite.classList.toggle('active',starred);
  p.favorite.title=tab==='favorites'?'取消收藏':starred?'已收藏':'收藏';
  p.favorite.setAttribute('aria-label',p.favorite.title);
  p.open.title=lyrics?'打开歌词':'打开文件';
  p.open.setAttribute('aria-label',p.open.title);
  const format=String(item.name||'').match(/\.([a-z0-9]{2,6})$/i)?.[1]?.toUpperCase();
  p.name.textContent=item.name||'';
  const detail=[format,mediaKindLabel(kind)].filter(Boolean).join(' · ');
  if(p.detail.textContent!==detail) p.detail.textContent=detail;
  p.size.title=item.directory||'';
  p.size.textContent=tab==='favorites'?(item.collection||'未分类'):formatFileSize(item.size);
  const full=p.date.title=formatFileModified(item.modifiedAt);
  const day=full.slice(0,10);
  p.date.textContent=day===calendar.today?'今天 '+full.slice(-5):day===calendar.yesterday?'昨天 '+full.slice(-5)
    : full.startsWith(calendar.year)?full.slice(5):full;
}

const mediaCounts = new WeakMap();
function mediaSummary(items) {
  if (mediaCounts.has(items)) return mediaCounts.get(items);
  const counts={audio:0,video:0,image:0,lyrics:0};
  for (const item of items) counts[item.lyrics || /\.lrc$/i.test(item.name || '') ? 'lyrics' : item.kind]++;
  const text = [counts.audio && counts.audio+' 个音频', counts.video && counts.video+' 个视频',
    counts.image && counts.image+' 张图片', counts.lyrics && counts.lyrics+' 个歌词文件'].filter(Boolean).join('　');
  mediaCounts.set(items, text);
  return text;
}

function renderMediaList(tab,{force=false}={}){
  const prefix=tab==='favorites'?'#mediaFavorites':'#mediaDownloads';
  const list=$(prefix+'List');
  const summary=$(prefix+'Summary');
  if(!list||!summary) return;
  const items=filteredMediaItems(tab);
  const batch=mediaBatchState(tab);
  const query=String($(prefix+'Search')?.value||'').trim();
  const viewportHeight=list.clientHeight||560;
  const key=JSON.stringify([state.media.filtered[tab].key,new Date().toDateString(),items.length,viewportHeight,batch.revision,state.media.loading&&!state.media.loaded]);
  const previous=state.media.virtualRanges[tab];
  const changed=force||previous?.key!==key||previous?.items!==items;
  if(changed){
    list.classList.toggle('batch-mode',batch.active);
    renderMediaBatchActions(tab,items);
    summary.textContent=state.media.loading&&!state.media.loaded?'正在刷新':(batch.active?`已选 ${batch.selectedPaths.size} 项`:`共 ${items.length} 项${query?'匹配':''}`);
    $(prefix+'Counts').textContent=mediaSummary(items);
    const order=state.media.sort[tab];
    const sorter=document.querySelector('[data-media-sort="'+tab+'"]');
    sorter.lastElementChild.textContent=order==='custom'?'↕':(order==='latest'?'↓':'↑');
    sorter.title=order==='custom'?'当前为自定义顺序，点击按时间排序':(order==='latest'?'按时间从早到晚':(tab==='favorites'?'恢复自定义顺序':'按时间从晚到早'));
  }
  if(!items.length){
    if(changed) list.innerHTML=`<div class="media-empty">${state.media.loading&&!state.media.loaded?'正在读取目录':(query?'没有匹配的媒体文件':(tab==='favorites'?'暂无媒体收藏':'这里仅显示通过玄念下载的文件'))}</div>`;
    state.media.virtualRanges[tab]={key,items,start:0,end:0};
    return;
  }
  const height = MEDIA_LIBRARY_ROW_HEIGHT;
  const offset = list.scrollTop;
  const scrollTop = Math.max(0, Math.min(offset, items.length * height - viewportHeight));
  const first = Math.floor(scrollTop / height);
  const last = Math.ceil((scrollTop + viewportHeight) / height);
  // The existing overscan absorbs small wheel/trackpad events. Refill before
  // the viewport runs out, keeping all overlapping buttons and focus intact.
  if (!changed && (previous.start === 0 || previous.start + 3 <= first)
      && (previous.end === items.length || last + 3 <= previous.end)) return;
  const start = Math.max(0, first - MEDIA_LIBRARY_OVERSCAN);
  const end = Math.min(items.length, last + MEDIA_LIBRARY_OVERSCAN);
  const today=new Date();
  const yesterday=new Date(today);
  yesterday.setDate(today.getDate()-1);
  const calendar={today:formatFileModified(today.getTime()).slice(0,10),yesterday:formatFileModified(yesterday.getTime()).slice(0,10),year:today.getFullYear()+'/'};
  mountRowWindow(list,{start,end,count:items.length,height,
    previous:changed?null:previous,spacer:'media-virtual-spacer',
    create:()=>createMediaRow(tab),
    bind:(row,index)=>bindMediaRow(row,items[index],index,tab,batch,calendar),
  });
  state.media.virtualRanges[tab] = { key, items, start, end };
  if (offset !== scrollTop) list.scrollTop = scrollTop;
}

function renderMediaCollections(location='favorites'){
  const list=$('#mediaFavoriteCollections');
  if(!list) return;
  const kind=mediaLocalKind(location);
  const types=kind==='all'?['audio','video','image']:[kind];
  const active=activeMediaCollection(location);
  const owner=kind==='all'?state.media.allCollectionKind:kind;
  const { total, loose, totals } = mediaGroupCounts(location, kind);
  const markup=[
    `<button class="media-collection ${active===null?'active':''}" data-media-all-folders type="button">全部收藏 <small>${total}</small></button>`,
    `<button class="media-collection ${active===''?'active':''}" data-media-collection="" type="button">未分类 <small>${loose}</small></button>`,
    ...types.flatMap(type=>mediaCollectionsFor(location,type).map(name=>{
      const label=mediaKindLabel(type);
      const selected=active===name&&owner===type;
      return `<button class="media-collection ${selected?'active':''}" data-media-collection="${escapeHtml(name)}" data-folder-kind="${type}" type="button" title="${label}收藏夹 · ${escapeHtml(name)}（右键管理）">${mediaKindIcon(type)}<span>${escapeHtml(name)}</span><small>${totals.get(mediaFavoriteOrderKey(type,name))||0}</small></button>`;
    })),
  ].join('');
  if(list._lastMarkup!==markup){
    list.innerHTML=markup;
    list._lastMarkup=markup;
  }
}

function renderMediaLists({force=false}={}){
  const tab=state.media.tab;
  if(tab==='favorites') renderMediaCollections();
  if(tab==='downloads'||tab==='favorites') renderMediaList(tab,{force});
}

let mediaLibraryRead=null;
let mediaLibraryRescan=null;
function refreshMediaLibrary({quiet=false,force=false,passive=false}={}){
  if(mediaLibraryRead){
    // Tab switches and polling can share a scan. A completed download, folder
    // change or manual refresh needs one fresh scan after the current one.
    if(passive) return mediaLibraryRead;
    if(!mediaLibraryRescan){
      mediaLibraryRescan=mediaLibraryRead.then(()=>{
        mediaLibraryRescan=null;
        return refreshMediaLibrary({quiet,force:true});
      });
    }
    return mediaLibraryRescan;
  }
  mediaLibraryRead=readMediaLibrary({quiet,force}).finally(()=>{mediaLibraryRead=null;});
  return mediaLibraryRead;
}

async function readMediaLibrary({quiet,force}){
  const requestId=++state.media.requestId;
  state.media.loading=true;
  if(!quiet) renderMediaLists();
  try{
    const result=await api.listLocalMedia({force:!!force || !quiet,knownRevision:state.media.loaded?state.media.libraryRevision:undefined});
    if(requestId!==state.media.requestId) return;
    const reuse=result?.unchanged===true&&state.media.loaded&&result.revision===state.media.libraryRevision;
    if(result?.unchanged&&!reuse) throw Error('无效的媒体库版本');
    if (!reuse && !Array.isArray(result?.items)) throw Error('媒体目录暂时无法读取');
    const availableIds=reuse?state.media.availableTaskIds:result?.availableTaskIds;
    const groups=downloadGroups();
    if(Array.isArray(availableIds)&&(!reuse||groups.checkedIds!==availableIds)){
      groups.checkedIds=availableIds;
      const available=new Set(availableIds);
      let changed=false;
      for(const task of groups.completed){
        if(!task.path) continue;
        const current=available.has(task.id);
        if(task.available!==current){ task.available=current; changed=true; }
      }
      if(changed&&state.media.downloadsExpanded) renderMediaDownloadBubble();
    }
    const next=reuse?state.media.items:(Array.isArray(result?.items)?result.items:[]);
    if(mediaPlayback.item&&Array.isArray(result?.items)&&!next.some(item=>item.path===mediaPlayback.item.path)
      &&!availableIds?.includes(mediaPlayback.item.taskId)) stopLibraryAudio();
    state.media.libraryRevision=result?.revision;
    state.media.availableTaskIds=availableIds;
    const unchanged=reuse||state.media.loaded&&next.length===state.media.items.length&&next.every((item,i)=>{
      const prev=state.media.items[i];
      return prev.path===item.path&&prev.directory===item.directory&&prev.taskId===item.taskId&&prev.kind===item.kind&&prev.modifiedAt===item.modifiedAt&&prev.size===item.size&&prev.name===item.name&&prev.location===item.location&&prev.collection===item.collection&&prev.favorite===item.favorite&&prev.lyrics===item.lyrics;
    });
    if(!unchanged){
      state.media.items=next;
      state.media.renderVersion+=1;
      pruneMediaBatchSelections();
    }
    state.media.loaded=true;
    state.media.downloadPath=result?.downloadPath||state.media.downloadPath;
    state.media.favoritePath=result?.favoritePath||state.media.favoritePath;
    state.media.collections=result?.collections||state.media.collections;
    for(const location of ['downloads','favorites']){
      for(const kind of ['all','video','audio','image']){
        const active=activeMediaCollection(location,kind);
        const owner=kind==='all'?state.media.allCollectionKind:kind;
        if(active&&!mediaCollectionsFor(location,owner).includes(active)) state.media.activeCollections[location][kind]=null;
      }
    }
  }catch{
    if(!quiet) toast('媒体目录暂时无法读取');
  }finally{
    if(requestId===state.media.requestId){
      state.media.loading=false;
      renderMediaLists();
    }
  }
}

function mediaItemAt(tab,index){
  return filteredMediaItems(tab)[Number(index)]||null;
}

async function performMediaAction(action,tab,index,item=mediaItemAt(tab,index)){
  if(!item?.path) return;
  if(action==='favorite'){
    if(item.lyrics||/\.lrc$/i.test(String(item.name||item.path||''))){ toast('歌词文件不能收藏'); return; }
    if(tab==='favorites'){
      const confirmed=await showConfirmModal({title:'取消收藏',message:`确定取消收藏「${item.name||'这个文件'}」吗？文件会移入系统回收站。`,confirmText:'取消收藏',danger:true});
      if(!confirmed) return;
      releaseLibraryAudio([item.path]);
      const removed=await api.deleteLocalMedia(item.path,'favorites');
      toast(removed?.ok?'已取消收藏':(removed?.reason||'取消收藏失败'));
      if(removed?.ok){
        removeMediaFavoriteOrder(item);
        await refreshMediaLibrary({quiet:true});
      }
      return;
    }
    if(item.favorite){ toast('文件已在收藏目录'); return; }
    const collection=await showMediaCollectionPicker(item.kind);
    if(collection===null) return;
    const result=await api.favoriteLocalMedia(item.path,collection);
    toast(result?.ok?(result.alreadyFavorite?'文件已在收藏目录':'已转存到收藏目录'):(result?.reason||'收藏失败'));
    if(result?.ok){
      appendMediaFavoriteOrder(item.kind,collection,result.path);
      await refreshMediaLibrary({quiet:true});
    }
    return;
  }
  if(['play','copy','cut','reveal'].includes(action)) return runLibraryFileAction(action,item);
  if(action==='delete'){
    const confirmed=await showConfirmModal({title:'删除媒体文件',message:`确定删除「${item.name||'这个文件'}」吗？文件会移入系统回收站。`,confirmText:'删除',danger:true});
    if(!confirmed) return;
    releaseLibraryAudio([item.path]);
    const result=await api.deleteLocalMedia(item.path,tab);
    if(result?.ok&&tab==='favorites') removeMediaFavoriteOrder(item);
    toast(result?.ok?'文件已移入回收站':(result?.reason||'删除失败'));
    await refreshMediaLibrary({quiet:true});
    return;
  }
  await openMediaFile(item.path,item.taskId);
}

async function openMediaFile(filePath,taskId){
  try{
    if(await api.openPath(filePath,taskId)) return;
  }catch{}
  toast('无法打开文件，请检查文件位置和系统默认应用');
  await refreshMediaLibrary({quiet:true,force:true});
}

function handleMediaListClick(event,tab){
  const row=event.target.closest('[data-media-row]');
  const batch=mediaBatchState(tab);
  if(batch.active&&row){
    event.preventDefault();
    event.stopPropagation();
    const item=mediaItemAt(tab,row.dataset.mediaRow);
    if(item?.path) toggleMediaBatchSelection(tab,item.path);
    return;
  }
  const action=event.target.closest('[data-media-action]');
  if(action){
    event.stopPropagation();
    clearTimeout(state.media.clickTimer);
    if(action.dataset.mediaAction==='play'&&event.detail>1) return;
    if(action.dataset.mediaAction==='more') return handleMediaListContextMenu(event,tab);
    performMediaAction(action.dataset.mediaAction,tab,action.dataset.mediaIndex);
    return;
  }
  if(!row) return;
  clearTimeout(state.media.clickTimer);
  if(event.detail>1) return;
  const item=mediaItemAt(tab,row.dataset.mediaRow);
  state.media.clickTimer=setTimeout(()=>performMediaAction('copy',tab,row.dataset.mediaRow,item),220);
}

function handleMediaListDoubleClick(event,tab){
  if(mediaBatchState(tab).active) return;
  if(event.target.closest('[data-media-action]')) return;
  const row=event.target.closest('[data-media-row]');
  if(!row) return;
  clearTimeout(state.media.clickTimer);
  performMediaAction('open',tab,row.dataset.mediaRow);
}
