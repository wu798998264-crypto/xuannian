// A collection edit can also move notes, remove stickies or add a clipboard
// backup. Apply one consistent revision before rendering any of these lists.
function bindLibraryUpdates(){
  const versions={records:0,notes:0,stickyNotes:0};
  let recovering=false, dirty=false;

  function apply(changes){
    const previous=state.records[0]?.id||state.lastNativeRecordId;
    Object.assign(state,changes);
    if(changes.records){
      const id=state.records[0]?.id||'';
      if(previous!==id){
        registerClipboardLearningEvent(previous,id);
        if(state.view==='clipboard'&&$('#clipboardList')?.scrollTop<220) state.clipboardRenderLimit=initialClipboardLimit();
      }
      state.lastNativeRecordId=id;
    }
    if(changes.stickyProjects&&!state.stickyProjects.some(item=>item.id===state.activeStickyProject)){
      state.activeStickyProject=state.stickyProjects[0]?.id||null;
    }
    if(state.view==='clipboard') renderClipboard();
    if(state.view==='notes'&&changes.notes){
      if(changes.noteProjects) renderNoteProjects();
      renderNotes();
    }
    if(state.view==='stickies'&&changes.stickyNotes){
      renderStickyProjects();
      renderStickyNotes();
    }
  }

  async function recover(){
    dirty=true;
    if(recovering) return;
    recovering=true;
    try{
      while(dirty){
        dirty=false;
        const [records,noteProjects,notes,stickyProjects,stickyNotes]=await Promise.all([
          api.getRecords(),api.getNoteProjects(),api.getNotes(),api.getStickyProjects(),api.getStickyNotes(),
        ]);
        if(!dirty) apply({records,noteProjects,notes,stickyProjects,stickyNotes});
      }
    }catch{ dirty=true; toast('资料刷新失败，下次变动时将重试'); }
    finally{ recovering=false; }
  }

  function receive(update){
    if(!update) return recover();
    const changes={};
    for(const key of Object.keys(versions)){
      const packet=update[key];
      if(!packet||packet.version<=versions[key]) continue;
      changes[key]=Array.isArray(packet)?packet:window.XuanNianQuickRecords.merge(state[key],versions[key],packet);
      if(Number.isSafeInteger(packet.version)) versions[key]=packet.version;
    }
    if(recovering||dirty||Object.values(changes).includes(null)) return recover();
    if(!Object.keys(changes).length) return;
    if(update.noteProjects) Object.assign(changes,{noteProjects:update.noteProjects,stickyProjects:update.stickyProjects});
    apply(changes);
  }

  window.nativeAPI?.onClipboardRecords?.(records=>receive({records}));
  window.nativeAPI?.onNoteRows?.(notes=>receive({notes}));
  // Also signals main:dataReady after navigation and delta listeners exist.
  window.nativeAPI?.onDataRefresh?.(receive);
}

async function init(){
  const [records,noteProjects,notes,stickyProjects,stickyNotes,pinnedStickyIds,settings,update,mediaConfig] = await Promise.all([
    api.getRecords(),
    api.getNoteProjects(),
    api.getNotes(),
    api.getStickyProjects(),
    api.getStickyNotes(),
    api.getPinnedStickyIds(),
    api.getSettings(),
    api.getUpdateState(),
    api.getMediaConfig(),
  ]);
  state.records=records;
  state.noteProjects=noteProjects;
  state.notes=notes;
  state.stickyProjects=stickyProjects;
  state.stickyNotes=stickyNotes;
  state.pinnedStickyIds=new Set(pinnedStickyIds);
  state.settings=settings;
  applyUpdateState(update);
  state.media.downloadPath=mediaConfig?.downloadPath||'';
  state.media.favoritePath=mediaConfig?.favoritePath||'';
  state.media.downloadTasks=normalizeMediaDownloadHistory(mediaConfig?.downloadHistory);
  state.media.favoriteOrders=loadMediaFavoriteOrders();
  state.lastNativeRecordId=state.records[0]?.id||'';
  state.activeNoteProject=state.noteProjects[0]?.id || null;
  state.activeStickyProject=state.stickyProjects[0]?.id || null;
  $$('.shot-icon').forEach(el=>{ el.innerHTML=iconSvg('scissors'); });
  bindEvents();
  bindWindowResizeHandles();
  bindNoteSidebarResize();
  bindMediaBrowserSurface();
  renderMediaDownloadBubble();
  window.nativeAPI?.onUpdateState?.((nextState)=>{
    applyUpdateState(nextState);
    renderUpdateNav();
    if($('#modalBox [data-update-dialog]')) showUpdateDialog();
  });
  window.nativeAPI?.onStickyPinState?.((ids)=>{
    if(ids.length===state.pinnedStickyIds.size&&ids.every(id=>state.pinnedStickyIds.has(id))) return;
    state.pinnedStickyIds=new Set(ids || []);
    if(state.view==='notes') renderNotes();
    if(state.view==='clipboard') renderClipboard();
    if(state.view==='stickies') renderStickyNotes();
  });
  window.nativeAPI?.onMainNavigate?.((view)=>{
    if(view) switchView(view);
  });
  window.nativeAPI?.onMainEditNote?.((noteId)=>{
    if(!noteId) return;
    switchView('notes',{skipCoach:true}).then(()=>setTimeout(()=>showNoteEditorModal(noteId),60));
  });
  window.nativeAPI?.onFileSearchFocus?.(()=>{
    setTimeout(()=>{
      const input=$('#fileSearchInput');
      input?.focus();
      input?.select();
    },80);
  });
  bindLibraryUpdates();
  window.nativeAPI?.onMediaDownloadsChanged?.((payload)=>{
    if(payload?.message) toast(payload.message);
    if (payload?.status === 'moved') {
      const changes = new Map(payload.changes.map(row => [row.id, row]));
      state.media.downloadTasks = state.media.downloadTasks.map(task => {
        const moved = changes.get(task.id);
        return moved && task.status === 'completed' && task.path === moved.from
          ? { ...task, path: moved.path, name: moved.name, available: true } : task;
      });
      renderMediaDownloadBubble();
    }
    if(['deleted','batch-deleted','history-removed'].includes(payload?.status)){
      const deleted=new Set(payload.paths||[payload.path]);
      const ids=payload.status==='history-removed'?new Set(payload.ids):null;
      if(ids&&payload.snapshot) removeConfirmedRows(payload.snapshot,ids);
      else state.media.downloadTasks=state.media.downloadTasks.filter(task=>task.status!=='completed'||!(ids?ids.has(task.id):deleted.has(task.path)));
      releaseLibraryAudio([...deleted]);
      renderMediaDownloadBubble();
    }
    if(state.view==='media') refreshMediaLibrary({quiet:true,force:true});
  });
  window.nativeAPI?.onMediaDownloadProgress?.((task)=>{
    updateMediaDownloadTask(task);
  });
  window.nativeAPI?.onMediaPortalProgress?.((payload)=>{
    const activeRequestId=payload?.operation==='download'?0:(payload?.kind==='audio'
      ? Number(payload?.operation==='preview'?state.media.musicPreview.requestId:state.media.musicSearch.requestId||0)
      : Number(state.media.videoParse.requestId||0));
    if(activeRequestId&&payload?.requestId&&Number(payload.requestId)!==activeRequestId) return;
    state.media.portalProgress={
      status:String(payload?.status||'idle'),
      requestId:Number(payload?.requestId||0),
      kind:String(payload?.kind||''),
      operation:String(payload?.operation||''),
      percent:Math.max(0,Math.min(100,Number(payload?.percent||0))),
      message:String(payload?.message||''),
      reason:String(payload?.reason||''),
    };
    renderMediaAutomationProgress();
  });
  window.nativeAPI?.onMediaBrowserState?.(applyMediaBrowserState);
  window.nativeAPI?.onMediaVideoParsed?.((payload)=>{
    const activeRequestId=Number(state.media.videoParse.requestId||0);
    if(activeRequestId&&payload?.requestId&&Number(payload.requestId)!==activeRequestId) return;
    const portalIndex=Number(state.media.videoParse.portalIndex||0);
    const portalUrl=String(state.media.videoParse.portalUrl||'');
    state.media.videoParse={
      status:payload?.ok?'ready':'error',
      requestId:Number(payload?.requestId||activeRequestId||0),
      sourceUrl:String(payload?.sourceUrl||''),
      previewUrl:String(payload?.previewUrl||''),
      embeddedPreview:!!payload?.embeddedPreview,
      previewCached:!!payload?.previewCached,
      title:String(payload?.title||''),
      qualityLabel:String(payload?.qualityLabel||''),
      qualityOptions:Array.isArray(payload?.qualityOptions)?payload.qualityOptions.slice(0,10).map(option=>({label:String(option?.label||''),href:String(option?.href||'')})):[],
      selectedQualityIndex:0,
      mediaActions:Array.isArray(payload?.mediaActions)?payload.mediaActions.slice(0,4).map(action=>({
        id:String(action?.id||''),label:String(action?.label||''),kind:String(action?.kind||'video'),href:String(action?.href||''),candidateIndex:Number(action?.candidateIndex??-1),
      })):[],
      selectedActionId:'video',
      downloadReady:!!payload?.downloadReady,
      error:String(payload?.reason||''),
      portalIndex,
      portalUrl,
    };
    if(!payload?.embeddedPreview) api.setMediaBrowserBounds({},false,'browser');
    renderMediaPortalWorkspace();
    renderMediaBrowserState();
    if(payload?.ok){
      clearMediaManualPortal('video');
      const pending=state.media.pendingVideoDownload;
      if(pending){
        state.media.pendingVideoDownload=null;
        const parsed=state.media.videoParse;
        setTimeout(()=>{ if(state.media.videoParse===parsed) downloadParsedVideo(!!pending.favorite,pending); },160);
      }
    }else handleMediaVideoParseFailure(String(payload?.reason||'automation-error'));
  });
  window.nativeAPI?.onMediaMusicResults?.(applyMediaMusicResults);
  window.nativeAPI?.onMediaMusicPreviewReady?.((payload)=>{
    if(state.media.musicPreview.index<0||state.media.musicPreview.status!=='loading') return;
    const activeRequestId=Number(state.media.musicPreview.requestId||0);
    const operation=state.media.musicOperation;
    if(!activeRequestId&&operation?.mode==='music-preview'&&payload?.requestId<=operation.requestFloor) return;
    if(activeRequestId&&payload?.requestId&&Number(payload.requestId)!==activeRequestId) return;
    if(state.media.musicPreview.resultUrl&&payload?.resultUrl&&String(payload.resultUrl)!==state.media.musicPreview.resultUrl) return;
    if(payload?.reason==='human-verification') return;
    state.media.musicPreview={
      ...state.media.musicPreview,
      status:payload?.ok?'ready':'error',
      requestId:Number(payload?.requestId||activeRequestId||0),
      resultUrl:String(payload?.resultUrl||state.media.musicPreview.resultUrl||''),
      previewUrl:String(payload?.previewUrl||''),
      error:String(payload?.reason||''),
    };
    renderMediaPortalWorkspace();
    if(payload?.ok){
      const readyPreview=state.media.musicPreview;
      requestAnimationFrame(()=>{
        if(state.media.musicPreview===readyPreview&&state.media.kind==='audio'&&state.media.tab==='portal'&&state.view==='media') $('#mediaMusicPlayerAudio')?.play().catch(()=>{});
      });
    }else{
      toast(mediaPortalFailureMessage(payload?.reason||'preview-unavailable','audio'));
    }
  });
  window.nativeAPI?.onScreenshotCaptured?.(showCapturedScreenshot);
  applyTheme(state.settings.theme || 'light');
  renderUpdateNav();
  applyAlwaysTop(!!state.settings.alwaysOnTop);
  await pruneExpiredClipboardRecords();
  renderAll();
  startClipboardWatcher();
  clipboardSearch.prepare(()=>state.records);
  setTimeout(showFirstRunTaskGuideOnce, 450);
}

function showFirstRunTaskGuideOnce(){
  if(localStorage.getItem(onboardingKeys.firstRun)==='seen') return;
  if(localStorage.getItem('xuannian.quick-guide.v4')==='seen'){
    localStorage.setItem(onboardingKeys.firstRun,'seen');
    return;
  }
  localStorage.setItem(onboardingKeys.firstRun,'seen');
  showFirstRunTaskGuide();
}

function showFirstRunTaskGuide(){
  const hotkey=hotkeyDisplay(state.settings.quickMenuHotkey || 'Ctrl+Alt+X');
  const stickyHotkey=hotkeyDisplay(state.settings.quickStickyHotkey || 'Ctrl+Alt+S');
  const steps=[
    {
      title:'安全留存每一次复制',
      text:'剪切板会自动记录你复制或剪切的文字、图片和文件。误关窗口、覆盖剪切板或临时找不到内容时，都可以回到这里找回。',
      demo:`<div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('copy')}</span><b>刚复制的会议地址</b></div><div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('copy')}</span><span>项目参考图.png</span></div><div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('copy')}</span><span>客户资料文件夹</span></div>`,
    },
    {
      title:'把高频内容变成收藏',
      text:'点击剪切板记录尾部的收藏图标，或直接新建收藏。常用回复、工作模板、提示词和常用文件都能一键复用。',
      demo:`<div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('bookmark')}</span><b>常用回复</b></div><div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('bookmark')}</span><b>工作模板</b></div><div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('bookmark')}</span><b>常用文件</b></div>`,
    },
    {
      title:'不离开当前窗口就能粘贴',
      text:`按 ${hotkey} 呼出快捷窗口，点击剪切板或收藏即可复制；如果光标正在输入框中，玄念会直接自动粘贴。`,
      demo:`<div style="display:grid;place-items:center;gap:16px;text-align:center"><span class="tour-demo-key">${escapeHtml(hotkey)}</span><b>呼出快捷窗口</b><span style="color:var(--muted);font-size:12px">点击内容 → 自动粘贴 → 自动收起</span></div>`,
    },
    {
      title:'把参考内容贴在桌面',
      text:`便签适合置顶待办、参考文字和图片。按 ${stickyHotkey} 可快捷新建；剪切板和收藏里的置顶按钮也能直接贴到桌面，截图完成后还能一键置顶。`,
      demo:`<div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('pin')}</span><b>今日待办</b></div><div class="tour-demo-row"><span class="tour-demo-icon">${iconSvg('pin')}</span><span>绘画参考图</span></div><div style="display:flex;justify-content:center"><span class="tour-demo-key">${escapeHtml(stickyHotkey)}</span></div>`,
    },
    {
      title:'拖动调整顺序或分类',
      text:'按住收藏或便签上下拖动，松手即可保存顺序。拖到左侧分类可更改归类。',
      demo:`<div class="tour-demo-row"><b>常用回复</b><span style="margin-left:auto;color:var(--muted)">分类</span></div><div class="tour-demo-row" style="transform:translateX(14px);border:1px dashed var(--text)"><span>拖到目标分类</span><b style="margin-left:auto">→</b></div><div class="tour-demo-row"><b>工作模板</b><span style="margin-left:auto;color:var(--muted)">目标分类</span></div>`,
    },
  ];
  let stepIndex=0;
  const renderStep=()=>{
    const step=steps[stepIndex];
    showModal(`
      <div class="first-run-modal">
        <div class="modal-header"><h3>第一次使用玄念</h3><button class="modal-close" id="closeModal">×</button></div>
        <div class="tour-stage">
          <div class="tour-copy"><h4>${escapeHtml(step.title)}</h4><p>${escapeHtml(step.text)}</p></div>
          <div class="tour-demo">${step.demo}</div>
        </div>
        <div class="tour-progress">${steps.map((_,index)=>`<span class="tour-dot ${index===stepIndex?'active':''}"></span>`).join('')}</div>
        <div class="tour-actions"><button class="ghost-btn" id="tourBack" ${stepIndex===0?'disabled':''}>上一步</button><button class="black-btn" id="tourNext">${stepIndex===steps.length-1?'开始使用':'下一步'}</button></div>
      </div>`);
    $('#closeModal').onclick=closeModal;
    $('#tourBack').onclick=()=>{ if(stepIndex>0){ stepIndex-=1; renderStep(); } };
    $('#tourNext').onclick=async()=>{
      if(stepIndex<steps.length-1){ stepIndex+=1; renderStep(); return; }
      closeModal();
      await switchView('clipboard',{skipCoach:true});
    };
  };
  renderStep();
}

function replayOnboarding(){
  localStorage.removeItem(onboardingKeys.firstRun);
  localStorage.removeItem(onboardingKeys.quickContext);
  Object.keys(pageCoachCopy).forEach(view=>localStorage.removeItem(onboardingKeys.page(view)));
  hidePageCoach();
  localStorage.setItem(onboardingKeys.firstRun,'seen');
  showFirstRunTaskGuide();
}

function showQuickPanelGuide(){
  const hotkey=hotkeyDisplay(state.settings.quickMenuHotkey || 'Ctrl+Alt+X');
  showModal(`
    <div class="modal-header"><h3>快捷窗口能做什么？</h3><button class="modal-close" id="closeModal">×</button></div>
    <div class="modal-message">
      <p>快捷窗口用于在当前工作流中快速调用玄念。你可以在聊天、写作、整理资料时，直接呼出剪切板和收藏，不打断当前操作。</p>
      <p><b>剪切板：</b>找回刚复制或剪切过的内容。</p>
      <p><b>收藏：</b>复用高频文字、图片和文件。</p>
      <p>快捷窗口点击内容即可复制；如果光标正在输入框中，会自动粘贴。</p>
      <p style="color:var(--muted);font-size:12px">当前快捷键：${escapeHtml(hotkey)}，可在设置中修改。</p>
    </div>
    <div class="modal-actions"><button class="ghost-btn" id="laterQuickGuide">稍后使用</button><button class="black-btn" id="tryQuickGuide">立即体验</button></div>`);
  $('#closeModal').onclick=closeModal;
  $('#laterQuickGuide').onclick=closeModal;
  $('#tryQuickGuide').onclick=()=>{
    closeModal();
    window.nativeAPI?.showQuickPanel?.();
  };
}

function showScreenshotHotkeyHelp(){
  const hotkey=hotkeyDisplay(state.settings.screenshotHotkey||'Ctrl+Alt+D');
  return showInfoModal({
    title:'截图快捷键说明',
    message:`按 ${hotkey} 可直接进入玄念截图。默认快捷键为 ${hotkeyDisplay(DEFAULT_HOTKEY_VALUES.settingScreenshotHotkey)}。如果组合键已被其他软件占用，保存时会提示更换。`,
  });
}

function showFileSearchHotkeyHelp(){
  const hotkey=hotkeyDisplay(state.settings.fileSearchHotkey||'Ctrl+Alt+A');
  return showInfoModal({
    title:'全盘查找快捷键说明',
    message:`按 ${hotkey} 可从任意窗口唤出玄念并直接聚焦全盘查找。默认快捷键为 ${hotkeyDisplay(DEFAULT_HOTKEY_VALUES.settingFileSearchHotkey)}。图片和视频缩略图会在搜索结果显示后异步加载，不阻塞文件查询。`,
  });
}

function showStickyGuide(){
  const hotkey=hotkeyDisplay(state.settings.quickStickyHotkey || 'Ctrl+Alt+S');
  showModal(`
    <div class="modal-header"><h3>快捷新建便签能做什么？</h3><button class="modal-close" id="closeModal">×</button></div>
    <div class="modal-message">
      <p>快捷新建便签用于把临时参考文字或图片直接固定在桌面上，并同步保存到主页面“收藏”。</p>
      <p>按下快捷键后，会弹出新建便签窗口；输入文字或粘贴图片后保存，它会自动成为桌面置顶便签。</p>
      <p>你也可以在剪切板、收藏列表中点击置顶按钮，或截图完成后点击置顶图标，直接生成置顶便签。</p>
      <p>置顶便签支持多开、拖拽移动和拖拽改变大小，适合边看资料边写作、沟通或整理内容。</p>
      <p style="color:var(--muted);font-size:12px">当前快捷键：${escapeHtml(hotkey)}，可在设置中修改。</p>
    </div>
    <div class="modal-actions"><button class="black-btn" id="closeStickyGuide">知道了</button></div>`);
  $('#closeModal').onclick=closeModal;
  $('#closeStickyGuide').onclick=closeModal;
}
