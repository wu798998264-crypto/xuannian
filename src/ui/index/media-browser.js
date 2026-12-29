function renderMediaPortalWorkspace(){
  syncMediaLaunchClearButtons();
  $$('[data-media-workspace]').forEach(element=>{ element.hidden=element.dataset.mediaWorkspace!==state.media.kind; });
  const video=state.media.videoParse||{};
  const videoReady=video.status==='ready';
  const videoBusy=!!state.media.videoDownloadBusy;
  const videoEmpty=$('#mediaVideoEmpty');
  const videoResult=$('#mediaVideoResult');
  if(videoEmpty) videoEmpty.hidden=videoReady;
  if(videoResult) videoResult.hidden=!videoReady;
  const videoStatus=$('#mediaVideoStatus');
  const videoAddress=$('#mediaVideoAddress');
  if(videoStatus){
    videoStatus.textContent=video.status==='parsing'?'正在解析视频…':(video.status==='error'?'视频解析未完成':'粘贴链接后自动解析');
  }
  if(videoAddress){
    videoAddress.textContent=video.status==='parsing'?'正在按最高、次高清、可用画质依次检查':(video.status==='error'?mediaPortalFailureMessage(video.error,'video'):'解析完成后可先预览，再选择下载');
    videoAddress.title=video.status==='error'?videoAddress.textContent:'';
  }
  if($('#mediaVideoRetry')) $('#mediaVideoRetry').hidden=video.status!=='error';
  const fallback=$('#mediaVideoFallback');
  if(fallback){
    const remainingRoutes=mediaPortalRoutes(state.media.videoProvider).length-Number(video.portalIndex||0)-1;
    fallback.hidden=video.status!=='error'||remainingRoutes<=0;
  }
  const preview=$('#mediaVideoPreview');
  if(preview){
    const next=String(video.previewUrl||'');
    const embedded=!!video.embeddedPreview;
    if(next&&preview.dataset.src!==next){
      resetMediaVideoProgress();
      preview.dataset.src=next;
      preview.src=next;
      preview.load();
    }else if(!next&&preview.dataset.src){
      preview.pause();
      preview.removeAttribute('src');
      preview.dataset.src='';
      preview.load();
      resetMediaVideoProgress();
    }
    preview.hidden=!next;
    preview.closest('.media-video-frame')?.classList.toggle('no-preview',!next&&!embedded);
    syncMediaVideoProgress();
  }
  const mediaActions=Array.isArray(video.mediaActions)?video.mediaActions:[];
  const actionMode=mediaActions.length>0;
  if(actionMode&&!mediaActions.some(action=>action.id===video.selectedActionId)) video.selectedActionId=mediaActions[0]?.id||'video';
  const selectedAction=mediaActions.find(action=>action.id===video.selectedActionId)||mediaActions[0]||null;
  const selectedActionReady=!selectedAction
    ||!!selectedAction.href
    ||Number(selectedAction.candidateIndex??-1)>=0
    ||selectedAction.id==='backup'
    ||(selectedAction.kind==='image'&&(!!video.previewCached||mediaActions.some(action=>action.kind==='video'&&action.href)));
  const qualityOptions=Array.isArray(video.qualityOptions)?video.qualityOptions:[];
  const selectedQualityIndex=qualityOptions.length
    ?Math.max(0,Math.min(qualityOptions.length-1,Number(video.selectedQualityIndex)||0))
    :0;
  video.selectedQualityIndex=selectedQualityIndex;
  const qualityChoice=$('#mediaVideoQualityChoice');
  const qualitySelect=$('#mediaVideoQualitySelect');
  const choiceLabel=$('#mediaVideoChoiceLabel');
  if(choiceLabel) choiceLabel.hidden=actionMode;
  if(qualityChoice) qualityChoice.hidden=!videoReady||(!actionMode&&qualityOptions.length===0);
  if(qualitySelect){
    const signature=actionMode
      ?`actions:${mediaActions.map(action=>`${action.id}:${action.label}:${action.href}`).join('|')}`
      :qualityOptions.map((option,index)=>`${index}:${String(option?.label||'')}:${String(option?.href||'')}`).join('|');
    if(qualitySelect.dataset.signature!==signature){
      qualitySelect.innerHTML=actionMode
        ?mediaActions.map(action=>`<option value="${escapeHtml(action.id)}">${escapeHtml(action.label)}</option>`).join('')
        :qualityOptions.map((option,index)=>`<option value="${index}" title="${escapeHtml(String(option?.label||''))}">${escapeHtml(formatMediaVideoQualityOption(option,index))}</option>`).join('');
      qualitySelect.dataset.signature=signature;
    }
    qualitySelect.value=actionMode?String(selectedAction?.id||'video'):String(selectedQualityIndex);
    qualitySelect.disabled=videoBusy||(actionMode?mediaActions.length<=1:qualityOptions.length<=1);
    qualitySelect.title=actionMode?'选择要下载或收藏的项目':(qualityOptions.length<=1?'当前会话仅能取得这一档画质':'选择下载画质；若该档不可用，将只向更低画质降级');
  }
  const selectedQuality=qualityOptions[selectedQualityIndex];
  if($('#mediaVideoTitle')) $('#mediaVideoTitle').textContent=video.title||'已解析视频';
  if($('#mediaVideoQuality')) $('#mediaVideoQuality').textContent=actionMode
    ?(selectedAction?.kind==='image'&&!selectedAction.href&&!video.previewCached
      ?'下载时将生成封面图片'
      :((video.previewUrl||video.embeddedPreview)?'预览已就绪':'预览不可用，不影响下载'))
    :((video.previewUrl||video.embeddedPreview)
      ?formatMediaVideoQualityOption(selectedQuality||{label:video.qualityLabel||'可预览'},selectedQualityIndex)
      :'该网站未提供可直接预览的视频地址');
  if($('#mediaDownloadVideo')){
    $('#mediaDownloadVideo').disabled=!video.downloadReady||videoBusy||!selectedActionReady;
    $('#mediaDownloadVideo').textContent=videoBusy?'正在启动…':'下载';
  }
  if($('#mediaDownloadFavoriteVideo')){
    $('#mediaDownloadFavoriteVideo').disabled=!video.downloadReady||videoBusy||!selectedActionReady;
    $('#mediaDownloadFavoriteVideo').textContent=videoBusy?'正在启动…':'收藏';
  }

  const search=state.media.musicSearch||{};
  const results=Array.isArray(search.results)?search.results:[];
  const musicEmpty=$('#mediaMusicEmpty');
  const musicResults=$('#mediaMusicResults');
  if(musicEmpty) musicEmpty.hidden=search.status==='ready'&&results.length>0;
  const musicStatus=$('#mediaMusicStatus');
  const musicAddress=$('#mediaMusicAddress');
  if(musicStatus) musicStatus.textContent=search.status==='searching'?'正在搜索多个版本…':(search.status==='error'?'搜索未完成':'搜索后选择需要的版本');
  if(musicAddress){
    musicAddress.textContent=search.status==='searching'?'正在读取歌曲宝结果列表':(search.status==='error'?mediaPortalFailureMessage(search.error,'audio'):'每条结果均可试听、下载或收藏');
    musicAddress.title=search.status==='error'?musicAddress.textContent:'';
  }
  if(musicResults){
    const ready=search.status==='ready'&&results.length>0;
    musicResults.hidden=!ready;
    $('#mediaMusicHeading').hidden=!ready;
    $('#mediaMusicTotal').textContent=results.length+' 首';
    if(musicResults._results!==search.results){
      musicResults._results=search.results;
      musicResults.scrollTop=0;
      musicResults.innerHTML=results.map((item,index)=>`<div class="media-music-result" data-music-index="${index}" title="双击试听">
        <span class="media-track-number">${String(index+1).padStart(2,'0')}</span>
        <button class="media-music-preview-button" type="button" data-music-preview="${index}" title="试听" aria-label="试听">${iconSvg('play')}</button>
        <div class="media-music-result-main"><strong>${escapeHtml(item.title||item.label||'未命名歌曲')}</strong><span>${escapeHtml(item.artist||'未知歌手')}</span></div>
        <div class="media-music-result-actions">
          <button class="media-music-lyrics-button" type="button" data-music-action="lyrics" data-music-index="${index}">下载歌词</button>
          <button class="ghost-btn" type="button" data-music-action="download" data-music-index="${index}"><svg viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"></path></svg><span>下载</span></button>
          <button class="black-btn media-music-favorite-button" type="button" data-music-action="favorite" data-music-index="${index}" title="下载并收藏" aria-label="下载并收藏">${iconSvg('bookmark')}</button>
        </div>
      </div>`).join('');
    }
    const preview=state.media.musicPreview;
    const current=ready&&preview.index>=0?results[preview.index]:null;
    const player=$('#mediaMusicPlayer');
    const audio=$('#mediaMusicPlayerAudio');
    const status=$('#mediaMusicPlayerStatus');
    player.hidden=!current;
    const url=current&&preview.status==='ready'?preview.previewUrl:'';
    if((audio.getAttribute('src')||'')!==url){
      audio.pause();
      if(url) audio.src=url;
      else audio.removeAttribute('src');
      audio.load();
    }
    if(current){
      $('#mediaMusicPlayerName').textContent=current.title||current.label||'试听';
      $('#mediaMusicPlayerArtist').textContent=current.artist||'未知歌手';
      audio.hidden=!url;
      status.hidden=!!url;
      status.textContent=url?'':(preview.status==='loading'?'正在准备试听…':mediaPortalFailureMessage(preview.error||'preview-unavailable','audio'));
      player.classList.toggle('error',preview.status==='error');
    }
    syncMusicPreviewButtons();
    syncMusicDownloadButtons();
  }
  renderMediaAutomationProgress();
}

function syncMusicPreviewButtons(){
  const current=state.media.musicPreview;
  const audio=$('#mediaMusicPlayerAudio');
  for(const row of $$('#mediaMusicResults .media-music-result')){
    const active=Number(row.dataset.musicIndex)===current.index;
    const playing=active&&current.status==='ready'&&!audio.paused;
    row.classList.toggle('audition',active);
    const button=row.querySelector('[data-music-preview]');
    button.classList.toggle('active',active);
    const label=playing?'暂停试听':'试听';
    if(button.title!==label){
      button.title=label;
      button.setAttribute('aria-label',label);
      button.innerHTML=iconSvg(playing?'pause':'play');
    }
  }
}

function syncMusicDownloadButtons(){
  const tasks=new Map();
  for(const task of downloadGroups().active){
    if(task.sourceUrl&&['queued','preparing','downloading','paused','interrupted'].includes(task.status)&&!tasks.has(task.sourceUrl)) tasks.set(task.sourceUrl,task);
  }
  for(const row of $$('#mediaMusicResults .media-music-result')){
    const item=state.media.musicSearch.results[Number(row.dataset.musicIndex)];
    if(!item) continue;
    const task=tasks.get(item.url);
    const download=row.querySelector('[data-music-action="download"]');
    const label=task?mediaDownloadStatusLabel(task.status):'下载';
    if(download.lastElementChild.textContent!==label) download.lastElementChild.textContent=label;
    download.title=task?'查看下载任务':'下载';
    download.toggleAttribute('data-task-active',!!task);
    const lyrics=row.querySelector('[data-music-action="lyrics"]');
    const pending=mediaMusicLyricsPending.has(String(item.url||''));
    if(lyrics.disabled!==pending){
      lyrics.disabled=pending;
      lyrics.textContent=pending?'下载中…':'下载歌词';
    }
  }
}

function mediaBrowserShouldShow(){
  return state.view==='media'&&state.media.tab==='portal'&&state.media.kind===state.media.manualPortal.kind&&state.media.browserVisible&&!!state.media.browser.ready;
}

function mediaEmbeddedPreviewShouldShow(){
  return state.view==='media'
    &&state.media.tab==='portal'
    &&state.media.kind==='video'
    &&!state.media.browserVisible
    &&state.media.videoParse.status==='ready'
    &&!!state.media.videoParse.embeddedPreview;
}

let browserBoundsTimer;
function syncMediaBrowserBounds(){
  if(state.media.browserBoundsFrame != null) return;
  // Chromium can suspend frames for a covered but still open main window.
  // The native child must follow manual opens, verification and dismissals.
  const update=()=>{
    clearTimeout(browserBoundsTimer);
    cancelAnimationFrame(state.media.browserBoundsFrame);
    state.media.browserBoundsFrame=null;
    const showBrowser=mediaBrowserShouldShow();
    const showPreview=mediaEmbeddedPreviewShouldShow();
    const target=showBrowser?$('#mediaBrowserSurface'):(showPreview?$('#mediaVideoPreview')?.closest('.media-video-frame'):$('#mediaDirectShell'));
    // Keep the direct operation surface as a geometry source only. Treating it as
    // portal-visible causes the embedded provider page to cover the native UI.
    const visible=!!target&&!state.media.downloadsExpanded&&!$('#modalBackdrop').classList.contains('show')&&(showBrowser||showPreview);
    if(!target){ api.setMediaBrowserBounds({},false,'browser'); return; }
    const rect=target.getBoundingClientRect();
    const verification=showBrowser&&state.media.musicVerification?.showing?state.media.musicVerification:null;
    const mode=verification?'verification':(showPreview?'preview':'browser');
    const requestId=verification?.requestId||(showBrowser&&state.media.kind==='audio'?state.media.manualPortal.requestId:0);
    api.setMediaBrowserBounds({x:rect.left,y:rect.top,width:rect.width,height:rect.height},visible,mode,requestId||0);
  };
  state.media.browserBoundsFrame=requestAnimationFrame(update);
  browserBoundsTimer=setTimeout(update,80);
}

function renderMediaBrowserState(){
  const browser=state.media.browser||{};
  const verification=state.media.musicVerification;
  if(verification&&!verification.dismissed&&browser.ready&&state.view==='media'&&state.media.kind==='audio'&&state.media.tab==='portal'){
    verification.showing=true;
    state.media.manualPortal.kind='audio';
    state.media.browserVisible=true;
  }
  const showBrowser=mediaBrowserShouldShow();
  const browserShell=$('#mediaBrowserShell');
  const directShell=$('#mediaDirectShell');
  const verificationShowing=!!(showBrowser&&state.media.musicVerification?.showing);
  $('#mediaMusicVerificationOpen').hidden=!state.media.musicVerification||verificationShowing;
  $('#mediaVerificationHeading').hidden=!verificationShowing;
  if(verificationShowing) $('#mediaVerificationHeading').textContent=verification.required
    ?'请完成歌曲宝的真人验证，通过后将自动继续'
    :'歌曲宝正在进行安全检查，如出现验证框请点击，通过后将自动继续';
  $('#mediaBrowserBack').closest('.media-browser-toolbar').hidden=verificationShowing;
  if(browserShell){ browserShell.hidden=!showBrowser; browserShell.classList.toggle('has-content',!!browser.ready); }
  if(directShell) directShell.hidden=showBrowser;
  const address=$('#mediaBrowserAddress');
  if(address){ address.textContent=browser.url||'下载网站将在这里打开'; address.title=browser.url||''; }
  const status=$('#mediaBrowserStatus');
  const failure=$('#mediaBrowserFailure');
  failure.hidden=!browser.navigationError;
  failure.querySelector('p').textContent=browser.navigationError?'无法连接原网站（'+browser.navigationError+'）':'';
  const musicDownload=browser.automationStage==='music-download'&&state.media.kind==='audio';
  let statusText='等待任务';
  if(browser.navigationError) statusText='连接失败';
  else if(browser.externalOpened) statusText='已打开外部下载入口';
  else if(browser.crashed) statusText='后台网页需要刷新';
  else if(browser.autoActionMissing) statusText=musicDownload?mediaPortalFailureMessage(browser.failureReason,'audio'):'自动操作未完成，请重新解析';
  else if(browser.autoDownloadStarted) statusText=musicDownload?'音频下载已开始':'视频下载已开始';
  else if(browser.loading||browser.opening) statusText='后台处理中';
  else if(browser.musicResultsReady) statusText='已读取版本列表';
  else if(browser.parsed) statusText='视频解析完成';
  else if(browser.autoSubmitted) statusText='已提交解析';
  else if(browser.autoFilled) statusText='已自动填入';
  if(status) status.textContent=statusText;
  const directStatus=$('#mediaDirectStatus');
  if(directStatus) directStatus.textContent=statusText;
  const directAddress=$('#mediaDirectAddress');
  if(directAddress){ directAddress.textContent=browser.autoActionMissing?'自动处理未完成，请重新尝试':(browser.url||'解析网页将在后台运行'); directAddress.title=browser.url||''; }
  if($('#mediaBrowserBack')) $('#mediaBrowserBack').disabled=!browser.canGoBack;
  if($('#mediaBrowserForward')) $('#mediaBrowserForward').disabled=!browser.canGoForward;
  if($('#mediaBrowserReload')) $('#mediaBrowserReload').title=browser.loading?'停止加载':'刷新';
  renderMediaManualPortal();
  syncMediaBrowserBounds();
}

function bindMediaBrowserSurface(){
  const surface=$('#mediaBrowserSurface');
  if(!surface) return;
  const observer=new ResizeObserver(syncMediaBrowserBounds);
  observer.observe(surface);
  window.addEventListener('resize',syncMediaBrowserBounds,{passive:true});
  document.addEventListener('visibilitychange',syncMediaBrowserBounds);
  api.getMediaBrowserState().then(browser=>{
    state.media.browser={...state.media.browser,...browser};
    renderMediaBrowserState();
  }).catch(()=>{});
}

function stopMediaRefreshTimer(){
  clearInterval(state.media.refreshTimer);
  state.media.refreshTimer=null;
  clearTimeout(state.media.clickTimer);
  state.media.clickTimer=null;
}

function startMediaRefreshTimer(){
  stopMediaRefreshTimer();
  if(state.view!=='media'||!['downloads','favorites'].includes(state.media.tab)) return;
  state.media.refreshTimer=setInterval(()=>{
    if(state.view==='media'&&document.visibilityState==='visible') refreshMediaLibrary({quiet:true,passive:true});
  },8000);
}
