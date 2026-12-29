function attachmentLabel(item){
  return item?.name || item?.path?.split(/[\\/]/).pop() || '附件';
}
function renderAttachmentPreviewCard(item,index,removeAttr=''){
  const label=escapeHtml(attachmentLabel(item));
  const pathText=escapeHtml(item.path || item.mime || item.ext || '');
  const remove=removeAttr ? `<button data-${removeAttr}="${index}" title="移除">×</button>` : '';
  if(item.kind==='image' && (item.dataUrl || item.path || item.preview)){
    const src=escapeHtml(attachmentImageSrc(item));
    return `<div class="edit-attachment" data-edit-attachment-index="${index}" title="点击复制，双击打开"><img class="previewable-image" loading="lazy" data-preview-image="${src}" src="${src}" alt="${label}" />${remove}<b>${label}</b>${pathText?`<span>${pathText}</span>`:''}</div>`;
  }
  if(item.kind==='video' && (item.path || item.dataUrl)){
    const src=escapeHtml(attachmentImageSrc(item));
    return `<div class="edit-attachment" data-edit-attachment-index="${index}" title="点击复制，双击打开">${videoThumbMarkup(src)}${remove}<b>${label}</b>${pathText?`<span>${pathText}</span>`:''}</div>`;
  }
  if(item.kind==='audio' && (item.dataUrl || item.path)){
    const src=escapeHtml(item.dataUrl || attachmentImageSrc(item));
    return `<div class="edit-attachment" data-edit-attachment-index="${index}" title="点击复制，双击打开"><audio controls src="${src}"></audio>${remove}<b>${label}</b>${pathText?`<span>${pathText}</span>`:''}</div>`;
  }
  if(item.kind==='folder' || isFolderLikePath(item.path || item.name)){
    return `<div class="edit-attachment" data-edit-attachment-index="${index}" title="点击复制，双击打开">${folderThumbMarkup(item)}${remove}<b>${label}</b>${pathText?`<span>${pathText}</span>`:''}</div>`;
  }
  const ext=escapeHtml((item.ext || String(label).split('.').pop() || 'file').slice(0,8));
  return `<div class="edit-attachment" data-edit-attachment-index="${index}" title="点击复制，双击打开">${fileThumbMarkup(item,ext)}${remove}<b>${label}</b>${pathText?`<span>${pathText}</span>`:''}</div>`;
}

function sortAttachmentsForDisplay(attachments=[]){
  return [...(attachments || [])].filter(Boolean).sort((a,b)=>attachmentDisplayRank(a)-attachmentDisplayRank(b));
}
function renderNoteAttachments(attachments=[]){
  if(!attachments?.length) return '';
  return `<div class="bubble-attachments">${sortAttachmentsForDisplay(attachments).map(item=>{
    const label=escapeHtml(attachmentLabel(item));
    if(item.kind==='image' && attachmentImageSrc(item)){
      const src=escapeHtml(attachmentImageSrc(item));
      return `<span class="bubble-attachment image"${item.path?` data-attachment-path="${escapeHtml(item.path)}"`:''}><img class="previewable-image" loading="lazy" data-preview-image="${src}" src="${src}" alt="${label}" /><span>${label}</span></span>`;
    }
    if(item.kind==='video' && attachmentImageSrc(item)){
      const src=escapeHtml(attachmentImageSrc(item));
      return `<span class="bubble-attachment video"${item.path?` data-attachment-path="${escapeHtml(item.path)}"`:''}>${videoThumbMarkup(src)}<span>${label}</span></span>`;
    }
    const ext=escapeHtml((item.ext || String(label).split('.').pop() || 'file').slice(0,6));
    if(item.kind==='folder' || isFolderLikePath(item.path || item.name)){
      return `<span class="bubble-attachment folder"${item.path?` data-attachment-path="${escapeHtml(item.path)}"`:''}>${folderThumbMarkup(item)}<span>${label}</span></span>`;
    }
    return `<span class="bubble-attachment file"${item.path?` data-attachment-path="${escapeHtml(item.path)}"`:''}>${fileThumbMarkup(item,ext)}<span>${label}</span></span>`;
  }).join('')}</div>`;
}
function renderPendingNoteAttachments(){
  const wrap=$('#noteAttachmentPreview');
  if(!wrap) return;
  releaseVideoThumbnailResources(wrap);
  releaseNativeFileIconTargets(wrap);
  const items=state.pendingNoteAttachments.filter(Boolean);
  wrap.innerHTML=items.length ? `<div class="edit-attachments">${items.map((item,index)=>renderAttachmentPreviewCard(item,index,'remove-note-attachment')).join('')}</div>` : '';
  $$('[data-remove-note-attachment]').forEach(btn=>btn.onclick=()=>{
    state.pendingNoteAttachments.splice(Number(btn.dataset.removeNoteAttachment),1);
    renderPendingNoteAttachments();
  });
  bindNoteAttachmentInteractions();
  bindVideoThumbnails(wrap);
  hydrateNativeFileIcons(wrap);
}
async function openAttachment(item){
  if(!item) return false;
  if(item.path && window.nativeAPI?.openPath){
    const opened=await window.nativeAPI.openPath(item.path);
    if(opened) return true;
    return window.nativeAPI?.showItemInFolder?.(item.path);
  }
  toast('当前附件没有可打开的本地文件');
  return false;
}

async function copyAttachment(item){
  if(!item) return false;
  if(item.path && window.nativeAPI?.copyFileToClipboard){
    const copied=await window.nativeAPI.copyFileToClipboard(item.path);
    toast(copied ? '附件已复制' : '复制失败');
    return copied;
  }
  const src=attachmentImageSrc(item);
  if(item.kind==='image' && src && window.nativeAPI?.copyImage){
    const copied=await window.nativeAPI.copyImage(src);
    toast(copied ? '图片已复制' : '复制失败');
    return copied;
  }
  const copied=await api.copyText(attachmentLabel(item));
  toast(copied ? '附件名称已复制' : '复制失败');
  return copied;
}
function bindAttachmentCardInteractions(cards, resolveItem, removeSelector=''){
  cards.forEach(card=>{
    if(card.dataset.attachmentBound) return;
    card.dataset.attachmentBound='1';
    let clickTimer=null;
    card.addEventListener('click', (event)=>{
      if(removeSelector && event.target.closest(removeSelector)) return;
      if(event.target.closest('audio,button')) return;
      event.stopPropagation();
      clearTimeout(clickTimer);
      clickTimer=setTimeout(()=>copyAttachment(resolveItem(card)),220);
    });
    card.addEventListener('dblclick', async(event)=>{
      if(removeSelector && event.target.closest(removeSelector)) return;
      if(event.target.closest('audio,button')) return;
      event.preventDefault();
      event.stopPropagation();
      clearTimeout(clickTimer);
      await openAttachment(resolveItem(card));
    });
  });
}
function bindNoteAttachmentInteractions(){
  bindAttachmentCardInteractions(
    $$('#noteAttachmentPreview [data-edit-attachment-index]'),
    card=>state.pendingNoteAttachments[Number(card.dataset.editAttachmentIndex)],
    '[data-remove-note-attachment]'
  );
}

async function showCapturedScreenshot(result){
  if(result?.delegatedToWechat) return toast('已调用微信截图');
  if(!result?.path) return;
  state.records=await api.getRecords();
  renderClipboard();
  toast('截图已同步到剪切板');
}

async function captureAppScreenshot(){
  if(!window.nativeAPI?.captureScreenshot) return toast('预览环境不支持系统截图，请在桌面版使用');
  const result=await window.nativeAPI.captureScreenshot({forceInternal:true,hideWindow:!!state.settings.hideWindowOnScreenshot});
  await showCapturedScreenshot(result);
}
