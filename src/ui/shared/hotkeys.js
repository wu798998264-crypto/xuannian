function normalizeHotkey(value){
  if(macKeys) return macKeys.normalize(value);
  const raw=String(value || '').trim();
  if(!raw) return '';
  const parts=raw.split('+').map(x=>x.trim()).filter(Boolean);
  const mods=[];
  let key='';
  parts.forEach(part=>{
    const low=part.toLowerCase();
    if(['ctrl','control'].includes(low)) mods.push('Ctrl');
    else if(['cmd','command','meta','win'].includes(low)) mods.push('Meta');
    else if(low==='alt' || low==='option') mods.push('Alt');
    else if(low==='shift') mods.push('Shift');
    else if(low==='space' || low==='spacebar' || low==='空格') key='Space';
    else if(low==='wheel' || low==='mousewheel' || low==='滚轮') key='Wheel';
    else if(low==='mouseleft' || low==='leftclick' || low==='左键') key='MouseLeft';
    else if(low==='mouseright' || low==='rightclick' || low==='右键') key='MouseRight';
    else if(low==='mousemiddle' || low==='middleclick' || low==='中键') key='MouseMiddle';
    else key=part.length===1 ? part.toUpperCase() : part;
  });
  const ordered=['Ctrl','Meta','Alt','Shift'].filter(x=>mods.includes(x));
  return [...new Set(ordered), key].filter(Boolean).join('+');
}

function modifiedKey(event,key){
  return [event.ctrlKey && 'Ctrl', event.metaKey && 'Meta', event.altKey && 'Alt', event.shiftKey && 'Shift',key].filter(Boolean).join('+');
}
function hotkeyEventName(event){
  if(macKeys) return macKeys.eventName(event);
  const key=event.code==='Space' || event.key===' ' || event.key==='Spacebar' ? 'Space' : String(event.key || '');
  return modifiedKey(event,key.length===1 ? key.toUpperCase() : key);
}
function wheelHotkeyEventName(event){
  return modifiedKey(event,'Wheel');
}
function mouseHotkeyEventName(event){
  const button=['MouseLeft','MouseMiddle','MouseRight'][event.button];
  return button ? modifiedKey(event,button) : '';
}
