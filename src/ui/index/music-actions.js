const mediaMusicLyricsPending=new Set();

async function downloadMediaMusicLyricsForResult(index){
  const result=state.media.musicSearch.results[index];
  if(!result) return {ok:false,reason:'未找到音乐版本'};
  const key=String(result.url||'');
  if(mediaMusicLyricsPending.has(key)) return {ok:false,reason:'歌词正在下载'};
  const displayName=[result.title,result.artist].filter(Boolean).join(' - ')||result.label||'未命名歌曲';
  mediaMusicLyricsPending.add(key);
  renderMediaPortalWorkspace();
  try{
    const saved=await api.downloadMediaMusicLyrics(result.url,displayName);
    if(!saved||saved.ok===false){
      toast(saved?.reason||'歌词下载失败，请稍后重试');
      return saved||{ok:false};
    }
    toast(`歌词已下载：${saved.name||displayName+'歌词.lrc'}`);
    return saved;
  }catch{
    toast('歌词下载失败，请检查网络后重试');
    return {ok:false,reason:'歌词下载失败'};
  }finally{
    mediaMusicLyricsPending.delete(key);
    renderMediaPortalWorkspace();
  }
}

function handleMediaMusicResultAction(index,action){
  if(action==='play') return previewMediaMusicVersion(index);
  if(action==='lyrics') return downloadMediaMusicLyricsForResult(index);
  if(action==='download'||action==='favorite') return downloadMediaMusicVersion(index,action==='favorite');
  return Promise.resolve(false);
}

async function downloadMediaMusicVersion(index,favorite=false){
  const result=state.media.musicSearch.results[index];
  if(!result) return;
  const displayName=[result.title,result.artist].filter(Boolean).join(' - ')||result.label||'未命名歌曲';
  const collection=favorite?await showMediaCollectionPicker('audio'):'';
  if(collection===null) return;
  let opened;
  try{
    opened=await api.downloadMediaMusicResult(result.url,favorite?'favorite':'download',collection,displayName);
  }catch{
    toast('音乐下载任务添加失败，请重试');
    return;
  }
  if(!opened||opened?.ok===false){
    toast('该音乐版本暂时无法打开');
    void offerMediaManualPortal('audio','load-error',String(result.url||''));
    return;
  }
  toast(opened.queued?'已加入音乐下载队列':'正在准备所选音乐版本');
}

function formatMediaVideoTime(value){
  const total=Math.max(0,Math.floor(Number.isFinite(Number(value))?Number(value):0));
  const hours=Math.floor(total/3600);
  const minutes=Math.floor((total%3600)/60);
  const seconds=total%60;
  return hours>0
    ?`${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`
    :`${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;
}

function formatMediaVideoQualityOption(option,index=0){
  const raw=String(option?.label||'').replace(/\s+/g,' ').trim();
  const quality=raw.match(/(?:\b(?:8K|4K|2K|2160P|1440P|1080P(?:60|\+)?|720P(?:60)?|480P|360P|240P|HD|UHD|FHD|SD|Original)\b|杜比视界|原画|最高画质|高清|标清)/i)?.[0]||'';
  const size=raw.match(/\b\d+(?:\.\d+)?\s*(?:TB|GB|MB|KB)\b/i)?.[0]||'';
  const format=raw.match(/\b(?:MP4|WEBM|MOV|M4V)\b/i)?.[0]||'';
  const concise=[quality,format,size].filter((value,position,values)=>value&&values.findIndex(item=>item.toLowerCase()===value.toLowerCase())===position).join(' · ');
  if(concise) return concise.slice(0,64);
  const cleaned=raw.replace(/(?:download|下载|保存)/gi,' ').replace(/\s+/g,' ').trim();
  return (cleaned||`画质 ${index+1}`).slice(0,48);
}

function syncMediaVideoProgress(){
  const preview=$('#mediaVideoPreview');
  if(!preview) return;
  const duration=Number.isFinite(preview.duration)&&preview.duration>0?preview.duration:0;
  const sourceDuration=$('#mediaVideoSourceDuration');
  if(sourceDuration){
    sourceDuration.hidden=!duration||!preview.dataset.src;
    sourceDuration.textContent=duration?`下载源 ${formatMediaVideoTime(duration)}`:'';
    sourceDuration.title='这是下载站实际返回文件的总时长；如果短于原视频，说明原站只向下载站提供了公开或试看片段。';
  }
}

function resetMediaVideoProgress(){
  if($('#mediaVideoSourceDuration')){
    $('#mediaVideoSourceDuration').hidden=true;
    $('#mediaVideoSourceDuration').textContent='';
  }
}
