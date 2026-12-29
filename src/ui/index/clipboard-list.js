function renderClipboardFileThumbs(item){
  const files=(Array.isArray(item.files) ? item.files : []).filter(Boolean).slice(0,8);
  if(!files.length) return '';
  return `<div class="clipboard-thumbs">${files.map(filePath=>{
    const name=escapeHtml(pathFileName(filePath));
    const src=escapeHtml(fileUrlFromPath(filePath));
    if(isImageAttachmentPath(filePath)){
      return `<div class="clipboard-thumb" data-attachment-path="${escapeHtml(filePath)}"><img class="previewable-image" loading="lazy" data-preview-image="${src}" src="${src}" alt=""></div>`;
    }
    if(isVideoAttachmentPath(filePath)){
      return `<div class="clipboard-thumb" data-attachment-path="${escapeHtml(filePath)}">${videoThumbMarkup(src)}<span>${name}</span></div>`;
    }
    if(isFolderLikePath(filePath)){
      return `<div class="clipboard-thumb" data-attachment-path="${escapeHtml(filePath)}">${folderThumbMarkup(filePath)}<span>${name}</span></div>`;
    }
    const ext=escapeHtml((String(name).split('.').pop() || 'file').slice(0,8));
    return `<div class="clipboard-thumb" data-attachment-path="${escapeHtml(filePath)}">${fileThumbMarkup(filePath,ext)}<span>${name}</span></div>`;
  }).join('')}</div>`;
}

// The record feed preserves object identity across insertions and moves. Keep
// their existing buttons, decoded thumbnails and queued icon requests alive.
function patchClipboardCards(list,previous,items,html){
  // A new copy usually prepends one item and evicts at most the last row.
  // Compare JS references first, without walking hundreds of live elements.
  if(previous.length===list.childElementCount && (items.length===previous.length||items.length===previous.length+1)
    && items[0]!==previous[0] && previous.every((item,i)=>i===items.length-1||items[i+1]===item)
    && list.firstElementChild?.dataset.recordCard===String(previous[0].id)
    && list.lastElementChild?.dataset.recordCard===String(previous.at(-1).id)){
    if(items.length===previous.length){
      const last=list.lastElementChild;
      releaseVideoThumbnailResources(last);
      releaseNativeFileIconTargets(last);
      last.remove();
    }
    list.insertAdjacentHTML('afterbegin',html(items[0]));
    const head=list.firstElementChild;
    bindVideoThumbnails(head);
    hydrateNativeFileIcons(head);
    return true;
  }
  const mounted=new Map();
  const keep=new Set(items);
  if(keep.size!==items.length||previous.length!==list.childElementCount) return false;
  let node=list.firstElementChild;
  for(const record of previous){
    if(!node||node.dataset.recordCard!==String(record.id)||mounted.has(record)) return false;
    mounted.set(record,node);
    node=node.nextElementSibling;
  }
  for(const [record,card] of mounted){
    if(keep.has(record)) continue;
    releaseVideoThumbnailResources(card);
    releaseNativeFileIconTargets(card);
    card.remove();
  }
  let cursor=list.firstElementChild;
  for(const record of items){
    const existing=mounted.get(record);
    if(existing){
      if(existing===cursor) cursor=cursor.nextElementSibling;
      else list.insertBefore(existing,cursor);
      continue;
    }
    if(cursor) cursor.insertAdjacentHTML('beforebegin',html(record));
    else list.insertAdjacentHTML('beforeend',html(record));
    const card=cursor?cursor.previousElementSibling:list.lastElementChild;
    bindVideoThumbnails(card);
    hydrateNativeFileIcons(card);
  }
  return true;
}

function renderClipboard(){
  const list=$('#clipboardList');
  renderClipboardBatchActions();
  const allItems=filteredRecords();
  const items=allItems.slice(0,state.clipboardRenderLimit);
  const pinnedKey=[...state.pinnedStickyIds].sort().join('|');
  const minuteBucket=Math.floor(Date.now()/60000);
  const previousSnapshot=state.clipboardRenderSnapshot;
  if(previousSnapshot
    &&previousSnapshot.records===state.records
    &&previousSnapshot.notes===state.notes
    &&previousSnapshot.stickyNotes===state.stickyNotes
    &&previousSnapshot.filtered===allItems
    &&previousSnapshot.limit===state.clipboardRenderLimit
    &&previousSnapshot.pinnedKey===pinnedKey
    &&previousSnapshot.batchRevision===state.clipboardBatchDelete.revision
    &&previousSnapshot.minuteBucket===minuteBucket
    &&list.childElementCount){
    return;
  }
  const canReuse=previousSnapshot?.items?.length&&items.length
    &&previousSnapshot.notes===state.notes&&previousSnapshot.stickyNotes===state.stickyNotes
    &&previousSnapshot.pinnedKey===pinnedKey&&previousSnapshot.minuteBucket===minuteBucket
    &&previousSnapshot.batchRevision===state.clipboardBatchDelete.revision;
  const savedRecordIds=canReuse?previousSnapshot.savedRecordIds:new Set(state.notes.map(item=>item.sourceRecordId).filter(Boolean));
  const pinnedRecordIds=new Set((state.stickyNotes||[])
    .filter(item=>item.sourceRecordId&&state.pinnedStickyIds.has(item.id))
    .map(item=>item.sourceRecordId));
  const previousScrollTop=list.scrollTop;
  const renderCard=item=>{
    const type=recordType(item);
    const saved=savedRecordIds.has(item.id);
    const pinned=pinnedRecordIds.has(item.id);
    const batchSelected=state.clipboardBatchDelete.selectedIds.has(item.id);
    const hasMultipleImages=item.type==='image' && Array.isArray(item.files) && item.files.length>1;
    const imageText=item.type==='image' && item.content && item.content!=='图片内容' ? item.content : '';
    return `<article class="record ${state.clipboardBatchDelete.active?'batch-selectable':'copyable'} ${batchSelected?'batch-selected':''} ${saved?'saved':''}" data-record-card="${escapeHtml(item.id)}" title="${state.clipboardBatchDelete.active?(batchSelected?'点击取消选择':'点击选择'):'点击整条内容即可复制'}">
      <div class="type-bar ${type}"></div>
      <div>
        <div class="record-head"><span class="record-type ${type}">${recordLabels[type]}</span><span class="record-time">${nowText(item.createdAt)}</span></div>
        ${item.type==='image' && !hasMultipleImages ? `<img class="thumb previewable-image" loading="lazy" data-preview-image="${escapeHtml(item.preview||'')}" src="${escapeHtml(item.preview||'')}" alt="预览" />` : ''}
        ${item.type==='file' || hasMultipleImages ? renderClipboardFileThumbs(item) : ''}
        ${item.type==='image' ? (imageText ? renderColorAwareText(imageText) : '') : renderColorAwareText(item.content || '')}
        ${item.type!=='image' && item.sizeText ? `<div class="record-sub">${escapeHtml(item.sizeText)}</div>` : ''}
      </div>
      ${state.clipboardBatchDelete.active
        ? `<div class="clipboard-batch-check ${batchSelected?'selected':''}" role="checkbox" aria-checked="${batchSelected}" title="${batchSelected?'取消选择':'选择'}"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"></path></svg></div>`
        : `<div class="record-actions">
          <button class="icon-btn ${pinned?'active':''}" data-pin-record="${escapeHtml(item.id)}" title="${pinned?'取消置顶':'置顶为便签'}">${iconSvg(pinned?'pinOff':'pin')}</button>
          <button class="icon-btn favorite" data-save-record="${escapeHtml(item.id)}" title="收藏">${iconSvg('bookmark')}</button>
          <button class="icon-btn" data-delete-record="${escapeHtml(item.id)}" title="删除">${iconSvg('delete')}</button>
        </div>`}
    </article>`;
  };
  const reused=canReuse&&patchClipboardCards(list,previousSnapshot.items,items,renderCard);
  if(!reused){
    resetVideoThumbObserver(list);
    releaseNativeFileIconTargets(list);
    list.innerHTML=items.length?items.map(renderCard).join(''):'<div class="empty">暂无符合条件的剪切板内容。</div>';
    bindVideoThumbnails(list);
    hydrateNativeFileIcons(list);
  }
  state.clipboardRenderSnapshot={
    items,savedRecordIds,
    records:state.records,
    notes:state.notes,
    stickyNotes:state.stickyNotes,
    filtered:allItems,
    limit:state.clipboardRenderLimit,
    pinnedKey,
    batchRevision:state.clipboardBatchDelete.revision,
    minuteBucket,
  };
  list.scrollTop=previousScrollTop;
}

function compactClipboardViewForBackground(){
  const list=$('#clipboardList');
  // Retain the bounded first page across tab switches. If a long list was
  // scrolled back to the top, release excess thumbnails while off screen.
  if(!list||list.childElementCount<=initialClipboardLimit()||list.scrollTop>=220) return false;
  resetVideoThumbObserver(list);
  releaseNativeFileIconTargets(list);
  state.clipboardRenderLimit=initialClipboardLimit();
  state.clipboardRenderSnapshot=null;
  list.replaceChildren();
  list.scrollTop=0;
  return true;
}

async function deleteClipboardRecord(recordId){
  const record=state.records.find(item=>item.id===recordId);
  if(!record) return;
  const ok=await showConfirmModal({
    title:'删除剪切板记录',
    message:'确定删除这条剪切板记录吗？删除后无法恢复。',
    confirmText:'删除',
    danger:true,
  });
  if(!ok) return;
  state.records=await api.deleteRecord(recordId);
  renderClipboardFilters();
  renderClipboard();
  toast('剪切板记录已删除');
}

async function pasteCompositeIfPossible(files, text){
  return false;
}

async function copyRecordById(id){
  const rec=state.records.find(x=>x.id===id);
  if(!rec) return;
  const files=(Array.isArray(rec.files) && rec.files.length ? rec.files : [(rec.path || rec.content || '').split(/\r?\n/)[0]]).filter(Boolean);
  const recordText=copyContent(rec.content);
  const fileClipboardText=recordText && recordText!=='图片内容' && !files.some(filePath=>String(filePath)===recordText) ? recordText : '';
  if(rec.type==='image' && files.length > 1 && window.nativeAPI?.copyFileToClipboard){
    const copied=await window.nativeAPI.copyFileToClipboard(files, rec.clipboardAction === 'cut' ? 'cut' : 'copy', fileClipboardText);
    const pasted=copied && await pasteCompositeIfPossible(files, fileClipboardText);
    toast(copied ? (pasted ? '多图和文字已粘贴' : '多张图片已复制到系统剪切板') : '图片复制失败：本地缓存不存在');
    if(copied) await warnMixedFileCopy(files);
    return;
  }
  if((rec.type==='file' || (rec.type==='image' && files.length && (rec.fileBacked !== false || fileClipboardText))) && window.nativeAPI?.copyFileToClipboard){
    const action=rec.clipboardAction === 'cut' ? 'cut' : 'copy';
    const copied=await window.nativeAPI.copyFileToClipboard(files, action, fileClipboardText);
    const pasted=copied && await pasteCompositeIfPossible(files, fileClipboardText);
    toast(copied ? (pasted ? '文字和附件已粘贴' : (action==='cut' ? '文件已按剪切写入系统剪切板' : '文件已复制到系统剪切板')) : '无法复制：目标路径不存在，或当前输入框不支持文件/文件夹格式');
    if(copied) await warnMixedFileCopy(files);
    return;
  }
  if(rec.type==='image' && rec.preview && window.nativeAPI?.copyImage){
    const copied=await window.nativeAPI.copyImage(rec.preview);
    toast(copied ? '图片已复制到系统剪切板' : '图片复制失败');
    return;
  }
  const copied=await api.copyText(rec.content || '');
  if(rec.type==='file'){
    toast(copied ? '预览模式已复制文件路径，桌面版可复制真实文件' : '复制失败，请检查浏览器剪切板权限');
  }else{
    toast(copied ? '已复制到系统剪切板' : '复制失败，请检查浏览器剪切板权限');
  }
}

function isRecordSaved(recordId){
  return state.notes.some(cmd=>cmd.sourceRecordId===recordId);
}

async function ensureStickyNoteForRecord(recordId){
  const existing=stickyNoteForRecord(recordId);
  if(existing) return existing;
  const record=state.records.find(x=>x.id===recordId);
  if(!record) return null;
  const targetProjectId=state.activeStickyProject || state.stickyProjects[0]?.id || '';
  state.stickyNotes=await api.addStickyNote(stickyPayloadFromRecord(record, targetProjectId));
  state.activeStickyProject=targetProjectId;
  renderStickyProjects();
  renderStickyNotes();
  return stickyNoteForRecord(recordId) || state.stickyNotes[0] || null;
}

async function togglePinnedNote(noteId, {silent=false}={}){
  if(!noteId) return false;
  const result=await api.toggleStickyNote(noteId);
  if(result?.reason){
    if(!silent) toast(result.reason);
    return false;
  }
  if(result?.pinned) state.pinnedStickyIds.add(noteId);
  else state.pinnedStickyIds.delete(noteId);
  renderNotes();
  renderClipboard();
  if(!silent) toast(result?.pinned ? '已置顶' : '已取消置顶');
  return !!result?.pinned;
}

async function toggleRecordPin(recordId){
  const note=await ensureStickyNoteForRecord(recordId);
  if(!note) return;
  await togglePinnedNote(note.id);
}
