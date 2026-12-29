function render(){
  const actions=$('#actions');
  const body=$('#body');
  const projectSlot=$('#projectSlot');
  $('.sticky-window')?.classList.toggle('editing',state.edit);
  $('#title').textContent=state.edit ? (state.id?'编辑便签':'新建便签') : '便签';
  if(state.edit){
    $('.sticky-window')?.classList.remove('media-only','controls-visible','show-opacity');
    body.classList.remove('image-only','multi-media','needs-scroll','single-media','free-media-grid');
    const editingExisting=!!state.id;
    projectSlot.innerHTML=!editingExisting&&(state.source==='sticky'||state.projects?.length) ? `<select class="project-select" id="stickyProjectSelect" title="选择分类">${projectOptions(state.projectId)}</select>` : '';
    actions.innerHTML=`<button class="icon-btn" id="attachBtn" title="上传图片">${icon('paperclip')}</button>${editingExisting?`<button class="icon-btn" id="backBtn" title="返回">${icon('back')}</button>`:`<button class="icon-btn" id="closeNewBtn" title="关闭">${icon('close')}</button>`}`;
    body.innerHTML=`<div class="editor" id="editor"><textarea id="textInput" placeholder="输入便签内容，也可以直接粘贴图片或截图...">${escapeHtml(state.text)}</textarea><div class="edit-attachments" id="attachmentList">${state.attachments.length?state.attachments.map((item,i)=>attachmentMarkup(item,true,i)).join(''):''}</div><div class="upload-row"><span class="hint">支持上传、拖拽或粘贴图片。</span><div class="save-actions">${editingExisting?'<button class="secondary" id="cancelEditBtn">返回</button>':''}<button class="primary" id="saveBtn">保存</button></div></div></div>`;
    $('#attachBtn').onclick=pickFiles;
    if(editingExisting){
      $('#backBtn').onclick=requestLeaveEdit;
      $('#cancelEditBtn').onclick=requestLeaveEdit;
    }else{
      $('#closeNewBtn').onclick=()=>isEditDirty()?requestLeaveEdit():api.closeStickyWindow?.();
    }
    $('#stickyProjectSelect')?.addEventListener('change',async event=>{
      const value=event.target.value;
      if(value===NEW_STICKY_PROJECT_ID){
        event.target.value=state.projectId||state.projects[0]?.id||TEMP_STICKY_PROJECT_ID;
        const item=await showCreateStickyProject();
        if(item?.id){ state.projectId=item.id; rememberEdit(); }
        render();
        return;
      }
      state.projectId=value;
      rememberEdit();
    });
    $('#saveBtn').onclick=saveNote;
    $('#fileInput').onchange=e=>addBrowserFiles(e.target.files);
    $('#textInput').oninput=e=>{state.text=e.target.value;rememberEdit();};
    if(!editingExisting){
      $('#textInput').addEventListener('keydown',event=>{
        if(event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229) return;
        event.preventDefault();
        saveNote();
      });
    }
    $$('[data-remove]').forEach(btn=>btn.onclick=()=>{state.attachments=state.attachments.filter((_,i)=>i!==Number(btn.dataset.remove));rememberEdit();render();});
    bindIntake($('#editor'));
  }else{
    const attachments=displayAttachments(state.note?.attachments||[]);
    const hasImageTools=hasImageAttachments(attachments);
    const canCheckExpand=!!String(state.note?.content||'').trim();
    projectSlot.innerHTML=hasImageTools?`<div class="media-tools"><button class="icon-btn" id="mirrorBtn" title="图片镜像">${icon('mirror')}</button><button class="icon-btn" id="rotateBtn" title="图片旋转">${icon('rotate')}</button><button class="icon-btn" id="opacityBtn" title="图片透明">${icon('opacity')}</button></div>`:'';
    actions.innerHTML=`${canCheckExpand?`<button class="icon-btn" id="expandYBtn" title="${state.verticalExpanded?'收缩':'上下弹开'}">${icon(state.verticalExpanded?'collapseY':'expandY')}</button>`:''}<button class="icon-btn" id="editBtn" title="编辑">${icon('edit')}</button><button class="icon-btn" id="closeBtn" title="取消置顶">${icon('close')}</button>`;
    const image=attachments.find(item=>item?.kind==='image'&&(item.dataUrl||item.path||item.preview));
    const viewAttachments=attachments.length>1 ? attachments : (image ? [image] : attachments.slice(0,1));
    const multi=viewAttachments.length>1;
    const freeGrid=!state.note?.content && multi && usesFreeAttachmentGrid(viewAttachments);
    if(freeGrid && !$('#expandYBtn')){
      actions.insertAdjacentHTML('afterbegin',`<button class="icon-btn" id="expandYBtn" title="${state.verticalExpanded?'收缩':'上下弹开'}">${icon(state.verticalExpanded?'collapseY':'expandY')}</button>`);
    }
    const pureImageMedia=!!viewAttachments.length && !state.note?.content && viewAttachments.every(item=>item?.kind==='image'&&(item.dataUrl||item.path||item.preview));
    const mediaOnly=pureImageMedia;
    const singleMedia=!state.note?.content && viewAttachments.length===1 && ['video','audio','file','folder','group'].includes(isFolder(viewAttachments[0])?'folder':(viewAttachments[0]?.kind||'file'));
    $('.sticky-window')?.classList.toggle('media-only',mediaOnly);
    body.classList.toggle('image-only',mediaOnly&&!multi);
    body.classList.toggle('multi-media',!state.note?.content&&multi&&!freeGrid);
    body.classList.toggle('free-media-grid',freeGrid);
    body.classList.toggle('single-media',singleMedia);
    const attachmentsHtml=freeGrid?attachmentGridMarkup(viewAttachments):(multi?attachmentRowsMarkup(viewAttachments):viewAttachments.map((item,i)=>attachmentMarkup(item,false,i)).join(''));
    body.innerHTML=`<div class="view-content ${image?'has-image':''} ${multi?'multi-attachments':''} ${image&&!state.note?.content&&!multi?'image-only':''}">${viewAttachments.length?`<div class="attachments">${attachmentsHtml}</div>`:''}${state.note?.content?`<div class="text" id="copyText">${escapeHtml(state.note.content)}</div>`:''}${!viewAttachments.length&&!state.note?.content?'<div class="empty">空便签</div>':''}</div>`;
    $('.view-content')?.classList.toggle('single-image',!!image&&!multi);
    if(freeGrid){
      $('.view-content')?.classList.add('free-attachments');
      $('.view-content')?.classList.remove('multi-attachments');
    }
    if(canCheckExpand && !state.verticalExpanded && !contentNeedsVerticalExpand()){
      $('#expandYBtn')?.remove();
    }
    if(canCheckExpand && !$('#expandYBtn')) state.verticalExpanded=false;
    $('#expandYBtn')?.addEventListener('click',toggleVerticalExpand);
    $('#editBtn').onclick=()=>{state.edit=true;state.text=state.note?.content||'';state.projectId=state.note?.projectId||state.projectId;state.attachments=[...(state.note?.attachments||[])];markEditBaseline();render();};
    $('#closeBtn').onclick=()=>api.closeStickyWindow?.();
    $('#mirrorBtn')?.addEventListener('click',toggleMirror);
    $('#rotateBtn')?.addEventListener('click',rotateMedia);
    $('#opacityBtn')?.addEventListener('click',toggleOpacityPanel);
    $('#opacityRange').oninput=event=>setMediaOpacity(Number(event.target.value)/100);
    $('#copyText')?.addEventListener('click', copyText);
    $('#copyText')?.addEventListener('contextmenu', copySelectedText);
    bindAttachmentActions(viewAttachments);
    bindMediaHotAreas();
    showToolsGuideOnce();
  }
  bindVideoThumbnails();
  bindMediaLayoutRefresh();
  syncMultiAttachmentLayout();
  applyMediaTransform();
  updateAspectRatio();
  updateBodyScrollMode();
  setTimeout(updateBodyScrollMode,220);
}
function showToolsGuideOnce(){
  const key='xuannian.sticky-tools-guide.v1';
  if(state.edit || localStorage.getItem(key)==='seen') return;
  localStorage.setItem(key,'seen');
  const shortcutLabel=macKeys ? macKeys.display : normalizeHotkey;
  const mirror=shortcutLabel(state.settings.stickyMirrorHotkey||'X').replace(/\+/g,' + ');
  const rotate=shortcutLabel(state.settings.stickyRotateHotkey||'R').replace(/\+/g,' + ');
  const opacity=shortcutLabel(state.settings.stickyOpacityHotkey||'Shift+Wheel').replace(/\+/g,' + ');
  const text=$('#toolsGuide p');
  if(text) text.textContent=`鼠标靠近便签时可编辑、取消置顶、镜像、旋转和调整透明度。鼠标停在图片或附件上时，按 ${mirror} 镜像，按 ${rotate} 旋转，按 ${opacity} 调节透明度。`;
  setTimeout(()=>$('#toolsGuide')?.classList.add('show'),120);
}
