function fileSearchResultType(item){
  if(item?.kind==='folder') return '';
  if(['document','image','video','audio'].includes(item?.fileType)) return item.fileType;
  if(['image','video','audio'].includes(item?.mediaKind)) return item.mediaKind;
  const value=String(item?.path||item?.name||'');
  const fileName=value.split(/[\\/]/).pop()||'';
  const dot=fileName.lastIndexOf('.');
  if(dot<0) return '';
  const extension=fileName.slice(dot+1).toLowerCase();
  for(const [kind,extensions] of Object.entries(FILE_SEARCH_TYPE_EXTENSIONS)){
    if(extensions.has(extension)) return kind;
  }
  return '';
}

function fileSearchIcon(kind,fileType=''){
  if(kind==='folder') return '<svg viewBox="0 0 24 24"><path d="M3.5 7.5h6l2-2h9v13h-17Z"></path><path d="M3.5 9h17"></path></svg>';
  if(fileType==='image') return '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2"></rect><circle cx="9" cy="10" r="1.5"></circle><path d="m5.5 17 4-4 3 3 2.5-2.5 3.5 3.5"></path></svg>';
  if(fileType==='video') return '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="2"></rect><path d="m10 9 5 3-5 3Z"></path></svg>';
  if(fileType==='audio') return '<svg viewBox="0 0 24 24"><path d="M9 17.5V6l9-2v11.5"></path><circle cx="6.5" cy="17.5" r="2.5"></circle><circle cx="15.5" cy="15.5" r="2.5"></circle></svg>';
  if(fileType==='document') return '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4V20H6Z"></path><path d="M14 3.5V8h4M9 12h6M9 15h6"></path></svg>';
  return '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4V20H6Z"></path><path d="M14 3.5V8h4"></path></svg>';
}

function fileThumbnailKey(item){
  const path=String(item?.path||'');
  return `${window.nativeAPI?.platform==='win32'?path.toLowerCase():path}|${item?.size??''}|${item?.modifiedAt??''}`;
}

function resetFileThumbnailQueue(){
  fileThumbnailGeneration+=1;
  fileThumbnailScheduleToken+=1;
  fileThumbnailQueue.length=0;
  fileThumbnailQueuedKeys.clear();
  fileThumbnailDesiredKeys.clear();
  fileThumbnailFailureCounts.clear();
  fileThumbnailRetryDue.clear();
  fileThumbnailUnavailableKeys.clear();
  clearTimeout(fileThumbnailRetryTimer);
  fileThumbnailRetryTimer=null;
  Array.from(fileThumbnailActiveReleases.values()).forEach(release=>release());
}

function rememberFileThumbnail(key,dataUrl){
  if(!key||!dataUrl) return;
  fileThumbnailCache.delete(key);
  fileThumbnailCache.set(key,dataUrl);
  while(fileThumbnailCache.size>FILE_THUMBNAIL_CACHE_LIMIT){
    fileThumbnailCache.delete(fileThumbnailCache.keys().next().value);
  }
}

const fileThumbnailNodes=new Map();
function fileThumbnailTargets(key){
  return (fileThumbnailNodes.get(key)||[]).filter(element=>element.isConnected&&element.dataset.fileThumbnailKey===key);
}

function applyFileThumbnail(key,dataUrl){
  if(!dataUrl) return;
  fileThumbnailUnavailableKeys.delete(key);
  fileThumbnailTargets(key).forEach(element=>{
    element.closest('.file-primary')?.querySelector('.file-preview-unavailable')?.remove();
    if(element.dataset.thumbnailLoaded==='1') return;
    const image=document.createElement('img');
    image.className='file-thumbnail';
    image.alt='';
    image.decoding='async';
    image.src=dataUrl;
    element.replaceChildren(image);
    element.dataset.thumbnailLoaded='1';
    element.classList.add('has-thumbnail');
  });
}

function markFileThumbnailUnavailable(key){
  if(!key) return;
  fileThumbnailUnavailableKeys.add(key);
  fileThumbnailTargets(key).forEach(element=>{
    const primary=element.closest('.file-primary');
    if(!primary||primary.querySelector('.file-preview-unavailable')) return;
    const marker=document.createElement('span');
    marker.className='file-preview-unavailable';
    marker.textContent='不可预览';
    element.insertAdjacentElement('afterend',marker);
  });
}

function clearFileThumbnailRetry(key){
  fileThumbnailFailureCounts.delete(key);
  fileThumbnailRetryDue.delete(key);
}

function armFileThumbnailRetryTimer(){
  clearTimeout(fileThumbnailRetryTimer);
  fileThumbnailRetryTimer=null;
  let nextAt=Infinity;
  for(const [key,retry] of fileThumbnailRetryDue.entries()){
    if(retry.generation!==fileThumbnailGeneration||!fileThumbnailDesiredKeys.has(key)){
      fileThumbnailRetryDue.delete(key);
      fileThumbnailFailureCounts.delete(key);
      continue;
    }
    nextAt=Math.min(nextAt,retry.at);
  }
  if(!Number.isFinite(nextAt)) return;
  fileThumbnailRetryTimer=setTimeout(()=>{
    fileThumbnailRetryTimer=null;
    const now=Date.now();
    for(const [key,retry] of fileThumbnailRetryDue.entries()){
      if(retry.generation!==fileThumbnailGeneration||!fileThumbnailDesiredKeys.has(key)){
        fileThumbnailRetryDue.delete(key);
        fileThumbnailFailureCounts.delete(key);
      }else if(retry.at<=now+10){
        fileThumbnailRetryDue.delete(key);
      }
    }
    queueVisibleFileThumbnails();
    armFileThumbnailRetryTimer();
  },Math.max(0,nextAt-Date.now()));
}

function scheduleFileThumbnailRetry(task){
  if(task.generation!==fileThumbnailGeneration||!fileThumbnailDesiredKeys.has(task.key)) return;
  const failures=(fileThumbnailFailureCounts.get(task.key)||0)+1;
  fileThumbnailFailureCounts.set(task.key,failures);
  const delay=FILE_THUMBNAIL_RETRY_DELAYS_MS[Math.min(failures-1,FILE_THUMBNAIL_RETRY_DELAYS_MS.length-1)];
  fileThumbnailRetryDue.set(task.key,{at:Date.now()+delay,generation:task.generation});
  armFileThumbnailRetryTimer();
}

function hideFileThumbnailPreview(){
  const preview=$('#fileThumbnailPreview');
  if(!preview) return;
  preview.classList.remove('show');
  const image=preview.querySelector('img');
  if(image) image.removeAttribute('src');
}

function showFileThumbnailPreview(target){
  const source=target?.querySelector('.file-thumbnail')?.src||'';
  const preview=$('#fileThumbnailPreview');
  const image=preview?.querySelector('img');
  if(!source||!preview||!image) return;
  image.src=source;
  preview.classList.add('show');
  const targetRect=target.getBoundingClientRect();
  requestAnimationFrame(()=>{
    if(!preview.classList.contains('show')) return;
    const previewRect=preview.getBoundingClientRect();
    let left=targetRect.right+10;
    if(left+previewRect.width>innerWidth-10) left=targetRect.left-previewRect.width-10;
    left=Math.max(10,Math.min(innerWidth-previewRect.width-10,left));
    const top=Math.max(10,Math.min(innerHeight-previewRect.height-10,targetRect.top+(targetRect.height-previewRect.height)/2));
    preview.style.left=`${Math.round(left)}px`;
    preview.style.top=`${Math.round(top)}px`;
  });
}

function pumpFileThumbnailQueue(){
  if(fileThumbnailQueuePaused) return;
  while(fileThumbnailActive<FILE_THUMBNAIL_CONCURRENCY&&fileThumbnailRequestKeys.size<FILE_THUMBNAIL_MAX_PENDING_REQUESTS&&fileThumbnailQueue.length){
    const task=fileThumbnailQueue.shift();
    fileThumbnailQueuedKeys.delete(task.key);
    if(task.generation!==fileThumbnailGeneration||!fileThumbnailDesiredKeys.has(task.key)||fileThumbnailRequestKeys.has(task.key)) continue;
    fileThumbnailActive+=1;
    fileThumbnailActiveKeys.add(task.key);
    fileThumbnailRequestKeys.add(task.key);
    let timeoutId=null;
    let slotReleased=false;
    const releaseSlot=()=>{
      if(slotReleased) return;
      slotReleased=true;
      clearTimeout(timeoutId);
      fileThumbnailActive=Math.max(0,fileThumbnailActive-1);
      fileThumbnailActiveKeys.delete(task.key);
      fileThumbnailActiveReleases.delete(task.key);
      pumpFileThumbnailQueue();
    };
    fileThumbnailActiveReleases.set(task.key,releaseSlot);
    timeoutId=setTimeout(releaseSlot,FILE_THUMBNAIL_TIMEOUT_MS);
    const request=Promise.resolve(api.getFileThumbnail?.(task.path,{width:96,height:64})||'').catch(()=> '');
    request.then(dataUrl=>{
      if(!fileThumbnailDesiredKeys.has(task.key)) return;
      if(!dataUrl){
        markFileThumbnailUnavailable(task.key);
        scheduleFileThumbnailRetry(task);
        return;
      }
      clearFileThumbnailRetry(task.key);
      rememberFileThumbnail(task.key,dataUrl);
      applyFileThumbnail(task.key,dataUrl);
    }).finally(()=>{
      fileThumbnailRequestKeys.delete(task.key);
      releaseSlot();
      pumpFileThumbnailQueue();
    });
  }
}

function fileThumbnailWindowRange(list,total=state.fileSearch.results.length){
  if(!list||total<=0) return {start:0,visibleEnd:0,end:0};
  const scrollTop=Math.max(0,Number(list.scrollTop)||0);
  const viewportHeight=Math.max(FILE_RESULT_ROW_HEIGHT,Number(list.clientHeight)||0);
  const start=Math.min(total-1,Math.floor(scrollTop/FILE_RESULT_ROW_HEIGHT));
  const visibleEnd=Math.min(total,Math.max(start+1,Math.ceil((scrollTop+viewportHeight)/FILE_RESULT_ROW_HEIGHT)));
  return {start,visibleEnd,end:Math.min(total,visibleEnd+FILE_THUMBNAIL_PREFETCH_ROWS)};
}

function queueVisibleFileThumbnails(){
  const list=$('#fileResultList');
  const results=state.fileSearch.results;
  if(!list||!api.getFileThumbnail||state.view!=='search'||!results.length) return;
  const range=fileThumbnailWindowRange(list,results.length);
  const desired=[];
  const desiredKeys=new Set();
  const appendRange=(start,end,priority)=>{
    for(let index=start;index<end;index+=1){
      const item=results[index];
      if(!['image','video'].includes(fileSearchResultType(item))) continue;
      const key=fileThumbnailKey(item);
      const filePath=String(item?.path||'');
      if(!key||!filePath||desiredKeys.has(key)) continue;
      desiredKeys.add(key);
      desired.push({key,path:filePath,index,priority,generation:fileThumbnailGeneration});
    }
  };
  appendRange(range.start,range.visibleEnd,0);
  appendRange(range.visibleEnd,range.end,1);
  fileThumbnailQueuePaused=true;
  try{
    fileThumbnailDesiredKeys.clear();
    desiredKeys.forEach(key=>fileThumbnailDesiredKeys.add(key));
    for(const key of Array.from(fileThumbnailFailureCounts.keys())){
      if(!desiredKeys.has(key)) clearFileThumbnailRetry(key);
    }
    for(const [key,release] of Array.from(fileThumbnailActiveReleases.entries())){
      if(!desiredKeys.has(key)) release();
    }
    fileThumbnailQueue.length=0;
    fileThumbnailQueuedKeys.clear();
    desired.forEach(task=>{
      if(fileThumbnailCache.has(task.key)){
        const cached=fileThumbnailCache.get(task.key);
        fileThumbnailCache.delete(task.key);
        fileThumbnailCache.set(task.key,cached);
        applyFileThumbnail(task.key,cached);
        return;
      }
      if(fileThumbnailRequestKeys.has(task.key)) return;
      const retry=fileThumbnailRetryDue.get(task.key);
      if(retry&&retry.generation===fileThumbnailGeneration&&retry.at>Date.now()) return;
      fileThumbnailQueuedKeys.add(task.key);
      fileThumbnailQueue.push(task);
    });
  }finally{
    fileThumbnailQueuePaused=false;
  }
  pumpFileThumbnailQueue();
  armFileThumbnailRetryTimer();
}

function scheduleVisibleFileThumbnails(){
  const generation=fileThumbnailGeneration;
  const token=++fileThumbnailScheduleToken;
  setTimeout(()=>{
    if(token!==fileThumbnailScheduleToken||generation!==fileThumbnailGeneration) return;
    queueVisibleFileThumbnails();
  },state.fileSearch.engineStatus==='searching'?85:0);
}
