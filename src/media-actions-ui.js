'use strict';

// A single audio element stays outside the virtual lists and the task drawer.
// Only the transport controls move, so a refresh never restarts the track.
const mediaPlayback = { item: null, request: 0, preview: false, loading: false };
const taskSelection = { active: false, ids: new Set(), busy: false };

function isLibraryAudio(item) {
  return !!item?.path && !item.lyrics && item.available !== false
    && /\.(?:mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|aiff|ape)$/i.test(item.path);
}

function isLibraryPlaying(file) {
  return mediaPlayback.item?.path === file && !$('#mediaInlineAudio').paused;
}

function localAudioButton(item, attributes) {
  const playing = isLibraryPlaying(item.path);
  const title = playing ? '暂停播放' : '播放音频';
  return '<button type="button" class="media-kind audio media-inline-play" ' + attributes
    + ' data-play-path="' + escapeHtml(item.path) + '" aria-pressed="' + playing
    + '" title="' + title + '" aria-label="' + title + ' · ' + escapeHtml(item.name || '音频')
    + '">' + iconSvg(playing ? 'pause' : 'play') + '</button>';
}

function positionMediaTransport() {
  const bar = $('#mediaNowPlaying');
  if (state.media.downloadsExpanded) $('#mediaDownloadViewAll').before(bar);
  else $('#mediaView').append(bar);
  syncMediaBrowserBounds();
}

function updateMediaClock() {
  const audio = $('#mediaInlineAudio');
  if (!mediaPlayback.item) return;
  const seconds = value => {
    const t = Math.max(0, Math.floor(value || 0));
    return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  };
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const seek = $('#mediaTrackSeek');
  seek.disabled = !duration;
  seek.max = String(duration || 1);
  seek.value = String(audio.currentTime || 0);
  const time = seconds(audio.currentTime) + ' / ' + seconds(duration);
  $('#mediaTrackTime').textContent = time;
  seek.setAttribute('aria-valuetext', time);
}

function syncMediaPlaybackButtons() {
  const audio = $('#mediaInlineAudio');
  const item = mediaPlayback.item;
  const playing = !!item && !audio.paused;
  const control = $('#mediaTrackToggle');
  const label = playing ? '暂停播放' : '继续播放';
  control.innerHTML = iconSvg(playing ? 'pause' : 'play');
  control.title = audio.ended ? '重新播放' : label;
  control.setAttribute('aria-label', control.title);
  for (const button of $$('[data-play-path]')) {
    const active = playing && button.dataset.playPath === item.path;
    if (button.getAttribute('aria-pressed') === String(active)) continue;
    button.setAttribute('aria-pressed', String(active));
    button.innerHTML = iconSvg(active ? 'pause' : 'play');
    button.title = active ? '暂停播放' : '播放音频';
    button.setAttribute('aria-label', button.title + ' · ' + (button.closest('.media-row,.media-download-task')
      ?.querySelector('.media-name,.media-download-task-name')?.textContent || '音频'));
  }
  updateMediaClock();
}

function stopLibraryAudio() {
  mediaPlayback.request++;
  mediaPlayback.item = null;
  const audio = $('#mediaInlineAudio');
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  releaseMediaPreview();
  $('#mediaNowPlaying').hidden = true;
  syncMediaPlaybackButtons();
  syncMediaBrowserBounds();
}

function releaseMediaPreview() {
  if (mediaPlayback.preview) void api.mediaFileAction('release-preview').catch(()=>{});
  mediaPlayback.preview = false;
  mediaPlayback.loading = false;
  $('#mediaTrackToggle').disabled = false;
}

async function retryLibraryAudio() {
  const item = mediaPlayback.item;
  if (!item || mediaPlayback.loading) return;
  if (mediaPlayback.preview) {
    stopLibraryAudio();
    toast('音频解码失败，请尝试“打开文件”');
    return;
  }
  const request = ++mediaPlayback.request;
  mediaPlayback.preview = mediaPlayback.loading = true;
  $('#mediaTrackToggle').disabled = true;
  $('#mediaTrackName').textContent = '正在准备播放 · ' + item.name;
  const audio = $('#mediaInlineAudio');
  try {
    const result = await api.mediaFileAction('audio-preview', item.path, item.taskId || '', item.location);
    if (request !== mediaPlayback.request || state.view !== 'media') return;
    if (!result?.ok || !result.url) throw Error('Conversion failed');
    mediaPlayback.loading = false;
    $('#mediaTrackToggle').disabled = false;
    $('#mediaTrackName').textContent = item.name;
    audio.src = result.url;
    await audio.play();
  } catch {
    if (request !== mediaPlayback.request) return;
    stopLibraryAudio();
    toast('无法在玄念中播放此音频，请尝试“打开文件”');
  }
}

function releaseLibraryAudio(paths) {
  if (mediaPlayback.item && paths.includes(mediaPlayback.item.path)) stopLibraryAudio();
}

async function runLibraryFileAction(action, item) {
  if (!item?.path) return;
  const audio = $('#mediaInlineAudio');
  const play = action === 'play';
  if (play && mediaPlayback.loading) {
    if (mediaPlayback.item?.path === item.path) return;
    stopLibraryAudio();
  }
  const request = play ? ++mediaPlayback.request : 0;
  if (play && isLibraryPlaying(item.path)) {
    audio.pause();
    return;
  }
  try {
    const result = await api.mediaFileAction(action, item.path, item.taskId || '', item.location || 'downloads');
    if (play && (request !== mediaPlayback.request || state.view !== 'media')) return;
    if (!result?.ok) {
      if (play) releaseLibraryAudio([item.path]);
      toast(result?.reason || '文件暂时无法使用');
      void refreshMediaLibrary({ quiet: true, force: true });
      return;
    }
    if (!play) {
      if (action === 'cut') releaseLibraryAudio([item.path]);
      if (result.message) toast(result.message);
      return;
    }
    if (!result.url) throw Error('Missing local audio URL');
    for (const other of $$('#mediaView audio,#mediaView video')) if (other !== audio) other.pause();
    const resumePreview = mediaPlayback.preview && item.path === mediaPlayback.item?.path;
    if ((!resumePreview && audio.getAttribute('src') !== result.url) || mediaPlayback.item?.taskId !== item.taskId || audio.error) {
      audio.pause();
      audio.src = result.url;
      releaseMediaPreview();
    }
    mediaPlayback.item = item;
    const name = $('#mediaTrackName');
    name.title = name.textContent = item.name || '本地音频';
    $('#mediaNowPlaying').hidden = false;
    syncMediaBrowserBounds();
    await audio.play();
    if (request === mediaPlayback.request) syncMediaPlaybackButtons();
  } catch (error) {
    if (play && (request !== mediaPlayback.request || error.name === 'AbortError')) return;
    if (play && mediaPlayback.item?.path === item.path && (audio.error || error.name === 'NotSupportedError')) {
      return retryLibraryAudio();
    }
    if (play) stopLibraryAudio();
    toast(play ? '无法在玄念中播放此音频，请尝试“打开文件”' : '文件操作未完成，请重试');
  }
}

// Keep live transfers mounted so their controls never jump. Completed rows
// have a fixed height. The list itself remains the scroll container and the
// full task model remains available for select-all, deletion and playback.
let taskHistoryView = null;
function paintTaskHistory(force = false) {
  const view = taskHistoryView;
  if (!view || !state.media.downloadsExpanded) return;
  const { list, host, tasks, render } = view;
  const height = matchMedia('(max-width:700px)').matches ? 61 : 67;
  const resized = view.height !== height || view.viewport !== list.clientHeight;
  // ResizeObserver runs after layout. Remember whether the *old* viewport
  // ended on the last item, before the shorter viewport can hide it.
  const keepEnd = resized && view.atEnd && list.scrollTop >= view.top - 1;
  if (view.height !== height) {
    const atEnd = keepEnd || list.scrollHeight - list.scrollTop - list.clientHeight < 2;
    const row = (list.scrollTop - host.offsetTop) / view.height;
    host.style.setProperty('--task-height', height + 'px');
    host.style.height = (height * tasks.length) + 'px';
    if (atEnd) list.scrollTop = list.scrollHeight;
    else if (row > 0) list.scrollTop = host.offsetTop + row * height;
  } else if (keepEnd) list.scrollTop = list.scrollHeight;
  view.viewport = list.clientHeight;
  view.top = list.scrollTop;
  view.atEnd = list.scrollHeight - view.top - view.viewport < 2;
  const top = Math.max(0, view.top - host.offsetTop);
  const first = Math.floor(top / height);
  const count = Math.ceil((list.clientHeight || 500) / height) + 1;
  const overscan = 6;
  if (!force && view.height === height && (first >= view.start + 2 || !view.start)
    && (first + count <= view.end - 2 || view.end === tasks.length)) return;
  const start = Math.max(0, Math.min(first - overscan, tasks.length - count));
  const end = Math.min(tasks.length, first + count + overscan);
  const windowElement = host.firstElementChild;
  windowElement.style.top = (height * start) + 'px';
  windowElement.innerHTML = tasks.slice(start, end).map(render).join('');
  Object.assign(view, { start, end, height });
  if (taskSelection.active) syncTaskCheckboxes(windowElement);
}

function mountDownloadTasks(list, pending, completed, render) {
  const virtual = completed.length > 48;
  const head = pending.map(render).join('');
  const history = virtual ? '<div class="media-task-history"><div></div></div>' : completed.map(render).join('');
  const html = head + (completed.length ? '<div class="media-task-section">最近完成</div>' + history : '')
    || '<div class="media-download-empty">暂无下载任务</div>';
  const changed = list._markup !== html;
  const previousTop = list.scrollTop;
  if (changed) {
    list.innerHTML = html;
    list._markup = html;
  }
  taskHistoryView = null;
  if (virtual) {
    const host = list.lastElementChild;
    const height = matchMedia('(max-width:700px)').matches ? 61 : 67;
    host.style.setProperty('--task-height', height + 'px');
    host.style.height = (height * completed.length) + 'px';
    taskHistoryView = { host, list, tasks: completed, render, height };
  }
  if (changed) list.scrollTop = previousTop;
  if (virtual) paintTaskHistory(true);
  else if (changed && taskSelection.active) syncTaskCheckboxes(list);
}

function bindMediaFileActions() {
  const list = $('#mediaDownloadTaskList');
  const refresh = () => {
    if (taskHistoryView && state.media.downloadsExpanded) {
      scheduleRenderFrame('task-history', () => paintTaskHistory());
    }
  };
  list.addEventListener('scroll', refresh, { passive: true });
  new ResizeObserver(refresh).observe(list);
  matchMedia('(max-width:700px)').addEventListener('change', refresh);
  const audio = $('#mediaInlineAudio');
  for (const event of ['playing', 'pause', 'ended']) audio.addEventListener(event, syncMediaPlaybackButtons);
  for (const event of ['timeupdate', 'durationchange', 'loadedmetadata']) audio.addEventListener(event, updateMediaClock);
  audio.addEventListener('error', () => {
    if (!mediaPlayback.item || !audio.error) return;
    void retryLibraryAudio();
  });
  $('#mediaView').addEventListener('play', event => {
    if (event.target !== audio && event.target instanceof HTMLMediaElement) {
      if (mediaPlayback.loading) stopLibraryAudio();
      mediaPlayback.request++;
      audio.pause();
    }
  }, true);
  $('#mediaTrackToggle').addEventListener('click', () => runLibraryFileAction('play', mediaPlayback.item));
  $('#mediaTrackClose').addEventListener('click', stopLibraryAudio);
  $('#mediaTrackSeek').addEventListener('input', event => {
    if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, Number(event.target.value));
    updateMediaClock();
  });
  $('#mediaTaskBatchStart').addEventListener('click', () => setTaskSelection(true));
  $('#mediaTaskBatchCancel').addEventListener('click', () => setTaskSelection(false));
  $('#mediaTaskSelectAll').addEventListener('click', () => {
    const complete = state.media.downloadTasks.filter(task => task.status === 'completed');
    taskSelection.ids = taskSelection.ids.size === complete.length ? new Set() : new Set(complete.map(task => task.id));
    updateTaskSelection(complete);
  });
  $('#mediaTaskForget').addEventListener('click', () => removeSelectedTasks(true));
  $('#mediaTaskTrash').addEventListener('click', () => removeSelectedTasks(false));
  window.addEventListener('focus', () => {
    if (state.view === 'media' && (state.media.downloadsExpanded || state.media.tab !== 'portal' || mediaPlayback.item)) {
      void refreshMediaLibrary({ quiet: true, force: true });
    }
  });
}

function setTaskSelection(active, id) {
  if (taskSelection.busy) return;
  taskSelection.active = active;
  taskSelection.ids = new Set(active && id ? [id] : []);
  renderMediaDownloadBubble();
  if (active) $('#mediaTaskSelectAll').focus({ preventScroll: true });
}

function toggleSelectedTask(id) {
  if (taskSelection.busy || mediaDownloadTaskById(id)?.status !== 'completed') return;
  if (taskSelection.ids.has(id)) taskSelection.ids.delete(id);
  else taskSelection.ids.add(id);
  updateTaskSelection();
}

function updateTaskSelection(completed = state.media.downloadTasks.filter(task => task.status === 'completed')) {
  const batch = taskSelection;
  if (!completed.length && !batch.busy) batch.active = false;
  $('#mediaTaskBatchStart').hidden = batch.active || !completed.length;
  $('#mediaDownloadClear').hidden = batch.active || !completed.length;
  $('#mediaTaskBatchCancel').hidden = !batch.active;
  $('#mediaTaskBatchCancel').disabled = batch.busy;
  $('#mediaTaskBatchBar').hidden = !batch.active;
  if (!batch.active) return;
  let available = 0, selected = 0;
  for (const task of completed) {
    if (!batch.ids.has(task.id)) continue;
    selected++;
    if (task.path && task.available !== false) available++;
  }
  if (selected !== batch.ids.size) {
    const ids = new Set(completed.map(task => task.id));
    for (const id of batch.ids) if (!ids.has(id)) batch.ids.delete(id);
  }
  $('#mediaTaskSelectionCount').textContent = '已选 ' + batch.ids.size + ' 项';
  $('#mediaTaskSelectAll').textContent = batch.ids.size === completed.length ? '取消全选' : '全选';
  $('#mediaTaskSelectAll').disabled = batch.busy;
  $('#mediaTaskTrash').disabled = batch.busy || !available;
  $('#mediaTaskTrash').textContent = batch.busy ? '处理中…' : '删除文件' + (available ? ' (' + available + ')' : '');
  $('#mediaTaskForget').disabled = batch.busy || !batch.ids.size;
  syncTaskCheckboxes($('#mediaDownloadTaskList'));
}

function syncTaskCheckboxes(root) {
  const batch = taskSelection;
  for (const box of root.querySelectorAll('[data-task-select]')) {
    const selected = batch.ids.has(box.dataset.taskSelect);
    if (box.disabled !== batch.busy) box.disabled = batch.busy;
    if (box.getAttribute('aria-checked') === String(selected)) continue;
    box.setAttribute('aria-checked', String(selected));
    box.closest('.media-download-task').classList.toggle('is-selected', selected);
  }
}

async function removeSelectedTasks(recordOnly, single) {
  const batch = taskSelection;
  if (batch.busy) return;
  const chosen = single ? [single] : state.media.downloadTasks.filter(task => task.status === 'completed' && batch.ids.has(task.id));
  const targets = chosen.filter(task => recordOnly || (task.path && task.available !== false));
  if (!targets.length) return;
  const title = recordOnly ? '仅移除下载记录' : single ? '删除已下载文件' : '批量删除已下载文件';
  const what = single ? '「' + single.name + '」' : targets.length + (recordOnly ? ' 条记录' : ' 个文件');
  const message = recordOnly ? '确定移除' + what + '吗？本地文件会保留，仍可在媒体库中查看。'
    : '确定将' + what + '移入系统回收站吗？对应的下载记录也会移除。'
      + (chosen.length > targets.length ? '失效记录将保留。' : '');
  if (!await showConfirmModal({ title, message, confirmText: recordOnly ? '移除记录' : '移入回收站', danger: true })) return;
  batch.busy = true;
  updateTaskSelection();
  try {
    if (!recordOnly) releaseLibraryAudio(targets.map(task => task.path));
    const result = single ? await api.deleteMediaDownloadHistoryItem(single.id, recordOnly)
      : await api.deleteMediaDownloadHistoryBatch(targets.map(task => task.id), recordOnly);
    const removed = new Set(result?.removedIds || []);
    state.media.downloadTasks = state.media.downloadTasks.filter(task => !removed.has(task.id));
    for (const id of removed) batch.ids.delete(id);
    if (!removed.size) toast(result?.reason || '没有移除任何文件或记录');
    else {
      const left = chosen.length - removed.size;
      const report = recordOnly ? '已移除 ' + removed.size + ' 条记录，文件已保留' : '已将 ' + removed.size + ' 个文件移入回收站';
      toast(report + (left ? '，另有 ' + left + ' 项未处理' : ''));
      if (!single && !batch.ids.size) batch.active = false;
    }
    await refreshMediaLibrary({ quiet: true, force: true });
  } catch { toast('操作未完成，请刷新列表后重试'); }
  finally {
    batch.busy = false;
    if (!state.media.downloadsExpanded) { batch.active = false; batch.ids.clear(); }
    renderMediaDownloadBubble();
  }
}
