async function saveCategoryOrder(ids, reorder, update, read) {
  if (reorder) return reorder(ids);
  // Browser preview and older desktop bridges do not have a reorder command.
  for (const [index, id] of ids.entries()) await update(id, { order: index + 1 });
  return read();
}

async function reorderProjectList(kind, draggedId, targetId){
  if(!draggedId || !targetId || draggedId===targetId) return;
  const isNote=kind==='note';
  const projects=orderedProjects(isNote?state.noteProjects:state.stickyProjects);
  const ids=projects.map(item=>item.id);
  const from=ids.indexOf(draggedId);
  const to=ids.indexOf(targetId);
  if(from<0 || to<0) return;
  ids.splice(to,0,ids.splice(from,1)[0]);
  const rows = isNote
    ? await saveCategoryOrder(ids, api.reorderNoteProjects, api.updateNoteProject, api.getNoteProjects)
    : await saveCategoryOrder(ids, api.reorderStickyProjects, api.updateStickyProject, api.getStickyProjects);
  if(isNote){
    state.noteProjects=rows;
    renderNoteProjects();
    renderNotes();
    toast('收藏分类顺序已更新');
  }else{
    state.stickyProjects=rows;
    renderStickyProjects();
    renderStickyNotes();
    toast('便签分类顺序已更新');
  }
}
