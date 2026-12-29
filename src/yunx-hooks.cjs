// Source overlay for the verified original archive. The archive is never edited.
const {randomUUID,createHash}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {join,dirname,basename,extname}=require('node:path');
const fs=require('node:fs/promises');
const {createVideoTask,publishVideoFile}=require('./yunx-download.cjs');
const baiduPage=url=>{try{const u=new URL(url);return u.protocol==='https:'&&(u.hostname==='baidu.com'||u.hostname.endsWith('.baidu.com'))&&!u.username&&!u.password;}catch{return false;}};
exports.baiduPage=baiduPage;
exports.install=function({app,ipcMain,parserModule,shareModule,runtimeModule,mediaRoot,owner,directory,completed,progress=()=>{},electron=require('electron')}){
 let parser,share,job,closed=false,loginView,loginOwner;
 const closeLogin=()=>{if(!loginView)return;const view=loginView;loginView=null;if(owner()&&!owner().isDestroyed())owner().contentView.removeChildView(view);view.webContents.close();};
 const accountStatus=async()=>{const session=electron.session.fromPartition('persist:xuannian-yunx-baidu');session.flushStorageData();await session.cookies.flushStore();return {hasLoginRecord:(await session.cookies.get({url:'https://pan.baidu.com/'})).some(c=>c.name==='BDUSS'&&c.value&&!/[\r\n;]/.test(c.value))};};
 let ready,generation=0;
 async function initialize(){
  const [module,links,runtime]=await Promise.all([import(parserModule),import(shareModule),runtimeModule?import(runtimeModule):null]);
  if(closed)return;
  runtime?.configureBundledMedia({root:mediaRoot});
  share=links;
  parser=module.createYunxVideoParser({BrowserWindow:electron.BrowserWindow});
  parser.connectAccounts({
   list:async()=>[{id:'xuannian-baidu',name:'玄念百度账号'}],
   async withSession(id,consume){
    if(id!=='xuannian-baidu')throw Error('网盘账号身份无效');
    const cookies=await electron.session.fromPartition('persist:xuannian-yunx-baidu').cookies.get({url:'https://pan.baidu.com/'});
    const items=cookies.filter(c=>/^(BDUSS|STOKEN|BAIDUID|BDUSS_BFESS|STOKEN_BFESS|BAIDUID_BFESS)$/.test(c.name)&&!/[\r\n;]/.test(c.value));
    if(!items.some(c=>c.name==='BDUSS'&&c.value))throw Error('请先登录玄念的百度账号');
    return consume(items.map(c=>c.name+'='+c.value).join('; '));
   },
  });
 }
 const handle=(action,fn)=>ipcMain.handle('yunx:'+action,async(event,body={})=>{
  try{
   if(event.sender!==owner()?.webContents)throw Error('解析请求不属于当前窗口');
   const token=action==='parse'||action==='stop'?++generation:generation;
   if(action==='inspect'||action==='parse')await (ready??=initialize().catch(error=>{ready=null;throw error;}));
   if(action==='parse'&&token!==generation)throw Error('已切换解析链接');
   if(closed||event.sender!==owner()?.webContents)throw Error('解析已关闭');
   return {ok:true,...await fn(body)};
  }catch(error){
   return {ok:false,code:error.code||'YUNX_FAILED',reason:String(error.message).slice(0,500)};
  }
 });
 handle('inspect',async b=>({share:share.inspectShareLink(b.source)}));
 handle('account',async b=>{if(b.action==='status')return accountStatus();if(b.action==='close'){const status=await accountStatus();closeLogin();return status;}const bounds=b.bounds;if(!bounds||!['x','y','width','height'].every(k=>Number.isFinite(bounds[k])))throw Error('登录区域无效');const [width,height]=owner().getContentSize(),x=Math.max(0,Math.round(bounds.x)),y=Math.max(0,Math.round(bounds.y));if(x>=width||y>=height||bounds.width<=0||bounds.height<=0)throw Error('登录区域不可见');if(!loginView){loginView=new electron.WebContentsView({webPreferences:{partition:'persist:xuannian-yunx-baidu',contextIsolation:true,sandbox:true,nodeIntegration:false}});if(loginOwner!==owner()){loginOwner=owner();loginOwner.on('resize',closeLogin);loginOwner.once('closed',closeLogin);}owner().contentView.addChildView(loginView);const guard=(event,url)=>{if(!baiduPage(url))event.preventDefault();};loginView.webContents.on('will-navigate',guard);loginView.webContents.on('will-redirect',guard);loginView.webContents.setWindowOpenHandler(({url})=>{if(baiduPage(url))void loginView?.webContents.loadURL(url).catch(()=>{});return {action:'deny'};});await loginView.webContents.loadURL('https://pan.baidu.com/');}loginView?.setBounds({x,y,width:Math.min(width-x,Math.max(1,Math.round(bounds.width))),height:Math.min(height-y,Math.max(1,Math.round(bounds.height)))});return {opened:!!loginView};});
 handle('parse',async b=>{
  closeLogin();stopJob();job={id:'video-'+randomUUID(),parseToken:b.parseToken,startedAt:Date.now(),message:'正在解析',outputs:new Map(),temp:app.getPath('temp'),users:0,folder:0};const current=job;
  const parsed=await parser.parse({jobId:current.id,sourceText:String(b.source||''),accessCode:b.accessCode,onProgress:p=>Object.assign(current,p)});
  if(job!==current)throw Error('已切换解析链接');current.parsed=parsed;current.parseMs=Date.now()-current.startedAt;current.message='解析完成';
  return {jobId:current.id,parsed,parseMs:current.parseMs};
 });
 handle('status',async b=>{
  if(!job)return {};
  if(!b.jobId&&b.parseToken&&b.parseToken===job.parseToken&&!job.parsed)return {message:job.message,busy:true};
  if(job.id!==b.jobId)return {};
  return {message:job.message,bytes:job.bytes||0,total:job.total||0,busy:!!job.busy};
 });
 function stopJob(){
  if(!job)return;
  const current=job;job=null;
  current.frame?.abort();
  current.transfer?.abort();
  parser.stop(current.id);
  reclaim(current);
 }
 // A stopped task can still be unwinding ffmpeg, network and file streams.
 // Only reclaim the private folder after its last operation has released it.
 function reclaim(current){
  if(job===current||current.users||!current.scratch)return;
  const owned=current.scratch;
  current.scratch=null;
  void owned.then(async ({dir,identity})=>{
   if(dirname(dir)!==current.temp||!basename(dir).startsWith('xuannian-video-'))return;
   const check=await fs.lstat(dir,{bigint:true});
   if(!check.isDirectory()||check.dev!==identity.dev||check.ino!==identity.ino)return;
   await fs.rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:150});
  }).catch(()=>{});
 }
 async function withFiles(b,action){
  const {current,option}=getSelection(b);
  current.users++;
  current.scratch??=fs.mkdtemp(join(current.temp,'xuannian-video-')).then(async dir=>({
   dir,identity:await fs.lstat(dir,{bigint:true}),
  }));
  try{return await action(b,current,option);}
  finally{current.users--;reclaim(current);}
 }
 async function playable(out){
  if(out.previewPath)return out.previewPath;
  if(extname(out.path).toLowerCase()==='.'+out.extension)return out.path;
  // Chromium infers the container from the extension. A private hard link
  // gives source.bin its media suffix without duplicating a large recording.
  const file=join(dirname(out.path),'preview-'+randomUUID()+'.'+out.extension);
  try{await fs.link(out.path,file);}
  catch(error){
   if(!['EOPNOTSUPP','ENOTSUP','EPERM','EACCES','EXDEV','ENOSYS','EINVAL'].includes(error.code))throw error;
   await fs.copyFile(out.path,file,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
  }
  out.previewPath=file;
  return file;
 }

 function getSelection(b){
  if(!job||job.id!==b.jobId||job.busy)throw Error('解析已过期或正在下载');
  const option=job.parsed?.options.find(o=>o.id===b.optionId);
  if(!option||option.kind==='folder')throw Error('请选择分享文件');
  if(b.audioOnly===true&&option.kind!=='video')throw Error('仅视频可选择仅下载音频');
  return {current:job,option};
 }
 handle('browse',async b=>{
  if(!job||job.id!==b.jobId||job.busy)throw Error('解析已过期或正在下载');
  const current=job;
  current.frame?.abort();
  const parsed=await parser.browse({jobId:current.id,optionId:b.optionId});
  if(job!==current)throw Error('已切换解析链接');
  current.outputs.clear();current.folder++;
  current.parsed=parsed;
  return {jobId:current.id,parsed,parseMs:current.parseMs};
 });
 async function thumbnail(b,current,option){
  current.frame?.abort();
  const cached=current.outputs.get(option)?.source;
  if(cached)return {kind:option.kind,url:pathToFileURL(await playable(cached)).href,name:cached.name,size:cached.size,sourceNotice:cached.sourceNotice};
  const controller=new AbortController();
  current.frame=controller;
  let dir;
  try{
   dir=join((await current.scratch).dir,'frame-'+randomUUID());
   controller.signal.throwIfAborted();
   const poster=option.kind==='video'?await parser.previewFrame({jobId:current.id,optionId:option.id,directory:dir,signal:controller.signal}):null;
   return {deferred:true,kind:option.kind,poster:poster||''};
  }catch{
   // A missing frame must not turn a playable video into a failed parse.
   return {deferred:true,kind:option.kind,poster:''};
  }finally{
   if(current.frame===controller)current.frame=null;
   if(dir)await fs.rmdir(dir).catch(()=>{});
  }
 }
 async function media(b,current,option,preview=false){
  current.frame?.abort();
  const audioOnly=!preview&&b.audioOnly===true;
  const favorite=b.favorite===true;
  const cached=current.outputs.get(option)||{};
  const key=audioOnly?'audio':'source';
  const kind=audioOnly?'audio':option.kind;
  const transfer=new AbortController();
  const {signal}=transfer;
  const title=String((current.parsed.platform?option.label:current.parsed.title)||option.label||'媒体文件').trim().slice(0,220);
  const task=preview?null:createVideoTask({
    kind,favorite,name:title,send:payload=>progress({...payload,videoJobId:current.id}),
  });
  current.transfer=transfer;
  current.busy=true;
  const report=p=>{
   if(signal.aborted||job!==current)return;
   const message=p.message||(preview?'正在加载预览':'正在下载');
   Object.assign(current,{message,bytes:p.bytes||0,total:p.total||0});
   task?.report({...p,message});
  };
  const fromCache=!!cached[key];
  try{
   const staging=join((await current.scratch).dir,String(current.folder),createHash('sha256').update(option.id).digest('hex').slice(0,20));
   signal.throwIfAborted();
   report({phase:'preparing',message:fromCache?'准备保存文件':preview?'正在加载预览':'正在连接下载源'});
   let out=cached[key]||cached.source;
   if(!out){
    out=await parser.download({jobId:current.id,optionId:option.id,format:option.formats.includes('source')?'source':option.formats[0],directory:staging,
     shareProfileId:'xuannian-baidu',allowTemporaryTransfer:b.allowTemporaryTransfer===true,onProgress:report,signal});
    signal.throwIfAborted();
    cached.source=out;current.outputs.set(option,cached);
   }
   if(audioOnly&&!fromCache){
    report({phase:'converting',message:'正在提取音频'});
    out=await parser.extractAudio({jobId:current.id,output:out,directory:join(staging,'audio'),onProgress:report,signal});
    signal.throwIfAborted();
    cached.audio=out;
   }
   if(preview){
    const path=await playable(out);
    signal.throwIfAborted();
    current.message='预览已就绪';
    return {url:pathToFileURL(path).href,kind:option.kind,name:out.name,size:out.size,sourceNotice:out.sourceNotice};
   }
   const saved=await publishVideoFile(out,directory(favorite,out.kind),{
    signal,onProgress:(bytes,total)=>report(fromCache?
     {phase:'saving',message:favorite?'正在保存到收藏':'正在保存文件',bytes,total}:
     {phase:'finalizing',message:favorite?'正在写入收藏':'正在保存文件'}),
   });
   await completed({...saved,id:task.id,favorite,kind:out.kind,fromCache,videoJobId:current.id});
   task.finish();
   current.message=(favorite?'已收藏：':'已下载：')+saved.name;
   return {...saved,kind:out.kind,fromCache,sourceNotice:out.sourceNotice,url:pathToFileURL(saved.path).href};
  }catch(error){
   task?.fail(signal.aborted||job!==current);
   if(error.code==='ENOENT'||/暂存文件/.test(error.message)){
    current.outputs.delete(option);
   }
   if(/媒体解码或格式转换失败|MEDIA_VALIDATION_FAILED/.test(error.message+' '+error.code))throw Error('源文件未通过播放或格式校验，未保存。请尝试其他清晰度或来源。');
   if(/ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_|socket hang up/i.test(error.message+' '+error.code))throw Error('下载连接已中断，请重新点击下载。');
   throw error;
  }finally{
   if(current.transfer===transfer){current.transfer=null;current.busy=false;}
  }
 }
 const preview=(b,current,option)=>{
  if(!['video','audio','image'].includes(option.kind))throw Error('此文件类型不支持预览');
  return b.lightweight===true?thumbnail(b,current,option):media(b,current,option,true);
 };
 handle('preview',b=>withFiles(b,preview));
 handle('download',b=>withFiles(b,media));
 handle('stop',async()=>{closeLogin();stopJob();return {};});
 // before-quit may be cancelled when the data writer needs user intervention.
 app.once('will-quit',()=>{closed=true;closeLogin();stopJob();parser?.close();});
};
