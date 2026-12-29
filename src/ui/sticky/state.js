const api=window.nativeAPI;
const macKeys=api?.platform==='darwin' ? window.XuanNianMacHotkeys : null;
const params=new URLSearchParams(location.search);

const FREE_GRID_DEFAULT_HEIGHT=360;
const TEMP_STICKY_PROJECT_ID='__temporary_sticky__';
const NEW_STICKY_PROJECT_ID='__new_sticky_project__';
const state={id:params.get('id')||'',source:params.get('source')==='sticky'?'sticky':'note',edit:params.get('edit')==='1'||!params.get('id'),notes:[],note:null,projects:[],projectId:'',attachments:[],text:'',fitApplied:false,editBaseline:'',saving:false,mirror:false,rotation:0,opacity:1,hoveringMedia:false,settings:{},verticalExpanded:false,temporarySaved:false};
let lastFocusAt=0;
let controlsHideTimer=0;
let opacityHideTimer=0;
let controlsWatchTimer=0;
const $=s=>document.querySelector(s);
const $$=s=>Array.from(document.querySelectorAll(s));
function icon(name){
  const map={
    edit:'<svg viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"></path></svg>',
    back:'<svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"></path><path d="M9 12h10"></path></svg>',
    close:'<svg viewBox="0 0 24 24"><path d="M6 6l12 12"></path><path d="M18 6 6 18"></path></svg>',
    pinOff:'<svg viewBox="0 0 24 24"><path d="m3 3 18 18"></path><path d="M9 4h6"></path><path d="M10 4l1 6-2.2 2.2"></path><path d="M14.6 14.6H17v-2l-4-4 1-4"></path><path d="M12 16v5"></path></svg>',
    mirror:'<svg viewBox="0 0 24 24"><path d="M12 4v16"></path><path d="M4 7h5v10H4Z"></path><path d="M20 7h-5v10h5Z"></path></svg>',
    rotate:'<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7"></path><path d="M21 4v8h-8"></path></svg>',
    opacity:'<svg viewBox="0 0 24 24"><path d="M12 3s7 7.1 7 12a7 7 0 0 1-14 0c0-4.9 7-12 7-12Z"></path></svg>',
    expandY:'<svg viewBox="0 0 24 24"><path d="M12 3v18"></path><path d="m8 7 4-4 4 4"></path><path d="m8 17 4 4 4-4"></path></svg>',
    collapseY:'<svg viewBox="0 0 24 24"><path d="M12 3v18"></path><path d="m16 8-4 4-4-4"></path><path d="m16 16-4-4-4 4"></path></svg>',
    paperclip:'<svg viewBox="0 0 24 24"><path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.5-9.5a4 4 0 0 1 5.7 5.7l-9.6 9.6a2 2 0 0 1-2.8-2.8l8.9-8.9"></path></svg>'
  };
  return map[name]||'';
}
function label(item){return item?.name||String(item?.path||'').split(/[\\/]/).pop()||'附件';}
const src = attachmentImageSrc;
function filePathOf(item){
  return item?.path || item?.filePath || filePathFromPreview(item?.preview);
}

function isFolder(item){const name=label(item);return item?.kind==='folder'||(!/\.[^.\s\\/]+$/.test(name)&&!!item?.path);}
function videoThumb(url){return `<span class="video-thumb"><video data-video-thumb src="${escapeHtml(url)}" preload="metadata" muted playsinline></video><button class="play-btn" data-open-media title="打开播放">▶</button></span>`;}
function fileThumbClass(item,ext=''){
  const lower=String(ext || item?.ext || label(item).split('.').pop() || '').toLowerCase();
  if(item?.kind==='group') return 'file-thumb generic-file file-group-thumb';
  if(lower==='lnk' || lower==='url') return 'file-thumb generic-file shortcut-thumb';
  if(['doc','docx','wps','rtf'].includes(lower)) return 'file-thumb generic-file doc-thumb';
  if(['txt','md','json','xml','csv','log'].includes(lower)) return 'file-thumb generic-file text-thumb';
  if(lower==='pdf') return 'file-thumb generic-file pdf-thumb';
  if(['zip','rar','7z','tar','gz'].includes(lower)) return 'file-thumb generic-file archive-thumb';
  if(item?.kind==='audio') return 'file-thumb audio-thumb';
  if(item?.kind==='video') return 'file-thumb video-file-thumb';
  return 'file-thumb generic-file';
}

function attachmentClass(item,edit=false){
  if(edit) return 'edit-attachment';
  const kind=isFolder(item) ? 'folder' : ['image','video','audio','group','file'].includes(item?.kind) ? item.kind : 'file';
  return `attachment kind-${kind}${kind==='image'?'':' has-caption'}`;
}
