function renderRecords(append=false,changedRecords=null){
  const list=$('#recordList');
  if(!append&&list.scrollTop<150) recordLimit=RECORD_BATCH;
  $$('.filter').forEach(btn=>btn.classList.toggle('active', btn.dataset.filter===state.clipType));
  const match=quickRecordSearch(state.quickSearch);
  const items=[];
  const from=append?list.querySelectorAll('[data-record]').length:0;
  for(const item of state.records){
    if(state.clipType!=='all'&&item.type!==state.clipType) continue;
    if(!match(item)) continue;
    items.push(item);
    if(items.length>recordLimit) break;
  }
  list.dataset.more=String(items.length>recordLimit);
  const pinnedRecordIds=new Set((state.stickyNotes||[])
    .filter(item=>item.sourceRecordId&&state.pinnedIds.has(item.id))
    .map(item=>item.sourceRecordId));
  const renderItem=item=>{
    const type=recordType(item);
    const mediaText=item.type==='image' && item.content && item.content!=='图片内容' ? `<div class="text">${escapeHtml(shortPreview(item.content))}</div>` : '';
    const pinned=pinnedRecordIds.has(item.id);
    return `
    <div class="item" data-record="${escapeHtml(item.id)}">
      <div class="bar ${type}"></div>
      <div class="item-main"><div class="item-head"><div class="title">${recordLabels[type]}</div></div>${['image','file'].includes(item.type) ? `${renderRecordThumbs(item)}${mediaText}` : renderColorAwareText(shortPreview(item.content))}<div class="time">${nowText(item.createdAt)}</div></div>
      <div class="item-actions"><button class="icon-btn ${pinned?'active':''}" data-pin-record="${escapeHtml(item.id)}" title="${pinned?'取消置顶':'置顶为便签'}">${iconSvg(pinned?'pinOff':'pin')}</button><button class="icon-btn" data-favorite-record="${escapeHtml(item.id)}" title="收藏">${iconSvg('bookmark')}</button></div>
    </div>`;
  };
  const rows=items.slice(from,recordLimit);
  if(append){
    list.insertAdjacentHTML('beforeend',rows.map(renderItem).join(''));
  }else if(rows.length&&Array.isArray(changedRecords)&&list.firstElementChild?.hasAttribute('data-record')){
    // Retain rows and decoded thumbnails when a long list is already scrolled.
    const keep=new Set(rows.map(row=>String(row.id)));
    for(const record of changedRecords) keep.delete(String(record.id));
    const existing=new Map();
    for(const node of Array.from(list.children)){
      if(keep.has(node.dataset.record)) existing.set(node.dataset.record,node);
      else{ releaseVideoThumbnailResources(node); node.remove(); }
    }
    let cursor=list.firstElementChild;
    for(const item of rows){
      const node=existing.get(String(item.id));
      if(node&&node===cursor) cursor=cursor.nextElementSibling;
      else if(node) list.insertBefore(node,cursor);
      else if(cursor) cursor.insertAdjacentHTML('beforebegin',renderItem(item));
      else list.insertAdjacentHTML('beforeend',renderItem(item));
    }
  }else{
    resetVideoThumbObserver(list);
    list.innerHTML=rows.length?rows.map(renderItem).join(''):`<div class="empty">${normalizedSearch()?'没有匹配的剪切板记录':'暂无剪切板记录'}</div>`;
  }
  bindVideoThumbnails(list);
  renderedClipboard={records:state.records,sticky:state.stickyNotes,type:state.clipType,
    query:state.quickSearch,minute:Math.floor(Date.now()/60000)};
}
function bindRecordList(){
  const list=$('#recordList');
  list.addEventListener('scroll',()=>{
    if(state.tab!=='clipboard'||list.dataset.more!=='true'||list.scrollTop+list.clientHeight<list.scrollHeight-380) return;
    recordLimit+=RECORD_BATCH;
    renderRecords(true);
  },{passive:true});
  list.onclick=(event)=>{
    const pin=event.target.closest('[data-pin-record]');
    if(pin){ event.stopPropagation(); toggleRecordPin(pin.dataset.pinRecord); return; }
    const fav=event.target.closest('[data-favorite-record]');
    if(fav){ event.stopPropagation(); favoriteRecord(fav.dataset.favoriteRecord); return; }
    const card=event.target.closest('[data-record]');
    if(card) copyRecord(state.records.find(x=>x.id===card.dataset.record));
  };
  $('#recordList').oncontextmenu=async(event)=>{
    const card=event.target.closest('[data-record]');
    if(!card) return;
    const item=state.records.find(x=>x.id===card.dataset.record);
    const targetPath=event.target.closest('[data-attachment-path]')?.dataset.attachmentPath
      || (Array.isArray(item?.files)?item.files.find(Boolean):'');
    event.preventDefault();
    const action=await api.showItemContextMenu?.('clipboard',{
      pinned:isRecordPinned(item?.id),
      saved:state.notes.some(note=>note.sourceRecordId===item?.id),
      hasFile:!!targetPath,
    });
    if(action==='pin') await toggleRecordPin(item?.id);
    else if(action==='favorite') favoriteRecord(item?.id);
    else if(action==='delete'){
      if(!await showQuickConfirm('删除剪切板记录','确定删除这条剪切板记录吗？')) return;
      state.records=await api.deleteRecord(item?.id);
      renderRecords();
    }else if(action==='open'&&targetPath) await api.openPath?.(targetPath);
    else if(action==='reveal'&&targetPath) await api.showItemInFolder?.(targetPath);
  };
}
