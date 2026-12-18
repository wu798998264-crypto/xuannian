import {request as httpsRequest} from 'node:https';
import {request as httpRequest} from 'node:http';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {open,stat,rename,rm,mkdir,readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {request as proxyRequest,ProxyAgent} from 'undici';

const fail=(message,code='VIDEO_TRANSFER_FAILED')=>Object.assign(Error(message),{code});
export function publicAddress(address){
 const value=address.toLowerCase().replace(/^\[|\]$/g,'');
 if(value.includes(':')){if(value.startsWith('::ffff:'))return publicAddress(value.slice(7));return /^2[0-9a-f]{3}:/.test(value)&&!value.startsWith('2001:db8:');}
 const p=value.split('.').map(Number);return p.length===4&&p.every(n=>Number.isInteger(n)&&n>=0&&n<256)&&![0,10,127].includes(p[0])&&!(p[0]===169&&p[1]===254)&&!(p[0]===172&&p[1]>=16&&p[1]<=31)&&!(p[0]===192&&[0,168].includes(p[1]))&&!(p[0]===100&&p[1]>=64&&p[1]<=127)&&p[0]<224&&!(p[0]===198&&[18,19].includes(p[1]));
}
export function remoteUrl(value,{allowTestLoopback=false}={}){
 let u;try{u=new URL(value);}catch{throw fail('解析结果中的下载地址无效');}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.href.length>8192)throw fail('不支持此下载地址');
 const host=u.hostname.replace(/^\[|\]$/g,'');if(!allowTestLoopback&&(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||isIP(host)&&!publicAddress(host)))throw fail('下载地址不可指向本机或内网');return u;
}
async function mediaProxy(target,retry){
 const configured=(target.protocol==='https:'&&(process.env.https_proxy||process.env.HTTPS_PROXY))||process.env.http_proxy||process.env.HTTP_PROXY;
 if(!configured)return '';
 const port=target.port||(target.protocol==='https:'?'443':'80');
 const skipped=(process.env.no_proxy||process.env.NO_PROXY||'').toLowerCase().split(/[,\s]+/).some(rule=>{
  if(!rule||rule==='*')return !!rule;
  const host=rule.replace(/^(?:\*?\.)/,'').replace(/:\d+$/,'');
  if(/:\d+$/.test(rule)&&!rule.endsWith(':'+port))return false;
  return target.hostname===host||target.hostname.endsWith('.'+host);
 });
 if(skipped)return '';
 const addresses=await lookup(target.hostname.replace(/^\[|\]$/g,''),{all:true});
 if(!addresses.length)return '';
 if(addresses.every(a=>/^198\.(?:18|19)\./.test(a.address)))return configured;
 // On a reset, try the user's configured HTTPS route once, only for a
 // publicly resolved target. Recheck the destination at every redirect.
 if(retry&&target.protocol==='https:'&&addresses.every(a=>publicAddress(a.address)))return configured;
 return '';
}
export async function openMediaResponse(url,{signal,referer='',headers={},useSystemProxy=false,allowTestLoopback=false,range='',retryProxy=false,checkTarget}={},redirects=0){
 signal?.throwIfAborted();if(redirects>5)throw fail('下载重定向次数过多');const target=remoteUrl(url,{allowTestLoopback});
 checkTarget?.(target);
 const resolveAddress=(host,options,callback)=>{lookup(host,{all:true}).then(records=>{if(!records.length||!allowTestLoopback&&records.some(r=>!publicAddress(r.address)))throw fail('下载地址解析到本机或内网');options?.all?callback(null,records):callback(null,records[0].address,records[0].family);}).catch(callback);};
 const safeHeaders=Object.fromEntries(Object.entries(headers).filter(([k,v])=>/^(user-agent|referer|origin|cookie|authorization|accept)$/i.test(k)&&typeof v==='string'&&!/[\r\n]/.test(v)));
 const requestHeaders={'User-Agent':'Mozilla/5.0','Accept':'*/*',...(referer?{Referer:referer}:{}),...safeHeaders};
 if(range)requestHeaders.Range=range;
 const proxy=useSystemProxy&&!allowTestLoopback?await mediaProxy(target,retryProxy):'';
 signal?.throwIfAborted();
 let response;if(proxy){const dispatcher=new ProxyAgent(proxy);try{const result=await proxyRequest(target,{method:'GET',headers:requestHeaders,signal,dispatcher,maxRedirections:0,headersTimeout:45000,bodyTimeout:45000});response=result.body;response.statusCode=result.statusCode;response.headers=result.headers;response.once('close',()=>void dispatcher.close());}catch(error){await dispatcher.close();throw error;}}
 else response=await new Promise((resolve,reject)=>{const request=(target.protocol==='https:'?httpsRequest:httpRequest)(target,{method:'GET',signal,lookup:resolveAddress,headers:requestHeaders},resolve);request.once('error',reject);request.setTimeout(45000,()=>request.destroy(fail('下载连接超时')));request.end();});
 // A reset can arrive before iteration starts or while discarding an ignored range.
 response.on('error',()=>{});
 if([301,302,303,307,308].includes(response.statusCode)){const location=response.headers.location;response.destroy();if(!location)throw fail('下载重定向缺少地址');const next=new URL(location,target);const forwarded=next.origin===target.origin?safeHeaders:Object.fromEntries(Object.entries(safeHeaders).filter(([k])=>!/^(cookie|authorization)$/i.test(k)));return openMediaResponse(next.href,{signal,referer,headers:forwarded,useSystemProxy,allowTestLoopback,range,retryProxy,checkTarget},redirects+1);}
 return response;
}

// Validate a direct link before showing download controls. This is also the
// one-byte sizing request used by preview. An ignored Range is closed immediately.
export async function probeDirectVideo(url,{signal,allowTestLoopback=false}={}){
 const response=await openMediaResponse(url,{signal,allowTestLoopback,useSystemProxy:true,range:'bytes=0-0'});
 try{
  const status=response.statusCode;
  if([400,405,416,501].includes(status))return null; // no usable range support
  if(status===401||status===403)throw fail('视频地址需要授权或已过期，请重新复制公开链接','VIDEO_URL_RESTRICTED');
  if(status!==200&&status!==206)throw fail('视频地址不可用（HTTP '+status+'），请确认链接是否仍有效','VIDEO_URL_UNAVAILABLE');
  if(/(?:text\/|html|xml|json|mpegurl|image\/|audio\/)/i.test(response.headers['content-type']||''))
   throw fail('此链接返回了网页或其他内容，没有返回视频文件','VIDEO_UNEXPECTED_RESPONSE');
  if(response.headers['content-length']==='0')throw fail('此链接返回空文件','VIDEO_UNEXPECTED_RESPONSE');
  if(status===200)return null;
  const range=/^bytes 0-0\/(\d+)$/i.exec(response.headers['content-range']||'');
  const total=Number(range?.[1]);
  if(!Number.isSafeInteger(total)||total<2)return null;
  if(total>1024*1024*1024)throw fail('媒体超过 1 GB 下载限制');
  return total;
 }finally{response.destroy();}
}

// A preview reads a limited prefix, never a full-file fallback. Servers which
// ignore Range, live streams, and protected shares can still be played on demand.
export async function readPreviewSample(url,{signal,headers,allowTestLoopback=false,checkTarget,knownTotal}={}){
 const limit=512*1024;
 const read=async end=>{
  const response=await openMediaResponse(url,{signal,headers,allowTestLoopback,checkTarget,useSystemProxy:true,range:'bytes=0-'+end});
  try{
   const range=/^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers['content-range']||'');
   if(response.statusCode!==206||!range||Number(range[1])!==end||Number(range[2])<=end+1||
      !Number.isSafeInteger(Number(range[2]))||/text\/|json|html|xml|mpegurl/i.test(response.headers['content-type']||''))return null;
   const chunks=[];let length=0;
   for await(const chunk of response){
    signal?.throwIfAborted();length+=chunk.length;
    if(length>end+1)return null;
    chunks.push(chunk);
   }
   return length===end+1?{bytes:Buffer.concat(chunks),total:Number(range[2])}:null;
  }finally{response.destroy();}
 };
 const probe=knownTotal===undefined?await read(0):{total:knownTotal};
 if(!probe||!Number.isSafeInteger(probe.total)||probe.total<4096)return null;
 // Leave at least three quarters of even a short clip for the actual download.
 const result=await read(Math.min(limit,Math.floor(probe.total/4))-1);
 return result?.total===probe.total?result.bytes:null;
}

export async function transferFile(url,path,options={}){
 const {signal,onProgress=()=>{}}=options;
 for(let attempt=0;attempt<3;attempt++){
  let written=0;
  try{
   return await transferOnce(url,path,{...options,retryProxy:attempt===1,onProgress:p=>{written=p.bytes;onProgress(p);}});
  }catch(error){
   signal?.throwIfAborted();
   const transient=/ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_(SOCKET|HEADERS_TIMEOUT|CONNECT_TIMEOUT)|socket hang up|下载连接超时/i.test([error.code,error.cause?.code,error.message].join(' '));
   // A retry starts a fresh request. Don't silently re-transfer a large file.
   if(!transient||attempt===2||written>2*1024*1024)throw error;
   onProgress({phase:'reconnecting',message:'网络中断，正在重新连接',bytes:0,total:0});
   await delay(350*(attempt+1),undefined,{signal});
  }
 }
}

async function transferOnce(url,path,{signal,onProgress=()=>{},referer='',headers={},allowPlaylist=false,allowText=false,useSystemProxy=false,allowTestLoopback=false,retryProxy=false,checkTarget,maxBytes=1024*1024*1024}={}){
 const response=await openMediaResponse(url,{signal,referer,headers,useSystemProxy,allowTestLoopback,retryProxy,checkTarget});
 if(response.statusCode!==200){response.destroy();throw Object.assign(fail('下载站返回 HTTP '+response.statusCode),{status:response.statusCode});}
 const contentType=String(response.headers['content-type']||'');if(!allowPlaylist&&!allowText&&/text\/|(?:json|html|xml|mpegurl)/i.test(contentType)){response.destroy();throw fail('下载站返回网页或播放清单，没有返回完整媒体文件','VIDEO_UNEXPECTED_RESPONSE');}
 const total=Number(response.headers['content-length'])||0;if(total>maxBytes){response.destroy();throw fail('媒体超过 1 GB 下载限制');}
 const temporary=path+'.partial';let file;
 try{await mkdir(dirname(path),{recursive:true});file=await open(temporary,'wx');}
 catch(error){response.destroy();throw error;}
 let bytes=0;const hash=createHash('sha256');
 try{for await(const chunk of response){signal?.throwIfAborted();bytes+=chunk.length;if(bytes>maxBytes)throw fail('媒体超过下载大小限制');hash.update(chunk);await file.writeFile(chunk);onProgress({bytes,total});}signal?.throwIfAborted();if(!bytes||total&&total!==bytes)throw fail('下载结果为空或不完整');await file.sync();await file.close();await rename(temporary,path);return {path,size:bytes,sha256:hash.digest('hex'),contentType};}catch(error){response.destroy();await file.close().catch(()=>{});await rm(temporary,{force:true});throw error;}
}
export function runMediaTool(tool,args,{signal,timeout=180000}={}){
 signal?.throwIfAborted();return new Promise((resolve,reject)=>{const child=spawn(tool,args,{windowsHide:true,stdio:['ignore','pipe','pipe']}),output=[],errors=[];let length=0,settled=false,timedOut=false;const stop=()=>child.kill(),timer=setTimeout(()=>{timedOut=true;stop();},timeout);signal?.addEventListener('abort',stop,{once:true});
 const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);error?reject(error):resolve(value);};
 child.stdout.on('data',b=>{length+=b.length;if(length<2*1024*1024)output.push(b);});child.stderr.on('data',b=>{errors.push(b);if(errors.length>40)errors.shift();});child.once('error',error=>finish(fail(error.code==='ENOENT'?'缺少 FFmpeg/FFprobe 环境，请安装软件附带的媒体运行环境':error.message,'MEDIA_RUNTIME_UNAVAILABLE')));child.once('close',code=>finish(signal?.aborted?fail('解析下载已停止','ABORTED'):timedOut?fail('媒体校验或格式转换超时；已下载的源文件仍保留，可重试转换','MEDIA_TOOL_TIMEOUT'):code!==0?fail('媒体解码或格式转换失败：'+Buffer.concat(errors).toString().slice(-350)):null,Buffer.concat(output).toString()));
 });
}
export async function probeMedia(path,{signal,ffprobe=process.env.SHENSI_FFPROBE_PATH||'ffprobe'}={}){
 const p=JSON.parse(await runMediaTool(ffprobe,['-v','error','-show_streams','-show_format','-of','json',path],{signal,timeout:45000}));return p;
}
export const DOWNLOAD_FORMATS=Object.freeze({video:['source','mp4','webm'],image:['png','jpg','webp'],audio:['mp3','wav','m4a','ogg']});
export async function convertMedia(source,{kind,format,directory,signal,ffmpeg=process.env.SHENSI_FFMPEG_PATH||'ffmpeg',ffprobe=process.env.SHENSI_FFPROBE_PATH||'ffprobe',onProgress=()=>{}}){
 if(!DOWNLOAD_FORMATS[kind]?.includes(format))throw fail('不支持所选下载格式');signal?.throwIfAborted();onProgress({message:'下载完成，正在校验源文件',phase:'verifying',bytes:0,total:0});const probe=await probeMedia(source,{signal,ffprobe}),video=probe.streams?.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic),audio=probe.streams?.find(s=>s.codec_type==='audio');
 if(kind==='video'&&!video||kind==='audio'&&!audio||kind==='image'&&!video)throw fail('解析结果不包含所选媒体内容');
 const ext=format==='source'?(/webm/.test(probe.format?.format_name)?'webm':/matroska/.test(probe.format?.format_name)?'mkv':/mov|mp4/.test(probe.format?.format_name)?'mp4':''):format;
 if(!ext)throw fail('源视频容器不支持直接导入，请选择 MP4 或 WebM');
 const path=format==='source'?source:join(directory,'result.'+ext);
 if(format!=='source'){
  const remux=kind==='video'&&format==='mp4'&&video.codec_name==='h264'&&(!audio||audio.codec_name==='aac');
  onProgress({message:remux?'下载完成，正在无损封装视频（不重新编码）':'下载完成，正在转换所选格式',phase:'converting',bytes:0,total:0});
  const args=['-v','error','-nostdin','-y','-protocol_whitelist','file,pipe','-i',source];
  if(kind==='image')args.push('-map','0:v:0','-frames:v','1','-update','1',...(format==='jpg'?['-q:v','2']:[]));
  if(kind==='audio')args.push('-map','0:a:0','-vn',...(format==='mp3'?['-c:a','libmp3lame','-q:a','2']:format==='wav'?['-c:a','pcm_s16le']:format==='m4a'?['-c:a','aac','-b:a','192k']:['-c:a','libvorbis','-q:a','5']));
  if(kind==='video')args.push('-map','0:v:0','-map','0:a:0?',...(remux?['-c','copy','-movflags','+faststart']:format==='mp4'?['-c:v','libx264','-preset','veryfast','-crf','18','-c:a','aac','-movflags','+faststart']:['-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','5','-crf','30','-b:v','0','-c:a','libopus']));
  args.push(path);await runMediaTool(ffmpeg,args,{signal});
 }
 onProgress({message:'正在校验成品与文件完整性',phase:'verifying',bytes:0,total:0});const verified=await probeMedia(path,{signal,ffprobe}),stream=verified.streams?.find(s=>s.codec_type===(kind==='audio'?'audio':'video'));if(!stream)throw fail('转换结果无法解码');
 const file=await open(path,'r+');try{await file.sync();}finally{await file.close();}const info=await stat(path);if(!info.size)throw fail('下载结果是空文件');const hash=createHash('sha256');for await(const b of createReadStream(path)){signal?.throwIfAborted();hash.update(b);}
 const mime={mp4:'video/mp4',webm:'video/webm',mkv:'video/x-matroska',png:'image/png',jpg:'image/jpeg',webp:'image/webp',mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg'}[ext];
 return {path,size:info.size,sha256:hash.digest('hex'),mimeType:mime,kind,extension:ext,width:stream.width||0,height:stream.height||0,durationMs:Math.round(Number(verified.format?.duration||stream.duration||0)*1000),frameCount:Number(stream.nb_frames)||0};
}
