const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const api = window.nativeAPI || {};
let savedQuickTab;
try{ savedQuickTab=localStorage.getItem('xuannian.quick.tab'); }catch{}
const tabSearch={clipboard:'',notes:''};
const state = { records: [], projects: [], notes: [], stickyProjects: [], stickyNotes: [], pinnedIds: new Set(), projectId: null, draggedNoteId: null, tab: savedQuickTab==='notes'?'notes':'clipboard', clipType: 'all', quickSearch: '', hotkeyParts: [], settings: {}, videoThumbObserver: null, noteVirtualStart: -1, renderFrame: null, noteFilterCache: null };
const QUICK_NOTE_ROW_HEIGHT=152;
const QUICK_NOTE_WINDOW_SIZE=20;
const RECORD_BATCH=12;
let recordLimit=RECORD_BATCH;
let recordVersion=0;
let noteVersion=0;
let quickLoadGeneration=0;
let pendingRecordPackets=null;
// Both panes stay mounted. Reuse a pane only if its data, selection and
// query still match the last completed render (including an IME commit).
let renderedClipboard=null,renderedNotes=null;
function shortPreview(text){
  const value=String(text||'');
  return value.length>384 ? value.slice(0,384)+'…' : value;
}
const QUICK_NOTE_OVERSCAN=5;
function renderColorAwareText(text=''){
  const color=colorCodeFromText(text);
  const label=escapeHtml(text);
  if(!color) return `<div class="text">${label}</div>`;
  return `<div class="text color-code-row"><span class="color-swatch" aria-hidden="true"><span class="color-swatch-fill" style="background:${color}"></span></span><span class="color-code-text">${label}</span></div>`;
}
function nowText(ts){ const d=new Date(ts||Date.now()); return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; }
function toast(message){
  const el=$('#quickToast');
  if(!el) return;
  el.textContent=message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer=setTimeout(()=>el.classList.remove('show'),1100);
}
function switchTab(tab){
  if(!['clipboard','notes'].includes(tab)) tab='clipboard';
  const changed=tab!==state.tab;
  if(changed){
    tabSearch[state.tab]=state.quickSearch;
    state.quickSearch=tabSearch[tab];
    $('#quickSearchInput').value=state.quickSearch;
  }
  state.tab=tab;
  $$('.tab').forEach(btn=>{
    const active=btn.dataset.tab===tab;
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-selected',String(active));
    btn.tabIndex=active?0:-1;
  });
  $('#clipboardPane').classList.toggle('active', tab==='clipboard');
  $('#notesPane').classList.toggle('active', tab==='notes');
  const search=$('#quickSearchInput');
  if(search) search.placeholder=tab==='clipboard' ? '搜索剪切板' : '搜索收藏';
  const pane=tab==='clipboard'?renderedClipboard:renderedNotes;
  const reusable=changed&&pane&&pane.query===state.quickSearch&&pane.records===state.records
    &&(tab==='clipboard'
      ? pane.type===state.clipType&&pane.sticky===state.stickyNotes&&pane.minute===Math.floor(Date.now()/60000)
      : pane.notes===state.notes&&pane.projects===state.projects&&pane.project===state.projectId&&!state.draggedNoteId);
  if(!reusable) renderActiveTab();
  if(changed){
    try{ localStorage.setItem('xuannian.quick.tab',tab); }catch{}
  }
}
function renderActiveTab(){
  if(state.tab==='clipboard'){
    renderRecords();
  }else if(state.tab==='notes'){
    renderProjects();
    renderNotes();
  }
}
function iconSvg(name){
  const map={
    star:'<svg viewBox="0 0 24 24"><path d="m12 3 2.7 5.46 6.03.88-4.36 4.24 1.03 5.98L12 16.7l-5.4 2.86 1.03-5.98L3.27 9.34l6.03-.88L12 3Z"></path></svg>',
    bookmark:'<svg viewBox="0 0 24 24"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-3.5L6 20V5a1 1 0 0 1 1-1Z"></path></svg>',
    edit:'<svg viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>',
    pin:'<svg viewBox="0 0 24 24"><path d="M9 4h6"></path><path d="M10 4l1 6-4 4v2h10v-2l-4-4 1-6"></path><path d="M12 16v5"></path></svg>',
    pinOff:'<svg viewBox="0 0 24 24"><path d="m3 3 18 18"></path><path d="M9 4h6"></path><path d="M10 4l1 6-2.2 2.2"></path><path d="M14.6 14.6H17v-2l-4-4 1-4"></path><path d="M12 16v5"></path></svg>'
  };
  return map[name] || '';
}
