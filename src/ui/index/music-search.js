async function toggleMediaDownloadTaskPause(taskId){
  const task=mediaDownloadTaskById(taskId);
  if(!task||!['downloading','paused'].includes(task.status)) return;
  const shouldPause=task.status!=='paused';
  const result=await api.setMediaDownloadTaskPaused(task.id,shouldPause);
  if(!result?.ok){ toast(result?.reason||(shouldPause?'暂停失败':'继续下载失败')); return; }
  updateMediaDownloadTask({...task,status:shouldPause?'paused':'downloading',updatedAt:Date.now()});
  toast(shouldPause?'下载已暂停，可继续或删除':'下载已继续');
}

function handleMediaDownloadTaskClick(event){
  const row=event.target.closest('[data-download-task-id]');
  const task=mediaDownloadTaskById(row?.dataset.downloadTaskId);
  if(taskSelection.active&&task?.status==='completed'){
    event.stopPropagation();
    if(event.detail<2) toggleSelectedTask(task.id);
    return;
  }
  if(task&&event.target.closest('[data-task-play]')){
    event.stopPropagation();
    if(event.detail<2) void runLibraryFileAction('play',{...task,taskId:task.id});
    return;
  }
  const pauseButton=event.target.closest('[data-download-task-pause]');
  const deleteButton=event.target.closest('[data-download-task-delete]');
  if(!pauseButton&&!deleteButton) return;
  event.preventDefault();
  event.stopPropagation();
  if(pauseButton) toggleMediaDownloadTaskPause(pauseButton.dataset.downloadTaskPause);
  else deleteMediaDownloadTask(deleteButton.dataset.downloadTaskDelete);
}

function handleMediaDownloadTaskDragStart(event){
  const row=event.target.closest('[data-download-task-id]');
  const task=mediaDownloadTaskById(row?.dataset.downloadTaskId);
  if(taskSelection.active||event.target.closest('button')||task?.status!=='completed'||!task.path||task.available===false){
    event.preventDefault();
    return;
  }
  beginNativeFileDrag(event,task.path,row,task.id);
}

async function handleMediaDownloadTaskDoubleClick(event){
  if(taskSelection.active||event.target.closest('button')) return;
  const row=event.target.closest('[data-download-task-id]');
  const task=mediaDownloadTaskById(row?.dataset.downloadTaskId);
  if(!task?.path||task.status!=='completed') return;
  event.preventDefault();
  event.stopPropagation();
  await openMediaFile(task.path,task.id);
}

async function handleMediaDownloadTaskContextMenu(event){
  const row=event.target.closest('[data-download-task-id]');
  const task=mediaDownloadTaskById(row?.dataset.downloadTaskId);
  if(!task) return;
  event.preventDefault();
  event.stopPropagation();
  const cancellable=['queued','paused','interrupted'].includes(task.status);
  if(task.status!=='completed'&&!cancellable) return;
  if(taskSelection.active&&task.status==='completed'){ toggleSelectedTask(task.id); return; }
  const action=await api.showItemContextMenu('media-task',{
    available:!!task.path&&task.available!==false,cancellable,queued:task.status==='queued',
    audio:isLibraryAudio(task),playing:isLibraryPlaying(task.path),
  });
  if(!action||!state.media.downloadsExpanded) return;
  if(action==='batch-delete') return setTaskSelection(true,task.id);
  if(action==='remove') return removeSelectedTasks(true,task);
  if(action==='delete'||action==='cancel') return deleteMediaDownloadTask(task.id);
  if(action==='open') return openMediaFile(task.path,task.id);
  if(['copy','cut','play','reveal'].includes(action)) return runLibraryFileAction(action,{...task,taskId:task.id});
}

function mediaPortalFailureMessage(reason='',kind='video'){
  if(kind==='audio'){
    const musicMessages={
      'human-verification':'请在玄念内的歌曲宝页面完成验证',
      'security-check-timeout':'歌曲宝安全检查超时，请重试当前操作',
      'search-timeout':'歌曲宝未及时返回搜索结果，请稍后重试',
      'download-action-missing':'歌曲宝没有为这个版本提供普通音质下载',
      'download-timeout':'歌曲宝未及时返回音频文件，可以重试或选择另一版本',
      'download-connection-failed':'未能从歌曲宝取得音频文件，可以重试或选择另一版本',
      'download-folder-unavailable':'无法保存歌曲，请检查下载或收藏目录的写入权限',
      'protected-or-private':'歌曲宝限制下载这首歌，可能涉及版权或访问权限',
      'content-unavailable':'这首歌已下架或暂时无法访问',
      'provider-rejected':'歌曲宝无法处理这个版本，请选择其他版本',
      'quota-or-ad-required':'歌曲宝提示下载额度不足，或需要观看广告获取次数',
      'qr-code-required':'歌曲宝要求扫码后才能继续下载',
      'preview-unavailable':'这个版本暂时无法试听',
      'load-error':'歌曲页面加载失败，请检查网络后重试',
    };
    return musicMessages[reason]||'歌曲宝未返回可用结果，请稍后重试';
  }
  const messages={
    'human-verification':'下载站要求真人验证',
    'input-missing':'下载站页面没有找到链接输入框',
    'parse-action-missing':'下载站页面没有找到解析按钮',
    'parse-timeout':'下载站在规定时间内没有返回可用视频',
    'search-timeout':'歌曲宝在规定时间内没有返回音乐版本',
    'security-check-timeout':'音乐站的安全检查未能完成，请展开页内浏览器检查或重新搜索',
    'download-action-missing':'下载站没有提供可用下载按钮',
    'download-timeout':'下载站没有返回文件',
    'protected-or-private':'该内容可能受版权、登录或私密访问限制，下载站拒绝处理',
    'content-unavailable':'原视频链接无效、内容已删除或已不可访问',
    'content-not-video':'原内容没有可下载的视频，下载站只返回了图片',
    'provider-rejected':'下载站判定链接无效或暂不支持该内容',
    'quota-or-ad-required':'当前下载站需要观看广告领取免费次数，玄念不会代替用户播放或点击广告，已尝试切换备用站',
    'qr-code-required':'当前下载站要求扫码，玄念已跳过并尝试切换备用站',
    'vpn-required':'前面的下载站今日不可用，当前备用站需要 VPN；请开启 VPN 后点击重新解析',
    'daily-portals-unavailable':'今天可用的下载站都已验证失败，请稍后或明天重试',
    'preview-unavailable':'这个音乐版本没有提供可用试听地址',
    'bilibili-login-required':'当前玄念媒体会话未登录哔哩哔哩，接口只下发了约一分钟试看',
    'bilibili-access-preview-only':'当前哔哩哔哩登录会话仍只获得试看，可能是登录已失效、账号没有该片权益或存在地区限制',
    'bilibili-drm-protected':'该视频使用哔哩哔哩 DRM 保护，玄念不会绕过保护下载',
    'load-error':'下载站页面加载失败，请检查网络或 VPN',
    'automation-error':'下载站页面结构发生变化，自动处理未完成',
  };
  const message=messages[String(reason||'')]||'视频解析未完成';
  if(String(reason||'').startsWith('bilibili-')) return message;
  return MEDIA_PORTAL_CONTENT_FAILURES.has(String(reason||''))?message+'。请检查原视频状态':message+'。请重新解析或切换备用站';
}

function musicSearchPayloadIsCurrent(payload={}){
  const current=state.media.musicSearch||{};
  const requestId=Number(payload.requestId||0),activeId=Number(current.requestId||0);
  if(activeId<0) return false;
  if(payload.query&&String(payload.query).trim()!==String(current.query||'').trim()) return false;
  if(activeId>0&&requestId>0) return requestId===activeId;
  if(requestId>0&&requestId<=Number(current.requestFloor||0)) return false;
  return !!String(current.query||'').trim();
}

function applyMediaMusicResults(payload={}){
  if(!musicSearchPayloadIsCurrent(payload)) return;
  if(payload.reason==='human-verification') return;
  const current=state.media.musicSearch||{};
  // A late timeout or empty partial snapshot must not erase an accepted list.
  const results=Array.isArray(payload.results)?payload.results:[];
  const ready=!!payload.ok&&results.length>0;
  if(current.status==='ready'&&current.results?.length&&!ready) return;
  state.media.musicRequestWatermark=Math.max(Number(state.media.musicRequestWatermark||0),Number(payload.requestId||0));
  state.media.musicSearch={...current,status:ready?'ready':'error',requestId:Number(payload.requestId||current.requestId||0),query:String(payload.query||current.query||''),results,error:String(payload.reason||'')};
  const playing=state.media.musicPreview;
  const index=playing?.resultUrl?results.findIndex(row=>row.url===playing.resultUrl):-1;
  if(index>=0) playing.index=index;
  else if(playing?.index>=0) resetMusicPreview();
  renderMediaPortalWorkspace();
  if(ready){
    if(state.media.musicVerification?.requestId===Number(payload.requestId)) closeMediaMusicVerification();
    if(!state.media.browserVisible) clearMediaManualPortal('audio');
  }
  else{
    renderMediaBrowserState();
    toast(mediaPortalFailureMessage(payload.reason,'audio'));
    void offerMediaManualPortal('audio',String(payload.reason||'search-timeout'),String(state.media.browser.url||'https://www.gequbao.com/'));
  }
}

function applyMediaBrowserState(payload={}){
  const verification=!!payload.verificationRequired||!!payload.verificationPending;
  if((verification||payload.verificationCompleted||payload.verificationTimedOut||payload.securityCheckPending)&&payload.requestId){
    const stage=String(payload.automationStage||payload.automationMode||'');
    const operation=stage==='music-download'&&state.media.preparingMusicOperation?.requestId===Number(payload.requestId)
      ?state.media.preparingMusicOperation:state.media.musicOperation;
    const id=Number(payload.requestId);
    const previewId=Number(state.media.musicPreview.requestId||0);
    if(stage==='music-preview'||stage==='music-download'){
      if(!operation||operation.mode!==stage) return;
      if(operation.requestId>0&&operation.requestId!==id) return;
      if(!operation.requestId){
        if(id<=Number(operation.requestFloor||0)) return;
        try{
          const actual=new URL(payload.url||state.media.browser.url),expected=new URL(operation.url);
          if(actual.hostname.replace(/^www\./,'')!==expected.hostname.replace(/^www\./,'')||actual.pathname.replace(/\/+$/,'')!==expected.pathname.replace(/\/+$/,'')) return;
        }catch{return;}
        operation.requestId=id;
        if(stage==='music-preview'&&state.media.musicPreview.status==='loading') state.media.musicPreview.requestId=id;
      }
      state.media.musicRequestWatermark=Math.max(Number(state.media.musicRequestWatermark||0),id);
    }else if(!(previewId>0&&previewId===id)&&!musicSearchPayloadIsCurrent(payload)) return;
  }
  state.media.browser={...state.media.browser,...payload};
  const id=Number(payload.requestId||0);
  if(id&&(payload.verificationCompleted||payload.verificationTimedOut)){
    if(state.media.musicVerification?.requestId===id) closeMediaMusicVerification();
  }else if(id&&(verification||payload.securityCheckPending)){
    if(state.media.musicVerification?.requestId!==id){
      closeMediaMusicVerification();
      state.media.musicVerification={requestId:id,required:false,showing:false,dismissed:false};
    }
    if(verification&&!state.media.musicVerification.required){
      state.media.musicVerification.required=true;
    }
  }
  renderMediaBrowserState();
  if(payload.autoActionMissing&&payload.automationStage==='music-download'){
    const reason=String(payload.failureReason||'download-timeout');
    toast(mediaPortalFailureMessage(reason,'audio'));
    void offerMediaManualPortal('audio',reason,String(payload.url||state.media.browser.url||''));
  }
}

function showMediaMusicVerification(){
  const verification=state.media.musicVerification;
  if(!verification) return;
  verification.dismissed=false;
  renderMediaBrowserState();
}

function closeMediaMusicVerification(){
  if(state.media.musicVerification?.showing) state.media.browserVisible=false;
  state.media.musicVerification=null;
}

function renderMediaManualPortal(){
  const manual=state.media.manualPortal||{};
  const video=$('#mediaVideoManualPortal');
  const music=$('#mediaMusicManualPortal');
  if(video){
    video.hidden=false;
    video.setAttribute('aria-hidden','false');
    video.tabIndex=0;
    video.classList.toggle('active',manual.kind==='video'&&state.media.browserVisible);
  }
  if(music){
    music.hidden=false;
    music.setAttribute('aria-hidden','false');
    music.tabIndex=0;
    music.classList.toggle('active',manual.kind==='audio'&&state.media.browserVisible);
    $('#mediaMusicManualLabel').textContent=manual.kind==='audio'&&state.media.browserVisible?'收起原网页':'查看原网页';
  }
}

function clearMediaManualPortal(kind=''){
  const manual=state.media.manualPortal||{};
  if(state.media.musicVerification) state.media.musicVerification.showing=false;
  state.media.manualPortal={available:false,kind:kind||manual.kind||state.media.kind,url:'',reason:'',prompting:false};
  state.media.browserVisible=false;
  renderMediaManualPortal();
  renderMediaBrowserState();
}

async function toggleMediaManualPortal(kind=state.media.kind,{forceOpen=false}={}){
  let manual=state.media.manualPortal||{};
  if(state.media.browserVisible&&!forceOpen){
    if(state.media.musicVerification?.showing){
      state.media.musicVerification.showing=false;
      state.media.musicVerification.dismissed=true;
    }
    state.media.browserVisible=false;
    renderMediaManualPortal();
    renderMediaBrowserState();
    return;
  }
  if(kind==='audio'&&state.media.musicVerification) return showMediaMusicVerification();
  const providerRoutes=kind==='video'?mediaPortalRoutes(state.media.videoProvider):[];
  const activeRoute=providerRoutes[Math.max(0,Number(state.media.videoParse.portalIndex||0))];
  const url=String(
    (manual.kind===kind&&manual.url)
    ||(kind==='audio'?'https://www.gequbao.com/':(state.media.videoParse.portalUrl||activeRoute?.url||MEDIA_VIDEO_PRIMARY_PORTAL))
  );
  if(!url) return;
  state.media.manualPortal={available:true,kind,url,reason:String(manual.kind===kind?manual.reason||'':''),prompting:false};
  manual=state.media.manualPortal;
  let sameSite=false;
  try{ sameSite=new URL(url).hostname===new URL(String(state.media.browser.url||'')).hostname; }catch{}
  const reopenFailedSong=kind==='audio'&&state.media.browser.autoActionMissing&&state.media.browser.automationStage==='music-download';
  if(!state.media.browser.ready||state.media.browser.destroyed||!sameSite||reopenFailedSong){
    const opened=await api.openMediaPortal(url,'download','',false,'','','');
    if(!opened||opened?.ok===false){ toast('原下载站暂时无法打开'); return; }
    state.media.browser={...state.media.browser,...opened,ready:true,url,destroyed:false,autoActionMissing:false};
  }else if(state.media.browser.navigationError){
    await api.mediaBrowserAction('reload');
  }
  if(kind==='audio') state.media.manualPortal.requestId=Number(state.media.browser.requestId||0);
  state.media.browserVisible=true;
  setMediaTab('portal');
  renderMediaManualPortal();
  renderMediaBrowserState();
}
