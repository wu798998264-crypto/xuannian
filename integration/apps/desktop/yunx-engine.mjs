import {spawn} from 'node:child_process';
import {join,delimiter,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';

const fail=(message,code='YUNX_PARSE_FAILED')=>Object.assign(Error(message),{code});
export function createYunxEngine({runtimeRoot=process.env.SHENSI_YUNX_ROOT||fileURLToPath(new URL('../../resources/yunx/runtime/',import.meta.url)),classes=process.env.SHENSI_YUNX_CLASSES||fileURLToPath(new URL('../../resources/yunx/classes/',import.meta.url)),browser}={}){
 const executable=join(resolve(runtimeRoot),'runtime','bin',process.platform==='win32'?'java.exe':'java');if(!existsSync(executable)||!existsSync(join(classes,'YunxBridge.class')))throw fail('视频解析组件未就绪，请更新完整桌面组件','YUNX_RUNTIME_MISSING');
 const child=spawn(executable,['-Dfile.encoding=UTF-8','-Djava.awt.headless=true','-cp',[classes,join(runtimeRoot,'app','*')].join(delimiter),'YunxBridge'],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
 const controller=new AbortController(),keys=new Set();
 let pending,closed=false,terminal;
 const lines=createInterface({input:child.stdout});
 const close=(cause=fail('解析任务已结束','YUNX_SESSION_CLOSED'))=>{
  if(closed)return;
  closed=true;
  terminal=cause;
  controller.abort();
  pending?.reject(cause);
  pending=null;
  lines.close();
  if(child.exitCode==null&&!child.killed)child.kill();
  for(const key of keys)browser?.reset?.(key);
  keys.clear();
 };
 const channelError=()=>close(fail('解析通道已关闭，请重新解析','YUNX_SESSION_CLOSED'));
 const write=data=>{
  if(closed)return;
  child.stdin.write(JSON.stringify(data)+'\n',error=>{if(error)channelError();});
 };
 lines.on('line',async line=>{
  if(!pending||closed)return;
  let result;
  try{result=JSON.parse(line);}catch{return;}
  if(result?.event==='browser-extract'){
   const waiting=pending;
   try{
    if(!browser)throw fail('此网站需要桌面解析浏览器，请在桌面软件中重试','PARSER_BROWSER_REQUIRED');
    const key=result.key||randomUUID();
    keys.add(key);
    const value=await browser.extract({...result,key},{signal:controller.signal});
    if(waiting===pending)write({id:result.id,value});
   }catch(error){close(error);}
   return;
  }
  const waiting=pending;
  pending=null;
  result?.ok?waiting.resolve(result.data):waiting.reject(fail(result?.error||'解析未返回结果'));
 });
 child.stderr.resume();
 child.stdin.on('error',channelError);
 child.on('error',()=>close(fail('解析核心无法启动','YUNX_RUNTIME_MISSING')));
 child.on('exit',()=>close());
 async function request(input,{signal}={}){
  signal?.throwIfAborted();
  if(closed)throw terminal;
  if(pending)throw fail('当前解析尚在运行，请等待完成');
  const onAbort=()=>close(fail('解析已停止','ABORTED'));
  let timer;
  try{
   return await new Promise((resolve,reject)=>{
    pending={resolve,reject};
    signal?.addEventListener('abort',onAbort,{once:true});
    timer=setTimeout(()=>close(fail('解析超时，请核对网站状态','YUNX_TIMEOUT')),120000);
    if(signal?.aborted)onAbort();
    else write(input);
   });
  }finally{
   clearTimeout(timer);
   signal?.removeEventListener('abort',onAbort);
  }
 }
 return {request,close};
}
