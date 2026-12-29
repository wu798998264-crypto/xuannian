// Keep the original string references. Two PNGs can have identical headers
// and size even when their pixels differ.
function attachmentIdentity(item){
  if(item?.path){
    return window.nativeAPI?.platform==='win32' ? item.path.replace(/\//g,'\\').toLowerCase() : item.path;
  }
  return item?.dataUrl || item?.preview || item;
}

function appendAttachments(target,items){
  const seen=new Set(target.map(attachmentIdentity));
  const before=target.length;
  for(const item of items || []){
    if(!item || !(item.path || item.dataUrl || item.preview || item.files?.length)) continue;
    const key=attachmentIdentity(item);
    if(seen.has(key)) continue;
    seen.add(key);
    target.push(item);
  }
  return target.length-before;
}

function attachmentSnapshot(items){
  return items.map(item=>[item?.name,item?.kind,item?.path,item?.size,item?.mime,item?.preview,item?.dataUrl]);
}

function attachmentsChanged(items,previous){
  return items.length!==previous.length || attachmentSnapshot(items).some((values,index)=>
    values.some((value,key)=>value!==previous[index][key]));
}

function fileToDataUrl(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=reader.onabort=()=>reject(reader.error || new Error('读取附件失败'));
    reader.readAsDataURL(file);
  });
}

async function browserAttachments(files,{imageOnly=false}={}){
  const result=[];
  for(const file of new Set(Array.from(files || []))){
    if(!file) continue;
    const mime=String(file.type || '');
    const path=window.nativeAPI?.getPathForFile?.(file) || file.path || '';
    const name=file.name || (imageOnly ? '图片.png' : '附件');
    const kind=/^(image|audio|video)\//.exec(mime)?.[1] || attachmentKindFromPath(path || name);
    if(imageOnly && kind!=='image') continue;
    const dataUrl=path ? '' : await fileToDataUrl(file);
    result.push({kind,name,size:file.size,mime,path,dataUrl,ext:(name.split('.').pop() || '').toLowerCase()});
    if(imageOnly) break;
  }
  return result;
}

// Chromium exposes the same paste twice via FileList and DataTransferItemList.
// Read only one view while the event owns the data. A normal text paste must
// stay synchronous and must never pick up a subsequent system clipboard change.
async function pastedAttachments(event,options){
  const data=event.clipboardData;
  const files=data?.files?.length ? Array.from(data.files) : Array.from(data?.items || [])
    .filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);
  if(files.length){
    event.preventDefault();
    return browserAttachments(files,options);
  }
  if(data?.getData?.('text/plain') || Array.from(data?.types || []).includes('text/plain')) return [];
  const payload=await window.nativeAPI?.readClipboardPayload?.();
  if(payload?.type==='files' && Array.isArray(payload.files)){
    return payload.files.filter(file=>typeof file==='string' && file).map(attachmentFromPath);
  }
  if(payload?.type==='image' && payload.dataUrl){
    return [{kind:'image',name:'粘贴图片-'+Date.now()+'.png',dataUrl:payload.dataUrl}];
  }
  return [];
}

const readingAttachments=new WeakMap();
function attachmentReadPending(target){
  if(!readingAttachments.get(target)) return false;
  toast('附件正在读取，请稍候');
  return true;
}

async function receiveAttachments(target,read,commit){
  readingAttachments.set(target,(readingAttachments.get(target) || 0)+1);
  try{
    let items;
    try{ items=await read(); }
    catch{ toast('无法读取附件，请检查文件后重试'); return 0; }
    return items?.length ? commit(items) : 0;
  }finally{
    readingAttachments.set(target,readingAttachments.get(target)-1);
  }
}
