function receiveEditorAttachments(read){
  const target=state.attachments;
  return receiveAttachments(target,read,items=>{
    if(target!==state.attachments || !state.edit || state.saving) return 0;
    const added=appendAttachments(target,items);
    if(added){ sentAttachments=null; rememberEdit(); render(); }
    return added;
  });
}
function addBrowserFiles(files){
  return receiveEditorAttachments(()=>browserAttachments(files));
}
async function copyText(event){
  event?.stopPropagation?.();
  const text=copyContent(state.note?.content);
  if(!text) return;
  const ok=await api.copyText?.(text);
  toast(ok===false?'复制失败':'文字已复制');
}
function selectedTextInElement(el){
  const selection=window.getSelection?.();
  if(!selection || selection.rangeCount<1) return '';
  const text=copyContent(selection.toString());
  if(!text) return '';
  const range=selection.getRangeAt(0);
  const node=range.commonAncestorContainer;
  const root=node?.nodeType===Node.ELEMENT_NODE ? node : node?.parentElement;
  return root && el?.contains(root) ? text : '';
}
async function copySelectedText(event){
  const selected=selectedTextInElement(event?.currentTarget);
  if(!selected) return;
  event.preventDefault();
  event.stopPropagation();
  const ok=await api.copyText?.(selected);
  toast(ok===false?'复制失败':'选段已复制');
}
