// Test for a meaningful value without changing code indentation, tabs,
// Markdown hard breaks, CRLF sequences or the final newline.
function copyContent(value) {
  const text = String(value ?? '');
  return /\S/.test(text) ? text : '';
}

function attachmentFilePath(item) {
  if (!item) return '';
  return copyContent(item.path || item.filePath);
}

function recordFromNoteBackup(note, settings, id) {
  const attachments = Array.isArray(note?.attachments) ? note.attachments : [];
  const files = attachments.map(attachmentFilePath).filter(Boolean);
  const firstImage = attachments.find((item) => item?.kind === 'image' && (item.preview || item.dataUrl || item.path));
  const content = copyContent(note?.content) || copyContent(note?.title);
  const hasOnlyImages = files.length && attachments.every((item) => item?.kind === 'image');
  return {
    id,
    createdAt: Date.now(),
    retentionDays: Number(settings?.retentionDays || 30),
    type: files.length ? (hasOnlyImages ? 'image' : 'file') : 'text',
    content: content || (hasOnlyImages ? '图片内容' : (files.length ? files.join('\n') : '收藏备份')),
    preview: firstImage?.preview || firstImage?.dataUrl || (firstImage?.path ? `file:///${String(firstImage.path).replace(/\\/g, '/')}` : ''),
    files,
    sizeText: files.length ? `${files.length} 个附件` : '',
    sourceNoteId: note?.id || '',
    source: 'deleted-note-backup',
  };
}

if (typeof module !== 'undefined') module.exports = { copyContent, recordFromNoteBackup };
