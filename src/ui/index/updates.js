function hasNewerUpdateVersion(update=state.update){
  return !!update?.version&&isNewerRelease(update.version,update.currentVersion);
}

function effectiveUpdateStatus(update=state.update){
  const status=update?.status||'idle';
  if(hasNewerUpdateVersion(update)&&!['checking','downloading','downloaded'].includes(status)&&!(status==='error'&&update?.retryAction==='download')) return 'available';
  return status;
}

function applyUpdateState(nextState){
  if(!nextState||typeof nextState!=='object') return false;
  const currentRevision=Math.max(0,Number(state.update?.revision||0));
  const nextRevision=Math.max(0,Number(nextState.revision||0));
  if(currentRevision&&nextRevision&&nextRevision<currentRevision) return false;
  state.update={...state.update,...nextState};
  return true;
}

function renderUpdateNav(){
  const button=$('#updateNavBtn');
  if(!button) return;
  const status=effectiveUpdateStatus();
  const hasUpdate=hasNewerUpdateVersion() || (!!state.update?.version && ['available','downloading','downloaded','error'].includes(status));
  button.classList.toggle('has-update',hasUpdate);
  const version=state.update?.version ? ` ${state.update.version}` : '';
  const titles={
    idle:'检查更新',checking:'正在检查更新',current:'当前已是最新版本',available:`发现新版本${version}`,
    downloading:`正在下载更新 ${Math.round(Number(state.update?.percent||0))}%`,downloaded:'更新已下载',error:'更新失败，点击重试'
  };
  button.title=titles[status] || '检查更新';
  button.setAttribute('aria-label',button.title);
}

function updateStatusText(){
  const status=effectiveUpdateStatus();
  const availableMessage=`发现新版本${state.update?.version?` ${state.update.version}`:''}`;
  const map={idle:'点击检查是否有新版本',checking:'正在连接更新服务器…',current:'当前已是最新版本',available:availableMessage,downloading:state.update?.message || '正在下载更新…',downloaded:state.update?.message || '更新已下载',error:state.update?.message || '检查更新失败'};
  return map[status] || '点击检查更新';
}

function showUpdateDialog(){
  const update=state.update || {};
  const status=effectiveUpdateStatus(update);
  const progress=Math.max(0,Math.min(100,Number(update.percent||0)));
  const busy=['checking','downloading'].includes(status);
  const available=status==='available';
  const retryDownload=status==='error'&&update.retryAction==='download'&&!!update.version;
  const downloaded=status==='downloaded';
  const actionText=downloaded ? (update.manualInstall?(update.platform==='darwin'?'打开安装包':'打开下载位置'):'重启并安装') : (retryDownload?'重试下载':(available?'下载更新':'检查更新'));
  const showAction=!busy && (update.supported!==false || status==='downloaded');
  showModal(`
    <div data-update-dialog>
      <div class="modal-header"><h3>软件更新</h3><button class="modal-close" id="closeModal">×</button></div>
      <div class="update-version-line"><b>玄念 ${escapeHtml(update.currentVersion || '9.4.1')}</b><span>${hasNewerUpdateVersion(update)?`最新版本 ${escapeHtml(update.version)}`:'稳定更新通道'}</span></div>
      <div class="modal-message">${escapeHtml(updateStatusText())}</div>
      <p class="update-network-tip">启动后自动检查更新。下载中断后可以续传，安装前会再次校验文件。</p>
      ${busy||downloaded?`<div class="update-progress"><span style="width:${downloaded?100:progress}%"></span></div>`:''}
      ${update.releaseNotes?`<div class="update-notes">${escapeHtml(update.releaseNotes)}</div>`:''}
      ${update.portable?'<p class="muted">便携版只会下载 Windows 便携文件，不会替换当前正在运行的文件；下载完成后请从下载位置运行新版本。</p>':(update.manualInstall&&update.platform==='darwin'?'<p class="muted">当前 macOS 包未使用 Apple Developer ID 正式签名，将只下载与本机芯片匹配的 DMG，不会下载 Windows 文件。</p>':'<p class="muted">更新只替换程序文件，不会删除剪切板记录、收藏及转存附件。安装完成需要重启玄念一次。</p>')}
      <button class="ghost-btn update-repository-link" id="openUpdateRepository">打开最新正式版下载页</button>
      <div class="modal-actions"><button class="ghost-btn" id="cancelUpdateModal">${busy?'后台继续':'稍后'}</button>${showAction?`<button class="black-btn" id="runUpdateAction">${actionText}</button>`:''}</div>
    </div>`);
  $('#closeModal').onclick=closeModal;
  $('#cancelUpdateModal').onclick=closeModal;
  $('#openUpdateRepository').onclick=()=>api.openExternal('https://github.com/wu798998264-crypto/xuannian/releases/latest');
  if($('#runUpdateAction')) $('#runUpdateAction').onclick=runUpdateAction;
}

async function runUpdateAction(){
  const status=effectiveUpdateStatus();
  if(status==='downloaded'){
    const action=$('#runUpdateAction');
    if(action?.disabled) return;
    if(action){ action.disabled=true; action.textContent='正在校验…'; }
    try {
      const launched=await api.installUpdate();
      if(launched && state.update?.manualInstall && $('#modalBox [data-update-dialog]')) closeModal();
      if(!launched) toast(state.update?.message||'更新尚未开始，请检查资料保存状态和安装包');
    } catch {
      toast('安装未启动，请重新检查更新。');
    } finally {
      if(action?.isConnected) showUpdateDialog();
    }
    return;
  }
  if(['checking','downloading'].includes(status)) return;
  const shouldDownload=status==='available'||(status==='error'&&state.update?.retryAction==='download'&&!!state.update?.version);
  state.update={...state.update,status:shouldDownload?'downloading':'checking',message:shouldDownload?'正在下载更新…':'正在检查更新…',percent:0};
  renderUpdateNav();
  showUpdateDialog();
  try {
    const next=shouldDownload ? await api.downloadUpdate() : await api.checkForUpdates();
    if(next) applyUpdateState(next);
  } catch {
    state.update={...state.update,status:'error',retryAction:shouldDownload?'download':'check',message:'更新服务暂时未响应，请重试。'};
  }
  renderUpdateNav();
  if($('#modalBox [data-update-dialog]')) showUpdateDialog();
}
