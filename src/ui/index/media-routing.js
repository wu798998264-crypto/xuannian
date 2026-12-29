const MEDIA_VIDEO_PRIMARY_PORTAL=window.XuanNianVideoProviders.primary;
const MEDIA_PORTAL_CONTENT_FAILURES=new Set(['protected-or-private','content-unavailable','content-not-video','bilibili-drm-protected']);
const MEDIA_PORTAL_CONFIRMED_PROVIDER_FAILURES=new Set(['provider-server-failed','provider-rejected','quota-or-ad-required','qr-code-required']);

function resolveMediaVideoProviderFallback(value=''){
  const source=window.XuanNianVideoProviders.detectVideoProvider(value);
  if(!source) return null;
  const {hosts,...provider}=source;
  if(provider.id==='tiktok') provider.autoDownloadQuality='highest';
  return provider;
}

const MEDIA_PORTAL_HEALTH_KEY='xuannian-media-portal-health-v2';

const MEDIA_PORTAL_IMMEDIATE_DAILY_FAILURES=new Set(['human-verification','input-missing','parse-action-missing','quota-or-ad-required','qr-code-required','load-error','automation-error']);

function mediaPortalRoutes(provider){
  if(!provider) return [];
  const configured=Array.isArray(provider.portals)?provider.portals:[];
  const legacy=[provider.portalUrl,provider.fallbackUrl].filter(Boolean).map((url,index)=>({url,label:index?'备用站':'主站'}));
  const source=configured.length?configured:legacy;
  const seen=new Set();
  return source.filter(route=>{
    const url=String(route?.url||'').trim();
    if(!url||seen.has(url)) return false;
    seen.add(url);
    return true;
  }).map(route=>({...route,url:String(route.url),label:String(route.label||'下载站')}));
}

function mediaPortalDayKey(date=new Date()){
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

function readMediaPortalHealth(){
  const date=mediaPortalDayKey();
  try{
    const stored=JSON.parse(localStorage.getItem(MEDIA_PORTAL_HEALTH_KEY)||'{}');
    if(stored?.date===date&&stored.unavailable&&typeof stored.unavailable==='object') return stored;
  }catch{}
  return {date,unavailable:{}};
}

function writeMediaPortalHealth(value){
  try{ localStorage.setItem(MEDIA_PORTAL_HEALTH_KEY,JSON.stringify(value)); }catch{}
}

function markMediaPortalUnavailable(route,reason){
  if(!route?.url) return;
  const health=readMediaPortalHealth();
  health.unavailable[route.url]={reason:String(reason||'automation-error'),at:Date.now()};
  writeMediaPortalHealth(health);
}

function mediaPortalSourceFingerprint(value=''){
  let hash=2166136261;
  for(const character of String(value||'')){
    hash^=character.charCodeAt(0);
    hash=Math.imul(hash,16777619);
  }
  return (hash>>>0).toString(36);
}

function recordMediaPortalFailure(route,reason,sourceUrl=''){
  if(!route?.url) return false;
  const health=readMediaPortalHealth();
  health.failures=health.failures&&typeof health.failures==='object'?health.failures:{};
  const previous=health.failures[route.url]||{sources:[]};
  const sourceKey=mediaPortalSourceFingerprint(sourceUrl);
  const sources=[...new Set([...(Array.isArray(previous.sources)?previous.sources:[]),sourceKey].filter(Boolean))].slice(-3);
  health.failures[route.url]={reason:String(reason||'automation-error'),sources,at:Date.now()};
  const unavailable=MEDIA_PORTAL_IMMEDIATE_DAILY_FAILURES.has(reason)&&reason!=='provider-server-failed';
  if(unavailable) health.unavailable[route.url]={reason:String(reason||'automation-error'),at:Date.now()};
  writeMediaPortalHealth(health);
  return unavailable;
}

function mediaPortalIsUnavailable(route){
  return !!route?.url&&!!readMediaPortalHealth().unavailable[route.url];
}

function nextHealthyMediaPortalIndex(provider,startIndex=0){
  const routes=mediaPortalRoutes(provider);
  for(let index=Math.max(0,Number(startIndex)||0);index<routes.length;index+=1){
    if(!mediaPortalIsUnavailable(routes[index])) return index;
  }
  return -1;
}

function mediaMusicSearchUrlFallback(keyword=''){
  return 'https://www.gequbao.com/';
}

function mediaDownloadStatusLabel(status){
  if(status==='queued') return '排队中';
  if(status==='completed') return '已完成';
  if(status==='preparing') return '正在准备音乐文件';
  if(status==='external') return '等待云盘客户端下载';
  if(status==='paused') return '已暂停';
  if(status==='interrupted') return '等待重试';
  if(status==='cancelled') return '已取消';
  if(status==='error') return '下载失败';
  return '下载中';
}

function normalizeMediaDownloadHistory(items=[]){
  return (Array.isArray(items)?items:[])
    .filter(item=>item?.id&&item.status==='completed')
    .map(item=>({
      ...item,
      id:String(item.id),
      name:String(item.name||'下载任务'),
      status:'completed',
      percent:100,
      updatedAt:Number(item.updatedAt||0),
    }))
    .sort((left,right)=>right.updatedAt-left.updatedAt);
}

function setMediaTasksExpanded(expanded,restoreFocus=false){
  state.media.downloadsExpanded=!!expanded;
  positionToast();
  $('.media-panels').inert=!!expanded;
  if(!expanded){ taskSelection.active=false; taskSelection.ids.clear(); taskHistoryView=null; }
  positionMediaTransport();
  renderMediaDownloadBubble();
  syncMediaBrowserBounds();
  if(expanded){
    $('#mediaDownloadClose')?.focus({preventScroll:true});
    if(downloadGroups().completed.length) refreshMediaLibrary({quiet:true,passive:true});
  }
  else if(restoreFocus) $('#mediaDownloadToggle')?.focus({preventScroll:true});
}
