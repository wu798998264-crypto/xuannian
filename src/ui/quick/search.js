function normalizedSearch(){
  return String(state.quickSearch || '').trim().toLowerCase();
}
function attachmentSearchText(attachments=[]){
  return (attachments || []).map(item=>[item?.name,item?.path,item?.ext,item?.kind].filter(Boolean).join(' ')).join(' ');
}
const quickRecordSearch = createTextSearch(item => {
  const files = Array.isArray(item.files) ? item.files.join(' ') : '';
  return [[recordLabels[recordType(item)], item.content, item.sizeText, files].filter(Boolean).join(' ')];
});
const quickNoteSearch = createTextSearch(item => [
  [visibleNoteTitle(item.title), item.content, item.note, attachmentSearchText(item.attachments)].filter(Boolean).join(' ')
]);
function renderRecordThumbs(item){
  const files=(Array.isArray(item?.files) ? item.files : []).filter(Boolean).slice(0,8);
  if(files.length){
    return `<div class="record-thumbs">${files.map(filePath=>{
      const name=escapeHtml(pathFileName(filePath));
      const src=escapeHtml(fileUrlFromPath(filePath));
      if(isImageAttachmentPath(filePath)){
        return `<span class="record-thumb image-only" data-attachment-path="${escapeHtml(filePath)}"><img class="quick-previewable" loading="lazy" data-preview-image="${src}" src="${src}" alt="${name}"></span>`;
      }
      if(isVideoAttachmentPath(filePath)){
        return `<span class="record-thumb" data-attachment-path="${escapeHtml(filePath)}">${videoThumbMarkup(src)}<span class="record-thumb-name">${name}</span></span>`;
      }
      const ext=escapeHtml((String(name).split('.').pop() || (isFolderLikePath(filePath)?'folder':'file')).slice(0,6));
      return `<span class="record-thumb" data-attachment-path="${escapeHtml(filePath)}"><span class="file-thumb">${ext}</span><span class="record-thumb-name">${name}</span></span>`;
    }).join('')}</div>`;
  }
  if(item?.type==='image' && item.preview){
    const src=escapeHtml(item.preview);
    return `<img class="thumb quick-previewable" loading="lazy" data-preview-image="${src}" src="${src}" alt="">`;
  }
  return '';
}
function applyTheme(theme){
  const systemDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const actual = theme === 'system' ? (systemDark ? 'dark' : 'light') : (theme || 'light');
  document.body.classList.toggle('dark', actual === 'dark');
}
function applySettings(settings={}){
  state.settings = { ...(state.settings || {}), ...(settings || {}) };
  applyTheme(state.settings.theme || 'light');
}
