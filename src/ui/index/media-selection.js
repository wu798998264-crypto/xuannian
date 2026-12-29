function updateBatchButtons(batch,{start,selectAll,cancel,confirm},total,visible,allSelected,selected,unit){
  const file=unit==='文件';
  if(start){
    start.hidden=batch.active;
    start.disabled=!total;
  }
  if(selectAll){
    selectAll.hidden=!batch.active;
    selectAll.disabled=batch.busy||!visible;
    selectAll.textContent=allSelected?'取消全选':'全选';
    selectAll.title=visible?(allSelected?'取消选择':'选择')+'当前筛选结果中的 '+visible+(file?' 个文件':' 条记录'):'当前筛选结果为空';
  }
  if(cancel){
    cancel.hidden=!batch.active;
    cancel.disabled=batch.busy;
  }
  if(confirm){
    confirm.hidden=!batch.active;
    confirm.disabled=batch.busy||!selected;
    confirm.textContent=selected?'确认删除 ('+selected+')':'确认删除';
    confirm.title=selected?'删除已选择的 '+selected+(file?' 个':' 条')+unit:'请先选择要删除的'+unit;
  }
}

function pruneMediaBatchSelections(){
  for(const tab of ['downloads','favorites']){
    for(const kind of ['all','video','audio','image']){
      const batch=mediaBatchState(tab,kind);
      if(!batch.selectedPaths.size) continue;
      const existingPaths=new Set(mediaBatchItems(tab,kind).map(item=>item.path));
      let changed=false;
      for(const filePath of batch.selectedPaths){
        if(existingPaths.has(filePath)) continue;
        batch.selectedPaths.delete(filePath);
        changed=true;
      }
      if(changed) batch.revision+=1;
    }
  }
}

function renderMediaBatchActions(tab,visibleItems=filteredMediaItems(tab)){
  const batch=mediaBatchState(tab);
  const selectedCount=batch.selectedPaths.size;
  const allVisibleSelected=visibleItems.length>0&&visibleItems.every(item=>batch.selectedPaths.has(item.path));
  const selectAll=$(`[data-media-batch-select-all="${tab}"]`);
  const start=$(`[data-media-batch-start="${tab}"]`);
  const cancel=$(`[data-media-batch-cancel="${tab}"]`);
  const confirm=$(`[data-media-batch-confirm="${tab}"]`);
  const panel=$(`[data-media-panel="${tab}"]`);
  panel?.classList.toggle('media-batch-mode',batch.active);
  updateBatchButtons(batch,{start,selectAll,cancel,confirm},visibleItems.length,visibleItems.length,allVisibleSelected,selectedCount,'文件');
}

function startMediaBatchDelete(tab,initialPath=''){
  const batch=mediaBatchState(tab);
  batch.active=true;
  batch.busy=false;
  if(initialPath&&mediaBatchItems(tab).some(item=>item.path===initialPath)) batch.selectedPaths.add(initialPath);
  batch.revision+=1;
  resetMediaListRenderRange(tab);
  renderMediaList(tab,{force:true});
}

function cancelMediaBatchDelete(tab){
  const batch=mediaBatchState(tab);
  if(batch.busy) return;
  batch.active=false;
  batch.selectedPaths.clear();
  batch.revision+=1;
  resetMediaListRenderRange(tab);
  renderMediaList(tab,{force:true});
}

function toggleMediaBatchSelection(tab,filePath){
  const batch=mediaBatchState(tab);
  if(!batch.active||batch.busy||!mediaBatchItems(tab).some(item=>item.path===filePath)) return;
  if(batch.selectedPaths.has(filePath)) batch.selectedPaths.delete(filePath);
  else batch.selectedPaths.add(filePath);
  batch.revision+=1;
  resetMediaListRenderRange(tab);
  renderMediaList(tab,{force:true});
}

function toggleMediaBatchSelectAll(tab){
  const batch=mediaBatchState(tab);
  if(!batch.active||batch.busy) return;
  const visibleItems=filteredMediaItems(tab);
  if(!visibleItems.length) return;
  const allVisibleSelected=visibleItems.every(item=>batch.selectedPaths.has(item.path));
  visibleItems.forEach(item=>{
    if(allVisibleSelected) batch.selectedPaths.delete(item.path);
    else batch.selectedPaths.add(item.path);
  });
  batch.revision+=1;
  resetMediaListRenderRange(tab);
  renderMediaList(tab,{force:true});
}

async function confirmMediaBatchDelete(tab){
  const batch=mediaBatchState(tab);
  const selectedItems=selectedMediaBatchItems(tab);
  if(batch.busy||!selectedItems.length) return;
  const label=tab==='favorites'?'收藏':'已下载';
  const confirmed=await showConfirmModal({
    title:`批量删除${label}文件`,
    message:`确定删除已选择的 ${selectedItems.length} 个${label}文件吗？文件会移入系统回收站。`,
    confirmText:'确认删除',
    danger:true,
  });
  if(!confirmed) return;
  batch.busy=true;
  renderMediaBatchActions(tab);
  try{
    releaseLibraryAudio(selectedItems.map(item=>item.path));
    const result=await api.deleteLocalMediaBatch(selectedItems.map(item=>item.path),tab);
    const deletedPaths=new Set(Array.isArray(result?.deletedPaths)?result.deletedPaths:(result?.ok?selectedItems.map(item=>item.path):[]));
    if(!deletedPaths.size){
      toast(result?.reason||'批量删除失败，请稍后重试');
      return;
    }
    if(tab==='favorites') removeMediaFavoriteOrders(selectedItems.filter(item=>deletedPaths.has(item.path)));
    batch.active=false;
    batch.selectedPaths.clear();
    batch.revision+=1;
    await refreshMediaLibrary({quiet:true});
    const failedCount=Math.max(0,selectedItems.length-deletedPaths.size);
    toast(failedCount?`已删除 ${deletedPaths.size} 个文件，${failedCount} 个未能删除`:`已删除 ${deletedPaths.size} 个文件`);
  }catch{
    toast('批量删除失败，请稍后重试');
  }finally{
    batch.busy=false;
    renderMediaList(tab,{force:true});
  }
}

function mediaKindLabel(kind){
  return ({audio:'音频',video:'视频',image:'图片',lyrics:'歌词'})[kind]||'文件';
}

function mediaKindIcon(kind){
  if(kind==='image') return '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"></rect><circle cx="9" cy="9.5" r="1.6"></circle><path d="m4 17 4-4 3 3 5-6 5 6"></path></svg>';
  if(kind==='video') return '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="m10 9 5 3-5 3Z"></path></svg>';
  if(kind==='lyrics') return '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"></path><path d="M14 2v6h6"></path><path d="M8 13h8"></path><path d="M8 17h6"></path></svg>';
  return '<svg viewBox="0 0 24 24"><path d="M9 18V5l10-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="16" cy="16" r="3"></circle></svg>';
}
