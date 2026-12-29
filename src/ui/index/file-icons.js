function fileThumbMarkup(itemOrPath='',ext='file'){
  return `<span class="file-thumb"${iconPathAttr(itemOrPath)}><span class="file-label">${escapeHtml(String(ext || 'file').slice(0,8))}</span></span>`;
}
function folderThumbMarkup(itemOrPath=''){
  return `<span class="folder-thumb"></span>`;
}
function nativeFileIconKey(filePath=''){
  const key=String(filePath||'');
  return window.nativeAPI?.platform==='win32'?key.toLowerCase():key;
}

function rememberNativeFileIcon(key,dataUrl){
  if(!key) return;
  nativeFileIconCache.delete(key);
  nativeFileIconCache.set(key,dataUrl||null);
  while(nativeFileIconCache.size>NATIVE_FILE_ICON_CACHE_LIMIT){
    nativeFileIconCache.delete(nativeFileIconCache.keys().next().value);
  }
}

function applyNativeFileIcon(element,dataUrl){
  if(!element?.isConnected||!dataUrl) return;
  const image=document.createElement('img');
  image.className='native-file-icon';
  image.src=dataUrl;
  image.alt='';
  element.replaceChildren(image);
  element.classList.add('has-native-icon');
}

async function resolveNativeFileIcon(filePath){
  const key=nativeFileIconKey(filePath);
  if(!key) return '';
  if(nativeFileIconCache.has(key)){
    const cached=nativeFileIconCache.get(key);
    nativeFileIconCache.delete(key);
    nativeFileIconCache.set(key,cached);
    return cached||'';
  }
  let request=nativeFileIconRequests.get(key);
  if(!request){
    request=Promise.resolve(window.nativeAPI?.getFileIcon?.(filePath)||'')
      .catch(()=>'')
      .then(dataUrl=>{
        if(dataUrl) rememberNativeFileIcon(key,dataUrl);
        return dataUrl||'';
      })
      .finally(()=>nativeFileIconRequests.delete(key));
    nativeFileIconRequests.set(key,request);
  }
  return request;
}

function pumpNativeFileIconQueue(){
  while(nativeFileIconActive<NATIVE_FILE_ICON_CONCURRENCY&&nativeFileIconQueue.length){
    const task=nativeFileIconQueue.shift();
    nativeFileIconQueuedElements.delete(task.element);
    if(!task.element?.isConnected||task.element.dataset.iconPath!==task.path) continue;
    nativeFileIconActive+=1;
    resolveNativeFileIcon(task.path)
      .then(dataUrl=>{
        if(task.element?.isConnected&&task.element.dataset.iconPath===task.path) applyNativeFileIcon(task.element,dataUrl);
      })
      .catch(()=>{})
      .finally(()=>{
        nativeFileIconActive=Math.max(0,nativeFileIconActive-1);
        pumpNativeFileIconQueue();
      });
  }
}

function queueNativeFileIcon(element){
  const filePath=element?.dataset?.iconPath||'';
  if(!filePath||element.dataset.iconLoaded==='1'||nativeFileIconQueuedElements.has(element)) return;
  element.dataset.iconLoaded='1';
  nativeFileIconQueuedElements.add(element);
  nativeFileIconQueue.push({element,path:filePath});
  pumpNativeFileIconQueue();
}

function releaseNativeFileIconTargets(root=document){
  if(!root?.querySelectorAll) return;
  const targets=new Set(root.querySelectorAll('[data-icon-path]'));
  targets.forEach(element=>{
    try{ nativeFileIconObserver?.unobserve(element); }catch{}
    nativeFileIconObservedElements.delete(element);
    nativeFileIconQueuedElements.delete(element);
  });
  for(let index=nativeFileIconQueue.length-1;index>=0;index-=1){
    if(targets.has(nativeFileIconQueue[index].element)) nativeFileIconQueue.splice(index,1);
  }
}

function ensureNativeFileIconObserver(){
  if(nativeFileIconObserver||!('IntersectionObserver' in window)) return nativeFileIconObserver;
  nativeFileIconObserver=new IntersectionObserver(entries=>{
    entries.forEach(entry=>{
      if(!entry.isIntersecting) return;
      try{ nativeFileIconObserver?.unobserve(entry.target); }catch{}
      nativeFileIconObservedElements.delete(entry.target);
      queueNativeFileIcon(entry.target);
    });
  },{rootMargin:'240px'});
  return nativeFileIconObserver;
}

function hydrateNativeFileIcons(root=document){
  if(!window.nativeAPI?.getFileIcon||!root?.querySelectorAll) return;
  const observer=ensureNativeFileIconObserver();
  root.querySelectorAll('[data-icon-path]').forEach(element=>{
    const filePath=element.dataset.iconPath||'';
    const key=nativeFileIconKey(filePath);
    if(!filePath||element.dataset.iconLoaded==='1') return;
    if(nativeFileIconCache.has(key)){
      element.dataset.iconLoaded='1';
      const cached=nativeFileIconCache.get(key);
      nativeFileIconCache.delete(key);
      nativeFileIconCache.set(key,cached);
      if(cached) applyNativeFileIcon(element,cached);
      return;
    }
    if(observer){
      nativeFileIconObservedElements.add(element);
      observer.observe(element);
    }else{
      queueNativeFileIcon(element);
    }
  });
}
