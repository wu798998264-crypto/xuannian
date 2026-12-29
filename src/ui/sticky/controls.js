function matchesShortcut(event, configured, fallback){
  return normalizeHotkey(configured || fallback) === normalizeHotkey(hotkeyEventName(event));
}
function matchesWheelShortcut(event, configured, fallback){
  return normalizeHotkey(configured || fallback) === normalizeHotkey(wheelHotkeyEventName(event));
}
function showControls(){
  const root=$('.sticky-window');
  if(!root || state.edit) return;
  clearTimeout(controlsHideTimer);
  root.classList.add('controls-visible');
  scheduleControlsWatch();
}
function hideControlsNow(){
  const root=$('.sticky-window');
  clearTimeout(controlsHideTimer);
  clearTimeout(opacityHideTimer);
  clearTimeout(controlsWatchTimer);
  controlsWatchTimer=0;
  root?.classList.remove('controls-visible','show-opacity');
  state.hoveringMedia=false;
}

function scheduleOpacityHide(delay=9000){
  clearTimeout(opacityHideTimer);
  opacityHideTimer=setTimeout(()=>{
    $('.sticky-window')?.classList.remove('show-opacity');
  },delay);
}
function containsPoint(el,x,y,padding=0){
  if(!el) return false;
  const rect=el.getBoundingClientRect();
  return x>=rect.left-padding && x<=rect.right+padding && y>=rect.top-padding && y<=rect.bottom+padding;
}
function isPointOverMediaSurface(x,y){
  return $$('.attachments,.attachment,.attachment img,.attachment video,.attachment .video-thumb,.attachment .file-thumb,.attachment .folder-thumb')
    .some(el=>containsPoint(el,x,y,1));
}
function isPointOverToolbarSurface(x,y){
  const root=$('.sticky-window');
  const opacityPadding=root?.classList.contains('show-opacity') ? 18 : 0;
  return containsPoint($('.topbar'),x,y,4) || containsPoint($('#opacityPanel'),x,y,opacityPadding);
}
function isPointOverActiveSurface(event){
  if(!event) return false;
  return isPointOverMediaSurface(event.clientX,event.clientY) || isPointOverToolbarSurface(event.clientX,event.clientY);
}
function updateControlsFromPointer(event){
  if(state.edit) return;
  if(isPointOverActiveSurface(event)){
    state.hoveringMedia=true;
    showControls();
  }else{
    hideControlsNow();
  }
}
function scheduleControlsWatch(delay=120){
  clearTimeout(controlsWatchTimer);
  if(state.edit) return;
  controlsWatchTimer=setTimeout(checkControlsHoverState,delay);
}
async function checkControlsHoverState(){
  controlsWatchTimer=0;
  const root=$('.sticky-window');
  if(!root || state.edit || !root.classList.contains('controls-visible')) return;
  const status=await api.getStickyPointerStatus?.().catch(()=>null);
  if(!status) return;
  const event={clientX:Number(status.x),clientY:Number(status.y)};
  if(!status.insideWindow || !isPointOverActiveSurface(event)){
    hideControlsNow();
    return;
  }
  state.hoveringMedia=true;
  scheduleControlsWatch();
}
function toggleOpacityPanel(){
  const root=$('.sticky-window');
  if(!root || !hasImageAttachments()) return;
  showControls();
  root.classList.toggle('show-opacity');
  if(root.classList.contains('show-opacity')) clearTimeout(opacityHideTimer);
}
function applyMediaTransform(){
  const root=$('.sticky-window');
  if(!root) return;
  root.style.setProperty('--media-mirror', state.mirror ? '-1' : '1');
  root.style.setProperty('--media-rotate', `${state.rotation}deg`);
  root.style.setProperty('--media-opacity', String(state.opacity));
  root.classList.toggle('image-rotated', Math.abs(Number(state.rotation)||0)%180===90);
  const slider=$('#opacityRange');
  if(slider) slider.value=String(Math.round(state.opacity*100));
  requestAnimationFrame(updateSingleImageFit);
}
function toggleMirror(){ if(!hasImageAttachments()) return; state.mirror=!state.mirror; applyMediaTransform(); }
