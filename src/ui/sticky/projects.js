function projectOptions(selectedId=''){
  const options=[];
  if(state.source==='sticky'){
    options.push(`<option value="${TEMP_STICKY_PROJECT_ID}" ${selectedId===TEMP_STICKY_PROJECT_ID?'selected':''}>临时便签（仅入剪切板）</option>`);
  }
  options.push(...(state.projects||[]).map(item=>`<option value="${escapeHtml(item.id)}" ${item.id===selectedId?'selected':''}>${escapeHtml(item.name||'便签分类')}</option>`));
  if(state.source==='sticky'){
    options.push(`<option value="${NEW_STICKY_PROJECT_ID}">+ 新建分类</option>`);
  }
  return options.join('');
}
function markEditBaseline(){
  state.editBaseline={text:state.text,projectId:state.projectId,attachments:attachmentSnapshot(state.attachments)};
}
function isEditDirty(){
  const input=$('#textInput');
  if(input) state.text=input.value;
  const before=state.editBaseline;
  return !before || state.text!==before.text || state.projectId!==before.projectId || attachmentsChanged(state.attachments,before.attachments);
}
function shouldOfferCollectAfterSave(){
  return state.source==='sticky' && !!state.id && !!state.note?.sourceRecordId && isEditDirty();
}
function titleFromCollectPayload(payload){
  const content=String(payload?.content||'').trim();
  if(content) return content.slice(0,18);
  const first=(payload?.attachments||[])[0];
  return first?.name || '剪切板便签';
}
function showCreateStickyProject(){
  return new Promise(resolve=>{
    const overlay=$('#createProjectOverlay');
    const input=$('#newStickyProjectName');
    const cancel=$('#cancelCreateProjectBtn');
    const confirm=$('#confirmCreateProjectBtn');
    if(!overlay||!input||!cancel||!confirm){resolve(null);return;}
    const finish=item=>{
      if (confirm.disabled && !item) return;
      overlay.classList.remove('show');
      overlay.onclick=null;
      cancel.onclick=null;
      confirm.onclick=null;
      confirm.disabled=false;
      input.onkeydown=null;
      input.value='';
      resolve(item||null);
    };
    cancel.onclick=()=>finish(null);
    overlay.onclick=event=>{if(event.target===overlay) finish(null);};
    confirm.onclick=async()=>{
      const name=input.value.trim();
      if(!name){toast('请输入分类名称');return;}
      confirm.disabled=true;
      try{
        const item=await api.addNoteProject({name,description:''});
        if(!item?.id) throw Error('未能创建分类');
        const next=state.projects.some(project=>project.id===item.id) ? state.projects : [...state.projects,item];
        state.projects=await api.getNoteProjects().catch(()=>next) || next;
        finish(item);
      }catch{
        confirm.disabled=false;
        toast('分类创建失败');
      }
    };
    input.onkeydown=event=>{if(event.key==='Enter') confirm.click();};
    overlay.classList.add('show');
    requestAnimationFrame(()=>{ if(overlay.classList.contains('show')) input.focus(); });
  });
}
async function showCollectAfterSave(savedNote,payload){
  const overlay=$('#collectAfterSave');
  const list=$('#collectProjectList');
  const skip=$('#skipCollectBtn');
  if(!overlay || !list || !skip) return false;
  let projects;
  try { projects=await api.getNoteProjects(); }
  catch { toast('分类读取失败，便签已保存'); return false; }
  list.replaceChildren();
  for(const project of projects || []){
    const button=document.createElement('button');
    button.className='collect-option';
    button.dataset.collectProject=project.id;
    button.textContent=project.name || '收藏分类';
    list.appendChild(button);
  }
  if(!list.childElementCount) list.textContent='暂无收藏分类，可先不收藏。';
  return new Promise(resolve=>{
    let saving=false;
    const finish=value=>{
      overlay.classList.remove('show');
      overlay.onclick=skip.onclick=list.onclick=null;
      resolve(value);
    };
    skip.onclick=()=>{ if(!saving) finish(false); };
    overlay.onclick=event=>{ if(event.target===overlay && !saving) finish(false); };
    list.onclick=async event=>{
      const projectId=event.target.closest('[data-collect-project]')?.dataset.collectProject;
      if(!projectId || saving) return;
      saving=true;
      try{
        await api.addNote({ projectId, type:'text', title:payload.title || titleFromCollectPayload(payload),
          content:payload.content || '', note:'', attachments:[...(payload.attachments||[])],
          sourceRecordId:savedNote?.sourceRecordId || payload.sourceRecordId || '' });
        finish(true);
      }catch{
        toast('收藏失败，便签已保存');
        finish(false);
      }
    };
    overlay.classList.add('show');
  });
}
function leaveEdit(){
  if(state.saving) return;
  clearEdit();
  $('#discardConfirm').classList.remove('show');
  if(!state.id){
    api.closeStickyWindow?.();
    return;
  }
  state.edit=false;
  state.text=state.note?.content||'';
  state.projectId=state.note?.projectId||state.projects[0]?.id||'';
  state.attachments=[...(state.note?.attachments||[])];
  state.fitApplied=false;
  render();
}
function requestLeaveEdit(){
  $('#discardConfirm').classList.add('show');
}
