function attachmentMarkup(item,edit=false,index=0){
  const name=escapeHtml(label(item));
  const remove=edit?`<button class="remove" data-remove="${index}">×</button>`:'';
  const cls=attachmentClass(item,edit);
  if(item?.kind==='image'&&(item.dataUrl||item.path||item.preview)) return `<div class="${cls}" data-attachment-index="${index}"><img src="${escapeHtml(src(item))}" alt="${name}" draggable="${edit?'false':'true'}">${remove}<${edit?'b':'span class="name"'}>${name}</${edit?'b':'span'}></div>`;
  if(item?.kind==='video'&&(item.dataUrl||item.path||item.preview)) return `<div class="${cls}" data-attachment-index="${index}">${videoThumb(src(item))}${remove}<${edit?'b':'span class="name"'}>${name}</${edit?'b':'span'}></div>`;
  if(isFolder(item)) return `<div class="${cls}" data-attachment-index="${index}"><span class="folder-thumb"></span>${remove}<${edit?'b':'span class="name"'}>${name}</${edit?'b':'span'}></div>`;
  const ext=escapeHtml((item?.ext||String(name).split('.').pop()||'file').slice(0,8));
  return `<div class="${cls}" data-attachment-index="${index}"><span class="${fileThumbClass(item,ext)}"><span class="file-label">${item?.kind==='group'?'FILES':ext}</span></span>${remove}<${edit?'b':'span class="name"'}>${name}</${edit?'b':'span'}></div>`;
}
function sortAttachments(list=[]){
  const rank=a=>a?.kind==='image'?0:a?.kind==='video'?1:a?.kind==='audio'?2:isFolder(a)?3:4;
  return [...list].sort((a,b)=>rank(a)-rank(b));
}
function isMediaOnlyAttachmentSet(list=[]){
  return !!list.length && list.every(item=>item?.kind==='image'||item?.kind==='video');
}
function usesFreeAttachmentGrid(list=[]){
  return list.length>6 && !isMediaOnlyAttachmentSet(list);
}
function displayAttachments(list=[]){
  return sortAttachments(list).filter(Boolean);
}
function attachmentRowsMarkup(list=[]){
  const rows=[];
  for(let i=0;i<list.length;i+=2){
    rows.push(`<div class="attachment-row">${list.slice(i,i+2).map((item,offset)=>attachmentMarkup(item,false,i+offset)).join('')}</div>`);
  }
  return rows.join('');
}
function attachmentGridMarkup(list=[]){
  return list.map((item,index)=>attachmentMarkup(item,false,index)).join('');
}
function hasImageAttachments(list=state.note?.attachments||[]){
  return (list||[]).some(item=>item?.kind==='image'&&(item.dataUrl||item.path||item.preview));
}
function rotatedImageRatio(width,height){
  const raw=Number(width)/Number(height);
  if(!(raw>0)) return 1;
  return Math.abs(Number(state.rotation)||0)%180===90 ? 1/raw : raw;
}
function normalizedRotation(){
  return ((Math.round(Number(state.rotation)||0)%360)+360)%360;
}
function imageExportNeedsTransform(){
  return normalizedRotation()!==0 || !!state.mirror;
}
function singleImageElement(){
  return $('.view-content.single-image .attachment > img:not(.native-file-icon)');
}
function updateSingleImageFit(){
  const img=singleImageElement();
  const box=$('.view-content.single-image .attachment');
  if(!img||!box||!img.naturalWidth||!img.naturalHeight) return;
  const rect=box.getBoundingClientRect();
  if(!(rect.width>0&&rect.height>0)) return;
  const rotated=Math.abs(Number(state.rotation)||0)%180===90;
  const maxWidth=rotated ? rect.height : rect.width;
  const maxHeight=rotated ? rect.width : rect.height;
  const scale=Math.min(maxWidth/img.naturalWidth,maxHeight/img.naturalHeight);
  if(!(scale>0)) return;
  img.style.setProperty('--fit-img-width',`${Math.max(1,Math.round(img.naturalWidth*scale))}px`);
  img.style.setProperty('--fit-img-height',`${Math.max(1,Math.round(img.naturalHeight*scale))}px`);
}
function attachmentElementRatio(card){
  const img=card?.querySelector?.('img:not(.native-file-icon)');
  if(img?.naturalWidth&&img?.naturalHeight){
    img.style.setProperty('--rotate-scale','1');
    return rotatedImageRatio(img.naturalWidth,img.naturalHeight);
  }
  const video=card?.querySelector?.('video');
  if(video?.videoWidth&&video?.videoHeight) return video.videoWidth/video.videoHeight;
  const value=Number(card?.style?.getPropertyValue('--item-ratio'));
  return value>0 ? value : 1;
}
function clampAttachmentRatio(value){
  const ratio=Number(value);
  if(!(ratio>0)) return 1;
  return Math.max(0.28,Math.min(4.2,ratio));
}
function syncMultiAttachmentLayout(){
  const wrap=$('.view-content.multi-attachments .attachments');
  if(!wrap) return 0;
  const rows=$$('.view-content.multi-attachments .attachment-row');
  if(!rows.length) return 1;
  const rowData=rows.map(row=>{
    const cards=Array.from(row.querySelectorAll('.attachment'));
    const ratios=cards.map(card=>clampAttachmentRatio(attachmentElementRatio(card)));
    const rowRatio=Math.max(0.28,ratios.reduce((sum,value)=>sum+value,0)||1);
    return {row,cards,ratios,rowRatio};
  });
  const maxRowRatio=Math.max(...rowData.map(item=>item.rowRatio),1);
  const rowHeight=`${100/rowData.length}%`;
  rowData.forEach(({row,cards,ratios})=>{
    row.style.setProperty('--row-height',rowHeight);
    cards.forEach((card,index)=>{
      const width=Math.max(6,Math.min(100,(ratios[index]||1)/maxRowRatio*100));
      card.style.setProperty('--item-width',`${width}%`);
      card.style.setProperty('--item-ratio',String(ratios[index]||1));
    });
  });
  const ratio=maxRowRatio/rowData.length;
  wrap.style.setProperty('--multi-ratio',String(ratio));
  return ratio;
}
function transformedImageDataUrlFromElement(img){
  if(!img || !img.naturalWidth || !img.naturalHeight) return '';
  const rotation=normalizedRotation();
  const swap=rotation===90 || rotation===270;
  const canvas=document.createElement('canvas');
  canvas.width=swap ? img.naturalHeight : img.naturalWidth;
  canvas.height=swap ? img.naturalWidth : img.naturalHeight;
  const ctx=canvas.getContext('2d');
  if(!ctx) return '';
  ctx.save();
  ctx.translate(canvas.width/2,canvas.height/2);
  if(state.mirror) ctx.scale(-1,1);
  if(rotation) ctx.rotate(rotation*Math.PI/180);
  ctx.drawImage(img,-img.naturalWidth/2,-img.naturalHeight/2,img.naturalWidth,img.naturalHeight);
  ctx.restore();
  try{return canvas.toDataURL('image/png');}catch{return '';}
}
async function imageElementForExport(item,card=null){
  const current=card?.querySelector?.('img:not(.native-file-icon)') || null;
  if(current?.complete&&current.naturalWidth) return current;
  const image=new Image();
  image.decoding='async';
  image.src=src(item);
  await new Promise(resolve=>{
    image.onload=resolve;
    image.onerror=resolve;
  });
  return image.naturalWidth ? image : null;
}
async function imageSourceForExport(item,card=null){
  if(!imageExportNeedsTransform()) return src(item);
  const img=await imageElementForExport(item,card);
  return transformedImageDataUrlFromElement(img) || src(item);
}
async function copyAttachment(item,card=null){
  if(!item) return false;
  if(item.kind==='group' && Array.isArray(item.files) && item.files.length){
    return api.copyFileToClipboard?.(item.files,'copy');
  }
  if(item.kind==='image'&&(item.dataUrl||item.path||item.preview)){
    return api.copyImage?.(await imageSourceForExport(item,card));
  }
  const filePath=filePathOf(item);
  if(filePath) return api.copyFileToClipboard?.(filePath,'copy');
  return false;
}
async function openAttachment(item){
  if(item?.kind==='group' && Array.isArray(item.files) && item.files.length){
    return api.openPath?.(item.files[0]);
  }
  const filePath=filePathOf(item);
  if(!filePath) return false;
  return api.openPath?.(filePath);
}
function toast(message){
  const el=$('#toast');
  if(!el) return;
  el.textContent=message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer=setTimeout(()=>el.classList.remove('show'),1200);
}
