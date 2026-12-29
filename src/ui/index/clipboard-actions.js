function renderCurrentView(){
  if(state.view==='clipboard'){
    renderClipboardFilters();
    renderClipboard();
  }else if(state.view==='notes'){
    renderNoteProjects();
    renderNotes();
  }else if(state.view==='search'){
    renderFileSearch();
  }else if(state.view==='media'){
    if(state.media.tab!=='portal') renderMediaLists();
  }else if(state.view==='stickies'){
    renderStickyProjects();
    renderStickyNotes();
  }else if(state.view==='settings'){
    renderSettings();
  }
}

function renderAll(){
  renderCurrentView();
}

function renderClipboardFilters(){
  $$('#clipboardFilters .chip').forEach(btn=>btn.classList.toggle('active', btn.dataset.type===state.clipType));
}

function selectedClipboardBatchIds(){
  const existingIds=new Set(state.records.map(item=>item.id));
  return [...state.clipboardBatchDelete.selectedIds].filter(id=>existingIds.has(id));
}

function renderClipboardBatchActions(){
  const batch=state.clipboardBatchDelete;
  const start=$('#startClipboardBatchDelete');
  if(!batch.active && start && !start.hidden){
    if(start.disabled!==!state.records.length) start.disabled=!state.records.length;
    return;
  }
  const selectedCount=batch.active?selectedClipboardBatchIds().length:0;
  const selectAll=$('#selectAllClipboardBatchDelete');
  const cancel=$('#cancelClipboardBatchDelete');
  const confirm=$('#confirmClipboardBatchDelete');
  const visibleIds=batch.active?filteredRecords().map(item=>item.id):[];
  const allVisibleSelected=visibleIds.length>0&&visibleIds.every(id=>batch.selectedIds.has(id));
  $('#clipboardView')?.classList.toggle('clipboard-batch-mode',batch.active);
  updateBatchButtons(batch,{start,selectAll,cancel,confirm},state.records.length,visibleIds.length,allVisibleSelected,selectedCount,'剪切板记录');
}

function startClipboardBatchDelete(initialRecordId=''){
  const batch=state.clipboardBatchDelete;
  batch.active=true;
  batch.busy=false;
  if(initialRecordId&&state.records.some(item=>item.id===initialRecordId)) batch.selectedIds.add(initialRecordId);
  batch.revision+=1;
  state.clipboardRenderSnapshot=null;
  renderClipboardBatchActions();
  if(state.view==='clipboard') renderClipboard();
}

function toggleClipboardBatchSelectAll(){
  const batch=state.clipboardBatchDelete;
  if(!batch.active||batch.busy) return;
  const visibleIds=filteredRecords().map(item=>item.id);
  if(!visibleIds.length) return;
  const allVisibleSelected=visibleIds.every(id=>batch.selectedIds.has(id));
  visibleIds.forEach(id=>{
    if(allVisibleSelected) batch.selectedIds.delete(id);
    else batch.selectedIds.add(id);
  });
  batch.revision+=1;
  state.clipboardRenderSnapshot=null;
  renderClipboardBatchActions();
  if(state.view==='clipboard') renderClipboard();
}

function cancelClipboardBatchDelete(){
  const batch=state.clipboardBatchDelete;
  if(batch.busy) return;
  batch.active=false;
  batch.selectedIds.clear();
  batch.revision+=1;
  state.clipboardRenderSnapshot=null;
  renderClipboardBatchActions();
  if(state.view==='clipboard') renderClipboard();
}

function toggleClipboardBatchSelection(recordId){
  const batch=state.clipboardBatchDelete;
  if(!batch.active||batch.busy||!state.records.some(item=>item.id===recordId)) return;
  if(batch.selectedIds.has(recordId)) batch.selectedIds.delete(recordId);
  else batch.selectedIds.add(recordId);
  batch.revision+=1;
  state.clipboardRenderSnapshot=null;
  const card=[...document.querySelectorAll('[data-record-card]')].find(item=>item.dataset.recordCard===recordId);
  const selected=batch.selectedIds.has(recordId);
  card?.classList.toggle('batch-selected',selected);
  if(card) card.title=selected?'点击取消选择':'点击选择';
  card?.querySelector('.clipboard-batch-check')?.classList.toggle('selected',selected);
  card?.querySelector('.clipboard-batch-check')?.setAttribute('aria-checked',String(selected));
  renderClipboardBatchActions();
}

async function confirmClipboardBatchDelete(){
  const batch=state.clipboardBatchDelete;
  const selectedIds=selectedClipboardBatchIds();
  if(batch.busy||!selectedIds.length) return;
  const ok=await showConfirmModal({
    title:'批量删除剪切板记录',
    message:`确定删除已选择的 ${selectedIds.length} 条剪切板记录吗？删除后无法恢复。`,
    confirmText:'确认删除',
    danger:true,
  });
  if(!ok) return;
  batch.busy=true;
  renderClipboardBatchActions();
  try{
    const selectedSet=new Set(selectedIds);
    state.records=await api.saveRecords(state.records.filter(item=>!selectedSet.has(item.id)),selectedIds);
    batch.active=false;
    batch.selectedIds.clear();
    batch.revision+=1;
    state.clipboardFilterCache=null;
    state.clipboardRenderSnapshot=null;
    renderClipboardFilters();
    renderClipboard();
    toast(`已删除 ${selectedIds.length} 条剪切板记录`);
  }catch(error){
    toast('批量删除失败，请稍后重试');
  }finally{
    batch.busy=false;
    renderClipboardBatchActions();
  }
}

const clipboardSearch = createTextSearch(row => [row.content, row.sizeText]);
function filteredRecords(){
  state.clipboardFilterCache = filterLibraryRows(state.clipboardFilterCache, state.records,
    state.clipType, $('#clipboardSearch').value, clipboardSearch,
    row => state.clipType === 'all' || row.type === state.clipType);
  return state.clipboardFilterCache.items;
}

function pathFileName(value=''){
  return String(value || '').split(/[\\/]/).pop() || '文件';
}
function filePathForIcon(itemOrPath=''){
  if(typeof itemOrPath==='string') return itemOrPath;
  return itemOrPath?.path || filePathFromPreview(itemOrPath?.preview || '') || '';
}
function iconPathAttr(itemOrPath=''){
  const value=filePathForIcon(itemOrPath);
  return value ? ` data-icon-path="${escapeHtml(value)}"` : '';
}
function isFolderLikePath(value=''){
  const name=pathFileName(value);
  return !/\.[^.\s\\/]+$/.test(name);
}
function mixedFileCopyWarning(files=[]){
  const list=files.filter(Boolean);
  const hasFolder=list.some(isFolderLikePath);
  if(hasFolder) return '已复制文件夹到系统剪切板。若目标输入框不支持文件夹，请在资源管理器粘贴或压缩后发送。';
  return '';
}
async function warnMixedFileCopy(files=[]){
  const message=mixedFileCopyWarning(files);
  if(message) toast(message);
}
