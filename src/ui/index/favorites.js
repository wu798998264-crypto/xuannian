function orderedProjects(projects=[]){
  return projects
    .map((item,index)=>({...item,__index:index}))
    .sort((a,b)=>(Number(a.order||0)||a.__index+1)-(Number(b.order||0)||b.__index+1) || a.__index-b.__index);
}

function renderNoteProjects(){
  const wrap=$('#noteProjectList');
  const projects=orderedProjects(state.noteProjects);
  if(!state.activeNoteProject || !projects.some(item=>item.id===state.activeNoteProject)){
    state.activeNoteProject=projects[0]?.id || null;
  }
  wrap.innerHTML=projects.map(p=>`<button class="project-item ${p.id===state.activeNoteProject?'active':''}" draggable="true" data-drag-project="note" data-project-id="${escapeHtml(p.id)}" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</button>`).join('');
  $$('[data-project-id]').forEach(btn=>btn.onclick=()=>{
    state.activeNoteProject=btn.dataset.projectId;
    $('#noteList').scrollTop=0;
    state.noteVirtualStart=-1;
    renderNoteProjects();
    renderNotes();
  });
  $$('[data-project-id]').forEach(btn=>btn.oncontextmenu=async event=>{
    event.preventDefault();
    event.stopPropagation();
    const projectId=btn.dataset.projectId;
    const action=await api.showItemContextMenu('note-category',{canDelete:state.noteProjects.length>1});
    if(action==='rename') showEditNoteCategoryModal(projectId);
    if(action==='delete') await deleteNoteCategory(projectId);
  });
  bindProjectDragSort('note');
}

function renderStickyProjects(){
  const wrap=$('#stickyProjectList');
  if(!wrap) return;
  const projects=orderedProjects(state.stickyProjects);
  if(!state.activeStickyProject || !projects.some(item=>item.id===state.activeStickyProject)){
    state.activeStickyProject=projects[0]?.id || null;
  }
  wrap.innerHTML=projects.map(p=>`<button class="project-item ${p.id===state.activeStickyProject?'active':''}" draggable="true" data-drag-project="sticky" data-sticky-project-id="${escapeHtml(p.id)}" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</button>`).join('');
  $$('[data-sticky-project-id]').forEach(btn=>btn.onclick=()=>{ state.activeStickyProject=btn.dataset.stickyProjectId; renderStickyProjects(); renderStickyNotes(); });
  bindStickyCategoryDropTargets();
  bindProjectDragSort('sticky');
}

const mainNoteSearch = createTextSearch(row => [row.title, row.content, row.note]);
function filteredNotes(){
  state.noteFilterCache = filterLibraryRows(state.noteFilterCache, noteItemsSource(),
    state.activeNoteProject, $('#noteSearch')?.value, mainNoteSearch,
    row => row.projectId === state.activeNoteProject, compareNoteOrder);
  return state.noteFilterCache.items;
}

function filteredStickyNotes(){
  const q=$('#stickySearch') ? $('#stickySearch').value.trim().toLowerCase() : '';
  const projectId=state.activeStickyProject || state.stickyProjects[0]?.id || null;
  return (state.stickyNotes || [])
    .filter(item=>!projectId || item.projectId===projectId || (!item.projectId && projectId===state.stickyProjects[0]?.id))
    .filter(item=>!q || String(item.content||'').toLowerCase().includes(q) || (item.attachments||[]).some(attachment=>String(attachment.name||attachment.path||'').toLowerCase().includes(q)))
    .sort((a,b)=>Number(a.order||9999)-Number(b.order||9999) || Number(b.createdAt||0)-Number(a.createdAt||0));
}

async function deleteNoteById(noteId){
  const item=state.notes.find(note=>note.id===noteId);
  if(!item) return;
  const confirmed=await showConfirmModal({
    title:'删除收藏',
    message:`确定删除「${item?.title || '这条收藏'}」吗？删除后无法恢复。`,
    confirmText:'删除',
    danger:true,
  });
  if(!confirmed) return;
  await backupNoteToClipboard(item);
  if(state.pinnedStickyIds.has(noteId)){
    await api.toggleStickyNote(noteId);
    state.pinnedStickyIds.delete(noteId);
  }
  state.notes=await api.deleteNote(noteId);
  renderNoteProjects();
  renderNotes();
  renderClipboard();
  toast('收藏已删除，内容已写入剪切板');
}

let noteRenderSnapshot=null;
function renderNotes(){
  const list=$('#noteList');
  const allItems=filteredNotes();
  if(state.pendingNoteScrollId){
    const targetIndex=allItems.findIndex(item=>item.id===state.pendingNoteScrollId);
    if(targetIndex>=0) list.scrollTop=targetIndex*NOTE_ROW_HEIGHT;
    state.pendingNoteScrollId='';
  }
  const desiredStart=Math.max(0,Math.floor(list.scrollTop/NOTE_ROW_HEIGHT)-NOTE_WINDOW_OVERSCAN);
  const start=Math.min(desiredStart,Math.max(0,allItems.length-NOTE_WINDOW_SIZE));
  const end=Math.min(allItems.length,start+NOTE_WINDOW_SIZE);
  const minute=Math.floor(Date.now()/60000);
  const pinned=JSON.stringify([...state.pinnedStickyIds].sort());
  const previous=noteRenderSnapshot;
  if(!state.draggedNoteId && previous?.items===allItems && previous.start===start
    && previous.minute===minute && previous.pinned===pinned && list.childElementCount){
    state.noteVirtualStart=start;
    return;
  }
  resetVideoThumbObserver(list);
  releaseNativeFileIconTargets(list);
  const items=allItems.slice(start,end);
  state.noteVirtualStart=start;
  const topSpacer=start ? `<div class="virtual-spacer" style="height:${start*NOTE_ROW_HEIGHT}px"></div>` : '';
  const bottomCount=Math.max(0,allItems.length-end);
  const bottomSpacer=bottomCount ? `<div class="virtual-spacer" style="height:${bottomCount*NOTE_ROW_HEIGHT}px"></div>` : '';
  list.innerHTML=allItems.length ? `${topSpacer}${items.map(item=>{
    const displayContent=cardTextPreview(noteDisplayContent(item));
    const attachments=renderNoteAttachments(item.attachments||[]);
    const title=visibleNoteTitle(item.title);
    return `
    <article class="record copyable draggable-card${item.id===state.draggedNoteId?' dragging':''}" data-note-card="${escapeHtml(item.id)}" title="点击复制，拖动调整顺序或移动分类">
      <div class="type-bar text"></div>
      <div>
        <div class="record-head">${title ? `<span class="note-card-title">${escapeHtml(title)}</span>` : ''}<span class="record-time">${nowText(item.createdAt)}</span></div>
        <div class="note-body">${attachments}${displayContent ? `<div class="record-title" data-copy-note-content="${escapeHtml(item.id)}">${escapeHtml(displayContent)}</div>` : ''}</div>
      </div>
      <div class="record-actions">
        <button class="icon-btn ${state.pinnedStickyIds.has(item.id)?'active':''}" data-pin-note="${escapeHtml(item.id)}" title="${state.pinnedStickyIds.has(item.id)?'取消置顶':'置顶'}">${iconSvg(state.pinnedStickyIds.has(item.id)?'pinOff':'pin')}</button>
        <button class="icon-btn" data-edit-note="${escapeHtml(item.id)}" title="编辑">${iconSvg('edit')}</button>
        <button class="icon-btn" data-delete-note="${escapeHtml(item.id)}" title="删除">${iconSvg('delete')}</button>
      </div>
    </article>`;
  }).join('')}${bottomSpacer}` : `<div class="empty">当前分类暂无收藏，可点击右上角“新建收藏”添加。</div>`;
  list.onclick=async(event)=>{
    if(event.target.closest('.record-actions,.previewable-image')) return;
    const card=event.target.closest('[data-note-card]');
    if(card) await copyNoteById(card.dataset.noteCard);
  };
  list.oncontextmenu=async(event)=>{
    const card=event.target.closest('[data-note-card]');
    if(!card) return;
    const note=allItems.find(item=>item.id===card.dataset.noteCard);
    const targetPath=event.target.closest('[data-attachment-path]')?.dataset.attachmentPath
      || noteFilePathsForCopy(note)[0];
    event.preventDefault();
    const action=await api.showItemContextMenu('note',{pinned:state.pinnedStickyIds.has(note?.id),hasFile:!!targetPath});
    if(action==='pin') await togglePinnedNote(note?.id);
    else if(action==='edit') showNoteEditorModal(note?.id);
    else if(action==='delete') await deleteNoteById(note?.id);
    else if(action==='open'&&targetPath) await api.openPath(targetPath);
    else if(action==='reveal'&&targetPath) await api.showItemInFolder(targetPath);
  };
  $$('[data-edit-note]').forEach(btn=>btn.onclick=(event)=>{
    event.stopPropagation();
    showNoteEditorModal(btn.dataset.editNote);
  });
  $$('[data-pin-note]').forEach(btn=>btn.onclick=async(event)=>{
    event.stopPropagation();
    await togglePinnedNote(btn.dataset.pinNote);
  });
  $$('[data-delete-note]').forEach(btn=>btn.onclick=async(event)=>{
    event.stopPropagation();
    await deleteNoteById(btn.dataset.deleteNote);
  });
  bindVideoThumbnails(list);
  hydrateNativeFileIcons(list);
  noteRenderSnapshot=state.draggedNoteId?null:{items:allItems,start,minute,pinned};
}

function stickyMediaMarkup(attachments=[]){
  const item=sortAttachmentsForDisplay(attachments).find(attachment=>attachment && (
    (attachment.kind==='image' && (attachment.dataUrl || attachment.path || attachment.preview))
    || (attachment.kind==='video' && (attachment.path || attachment.dataUrl || attachment.preview))
    || attachment.path
    || attachment.preview
  ));
  if(!item) return '';
  const label=escapeHtml(attachmentLabel(item));
  if(item.kind==='image' && (item.dataUrl || item.path || item.preview)){
    const src=escapeHtml(attachmentImageSrc(item));
    return `<div class="sticky-card-media"><img loading="lazy" data-sticky-image src="${src}" alt="${label}"></div>`;
  }
  if(item.kind==='video' && (item.path || item.dataUrl || item.preview)){
    return `<div class="sticky-card-media">${videoThumbMarkup(escapeHtml(attachmentImageSrc(item)))}</div>`;
  }
  if(item.kind==='folder' || isFolderLikePath(item.path || item.name || item.preview)){
    return `<div class="sticky-card-media">${folderThumbMarkup(item)}</div>`;
  }
  const ext=(item.ext || String(label).split('.').pop() || 'file').slice(0,8);
  return `<div class="sticky-card-media">${fileThumbMarkup(item,ext)}</div>`;
}

function renderStickyNotes(){
  const list=$('#stickyList');
  if(!list) return;
  resetVideoThumbObserver(list);
  releaseNativeFileIconTargets(list);
  const items=filteredStickyNotes();
  list.innerHTML=items.length ? `<div class="sticky-grid">${items.map(item=>`
    <article class="sticky-card draggable-card ${item.content?'has-text':''} ${(item.attachments||[]).some(a=>a.kind==='image'&&(a.dataUrl||a.path||a.preview))?'has-image':'image-only'}" draggable="true" data-drag-sticky="${escapeHtml(item.id)}" data-sticky-card="${escapeHtml(item.id)}" title="单击复制，双击置顶；长按拖动可排序或移动分类">
      <button class="icon-btn sticky-card-sort ${state.pinnedStickyIds.has(item.id)?'active':''}" data-pin-sticky="${escapeHtml(item.id)}" title="${state.pinnedStickyIds.has(item.id)?'取消置顶':'置顶'}">${iconSvg(state.pinnedStickyIds.has(item.id)?'pinOff':'pin')}</button>
      <div class="sticky-card-actions">
        <button class="icon-btn" data-edit-sticky="${escapeHtml(item.id)}" title="编辑">${iconSvg('edit')}</button>
        <button class="icon-btn" data-delete-sticky="${escapeHtml(item.id)}" title="删除">${iconSvg('delete')}</button>
      </div>
      <div class="sticky-card-content">
        ${item.content ? `<div class="sticky-card-text" data-sticky-text="${escapeHtml(item.id)}" title="单击复制文字">${escapeHtml(item.content)}</div>` : ''}
        ${stickyMediaMarkup(item.attachments || [])}
      </div>
    </article>`).join('')}</div>` : '<div class="empty">当前分类暂无便签，可点击右上角“新建便签”添加。</div>';
  let clickTimer=null;
  $$('[data-sticky-card]').forEach(card=>{
    card.onclick=(event)=>{
      if(event.target.closest('.sticky-card-actions,.sticky-card-sort')) return;
      if(event.target.closest('[data-sticky-image]')){
        clearTimeout(clickTimer);
        clickTimer=setTimeout(()=>copyStickyImageById(card.dataset.stickyCard),160);
        return;
      }
      if(event.target.closest('[data-sticky-text]')){
        clearTimeout(clickTimer);
        clickTimer=setTimeout(()=>copyStickyTextById(card.dataset.stickyCard),160);
        return;
      }
      clearTimeout(clickTimer);
      clickTimer=setTimeout(()=>copyStickyNoteById(card.dataset.stickyCard),220);
    };
    card.ondblclick=(event)=>{
      if(event.target.closest('.sticky-card-actions,.sticky-card-sort')) return;
      clearTimeout(clickTimer);
      event.preventDefault();
      api.openStickyNote(card.dataset.stickyCard).then(result=>{
        if(!result?.ok) toast(result?.reason || '桌面版可打开置顶便签');
      });
    };
  });
  $$('[data-edit-sticky]').forEach(btn=>btn.onclick=(event)=>{
    event.stopPropagation();
    showStickyEditorModal(btn.dataset.editSticky);
  });
  $$('[data-pin-sticky]').forEach(btn=>btn.onclick=(event)=>{
    event.stopPropagation();
    api.toggleStickyNote(btn.dataset.pinSticky).then(result=>{
      if(result?.reason){
        toast(result.reason);
        return;
      }
      if(result?.pinned) state.pinnedStickyIds.add(btn.dataset.pinSticky);
      else state.pinnedStickyIds.delete(btn.dataset.pinSticky);
      renderStickyNotes();
    });
  });
  $$('[data-delete-sticky]').forEach(btn=>btn.onclick=async(event)=>{
    event.stopPropagation();
    const item=state.stickyNotes.find(note=>note.id===btn.dataset.deleteSticky);
    const confirmed=await showConfirmModal({
      title:'删除便签',
      message:`确定删除「${(item?.content || '这条便签').slice(0,24)}」吗？删除后无法恢复。`,
      confirmText:'删除',
      danger:true,
    });
    if(!confirmed) return;
    state.stickyNotes=await api.deleteStickyNote(btn.dataset.deleteSticky);
    renderStickyNotes();
    toast('便签已删除');
  });
  bindStickyDragSort();
  bindVideoThumbnails(list);
  hydrateNativeFileIcons(list);
}

async function copyStickyTextById(id){
  const note=(state.stickyNotes || []).find(item=>item.id===id);
  const text=copyContent(note?.content);
  if(!text){
    toast('这个便签没有文字内容');
    return;
  }
  const copied=await api.copyText(text);
  toast(copied ? '便签文字已复制' : '复制失败');
}

async function copyStickyImageById(id){
  const note=(state.stickyNotes || []).find(item=>item.id===id);
  const image=sortAttachmentsForDisplay(note?.attachments || []).find(item=>item.kind==='image' && (item.dataUrl || item.path || item.preview));
  if(!image || !window.nativeAPI?.copyImage){
    toast('这个便签没有可复制的图片');
    return;
  }
  const copied=await window.nativeAPI.copyImage(attachmentImageSrc(image));
  toast(copied ? '便签图片已复制' : '复制失败');
}

async function copyStickyNoteById(id){
  let note=(state.stickyNotes || []).find(item=>item.id===id);
  if(!note) return;
  note=await noteWithLocalizedCopyAttachments(note,'sticky-notes');
  const text=copyContent(note.content);
  const attachmentFiles=noteFilePathsForCopy(note);
  if(attachmentFiles.length && window.nativeAPI?.copyFileToClipboard){
    const copied=await window.nativeAPI.copyFileToClipboard(attachmentFiles,'copy',text);
    const pasted=copied && await pasteCompositeIfPossible(attachmentFiles, text);
    toast(copied ? (pasted ? '便签文字和附件已粘贴' : '便签附件已复制') : '复制失败');
    return;
  }
  if(text){
    const copied=await api.copyText(text);
    toast(copied ? '便签文字已复制' : '复制失败');
    return;
  }
  const attachments=sortAttachmentsForDisplay(note.attachments || []);
  if(!attachments.length){
    toast('这个便签没有可复制的内容');
    return;
  }
  if(attachments[0].kind==='image' && window.nativeAPI?.copyImage){
    const copied=await window.nativeAPI.copyImage(attachmentImageSrc(attachments[0]));
    if(copied){
      toast('便签图片已复制');
      return;
    }
  }
  await copyAttachment(attachments[0]);
}

async function copyNoteById(id){
  let note=noteItemsSource().find(x=>x.id===id);
  if(!note) return;
  note=await noteWithLocalizedCopyAttachments(note,'notes');
  const filePaths=noteFilePathsForCopy(note);
  if(filePaths.length && window.nativeAPI?.copyFileToClipboard){
    const noteText=copyContent(note.content);
    const copied=await window.nativeAPI.copyFileToClipboard(filePaths, 'copy', noteText);
    if(copied){
      const pasted=await pasteCompositeIfPossible(filePaths, noteText);
      toast(pasted ? '收藏文字和附件已粘贴' : (noteText ? '收藏文字和附件已复制到系统剪切板' : '收藏附件已复制到系统剪切板'));
      await warnMixedFileCopy(filePaths);
      return;
    }
    if(window.nativeAPI.platform==='darwin' && (filePaths.length>1 || noteText)){
      toast('收藏附件复制失败，请重试');
      return;
    }
  }
  const imageSrc=noteImageSourceForCopy(note);
  if(imageSrc && window.nativeAPI?.copyImage){
    const copied=await window.nativeAPI.copyImage(imageSrc);
    if(copied){
      toast('收藏图片已复制到系统剪切板');
      return;
    }
  }
  const copied=await api.copyText(note.content || note.title || '');
  toast(copied ? '收藏已复制' : '复制失败，请检查浏览器剪切板权限');
}

async function backupNoteToClipboard(note){
  if(!note) return false;
  note=await noteWithLocalizedCopyAttachments(note,'notes');
  const filePaths=noteFilePathsForCopy(note);
  const text=copyContent(note.content);
  if(filePaths.length && window.nativeAPI?.copyFileToClipboard){
    return window.nativeAPI.copyFileToClipboard(filePaths, 'copy', text);
  }
  const imageSrc=noteImageSourceForCopy(note);
  if(imageSrc && window.nativeAPI?.copyImage){
    return window.nativeAPI.copyImage(imageSrc);
  }
  if(text || note.title){
    return api.copyText(text || note.title || '');
  }
  return false;
}

async function noteWithLocalizedCopyAttachments(note, scope='notes'){
  const attachments=Array.isArray(note?.attachments) ? note.attachments : [];
  if(!attachments.length) return note;
  const needsLocalization=attachments.some(item=>{
    if(!item) return false;
    if(item.path) return false;
    return item.dataUrl || String(item.preview || '').startsWith('data:');
  });
  if(!needsLocalization) return note;
  try{
    const localized=await api.localizeAttachmentsForCopy(attachments, scope);
    if(Array.isArray(localized) && localized.length){
      return {...note,attachments:localized};
    }
  }catch{}
  return note;
}

async function dropFavoriteNote(draggedId,projectId,slot,destination){
  if(destination){
    const note=state.notes.find(item=>item.id===draggedId);
    if(!note || note.projectId!==projectId || destination===projectId) return;
    const order=state.notes.reduce((max,item)=>item.projectId===destination?Math.max(max,Number(item.order)||0):max,0)+1;
    try{
      state.notes=await api.updateNote(draggedId,{projectId:destination,order});
      renderNoteProjects();
      renderNotes();
      toast('收藏已移动到目标分类');
    }catch{ toast('移动收藏失败，请重试'); }
    return;
  }
  await reorderFavoriteRow(draggedId,projectId,slot,{items:filteredNotes(),state,api,render:renderNotes,toast});
}

function bindStickyDragSort(){
  $$('[data-drag-sticky]').forEach(card=>{
    card.addEventListener('dragstart', event=>{
      if(event.target.closest('button,input,textarea,select,a')){ event.preventDefault(); return; }
      state.draggedStickyId=card.dataset.dragSticky;
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain', state.draggedStickyId);
      card.classList.add('dragging');
      showStickyDragCoachOnce();
    });
    card.addEventListener('dragend', ()=>{
      state.draggedStickyId=null;
      $$('#stickyList .sticky-card').forEach(card=>card.classList.remove('dragging','drag-over'));
      $$('#stickyProjectList .project-item').forEach(item=>item.classList.remove('drag-target'));
    });
  });
  $$('#stickyList .sticky-card').forEach(card=>{
    card.addEventListener('dragover', event=>{
      if(!state.draggedStickyId || state.draggedStickyId===card.dataset.stickyCard) return;
      event.preventDefault();
      card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', ()=>card.classList.remove('drag-over'));
    card.addEventListener('drop', async event=>{
      event.preventDefault();
      card.classList.remove('drag-over');
      const draggedId=state.draggedStickyId || event.dataTransfer.getData('text/plain');
      await reorderVisibleStickyNotes(draggedId, card.dataset.stickyCard);
    });
  });
}

async function reorderVisibleStickyNotes(draggedId, targetId){
  if(!draggedId || !targetId || draggedId===targetId) return;
  const ids=filteredStickyNotes().map(item=>item.id);
  const from=ids.indexOf(draggedId);
  const to=ids.indexOf(targetId);
  if(from<0 || to<0) return;
  ids.splice(to,0,ids.splice(from,1)[0]);
  state.stickyNotes=await api.reorderStickyNotes(state.activeStickyProject, ids);
  renderStickyNotes();
  toast('便签顺序已更新');
}

function showStickyDragCoachOnce(){
  const key='xuannian.drag-guide.sticky.v1';
  if(localStorage.getItem(key)==='seen') return;
  localStorage.setItem(key,'seen');
  showCoach({
    title:'拖动便签',
    text:`继续拖到内容之间可调整顺序；拖到左侧目标分类即可移动分类。`,
  });
}

function bindStickyCategoryDropTargets(){
  $$('[data-sticky-project-id]').forEach(target=>{
    target.addEventListener('dragover',event=>{
      if(!state.draggedStickyId) return;
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      target.classList.add('drag-target');
    });
    target.addEventListener('dragleave',()=>target.classList.remove('drag-target'));
    target.addEventListener('drop',async event=>{
      event.preventDefault();
      target.classList.remove('drag-target');
      const id=state.draggedStickyId;
      const projectId=target.dataset.stickyProjectId;
      if(!id||!projectId) return;
      const item=state.stickyNotes.find(entry=>entry.id===id);
      if(!item||item.projectId===projectId) return;
      const order=Math.max(0,...state.stickyNotes.filter(entry=>entry.projectId===projectId).map(entry=>Number(entry.order||0)))+1;
      state.stickyNotes=await api.updateStickyNote(id,{projectId,order});
      renderStickyProjects();
      renderStickyNotes();
      toast('便签已移动到目标分类');
    });
  });
}

function bindProjectDragSort(kind){
  const isNote=kind==='note';
  const selector=isNote?'[data-project-id]':'[data-sticky-project-id]';
  $$(selector).forEach(target=>{
    target.addEventListener('dragstart',event=>{
      if(event.target.closest('input,textarea,select,a')){ event.preventDefault(); return; }
      state.draggedProject={kind,id:isNote?target.dataset.projectId:target.dataset.stickyProjectId};
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain', state.draggedProject.id);
      target.classList.add('dragging');
    });
    target.addEventListener('dragend',()=>{
      state.draggedProject=null;
      $$(selector).forEach(item=>item.classList.remove('dragging','drag-target'));
    });
    target.addEventListener('dragover',event=>{
      if(!state.draggedProject || state.draggedProject.kind!==kind) return;
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      target.classList.add('drag-target');
    });
    target.addEventListener('dragleave',()=>target.classList.remove('drag-target'));
    target.addEventListener('drop',async event=>{
      if(!state.draggedProject || state.draggedProject.kind!==kind) return;
      event.preventDefault();
      event.stopPropagation();
      target.classList.remove('drag-target');
      const targetId=isNote?target.dataset.projectId:target.dataset.stickyProjectId;
      await reorderProjectList(kind, state.draggedProject.id, targetId);
    });
  });
}
