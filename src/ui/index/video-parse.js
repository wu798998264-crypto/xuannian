function stopBilibiliLoginMonitor(){
  clearTimeout(state.media.bilibiliLoginMonitorTimer);
  state.media.bilibiliLoginMonitorTimer=null;
  state.media.bilibiliLoginMonitorToken=Number(state.media.bilibiliLoginMonitorToken||0)+1;
  state.media.bilibiliLoginSourceUrl='';
}

function startBilibiliLoginMonitor(sourceUrl='',portalIndex=0,{requireSessionChange=false}={}){
  stopBilibiliLoginMonitor();
  const source=String(sourceUrl||'').trim();
  if(!source) return;
  const token=Number(state.media.bilibiliLoginMonitorToken||0)+1;
  state.media.bilibiliLoginMonitorToken=token;
  state.media.bilibiliLoginSourceUrl=source;
  const deadline=Date.now()+10*60*1000;
  let initialSessionCaptured=false;
  let initialFingerprint='';
  let observedSignedOut=false;
  const poll=async()=>{
    if(token!==state.media.bilibiliLoginMonitorToken||state.media.bilibiliLoginSourceUrl!==source) return;
    const current=resolveMediaVideoProviderFallback($('#mediaVideoInput')?.value||'');
    if(current?.sourceUrl!==source){ stopBilibiliLoginMonitor(); return; }
    let status={authenticated:false,sessionFingerprint:''};
    try{ status=await api.getBilibiliSessionStatus(); }catch{}
    if(token!==state.media.bilibiliLoginMonitorToken) return;
    const authenticated=!!status?.authenticated;
    const fingerprint=String(status?.sessionFingerprint||'');
    if(!initialSessionCaptured){
      initialSessionCaptured=true;
      initialFingerprint=fingerprint;
    }
    if(!authenticated) observedSignedOut=true;
    const sessionChanged=!requireSessionChange||observedSignedOut||!initialFingerprint||fingerprint!==initialFingerprint;
    if(authenticated&&sessionChanged){
      stopBilibiliLoginMonitor();
      state.media.browserVisible=false;
      clearMediaManualPortal('video');
      api.setMediaBrowserBounds({},false,'browser');
      toast('哔哩哔哩登录成功，已自动返回并重新解析');
      await parseMediaVideo(Number(portalIndex||0),{force:true});
      return;
    }
    if(Date.now()>=deadline){ stopBilibiliLoginMonitor(); return; }
    state.media.bilibiliLoginMonitorTimer=setTimeout(poll,900);
  };
  state.media.bilibiliLoginMonitorTimer=setTimeout(poll,350);
}

async function offerMediaManualPortal(kind='video',reason='automation-error',url=''){
  const current=state.media.manualPortal||{};
  const bilibiliLogin=kind==='video'&&['bilibili-login-required','bilibili-access-preview-only'].includes(String(reason||''));
  const bilibiliLoginRequired=reason==='bilibili-login-required';
  const targetUrl=bilibiliLogin
    ?String(state.media.videoParse.sourceUrl||state.media.videoProvider?.sourceUrl||url||'')
    :(kind==='video'?MEDIA_VIDEO_PRIMARY_PORTAL:String(url||state.media.browser.url||''));
  state.media.manualPortal={...current,available:true,kind,url:targetUrl,reason,prompting:!!current.prompting};
  renderMediaManualPortal();
  if(current.prompting) return;
  if(kind==='audio') return;
  state.media.manualPortal.prompting=true;
  const site=bilibiliLogin?'哔哩哔哩':(kind==='audio'?'歌曲宝':'Seekin');
  const detail=mediaPortalFailureMessage(reason,kind).replace(/。请.*$/,'');
  const confirmed=await showConfirmModal({
    title:bilibiliLogin?'需要登录会员':'需要手动处理',
    message:bilibiliLogin?`${detail}。点击确认后在玄念内重新登录哔哩哔哩会员；检测到登录成功后会自动收起原站、返回操作页面并重新解析。`:`${detail}。是否在玄念内打开${site}手动完成？`,
    confirmText:bilibiliLogin?'去登录':'打开原站',
    cancelText:'取消',
  });
  state.media.manualPortal.prompting=false;
  if(confirmed){
    await toggleMediaManualPortal(kind,{forceOpen:true});
    if(bilibiliLogin&&state.media.browserVisible){
      startBilibiliLoginMonitor(targetUrl,Number(state.media.videoParse.portalIndex||0),{requireSessionChange:!bilibiliLoginRequired});
    }
  }
}

function handleMediaVideoParseFailure(reason='automation-error'){
  const provider=state.media.videoProvider;
  const routes=mediaPortalRoutes(provider);
  const currentIndex=Math.max(0,Number(state.media.videoParse.portalIndex||0));
  const current=routes[currentIndex];
  if(MEDIA_PORTAL_CONTENT_FAILURES.has(reason)){
    state.media.pendingVideoDownload=null;
    state.media.videoParse={...state.media.videoParse,status:'error',error:reason};
    renderMediaPortalWorkspace();
    toast(mediaPortalFailureMessage(reason,'video'));
    return;
  }
  if(!current){
    state.media.pendingVideoDownload=null;
    toast(mediaPortalFailureMessage(reason,'video'));
    void offerMediaManualPortal('video',reason,state.media.browser.url);
    return;
  }
  if(!MEDIA_PORTAL_CONFIRMED_PROVIDER_FAILURES.has(reason)){
    state.media.pendingVideoDownload=null;
    state.media.videoParse={...state.media.videoParse,status:'error',error:reason};
    renderMediaPortalWorkspace();
    toast('主下载站仍在处理或未给出明确失败结果，已保持在 Seekin，不切换备用站');
    return;
  }
  recordMediaPortalFailure(current,reason,state.media.videoParse.sourceUrl);
  const nextIndex=currentIndex+1<routes.length?currentIndex+1:-1;
  if(nextIndex<0){
    state.media.pendingVideoDownload=null;
    state.media.videoParse={...state.media.videoParse,status:'error',error:reason};
    renderMediaPortalWorkspace();
    toast(mediaPortalFailureMessage(reason,'video'));
    void offerMediaManualPortal('video',reason,current.url);
    return;
  }
  const next=routes[nextIndex];
  toast(`${current.label} 未完成解析，正在尝试 ${next.label}${next.requiresVpn?'（可能需要 VPN）':''}`);
  const failed=state.media.videoParse;
  setTimeout(()=>{ if(state.media.videoParse===failed) parseMediaVideo(nextIndex,{force:true}); },120);
}

function renderMediaAutomationProgress(){
  const progress=state.media.portalProgress||{};
  const element=$('#mediaAutomationProgress');
  if(!element) return;
  clearTimeout(state.media.portalProgressHideTimer);
  state.media.portalProgressHideTimer=null;
  const visible=progress.status==='running'&&(!progress.kind||progress.kind===state.media.kind);
  element.hidden=!visible;
  if($('#mediaAutomationProgressText')) $('#mediaAutomationProgressText').textContent=progress.message||'正在处理';
  const preparingMusic=progress.kind==='audio'&&progress.operation==='download'&&progress.status==='running';
  const bar=$('#mediaAutomationProgressBar');
  const percent=Math.round(Math.max(0,Math.min(100,progress.percent||0)));
  $('#mediaAutomationProgressPercent').textContent=preparingMusic?'':percent+'%';
  if(preparingMusic) bar.removeAttribute('value'); else bar.value=percent;
}

function syncMediaLaunchClearButtons(){
  const videoInput=$('#mediaVideoInput');
  const musicInput=$('#mediaMusicInput');
  if($('#mediaClearVideoInput')) $('#mediaClearVideoInput').hidden=!String(videoInput?.value||'');
  if($('#mediaClearMusicInput')) $('#mediaClearMusicInput').hidden=!String(musicInput?.value||'');
}

// The direct parser registers its operations once. Keep the portal fallback
// available for clients without that integration and all existing call sites.
let videoLauncher = null;

async function clearMediaLaunchInput(kind='video'){
  const audio=kind==='audio';
  const input=$(audio?'#mediaMusicInput':'#mediaVideoInput');
  if(input) input.value='';
  syncMediaLaunchClearButtons();
  if(audio){
    if(!state.media.preparingMusicOperation) closeMediaMusicVerification();
    resetMusicPreview();
    state.media.musicSearchGeneration=Number(state.media.musicSearchGeneration||0)+1;
    state.media.musicOperation=null;
    state.media.musicSearch={status:'idle',requestId:-1,query:'',results:[],error:''};
  }else{
    stopBilibiliLoginMonitor();
    clearTimeout(state.media.videoParseTimer);
    state.media.videoParseTimer=null;
    state.media.videoProvider=null;
    state.media.pendingVideoDownload=null;
    state.media.videoParse={status:'idle',requestId:-1,sourceUrl:'',previewUrl:'',embeddedPreview:false,title:'',qualityLabel:'',qualityOptions:[],selectedQualityIndex:0,mediaActions:[],selectedActionId:'video',downloadReady:false,error:'',portalIndex:0,portalUrl:''};
  }
  if(!state.media.preparingMusicOperation){
    state.media.portalProgress={status:'idle',requestId:0,kind:audio?'audio':'video',operation:audio?'search':'parse',percent:0,message:'',reason:''};
    clearMediaManualPortal(audio?'audio':'video');
    api.setMediaBrowserBounds({},false,'browser');
  }
  renderMediaPortalWorkspace();
  renderMediaBrowserState();
  // Focus immediately. When a delayed reset finishes the user may already
  // be typing in another control or have changed media tabs.
  input?.focus();
  const cancel=audio?null:videoLauncher?.clear();
  try{ await api.resetMediaPortal(audio?'audio':'video'); }catch{}
  await cancel;
}

function updateMediaVideoProvider({autoParse=false,immediate=false}={}){
  if(videoLauncher) return videoLauncher.update(autoParse,immediate);
  clearTimeout(state.media.videoParseTimer);
  state.media.videoParseTimer=null;
  const value=String($('#mediaVideoInput')?.value||'').trim();
  const provider=resolveMediaVideoProviderFallback(value);
  state.media.videoProvider=provider;
  const routes=mediaPortalRoutes(provider);
  const selectedIndex=0;
  const selectedRoute=routes[selectedIndex];
  const label=$('#mediaVideoProvider');
  if(label) label.innerHTML=provider?`<span class="media-provider-pill">${escapeHtml(provider.label)} · ${escapeHtml(selectedRoute?.label||'下载站')}</span>`:'等待识别平台';
  const fallback=$('#mediaVideoFallback');
  if(fallback) fallback.hidden=true;
  if(state.media.videoParse.sourceUrl&&state.media.videoParse.sourceUrl!==provider?.sourceUrl){
    state.media.pendingVideoDownload=null;
    state.media.videoParse={status:'idle',requestId:0,sourceUrl:'',previewUrl:'',embeddedPreview:false,title:'',qualityLabel:'',qualityOptions:[],selectedQualityIndex:0,mediaActions:[],selectedActionId:'video',downloadReady:false,error:'',portalIndex:selectedIndex,portalUrl:selectedRoute?.url||''};
  }
  renderMediaPortalWorkspace();
  if(autoParse&&provider){
    const expected=provider.sourceUrl;
    state.media.videoParseTimer=setTimeout(()=>{
      state.media.videoParseTimer=null;
      const current=resolveMediaVideoProviderFallback($('#mediaVideoInput')?.value||'');
      if(current?.sourceUrl===expected) parseMediaVideo(null);
    },650);
  }
}

async function parseMediaVideo(routeSelection=null,{force=false}={}){
  if(videoLauncher) return videoLauncher.parse();
  stopBilibiliLoginMonitor();
  clearTimeout(state.media.videoParseTimer);
  state.media.videoParseTimer=null;
  const value=$('#mediaVideoInput')?.value||'';
  const provider=await api.resolveMediaVideoProvider(value).catch(()=>null);
  if(value!==$('#mediaVideoInput')?.value) return;
  if(!provider){
    toast('暂不支持这个链接');
    return;
  }
  clearMediaManualPortal('video');
  if(!force&&state.media.videoParse.status==='parsing'&&state.media.videoParse.sourceUrl===provider.sourceUrl) return;
  state.media.videoProvider=provider;
  updateMediaVideoProvider();
  const routes=mediaPortalRoutes(provider);
  let portalIndex=Number.isInteger(routeSelection)?routeSelection:0;
  if(portalIndex<0||portalIndex>=routes.length){
    state.media.videoParse={...state.media.videoParse,status:'error',sourceUrl:provider.sourceUrl,error:'daily-portals-unavailable'};
    renderMediaPortalWorkspace();
    toast(mediaPortalFailureMessage('daily-portals-unavailable','video'));
    void offerMediaManualPortal('video','daily-portals-unavailable',String(state.media.browser.url||routes.at(-1)?.url||''));
    return;
  }
  const route=routes[portalIndex];
  const url=route.url;
  state.media.videoParse={status:'parsing',requestId:0,sourceUrl:provider.sourceUrl,previewUrl:'',embeddedPreview:false,title:'',qualityLabel:'',qualityOptions:[],selectedQualityIndex:0,mediaActions:[],selectedActionId:'video',downloadReady:false,error:'',portalIndex,portalUrl:url};
  state.media.browserVisible=false;
  state.media.browser={...state.media.browser,ready:true,loading:true,opening:true,url,autoActionMissing:false,qualityLabel:'',externalOpened:false};
  renderMediaPortalWorkspace();
  renderMediaBrowserState();
  const pending=state.media.videoParse;
  const opened=await api.openMediaPortal(url,'download',provider.sourceUrl,true,'','highest','video-parse',value).catch(()=>null);
  if(state.media.videoParse!==pending) return;
  if(!opened||opened?.ok===false){
    state.media.videoParse={...state.media.videoParse,status:'error',error:'load-error'};
    renderMediaPortalWorkspace();
    handleMediaVideoParseFailure('load-error');
    return;
  }
  if(state.media.videoParse.status==='parsing'&&state.media.videoParse.sourceUrl===provider.sourceUrl){
    state.media.videoParse.requestId=Number(opened?.requestId||0);
  }
  toast(`${portalIndex?'正在通过 '+route.label+' 解析视频':'正在解析视频'}${route.requiresVpn?'（需要 VPN）':''}`);
}

function bindReliableMediaButton(button,action){
  if(!button||typeof action!=='function') return;
  let lastPointerAt=0;
  button.addEventListener('pointerdown',event=>{
    if(event.button!==0||button.disabled) return;
    lastPointerAt=performance.now();
    event.preventDefault();
    action();
  });
  button.addEventListener('click',event=>{
    if(event.detail>0&&performance.now()-lastPointerAt<600) return;
    action();
  });
}

async function downloadParsedVideo(favorite=false,options={}){
  const parsed=state.media.videoParse;
  if(state.media.videoDownloadBusy) return;
  if(parsed.status!=='ready'||!parsed.downloadReady){
    toast('请先等待视频解析完成');
    return;
  }
  state.media.videoDownloadBusy=true;
  renderMediaPortalWorkspace();
  let collection=Object.prototype.hasOwnProperty.call(options,'collection')?String(options.collection||''):'';
  let result=null;
  try{
    const mediaActions=Array.isArray(parsed.mediaActions)?parsed.mediaActions:[];
    const selectedAction=mediaActions.find(action=>action.id===String(parsed.selectedActionId||'video'))||mediaActions[0]||null;
    if(selectedAction?.id==='backup'&&!selectedAction.href&&Number(selectedAction.candidateIndex??-1)<0){
      state.media.videoDownloadBusy=false;
      renderMediaPortalWorkspace();
      await toggleMediaManualPortal('video',{forceOpen:true});
      return;
    }
    if(favorite&&!Object.prototype.hasOwnProperty.call(options,'collection')){
      api.setMediaBrowserBounds({},false,'browser');
      try{
        collection=await showMediaCollectionPicker(selectedAction?.kind==='audio'?'audio':'video');
      }finally{
        syncMediaBrowserBounds();
      }
    }
    if(collection===null||parsed!==state.media.videoParse) return;
    const qualityOptions=Array.isArray(parsed.qualityOptions)?parsed.qualityOptions:[];
    const selectedQualityIndex=qualityOptions.length
      ?Math.max(0,Math.min(qualityOptions.length-1,Number(parsed.selectedQualityIndex)||0))
      :0;
    result=await api.downloadParsedMediaVideo(favorite?'favorite':'download',collection,selectedAction?.id||selectedQualityIndex);
  }catch(error){
    toast('下载通道启动失败，请重新打开玄念后重试');
  }finally{
    state.media.videoDownloadBusy=false;
    renderMediaPortalWorkspace();
  }
  if(!result) return;
  if(!result?.ok){
    const failureCode=String(result?.code||'download-timeout');
    if(failureCode==='manual-fallback'){
      await toggleMediaManualPortal('video',{forceOpen:true});
      return;
    }
    if(MEDIA_PORTAL_CONTENT_FAILURES.has(failureCode)){
      state.media.pendingVideoDownload=null;
      toast(mediaPortalFailureMessage(failureCode,'video'));
      return;
    }
    const provider=state.media.videoProvider;
    const routes=mediaPortalRoutes(provider);
    const currentIndex=Math.max(0,Number(state.media.videoParse.portalIndex||0));
    const current=routes[currentIndex];
    if(!MEDIA_PORTAL_CONFIRMED_PROVIDER_FAILURES.has(failureCode)){
      state.media.pendingVideoDownload=null;
      toast(result?.reason||'主下载站没有确认失败，已停止自动切换备用站');
      return;
    }
    if(current) recordMediaPortalFailure(current,failureCode,state.media.videoParse.sourceUrl);
    const nextIndex=currentIndex+1<routes.length?currentIndex+1:-1;
    const next=routes[nextIndex];
    const fallbackCount=Number(options.fallbackCount||0);
    if(next&&fallbackCount<routes.length){
      state.media.pendingVideoDownload={favorite,collection,fallbackCount:fallbackCount+1};
      toast(`${current?.label||'当前下载站'}没有启动文件，正在改用 ${next.label}${next.requiresVpn?'（可能需要 VPN）':''}`);
      await parseMediaVideo(nextIndex,{force:true});
      return;
    }
    state.media.pendingVideoDownload=null;
    toast(result?.reason||'下载暂时无法开始');
    void offerMediaManualPortal('video',failureCode,String(current?.url||state.media.browser.url||''));
    return;
  }
  state.media.pendingVideoDownload=null;
  clearMediaManualPortal('video');
  toast(result.completed
    ? (favorite?'可用预览视频已保存到收藏':'可用预览视频已保存到下载目录')
    : (favorite?'下载已开始，完成后自动进入收藏':'视频下载已开始'));
}

async function searchMediaMusic(){
  const keyword=String($('#mediaMusicInput')?.value||'').trim();
  if(!keyword){toast('请输入歌曲名或歌手');return;}
  const generation=Number(state.media.musicSearchGeneration||0)+1;
  state.media.musicSearchGeneration=generation;
  const requestFloor=Math.max(Number(state.media.musicRequestWatermark||0),Number(state.media.musicSearch.requestId||0));
  if(!state.media.preparingMusicOperation) closeMediaMusicVerification();
  resetMusicPreview();
  state.media.musicOperation={mode:'music-search',requestId:0,requestFloor,url:''};
  state.media.musicSearch={status:'searching',requestId:0,requestFloor,query:keyword,results:[],error:''};
  clearMediaManualPortal('audio');
  renderMediaPortalWorkspace();
  let url='';
  try{
    url=await api.getMediaMusicSearchUrl(keyword);
    if(generation!==state.media.musicSearchGeneration) return;
    state.media.browser={...state.media.browser,ready:true,loading:true,opening:true,url,autoActionMissing:false,externalOpened:false,verificationRequired:false,verificationPending:false};
    renderMediaBrowserState();
    const opened=await api.openMediaPortal(url,'download',keyword,false,'','','music-search');
    state.media.musicRequestWatermark=Math.max(Number(state.media.musicRequestWatermark||0),Number(opened?.requestId||0));
    if(generation!==state.media.musicSearchGeneration) return;
    // Results can arrive before openMediaPortal resolves. Preserve that result.
    if(state.media.musicSearch.status==='ready') return;
    if(!opened||opened.ok===false) throw Error('load-error');
    if(state.media.musicSearch.status==='searching') state.media.musicSearch.requestId=Number(opened.requestId||state.media.musicSearch.requestId||0);
  }catch{
    if(generation!==state.media.musicSearchGeneration||state.media.musicSearch.status==='ready') return;
    state.media.musicSearch={...state.media.musicSearch,status:'error',error:'load-error'};
    renderMediaPortalWorkspace();
    toast(mediaPortalFailureMessage('load-error','audio'));
  }
}

function resetMusicPreview(){
  $('#mediaMusicPlayerAudio')?.pause();
  if(state.media.musicOperation?.mode==='music-preview'){
    state.media.musicOperation=null;
    if(state.media.musicVerification&&!state.media.preparingMusicOperation){
      closeMediaMusicVerification();
      renderMediaBrowserState();
    }
  }
  state.media.musicPreview={status:'idle',requestId:-1,index:-1,resultUrl:'',previewUrl:'',error:''};
}

async function previewMediaMusicVersion(index){
  const result=state.media.musicSearch.results[index];
  if(!result) return;
  const current=state.media.musicPreview||{};
  if(current.resultUrl===result.url&&current.status==='loading') return;
  if(current.resultUrl===result.url&&current.status==='ready'){
    const audio=$('#mediaMusicPlayerAudio');
    if(!audio) return;
    if(audio.paused) audio.play().catch(()=>toast('试听播放失败，请检查网络')); else audio.pause();
    return;
  }
  $('#mediaMusicPlayerAudio')?.pause();
  state.media.musicPreview={status:'loading',requestId:0,index,resultUrl:String(result.url||''),previewUrl:'',error:''};
  const operation={mode:'music-preview',requestId:0,requestFloor:Number(state.media.musicRequestWatermark||0),url:String(result.url||'')};
  if(!state.media.preparingMusicOperation) closeMediaMusicVerification();
  state.media.musicOperation=operation;
  state.media.browserVisible=false;
  state.media.browser={...state.media.browser,ready:true,loading:true,opening:true,url:result.url,autoActionMissing:false};
  renderMediaPortalWorkspace();
  renderMediaBrowserState();
  let opened;
  try{ opened=await api.previewMediaMusicResult(result.url); }
  catch{ opened=null; }
  state.media.musicRequestWatermark=Math.max(Number(state.media.musicRequestWatermark||0),Number(opened?.requestId||0));
  if(state.media.musicOperation!==operation||state.media.musicPreview.status!=='loading') return;
  operation.requestId=Number(opened?.requestId||operation.requestId||0);
  if(!opened||opened?.ok===false){
    state.media.musicPreview={...state.media.musicPreview,status:'error',error:'load-error'};
    renderMediaPortalWorkspace();
    toast(mediaPortalFailureMessage('load-error','audio'));
    void offerMediaManualPortal('audio','load-error',String(result.url||''));
    return;
  }
  state.media.musicPreview.requestId=operation.requestId;
}
