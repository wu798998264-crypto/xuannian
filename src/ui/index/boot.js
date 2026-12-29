bindHoverPreview();
async function startClipboardWatcher(){
  if(window.nativeAPI?.onClipboardRecords) return;
  clearInterval(state.clipboardWatcherTimer);
  await captureClipboardNow(false);
  state.clipboardWatcherTimer=setInterval(()=>captureClipboardNow(false), 1800);
}
async function captureClipboardNow(showToast){
  if(window.nativeAPI?.captureSystemClipboard){
    const added=await window.nativeAPI.captureSystemClipboard();
    if(showToast) toast(added ? '已读取并写入剪切板' : '未检测到新的可读取内容');
    return !!added;
  }
  if(window.nativeAPI?.onClipboardRecords) return false;
  try{
    const text=await api.readSystemClipboard();
    const value=copyContent(text);
    if(!value) return false;
    const digest=`${inferType(value)}::${value}`;
    if(state.lastClipboardDigest===digest || state.records.some(r=>r.type!=='image' && r.content===value)) return false;
    state.lastClipboardDigest=digest;
    state.records=await api.addRecord({type:inferType(value),content:value});
    renderClipboard();
    if(showToast) toast('已读取并写入剪切板');
    return true;
  }catch(err){
    if(showToast) toast('读取系统剪切板失败，请确认浏览器权限');
    return false;
  }
}

init();
