function rotateMedia(){ if(!hasImageAttachments()) return; state.rotation=(state.rotation+90)%360; state.fitApplied=false; applyMediaTransform(); updateAspectRatio(); }
function setMediaOpacity(value){
  if(!hasImageAttachments()) return;
  const next=Number(value);
  state.opacity=Math.max(0, Math.min(1, Number.isFinite(next)?next:1));
  applyMediaTransform();
}
function isLongStickyContent(text=state.note?.content||''){
  const value=String(text||'').trim();
  if(!value) return false;
  const lines=value.split(/\r?\n/).length;
  return Array.from(value).length>160 || lines>5;
}
function measureStickyLayout(ratio, width, captionHeight = 0) {
  const body = $('#body');
  const style = body && getComputedStyle(body);
  const padding = (parseFloat(style?.paddingTop) || 0) + (parseFloat(style?.paddingBottom) || 0);
  const heading = state.edit ? $('.topbar')?.getBoundingClientRect().height || 0 : 0;
  const text = $('#copyText');
  const textFlexible = isLongStickyContent();
  let extraHeight = padding + heading + captionHeight;
  if (text) {
    const container = $('.view-content');
    const content = container && getComputedStyle(container);
    const height = text.getBoundingClientRect().height;
    extraHeight += (parseFloat(content?.rowGap || content?.gap) || 0)
      + (textFlexible ? Math.min(112, height || 112) : height);
  }
  return { ratio, textFlexible, extraHeight: Math.max(0, Math.round(extraHeight)),
    horizontalExtra: Math.max(0, Math.round(window.innerWidth - width)) };
}
function bindMediaHotAreas(){
  $$('.attachments,.attachment,.attachment img,.attachment video,.attachment .video-thumb,.attachment .file-thumb,.attachment .folder-thumb').forEach(el=>{
    el.addEventListener('mouseenter',()=>{state.hoveringMedia=true;showControls();});
    el.addEventListener('mousemove',()=>{state.hoveringMedia=true;showControls();});
    el.addEventListener('mouseleave',event=>{
      if(!isPointOverActiveSurface(event)) state.hoveringMedia=false;
    });
  });
}
function bindControlVisibility(){
  const root=$('.sticky-window');
  if(!root || root.dataset.controlsBound) return;
  root.dataset.controlsBound='1';
  root.addEventListener('mousemove',updateControlsFromPointer);
  root.addEventListener('mouseleave',event=>{
    if(isPointOverActiveSurface(event)) return;
    hideControlsNow();
  });
  const keepVisible=()=>{state.hoveringMedia=true;showControls();};
  const keepOpacityVisible=()=>{clearTimeout(opacityHideTimer);keepVisible();};
  $('.topbar')?.addEventListener('mouseenter',keepVisible);
  $('.topbar')?.addEventListener('mousemove',keepVisible);
  $('#opacityPanel')?.addEventListener('mouseenter',keepOpacityVisible);
  $('#opacityPanel')?.addEventListener('mousemove',keepOpacityVisible);
  $('#opacityPanel')?.addEventListener('mouseleave',event=>{
    if(isPointOverMediaSurface(event.clientX,event.clientY) || containsPoint($('.topbar'),event.clientX,event.clientY)){
      scheduleOpacityHide(9000);
    }else{
      hideControlsNow();
    }
  });
}
function readImageLayout(){
  const img=singleImageElement();
  const box=$('.attachments');
  if(!img||!box||!img.naturalWidth||!img.naturalHeight) return null;
  img.style.setProperty('--rotate-scale','1');
  const ratio=rotatedImageRatio(img.naturalWidth,img.naturalHeight);
  box.style.setProperty('--image-ratio',String(ratio));
  requestAnimationFrame(updateSingleImageFit);
  return measureStickyLayout(ratio, box.getBoundingClientRect().width);
}
function readSingleMediaLayout(){
  const card=$('.view-content:not(.multi-attachments) .attachment');
  const box=$('.attachments');
  if(!card||!box) return null;
  const video=card.querySelector('video');
  let ratio=0;
  if(video?.videoWidth&&video?.videoHeight) ratio=video.videoWidth/video.videoHeight;
  if(!(ratio>0) && card.querySelector('.video-thumb')) ratio=16/9;
  if(!(ratio>0) && (card.querySelector('.file-thumb') || card.querySelector('.folder-thumb'))) ratio=1;
  if(!(ratio>0)) return null;
  const mediaRect=box.getBoundingClientRect();
  const captionHeight=card.classList.contains('has-caption') ? 22 : 0;
  const adjustedRatio=mediaRect.width>0 ? mediaRect.width/(mediaRect.width/ratio+captionHeight) : ratio;
  box.style.setProperty('--image-ratio',String(adjustedRatio));
  return measureStickyLayout(ratio, mediaRect.width, captionHeight);
}
function readMultiAttachmentLayout(){
  const wrap=$('.view-content.multi-attachments .attachments');
  if(!wrap) return null;
  const count=$$('.view-content.multi-attachments .attachment').length;
  if(count<2) return null;
  const ratio=syncMultiAttachmentLayout() || Number(wrap.style.getPropertyValue('--multi-ratio')) || 1;
  return measureStickyLayout(ratio, wrap.getBoundingClientRect().width);
}
// Replacing a note or rotating an image invalidates pending load / IPC callbacks.
let fitRequest = 0;
function updateAspectRatio() {
  const request = ++fitRequest;
  const container = $('.view-content');
  if (state.edit || container?.classList.contains('free-attachments')) {
    api.setStickyAspectRatio?.(0);
    return;
  }
  const multi = container?.classList.contains('multi-attachments');
  const img = multi ? null : singleImageElement();
  const apply = async () => {
    if (request !== fitRequest || img && !img.isConnected) return;
    const layout = currentStickyLayout();
    await api.setStickyAspectRatio?.(layout || 0);
    if (!layout || state.fitApplied || request !== fitRequest) return;
    state.fitApplied = true;
    if ((multi || img) && layout.textFlexible) return;
    await api.fitStickyToImageLayout?.(layout);
    if (img) requestAnimationFrame(() => {
      if (request === fitRequest && img.isConnected) api.setStickyAspectRatio?.(readImageLayout() || layout);
    });
  };
  if (img && !(img.complete && img.naturalWidth)) img.addEventListener('load', apply, { once: true });
  else apply();
}
function currentStickyLayout(){
  if($('.view-content')?.classList.contains('free-attachments')) return {freeGrid:true,defaultHeight:FREE_GRID_DEFAULT_HEIGHT};
  if($('.view-content')?.classList.contains('multi-attachments')) return readMultiAttachmentLayout();
  return singleImageElement() ? readImageLayout() : readSingleMediaLayout();
}
function updateBodyScrollMode(){
  const body=$('#body');
  if(!body) return;
  if(!body.classList.contains('multi-media')){
    body.classList.remove('needs-scroll');
    return;
  }
  requestAnimationFrame(()=>{
    body.classList.toggle('needs-scroll', body.scrollHeight - body.clientHeight > 16);
  });
}
function contentNeedsVerticalExpand(){
  const body=$('#body');
  if(!body) return false;
  return body.scrollHeight - body.clientHeight > 4;
}
function updateExpandButton(){
  const btn=$('#expandYBtn');
  if(!btn) return;
  btn.title=state.verticalExpanded?'收缩':'上下弹开';
  btn.innerHTML=icon(state.verticalExpanded?'collapseY':'expandY');
}
async function toggleVerticalExpand(){
  const layout=currentStickyLayout();
  if(state.verticalExpanded){
    if(layout) await api.setStickyAspectRatio?.(layout);
    state.fitApplied=true;
    await api.collapseStickyVertically?.(layout||{});
    state.verticalExpanded=false;
  }else{
    if(layout) await api.setStickyAspectRatio?.(layout);
    else await api.setStickyAspectRatio?.(0);
    state.fitApplied=true;
    await api.expandStickyVertically?.();
    state.verticalExpanded=true;
  }
  updateExpandButton();
  showControls();
}
