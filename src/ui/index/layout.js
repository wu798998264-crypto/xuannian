const NOTE_SIDEBAR_WIDTH_KEY='xuannian-note-sidebar-width-v1';

function noteSidebarWidthBounds(layout=$('#noteLayout')){
  const measuredWidth=Math.max(0,Number(layout?.getBoundingClientRect?.().width||layout?.clientWidth||0));
  const layoutWidth=measuredWidth||Math.max(0,window.innerWidth-62);
  const min=window.innerWidth<=760?160:200;
  const max=Math.max(min,Math.min(420,Math.floor(layoutWidth*0.48),Math.floor(layoutWidth-300)));
  return {min,max};
}

function applyNoteSidebarWidth(value,{persist=false}={}){
  const layout=$('#noteLayout');
  const handle=$('#noteSidebarResizeHandle');
  if(!layout) return 0;
  const {min,max}=noteSidebarWidthBounds(layout);
  const width=Math.round(Math.max(min,Math.min(max,Number(value)||236)));
  layout.style.setProperty('--note-sidebar-width',`${width}px`);
  if(handle){
    handle.setAttribute('aria-valuemin',String(min));
    handle.setAttribute('aria-valuemax',String(max));
    handle.setAttribute('aria-valuenow',String(width));
  }
  if(persist){
    try{ localStorage.setItem(NOTE_SIDEBAR_WIDTH_KEY,String(width)); }catch{}
  }
  return width;
}

function bindNoteSidebarResize(){
  const layout=$('#noteLayout');
  const handle=$('#noteSidebarResizeHandle');
  if(!layout||!handle||handle.dataset.resizeBound) return;
  handle.dataset.resizeBound='1';
  let savedWidth=236;
  try{ savedWidth=Number(localStorage.getItem(NOTE_SIDEBAR_WIDTH_KEY)||236); }catch{}
  let preferredWidth=savedWidth;
  applyNoteSidebarWidth(savedWidth);
  let pointerId=null;
  let pendingWidth=0;
  let frame=0;
  const flush=()=>{
    frame=0;
    if(pointerId===null||!pendingWidth) return;
    applyNoteSidebarWidth(pendingWidth);
  };
  const queue=event=>{
    pendingWidth=event.clientX-layout.getBoundingClientRect().left;
    if(!frame) frame=requestAnimationFrame(flush);
  };
  const finish=event=>{
    if(pointerId===null||(event&&event.pointerId!==pointerId)) return;
    if(frame){ cancelAnimationFrame(frame); frame=0; }
    if(pendingWidth) preferredWidth=applyNoteSidebarWidth(pendingWidth,{persist:true});
    try{ handle.releasePointerCapture(pointerId); }catch{}
    pointerId=null;
    pendingWidth=0;
    layout.classList.remove('sidebar-resizing');
    document.body.classList.remove('resizing-note-sidebar');
  };
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0||pointerId!==null) return;
    event.preventDefault();
    pointerId=event.pointerId;
    pendingWidth=0;
    layout.classList.add('sidebar-resizing');
    document.body.classList.add('resizing-note-sidebar');
    try{ handle.setPointerCapture(pointerId); }catch{}
    queue(event);
  });
  handle.addEventListener('pointermove',event=>{
    if(event.pointerId!==pointerId) return;
    queue(event);
  });
  handle.addEventListener('pointerup',finish);
  handle.addEventListener('pointercancel',finish);
  handle.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home'].includes(event.key)) return;
    event.preventDefault();
    const current=Number(handle.getAttribute('aria-valuenow')||236);
    preferredWidth=applyNoteSidebarWidth(event.key==='Home'?236:current+(event.key==='ArrowLeft'?-12:12),{persist:true});
  });
  handle.addEventListener('dblclick',()=>{ preferredWidth=applyNoteSidebarWidth(236,{persist:true}); });
  window.addEventListener('resize',()=>applyNoteSidebarWidth(preferredWidth),{passive:true});
}
