async function openAllMediaDownloads(){
  setMediaTasksExpanded(false);
  $('#mediaDownloadsSearch').value='';
  setMediaLocalKind('downloads','all');
  state.media.tab='downloads';
  if(state.view==='media') setMediaTab('downloads');
  else await switchView('media',{skipCoach:true});
}

function mediaDownloadProgress(task){
  if(task.videoJobId){
    if(task.status==='completed'){
      const verb=task.location==='favorites'?'已收藏':task.fromCache?'已保存':'已完成';
      return {value:100,detail:task.available===false?'文件已移动或删除':verb+' · '+formatFileSize(task.totalBytes)};
    }
    const known=task.status==='downloading'&&task.totalBytes>0;
    const measured=known?Math.max(0,Math.min(99,Math.floor(task.receivedBytes*100/task.totalBytes))):0;
    const label=task.stageLabel||'正在准备';
    const size=known?formatFileSize(task.receivedBytes)+' / '+formatFileSize(task.totalBytes):task.receivedBytes?formatFileSize(task.receivedBytes):'';
    return {value:measured,indeterminate:!known&&!['error','cancelled'].includes(task.status),detail:label+(size?' · '+size:'')};
  }
  const taskPercent=task.totalBytes>0?Math.round((Number(task.receivedBytes||0)/Number(task.totalBytes))*100):Number(task.percent||0);
  const knownSize=Math.max(Number(task.totalBytes||0),Number(task.receivedBytes||0));
  const statusLabel=task.status==='completed'&&task.available===false?'文件已移动或删除':mediaDownloadStatusLabel(task.status);
  const detail=task.status==='downloading'&&task.totalBytes
    ?`${formatFileSize(task.receivedBytes)} / ${formatFileSize(task.totalBytes)}`
    :`${statusLabel}${knownSize?` · ${formatFileSize(knownSize)}`:''}`;
  const value=Math.max(0,Math.min(100,task.status==='completed'?100:taskPercent));
  return {value,detail};
}

// Membership and status changes replace the array. Progress updates mutate
// the current task in place so the index and mounted rows stay in sync.
let downloadIndex;
function downloadGroups() {
  const tasks = state.media.downloadTasks;
  if (downloadIndex?.tasks === tasks && downloadIndex.size === tasks.length) return downloadIndex;
  const groups = { tasks, size: tasks.length, byId: new Map(), completed: [], pending: [], active: [] };
  for (const task of tasks) {
    groups.byId.set(String(task.id), task);
    if (task.status === 'completed') groups.completed.push(task);
    else {
      groups.pending.push(task);
      if (['queued', 'preparing', 'downloading', 'paused', 'interrupted', 'external'].includes(task.status)) groups.active.push(task);
    }
  }
  return downloadIndex = groups;
}

function renderMediaDownloadBubble(progressOnly=false){
  const {active,completed,pending}=downloadGroups();
  const bubble=$('#mediaDownloadBubble');
  if(!bubble) return;
  const expanded=!!state.media.downloadsExpanded;
  if(!progressOnly){
    bubble.classList.toggle('active',active.length>0);
    bubble.classList.toggle('open',expanded);
    $('#mediaDownloadToggle')?.setAttribute('aria-expanded',String(expanded));
    updateTaskSelection(completed);
  }
  let external=0, total=0, received=0, combined=0, unknown=false;
  for(const task of active){
    if(task.status==='external') external++;
    const bytes=Number(task.totalBytes||0);
    total+=bytes;
    received+=Math.min(Number(task.receivedBytes||0),bytes);
    combined+=Number(task.percent||0);
    if(task.videoJobId && !(task.status==='downloading' && bytes>0)) unknown=true;
  }
  const single=active.length===1 && !!active[0].videoJobId;
  const raw=total>0?received*100/total:combined/(active.length||1);
  const percent=single?Math.max(0,Math.min(99,Math.floor(raw))):Math.max(0,Math.min(100,Math.round(raw)));
  // Progress packets often change only the byte count. Skip identical badge
  // writes and avoid formatting file sizes for rows in a closed drawer.
  if(!progressOnly||bubble._percent!==percent||bubble._unknown!==unknown){
    bubble._percent=percent;
    bubble._unknown=unknown;
    const count=$('#mediaDownloadCount');
    if(count) count.textContent=single&&!unknown?percent+'%':String(active.length);
    bubble.classList.toggle('indeterminate',unknown);
    $('#mediaDownloadRing')?.setAttribute('stroke-dasharray',(unknown?28:percent)+' 100');
    const summary=$('#mediaDownloadSummary');
    if(summary) summary.textContent=!active.length?(completed.length?'最近 '+completed.length+' 条已完成':'暂无任务')
      :external===active.length?external+' 项等待云盘客户端下载':active.length+' 项进行中'+(unknown?'':' · '+percent+'%');
  }
  if(!expanded) return;
  const list=$('#mediaDownloadTaskList');
  if(!list) return;
  if(progressOnly){
    // Keep the pause button under the pointer and preserve keyboard focus.
    // Updating a few byte counts must not recreate the entire history.
    for(const task of active){
      if(task.status!=='downloading') continue;
      const row=list.querySelector('[data-download-task-id="'+CSS.escape(String(task.id))+'"]');
      if(!row) continue;
      const {value,detail,indeterminate}=mediaDownloadProgress(task);
      const track=row.querySelector('.media-download-track');
      const percent=row.querySelector('strong');
      if(!track||!percent) continue;
      const status=row.querySelector('.media-download-task-status');
      if(status.textContent!==detail) status.textContent=detail;
      if(indeterminate)continue;
      if(track.getAttribute('aria-valuenow')!==String(value)){
        track.setAttribute('aria-valuenow',String(value));
        track.firstElementChild.style.width=value+'%';
        percent.textContent=value+'%';
      }
    }
    list._markup=null;
    return;
  }
  const renderTask=task=>{
    const {value,detail,indeterminate}=mediaDownloadProgress(task);
    const pausable=task.pausable!==false&&['downloading','paused'].includes(task.status);
    const pauseTitle=task.status==='paused'?'继续下载':'暂停下载';
    const pauseIcon=task.status==='paused'?'play':'pause';
    const choosing=taskSelection.active&&task.status==='completed';
    const canDrag=!choosing&&task.status==='completed'&&!!task.path&&task.available!==false;
    const removable=(!choosing&&task.status==='completed')||['queued','paused','interrupted'].includes(task.status);
    const deleteTitle=task.status==='completed'?(canDrag?'删除已下载文件':'移除失效记录'):(task.status==='queued'?'取消排队':(task.status==='paused'?'删除已暂停任务':'删除等待重试任务'));
    const pauseAction=pausable?`<button class="media-download-task-action media-download-task-pause" type="button" data-download-task-pause="${escapeHtml(task.id)}" title="${pauseTitle}" aria-label="${pauseTitle}">${iconSvg(pauseIcon)}</button>`:'';
    const deleteAction=removable?`<button class="media-download-task-action media-download-task-delete" type="button" data-download-task-delete="${escapeHtml(task.id)}" title="${deleteTitle}" aria-label="${deleteTitle}"><svg viewBox="0 0 24 24"><path d="M4 7h16"></path><path d="M9 7V4h6v3"></path><path d="m7 7 1 13h8l1-13"></path></svg></button>`:'';
    const file=task.path||task.name||'';
    const kind=/\.lrc$/i.test(file)?'lyrics':task.kind==='image'||/\.(?:jpe?g|png|webp|gif|bmp|tiff?|avif|heic|heif)$/i.test(file)?'image'
      :task.kind==='audio'||/\.(?:mp3|m4a|flac|wav|aac|oga|ogg|opus|wma|aiff|ape)$/i.test(file)||task.sourceUrl?.includes('gequbao')?'audio':'video';
    const progress=['completed','cancelled','error'].includes(task.status)?'':`<div class="media-download-track${indeterminate?' indeterminate':''}" role="progressbar" aria-label="下载进度" aria-valuemin="0" aria-valuemax="100" ${indeterminate?'':'aria-valuenow="'+value+'"'}><span style="width:${indeterminate?33:value}%"></span></div>`;
    const leading=choosing
      ?'<button class="media-task-select" type="button" role="checkbox" data-task-select="'+escapeHtml(task.id)+'" aria-label="选择 '+escapeHtml(task.name||'下载任务')+'" aria-checked="false"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"></path></svg></button>'
      :canDrag&&isLibraryAudio(task)?localAudioButton(task,'data-task-play="'+escapeHtml(task.id)+'"'):'<span class="media-kind '+kind+'">'+mediaKindIcon(kind)+'</span>';
    return `<div class="media-download-task${choosing?' is-selectable':''}" draggable="${canDrag}" ${canDrag?'title="可拖到桌面、文件夹或聊天窗口，双击打开文件"':''} data-download-task-id="${escapeHtml(task.id)}"><div class="media-download-task-head">${leading}<div class="media-task-copy"><span class="media-download-task-name" title="${escapeHtml(task.name||'下载任务')}">${escapeHtml(task.name||'下载任务')}</span><span class="media-download-task-status">${escapeHtml(detail)}</span></div>${task.status==='downloading'?`<strong>${indeterminate?'':value+'%'}</strong>`:''}${pauseAction}${deleteAction}</div>${progress}</div>`;
  };
  mountDownloadTasks(list,pending,completed,renderTask);
}

function updateMediaDownloadTask(task){
  if(!task?.id) return;
  const current=mediaDownloadTaskById(task.id);
  if(current && task.updatedAt>0 && current.updatedAt>task.updatedAt) return;
  if(current?.status==='completed' && task.status!=='completed' && !['preparing','queued'].includes(task.status)) return;
  if(task.status==='preparing'&&task.requestId&&task.sourceUrl){
    const requestId=Number(task.requestId);
    if(state.media.musicVerification?.requestId!==requestId) closeMediaMusicVerification();
    if(state.media.preparingMusicOperation?.requestId!==requestId) state.media.browserVisible=false;
    state.media.musicOperation={mode:'music-download',requestId,url:task.sourceUrl,taskId:task.id};
    state.media.preparingMusicOperation=state.media.musicOperation;
    state.media.musicRequestWatermark=Math.max(Number(state.media.musicRequestWatermark||0),requestId);
    state.media.browser={...state.media.browser,ready:true,loading:true,opening:true,url:task.sourceUrl,autoActionMissing:false,qualityLabel:'音频'};
    renderMediaBrowserState();
  }
  if(state.media.preparingMusicOperation?.taskId===task.id&&['downloading','completed','error','cancelled'].includes(task.status)){
    state.media.preparingMusicOperation=null;
  }
  const sameStatus=current && current.status===task.status;
  const progressOnly=sameStatus && task.status==='downloading'
    && (task.name===undefined||task.name===current.name) && (task.kind===undefined||task.kind===current.kind)
    && (task.phase===undefined||task.phase===current.phase) && (task.pausable===undefined||task.pausable===current.pausable)
    && (task.videoJobId===undefined||!!task.videoJobId===!!current.videoJobId)
    && (task.totalBytes===undefined||!!task.totalBytes===!!current.totalBytes);
  const next=Object.assign(sameStatus?current:current?.status==='completed'?{}:{...current},task);
  next.updatedAt=Number(task.updatedAt||Date.now());
  if(!sameStatus) state.media.downloadTasks=[next,...state.media.downloadTasks.filter(item=>item.id!==task.id)];
  if(mediaDownloadRemovalTimers.has(task.id)){
    clearTimeout(mediaDownloadRemovalTimers.get(task.id));
    mediaDownloadRemovalTimers.delete(task.id);
  }
  if(['cancelled','error'].includes(task.status)){
    const timer=setTimeout(()=>{
      state.media.downloadTasks=state.media.downloadTasks.filter(item=>item.id!==task.id);
      mediaDownloadRemovalTimers.delete(task.id);
      renderMediaDownloadBubble();
    },8000);
    mediaDownloadRemovalTimers.set(task.id,timer);
  }
  if(task.status==='completed'&&state.view==='media'&&state.media.tab!=='portal') refreshMediaLibrary({quiet:true});
  if(!sameStatus&&next.sourceUrl) syncMusicDownloadButtons();
  if(progressOnly){
    // Video events are already rate-limited in the main process. Keep the
    // drawer current even when a minimized window has no animation frames.
    if(task.videoJobId) renderMediaDownloadBubble(true);
    else if(!state.renderFrames['media-download-progress']) scheduleRenderFrame('media-download-progress',()=>renderMediaDownloadBubble(true));
  }
  else renderMediaDownloadBubble();
}

function mediaDownloadTaskById(taskId){
  const id=String(taskId||'');
  return downloadGroups().byId.get(id)||null;
}

async function deleteMediaDownloadTask(taskId){
  const task=mediaDownloadTaskById(taskId);
  if(!task) return;
  if(['queued','paused','interrupted'].includes(task.status)){
    const result=await api.cancelMediaDownloadTask(task.id);
    if(!result?.ok||(task.status==='queued'&&result.cancelled===false)){ toast(result?.reason||'任务状态已改变，请查看最新进度'); return; }
    clearTimeout(mediaDownloadRemovalTimers.get(task.id));
    mediaDownloadRemovalTimers.delete(task.id);
    state.media.downloadTasks=state.media.downloadTasks.filter(item=>item!==task&&!(item.id===task.id&&item.status==='cancelled'));
    renderMediaDownloadBubble();
    toast(task.status==='queued'?'已取消排队':(task.status==='paused'?'已暂停的下载任务已删除':'等待重试任务已删除'));
    return;
  }
  if(task.status!=='completed') return;
  return removeSelectedTasks(task.available===false||!task.path,task);
}

function downloadSnapshot(tasks){
  return tasks.map(({id,path,updatedAt})=>({id,path,updatedAt}));
}

function removeConfirmedRows(snapshot,ids){
  const confirmed=new Map(snapshot.map(row=>[row.id,row]));
  const removed=new Set(ids);
  state.media.downloadTasks=state.media.downloadTasks.filter(task=>{
    const old=confirmed.get(task.id);
    return task.status!=='completed'||!removed.has(task.id)||!old||old.path!==task.path||old.updatedAt!==task.updatedAt;
  });
}

async function clearMediaDownloadHistory(){
  const { completed }=downloadGroups();
  if(!completed.length) return;
  const snapshot=downloadSnapshot(completed);
  const confirmed=await showConfirmModal({
    title:'清除下载记录',
    message:`确定清除最近 ${completed.length} 条已完成的下载记录吗？已经下载到磁盘的文件会保留，正在进行、暂停或等待重试的任务不会受到影响。`,
    confirmText:'确认清除',
    danger:true,
  });
  if(!confirmed) return;
  try{
    const result=await api.clearMediaDownloadHistory(snapshot);
    if(!result?.ok){ toast(result?.reason||'下载记录清除失败'); return; }
    removeConfirmedRows(snapshot,result.removedIds??snapshot.map(row=>row.id));
    renderMediaDownloadBubble();
    toast(`已清除 ${Number(result.cleared??completed.length)} 条下载记录`);
  }catch{ toast('无法清除下载记录，请稍后重试'); }
}
