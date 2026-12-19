import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const failed=(message,code)=>Object.assign(new Error(message),{code});
const routeIssue=()=>failed('无法读取当前系统代理，请检查网络设置后重试。','MEDIA_PROXY_CONFIG');
export const proxyUnavailable=()=>failed('无法连接代理，请确认代理已启动或检查系统代理设置，然后点“重试”。','MEDIA_PROXY_UNAVAILABLE');
export const virtualAddress=address=>/^198\.(?:18|19)\./.test(address);
export const proxyConnectionFailure=err=>err?.errno===-130||err?.code==='ERR_PROXY_CONNECTION_FAILED'||
  ['ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','UND_ERR_CONNECT_TIMEOUT'].includes(err?.code||err?.cause?.code);

// This in-memory session is never used to browse or store site data. In
// particular, it cannot inherit a fixed proxy set on a parser's webContents.
function systemSession(){
 if(!process.versions.electron||process.type!=='browser')return null;
 const {session}=require('electron');
 return session.fromPartition('xuannian-media-routing');
}

function envProxy(target,env){
 const raw=(target.protocol==='https:'&&(env.https_proxy||env.HTTPS_PROXY))||env.http_proxy||env.HTTP_PROXY;
 if(!raw)return '';
 const port=target.port||(target.protocol==='https:'?'443':'80');
 const skipped=(env.no_proxy||env.NO_PROXY||'').toLowerCase().split(/[,\s]+/).some(rule=>{
  if(!rule||rule==='*')return !!rule;
  const host=rule.replace(/^(?:\*?\.)/,'').replace(/:\d+$/,'');
  if(/:\d+$/.test(rule)&&!rule.endsWith(':'+port))return false;
  return target.hostname===host||target.hostname.endsWith('.'+host);
 });
 return skipped?'':raw.trim();
}

function proxyFromRule(value){
 const rule=String(value||'').split(';',1)[0].trim();
 if(/^DIRECT$/i.test(rule))return '';
 const match=/^(PROXY|HTTP|HTTPS|SOCKS5)\s+(\[[0-9a-f:]+\]|[a-z0-9._-]+):(\d{1,5})$/i.exec(rule);
 if(!match||+match[3]<1||+match[3]>65535)throw routeIssue();
 const scheme={PROXY:'http',HTTP:'http',HTTPS:'https',SOCKS5:'socks5'}[match[1].toUpperCase()];
 return scheme+'://'+match[2]+':'+match[3];
}

// A long-lived tray process can have a different HTTPS_PROXY from the live
// desktop. Resolve each destination (including redirects) at request time.
// Never clear a user proxy or try a forced DIRECT connection after a failure.
export async function mediaRoute(target,{session=systemSession(),env=process.env,refresh=false,signal,timeout=3000}={}){
 signal?.throwIfAborted();
 const inherited=envProxy(target,env);
 if(session){
  let timer,abort;
  try{
   const determine=async()=>{
    if(refresh)await session.forceReloadProxyConfig?.();
    signal?.throwIfAborted();
    return session.resolveProxy(target.href);
   };
   const limit=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(routeIssue()),timeout);
    abort=()=>reject(signal.reason);
    signal?.addEventListener('abort',abort,{once:true});
   });
   const route=proxyFromRule(await Promise.race([determine(),limit]));
   signal?.throwIfAborted();
   if(route){
    // Keep credentials only when the proxy endpoint has not changed.
    let proxy=route;
    if(inherited)try{
     const old=new URL(inherited),current=new URL(route);
     if(old.protocol===current.protocol&&old.host===current.host&&(old.username||old.password))proxy=inherited;
    }catch{}
    return {source:'system',proxy};
   }
  }catch{
   signal?.throwIfAborted();
   throw routeIssue();
  }finally{
   clearTimeout(timer);
   if(abort)signal?.removeEventListener('abort',abort);
  }
 }
 if(!inherited)return {source:'direct',proxy:''};
 try{
  const u=new URL(inherited.includes('://')?inherited:'http://'+inherited);
  if(!['http:','https:','socks5:','socks:'].includes(u.protocol)||!u.hostname)throw routeIssue();
  return {source:'environment',proxy:u.href};
 }catch{throw routeIssue();}
}

export async function requestViaProxy(target,options,send,resolve=mediaRoute){
 const {signal}=options;
 for(let attempt=0;attempt<2;attempt++){
  signal?.throwIfAborted();
  const route=await resolve(target,{signal,refresh:attempt>0});
  signal?.throwIfAborted();
  if(!route.proxy){
   if(attempt||options.virtual)throw proxyUnavailable();
   return null;
  }
  try{return await send(route.proxy);}
  catch(error){
   signal?.throwIfAborted();
   if(!proxyConnectionFailure(error))throw error;
   if(attempt)throw proxyUnavailable();
  }
 }
}
