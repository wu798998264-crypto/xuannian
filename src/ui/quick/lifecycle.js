function applyQuickRecords(packet){
  if(packet?.version<=recordVersion) return;
  // Apply updates that cross a snapshot in sequence, before painting once.
  if(pendingRecordPackets){
    pendingRecordPackets.push(packet);
    return;
  }
  const next=window.XuanNianQuickRecords.merge(state.records,recordVersion,packet);
  if(!next){
    loadData(true);
    return;
  }
  recordVersion=packet.version;
  state.records=next;
  if(state.tab==='clipboard') renderRecords(false,packet.changed);
}
async function loadData(reset=false){
  const generation=++quickLoadGeneration;
  pendingRecordPackets=[];
  try{
    const firstPage=generation===1&&state.tab==='clipboard'?RECORD_BATCH:0;
    const snapshot=await api.getQuickSnapshot?.(reset?0:recordVersion,firstPage,reset?0:noteVersion);
    if(generation!==quickLoadGeneration) return;
    if(snapshot){
      state.projects=snapshot.noteProjects||[];
      state.stickyNotes=snapshot.stickyNotes||[];
      state.stickyProjects=snapshot.stickyProjects||[];
      state.pinnedIds=new Set(snapshot.pinnedIds||[]);
      applySettings(snapshot.settings||{});
      if(snapshot.initialRecords){
        state.records=snapshot.initialRecords;
        if(state.tab==='clipboard') renderRecords();
        // Full text is already present for the visible rows. Read the
        // remaining rows immediately, preserving any typed search query.
        return loadData(true);
      }
      let records=window.XuanNianQuickRecords.merge(state.records,recordVersion,snapshot.records);
      let version=snapshot.records.version;
      for(const packet of pendingRecordPackets){
        if(!records||packet.version<=version) continue;
        records=window.XuanNianQuickRecords.merge(records,version,packet);
        version=packet.version;
      }
      const notes=snapshot.notePacket
        ? window.XuanNianQuickRecords.merge(state.notes,noteVersion,snapshot.notePacket)
        : (snapshot.notes||[]);
      if(!records||!notes){
        if(!reset) return loadData(true);
        throw new Error('快捷面板数据同步失败');
      }
      recordVersion=version;
      state.records=records;
      if(snapshot.notePacket) noteVersion=snapshot.notePacket.version;
      state.notes=notes;
    }else{
      const [records,projects,notes,stickyProjects,stickyNotes,settings,pinnedIds]=await Promise.all([
        api.getRecords?.(),api.getNoteProjects?.(),api.getNotes?.(),api.getStickyProjects?.(),
        api.getStickyNotes?.(),api.getSettings?.(),api.getPinnedStickyIds?.()
      ]);
      if(generation!==quickLoadGeneration) return;
      Object.assign(state,{records:records||[],projects:projects||[],notes:notes||[],stickyProjects:stickyProjects||[],stickyNotes:stickyNotes||[],pinnedIds:new Set(pinnedIds||[])});
      applySettings(settings||{});
    }
    state.projectId=state.projects.some(item=>item.id===state.projectId)?state.projectId:(state.projects[0]?.id||null);
    switchTab(state.tab||'clipboard');
    quickNoteSearch.prepare(()=>state.notes);
  }finally{
    if(generation===quickLoadGeneration) pendingRecordPackets=null;
  }
}
