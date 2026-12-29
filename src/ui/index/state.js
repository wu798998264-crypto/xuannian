function makeMediaBatchStates(){
  return Object.fromEntries(['all','video','audio','image'].map(kind=>[kind,{active:false,selectedPaths:new Set(),revision:0,busy:false}]));
}

const fallbackApi = createBrowserFallbackAPI();
const api = createUnifiedAPI(window.nativeAPI, fallbackApi);

const macKeys = window.nativeAPI?.platform==='darwin' ? window.XuanNianMacHotkeys : null;
const hotkeyFields = {
  settingHotkey:'quickMenuHotkey', settingScreenshotHotkey:'screenshotHotkey',
  settingStickyHotkey:'quickStickyHotkey', settingFileSearchHotkey:'fileSearchHotkey',
  settingStickyMirrorHotkey:'stickyMirrorHotkey', settingStickyRotateHotkey:'stickyRotateHotkey',
  settingStickyOpacityHotkey:'stickyOpacityHotkey',
};
const DEFAULT_HOTKEY_VALUES = {
  settingHotkey: macKeys?.defaults.quickMenuHotkey || 'Ctrl+Alt+X',
  settingScreenshotHotkey: macKeys?.defaults.screenshotHotkey || 'Ctrl+Alt+D',
  settingStickyHotkey: macKeys?.defaults.quickStickyHotkey || 'Ctrl+Alt+S',
  settingFileSearchHotkey: macKeys?.defaults.fileSearchHotkey || 'Ctrl+Alt+A',
  settingStickyMirrorHotkey: 'X',
  settingStickyRotateHotkey: 'R',
  settingStickyOpacityHotkey: 'Shift+Wheel',
};

const state = {
  view: 'clipboard',
  clipType: 'all',
  records: [],
  clipboardRenderLimit: initialClipboardLimit(),
  clipboardFilterCache: null,
  clipboardRenderSnapshot: null,
  clipboardBatchDelete: {active:false,selectedIds:new Set(),revision:0,busy:false},
  noteVirtualStart: -1,
  pendingNoteScrollId: '',
  noteFilterCache: null,
  renderFrames: {},
  noteProjects: [],
  notes: [],
  stickyProjects: [],
  stickyNotes: [],
  pinnedStickyIds: new Set(),
  activeNoteProject: null,
  activeStickyProject: null,
  settings: {},
  fileSearch: {
    engineStatus:'idle',
    message:'',
    results:[],
    query:'',
    type:'all',
    sort:'name',
    direction:'asc',
    truncated:false,
    elapsedMs:0,
    selectedIndex:-1,
    virtualStart:-1,
    requestId:0,
    statusId:0,
    debounceTimer:null,
    pendingKey:'',
    lastInputAt:-Infinity,
    previewOnly:false,
    partial:false,
    virtualEnd:-1,
    statusPollTimer:null,
    clickTimer:null,
  },
  media: {
    tab:'portal',
    kind:'video',
    items:[],
    downloadPath:'',
    favoritePath:'',
    collections:{downloads:{video:[],audio:[]},favorites:{video:[],audio:[]}},
    localKinds:{downloads:'all',favorites:'all'},
    activeCollections:{downloads:{},favorites:{all:null,video:null,audio:null}},
    allCollectionKind:'all',
    sort:{downloads:'latest',favorites:'custom'},
    filtered:{downloads:null,favorites:null},
    loading:false,
    loaded:false,
    requestId:0,
    refreshTimer:null,
    videoProvider:null,
    videoParse:{status:'idle',requestId:0,sourceUrl:'',previewUrl:'',embeddedPreview:false,previewCached:false,title:'',qualityLabel:'',qualityOptions:[],selectedQualityIndex:0,mediaActions:[],selectedActionId:'video',downloadReady:false,error:'',portalIndex:0,portalUrl:''},
    videoDownloadBusy:false,
    videoParseTimer:null,
    musicSearch:{status:'idle',requestId:0,query:'',results:[],error:''},
    musicPreview:{status:'idle',requestId:0,index:-1,resultUrl:'',previewUrl:'',error:''},
    portalProgress:{status:'idle',requestId:0,kind:'',operation:'',percent:0,message:'',reason:''},
    portalProgressHideTimer:null,
    clickTimer:null,
    browser:{ready:false,loading:false,url:'',title:'',canGoBack:false,canGoForward:false},
    browserVisible:false,
    musicVerification:null,
    manualPortal:{available:false,kind:'video',url:'',reason:'',prompting:false},
    bilibiliLoginMonitorTimer:null,
    bilibiliLoginMonitorToken:0,
    bilibiliLoginSourceUrl:'',
    pendingVideoDownload:null,
    browserBoundsFrame:null,
    downloadTasks:[],
    downloadsExpanded:false,
    renderVersion:0,
    virtualRanges:{downloads:{key:'',start:-1,end:-1},favorites:{key:'',start:-1,end:-1}},
    batchDelete:{
      downloads:makeMediaBatchStates(),
      favorites:makeMediaBatchStates(),
    },
    favoriteOrders:{},
    draggedFavoritePath:'',
    draggedFavoriteSourceCollection:'',
    draggedFavoriteNativeStarted:false,
    dragCleanupTimer:null,
  },
  update: {status:'idle',revision:0,currentVersion:'',version:'',percent:0,message:'',releaseNotes:'',portable:false,manualInstall:false,supported:true,repositoryUrl:'https://github.com/wu798998264-crypto/xuannian'},
  clipboardWatcherTimer: null,
  lastClipboardDigest: '',
  pendingFavoriteRecordId: null,
  pendingNoteAttachments: [],
  pendingStickyAttachments: [],
  draggedNoteId: null,
  modalCloseGuard: null,
  videoThumbObserver: null,
  clipboardLearningCount: 0,
  lastNativeRecordId: '',
};
const nativeFileIconCache = new Map();
const mediaDownloadRemovalTimers = new Map();
const nativeFileIconRequests = new Map();
const nativeFileIconQueue = [];
const nativeFileIconQueuedElements = new Set();
const nativeFileIconObservedElements = new Set();
let nativeFileIconObserver = null;
let nativeFileIconActive = 0;
const fileThumbnailCache = new Map();
const fileThumbnailQueue = [];
const fileThumbnailQueuedKeys = new Set();
const fileThumbnailActiveKeys = new Set();
const fileThumbnailRequestKeys = new Set();
const fileThumbnailDesiredKeys = new Set();
const fileThumbnailActiveReleases = new Map();
const fileThumbnailFailureCounts = new Map();
const fileThumbnailRetryDue = new Map();
const fileThumbnailUnavailableKeys = new Set();
let fileThumbnailGeneration = 0;
let fileThumbnailActive = 0;
let fileThumbnailScheduleToken = 0;
let fileThumbnailQueuePaused = false;
let fileThumbnailRetryTimer = null;
const NATIVE_FILE_ICON_CACHE_LIMIT = 256;
const NATIVE_FILE_ICON_CONCURRENCY = 4;
const FILE_THUMBNAIL_CACHE_LIMIT = 192;
const FILE_THUMBNAIL_CONCURRENCY = 3;
const FILE_THUMBNAIL_MAX_PENDING_REQUESTS = 9;
const FILE_THUMBNAIL_PREFETCH_ROWS = 10;
const FILE_THUMBNAIL_TIMEOUT_MS = 4500;
const FILE_THUMBNAIL_RETRY_DELAYS_MS = Object.freeze([400,1200,2500,5000,10000,30000,60000]);
const NOTE_ROW_HEIGHT = 146;
// Keep enough rows to cover a large display plus a few wheel steps.
function initialClipboardLimit(){
  return Math.min(60,Math.max(20,Math.ceil(window.innerHeight/68)+10));
}
const NOTE_WINDOW_SIZE = 36;
const NOTE_WINDOW_OVERSCAN = 8;
const FILE_RESULT_ROW_HEIGHT = 58;
const FILE_RESULT_WINDOW_SIZE = 32;
const FILE_RESULT_OVERSCAN = 8;
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

function scheduleRenderFrame(key, callback){
  if(state.renderFrames[key]) cancelAnimationFrame(state.renderFrames[key]);
  state.renderFrames[key]=requestAnimationFrame(()=>{
    state.renderFrames[key]=null;
    callback();
  });
}

function uid(prefix='id'){ return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2,8)}`; }
function noteItemsSource(){ return state.notes; }
function nowText(ts){
  const d=new Date(ts||Date.now());
  const h=String(d.getHours()).padStart(2,'0');
  const m=String(d.getMinutes()).padStart(2,'0');
  return d.toDateString()===new Date().toDateString() ? `今天 ${h}:${m}` : `${d.getMonth()+1}/${d.getDate()} ${h}:${m}`;
}
function renderColorAwareText(text=''){
  const color=colorCodeFromText(text);
  const label=escapeHtml(cardTextPreview(text));
  if(!color) return `<div class="record-title">${label}</div>`;
  return `<div class="record-title color-code-row"><span class="color-swatch" aria-hidden="true"><span class="color-swatch-fill" style="background:${color}"></span></span><span class="color-code-text">${label}</span></div>`;
}
function cardTextPreview(text){
  const value=String(text||'');
  // Only the clamped 2–3 line card is shortened. Editors and clipboard
  // operations always look up the original value by its stable id.
  return value.length>640?value.slice(0,640)+'…':value;
}
function inferType(text=''){
  const value=String(text).trim();
  if(/^https?:\/\//i.test(value)) return 'link';
  if(/^[a-zA-Z]:\\|^\/Users\/|^\/home\//.test(value) || /\.(exe|zip|pdf|docx?|xlsx?|pptx?|png|jpe?g|mp4|mp3)$/i.test(value)) return 'file';
  return 'text';
}
// Keep toast layout local. A :has() on body makes a clipboard insertion
// trigger a selector invalidation across otherwise unrelated panels.
function positionToast(){
  const el=$('#toast');
  if(!el?.classList.contains('show')) return;
  if(state.view!=='media') delete el.dataset.media;
  else el.dataset.media=state.media.downloadsExpanded?'tasks':$('#mediaNowPlaying').hidden?'library':'player';
}
function toast(message){
  const el=$('#toast'); el.textContent=message; el.classList.add('show');
  positionToast();
  clearTimeout(toast._timer); toast._timer=setTimeout(()=>el.classList.remove('show'),1600);
}
