// A modal owns a single result, even if it is dismissed by the backdrop,
// Escape, a different dialog, or an asynchronous editor action.
let activeDialog;
function resetDialog(){
  const previous=activeDialog;
  activeDialog=null;
  previous?.cancelInline?.();
  previous?.cancel?.();
  state.modalCloseGuard=null;
  const box=$('#modalBox');
  box.inert=false;
  box.removeAttribute('aria-busy');
  releaseVideoThumbnailResources(box);
  releaseNativeFileIconTargets(box);
  $('#modalBackdrop').classList.remove('note-editor-backdrop');
  box.classList.remove('note-editor-modal');
  return box;
}
function showModal(html,presentation='default'){
  api.setMediaBrowserBounds({},false);
  const box=resetDialog();
  activeDialog={};
  box.innerHTML=html;
  const backdrop=$('#modalBackdrop');
  if(presentation==='note-editor'){
    backdrop.classList.add('note-editor-backdrop');
    box.classList.add('note-editor-modal');
  }
  backdrop.classList.add('show');
}
function closeModal(){
  if(!activeDialog) return;
  resetDialog().replaceChildren();
  $('#modalBackdrop').classList.remove('show');
  syncMediaBrowserBounds();
}
function modalAnswer(resolve,cancel){
  const dialog=activeDialog;
  dialog.cancel=()=>resolve(cancel);
  $('#closeModal').onclick=closeModal;
  const button=$('#cancelModal');
  if(button) button.onclick=closeModal;
  return value=>{
    if(activeDialog!==dialog) return;
    dialog.cancel=null;
    closeModal();
    resolve(value);
  };
}
function bindEditorSubmit(selector,save){
  const dialog=activeDialog;
  const button=$(selector);
  const current=()=>dialog===activeDialog;
  button.onclick=async()=>{
    if(!current()||dialog.busy||dialog.cancelInline) return;
    const box=$('#modalBox');
    dialog.busy=box.inert=button.disabled=true;
    box.setAttribute('aria-busy','true');
    try{ await save(current); }
    catch(error){ if(current()) toast('保存失败，已保留编辑内容。'+(error?.message||'请稍后重试')); }
    finally{
      if(current()){
        dialog.busy=box.inert=button.disabled=false;
        box.removeAttribute('aria-busy');
      }
    }
  };
}
function bindModalBackdropClose(){
  const backdrop=$('#modalBackdrop');
  if(!backdrop) return;
  let downOnBackdrop=null;
  backdrop.addEventListener('pointerdown', (event)=>{
    downOnBackdrop=event.target===backdrop ? { x:event.clientX, y:event.clientY } : null;
  });
  backdrop.addEventListener('pointerup', (event)=>{
    if(event.target!==backdrop || !downOnBackdrop){
      downOnBackdrop=null;
      return;
    }
    const moved=Math.abs(event.clientX-downOnBackdrop.x)>6 || Math.abs(event.clientY-downOnBackdrop.y)>6;
    downOnBackdrop=null;
    if(!moved) guardedCloseModal();
  });
  backdrop.addEventListener('pointercancel', ()=>{ downOnBackdrop=null; });
}
async function guardedCloseModal(){
  const dialog=activeDialog;
  if(!dialog||dialog.busy) return false;
  if(dialog.cancelInline){ dialog.cancelInline(); return false; }
  if(state.modalCloseGuard && !await state.modalCloseGuard()) return false;
  if(dialog!==activeDialog||dialog.busy) return false;
  closeModal();
  return true;
}
function setEditorCloseGuard(onDiscard, isDirty=null){
  state.modalCloseGuard=async()=>{
    if(typeof isDirty==='function' && !isDirty()){
      if(typeof onDiscard==='function') onDiscard();
      return true;
    }
    const confirmed=await showInlineEditorConfirm({
      title:'放弃编辑',
      message:'当前编辑内容尚未保存，确定放弃本次修改吗？',
      confirmText:'放弃',
      cancelText:'继续编辑',
      danger:true,
    });
    if(confirmed && typeof onDiscard==='function') onDiscard();
    return confirmed;
  };
}
function showInlineEditorConfirm({title='确认', message='', confirmText='确定', cancelText='取消', danger=false}={}){
  return new Promise(resolve=>{
    const box=$('#modalBox');
    const dialog=activeDialog;
    if(!box||!dialog){ resolve(false); return; }
    dialog.cancelInline?.();
    const previousFocus=document.activeElement;
    const overlay=document.createElement('div');
    overlay.className='modal-inline-confirm';
    overlay.innerHTML=`
      <div class="modal-inline-panel">
        <h3>${escapeHtml(title)}</h3>
        <div class="modal-message">${escapeHtml(message)}</div>
        <div class="modal-actions"><button class="ghost-btn" data-inline-cancel>${escapeHtml(cancelText)}</button><button class="${danger?'danger-btn':'black-btn'}" data-inline-confirm>${escapeHtml(confirmText)}</button></div>
      </div>`;
    const finish=value=>{
      if(dialog.cancelInline!==cancel) return;
      dialog.cancelInline=null;
      overlay.remove();
      if(previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
      resolve(value);
    };
    const cancel=dialog.cancelInline=()=>finish(false);
    overlay.addEventListener('click', event=>{ if(event.target===overlay) finish(false); });
    overlay.querySelector('[data-inline-cancel]').onclick=()=>finish(false);
    overlay.querySelector('[data-inline-confirm]').onclick=()=>finish(true);
    box.appendChild(overlay);
    overlay.querySelector('[data-inline-cancel]').focus({preventScroll:true});
  });
}
function showTextInputModal({title='输入名称',label='名称',value='',confirmText='保存',cancelText='取消'}={}){
  return new Promise(resolve=>{
    showModal(`
      <div class="modal-header"><h3>${escapeHtml(title)}</h3><button class="modal-close" id="closeModal">×</button></div>
      <label class="modal-message" for="textInputModal">${escapeHtml(label)}</label>
      <input id="textInputModal" value="${escapeHtml(value)}" maxlength="48" autocomplete="off" />
      <div class="modal-actions"><button class="ghost-btn" id="cancelModal">${escapeHtml(cancelText)}</button><button class="black-btn" id="confirmModal">${escapeHtml(confirmText)}</button></div>`);
    const finish=modalAnswer(resolve,'');
    const submit=()=>{
      const next=String($('#textInputModal')?.value||'').trim();
      if(!next){ toast('请输入名称'); $('#textInputModal')?.focus(); return; }
      finish(next);
    };
    $('#confirmModal').onclick=submit;
    $('#textInputModal').addEventListener('keydown',event=>{ if(event.key==='Enter'&&!event.isComposing){ event.preventDefault(); submit(); } });
    const input=$('#textInputModal');
    input.focus(); input.select();
  });
}
function showConfirmModal({title='确认操作', message='', confirmText='确定', cancelText='取消', danger=false,info=false}={}){
  return new Promise(resolve=>{
    showModal(`
      <div class="modal-header"><h3>${escapeHtml(title)}</h3><button class="modal-close" id="closeModal">×</button></div>
      <div class="modal-message">${escapeHtml(message)}</div>
      <div class="modal-actions">${info?'':`<button class="ghost-btn" id="cancelModal">${escapeHtml(cancelText)}</button>`}<button class="${danger?'danger-btn':'black-btn'}" id="confirmModal">${escapeHtml(confirmText)}</button></div>`);
    const finish=modalAnswer(resolve,info);
    $('#confirmModal').onclick=()=>finish(true);
    $('#cancelModal, #confirmModal')?.focus({preventScroll:true});
  });
}
function showInfoModal({title='提示',message='',confirmText='知道了'}={}){
  return showConfirmModal({title,message,confirmText,info:true});
}
