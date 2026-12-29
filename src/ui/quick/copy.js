let copyingSelection = false;
async function copyAndPaste(copy) {
  if (copyingSelection) return false;
  copyingSelection = true;
  try {
    if (await copy() !== true) {
      toast('复制失败，请检查原文件是否仍在。');
      return false;
    }
    if (api.pasteClipboardToActiveTarget) return await api.pasteClipboardToActiveTarget();
    api.hideQuickPanel?.();
    return true;
  } catch {
    toast('无法完成复制，请重试。');
    return false;
  } finally {
    copyingSelection = false;
  }
}

function copyRecord(item) {
  if (!item) return;
  const files = recordFiles(item);
  const text = copyContent(item.content);
  const caption = text !== '图片内容' && !files.includes(text) ? text : '';
  const fileImage = item.type === 'image' && files.length && (files.length > 1 || item.fileBacked !== false || caption);
  if ((item.type === 'file' || fileImage) && files.length && api.copyFileToClipboard) {
    return copyAndPaste(() => api.copyFileToClipboard(files, item.clipboardAction === 'cut' ? 'cut' : 'copy', caption));
  }
  if (item.type === 'image' && item.preview && api.copyImage) return copyAndPaste(() => api.copyImage(item.preview));
  if (text) return copyAndPaste(() => api.copyText?.(item.content));
}

function showPicker(title, options, onPick){
  $('#pickerTitle').textContent=title;
  $('#pickerList').innerHTML=options.length ? options.map(item=>`<button class="picker-option" data-pick="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>`).join('') : '<div class="empty">暂无分类</div>';
  $('#picker').classList.add('show');
  $$('[data-pick]').forEach(btn=>btn.onclick=async(event)=>{
    event.stopPropagation();
    $('#picker').classList.remove('show');
    await onPick(btn.dataset.pick);
  });
}
function showQuickConfirm(title,message,confirmText='删除'){
  return new Promise(resolve=>{
    $('#pickerTitle').textContent=title;
    $('#pickerList').innerHTML=`<div class="empty" style="min-height:54px">${escapeHtml(message)}</div><div class="picker-actions"><button id="cancelQuickConfirm">取消</button><button class="primary" id="confirmQuickAction">${escapeHtml(confirmText)}</button></div>`;
    $('#picker').classList.add('show');
    const finish=(value)=>{ $('#picker').classList.remove('show'); resolve(value); };
    $('#cancelQuickConfirm').onclick=()=>finish(false);
    $('#confirmQuickAction').onclick=()=>finish(true);
  });
}
async function saveRecordToProject(recordId, projectId, titleOverride=''){
  const record=state.records.find(item=>item.id===recordId);
  if(!record || !projectId || !api.addNote) return;
  await api.addNote(notePayloadFromRecord(record,projectId,titleOverride));
  await loadData();
}
async function ensureStickyForRecord(recordId){
  const existing=stickyNoteForRecord(recordId);
  if(existing) return existing;
  const record=state.records.find(item=>item.id===recordId);
  if(!record || !api.addStickyNote) return null;
  state.stickyNotes=await api.addStickyNote(stickyPayloadFromRecord(record));
  return stickyNoteForRecord(recordId) || state.stickyNotes[0] || null;
}
async function toggleRecordPin(recordId){
  const note=await ensureStickyForRecord(recordId);
  if(!note || !api.toggleStickyNote) return;
  const result=await api.toggleStickyNote(note.id);
  if(result?.reason){
    toast(result.reason);
  }else if(result?.pinned){
    state.pinnedIds.add(note.id);
  }else{
    state.pinnedIds.delete(note.id);
  }
  renderRecords();
}
function showFavoriteTitleDialog(recordId, projectId){
  const record=state.records.find(item=>item.id===recordId);
  if(!record) return;
  $('#pickerTitle').textContent='设置收藏标题';
  $('#pickerList').innerHTML=`<input class="picker-input" id="favoriteTitleInput" value="" placeholder="收藏标题，不填则不显示" /><div class="picker-actions"><button id="cancelFavoriteTitle">取消</button><button class="primary" id="confirmFavoriteTitle">保存</button></div>`;
  $('#picker').classList.add('show');
  $('#cancelFavoriteTitle').onclick=()=>$('#picker').classList.remove('show');
  $('#confirmFavoriteTitle').onclick=async()=>{
    const title=$('#favoriteTitleInput').value.trim();
    $('#picker').classList.remove('show');
    await saveRecordToProject(recordId, projectId, title);
  };
  setTimeout(()=>$('#favoriteTitleInput')?.select(),0);
}
function favoriteRecord(recordId){
  showPicker('收藏到分类', state.projects.map(item=>({id:item.id,name:item.name})), (projectId)=>showFavoriteTitleDialog(recordId, projectId));
}

const imageSrc = attachmentImageSrc;
function pathFileName(value=''){
  const raw=String(value||'');
  const clean=raw.replace(/^file:\/\/\/?/i,'').split('?')[0];
  try{
    return decodeURIComponent(clean.split(/[\\/]/).pop() || clean || '文件');
  }catch{
    return clean.split(/[\\/]/).pop() || clean || '文件';
  }
}
function isFolderLikePath(value=''){
  const name=pathFileName(value);
  return !!value && !/\.[^.\s\\/]+$/.test(name);
}
