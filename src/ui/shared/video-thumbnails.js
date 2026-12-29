function videoThumbMarkup(src,className=''){
  return `<span class="video-thumb ${className}"><video data-video-thumb src="${src}" preload="none" muted playsinline></video><span class="video-badge">▶</span></span>`;
}
function releaseVideoThumbnailResources(root=document){
  if(!root?.querySelectorAll) return;
  root.querySelectorAll('video[data-video-thumb]').forEach(video=>{
    try{ state.videoThumbObserver?.unobserve(video); }catch{}
    try{ video.pause(); }catch{}
    video.removeAttribute('src');
    try{ video.load(); }catch{}
  });
}
function resetVideoThumbObserver(root=document){
  if(root===document&&state.videoThumbObserver){
    try{ state.videoThumbObserver.disconnect(); }catch{}
    state.videoThumbObserver=null;
  }
  releaseVideoThumbnailResources(root);
}
function bindVideoThumbnails(root=document){
  if(!root?.querySelectorAll) return;
  if(!state.videoThumbObserver && 'IntersectionObserver' in window){
    state.videoThumbObserver=new IntersectionObserver(entries=>{
      entries.forEach(entry=>{
        if(!entry.isIntersecting) return;
        const video=entry.target;
        if(!video.isConnected || !video.hasAttribute('src')) return;
        state.videoThumbObserver?.unobserve(video);
        video.preload='metadata';
        try{ video.load(); }catch{}
      });
    },{rootMargin:document.getElementById('quickSearchInput') ? '160px' : '240px'});
  }
  root.querySelectorAll('video[data-video-thumb]').forEach(video=>{
    if(video.dataset.thumbBound) return;
    video.dataset.thumbBound='1';
    video.muted=true;
    video.playsInline=true;
    const seek=()=>{
      try{
        const target=Number.isFinite(video.duration) && video.duration>0 ? Math.min(0.2, Math.max(0.05, video.duration/20)) : 0.1;
        if(video.readyState>=1 && Math.abs(video.currentTime-target)>0.05) video.currentTime=target;
      }catch{}
    };
    video.addEventListener('loadedmetadata', seek, {once:true});
    video.addEventListener('loadeddata', ()=>{ try{ video.pause(); }catch{} }, {once:true});
    video.addEventListener('seeked', ()=>{ try{ video.pause(); }catch{} }, {once:true});
    video.addEventListener('error', ()=>video.closest('.video-thumb')?.classList.add('failed'), {once:true});
    if(state.videoThumbObserver) state.videoThumbObserver.observe(video);
    else{
      video.preload='metadata';
      try{ video.load(); }catch{}
      if(video.readyState>=1) seek();
    }
  });
}
