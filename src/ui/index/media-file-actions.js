async function handleMediaListContextMenu(event,tab){
  const row=event.target.closest('[data-media-row]');
  if(!row) return;
  const item=mediaItemAt(tab,row.dataset.mediaRow);
  if(!item?.path) return;
  event.preventDefault();
  clearTimeout(state.media.clickTimer);
  if(mediaBatchState(tab).active){
    toggleMediaBatchSelection(tab,item.path);
    return;
  }
  const action=await api.showItemContextMenu('media',{
    location:tab,
    audio:isLibraryAudio(item),playing:isLibraryPlaying(item.path),
    favorite:!!item.favorite,
    canFavorite:!(item.lyrics||/\.lrc$/i.test(String(item.name||item.path||''))),
    collection:item.collection||'',
    collections:tab==='favorites'?mediaCollectionsFor('favorites',item.kind):[],
  });
  if(!action) return;
  if(action==='batch-delete'){
    startMediaBatchDelete(tab,item.path);
    return;
  }
  if(action.startsWith('move:')){
    const collection=action.slice(5);
    const result=await api.moveLocalMedia(item.path,tab,collection);
    if(result?.ok&&!result.unchanged&&tab==='favorites') moveMediaFavoriteOrder(item,collection,result.path);
    toast(result?.ok?(result.unchanged?'文件已在当前收藏夹':'文件已移动'):(result?.reason||'移动失败'));
    if(result?.ok) await refreshMediaLibrary({quiet:true});
    return;
  }
  await performMediaAction(action,tab,row.dataset.mediaRow,item);
}

function clearMediaFavoriteDragState(){
  clearTimeout(state.media.dragCleanupTimer);
  state.media.dragCleanupTimer=null;
  state.media.draggedFavoritePath='';
  state.media.draggedFavoriteSourceCollection='';
  state.media.draggedFavoriteNativeStarted=false;
  $$('#mediaFavoriteCollections .media-collection.drop-target').forEach(button=>button.classList.remove('drop-target'));
  $$('#mediaDownloadsList .media-row.dragging,#mediaFavoritesList .media-row.dragging,#mediaFavoritesList .media-row.drop-before,#mediaFavoritesList .media-row.drop-after').forEach(row=>row.classList.remove('dragging','drop-before','drop-after'));
}

async function beginNativeFileDrag(event,filePath,row,taskId){
  event.preventDefault();
  event.stopPropagation();
  clearTimeout(state.media.clickTimer);
  row?.classList.add('dragging');
  try{
    const started=await api.startFileDrag?.(filePath,taskId);
    if(started===false) toast('无法拖出文件，请检查文件是否还在原位置');
  }catch{ toast('文件拖拽失败，请重试'); }
  finally{
    row?.classList.remove('dragging');
    if(taskId&&state.view==='media') refreshMediaLibrary({quiet:true,force:true});
  }
}

function handleMediaFileDragStart(event,tab){
  if(mediaBatchState(tab).active){ event.preventDefault(); return; }
  if(event.target.closest('[data-media-action]')){ event.preventDefault(); return; }
  const row=event.target.closest('[data-media-row]');
  const item=mediaItemAt(tab,row?.dataset.mediaRow);
  if(!row||!item?.path){ event.preventDefault(); return; }
  clearTimeout(state.media.clickTimer);
  if(tab==='favorites'){
    state.media.draggedFavoritePath=item.path;
    state.media.draggedFavoriteSourceCollection=String(item.collection||'');
    state.media.draggedFavoriteNativeStarted=false;
    row.classList.add('dragging');
    try{
      event.dataTransfer?.setData('text/x-xuannian-media-path',item.path);
      event.dataTransfer?.setData('text/plain',item.path);
      if(event.dataTransfer) event.dataTransfer.effectAllowed='copyMove';
    }catch{}
  }else{
    return beginNativeFileDrag(event,item.path,row,item.taskId);
  }
  clearTimeout(state.media.dragCleanupTimer);
  state.media.dragCleanupTimer=setTimeout(clearMediaFavoriteDragState,10000);
}

function handleMediaFavoriteWindowDragLeave(event){
  if(!state.media.draggedFavoritePath||state.media.draggedFavoriteNativeStarted||event.relatedTarget) return;
  const outside=event.clientX<=0||event.clientY<=0||event.clientX>=window.innerWidth-1||event.clientY>=window.innerHeight-1;
  if(!outside) return;
  state.media.draggedFavoriteNativeStarted=true;
  Promise.resolve(api.startFileDrag?.(state.media.draggedFavoritePath)).catch(()=>{});
}

function clearMediaFavoriteRowDropTargets(){
  $$('#mediaFavoritesList .media-row.drop-before,#mediaFavoritesList .media-row.drop-after').forEach(row=>row.classList.remove('drop-before','drop-after'));
}

function handleMediaFavoriteListDragOver(event){
  const target=event.target.closest('[data-media-row]');
  if(!target||!state.media.draggedFavoritePath||target.dataset.mediaPath===state.media.draggedFavoritePath) return;
  event.preventDefault();
  if(event.dataTransfer) event.dataTransfer.dropEffect='move';
  clearMediaFavoriteRowDropTargets();
  const after=event.clientY>target.getBoundingClientRect().top+target.getBoundingClientRect().height/2;
  target.classList.add(after?'drop-after':'drop-before');
}

function handleMediaFavoriteListDragLeave(event){
  if(event.currentTarget.contains(event.relatedTarget)) return;
  clearMediaFavoriteRowDropTargets();
}

function reorderMediaFavorites(sourcePath,targetPath,placeAfter=false){
  const source=state.media.items.find(item=>item.location==='favorites'&&item.path===sourcePath);
  const target=state.media.items.find(item=>item.location==='favorites'&&item.path===targetPath);
  if(!source||!target) return false;
  const collection=String(source.collection||'');
  const kind=source.kind;
  if(kind!==target.kind||collection!==String(target.collection||'')){
    toast('请在同一类型的收藏夹内调整顺序');
    return false;
  }
  const items=orderedFavoriteItems(
    state.media.items.filter(item=>item.location==='favorites'&&item.kind===kind&&String(item.collection||'')===collection),
    kind,
    collection,
  );
  const sourceIndex=items.findIndex(item=>item.path===sourcePath);
  const targetIndex=items.findIndex(item=>item.path===targetPath);
  if(sourceIndex<0||targetIndex<0||sourceIndex===targetIndex) return false;
  const [movedItem]=items.splice(sourceIndex,1);
  let insertion=items.findIndex(item=>item.path===targetPath);
  if(insertion<0) insertion=items.length;
  else if(placeAfter) insertion+=1;
  items.splice(insertion,0,movedItem);
  state.media.sort.favorites='custom';
  updateMediaFavoriteOrder(kind,collection,items.map(item=>item.name));
  resetMediaListViewport('favorites');
  renderMediaList('favorites',{force:true});
  return true;
}

function handleMediaFavoriteListDrop(event){
  const target=event.target.closest('[data-media-row]');
  const sourcePath=state.media.draggedFavoritePath||event.dataTransfer?.getData?.('text/x-xuannian-media-path')||'';
  if(!target||!sourcePath){ clearMediaFavoriteDragState(); return; }
  event.preventDefault();
  const placeAfter=target.classList.contains('drop-after')||event.clientY>target.getBoundingClientRect().top+target.getBoundingClientRect().height/2;
  const changed=reorderMediaFavorites(sourcePath,target.dataset.mediaPath||'',placeAfter);
  clearMediaFavoriteDragState();
  if(changed) toast('收藏顺序已调整');
}

function handleMediaFavoriteDragOver(event){
  const target=event.target.closest('[data-media-collection]');
  if(!target||!state.media.draggedFavoritePath) return;
  event.preventDefault();
  event.dataTransfer.dropEffect='move';
  $$('#mediaFavoriteCollections .media-collection.drop-target').forEach(button=>button.classList.toggle('drop-target',button===target));
}

function handleMediaFavoriteDragLeave(event){
  if(event.currentTarget.contains(event.relatedTarget)) return;
  $$('#mediaFavoriteCollections .media-collection.drop-target').forEach(button=>button.classList.remove('drop-target'));
}

async function handleMediaFavoriteDrop(event){
  const target=event.target.closest('[data-media-collection]');
  const filePath=state.media.draggedFavoritePath||event.dataTransfer?.getData?.('text/x-xuannian-media-path')||'';
  if(!target||!filePath){ clearMediaFavoriteDragState(); return; }
  event.preventDefault();
  const collection=target.dataset.mediaCollection||'';
  const item=state.media.items.find(candidate=>candidate.path===filePath);
  if(!item||item.location!=='favorites'||(target.dataset.folderKind&&target.dataset.folderKind!==item.kind)){
    clearMediaFavoriteDragState();
    toast('请拖到相同文件类型的收藏夹');
    return;
  }
  const result=await api.moveLocalMedia(filePath,'favorites',collection);
  if(result?.ok&&!result.unchanged&&item) moveMediaFavoriteOrder(item,collection,result.path);
  clearMediaFavoriteDragState();
  toast(result?.ok?(result.unchanged?'文件已在当前收藏夹':'文件已移动到目标收藏夹'):(result?.reason||'移动失败'));
  if(result?.ok) await refreshMediaLibrary({quiet:true});
}

async function createMediaCollectionFor(location){
  let kind=mediaLocalKind(location);
  if(kind==='all'){
    kind=await new Promise(resolve=>{
      showModal(`<div class="modal-header"><h3>新建收藏夹</h3><button class="modal-close" id="closeModal">×</button></div>
        <p class="modal-message">选择要存放的文件类型</p>
        <button class="modal-option" data-folder-type="audio">音乐收藏夹<span>›</span></button>
        <button class="modal-option" data-folder-type="image">图片收藏夹<span>›</span></button>
        <button class="modal-option" data-folder-type="video">视频收藏夹<span>›</span></button>`);
      const finish=modalAnswer(resolve,'');
      $$('[data-folder-type]').forEach(button=>button.onclick=()=>finish(button.dataset.folderType));
    });
  }
  if(!kind) return;
  const name=await showTextInputModal({title:'新建收藏夹',label:`${mediaKindLabel(kind)}收藏夹名称`,confirmText:'新建'});
  if(!name) return;
  const result=await api.createMediaCollection(location,kind,name);
  toast(result?.ok?'收藏夹已新建':(result?.reason||'新建失败'));
  if(result?.ok){
    await refreshMediaLibrary({quiet:true,force:true});
    setActiveMediaCollection(location,result.name,kind);
  }
}

async function handleMediaCollectionContextMenu(event,location){
  const button=event.target.closest('[data-media-collection]');
  const name=button?.dataset.mediaCollection||'';
  if(!button||!name) return;
  const kind=button.dataset.folderKind;
  if(!['audio','video','image'].includes(kind)) return;
  event.preventDefault();
  const action=await api.showItemContextMenu('media-folder',{name});
  if(action==='open-folder'){
    const result=await api.openMediaCollection(location,kind,name);
    if(!result?.ok) toast(result?.reason||'打开收藏夹失败');
    return;
  }
  if(action==='rename'){
    const next=await showTextInputModal({title:'修改收藏夹名称',label:'收藏夹名称',value:name,confirmText:'保存'});
    if(!next||next===name) return;
    const result=await api.renameMediaCollection(location,kind,name,next);
    toast(result?.ok?'收藏夹名称已修改':(result?.reason||'修改失败'));
    if(result?.ok){
      if(location==='favorites') renameMediaFavoriteOrderCollection(kind,name,result.name);
      setActiveMediaCollection(location,result.name,kind);
      await refreshMediaLibrary({quiet:true});
    }
    return;
  }
  if(action==='delete'){
    const confirmed=await showConfirmModal({title:'删除收藏夹',message:`确定删除收藏夹「${name}」吗？其中的文件和子文件夹会安全移出该分类，不会被删除。`,confirmText:'删除收藏夹',danger:true});
    if(!confirmed) return;
    const sourceOrder=location==='favorites'
      ? orderedFavoriteItems(state.media.items.filter(item=>item.location==='favorites'&&item.kind===kind&&String(item.collection||'')===name),kind,name).map(item=>item.name)
      : [];
    const result=await api.deleteMediaCollection(location,kind,name);
    toast(result?.ok?(result.preserved?`收藏夹已删除，${result.preserved} 项内容已安全移出`:'收藏夹已删除'):(result?.reason||'删除失败'));
    if(result?.ok){
      if(location==='favorites'){
        const targetKey=mediaFavoriteOrderKey(kind,'');
        state.media.favoriteOrders[targetKey]=[
          ...(state.media.favoriteOrders[targetKey]||[]).filter(item=>!sourceOrder.includes(item)),
          ...sourceOrder,
        ];
        delete state.media.favoriteOrders[mediaFavoriteOrderKey(kind,name)];
        saveMediaFavoriteOrders();
        state.media.renderVersion+=1;
      }
      setActiveMediaCollection(location,null);
      await refreshMediaLibrary({quiet:true});
    }
  }
}

async function browseMediaSettingPath(kind){
  const input=$(kind==='favorite'?'#settingMediaFavoritePath':'#settingMediaDownloadPath');
  const current=input?.value||(kind==='favorite'?state.media.favoritePath:state.media.downloadPath);
  const selected=await api.selectMediaFolder(kind,current);
  if(!selected) return;
  if(input) input.value=selected;
  toast('路径已选择，点击保存设置后生效');
}

async function openMediaSettingPath(kind){
  const input=$(kind==='favorite'?'#settingMediaFavoritePath':'#settingMediaDownloadPath');
  const target=input?.value||(kind==='favorite'?state.media.favoritePath:state.media.downloadPath);
  if(!target||!await api.openPath(target,'',kind==='favorite'?'favorites':'downloads')) toast('目录暂时无法打开');
}

async function switchView(view,{skipCoach=false}={}){
  if(!['clipboard','notes','search','media','stickies','settings','about'].includes(view)) view='clipboard';
  if(view===state.view){
    if(!skipCoach) showPageCoach(view);
    return;
  }
  const previousView=state.view;
  hidePageCoach();
  if(previousView==='search' && view!=='search'){
    stopFileSearchPolling();
    state.fileSearch.statusId+=1;
    state.fileSearch.engineStatus='idle';
    clearTimeout(state.fileSearch.debounceTimer);
    state.fileSearch.debounceTimer=null;
    state.fileSearch.pendingKey='';
    clearTimeout(state.fileSearch.clickTimer);
    hideFileThumbnailPreview();
    resetFileThumbnailQueue();
    state.fileSearch.requestId+=1;
    Promise.resolve(api.cancelFileSearch()).catch(()=>{});
  }
  if(previousView==='clipboard'&&view!=='clipboard') compactClipboardViewForBackground();
  if(previousView==='media'&&view!=='media'){
    if(mediaPlayback.loading) stopLibraryAudio();
    mediaPlayback.request++;
    $('#mediaInlineAudio')?.pause();
    $('#mediaMusicPlayerAudio')?.pause();
    if(state.media.downloadsExpanded) setMediaTasksExpanded(false);
    stopMediaRefreshTimer();
    api.setMediaBrowserBounds({},false);
  }
  if(previousView==='settings' && view!=='settings') renderSettings();
  state.view=view;
  positionToast();
  $$('.nav-btn[data-view]').forEach(btn=>btn.classList.toggle('active', btn.dataset.view===view));
  $$('.view').forEach(v=>v.classList.remove('active'));
  $(`#${view}View`).classList.add('active');
  if(view==='clipboard') renderClipboardFilters(), renderClipboard();
  if(view==='notes') renderNoteProjects(), renderNotes();
  if(view==='search'){
    const search=state.fileSearch;
    // A status check on re-entry must not blink or replace the previous rows.
    // If there is no recent preview, let loadFileSearchStatus draw its own state.
    if(search.query&&previewFileResults(search,search.query).length){
      renderFileSearch({keepRows:true});
      scheduleVisibleFileThumbnails();
    }else if(search.engineStatus==='idle'){
      search.results=[];
      search.selectedIndex=-1;
      search.virtualStart=-1;
    }
    loadFileSearchStatus();
    setTimeout(()=>$('#fileSearchInput')?.focus(),60);
  }
  if(view==='media'){
    updateMediaVideoProvider();
    setMediaTab(state.media.tab,{focus:true});
  }
  if(view==='stickies') renderStickyProjects(), renderStickyNotes();
  if(view==='settings') renderSettings();
  if(!skipCoach){
    pageCoachTimer=setTimeout(()=>{
      pageCoachTimer=null;
      if(state.view===view) showPageCoach(view);
    },120);
  }
}
