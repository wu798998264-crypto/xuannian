function showNoteProjectModal(fromFavorite=false){ showProjectEditor(false,null,fromFavorite); }
function showStickyProjectModal(){ showProjectEditor(true); }
function showEditNoteCategoryModal(id){ showProjectEditor(false,id); }

function showProjectEditor(sticky,id=null,fromFavorite=false){
  const key=sticky?'stickyProjects':'noteProjects';
  const active=sticky?'activeStickyProject':'activeNoteProject';
  const item=id!=null?state[key].find(x=>x.id===id):null;
  if(id!=null&&!item) return;
  const inputId=item?'editCategoryName':sticky?'newStickyProjectName':'newProjectName';
  const submitId=item?'saveCategory':sticky?'confirmStickyProject':'confirmProject';
  const title=(item?'修改':'新建')+(sticky?'便签':'收藏')+'分类';
  showModal(`
    <div class="centered-modal">
      <div class="modal-header"><h3>${title}</h3><button class="modal-close" id="closeModal">×</button></div>
      <input id="${inputId}" value="${escapeHtml(item?.name||'')}" placeholder="分类名称" />
      <div class="modal-actions"><button class="ghost-btn" id="cancelModal">取消</button><button class="black-btn" id="${submitId}">${item?'保存':'创建分类'}</button></div>
    </div>`);
  const input=$('#'+inputId);
  input.focus();
  setEditorCloseGuard(null,()=>input.value!==String(item?.name||''));
  $('#closeModal').onclick=guardedCloseModal;
  $('#cancelModal').onclick=guardedCloseModal;
  bindEditorSubmit('#'+submitId,async current=>{
    const name=input.value.trim();
    if(!name){ toast('请输入分类名称'); return; }
    let created;
    if(item){
      const update=sticky?api.updateStickyProject:api.updateNoteProject;
      state[key]=await update(id,{name});
    }else{
      const add=sticky?api.addStickyProject:api.addNoteProject;
      created=await add({name,description:''});
      // The add operation already committed. Never invite a second add if
      // the following refresh fails or has already arrived over IPC.
      if(!state[key].some(row=>row.id===created.id)) state[key]=[...state[key],created];
      if(current()) state[active]=created.id;
    }
    if(sticky){ renderStickyProjects(); renderStickyNotes(); }
    else{ renderNoteProjects(); renderNotes(); }
    if(!current()) return;
    if(created&&fromFavorite&&state.records.some(record=>record.id===state.pendingFavoriteRecordId)){
      return saveRecordToNoteProject(state.pendingFavoriteRecordId,created.id);
    }
    closeModal();
    toast(item?'分类已更新':'分类已创建');
  });
}

function showNoteEditorModal(noteId=null, preset=null){
  const editing=noteId ? (state.notes.find(x=>x.id===noteId) || noteItemsSource().find(x=>x.id===noteId)) : null;
  const initial=preset || editing || {};
  state.pendingNoteAttachments=[...(initial.attachments || [])];
  const selectedProjectId=initial.projectId || state.activeNoteProject || state.noteProjects[0]?.id || '';
  const noteBaseline={
    title:String(initial.title || ''),
    content:String(initial.content || ''),
    attachments:attachmentSnapshot(state.pendingNoteAttachments),
  };
  showModal(`
    <div class="center-title-modal note-editor-pane">
      <div class="modal-header"><h3>${editing?'编辑收藏':'新建收藏'}</h3><button class="modal-close" id="closeModal">×</button></div>
      <div class="simple-editor-fields">
        <input id="noteTitle" value="${escapeHtml(initial.title || '')}" placeholder="标题" />
        <textarea id="noteContent" rows="7" placeholder="指令内容">${escapeHtml(initial.content || '')}</textarea>
      </div>
      <input type="file" id="noteFileInput" multiple hidden />
      <div class="inline-attachment-area" id="noteAttachmentPreview"></div>
      <div class="editor-upload-row"><button class="editor-upload-btn" id="attachNoteBtn" title="上传图片或文件">${iconSvg('paperclip')}</button></div>
      <div class="modal-actions"><button class="ghost-btn" id="cancelModal">取消</button><button class="black-btn" id="confirmNote">保存</button></div>
    </div>
  `,'note-editor');
  setEditorCloseGuard(()=>{ state.pendingNoteAttachments=[]; }, ()=>{
    return String($('#noteTitle')?.value || '')!==noteBaseline.title
      || String($('#noteContent')?.value || '')!==noteBaseline.content
      || attachmentsChanged(state.pendingNoteAttachments,noteBaseline.attachments);
  });
  $('#closeModal').onclick=guardedCloseModal; $('#cancelModal').onclick=guardedCloseModal;
  $('#attachNoteBtn').onclick=pickNoteFiles;
  $('#noteContent').addEventListener('paste',event=>receiveNoteAttachments(()=>pastedAttachments(event)));
  $('#noteFileInput').onchange=(event)=>addBrowserNoteFiles(event.target.files);
  renderPendingNoteAttachments();
  bindEditorSubmit('#confirmNote',async current=>{
    if(attachmentReadPending(state.pendingNoteAttachments)) return;
    const payload={ projectId:selectedProjectId, type:'text', title:$('#noteTitle').value.trim(), content:copyContent($('#noteContent').value), note:'', attachments:[...state.pendingNoteAttachments], ...(initial.sourceRecordId ? {sourceRecordId:initial.sourceRecordId} : {}) };
    if(!payload.title && !payload.content && !payload.attachments.length){
      toast('请输入收藏内容或添加附件');
      return;
    }
    if(editing){
      state.notes=await api.updateNote(editing.id, payload);
      state.pendingNoteScrollId=editing.id;
    }else{
      const previousIds=new Set(state.notes.map(item=>item.id));
      state.notes=await api.addNote(payload);
      state.pendingNoteScrollId=state.notes.find(item=>!previousIds.has(item.id))?.id || '';
    }
    if(!current()){ renderNotes(); return; }
    state.activeNoteProject=payload.projectId;
    state.pendingNoteAttachments=[];
    state.modalCloseGuard=null;
    renderNoteProjects(); renderNotes(); closeModal(); toast('收藏已保存');
  });
}

function showStickyEditorModal(stickyId=null){
  const editing=stickyId ? (state.stickyNotes || []).find(item=>item.id===stickyId) : null;
  state.pendingStickyAttachments=[...(editing?.attachments || [])];
  const selectedProjectId=editing?.projectId || state.activeStickyProject || state.stickyProjects[0]?.id || '';
  const stickyBaseline={
    content:String(editing?.content || ''),
    attachments:attachmentSnapshot(state.pendingStickyAttachments),
  };
  showModal(`
    <div class="center-title-modal">
      <div class="modal-header"><h3>${editing?'编辑便签':'新建便签'}</h3><button class="modal-close" id="closeModal">×</button></div>
      <div class="sticky-editor simple-editor-fields" id="stickyEditor">
        <textarea id="stickyContent" rows="9" placeholder="便签内容，也可以直接粘贴图片或截图">${escapeHtml(editing?.content || '')}</textarea>
        <div class="inline-attachment-area" id="stickyAttachmentPreview"></div>
        <div class="editor-upload-row"><button class="editor-upload-btn" id="attachStickyBtn" title="上传或替换图片">${iconSvg('paperclip')}</button></div>
      </div>
      <input type="file" id="stickyFileInput" accept="image/*" hidden />
      <div class="modal-actions"><button class="ghost-btn" id="cancelModal">取消</button><button class="black-btn" id="confirmSticky">保存</button></div>
    </div>
  `);
  setEditorCloseGuard(()=>{ state.pendingStickyAttachments=[]; }, ()=>{
    return String($('#stickyContent')?.value || '')!==stickyBaseline.content
      || attachmentsChanged(state.pendingStickyAttachments,stickyBaseline.attachments);
  });
  $('#closeModal').onclick=guardedCloseModal;
  $('#cancelModal').onclick=guardedCloseModal;
  $('#attachStickyBtn').onclick=()=>$('#stickyFileInput')?.click();
  $('#stickyFileInput').onchange=(event)=>addBrowserStickyFiles(event.target.files);
  bindStickyAttachmentIntake($('#stickyEditor'));
  renderPendingStickyAttachments();
  bindEditorSubmit('#confirmSticky',async current=>{
    if(attachmentReadPending(state.pendingStickyAttachments)) return;
    const payload={projectId:selectedProjectId,content:copyContent($('#stickyContent').value),attachments:[...state.pendingStickyAttachments]};
    if(!payload.content && !payload.attachments.length){
      toast('请输入便签内容或添加图片');
      return;
    }
    if(editing) state.stickyNotes=await api.updateStickyNote(editing.id,payload);
    else state.stickyNotes=await api.addStickyNote(payload);
    if(!current()){ renderStickyNotes(); return; }
    state.activeStickyProject=payload.projectId;
    state.pendingStickyAttachments=[];
    state.modalCloseGuard=null;
    renderStickyProjects();
    renderStickyNotes();
    closeModal();
    toast('便签已保存');
  });
}

function renderPendingStickyAttachments(){
  const wrap=$('#stickyAttachmentPreview');
  if(!wrap) return;
  releaseVideoThumbnailResources(wrap);
  releaseNativeFileIconTargets(wrap);
  const items=state.pendingStickyAttachments.filter(Boolean);
  wrap.innerHTML=items.length ? `<div class="edit-attachments">${items.map((item,index)=>renderAttachmentPreviewCard(item,index,'remove-sticky-attachment')).join('')}</div>` : '';
  $$('[data-remove-sticky-attachment]').forEach(btn=>btn.onclick=()=>{
    state.pendingStickyAttachments.splice(Number(btn.dataset.removeStickyAttachment),1);
    renderPendingStickyAttachments();
  });
  bindAttachmentCardInteractions(
    $$('#stickyAttachmentPreview [data-edit-attachment-index]'),
    card=>state.pendingStickyAttachments[Number(card.dataset.editAttachmentIndex)],
    '[data-remove-sticky-attachment]'
  );
  bindVideoThumbnails(wrap);
  hydrateNativeFileIcons(wrap);
}

async function receiveStickyImage(read){
  const target=state.pendingStickyAttachments;
  const added=await receiveAttachments(target,read,items=>{
    const image=items.find(item=>item?.kind==='image' && (item.dataUrl || item.path || item.preview));
    if(!image || target!==state.pendingStickyAttachments || attachmentIdentity(target[0])===attachmentIdentity(image)) return 0;
    state.pendingStickyAttachments=[image,...target.slice(1)];
    renderPendingStickyAttachments();
    return 1;
  });
  if(added) toast('已添加 1 张图片');
}
function addBrowserStickyFiles(files){
  return receiveStickyImage(()=>browserAttachments(files,{imageOnly:true}));
}
function bindStickyAttachmentIntake(root){
  if(!root || root.dataset.stickyIntakeBound) return;
  root.dataset.stickyIntakeBound='1';
  root.addEventListener('paste',event=>receiveStickyImage(()=>pastedAttachments(event,{imageOnly:true})));
  root.addEventListener('dragover', event=>{
    if(!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    root.classList.add('attachment-drop-active');
  });
  root.addEventListener('dragleave', ()=>root.classList.remove('attachment-drop-active'));
  root.addEventListener('drop', async event=>{
    if(!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    root.classList.remove('attachment-drop-active');
    await addBrowserStickyFiles(event.dataTransfer.files);
  });
}

function receiveNoteAttachments(read){
  const target=state.pendingNoteAttachments;
  return receiveAttachments(target,read,items=>{
    if(target!==state.pendingNoteAttachments) return 0;
    const added=appendAttachments(target,items);
    if(added) renderPendingNoteAttachments();
    return added;
  });
}
function addBrowserNoteFiles(files){
  return receiveNoteAttachments(()=>browserAttachments(files));
}
function pickNoteFiles(){
  if(window.nativeAPI?.pickInspirationFiles) return receiveNoteAttachments(()=>window.nativeAPI.pickInspirationFiles());
  $('#noteFileInput')?.click();
}
