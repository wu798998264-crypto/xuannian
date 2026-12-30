function createBrowserFallbackAPI(){
  const key='xuannian-notes-store-v1';
  const cover='data:image/svg+xml;utf8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="150" viewBox="0 0 240 150"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#99c8ff"/><stop offset="1" stop-color="#4d73c8"/></linearGradient></defs><rect width="240" height="150" rx="18" fill="url(#g)"/><path d="M20 122 78 50l35 38 21-23 52 57H20Z" fill="#fff" fill-opacity=".38"/><path d="M116 40a16 16 0 1 0 0-.1Z" fill="#fff" fill-opacity=".55"/></svg>');
  const seed={
    records:[
      {id:'r1',type:'text',content:'玄念是一款专注于提升个人效率的工具，帮助你更好地管理信息、沉淀知识、激发灵感。',createdAt:Date.now()-3*60*1000},
      {id:'r2',type:'image',content:'',preview:cover,createdAt:Date.now()-7*60*1000},
      {id:'r3',type:'link',content:'https://www.xuannian.app',createdAt:Date.now()-14*60*1000},
      {id:'r4',type:'file',content:'产品需求文档_v2.3.pdf',sizeText:'2.4 MB',createdAt:Date.now()-18*60*1000},
      {id:'r5',type:'text',content:'用户反馈：希望增加夜间模式、批量导出功能，以及更多模板。',createdAt:Date.now()-39*60*1000},
    ],
    noteProjects:[
      {id:'cp1',name:'常用回复',description:''},
      {id:'cp2',name:'工作模板',description:''},
      {id:'cp3',name:'提示词库',description:''}
    ],
    stickyProjects:[],
    inspirationCategories:[
      {id:'icat1',name:'产品想法',description:'功能设计与体验优化'}
    ],
    notes:[
      {id:'c1',projectId:'cp1',order:1,type:'text',title:'收到，马上处理',content:'收到，我马上帮你处理。',note:'',createdAt:Date.now()-3600e3},
      {id:'c2',projectId:'cp2',order:1,type:'text',title:'日报模板',content:'今天完成了以下工作：',note:'',createdAt:Date.now()-3200e3},
      {id:'c3',projectId:'cp3',order:1,type:'text',title:'画面提示词',content:'电影感构图，自然光，高细节。',note:'',createdAt:Date.now()-2600e3},
    ],
    stickyNotes:[],
    inspirations:[
      {id:'i1',categoryId:'icat1',favorite:true,content:'把收藏做成分类化管理，左侧分类栏固定展开。',expandedContent:'与剪切板打通：收藏一条记录后直接选择分类保存。',createdAt:Date.now()-4600e3,updatedAt:Date.now()-4200e3},
      {id:'i2',categoryId:null,content:'剪切板主界面参考极简白色卡片风格。',expandedContent:'保留搜索、类型筛选、收藏录入和自动监听。',createdAt:Date.now()-3000e3,updatedAt:Date.now()-2600e3},
    ],
    settings:{theme:'light',storagePath:'浏览器本地存储',retentionDays:30,quickMenuHotkey:'Ctrl+Alt+X',screenshotHotkey:'Ctrl+Alt+D',quickStickyHotkey:'Ctrl+Alt+S',fileSearchHotkey:'Ctrl+Alt+A',stickyMirrorHotkey:'X',stickyRotateHotkey:'R',stickyOpacityHotkey:'Shift+Wheel',inspirationSendHotkey:'Ctrl+Enter',hideWindowOnScreenshot:false,alwaysOnTop:false}
  };
  const read=()=>{
    try{ return JSON.parse(localStorage.getItem(key)) || seed; }catch(e){ return seed; }
  };
  const write=(data)=>localStorage.setItem(key,JSON.stringify(data));
  return {
    async getRecords(){ return read().records; },
    async saveRecords(records){ const data=read(); data.records=records; write(data); return data.records; },
    async addRecord(record){ const data=read(); data.records.unshift({id:uid('rec'),createdAt:Date.now(),retentionDays:Number(data.settings?.retentionDays || 30),...record}); write(data); return data.records; },
    async deleteRecord(id){ const data=read(); data.records=data.records.filter(x=>x.id!==id); write(data); return data.records; },
    async copyText(text){ return writeClipboardText(text); },
    async copyFileToClipboard(filePath){ return writeClipboardText(Array.isArray(filePath)?filePath.join('\n'):String(filePath||'')); },
    async localizeAttachmentsForCopy(attachments){ return Array.isArray(attachments) ? attachments : []; },
    async openExternal(url){ window.open(String(url || ''), '_blank', 'noopener'); return true; },
    async openPath(){ return false; },
    async showItemInFolder(){ return false; },
    async showFileContextMenu(){ return false; },
    async showItemContextMenu(){ return ''; },
    async startFileDrag(){ return false; },
    setNativeTheme(){ return true; },
    async getFileThumbnail(){ return ''; },
    async getFileSearchStatus(){ return {platform:'browser',engine:'preview',status:'ready',ready:true,message:'预览数据已就绪'}; },
    async initializeFileSearch(){ return this.getFileSearchStatus(); },
    async searchFiles(query,options={}){
      const samples=[
        {path:'C:\\Users\\Public\\Documents\\项目方案.docx',name:'项目方案.docx',directory:'C:\\Users\\Public\\Documents',kind:'file',fileType:'document',size:248320,modifiedAt:Date.now()-3600e3},
        {path:'D:\\素材\\项目参考图',name:'项目参考图',directory:'D:\\素材',kind:'folder',size:null,modifiedAt:Date.now()-7200e3},
        {path:'D:\\素材\\项目参考图\\场景参考.png',name:'场景参考.png',directory:'D:\\素材\\项目参考图',kind:'file',fileType:'image',size:4831020,modifiedAt:Date.now()-86400e3},
        {path:'D:\\素材\\项目演示.mp4',name:'项目演示.mp4',directory:'D:\\素材',kind:'file',fileType:'video',size:28310200,modifiedAt:Date.now()-172800e3},
        {path:'D:\\素材\\项目配乐.flac',name:'项目配乐.flac',directory:'D:\\素材',kind:'file',fileType:'audio',size:16831020,modifiedAt:Date.now()-259200e3},
      ];
      const value=String(query||'').toLowerCase();
      const type=options.type||'all';
      const results=samples.filter(item=>(!value||item.path.toLowerCase().includes(value))&&(type==='all'||item.kind===type||item.fileType===type));
      return {platform:'browser',engine:'preview',status:'ready',ready:true,query,results,truncated:false,elapsedMs:4};
    },
    async cancelFileSearch(){ return true; },
    async resolveMediaVideoProvider(value){ return resolveMediaVideoProviderFallback(value); },
    async getMediaMusicSearchUrl(keyword){ return mediaMusicSearchUrlFallback(keyword); },
    async getMediaConfig(){ return {downloadPath:'浏览器下载目录',favoritePath:'浏览器收藏目录',downloadHistory:[]}; },
    async listLocalMedia(_options={}){ return {ok:true,downloadPath:'浏览器下载目录',favoritePath:'浏览器收藏目录',items:[],collections:{downloads:{video:[],audio:[]},favorites:{video:[],audio:[]}}}; },
    async favoriteLocalMedia(){ return {ok:false,reason:'预览环境不支持本地文件收藏'}; },
    async createMediaCollection(){ return {ok:false,reason:'预览环境不支持收藏夹操作'}; },
    async renameMediaCollection(){ return {ok:false,reason:'预览环境不支持收藏夹操作'}; },
    async deleteMediaCollection(){ return {ok:false,reason:'预览环境不支持收藏夹操作'}; },
    async openMediaCollection(){ return {ok:false,reason:'预览环境不支持打开收藏夹'}; },
    async moveLocalMedia(){ return {ok:false,reason:'预览环境不支持移动文件'}; },
    async deleteLocalMedia(){ return {ok:false,reason:'预览环境不支持删除文件'}; },
    async deleteLocalMediaBatch(){ return {ok:false,reason:'预览环境不支持批量删除文件',deletedPaths:[]}; },
    async deleteMediaDownloadHistoryItem(){ return {ok:false,reason:'预览环境不支持删除下载记录'}; },
    async deleteMediaDownloadHistoryBatch(){ return {ok:false,reason:'预览环境不支持删除下载记录'}; },
    async mediaFileAction(){ return {ok:false,reason:'请在玄念桌面版中操作本地文件'}; },
    async clearMediaDownloadHistory(){ return {ok:true,cleared:0}; },
    async cancelMediaDownloadTask(){ return {ok:true}; },
    async setMediaDownloadTaskPaused(_taskId,paused=true){ return {ok:true,paused:!!paused}; },
    async openMediaPortal(url){ return this.openExternal(url); },
    async resetMediaPortal(){ return {ok:true,requestId:Date.now()}; },
    async getBilibiliSessionStatus(){ return {authenticated:false,sessionFingerprint:''}; },
    async downloadParsedMediaVideo(){ return {ok:false,reason:'预览环境不支持媒体下载'}; },
    async resumeMediaPortalAfterVerification(){ return {ok:false}; },
    async downloadMediaMusicResult(){ return false; },
    async previewMediaMusicResult(){ return false; },
    async downloadMediaMusicLyrics(){ return {ok:false,reason:'浏览器预览版不支持歌词下载'}; },
    setMediaBrowserBounds(){ return false; },
    async getMediaBrowserState(){ return {ready:false,loading:false,url:'',title:'',canGoBack:false,canGoForward:false}; },
    async mediaBrowserAction(){ return false; },
    async selectMediaFolder(){ return ''; },
    async getNoteProjects(){ return read().noteProjects; },
    async addNoteProject(project){ const data=read(); const item={id:uid('cp'),...project}; data.noteProjects.push(item); write(data); return item; },
    async updateNoteProject(id, patch){ const data=read(); data.noteProjects=data.noteProjects.map(x=>x.id===id?{...x,...patch}:x); write(data); return data.noteProjects; },
    async deleteNoteProject(id){ const data=read(); const remaining=data.noteProjects.filter(x=>x.id!==id); if(!remaining.length) return data.noteProjects; data.noteProjects=remaining; data.notes=data.notes.map(x=>x.projectId===id?{...x,projectId:remaining[0].id}:x); write(data); return data.noteProjects; },
    async getNotes(){ return read().notes; },
    async saveNotes(notes){ const data=read(); data.notes=notes; write(data); return data.notes; },
    async addNote(note){ const data=read(); const nextOrder=Math.max(0,...data.notes.filter(x=>x.projectId===note.projectId).map(x=>Number(x.order||0)))+1; const item={id:uid('note'),createdAt:Date.now(),order:nextOrder,...note}; data.notes.unshift(item); write(data); return data.notes; },
    async reorderNotes(projectId, orderedIds){ const data=read(); data.notes=applyNoteOrder(data.notes,projectId,orderedIds); write(data); return data.notes; },
    async updateNote(id, patch){ const data=read(); data.notes=data.notes.map(x=>x.id===id?{...x,...patch}:x); write(data); return data.notes; },
    async deleteNote(id){
      const data=read(), current=data.notes.find(item=>item.id===id);
      if(current){
        (data.records??=[]).unshift(recordFromNoteBackup(current,data.settings,uid('rec')));
        data.notes=data.notes.filter(item=>item.id!==id);
        write(data);
      }
      return data.notes;
    },
    async getStickyNotes(){ return read().stickyNotes || []; },
    async saveStickyNotes(stickyNotes){ const data=read(); data.stickyNotes=Array.isArray(stickyNotes)?stickyNotes:(data.stickyNotes||[]); write(data); return data.stickyNotes; },
    async addStickyNote(note){ const data=read(); data.stickyNotes=data.stickyNotes||[]; const projectId=note.projectId||''; const nextOrder=Math.max(0,...data.stickyNotes.filter(x=>x.projectId===projectId).map(x=>Number(x.order||0)))+1; data.stickyNotes.unshift({id:uid('sticky'),createdAt:Date.now(),updatedAt:Date.now(),projectId,order:nextOrder,...note}); write(data); return data.stickyNotes; },
    async updateStickyNote(id, patch){ const data=read(); const current=(data.stickyNotes||[]).find(x=>x.id===id); const moved=patch.projectId&&current&&patch.projectId!==current.projectId; const nextOrder=moved?Math.max(0,...(data.stickyNotes||[]).filter(x=>x.projectId===patch.projectId).map(x=>Number(x.order||0)))+1:null; data.stickyNotes=(data.stickyNotes||[]).map(x=>x.id===id?{...x,...patch,...(nextOrder?{order:nextOrder}:{}),updatedAt:Date.now()}:x); write(data); return data.stickyNotes; },
    async deleteStickyNote(id){ const data=read(); data.stickyNotes=(data.stickyNotes||[]).filter(x=>x.id!==id); write(data); return data.stickyNotes; },
    async getStickyProjects(){ const data=read(); data.stickyProjects=data.stickyProjects||[]; write(data); return data.stickyProjects; },
    async addStickyProject(project){ const data=read(); data.stickyProjects=data.stickyProjects||[]; const item={id:uid('sp'),...project}; data.stickyProjects.push(item); write(data); return item; },
    async updateStickyProject(id, patch){ const data=read(); data.stickyProjects=(data.stickyProjects||[]).map(x=>x.id===id?{...x,...patch}:x); write(data); return data.stickyProjects; },
    async deleteStickyProject(id){ const data=read(); const remaining=(data.stickyProjects||[]).filter(x=>x.id!==id); if(!remaining.length) return data.stickyProjects||[]; data.stickyProjects=remaining; data.stickyNotes=(data.stickyNotes||[]).map(x=>x.projectId===id?{...x,projectId:remaining[0].id}:x); write(data); return data.stickyProjects; },
    async reorderStickyNotes(projectId, orderedIds){ const data=read(); const orderMap=new Map(orderedIds.map((id,index)=>[id,index+1])); data.stickyNotes=(data.stickyNotes||[]).map(x=>x.projectId===projectId&&orderMap.has(x.id)?{...x,order:orderMap.get(x.id),updatedAt:Date.now()}:x); write(data); return data.stickyNotes; },
    async getPinnedStickyIds(){ return []; },
    async toggleStickyNote(){ return {pinned:false}; },
    async openStickyNote(){ return {ok:false}; },
    async createStickyNoteWindow(){ return {ok:false}; },
    async closeAllStickyNotes(){ return {closed:0}; },
    async getInspirations(){ return read().inspirations; },
    async saveInspirations(inspirations){ const data=read(); data.inspirations=inspirations; write(data); return data.inspirations; },
    async getInspirationCategories(){ return read().inspirationCategories || []; },
    async addInspirationCategory(category){ const data=read(); const item={id:uid('icat'),...category}; data.inspirationCategories=data.inspirationCategories || []; data.inspirationCategories.push(item); write(data); return item; },
    async updateInspirationCategory(id, patch){ const data=read(); data.inspirationCategories=(data.inspirationCategories||[]).map(x=>x.id===id?{...x,...patch}:x); write(data); return data.inspirationCategories; },
    async deleteInspirationCategory(id){ const data=read(); data.inspirationCategories=(data.inspirationCategories||[]).filter(x=>x.id!==id); data.inspirations=data.inspirations.map(x=>x.categoryId===id?{...x,categoryId:null,favorite:false,updatedAt:Date.now()}:x); write(data); return data.inspirationCategories; },
    async addInspiration(content, attachments=[], categoryId=null){ const data=read(); data.inspirations.push({id:uid('idea'),categoryId:categoryId || null,content,attachments,expandedContent:'',favorite:!!categoryId,createdAt:Date.now(),updatedAt:Date.now()}); write(data); return data.inspirations; },
    async updateInspiration(id,content,expandedContent,attachments){ const data=read(); data.inspirations=data.inspirations.map(x=>x.id===id?{...x,content,expandedContent,...(Array.isArray(attachments)?{attachments}:{}),updatedAt:Date.now()}:x); write(data); return data.inspirations; },
    async toggleInspirationFavorite(id){ const data=read(); data.inspirations=data.inspirations.map(x=>x.id===id?{...x,favorite:!x.favorite,updatedAt:Date.now()}:x); write(data); return data.inspirations; },
    async moveInspiration(id,categoryId){ const data=read(); data.inspirations=data.inspirations.map(x=>x.id===id?{...x,categoryId:categoryId || null,favorite:!!categoryId,updatedAt:Date.now()}:x); write(data); return data.inspirations; },
    async reorderInspirations(orderedIds){ const data=read(); const orderMap=new Map(orderedIds.map((id,index)=>[id,index])); data.inspirations=[...data.inspirations].sort((a,b)=>(orderMap.has(a.id)?orderMap.get(a.id):9999)-(orderMap.has(b.id)?orderMap.get(b.id):9999)); write(data); return data.inspirations; },
    async deleteInspiration(id){ const data=read(); data.inspirations=data.inspirations.filter(x=>x.id!==id); write(data); return data.inspirations; },
    async getSettings(){ return read().settings; },
    async saveSettings(settings){ const data=read(); data.settings={...data.settings,...settings}; write(data); return data.settings; },
    async getUpdateState(){ return {status:'current',revision:0,currentVersion:'9.4.2',version:'',percent:0,message:'浏览器预览版不检查更新',portable:false,manualInstall:false,platform:'browser',supported:false,repositoryUrl:'https://github.com/wu798998264-crypto/xuannian'}; },
    async checkForUpdates(){ return this.getUpdateState(); },
    async downloadUpdate(){ return this.getUpdateState(); },
    async installUpdate(){ return false; },
    async setAlwaysOnTop(enabled){ const data=read(); data.settings.alwaysOnTop=!!enabled; write(data); return data.settings.alwaysOnTop; },
    async readSystemClipboard(){
      if(navigator.clipboard?.readText){
        return await navigator.clipboard.readText();
      }
      return '';
    }
  };
}

async function writeClipboardText(text){
  const value=String(text || '');
  if(!value) return false;
  if(navigator.clipboard?.writeText){
    try{
      await navigator.clipboard.writeText(value);
      return true;
    }catch(err){}
  }
  const textarea=document.createElement('textarea');
  textarea.value=value;
  textarea.setAttribute('readonly','');
  textarea.style.position='fixed';
  textarea.style.left='-9999px';
  textarea.style.top='0';
  textarea.style.opacity='0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  let copied=false;
  try{
    copied=document.execCommand('copy');
  }catch(err){
    copied=false;
  }finally{
    document.body.removeChild(textarea);
  }
  return copied;
}
