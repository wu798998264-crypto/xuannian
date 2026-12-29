bindHoverPreview({ quick:true });
bindWindowGesture($('#quickDragStrip'),{
  begin:api.beginQuickWindowMove, update:api.updateQuickWindowMove, end:api.endQuickWindowMove,
});
$$('.tab').forEach(btn=>{
  const select=()=>{ if(state.tab!==btn.dataset.tab) switchTab(btn.dataset.tab); };
  // On a nonactivating Mac panel, a press can be delivered without the
  // matching click. The click handler also covers keyboard activation.
  if(api.platform==='darwin') btn.addEventListener('pointerdown',event=>{
    if(event.button===0 && event.isPrimary) select();
  });
  btn.addEventListener('click',select);
  $('#'+btn.getAttribute('aria-controls')).setAttribute('role','tabpanel');
  $('#'+btn.getAttribute('aria-controls')).setAttribute('aria-labelledby',btn.id);
});
if(state.tab==='notes') switchTab(state.tab);
bindFavoriteRowDrag($('#noteList'),{
  rowHeight:QUICK_NOTE_ROW_HEIGHT, rowGap:10, rowAttribute:'data-note',
  items:filteredQuickNotes, project:()=>state.projectId,
  onStart:id=>{ state.draggedNoteId=id; },
  onEnd:()=>{ state.draggedNoteId=null; },
  onDrop:(id,projectId,slot)=>reorderFavoriteRow(id,projectId,slot,{items:filteredQuickNotes(),state,api,render:renderNotes,toast}),
});
$('#noteList').addEventListener('scroll', ()=>{
  if(state.renderFrame) cancelAnimationFrame(state.renderFrame);
  state.renderFrame=requestAnimationFrame(()=>{
    state.renderFrame=null;
    const last=Math.max(0,filteredQuickNotes().length-QUICK_NOTE_WINDOW_SIZE);
    const start=Math.min(last,Math.max(0,Math.floor($('#noteList').scrollTop/QUICK_NOTE_ROW_HEIGHT)-QUICK_NOTE_OVERSCAN));
    if(start!==state.noteVirtualStart && (start===0 || start===last || Math.abs(start-state.noteVirtualStart)>=QUICK_NOTE_OVERSCAN)) renderNotes();
  });
});
$('#quickSearchInput').addEventListener('input', event=>{
  state.quickSearch=event.target.value;
  if(state.tab==='clipboard') $('#recordList').scrollTop=0;
  if(state.tab==='notes'){
    $('#noteList').scrollTop=0;
    state.noteVirtualStart=-1;
  }
  if(state.renderFrame) cancelAnimationFrame(state.renderFrame);
  state.renderFrame=requestAnimationFrame(()=>{
    state.renderFrame=null;
    renderActiveTab();
  });
});
$('#picker').addEventListener('click', event=>{ if(event.target.id==='picker') $('#picker').classList.remove('show'); });
$('#recordFilters').onclick=(event)=>{
  const btn=event.target.closest('[data-filter]');
  if(!btn) return;
  state.clipType=btn.dataset.filter;
  $('#recordList').scrollTop=0;
  renderRecords();
};
document.addEventListener('keydown', e=>{
  if(e.isComposing || e.defaultPrevented) return;
  const arrows=e.target.closest?.('[role="tab"]') && ['ArrowLeft','ArrowRight'].includes(e.key);
  if((arrows || (e.ctrlKey && e.key==='Tab')) && !$('.picker.show')){
    e.preventDefault();
    switchTab(state.tab==='clipboard'?'notes':'clipboard');
    if(arrows) $('.tab.active').focus();
    return;
  }
  if(e.key!=='Escape') return;
  api.hideQuickPanel?.();
});
api.onClipboardRecords?.((records)=>{
  state.records=Array.isArray(records) ? records : [];
  if(state.tab==='clipboard') renderRecords();
});
api.onQuickRecords?.(applyQuickRecords);
api.onQuickRefresh?.(loadData);
api.onSettingsChanged?.(applySettings);
api.onStickyPinState?.((ids)=>{
  const next=new Set(Array.isArray(ids) ? ids : []);
  if(next.size===state.pinnedIds.size&&[...next].every(id=>state.pinnedIds.has(id))) return;
  state.pinnedIds=next;
  const mapped=new Set(state.stickyNotes.filter(item=>next.has(item.id)).map(item=>item.sourceRecordId));
  for(const btn of $$('#recordList [data-pin-record],#noteList [data-pin-note]')){
    const pinned=btn.dataset.pinNote?next.has(btn.dataset.pinNote):mapped.has(btn.dataset.pinRecord);
    if(pinned===btn.classList.contains('active')) continue;
    btn.classList.toggle('active',pinned);
    btn.title=pinned?'取消置顶':(btn.dataset.pinNote?'置顶':'置顶为便签');
    btn.innerHTML=iconSvg(pinned?'pinOff':'pin');
  }
});
api.onQuickHotkey?.((parts)=>{ state.hotkeyParts = (parts || []).map(part=>part.length===1 ? part.toUpperCase() : part); });
window.XuanNianWheelScroll?.bind({
  fallbackSelectors:[
    '.picker.show .picker-list',
    '.pane.active .list',
    '.pane.active .projects',
  ],
});
bindRecordList();
loadData();
