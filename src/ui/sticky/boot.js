function rememberStickyAddress(id,source){
  const url=new URL(location.href);
  url.search=new URLSearchParams({id,edit:'0',source}).toString();
  history.replaceState(null,'',url);
}
$('#keepEditingBtn').onclick=()=>$('#discardConfirm').classList.remove('show');
$('#discardEditingBtn').onclick=leaveEdit;
$('#closeToolsGuideBtn').onclick=()=>$('#toolsGuide').classList.remove('show');
$('#discardConfirm').addEventListener('click',event=>{
  if(event.target.id==='discardConfirm') $('#discardConfirm').classList.remove('show');
});
$('#toolsGuide').addEventListener('click',event=>{
  if(event.target.id==='toolsGuide') $('#toolsGuide').classList.remove('show');
});
document.addEventListener('keydown',event=>{
  if(state.edit || !state.hoveringMedia) return;
  if(matchesShortcut(event,state.settings.stickyMirrorHotkey,'X')){
    event.preventDefault();
    toggleMirror();
  }else if(matchesShortcut(event,state.settings.stickyRotateHotkey,'R')){
    event.preventDefault();
    rotateMedia();
  }
});
document.addEventListener('wheel',event=>{
  if(state.edit || !state.hoveringMedia || !hasImageAttachments() || !matchesWheelShortcut(event,state.settings.stickyOpacityHotkey,'Shift+Wheel')) return;
  event.preventDefault();
  setMediaOpacity(state.opacity + (event.deltaY < 0 ? 0.05 : -0.05));
}, {passive:false});
window.XuanNianWheelScroll?.bind({
  fallbackSelectors:[
    '.confirm-overlay.show .collect-list',
    '.sticky-window .edit-attachments',
    '.sticky-window .body',
  ],
});
api.onPrepareStickyNote?.(async(id,source)=>{
  // Only the unused, hidden draft receives this message. Keep even
  // an unexpected partially typed editor intact.
  if(!id||state.id||state.saving||state.temporarySaved||state.text||state.attachments.length||$('#textInput')?.value) return false;
  ++draftRequest;
  Object.assign(state,{id,source,edit:false,editBaseline:'',projectId:'',fitApplied:false});
  rememberStickyAddress(id,source);
  await loadData();
  return state.note?.id===id&&!state.edit&&!!$('#editBtn')&&$('#body').offsetHeight>0;
});
api.onStickyLimit?.(message=>toast(message));
api.onDataRefresh?.(()=>loadData());
api.onSettingsChanged?.(applySettings);
document.addEventListener('mousedown',()=>focusStickyWindowThrottled());
window.addEventListener('resize',()=>requestAnimationFrame(()=>{updateSingleImageFit();updateBodyScrollMode();}));
bindControlVisibility();
bindResizeHandles();
loadData();
