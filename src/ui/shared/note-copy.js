function parseFilePathsFromText(value){
  return String(value || '').split(/\r?\n/).map(item=>item.trim()).filter(item=>/^[a-zA-Z]:[\\/]/.test(item) || /^\\\\/.test(item) || (window.nativeAPI?.platform==='darwin' && /^\/[^/]/.test(item)));
}
function attachmentDisplayRank(item){
  if(item?.kind==='image') return 0;
  if(item?.kind==='video') return 1;
  if(item?.kind==='audio') return 2;
  return item?.kind==='folder' || isFolderLikePath(item?.path || item?.name) ? 3 : 4;
}

function noteFilePathsForCopy(note){
  const paths=(note?.attachments || []).filter(item=>item?.path).map(item=>item.path);
  if(paths.length) return [...new Set(paths)];
  const source=note?.sourceRecordId ? state.records.find(item=>item.id===note.sourceRecordId) : null;
  const files=recordFiles(source);
  const fromFile=source?.type==='file' || source?.fileBacked===true;
  const explicit=fromFile || files.some(file=>!isImageAttachmentPath(file)) ? files : [];
  // A slash-prefixed command such as "/翻译" is ordinary text on macOS.
  const infer=window.nativeAPI?.platform!=='darwin' || fromFile || note?.type==='file';
  return [...new Set([...explicit,...(infer ? parseFilePathsFromText(note?.content) : [])])];
}
function noteImageSourceForCopy(note){
  const image=(note?.attachments || []).find(item=>item?.kind==='image' && (item.dataUrl || item.preview || item.path));
  if(image) return attachmentImageSrc(image);
  const sourceRecord=note?.sourceRecordId ? state.records.find(item=>item.id===note.sourceRecordId) : null;
  if(sourceRecord?.type==='image' && sourceRecord.preview) return sourceRecord.preview;
  return '';
}

function noteDisplayContent(item){
  const content=String(item?.content || '').trim();
  if(!content) return '';
  const sourceRecord=item?.sourceRecordId ? state.records.find(record=>record.id===item.sourceRecordId) : null;
  const sourceContent=String(sourceRecord?.content || '').trim();
  if(sourceRecord?.type==='image' && (content==='图片内容' || content===sourceContent)) return '';
  if(sourceRecord?.type==='file' && (content===sourceContent || parseFilePathsFromText(content).length>0)) return '';
  return content;
}

function recordFiles(record){
  const files=record?.files;
  if(Array.isArray(files) && files.length) return files.filter(path=>typeof path==='string' && path);
  return record?.type==='file' ? parseFilePathsFromText(record.content) : [];
}

function stickyNoteForRecord(recordId){
  return state.stickyNotes?.find(note=>note.sourceRecordId===recordId) || null;
}

function isRecordPinned(recordId){
  const note=stickyNoteForRecord(recordId);
  return !!note && (state.pinnedStickyIds || state.pinnedIds).has(note.id);
}

function notePayloadFromRecord(record,projectId,title=''){
  const files=recordFiles(record);
  const attachments=files.map(attachmentFromPath);
  if(record.type==='image' && record.preview && !attachments.length){
    attachments.push({kind:'image',name:'剪切板图片',dataUrl:record.preview});
  }
  const text=copyContent(record.content);
  const caption=text!=='图片内容' && !files.includes(text) ? text : '';
  const content=['image','file'].includes(record.type) ? caption : (record.content || '');
  return {projectId,type:'text',title:String(title || '').trim(),content,note:'',attachments,sourceRecordId:record.id};
}

function stickyPayloadFromRecord(record,projectId=state.stickyProjects[0]?.id || ''){
  const {content,attachments,sourceRecordId}=notePayloadFromRecord(record,projectId);
  return {projectId,title:'便签',content,attachments,sourceRecordId,ordinary:true};
}

function colorCodeFromText(text=''){
  const value=String(text || '').trim();
  const match=value.match(/^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  return match ? `#${match[1]}` : '';
}

function visibleNoteTitle(title=''){
  const value=String(title || '').trim();
  return value === '未命名收藏' ? '' : value;
}
