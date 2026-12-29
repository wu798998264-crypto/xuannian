function bindAttachmentActions(items=[]){
  $$('.attachment[data-attachment-index]').forEach(card=>{
    const item=items[Number(card.dataset.attachmentIndex)];
    let clickTimer=0;
    bindWindowGesture(card,{
      begin:api.beginStickyMove,update:api.updateStickyMove,end:api.endStickyMove,threshold:5,
      accept:event=>!state.edit && !event.target.closest('button,[data-open-media]')
        && !(item?.kind==='image' && event.target.closest('img:not(.native-file-icon)')),
      onPress:()=>{ card.dataset.dragged=''; focusStickyWindowThrottled(true); },
      onDrag:()=>{ card.dataset.dragged='1'; clearTimeout(clickTimer); },
    });
    const startSystemImageDrag=(img)=>{
      if(!img) return false;
      card.dataset.dragged='1';
      clearTimeout(clickTimer);
      const dataUrl=img.currentSrc || img.src || src(item);
      if(!dataUrl) return false;
      const ok=api.startImageDrag?.(dataUrl,label(item)||'image.png');
      setTimeout(()=>{if(card.dataset.dragged==='1')card.dataset.dragged='';},900);
      return ok!==false;
    };
    card.addEventListener('dragstart',event=>{
      if(state.edit || item?.kind!=='image') return;
      const img=event.target?.closest?.('img:not(.native-file-icon)');
      if(!img) return;
      event.preventDefault();
      event.stopPropagation();
      card.dataset.dragged='1';
      if(event.dataTransfer){
        event.dataTransfer.effectAllowed='copy';
        try{event.dataTransfer.setData('text/plain',label(item)||'image.png');}catch{}
      }
      startSystemImageDrag(img);
    });
    card.addEventListener('click',event=>{
      if(event.target?.closest?.('[data-open-media]')) return;
      if(card.dataset.dragged==='1'){
        event.preventDefault();
        event.stopPropagation();
        card.dataset.dragged='';
        return;
      }
      event.stopPropagation();
      clearTimeout(clickTimer);
      clickTimer=setTimeout(async()=>{
        const ok=await copyAttachment(item,card);
        toast(ok===false?'复制失败':'已复制');
      },180);
    });
    card.addEventListener('dblclick',async event=>{
      event.stopPropagation();
      clearTimeout(clickTimer);
      const ok=await openAttachment(item);
      if(ok===false) toast('无法打开');
    });
    card.querySelector('[data-open-media]')?.addEventListener('click',async event=>{
      event.preventDefault();
      event.stopPropagation();
      clearTimeout(clickTimer);
      const ok=await openAttachment(item);
      if(ok===false) toast('无法打开');
    });
  });
}
function handlePaste(event){
  return receiveEditorAttachments(()=>pastedAttachments(event));
}
function bindIntake(root){
  root.addEventListener('paste',handlePaste);
  root.addEventListener('dragover',e=>{if(Array.from(e.dataTransfer?.types||[]).includes('Files'))e.preventDefault();});
  root.addEventListener('drop',async e=>{if(!e.dataTransfer?.files?.length)return;e.preventDefault();await addBrowserFiles(e.dataTransfer.files);});
}
function bindVideoThumbnails(){
  $$('video[data-video-thumb]').forEach(video=>{try{video.currentTime=0.1;}catch{}});
}
function bindMediaLayoutRefresh(){
  const refresh=()=>{state.fitApplied=false;syncMultiAttachmentLayout();updateAspectRatio();updateBodyScrollMode();};
  $$('.view-content.multi-attachments img:not(.native-file-icon),.view-content.free-attachments img:not(.native-file-icon)').forEach(img=>{
    if(img.complete&&img.naturalWidth) return;
    img.addEventListener('load',refresh,{once:true});
  });
  $$('.view-content.multi-attachments video,.view-content.free-attachments video,.view-content:not(.multi-attachments) video').forEach(video=>{
    if(video.videoWidth&&video.videoHeight) return;
    video.addEventListener('loadedmetadata',refresh,{once:true});
  });
}

function bindResizeHandles(){
  bindWindowEdges(api.beginStickyResize,api.updateStickyResize,api.endStickyResize,()=>focusStickyWindowThrottled(true));
}
function focusStickyWindowThrottled(force=false){
  const now=Date.now();
  if(!force && now-lastFocusAt<300) return;
  lastFocusAt=now;
  api.focusStickyWindow?.();
}
