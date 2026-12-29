function showSaveToNoteModal(recordId){
  state.pendingFavoriteRecordId=recordId;
  const record=state.records.find(x=>x.id===recordId); if(!record) return;
  showModal(`
    <div class="center-title-modal compact-picker">
      <div class="modal-header"><h3>收藏剪切板内容</h3><button class="modal-close" id="closeModal">×</button></div>
      <div class="modal-list" id="saveProjectList">${state.noteProjects.map(p=>`<button class="modal-option" data-pick-project="${escapeHtml(p.id)}"><span class="mini-dot gray">${iconSvg('bookmark')}</span><span>${escapeHtml(p.name)}</span><span>›</span></button>`).join('')}<button class="modal-option" data-create-project-from-favorite="1"><span class="mini-dot gray">＋</span><span>新建分类</span><span>›</span></button></div>
    </div>`);
  $('#closeModal').onclick=closeModal;
  $$('[data-pick-project]').forEach(btn=>btn.onclick=()=>saveRecordToNoteProject(recordId, btn.dataset.pickProject));
  $('[data-create-project-from-favorite]').onclick=()=>showNoteProjectModal(true);
}

async function saveRecordToNoteProject(recordId, projectId){
  const record=state.records.find(x=>x.id===recordId);
  if(!record) return;
  const preset=notePayloadFromRecord(record, projectId);
  state.activeNoteProject=projectId;
  state.pendingFavoriteRecordId=null;
  closeModal();
  renderNoteProjects();
  showNoteEditorModal(null, preset);
}

function showNoteCategoryManager(){ showCategoryManager(false); }
function showStickyCategoryManager(){ showCategoryManager(true); }
function deleteNoteCategory(id){ return deleteCategory(false,id); }
function showCategoryManager(sticky){
  const type=sticky?'sticky':'note';
  const projects=sticky?state.stickyProjects:state.noteProjects;
  showModal(`
    <div class="centered-modal">
      <div class="modal-header"><h3>管理${sticky?'便签':'收藏'}分类</h3><button class="modal-close" id="closeModal">×</button></div>
      <div class="modal-list">${projects.map(item=>`<div class="modal-option modal-category-row"><span>${escapeHtml(item.name)}</span><button class="modal-icon-btn" data-edit-${type}-category="${escapeHtml(item.id)}" title="修改">${iconSvg('edit')}</button><button class="modal-icon-btn danger" data-delete-${type}-category="${escapeHtml(item.id)}" title="删除">${iconSvg('delete')}</button></div>`).join('')}</div>
    </div>`);
  $('#closeModal').onclick=closeModal;
  for(const action of ['edit','delete']){
    const attr='data-'+action+'-'+type+'-category';
    $$('['+attr+']').forEach(button=>button.onclick=()=>{
      const id=button.getAttribute(attr);
      return action==='edit'?showProjectEditor(sticky,id):deleteCategory(sticky,id);
    });
  }
}

async function deleteCategory(sticky,id){
  const key=sticky?'stickyProjects':'noteProjects';
  const active=sticky?'activeStickyProject':'activeNoteProject';
  const label=sticky?'便签':'收藏';
  if(state[key].length<=1){
    await showInfoModal({title:'无法删除',message:'至少需要保留一个'+label+'分类。'});
    return false;
  }
  const item=state[key].find(project=>project.id===id);
  if(!item) return false;
  const ok=await showConfirmModal({title:'删除'+label+'分类', message:`确定删除「${item.name||''}」吗？该分类下的${label}会移动到剩余分类。`,confirmText:'删除',danger:true});
  if(!ok) return false;
  try{
    const remove=sticky?api.deleteStickyProject:api.deleteNoteProject;
    const remaining=await remove(id);
    state[key]=remaining;
    if(!remaining.some(project=>project.id===state[active])) state[active]=remaining[0]?.id||null;
    if(sticky){ state.stickyNotes=await api.getStickyNotes(); renderStickyProjects(); renderStickyNotes(); }
    else{ state.notes=await api.getNotes(); renderNoteProjects(); renderNotes(); }
    const removed=!remaining.some(project=>project.id===id);
    toast(removed?'分类已删除':'请保留至少一个分类');
    return removed;
  }catch{ toast('操作未完成，请刷新分类后重试'); return false; }
}
