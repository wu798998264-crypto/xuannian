function renderProjects(){
  $('#projectList').innerHTML = state.projects.map(p=>`<button class="project ${p.id===state.projectId?'active':''}" data-project="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`).join('');
  $$('[data-project]').forEach(btn=>btn.onclick=()=>{
    state.projectId=btn.dataset.project;
    $('#noteList').scrollTop=0;
    state.noteVirtualStart=-1;
    renderProjects();
    renderNotes();
  });
}
function renderNoteThumbs(item){
  const attachments=(item?.attachments || []).filter(Boolean).sort((a,b)=>attachmentDisplayRank(a)-attachmentDisplayRank(b));
  if(!attachments.length) return '';
  return `<div class="note-thumbs">${attachments.map(attachment=>{
    const src=imageSrc(attachment);
    const label=escapeHtml(attachment.name || '附件');
    if(attachment.kind==='image' && src){
      return `<span class="note-thumb-item image-only"${attachment.path?` data-attachment-path="${escapeHtml(attachment.path)}"`:''}><img class="quick-previewable" loading="lazy" data-preview-image="${escapeHtml(src)}" src="${escapeHtml(src)}" alt="${label}"></span>`;
    }
    if(attachment.kind==='video' && src){
      return `<span class="note-thumb-item"${attachment.path?` data-attachment-path="${escapeHtml(attachment.path)}"`:''}>${videoThumbMarkup(escapeHtml(src))}<span class="note-thumb-name">${label}</span></span>`;
    }
    const ext=escapeHtml((attachment.ext || String(label).split('.').pop() || (attachment.kind==='audio'?'audio':'file')).slice(0,6));
    return `<span class="note-thumb-item"${attachment.path?` data-attachment-path="${escapeHtml(attachment.path)}"`:''}><span class="file-thumb">${ext}</span><span class="note-thumb-name">${label}</span></span>`;
  }).join('')}</div>`;
}

function filteredQuickNotes(){
  state.noteFilterCache = filterLibraryRows(state.noteFilterCache, state.notes,
    state.projectId, state.quickSearch, quickNoteSearch,
    row => !state.projectId || row.projectId === state.projectId, compareNoteOrder);
  return state.noteFilterCache.items;
}
function renderNotes(){
  resetVideoThumbObserver($('#noteList'));
  const query=normalizedSearch();
  const allItems=filteredQuickNotes();
  const list=$('#noteList');
  const desiredStart=Math.max(0,Math.floor(list.scrollTop/QUICK_NOTE_ROW_HEIGHT)-QUICK_NOTE_OVERSCAN);
  const start=Math.min(desiredStart,Math.max(0,allItems.length-QUICK_NOTE_WINDOW_SIZE));
  const end=Math.min(allItems.length,start+QUICK_NOTE_WINDOW_SIZE);
  const items=allItems.slice(start,end);
  state.noteVirtualStart=start;
  const topSpacer=start ? `<div class="virtual-spacer" style="height:${start*QUICK_NOTE_ROW_HEIGHT}px"></div>` : '';
  const bottomCount=Math.max(0,allItems.length-end);
  const bottomSpacer=bottomCount ? `<div class="virtual-spacer" style="height:${bottomCount*QUICK_NOTE_ROW_HEIGHT}px"></div>` : '';
  list.innerHTML = allItems.length ? `${topSpacer}${items.map(item=>{
    const displayContent=shortPreview(noteDisplayContent(item));
    const title=visibleNoteTitle(item.title);
    return `<div class="item${item.id===state.draggedNoteId?' dragging':''}" data-note="${escapeHtml(item.id)}" title="点击复用，上下拖动调整顺序">
      <div class="bar text"></div>
      <div class="item-main">${title ? `<div class="item-head"><div class="title">${escapeHtml(title)}</div></div>` : ''}${renderNoteThumbs(item)}${displayContent ? `<div class="text">${escapeHtml(displayContent)}</div>` : ''}</div>
      <div class="item-actions"><button class="icon-btn ${state.pinnedIds.has(item.id)?'active':''}" data-pin-note="${escapeHtml(item.id)}" title="${state.pinnedIds.has(item.id)?'取消置顶':'置顶'}">${iconSvg(state.pinnedIds.has(item.id)?'pinOff':'pin')}</button></div>
    </div>`;
  }).join('')}${bottomSpacer}` : `<div class="empty">${query ? '没有匹配的收藏' : '当前分类暂无收藏'}</div>`;
  renderedNotes={notes:state.notes,projects:state.projects,project:state.projectId,records:state.records,query:state.quickSearch};
  $('#noteList').onclick=async(event)=>{
    const pin=event.target.closest('[data-pin-note]');
    if(pin){
      event.stopPropagation();
      const result=await api.toggleStickyNote?.(pin.dataset.pinNote);
      if(result?.pinned) state.pinnedIds.add(pin.dataset.pinNote);
      else state.pinnedIds.delete(pin.dataset.pinNote);
      renderNotes();
      return;
    }
    const card=event.target.closest('[data-note]');
    if(!card) return;
    const item=state.notes.find(x=>x.id===card.dataset.note);
    if(!item) return;
    const files=noteFilePathsForCopy(item);
    if(files.length && api.copyFileToClipboard){
      return copyAndPaste(()=>api.copyFileToClipboard(files,'copy',copyContent(item.content)));
    }
    const image=noteImageSourceForCopy(item);
    if(image && api.copyImage) return copyAndPaste(()=>api.copyImage(image));
    return copyAndPaste(()=>api.copyText?.(item.content || item.title || ''));
  };
  $('#noteList').oncontextmenu=async(event)=>{
    const card=event.target.closest('[data-note]');
    if(!card) return;
    const item=state.notes.find(x=>x.id===card.dataset.note);
    const targetPath=event.target.closest('[data-attachment-path]')?.dataset.attachmentPath
      || noteFilePathsForCopy(item)[0];
    event.preventDefault();
    const action=await api.showItemContextMenu?.('note',{pinned:state.pinnedIds.has(item?.id),hasFile:!!targetPath});
    if(action==='pin'){
      const result=await api.toggleStickyNote?.(item?.id);
      if(result?.pinned) state.pinnedIds.add(item?.id); else state.pinnedIds.delete(item?.id);
      renderNotes();
    }else if(action==='edit'){
      await api.openMainNoteEditor?.(item?.id);
    }else if(action==='delete'){
      if(!await showQuickConfirm('删除收藏',`确定删除「${item?.title||'这条收藏'}」吗？`)) return;
      state.notes=await api.deleteNote(item?.id);
      state.noteFilterCache={source:null,key:'',items:[]};
      renderNotes();
      renderRecords();
    }else if(action==='open'&&targetPath) await api.openPath?.(targetPath);
    else if(action==='reveal'&&targetPath) await api.showItemInFolder?.(targetPath);
  };
  bindVideoThumbnails($('#noteList'));
}
