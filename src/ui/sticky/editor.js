let restorePending=true, sentAttachments=null;
function rememberEdit(){
  const input=$('#textInput');
  const draft={id:state.id,source:state.source,text:state.text,projectId:state.projectId,
    temporary:!state.edit&&state.temporarySaved,start:input?.selectionStart,end:input?.selectionEnd};
  if(sentAttachments!==state.attachments){
    draft.attachments=state.attachments;
    sentAttachments=state.attachments;
  }
  api.rememberStickyEdit?.(draft);
  restorePending=false;
}
function clearEdit(){
  api.rememberStickyEdit?.(null);
  sentAttachments=null;
  restorePending=false;
}
function restoreEdit(draft){
  if(!restorePending) return false;
  restorePending=false;
  if(!draft || draft.id!==state.id || draft.source!==state.source) return false;
  if(!state.editBaseline) markEditBaseline();
  state.text=draft.text;
  state.attachments=draft.attachments;
  state.projectId=draft.projectId;
  state.edit=!draft.temporary;
  if(draft.temporary){
    state.temporarySaved=true;
    state.note={id:'',temporary:true,content:draft.text,attachments:draft.attachments,projectId:draft.projectId};
  }
  render();
  const input=$('#textInput');
  if(input){
    input.focus({preventScroll:true});
    input.setSelectionRange(draft.start||0,draft.end||0);
    toast('已恢复本次编辑，请记得保存');
  }
  return true;
}

let draftRequest=0;
async function loadDraft(){
  const request=++draftRequest;
  if(!state.temporarySaved&&!$('#textInput')){
    state.projectId=TEMP_STICKY_PROJECT_ID;
    markEditBaseline();
    render();
    $('#textInput')?.focus({preventScroll:true});
  }
  // Do not rebuild a live editor when categories arrive: that would drop
  // the caret, selection, undo history and any composition in progress.
  const context=await api.getStickyDraftContext();
  if(request!==draftRequest||state.id||state.source!=='sticky') return;
  applySettings(context?.settings||{});
  state.projects=context?.projects||[];
  restoreEdit(context?.draft);
  if(state.projectId!==TEMP_STICKY_PROJECT_ID&&!state.projects.some(p=>p.id===state.projectId)){
    state.projectId=TEMP_STICKY_PROJECT_ID;
  }
  const select=$('#stickyProjectSelect');
  if(select) select.innerHTML=projectOptions(state.projectId);
}
let noteRequest=0;
async function loadData(){
  const request=++noteRequest;
  const quickNewSticky=state.source==='sticky' && !state.id;
  if(quickNewSticky&&api.getStickyDraftContext) return loadDraft();
  const useFavoriteData=quickNewSticky || state.source!=='sticky';
  const context=await api.getStickyNoteContext?.(state.id,state.source);
  const [notes,projects,settings]=context
    ? [context.note?[context.note]:[],context.projects,context.settings]
    : await Promise.all([
      useFavoriteData ? (api.getNotes?.() || []) : (api.getStickyNotes?.() || []),
      useFavoriteData ? (api.getNoteProjects?.() || []) : (api.getStickyProjects?.() || []),
      api.getSettings(),
    ]);
  if(request!==noteRequest||state.saving) return;
  state.notes=notes;
  state.projects=projects;
  applySettings(settings||{});
  if(state.temporarySaved&&!state.id){
    render();
    return;
  }
  state.note=state.id?state.notes.find(item=>item.id===state.id):null;
  if(state.edit && state.editBaseline && $('#textInput')) return;
  const defaultProjectId=state.source==='sticky' && !state.id ? TEMP_STICKY_PROJECT_ID : (state.projects[0]?.id || '');
  state.projectId=state.note?.projectId || state.projectId || defaultProjectId;
  if(!state.note&&!state.edit) state.edit=true;
  if(state.note&&(!state.edit||!state.editBaseline)){state.text=state.note.content||'';state.attachments=[...(state.note.attachments||[])];state.projectId=state.note.projectId||state.projectId;}
  if(restoreEdit(context?.draft)) return;
  if(state.edit&&!state.editBaseline) markEditBaseline();
  render();
}
function applySettings(settings={}){
  state.settings={...(state.settings||{}),...(settings||{})};
  const systemDark=typeof matchMedia==='function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const actual=state.settings.theme==='system' ? (systemDark?'dark':'light') : (state.settings.theme||'light');
  document.body.classList.toggle('dark',actual==='dark');
}
async function saveNote(){
  if(state.saving || attachmentReadPending(state.attachments)) return;
  const content=copyContent($('#textInput')?.value);
  if(!content&&!state.attachments.length) return;
  const firstAttachment=state.attachments[0];
  const title=content ? content.slice(0,18) : (firstAttachment?.name || '图片便签');
  const offerCollectAfterSave=shouldOfferCollectAfterSave();
  const sourceRecordId=state.note?.sourceRecordId || '';
  const isTemporarySticky=state.source==='sticky' && !state.id && state.projectId===TEMP_STICKY_PROJECT_ID;
  const payload={projectId:isTemporarySticky?'':(state.projectId||state.projects[0]?.id||''),type:'text',title,content,note:'',attachments:[...state.attachments]};
  state.saving=true;
  const controls=$$('#editor textarea,#editor button,#actions button,#projectSlot select');
  for(const el of controls) el.disabled=true;
  try{
    const backupResult=!state.id && api.backupStickyToClipboard
      ? await api.backupStickyToClipboard(payload).catch(()=>({ok:false}))
      : {ok:true};
    if(isTemporarySticky){
      state.note={...payload,id:'',temporary:true,createdAt:Date.now(),updatedAt:Date.now(),projectId:TEMP_STICKY_PROJECT_ID};
      state.temporarySaved=true;
      state.text=content;
      state.attachments=[...payload.attachments];
      state.projectId=TEMP_STICKY_PROJECT_ID;
      state.edit=false;
      rememberEdit();
      state.fitApplied=false;
      await api.focusStickyWindow?.();
      render();
      toast(backupResult?.ok===false?'临时便签已保存，剪切板备份失败':'临时便签已保存，已录入剪切板');
      return;
    }
    const saveAsCollection=state.source!=='sticky' || (!state.id && !isTemporarySticky);
    const source=saveAsCollection?'note':'sticky';
    if(api.saveStickyEditor){
      state.note=await api.saveStickyEditor(source,state.id,payload);
      state.notes=[state.note];
    }else{
      if(saveAsCollection) state.notes=state.id?await api.updateNote(state.id,payload):await api.addNote(payload);
      else state.notes=state.id?await api.updateStickyNote(state.id,payload):await api.addStickyNote(payload);
      state.note=state.id?state.notes.find(item=>item.id===state.id):state.notes[0];
    }
    clearEdit();
    state.source=source;
    state.id=state.note?.id||state.id;
    state.text=state.note?.content||'';
    state.attachments=[...(state.note?.attachments||[])];
    state.projectId=state.note?.projectId||payload.projectId||state.projectId;
    await api.registerSavedStickyNote?.(state.id);
    if(state.id) rememberStickyAddress(state.id,state.source);
    state.edit=false;
    state.fitApplied=false;
    await api.focusStickyWindow?.();
    render();
    if(offerCollectAfterSave){
      const collected=await showCollectAfterSave(state.note,{...payload,sourceRecordId});
      toast(collected?'便签已保存并收藏':'便签已保存');
    }else if(backupResult?.ok===false) toast('便签已保存，剪切板备份失败');
  }catch{
    toast('保存失败，请重试');
  }finally{
    state.saving=false;
    for(const el of controls) if(el.isConnected) el.disabled=false;
  }
}
async function pickFiles(){
  if(api.pickInspirationFiles){
    return receiveEditorAttachments(()=>api.pickInspirationFiles());
  }
  $('#fileInput').click();
}
