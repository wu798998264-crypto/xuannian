// A Douyin share page can render the entire public work without waiting for
// the desktop player. Only read JSON for the exact work selected by the URL.
import {openMediaResponse,remoteUrl} from './video-transfer.mjs';

const mobile='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const referer='https://www.iesdouyin.com/';
const pageHosts=new Set(['v.douyin.com','www.iesdouyin.com','iesdouyin.com','www.douyin.com','douyin.com']);
const mediaHosts=/^(?:aweme\.snssdk\.com|(?:[\w-]+\.)*(?:douyinvod\.com|douyin\.com|iesdouyin\.com|bytev\.com|zjcdn\.com|bytecdn\.cn))$/i;
const coverHosts=/^(?:[\w-]+\.)*(?:douyinpic\.com|byteimg\.com|douyin\.com)$/i;
const fail=(message,code='DOUYIN_SHARE_UNAVAILABLE')=>Object.assign(new Error(message),{code});
const official=u=>u.protocol==='https:'&&!u.username&&!u.password&&!u.port;
const idPattern=/^\d{10,24}$/;
const verifyMediaHost=u=>{if(!official(u)||!mediaHosts.test(u.hostname))throw fail('抖音未返回可信的视频来源');};
const verifyCoverHost=u=>{if(!official(u)||!coverHosts.test(u.hostname))throw fail('封面来源无效');};

function videoId(u){
  if(!pageHosts.has(u.hostname)||!official(u)||u.hostname==='v.douyin.com')return '';
  const id=/^\/(?:share\/)?video\/(\d{10,24})\/?$/.exec(u.pathname)?.[1];
  if(id)return id;
  const modal=u.searchParams.get('modal_id');
  return /^(?:www\.)?douyin\.com$/.test(u.hostname)&&!/^\/(?:share\/)?(?:note|slides)\//.test(u.pathname)
    &&modal&&idPattern.test(modal)?modal:'';
}

export function douyinTarget(input){
  let u;
  try{u=remoteUrl(input);}catch{return null;}
  if(!official(u))return null;
  if(u.hostname==='v.douyin.com'&&/^\/[a-zA-Z0-9_-]{3,80}\/?$/.test(u.pathname))return {url:u.href,id:''};
  const id=videoId(u);
  if(!id)return null;
  return {url:referer+'share/video/'+id+'/',id};
}

function addressList(value,validate){
  const addresses=[];
  const list=value?.url_list||value?.urlList;
  if(!Array.isArray(list))return addresses;
  for(const raw of list.slice(0,8)){
    if(typeof raw!=='string')continue;
    try{
      const u=remoteUrl(raw);
      validate(u);
      if(!addresses.includes(u.href))addresses.push(u.href);
    }catch{}
  }
  return addresses;
}

export function readDouyinWork(html,id){
  if(!idPattern.test(id)||typeof html!=='string'||html.length>2*1024*1024)throw fail('抖音作品编号或页面无效');
  const marker=/(?:^|[\s>])(?:window\.)?_ROUTER_DATA\s*=\s*(?=\{)/.exec(html);
  if(!marker)throw fail('抖音分享页暂未返回作品信息');
  const start=marker.index+marker[0].length,end=html.indexOf('</script>',start);
  if(end<0)throw fail('抖音分享页内容不完整');
  let data;
  try{data=JSON.parse(html.slice(start,end).trim().replace(/;$/,''));}catch{throw fail('抖音分享页数据格式已变化');}
  for(const block of Object.values(data?.loaderData||{})){
    const info=block?.videoInfoRes;
    if(!Array.isArray(info?.item_list)||Number(info.status_code??0)!==0)continue;
    // IDs are wider than a JS integer. Related works and rounded numeric IDs
    // must never be accepted in place of the one the user actually pasted.
    const item=info.item_list.find(value=>value?.aweme_id===id);
    if(!item)continue;
    if(item.is_private||item.status?.is_private||item.status?.is_delete||item.status?.is_prohibited||
       Number(item.status?.private_status||0)!==0||item.video_control?.allow_download===false||
       item.video_control?.prevent_download===true||item.allow_download===false)
      throw fail('作品已不可用或作者未允许下载','DOUYIN_RESTRICTED');
    if(item.images?.length||item.image_post_info?.images?.length||!item.video)break;
    const v=item.video;
    const urls=[...new Set([v.play_addr,v.play_addr_h264].flatMap(source=>addressList(source,verifyMediaHost)))];
    if(!urls.length)break;
    const title=String(item.desc||'').trim().slice(0,500)||'抖音视频 '+id;
    return {id,title,urls,covers:addressList(v.cover,verifyCoverHost),width:Number(v.width)||0,
      height:Number(v.height)||0,durationMs:Number(v.duration)||0};
  }
  throw fail('分享页缺少对应作品的视频信息');
}

async function readBounded(response,limit,signal){
  if(Number(response.headers['content-length'])>limit)throw fail('分享页或预览数据超出限制');
  const chunks=[];let length=0;
  for await(const chunk of response){
    signal.throwIfAborted();
    length+=chunk.length;
    if(length>limit)throw fail('分享页或预览数据超出限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,length);
}

async function checkVideo(url,signal,open){
  const headers={'User-Agent':mobile,Referer:referer};
  const res=await open(url,{headers,signal,range:'bytes=0-1023',useSystemProxy:true,checkTarget:verifyMediaHost});
  try{
    const range=/^bytes 0-1023\/(\d+)$/i.exec(res.headers['content-range']||'');
    const total=Number(range?.[1]);
    if(res.statusCode!==206||!Number.isSafeInteger(total)||total<4096||total>1024*1024*1024||
       !/^(?:video\/mp4|application\/octet-stream)(?:\s*;|$)/i.test(res.headers['content-type']||''))return null;
    const bytes=await readBounded(res,1024,signal);
    if(bytes.length!==1024||bytes.toString('ascii',4,8)!=='ftyp'||bytes.readUInt32BE(0)<12)return null;
    return {url,headers,checkTarget:verifyMediaHost,publicShare:true};
  }finally{res.destroy();}
}

export async function fetchDouyinShare(target,{signal,onId=()=>{},open=openMediaResponse}){
  let id=target.id,finalId='';
  const checkTarget=u=>{
    if(!official(u)||!pageHosts.has(u.hostname))throw fail('分享链接跳转到了非抖音页面');
    finalId=videoId(u);
    if(id&&finalId&&id!==finalId)throw fail('分享链接跳转到了其他作品','DOUYIN_ID_MISMATCH');
    if(!id&&finalId){id=finalId;onId(id);}
  };
  const page=await open(target.url,{signal,useSystemProxy:true,checkTarget,
    headers:{'User-Agent':mobile,Accept:'text/html,application/xhtml+xml'}});
  let work;
  try{
    if(page.statusCode!==200||!id||finalId!==id||!/^text\/html(?:\s*;|$)/i.test(page.headers['content-type']||''))
      throw fail('抖音公开分享页未就绪');
    const html=(await readBounded(page,2*1024*1024,signal)).toString('utf8');
    work=readDouyinWork(html,id);
  }finally{page.destroy();}
  for(const url of work.urls.slice(0,2)){
    signal.throwIfAborted();
    const media=await checkVideo(url,signal,open).catch(()=>null);
    signal.throwIfAborted();
    if(media)return {...work,media};
  }
  throw fail('未能确认抖音分享页中的视频可播放');
}

export async function douyinPoster(work,signal,open=openMediaResponse){
  for(const url of work.covers.slice(0,2)){
    signal.throwIfAborted();
    try{
      const response=await open(url,{signal,useSystemProxy:true,checkTarget:verifyCoverHost,
        headers:{'User-Agent':mobile,Referer:referer,Accept:'image/jpeg,image/webp,image/png'}});
      try{
        if(response.statusCode!==200)continue;
        const mime=(response.headers['content-type']||'').split(';')[0].trim().toLowerCase();
        if(!['image/jpeg','image/png','image/webp'].includes(mime))continue;
        const b=await readBounded(response,512*1024,signal);
        if(b.length<32)continue;
        const header=mime==='image/jpeg'?b.readUInt16BE(0)===0xffd8:mime==='image/webp'?
          b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP':b.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
        if(header)return 'data:'+mime+';base64,'+b.toString('base64');
      }finally{response.destroy();}
    }catch{signal.throwIfAborted();}
  }
  return null;
}
