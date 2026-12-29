// Runs inside the original renderer and reuses its full-height media layout.
{
 const input=document.querySelector('#mediaVideoInput'),panel=document.createElement('section');
 panel.className='yunx-panel media-direct-shell';panel.dataset.mediaLauncher='video';
 panel.innerHTML='<div class="yunx-code" hidden><label>提取码 <input type="password" autocomplete="off" maxlength="32" placeholder="无提取码可留空"></label><button type="button" data-yunx-continue>继续</button></div><div class="yunx-status"><span data-yunx-status role="status">粘贴视频或网盘分享链接，自动解析。</span><button type="button" data-yunx-retry hidden>重试</button><button type="button" data-yunx-stop hidden>停止</button></div><progress aria-label="视频处理进度" hidden></progress><div data-yunx-options></div><div class="yunx-stage"><p data-yunx-empty>解析后可预览、下载或收藏。</p><div class="media-video-frame" data-yunx-preview hidden></div></div><div class="media-video-meta" data-yunx-meta hidden><strong data-yunx-title></strong><div class="media-video-meta-details"><span data-yunx-quality></span><span class="media-video-source-duration" data-yunx-duration hidden></span></div></div><footer class="media-video-actions" data-yunx-actions hidden><div class="yunx-download-choices"><label class="media-video-quality-choice" data-yunx-audio-choice hidden><select data-yunx-output aria-label="下载类型"><option value="video">视频</option><option value="audio">音频</option></select></label><label class="media-video-quality-choice"><span data-yunx-choice-label>下载项目</span><select data-yunx-selection aria-label="下载项目"></select></label></div><button class="ghost-btn" type="button" data-yunx-download>下载</button><button class="black-btn" type="button" data-yunx-favorite>收藏</button></footer>';
 input.closest('.media-launch-band')?.after(panel);if(!panel.isConnected)input.parentElement.after(panel);
 const legacy=document.querySelector('[data-media-workspace="video"]');if(legacy)legacy.dataset.yunxReplaced='true';const provider=document.querySelector('#mediaVideoProvider');if(provider)provider.textContent='解析';
 input.placeholder='粘贴视频或网盘分享链接（可包含提取码）';
 const style=document.createElement('style');style.textContent=`[data-yunx-replaced],#mediaVideoManualPortal{display:none!important}.media-panel:has(>.yunx-panel:not([hidden]))>.media-portal-stage{display:none!important}.media-provider-line:has(#mediaVideoProvider){display:none!important}
 .yunx-panel{flex:1;min-height:0;display:flex;flex-direction:column;gap:8px;padding:12px}.yunx-panel[hidden],.yunx-panel [hidden]{display:none!important}.yunx-code,.yunx-item,.yunx-status{display:flex;align-items:center;gap:10px;flex:none}.yunx-status{font-size:12px;color:var(--muted,inherit)}.yunx-status>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.yunx-code input{padding:8px;min-width:120px}.yunx-item{margin:6px 0}.yunx-item span{flex:1;overflow-wrap:anywhere}.yunx-panel button:not(.ghost-btn):not(.black-btn){padding:7px 12px;border:1px solid var(--line,#8885);border-radius:6px;cursor:pointer;color:inherit;background:var(--panel,transparent)}.yunx-panel [data-yunx-options]{max-height:35vh;overflow:auto;flex:none}.yunx-panel [data-yunx-options]:empty{display:none}.yunx-stage{display:flex;align-items:stretch;justify-content:center;flex:1;min-height:96px;overflow:hidden}.yunx-stage>p{align-self:center;color:var(--muted,inherit)}.yunx-panel [data-yunx-preview]{width:100%;height:100%;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#111;border-radius:7px;overflow:hidden}.yunx-panel [data-yunx-preview] video,.yunx-panel [data-yunx-preview] img{display:block;width:100%;height:100%;max-height:none;object-fit:contain}.yunx-panel [data-yunx-preview] audio{width:min(700px,95%)}.yunx-panel .media-video-meta{width:100%;color:var(--text);font-size:12px}.yunx-panel .media-video-meta strong{font-size:14px}.yunx-panel .media-video-actions{width:100%;flex:none;flex-wrap:wrap;margin:0;min-height:48px}.yunx-download-choices{margin-right:auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap}.yunx-panel .yunx-download-choices .media-video-quality-choice{margin-right:0}.yunx-panel button:disabled{opacity:.55;cursor:default}.yunx-panel .media-video-quality-choice{max-width:360px;white-space:nowrap}.yunx-panel [data-yunx-selection]{min-width:100px;max-width:min(280px,32vw)}@media(max-height:650px){.yunx-panel{gap:4px;padding:6px}.yunx-panel [data-yunx-options]{max-height:24vh}.yunx-panel .media-video-actions{gap:6px}.yunx-panel .media-video-actions button{min-width:70px}}
 .yunx-panel [data-yunx-preview] button.yunx-play-preview{position:relative;display:grid;place-items:center;width:100%;height:100%;padding:0;border:0;background:#111;color:white;overflow:hidden}
 .yunx-panel .yunx-play-preview img{position:absolute;inset:0;object-fit:contain;width:100%;height:100%}
 .yunx-play-preview span{position:relative;display:grid;place-items:center;width:54px;height:54px;border-radius:50%;background:#15191ac4;border:1px solid #ffffff75;box-shadow:0 2px 12px #0004}
 .yunx-play-preview:hover span,.yunx-play-preview:focus-visible span{background:#25292cec;border-color:white}
 .yunx-play-preview small{position:absolute;top:calc(50% + 35px);font-size:13px;color:#ddd}
 .yunx-panel video:fullscreen{width:100vw!important;height:100vh!important;max-height:none!important;object-fit:contain;background:#000}
 .yunx-panel{min-width:0;align-self:stretch}.yunx-panel>progress{display:block;flex:none;align-self:stretch;width:100%;height:6px;box-sizing:border-box;margin:0;accent-color:#4d8d74}.yunx-panel .yunx-status{min-width:0;width:100%}.yunx-panel .media-video-meta strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.yunx-panel .yunx-download-choices{min-width:0;max-width:100%}
 `;document.head.append(style);
 const $=s=>panel.querySelector(s),code=$('.yunx-code'),secret=code.querySelector('input'),message=$('[data-yunx-status]'),options=$('[data-yunx-options]'),stop=$('[data-yunx-stop]'),retry=$('[data-yunx-retry]'),preview=$('[data-yunx-preview]'),selection=$('[data-yunx-selection]'),actions=$('[data-yunx-actions]');
 let timer,progressTimer,revision=0,current=null,inspected=null,busy=false,sampling=false,operation=0,previewKey='';
 let inputSource=null,inspection=null;
 const progress=$('progress');
 const showProgress=()=>{progress.hidden=false;progress.removeAttribute('value');progress.removeAttribute('max');};
 const hideProgress=()=>{clearInterval(progressTimer);progressTimer=null;progress.hidden=true;progress.removeAttribute('value');progress.removeAttribute('max');};
 const checked=r=>{if(!r?.ok)throw Error(r?.reason||'解析未完成');return r;};
 function clearPreview(){
  $('[data-yunx-duration]').hidden=true;
  $('[data-yunx-quality]').textContent='';
  for(const player of preview.querySelectorAll('video,audio')){
   player.onloadedmetadata=null;
   player.pause();
   player.removeAttribute('src');
   player.load();
  }
  preview.replaceChildren();
  preview.hidden=true;
  $('[data-yunx-empty]').hidden=false;
 }
 let variants=new Map(),qualities=false;
 const selected=()=>variants.get(selection.value);
 function sync(){
  const item=selected();
  actions.hidden=!item;
  for(const control of panel.querySelectorAll('[data-yunx-options] button,[data-yunx-actions] button,[data-yunx-actions] select,[data-yunx-actions] input')){
   control.disabled=busy&&!sampling;
  }
  $('[data-yunx-meta]').hidden=!item;
  const title=$('[data-yunx-title]');
  title.title=title.textContent=current?.parsed.title||item?.label||'';
  const label=qualities&&variants.size>1?'清晰度':'下载项目';
  $('[data-yunx-choice-label]').textContent=label;
  selection.setAttribute('aria-label',label);
  selection.closest('label').hidden=selection.options.length<2;
  $('.yunx-status').hidden=!busy&&!preview.hidden&&message.textContent.startsWith('预览已就绪');
  $('[data-yunx-audio-choice]').hidden=item?.kind!=='video';
 }
 const closeLogin=()=>{const surface=$('[data-yunx-login-surface]');if(!surface||surface.hidden)return;surface.hidden=true;$('[data-yunx-login-close]').hidden=true;void api.yunxAccount({action:'close'});};
 window.addEventListener('resize',closeLogin);window.addEventListener('scroll',closeLogin,true);new MutationObserver(()=>{if(panel.hidden||getComputedStyle(panel).display==='none'){closeLogin();preview.querySelectorAll('video,audio').forEach(p=>p.pause());}}).observe(panel,{attributes:true,attributeFilter:['hidden','style','class']});
 function render(result){
  previewKey='';current=result;$('[data-yunx-output]').value='video';message.textContent='解析完成 · '+((result.parseMs||0)/1000).toFixed(1)+'秒 · '+result.parsed.title;options.replaceChildren();selection.replaceChildren();retry.hidden=true;clearPreview();
  if(result.parsed.requiresAccount){
   const auth=document.createElement('div');auth.innerHTML='<p>百度分享可先读取文件列表；预览和下载原文件需要百度账号。有效登录可复用。</p><p data-yunx-account-status role="status">正在读取登录记录…</p><button type="button" data-yunx-login>登录 / 切换百度账号</button> <button type="button" data-yunx-account-refresh>刷新登录状态</button> <label><input type="checkbox" data-yunx-transfer>允许本次临时转存，取链后只清理本次副本</label><div data-yunx-login-surface hidden style="height:450px"></div><button type="button" data-yunx-login-close hidden>已登录，返回结果</button>';
   const accountStatus=auth.querySelector('[data-yunx-account-status]'),refresh=auth.querySelector('[data-yunx-account-refresh]');
   const readStatus=async(action='status')=>{refresh.disabled=true;try{const state=checked(await api.yunxAccount({action}));if(auth.isConnected)accountStatus.textContent=state.hasLoginRecord?'已有百度登录记录，可直接预览或下载；是否有效以百度返回为准':'尚未登录百度，请点击“登录 / 切换百度账号”';}catch(e){if(auth.isConnected)accountStatus.textContent=e.message;}finally{refresh.disabled=false;}};
   refresh.onclick=()=>void readStatus();auth.querySelector('[data-yunx-transfer]').onchange=preparePreview;auth.querySelector('[data-yunx-login]').onclick=async()=>{const surface=auth.querySelector('[data-yunx-login-surface]');surface.hidden=false;auth.querySelector('[data-yunx-login-close]').hidden=false;try{const r=surface.getBoundingClientRect();checked(await api.yunxAccount({action:'open',bounds:{x:r.x,y:r.y,width:r.width,height:r.height}}));}catch(e){message.textContent=e.message;}};
   auth.querySelector('[data-yunx-login-close]').onclick=async()=>{await readStatus('close');auth.querySelector('[data-yunx-login-surface]').hidden=true;auth.querySelector('[data-yunx-login-close]').hidden=true;};options.append(auth);void readStatus();
  }
  const folder=(label,id)=>{const row=document.createElement('div');row.className='yunx-item';const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>void run('browse',id);row.append(b);options.append(row);};
  const items=result.parsed.options;
  qualities=!result.parsed.platform&&items.every(item=>item.kind==='video'&&String(item.quality||'').trim());
  variants=new Map();
  const choices=document.createDocumentFragment();
  if(result.parsed.canGoBack)folder('← 上一级目录','..');
  for(const item of items){
   if(item.kind==='folder')folder('📁 '+item.label,item.id);
   else{
    variants.set(String(item.id),item);
    choices.append(new Option(qualities?item.quality:item.label,item.id));
   }
  }
  selection.replaceChildren(choices);
  sync();
  queueMicrotask(preparePreview);
 }
 function showDuration(seconds){
  const label=$('[data-yunx-duration]');
  label.hidden=!Number.isFinite(seconds)||seconds<=0;
  if(!label.hidden)label.textContent=formatMediaVideoTime(seconds).replace(/^0/,'');
 }
 function showPlayer(result,autoplay=false){
  clearPreview();
  preview.hidden=false;
  $('[data-yunx-empty]').hidden=true;
  const player=document.createElement(result.kind==='image'?'img':result.kind);
  player.src=result.url;
  if(result.kind!=='image'){
   player.controls=true;
   player.preload='auto';
   player.setAttribute('controlslist','nodownload noremoteplayback');
   player.disablePictureInPicture=true;
   player.onloadedmetadata=()=>{
    if(!player.isConnected)return;
    showDuration(player.duration);
    $('[data-yunx-quality]').textContent=player.videoWidth?player.videoWidth+' × '+player.videoHeight:'';
   };
  }
  preview.append(player);
  if(autoplay&&result.kind!=='image')void player.play().catch(()=>{});
 }
 function showPlaySurface(poster){
  clearPreview();preview.hidden=false;$('[data-yunx-empty]').hidden=true;
  const item=selected();
  if(item?.shareFallback)$('[data-yunx-quality]').textContent='优先作品页 · 备用分享版可能含水印';
  if(item?.durationMs>0)showDuration(item.durationMs/1000);
  const button=document.createElement('button');
  button.type='button';button.className='yunx-play-preview';button.setAttribute('aria-label','播放预览');
  if(poster){
   const img=document.createElement('img');img.src=poster;img.alt='';button.append(img);
  }
  const play=document.createElement('span');
  play.innerHTML='<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M6 4.8a1 1 0 0 1 1.5-.87l12 7.2a1 1 0 0 1 0 1.74l-12 7.2A1 1 0 0 1 6 19.2z"/></svg>';
  button.append(play);
  if(!poster){const label=document.createElement('small');label.textContent='点击预览';button.append(label);}
  button.onclick=()=>void run('preview');
  preview.append(button);
 }
 function preparePreview(){
  if((busy&&!sampling)||!current||!['video','audio','image'].includes(selected()?.kind))return;
  if(current.parsed.requiresAccount&&!$('[data-yunx-transfer]')?.checked)return;
  const key=current.jobId+':'+selection.value;if(previewKey===key)return;
  previewKey=key;
  void run('preview',selection.value,false,selected().kind!=='image');
 }
 function showTransfer(label,bytes,total){
  message.textContent=label;
  if(Number.isFinite(total)&&total>0&&Number.isFinite(bytes)&&bytes>=0){
   progress.max=total;progress.value=Math.min(total,bytes);
   message.textContent+=' · '+Math.min(99,Math.floor(progress.value/total*100))+'%';
  }else{
   progress.removeAttribute('value');progress.removeAttribute('max');
   if(bytes>0)message.textContent+=' · '+formatFileSize(bytes);
  }
 }
 let pushedTask='';
 window.nativeAPI?.onMediaDownloadProgress?.(task=>{
  if(!busy||sampling||!task.videoJobId||task.videoJobId!==current?.jobId||!task.stageLabel)return;
  pushedTask=task.id;
  clearInterval(progressTimer);progressTimer=null;
  showTransfer(task.stageLabel,task.receivedBytes,task.totalBytes);
 });
 async function run(action,id=selection.value,favorite=false,lightweight=false){
  if((busy&&!sampling)||!current)return;
  const token=revision,op=++operation,jobId=current.jobId;
  hideProgress();busy=true;sampling=lightweight;pushedTask='';retry.hidden=true;sync();
  try{
   const allowTemporaryTransfer=$('[data-yunx-transfer]')?.checked===true;
   if(action!=='browse'&&current.parsed.requiresAccount&&!allowTemporaryTransfer)throw Error('请先勾选允许本次临时转存；已有登录记录可直接使用');
   if(lightweight)showPlaySurface('');
   message.textContent=action==='browse'?'读取目录…':lightweight?'正在加载预览画面…':action==='preview'?'正在加载预览…':'正在连接下载源…';
   $('.yunx-status').hidden=false;showProgress();stop.hidden=false;
   progressTimer=setInterval(()=>void api.yunxStatus({jobId}).then(r=>{
    if(token!==revision||op!==operation||!busy||!r.ok||pushedTask||r.busy===false)return;
    showTransfer(r.message||message.textContent,Number(r.bytes),Number(r.total));
   }).catch(()=>{}),350);
   const result=checked(await api['yunx'+action[0].toUpperCase()+action.slice(1)]({
    jobId,optionId:id,allowTemporaryTransfer,favorite,lightweight,
    audioOnly:action==='download'&&selected()?.kind==='video'&&$('[data-yunx-output]').value==='audio',
   }));
   if(token!==revision||op!==operation)return;
   if(action==='browse')render(result);
   else if(action==='preview'){
    if(result.deferred)showPlaySurface(result.poster);
    else showPlayer(result,!lightweight);
    message.textContent=result.sourceNotice||'预览已就绪';
   }else{
    if(result.url&&result.kind===selected()?.kind&&preview.querySelector('.yunx-play-preview'))showPlayer(result);
    message.textContent=(result.sourceNotice?result.sourceNotice+' · ':'')+(favorite?'已收藏：':result.fromCache?'已保存：':'已下载：')+result.name;
   }
  }catch(e){
   if(token===revision&&op===operation){
    message.textContent=e.message;
    if(!lightweight&&!current?.parsed?.platform)retry.hidden=false;
   }
  }
  finally{if(op===operation){hideProgress();busy=false;sampling=false;if(token===revision){stop.hidden=true;sync();preparePreview();}}}
 }
 function reset(){operation++;hideProgress();busy=false;sampling=false;previewKey='';current=null;variants.clear();options.replaceChildren();selection.replaceChildren();actions.hidden=true;$('[data-yunx-meta]').hidden=true;$('.yunx-status').hidden=false;$('[data-yunx-title]').textContent='';$('[data-yunx-output]').value='video';clearPreview();retry.hidden=true;stop.hidden=true;}
 function inspect({schedule=true,immediate=false,recheck=false}={}){
  clearTimeout(state.media.videoParseTimer);
  const source=input.value.trim();
  // Navigating away and back must not tear down a parse, preview or transfer.
  if(source===inputSource&&!recheck)return inspection;
  const stopPrevious=!!current||busy;
  const token=++revision;
  clearTimeout(timer);
  inputSource=source;inspected=null;
  closeLogin();reset();secret.value='';code.hidden=true;
  const linked=/https?:\/\/[^\s]+/i.test(source);
  message.textContent=linked?'正在识别链接…':'粘贴完整分享链接后自动解析';
  inspection=(async()=>{
   try{
    if(stopPrevious)await api.yunxStop();
    if(token!==revision||!linked)return false;
    const r=checked(await api.yunxInspect({source}));
    if(token!==revision)return false;
    inspected=r.share;code.hidden=!inspected?.needsAccessCode;
    if(inspected?.needsAccessCode)message.textContent='请输入网盘提取码，无需提取码可留空继续。';
    else if(schedule)timer=setTimeout(()=>{if(token===revision)void parse();},immediate?0:180);
    return true;
   }catch(e){
    if(token===revision){message.textContent=e.message;retry.hidden=false;}
    return false;
   }
  })();
  return inspection;
 }
 async function parse(allowEmptyCode=false){
  const source=input.value.trim();
  if(source===inputSource&&(busy||(current&&retry.hidden)))return;
  if(!source){message.textContent='请粘贴视频或网盘分享链接';return;}
  const ready=await inspect({schedule:false,recheck:!retry.hidden&&(!inspected||!!current)});
  if(source!==inputSource||source!==input.value.trim()||busy||current)return;
  clearTimeout(timer);clearTimeout(state.media.videoParseTimer);
  if(!ready){
   if(retry.hidden)message.textContent='请粘贴有效的视频或网盘分享链接';
   return;
  }
  if(inspected?.needsAccessCode&&!secret.value&&!allowEmptyCode){
   secret.focus();message.textContent='请输入提取码，无需提取码可留空点击继续';return;
  }
  const token=++revision;reset();const op=operation;
  busy=true;showProgress();stop.hidden=false;message.textContent='正在解析…';
  progressTimer=setInterval(()=>void api.yunxStatus({parseToken:token}).then(r=>{
   if(token===revision&&op===operation&&busy&&r.ok&&r.message)message.textContent=r.message;
  }).catch(()=>{}),350);
  try{
   const result=checked(await api.yunxParse({source,parseToken:token,...(inspected?{accessCode:inspected.accessCode||secret.value}:{})}));
   if(token===revision){secret.value='';render(result);}
  }catch(e){if(token===revision){message.textContent=e.message;retry.hidden=false;}}
  finally{if(token===revision&&op===operation){hideProgress();busy=false;stop.hidden=true;sync();preparePreview();}}
 }
 updateMediaVideoProvider=({autoParse=false,immediate=false}={})=>{void inspect({immediate,recheck:autoParse&&!retry.hidden});};
 parseMediaVideo=()=>parse();
 const clearOriginal=clearMediaLaunchInput;
 clearMediaLaunchInput=async(kind='video')=>{
  // clearOriginal empties the input synchronously and then resets the legacy
  // portal. Cancel our request immediately instead of awaiting that other IPC.
  const clearing=clearOriginal(kind);
  if(kind!=='audio')await inspect();
  await clearing;
 };
 code.querySelector('button').onclick=()=>void parse(true);secret.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();void parse(true);}};retry.onclick=()=>void parse();
 selection.onchange=()=>{
  // A file or folder may have no preview at all. Revoke any outstanding
  // sample even when there is no next preview request to supersede it.
  if(sampling){operation++;hideProgress();busy=false;sampling=false;stop.hidden=true;}
  previewKey='';clearPreview();
  if(selected()?.kind!=='video')$('[data-yunx-output]').value='video';
  sync();preparePreview();
 };
 $('[data-yunx-output]').onchange=sync;$('[data-yunx-download]').onclick=()=>void run('download');$('[data-yunx-favorite]').onclick=()=>void run('download',selection.value,true);
 stop.onclick=async()=>{const token=++revision;clearTimeout(timer);reset();await api.yunxStop();if(token!==revision)return;stop.hidden=true;retry.hidden=!input.value.trim();message.textContent='已停止';};
}
