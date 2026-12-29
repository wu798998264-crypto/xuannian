const recordLabels = Object.freeze({text:'文本', image:'图片', link:'链接', file:'文件'});
function recordType(row) {
  return typeof row.type === 'string' && Object.hasOwn(recordLabels, row.type) ? row.type : 'text';
}

function escapeHtml(str=''){ return String(str).replace(/[&<>'"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[m])); }
function isImageAttachmentPath(value=''){
  return /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(String(value).split('?')[0]);
}
function isVideoAttachmentPath(value=''){
  return /\.(mp4|mov|m4v|avi|mkv|webm|wmv|flv|mpeg|mpg)$/i.test(String(value).split('?')[0]);
}
function isAudioAttachmentPath(value=''){
  return /\.(mp3|wav|m4a|aac|flac|ogg|wma)$/i.test(String(value).split('?')[0]);
}
function attachmentKindFromPath(value=''){
  if(isImageAttachmentPath(value)) return 'image';
  if(isVideoAttachmentPath(value)) return 'video';
  if(isAudioAttachmentPath(value)) return 'audio';
  return 'file';
}

function attachmentFromPath(filePath){
  const value=String(filePath || '');
  return {kind:attachmentKindFromPath(value), name:value.split(/[\\/]/).pop() || '附件', path:value, ext:(value.split('.').pop() || '').toLowerCase()};
}
