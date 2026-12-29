function bindEvents(){
  bindClipboardEvents();
  bindCollectionEvents();
  bindFileQueryEvents();
  bindFileResultEvents();
  bindVideoInputEvents();
  bindMusicInputEvents();
  bindMediaListEvents();
  bindTaskEvents();
  bindPreferenceEvents();
  bindGeneralEvents();
}

function bindGeneralEvents(){
  $$('.nav-btn[data-view]').forEach(btn=>btn.addEventListener('click',()=>switchView(btn.dataset.view)));
  $('#updateNavBtn')?.addEventListener('click', showUpdateDialog);
  document.addEventListener('click',(event)=>{
    const target=event.target.closest('[data-open-url]');
    if(!target) return;
    event.preventDefault();
    const url=target.dataset.openUrl || '';
    api.openExternal?.(url);
  });
  $('#themeToggle').addEventListener('click', ()=>{
    const next=document.body.classList.contains('dark')?'light':'dark';
    changeDisplaySetting('theme',next);
  });
  $('#pageCoachClose').addEventListener('click',hidePageCoach);
  $('#pageCoachAction').addEventListener('click',()=>{
    const action=pageCoachActionHandler;
    hidePageCoach();
    action?.();
  });
  $('#windowPinBtn').addEventListener('click', toggleAlwaysTop);
  $('#windowMinBtn')?.addEventListener('click', ()=>{
    window.nativeAPI?.minimizeWindow?.();
  });
  $('#windowMaxBtn')?.addEventListener('click', ()=>window.nativeAPI?.toggleMaximizeWindow?.());
  $('#windowCloseBtn')?.addEventListener('click', ()=>{
    window.nativeAPI?.closeWindow?.();
  });
  bindWindowMoveStrip();
  bindModalBackdropClose();
  document.addEventListener('keydown', (e)=>{
    if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented) guardedCloseModal();
    if(!window.nativeAPI?.onClipboardRecords && (e.ctrlKey || e.metaKey) && ['c','x'].includes(e.key.toLowerCase())){
      setTimeout(()=>captureClipboardNow(false), 120);
    }
  });
  document.addEventListener('click', (e)=>{
    if(!e.target.closest('.menu-wrap')) $$('.menu-wrap').forEach(w=>w.classList.remove('open'));
    if(!e.target.closest('.shot-actions')) $$('.shot-actions').forEach(w=>w.classList.remove('open'));
    if(!e.target.closest('#mediaDownloadBubble')&&!e.composedPath().includes($('#modalBackdrop'))&&state.media.downloadsExpanded){
      setMediaTasksExpanded(false);
    }
  });
  if(!window.nativeAPI?.onClipboardRecords){
    window.addEventListener('focus', ()=>captureClipboardNow(false));
    document.addEventListener('copy', ()=>setTimeout(()=>captureClipboardNow(false),120));
    document.addEventListener('cut', ()=>setTimeout(()=>captureClipboardNow(false),120));
  }
  window.XuanNianWheelScroll?.bind({
    fallbackSelectors:[
      '.modal-backdrop.show .modal',
      '.view.active .scroll',
      '.view.active .file-result-list',
      '.view.active .chat-list',
      '.view.active .project-list',
      '.view.active',
    ],
  });
}

function bindClipboardEvents(){
  $('#clipboardSearch').addEventListener('input', ()=>{
    state.clipboardRenderLimit=initialClipboardLimit();
    scheduleRenderFrame('clipboard-search', renderClipboard);
  });
  $('#clearClipboardSearch').addEventListener('click', ()=>{ $('#clipboardSearch').value=''; state.clipboardRenderLimit=initialClipboardLimit(); renderClipboard(); });
  $('#clipboardFilters').addEventListener('click', (e)=>{
    const btn=e.target.closest('[data-type]'); if(!btn) return;
    state.clipType=btn.dataset.type; state.clipboardRenderLimit=initialClipboardLimit(); renderClipboardFilters(); renderClipboard();
  });
  $('#startClipboardBatchDelete')?.addEventListener('click',()=>startClipboardBatchDelete());
  $('#selectAllClipboardBatchDelete')?.addEventListener('click',toggleClipboardBatchSelectAll);
  $('#cancelClipboardBatchDelete')?.addEventListener('click',()=>cancelClipboardBatchDelete());
  $('#confirmClipboardBatchDelete')?.addEventListener('click',()=>confirmClipboardBatchDelete());
  $('#clipboardList').addEventListener('click',async event=>{
    const card=event.target.closest('[data-record-card]');
    if(state.clipboardBatchDelete.active&&card){
      event.preventDefault();
      toggleClipboardBatchSelection(card.dataset.recordCard);
      return;
    }
    const save=event.target.closest('[data-save-record]');
    if(save){ showSaveToNoteModal(save.dataset.saveRecord); return; }
    const pin=event.target.closest('[data-pin-record]');
    if(pin){ await toggleRecordPin(pin.dataset.pinRecord); return; }
    const remove=event.target.closest('[data-delete-record]');
    if(remove){ await deleteClipboardRecord(remove.dataset.deleteRecord); return; }
    if(card&&!event.target.closest('.record-actions')) await copyRecordById(card.dataset.recordCard);
  });
  $('#clipboardList').addEventListener('contextmenu',async event=>{
    const card=event.target.closest('[data-record-card]');
    if(!card) return;
    event.preventDefault();
    if(state.clipboardBatchDelete.active){
      toggleClipboardBatchSelection(card.dataset.recordCard);
      return;
    }
    const record=state.records.find(item=>item.id===card.dataset.recordCard);
    const targetPath=event.target.closest('[data-attachment-path]')?.dataset.attachmentPath
      || (Array.isArray(record?.files)?record.files.find(Boolean):'');
    const action=await api.showItemContextMenu('clipboard',{
      pinned:isRecordPinned(record?.id),
      saved:isRecordSaved(record?.id),
      hasFile:!!targetPath,
    });
    if(action==='pin') await toggleRecordPin(record?.id);
    else if(action==='favorite') showSaveToNoteModal(record?.id);
    else if(action==='batch-delete') startClipboardBatchDelete(record?.id);
    else if(action==='delete') await deleteClipboardRecord(record?.id);
    else if(action==='open'&&targetPath) await api.openPath(targetPath);
    else if(action==='reveal'&&targetPath) await api.showItemInFolder(targetPath);
  });
  $('#clipboardList').addEventListener('scroll', ()=>{
    const list=$('#clipboardList');
    if(list.scrollTop+list.clientHeight < list.scrollHeight-180) return;
    const total=filteredRecords().length;
    if(state.clipboardRenderLimit>=total) return;
    state.clipboardRenderLimit=Math.min(total,state.clipboardRenderLimit+60);
    renderClipboard();
  });
  $('#manualClipboardRead')?.addEventListener('click', async ()=>{
    const added=await captureClipboardNow(true);
    if(!added) toast('未检测到新的可读取文本');
  });
  $('#clipboardScreenshotBtn').addEventListener('click', captureAppScreenshot);
  $('#clipboardShotActions').addEventListener('mouseenter', ()=>window.nativeAPI?.warmupScreenshot?.());
  bindShotOptionControls();
}

function bindCollectionEvents(){
  $('#noteSearch').addEventListener('input', ()=>{
    $('#noteList').scrollTop=0;
    state.noteVirtualStart=-1;
    scheduleRenderFrame('note-search', renderNotes);
  });
  $('#stickySearch').addEventListener('input', ()=>scheduleRenderFrame('sticky-search', renderStickyNotes));
  $('#clearNoteSearch').addEventListener('click', ()=>{ $('#noteSearch').value=''; $('#noteList').scrollTop=0; state.noteVirtualStart=-1; renderNotes(); });
  $('#clearStickySearch').addEventListener('click', ()=>{ $('#stickySearch').value=''; renderStickyNotes(); });
  $('#closeAllStickyBtn').addEventListener('click', async()=>{
    const result=await api.closeAllStickyNotes();
    state.pinnedStickyIds.clear();
    renderNotes();
    renderClipboard();
    renderStickyNotes();
    toast(result?.closed ? `已关闭 ${result.closed} 个置顶便签` : '当前没有置顶便签');
  });
  const noteList=$('#noteList');
  bindFavoriteRowDrag(noteList,{
    rowHeight:NOTE_ROW_HEIGHT, rowGap:14, items:filteredNotes, project:()=>state.activeNoteProject,
    onStart:id=>{ state.draggedNoteId=id; hidePageCoach(); },
    onEnd:()=>{ state.draggedNoteId=null; },
    onDrop:dropFavoriteNote,
  });
  noteList.addEventListener('scroll', ()=>{
    scheduleRenderFrame('note-scroll', ()=>{
      const last=Math.max(0,filteredNotes().length-NOTE_WINDOW_SIZE);
      const start=Math.min(last,Math.max(0,Math.floor(noteList.scrollTop/NOTE_ROW_HEIGHT)-NOTE_WINDOW_OVERSCAN));
      if(start!==state.noteVirtualStart && (start===0 || start===last || Math.abs(start-state.noteVirtualStart)>=NOTE_WINDOW_OVERSCAN)) renderNotes();
    });
  });
  $('#addNoteProjectBtn').addEventListener('click', ()=>showNoteProjectModal());
  $('#manageNoteProjectBtn').addEventListener('click', ()=>showNoteCategoryManager());
  $('#noteProjectList').addEventListener('contextmenu',async event=>{
    if(event.target.closest('[data-project-id]')) return;
    event.preventDefault();
    const action=await api.showItemContextMenu('note-category-empty');
    if(action==='create') showNoteProjectModal();
  });
  $('#addNoteBtn').addEventListener('click', ()=>showNoteEditorModal());
  $('#addStickyProjectBtn').addEventListener('click', ()=>showStickyProjectModal());
  $('#manageStickyProjectBtn').addEventListener('click', ()=>showStickyCategoryManager());
  $('#addStickyBtn').addEventListener('click', ()=>showStickyEditorModal());
}

function bindFileQueryEvents(){
  $('#fileSearchInput')?.addEventListener('input',event=>{
    if(!event.isComposing) scheduleFileSearch({immediate:event.inputType==='insertFromPaste'
      ||event.inputType==='insertFromDrop'||(event.inputType==='insertText'&&state.fileSearch.engineStatus==='ready')});
  });
  $('#fileSearchInput')?.addEventListener('compositionend',()=>scheduleFileSearch({immediate:true}));
  $('#fileSearchInput')?.addEventListener('keydown',event=>{
    if(event.isComposing) return;
    if(event.key==='Enter'){
      event.preventDefault();
      scheduleFileSearch({immediate:true});
    }else if(event.key==='ArrowDown' && state.fileSearch.results.length){
      event.preventDefault();
      $('#fileResultList')?.focus();
      selectFileSearchResult(Math.max(0,state.fileSearch.selectedIndex),{ensureVisible:true});
    }
  });
  $('#clearFileSearch')?.addEventListener('click',()=>{
    $('#fileSearchInput').value='';
    scheduleFileSearch({immediate:true});
    $('#fileSearchInput').focus();
  });
  $('#fileSearchFilters')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-file-type]');
    if(!button || button.dataset.fileType===state.fileSearch.type) return;
    state.fileSearch.type=button.dataset.fileType;
    updateFileSearchControls();
    scheduleFileSearch({immediate:true});
  });
  $('#fileResultHead')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-file-sort]');
    if(!button) return;
    const sort=button.dataset.fileSort;
    if(sort===state.fileSearch.sort) state.fileSearch.direction=state.fileSearch.direction==='asc'?'desc':'asc';
    else{
      state.fileSearch.sort=sort;
      state.fileSearch.direction=sort==='modified'?'desc':'asc';
    }
    updateFileSearchControls();
    scheduleFileSearch({immediate:true});
  });
}

function bindFileResultEvents(){
  $('#fileResultList')?.addEventListener('scroll',()=>{
    hideFileThumbnailPreview();
    scheduleRenderFrame('file-search-scroll',()=>{
      const search=state.fileSearch;
      if(state.view!=='search'||!search.results.length||(!search.previewOnly&&!['ready','searching'].includes(search.engineStatus))) return;
      const range=fileThumbnailWindowRange($('#fileResultList'),search.results.length);
      // Keep the current row nodes (including their thumbnails) while the
      // viewport stays within the overscan margin, even on high-DPI wheels.
      if((range.start<search.virtualStart+2&&search.virtualStart>0)||
        (range.end>search.virtualEnd&&search.virtualEnd<search.results.length)) renderFileSearchResults();
      else scheduleVisibleFileThumbnails();
    });
  });
  $('#fileResultList')?.addEventListener('pointerover',event=>{
    const target=event.target.closest('.file-kind-icon.has-thumbnail');
    if(!target||target.contains(event.relatedTarget)) return;
    showFileThumbnailPreview(target);
  });
  $('#fileResultList')?.addEventListener('pointerout',event=>{
    const target=event.target.closest('.file-kind-icon.has-thumbnail');
    if(!target||target.contains(event.relatedTarget)) return;
    hideFileThumbnailPreview();
  });
  $('#fileResultList')?.addEventListener('pointerleave',hideFileThumbnailPreview);
  $('#fileResultList')?.addEventListener('click',event=>{
    const action=event.target.closest('[data-file-action]');
    if(action){
      event.stopPropagation();
      performFileSearchAction(action.dataset.fileAction,action.dataset.fileIndex);
      return;
    }
    const row=event.target.closest('[data-file-index]');
    if(!row) return;
    const index=Number(row.dataset.fileIndex);
    selectFileSearchResult(index);
    clearTimeout(state.fileSearch.clickTimer);
    if(event.detail>1) return;
    const clickedPath=state.fileSearch.results[index]?.path;
    state.fileSearch.clickTimer=setTimeout(()=>performFileSearchAction('copy',index,clickedPath),220);
  });
  $('#fileResultList')?.addEventListener('dblclick',event=>{
    if(event.target.closest('[data-file-action]')) return;
    const row=event.target.closest('[data-file-index]');
    if(row){
      clearTimeout(state.fileSearch.clickTimer);
      performFileSearchAction('open',row.dataset.fileIndex);
    }
  });
  $('#fileResultList')?.addEventListener('contextmenu',event=>{
    const row=event.target.closest('[data-file-index]');
    if(!row) return;
    const index=Number(row.dataset.fileIndex);
    const item=state.fileSearch.results[index];
    if(!item?.path) return;
    event.preventDefault();
    clearTimeout(state.fileSearch.clickTimer);
    selectFileSearchResult(index);
    api.showFileContextMenu(item.path);
  });
  $('#fileResultList')?.addEventListener('dragstart',event=>{
    if(event.target.closest('[data-file-action]')){ event.preventDefault(); return; }
    const row=event.target.closest('[data-file-index]');
    const index=Number(row?.dataset.fileIndex);
    const item=state.fileSearch.results[index];
    if(!row||!item?.path){ event.preventDefault(); return; }
    clearTimeout(state.fileSearch.clickTimer);
    selectFileSearchResult(index);
    beginNativeFileDrag(event,item.path,row);
  });
  $('#fileResultList')?.addEventListener('dragend',event=>event.target.closest('[data-file-index]')?.classList.remove('dragging'));
  $('#fileResultList')?.addEventListener('keydown',event=>{
    if(['ArrowDown','ArrowUp','Home','End','Escape'].includes(event.key)) clearTimeout(state.fileSearch.clickTimer);
    const current=Math.max(0,state.fileSearch.selectedIndex);
    if(event.key==='ArrowDown'){
      event.preventDefault();
      selectFileSearchResult(current+1,{ensureVisible:true});
    }else if(event.key==='ArrowUp'){
      event.preventDefault();
      selectFileSearchResult(current-1,{ensureVisible:true});
    }else if(event.key==='Home'){
      event.preventDefault();
      selectFileSearchResult(0,{ensureVisible:true});
    }else if(event.key==='End'){
      event.preventDefault();
      selectFileSearchResult(state.fileSearch.results.length-1,{ensureVisible:true});
    }else if(event.key==='Enter'){
      event.preventDefault();
      performFileSearchAction((event.ctrlKey||event.metaKey)?'reveal':'open',current);
    }else if((event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='c'){
      event.preventDefault();
      performFileSearchAction('copy',current);
    }else if(event.key==='Escape'){
      event.preventDefault();
      $('#fileSearchInput')?.focus();
    }
  });
}

// IMEs can deliver a final Enter with keyCode 229 after isComposing drops.
function submitMediaInput(event){
  return event.key==='Enter' && !event.isComposing && event.keyCode!==229;
}

function bindVideoInputEvents(){
  $('#mediaVideoInput')?.addEventListener('input',event=>{
    syncMediaLaunchClearButtons();
    if(!event.isComposing) updateMediaVideoProvider({autoParse:true,immediate:event.inputType==='insertFromPaste'||event.inputType==='insertFromDrop'});
  });
  $('#mediaVideoInput')?.addEventListener('compositionend',()=>updateMediaVideoProvider({autoParse:true}));
  $('#mediaVideoInput')?.addEventListener('keydown',event=>{
    if(submitMediaInput(event)){
      event.preventDefault();
      parseMediaVideo(false,{force:true});
    }
  });
  $('#mediaVideoFallback')?.addEventListener('click',()=>parseMediaVideo(Number(state.media.videoParse.portalIndex||0)+1,{force:true}));
  $('#mediaVideoRetry')?.addEventListener('click',()=>parseMediaVideo(Number(state.media.videoParse.portalIndex||0),{force:true}));
  $('#mediaClearVideoInput')?.addEventListener('click',()=>clearMediaLaunchInput('video'));
  bindReliableMediaButton($('#mediaDownloadVideo'),()=>downloadParsedVideo(false));
  bindReliableMediaButton($('#mediaDownloadFavoriteVideo'),()=>downloadParsedVideo(true));
  const mediaVideoPreview=$('#mediaVideoPreview');
  ['loadedmetadata','durationchange','emptied'].forEach(type=>mediaVideoPreview?.addEventListener(type,()=>syncMediaVideoProgress()));
  $('#mediaVideoQualitySelect')?.addEventListener('change',event=>{
    const actions=Array.isArray(state.media.videoParse?.mediaActions)?state.media.videoParse.mediaActions:[];
    if(actions.length){
      state.media.videoParse.selectedActionId=String(event.target.value||'video');
      renderMediaPortalWorkspace();
      return;
    }
    const options=Array.isArray(state.media.videoParse?.qualityOptions)?state.media.videoParse.qualityOptions:[];
    state.media.videoParse.selectedQualityIndex=Math.max(0,Math.min(options.length-1,Number(event.target.value)||0));
    renderMediaPortalWorkspace();
  });
}

function bindMusicInputEvents(){
  $('#mediaMusicInput')?.addEventListener('input',syncMediaLaunchClearButtons);
  $('#mediaMusicInput')?.addEventListener('keydown',event=>{
    if(submitMediaInput(event)){
      event.preventDefault();
      searchMediaMusic();
    }
  });
  $('#mediaClearMusicInput')?.addEventListener('click',()=>clearMediaLaunchInput('audio'));
  $('#mediaSearchMusic')?.addEventListener('click',searchMediaMusic);
  for(const eventName of ['play','pause','ended']){
    $('#mediaMusicPlayerAudio')?.addEventListener(eventName,syncMusicPreviewButtons);
  }
  $('#mediaMusicPlayerClose')?.addEventListener('click',()=>{
    resetMusicPreview();
    renderMediaPortalWorkspace();
  });
  $('#mediaMusicResults')?.addEventListener('click',event=>{
    const preview=event.target.closest('[data-music-preview]');
    if(preview){
      previewMediaMusicVersion(Number(preview.dataset.musicPreview));
      return;
    }
    const action=event.target.closest('[data-music-action]');
    if(action){
      if(action.hasAttribute('data-task-active')){
        event.stopPropagation();
        setMediaTasksExpanded(true);
        return;
      }
      handleMediaMusicResultAction(Number(action.dataset.musicIndex),action.dataset.musicAction);
      return;
    }
  });
  $('#mediaMusicResults')?.addEventListener('contextmenu',async event=>{
    const row=event.target.closest('.media-music-result[data-music-index]');
    if(!row) return;
    event.preventDefault();
    const index=Number(row.dataset.musicIndex);
    const result=state.media.musicSearch.results[index];
    if(!result) return;
    const action=await api.showItemContextMenu('music-search-result',{
      title:String(result.title||result.label||''),
      artist:String(result.artist||''),
      lyricsPending:mediaMusicLyricsPending.has(String(result.url||'')),
    });
    if(action&&state.media.musicSearch.results[index]===result) await handleMediaMusicResultAction(index,action);
  });
  $('#mediaMusicResults')?.addEventListener('dblclick',event=>{
    if(event.target.closest('button,audio,input,select')) return;
    const row=event.target.closest('.media-music-result[data-music-index]');
    if(row) previewMediaMusicVersion(Number(row.dataset.musicIndex));
  });
  $('#mediaBrowserBack')?.addEventListener('click',()=>api.mediaBrowserAction('back'));
  $('#mediaBrowserForward')?.addEventListener('click',()=>api.mediaBrowserAction('forward'));
  $('#mediaBrowserReload')?.addEventListener('click',()=>api.mediaBrowserAction(state.media.browser.loading?'stop':'reload'));
  $('#mediaBrowserFailure button')?.addEventListener('click',()=>api.mediaBrowserAction('reload'));
  $('#mediaVideoManualPortal')?.addEventListener('click',()=>toggleMediaManualPortal('video'));
  $('#mediaMusicManualPortal')?.addEventListener('click',()=>toggleMediaManualPortal('audio'));
  $('#mediaMusicVerificationOpen')?.addEventListener('click',showMediaMusicVerification);
}

function bindMediaListEvents(){
  $('#mediaNav')?.addEventListener('click',event=>{
    const button=event.target.closest('.media-tab');
    if(!button) return;
    if(button.dataset.mediaKind) setMediaKind(button.dataset.mediaKind);
    else setMediaTab(button.dataset.mediaTab);
  });
  $$('[data-media-filter]').forEach(select=>select.addEventListener('change',()=>{
    setMediaLocalKind(select.dataset.mediaFilter,select.value);
  }));
  $$('[data-media-sort]').forEach(button=>button.addEventListener('click',()=>{
    const tab=button.dataset.mediaSort;
    const order=state.media.sort[tab];
    state.media.sort[tab]=order==='latest'?'oldest':(order==='oldest'&&tab==='favorites'?'custom':'latest');
    resetMediaListViewport(tab);
    renderMediaList(tab,{force:true});
  }));
  $('#mediaOpenDownloads')?.addEventListener('click',async()=>{
    const folder=state.media.downloadPath;
    if(!folder||!await api.openPath(folder,'','downloads')) toast('下载目录暂时无法打开');
  });
  $$('.media-search-toolbar').forEach(toolbar=>toolbar.addEventListener('click',event=>{
    if(!event.target.closest('input,button')) toolbar.querySelector('input')?.focus();
  }));
  for(const [tab,prefix] of [['downloads','Downloads'],['favorites','Favorites']]){
    const input=$('#media'+prefix+'Search');
    const refresh=()=>{
      resetMediaListViewport(tab);
      renderMediaList(tab,{force:true});
    };
    input?.addEventListener('input',refresh);
    $('#clearMedia'+prefix+'Search')?.addEventListener('click',()=>{
      input.value='';
      refresh();
      input.focus();
    });
    const list=$('#media'+prefix+'List');
    list?.addEventListener('click',event=>handleMediaListClick(event,tab));
    list?.addEventListener('dblclick',event=>handleMediaListDoubleClick(event,tab));
    list?.addEventListener('contextmenu',event=>handleMediaListContextMenu(event,tab));
    list?.addEventListener('dragstart',event=>handleMediaFileDragStart(event,tab));
    list?.addEventListener('dragend',clearMediaFavoriteDragState);
    list?.addEventListener('scroll',()=>scheduleMediaListRender(tab),{passive:true});
  }
  $$('[data-media-refresh]').forEach(button=>button.addEventListener('click',()=>refreshMediaLibrary()));
  $$('[data-media-collection-bar]').forEach(bar=>bar.addEventListener('click',event=>{
    const button=event.target.closest('[data-media-collection],[data-media-all-folders]');
    if(!button) return;
    setActiveMediaCollection(bar.dataset.mediaCollectionBar,button.hasAttribute('data-media-all-folders')?null:button.dataset.mediaCollection,button.dataset.folderKind);
  }));
  $$('[data-media-collection-bar]').forEach(bar=>bar.addEventListener('contextmenu',event=>handleMediaCollectionContextMenu(event,bar.dataset.mediaCollectionBar)));
  $$('[data-media-add-collection]').forEach(button=>button.addEventListener('click',()=>createMediaCollectionFor(button.dataset.mediaAddCollection)));
  $('#mediaFavoritesList')?.addEventListener('dragover',handleMediaFavoriteListDragOver);
  $('#mediaFavoritesList')?.addEventListener('dragleave',handleMediaFavoriteListDragLeave);
  $('#mediaFavoritesList')?.addEventListener('drop',handleMediaFavoriteListDrop);
  $('#mediaFavoriteCollections')?.addEventListener('dragover',handleMediaFavoriteDragOver);
  $('#mediaFavoriteCollections')?.addEventListener('dragleave',handleMediaFavoriteDragLeave);
  $('#mediaFavoriteCollections')?.addEventListener('drop',handleMediaFavoriteDrop);
  $$('[data-media-batch-start]').forEach(button=>button.addEventListener('click',()=>startMediaBatchDelete(button.dataset.mediaBatchStart)));
  $$('[data-media-batch-select-all]').forEach(button=>button.addEventListener('click',()=>toggleMediaBatchSelectAll(button.dataset.mediaBatchSelectAll)));
  $$('[data-media-batch-cancel]').forEach(button=>button.addEventListener('click',()=>cancelMediaBatchDelete(button.dataset.mediaBatchCancel)));
  $$('[data-media-batch-confirm]').forEach(button=>button.addEventListener('click',()=>confirmMediaBatchDelete(button.dataset.mediaBatchConfirm)));
  document.addEventListener('dragleave',handleMediaFavoriteWindowDragLeave);
}

function bindTaskEvents(){
  bindMediaFileActions();
  $('#mediaDownloadToggle')?.addEventListener('click',event=>{
    event.stopPropagation();
    setMediaTasksExpanded(!state.media.downloadsExpanded);
  });
  for(const id of ['#mediaTaskScrim','#mediaDownloadClose']){
    $(id)?.addEventListener('click',()=>setMediaTasksExpanded(false,true));
  }
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&state.media.downloadsExpanded&&!$('#modalBackdrop').classList.contains('show')){
      event.preventDefault();
      if(taskSelection.active) setTaskSelection(false);
      else setMediaTasksExpanded(false,true);
    }
  });
  $('#mediaDownloadTaskList')?.addEventListener('click',handleMediaDownloadTaskClick);
  $('#mediaDownloadTaskList')?.addEventListener('dblclick',handleMediaDownloadTaskDoubleClick);
  $('#mediaDownloadTaskList')?.addEventListener('dragstart',handleMediaDownloadTaskDragStart);
  $('#mediaDownloadTaskList')?.addEventListener('contextmenu',handleMediaDownloadTaskContextMenu);
  $('#mediaDownloadViewAll')?.addEventListener('click',event=>{
    event.preventDefault();
    event.stopPropagation();
    openAllMediaDownloads();
  });
  $('#mediaDownloadClear')?.addEventListener('click',event=>{
    event.preventDefault();
    event.stopPropagation();
    clearMediaDownloadHistory();
  });
}

function bindPreferenceEvents(){
  $('#browseStorage').addEventListener('click', browseStoragePath);
  $('#browseMediaDownloadSetting')?.addEventListener('click',()=>browseMediaSettingPath('download'));
  $('#browseMediaFavoriteSetting')?.addEventListener('click',()=>browseMediaSettingPath('favorite'));
  $('#revealMediaDownloadSetting')?.addEventListener('click',()=>openMediaSettingPath('download'));
  $('#revealMediaFavoriteSetting')?.addEventListener('click',()=>openMediaSettingPath('favorite'));
  $('#exportUserData')?.addEventListener('click', exportUserDataPackage);
  $('#importUserData')?.addEventListener('click', importUserDataPackage);
  $('#revealUserData')?.addEventListener('click', revealUserDataFolder);
  $('#clearClipboardCache').addEventListener('click', clearClipboardCache);
  $('#showQuickGuide')?.addEventListener('click', showQuickPanelGuide);
  $('#showScreenshotHotkeyHelp')?.addEventListener('click', showScreenshotHotkeyHelp);
  $('#showFileSearchHotkeyHelp')?.addEventListener('click', showFileSearchHotkeyHelp);
  $('#replayOnboarding')?.addEventListener('click', replayOnboarding);
  $('#showStickyGuide')?.addEventListener('click', showStickyGuide);
  $('#saveSettings').addEventListener('click', async event=>{
    const button=event.currentTarget;
    button.disabled=true;
    try{ await saveSettings(); }
    catch{ await showInfoModal({title:'无法完成设置',message:'请检查存储目录权限和可用空间，再试一次。'}); }
    finally{ button.disabled=false; }
  });
  bindOpenAtLoginSetting();
  $('#resetAllHotkeys')?.addEventListener('click', resetAllHotkeyInputs);
  for(const id of Object.keys(hotkeyFields)){
    const input=$('#'+id);
    if(!input) continue;
    const local=['settingStickyMirrorHotkey','settingStickyRotateHotkey','settingStickyOpacityHotkey'].includes(id);
    const capture=local?captureLocalHotkeyInput:captureHotkeyInput;
    input.addEventListener('keydown',event=>capture(event,input));
    if(id==='settingStickyOpacityHotkey') bindWheelHotkeyInput(input);
    else if(!local&&id!=='settingFileSearchHotkey') bindMouseHotkeyInput(input);
  }
  $('#settingAlwaysTop')?.addEventListener('click', toggleAlwaysTop);
}

function bindWindowMoveStrip(){
  const bridge=window.nativeAPI;
  if(bridge) bindWindowGesture($('#windowDragStrip'),{
    begin:bridge.beginWindowMove, update:bridge.updateWindowMove, end:bridge.endWindowMove,
  });
}

function bindWindowResizeHandles(){
  const bridge=window.nativeAPI;
  if(bridge) bindWindowEdges(bridge.beginWindowResize,bridge.updateWindowResize,bridge.endWindowResize);
}
