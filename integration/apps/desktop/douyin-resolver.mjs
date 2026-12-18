import {douyinTarget,fetchDouyinShare} from './douyin-share.mjs';
import {remoteUrl} from './video-transfer.mjs';

const error=(message,code)=>Object.assign(new Error(message),{code});
const blocked=e=>['DOUYIN_RESTRICTED','DOUYIN_ID_MISMATCH','PARSER_LOGIN_REQUIRED','PARSER_VERIFICATION_REQUIRED'].includes(e?.code);
const canonical=id=>'https://www.douyin.com/video/'+id;

export function requireOptions(parsed){
  if(!Array.isArray(parsed?.options)||!parsed.options.some(o=>o?.id!=null&&String(o.id)&&['video','image','audio','folder','file'].includes(o.kind))){
    throw error('页面没有返回可用的视频或文件，请确认分享链接仍然有效','YUNX_EMPTY_RESULT');
  }
  return parsed;
}

// Bound an operation even if a network provider or worker ignores cancellation.
// All late completions have consumers and cannot revive a previous selection.
function untilAbort(promise,signal){
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
    Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
  });
}

// Reuse the work ID learned from the short-link redirect. The normal desktop
// parser can still win if the mobile page is missing, slow, or is a gallery.
export async function resolveDouyin(entry,{url,signal,engineFactory,onProgress=()=>{},shareReader=fetchDouyinShare,
    shareMs=4500,desktopMs=20000,preferredMs=6500}){
  const target=douyinTarget(url);
  if(!target)return null;
  signal.throwIfAborted();
  const page=new AbortController(),desktop=new AbortController();
  const pageSignal=AbortSignal.any([signal,page.signal,AbortSignal.timeout(shareMs)]);
  const desktopSignal=AbortSignal.any([signal,desktop.signal,AbortSignal.timeout(desktopMs)]);
  let resolveUrl;
  const resolved=new Promise(resolve=>{resolveUrl=resolve;});
  const timer=setTimeout(()=>resolveUrl(url),550);
  const onId=id=>{clearTimeout(timer);resolveUrl(canonical(id));};
  if(target.id)onId(target.id);
  onProgress({message:'正在读取抖音公开分享页'});
  const fast=untilAbort(Promise.resolve().then(()=>shareReader(target,{signal:pageSignal,onId})),pageSignal)
    .then(work=>({work}),cause=>({shareError:cause}))
    .finally(()=>{clearTimeout(timer);resolveUrl(url);});
  const standard=untilAbort((async()=>{
    const source=await resolved;
    desktopSignal.throwIfAborted();
    entry.engine=engineFactory();
    const result=await entry.engine.request({action:'parse',url:source},{signal:desktopSignal});
    return requireOptions(result);
  })(),desktopSignal).then(parsed=>({parsed}),cause=>({desktopError:cause}));
  const release=()=>{
    desktop.abort();
    entry.engine?.close();
    entry.engine=null;
  };
  let winner;
  try{
    winner=await Promise.race([fast,standard]);
    signal.throwIfAborted();
    const cause=winner.shareError||winner.desktopError;
    if(blocked(cause))throw cause;
    if(winner.shareError){
      onProgress({message:'正在核对抖音作品页'});
      winner=await standard;
    }else if(winner.desktopError){
      const fallback=await fast;
      if(fallback.work||blocked(fallback.shareError))winner=fallback;
    }
    signal.throwIfAborted();
    if(winner.parsed)return winner.parsed;
    if(!winner.work){
      const failure=winner.desktopError||winner.shareError;
      if(failure?.name==='TimeoutError')throw error('抖音作品页响应超时，请稍后重试','YUNX_TIMEOUT');
      throw failure||error('抖音未返回可用的视频','YUNX_EMPTY_RESULT');
    }

    // The public URL has already returned a valid partial MP4. Show its real
    // cover now, but retain the existing desktop source for full transfers.
    // Resolve only the media address in the background, never the full video.
    const work=winner.work;
    entry.douyin=work;
    const deadline=AbortSignal.any([desktopSignal,AbortSignal.timeout(preferredMs)]);
    entry.preferred=untilAbort((async()=>{
      const {parsed,desktopError}=await standard;
      deadline.throwIfAborted();
      if(desktopError)throw desktopError;
      const options=parsed.options.filter(o=>o.kind==='video');
      if(options.length!==1||parsed.requiresAccount||parsed.platform)return null;
      const media=await entry.engine.request({action:'select',id:options[0].id},{signal:deadline});
      deadline.throwIfAborted();
      if(!media?.url||media.isHls||media.audioUrl)return null;
      remoteUrl(media.url);
      return media;
    })(),deadline).then(media=>({media}),cause=>({cause})).finally(release);
    return {title:work.title,provider:'解析 · DOUYIN',options:[{id:'douyin-video',kind:'video',
      label:work.title,shareFallback:true,durationMs:work.durationMs}]};
  }catch(e){
    release();
    throw e;
  }finally{
    clearTimeout(timer);
    page.abort();
  }
}

export async function preferredDouyinMedia(entry,signal){
  signal.throwIfAborted();
  const result=await untilAbort(entry.preferred,signal);
  signal.throwIfAborted();
  if(blocked(result.cause))throw result.cause;
  return result.media||entry.douyin.media;
}

export function canRetryFromShare(e){
  return !blocked(e)&&([404,410,502,503,504].includes(e?.status)||e?.code==='VIDEO_UNEXPECTED_RESPONSE'||
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|UND_ERR_(SOCKET|HEADERS_TIMEOUT|CONNECT_TIMEOUT)/i.test(e?.code||e?.cause?.code||''));
}
