// Store only the field the user touched. A quick theme change cannot
// replay stale shortcuts, paths or retention values from an older window.
const pendingDisplaySettings = new Map();
async function changeDisplaySetting(key, value) {
  const request = {};
  pendingDisplaySettings.set(key, request);
  const show = next => {
    if (key === 'theme') applyTheme(next || 'light');
    else $$('[data-shot-hide-window]').forEach(input => { input.checked = !!next; });
  };
  show(value);
  try {
    const result = await api.saveSettings({ [key]: value });
    if (Object.hasOwn(result, key)) state.settings[key] = result[key];
    if (result.__error) throw Error(result.__error);
  } catch (error) {
    if (pendingDisplaySettings.get(key) === request) {
      show(state.settings[key]);
      await showInfoModal({ title: '设置未保存', message: error.message || '请检查资料目录权限后重试。' });
    }
  } finally {
    if (pendingDisplaySettings.get(key) === request) pendingDisplaySettings.delete(key);
  }
}

function applyTheme(theme){
  const actual=theme==='system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  document.body.classList.toggle('dark', actual==='dark');
  api.setNativeTheme(actual);
  if($('#settingTheme')) $('#settingTheme').value=theme;
}
function applyAlwaysTop(enabled){
  const btn=$('#settingAlwaysTop');
  if(btn){
    btn.classList.toggle('active', !!enabled);
    btn.textContent=enabled ? '开启' : '关闭';
  }
  const pin=$('#windowPinBtn');
  if(pin){
    pin.classList.toggle('active', !!enabled);
    pin.title=enabled ? '已置顶，点击取消' : '窗口置顶';
  }
}
async function toggleAlwaysTop(){
  const next=!state.settings.alwaysOnTop; const actual=await api.setAlwaysOnTop(next); state.settings.alwaysOnTop=actual; applyAlwaysTop(actual); toast(actual?'窗口已置顶':'窗口已取消置顶');
}
async function bindOpenAtLoginSetting(){
  const native=window.nativeAPI;
  if(!native?.getOpenAtLogin || !['win32','darwin'].includes(native.platform)) return;
  const input=$('#settingOpenAtLogin');
  $('#loginItemSetting').hidden=false;
  try {
    input.checked=await native.getOpenAtLogin();
    input.disabled=false;
  } catch {
    toast('无法读取开机自启动设置');
    return;
  }
  input.addEventListener('change', async()=>{
    const enabled=input.checked;
    input.disabled=true;
    try {
      const result=await native.setOpenAtLogin(enabled);
      input.checked=result.enabled;
      toast(result.requiresApproval?'请在系统设置的「登录项」中允许玄念启动':(enabled?'已开启开机自启动':'已关闭开机自启动'));
    } catch {
      input.checked=!enabled;
      toast('开机自启动设置未保存，请检查系统登录项后重试');
    } finally {
      input.disabled=false;
    }
  });
}

function setHotkeyField(input,value,editing=false){
  input.value=macKeys ? macKeys.display(value) : value;
  if(macKeys){
    input.readOnly=true;
    input.placeholder=macKeys.display(DEFAULT_HOTKEY_VALUES[input.id]);
    input.dataset.edited=editing?'1':'';
    input.title=input.value;
  }
}

function renderHotkeys(force=false){
  for(const [id,key] of Object.entries(hotkeyFields)){
    const input=document.getElementById(id);
    if(!force && input.dataset.edited) continue;
    setHotkeyField(input,state.settings[key] || DEFAULT_HOTKEY_VALUES[id]);
  }
  if(macKeys && window.nativeAPI?.getShortcutIssues){
    window.nativeAPI.getShortcutIssues().then(issues=>{
      const warning=$('#shortcutIssues');
      warning.textContent=Object.values(issues).join(' ');
      warning.hidden=!warning.textContent;
    }).catch(()=>{});
  }
}

function renderSettings(){
  $('#settingStorage').value=state.settings.storagePath || '';
  $('#settingMediaDownloadPath').value=state.settings.mediaDownloadPath || state.media.downloadPath || '';
  $('#settingMediaFavoritePath').value=state.settings.mediaFavoritePath || state.media.favoritePath || '';
  $('#settingRetention').value=state.settings.retentionDays || 30;
  renderHotkeys();
  $$('[data-shot-hide-window]').forEach(input=>{ input.checked=!!state.settings.hideWindowOnScreenshot; });
  if($('#settingTheme')){
    $('#settingTheme').value=state.settings.theme || 'light';
    $('#settingTheme').onchange=e=>changeDisplaySetting('theme',e.target.value);
  }
  applyAlwaysTop(!!state.settings.alwaysOnTop);
}

function resetAllHotkeyInputs(){
  Object.entries(DEFAULT_HOTKEY_VALUES).forEach(([targetId,value])=>{
    const input=document.getElementById(targetId);
    if(input) setHotkeyField(input,value,true);
  });
  toast('快捷键已恢复默认，保存设置后生效');
}

function bindShotOptionControls(){
  $$('.shot-icon').forEach(el=>{ el.innerHTML=iconSvg('scissors'); });
  $$('[data-shot-menu]').forEach(btn=>{
    if(btn.dataset.bound) return;
    btn.dataset.bound='1';
    btn.addEventListener('click', (event)=>{
      event.stopPropagation();
      const wrap=btn.closest('.shot-actions');
      $$('.shot-actions').forEach(item=>{ if(item!==wrap) item.classList.remove('open'); });
      wrap?.classList.toggle('open');
    });
  });
  $$('[data-shot-hide-window]').forEach(input=>{
    input.checked=!!state.settings.hideWindowOnScreenshot;
    if(input.dataset.bound) return;
    input.dataset.bound='1';
    input.addEventListener('change',()=>changeDisplaySetting('hideWindowOnScreenshot',input.checked));
  });
}
async function browseStoragePath(){
  if(window.nativeAPI?.selectStorageFolder){
    const selected=await window.nativeAPI.selectStorageFolder($('#settingStorage').value || state.settings.storagePath || '');
    if(selected) $('#settingStorage').value=selected;
    return;
  }
  toast('预览环境已禁用文件夹浏览，请手动输入路径或在桌面版中选择');
}

async function exportUserDataPackage(){
  const result=await api.exportUserDataPackage?.();
  if(result?.ok){
    toast('收藏数据包已导出');
    return;
  }
  if(result?.canceled) return;
  await showInfoModal({title:'导出失败', message:result?.reason || '未能导出收藏数据包，请确认磁盘权限后重试。'});
}

async function importUserDataPackage(){
  const confirmed=await showConfirmModal({
    title:'导入收藏数据包',
    message:'导入会把数据包里的收藏分类、收藏内容和附件合并到当前玄念数据中，不会覆盖现有收藏。导入前建议先导出一份备份。',
    confirmText:'选择导入包',
  });
  if(!confirmed) return;
  const result=await api.importUserDataPackage?.();
  if(result?.ok){
    const [records,noteProjects,notes,stickyProjects,stickyNotes]=await Promise.all([
      api.getRecords(), api.getNoteProjects(), api.getNotes(), api.getStickyProjects(), api.getStickyNotes(),
    ]);
    state.records=records; state.noteProjects=noteProjects; state.notes=notes; state.stickyProjects=stickyProjects; state.stickyNotes=stickyNotes;
    renderAll();
    const counts=result.counts||{};
    toast(`收藏数据包已导入：${Number(counts.notes||0)} 条收藏，${Number(counts.projects||0)} 个分类`);
    return;
  }
  if(result?.canceled) return;
  await showInfoModal({title:'导入失败', message:result?.reason || '未能导入收藏数据包，请确认选择的是玄念导出的 zip 文件。'});
}

async function revealUserDataFolder(){
  const target=String($('#settingStorage')?.value||'').trim();
  if(target&&await api.openPath(target)) return;
  const result=await api.revealUserDataFolder?.();
  if(!result?.ok) toast(result?.reason || '无法打开数据文件夹');
}

function captureHotkeyInput(event,input){
  if(macKeys && event.key==='Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  event.stopPropagation();
  if(macKeys){
    const value=macKeys.eventName(event);
    if(value) setHotkeyField(input,value,true);
    return;
  }
  if(event.isComposing || ['Control','Alt','Shift','Meta'].includes(event.key)) return;
  if(['Process','Dead','Unidentified'].includes(event.key)) return;
  const hotkey=normalizeHotkey(hotkeyEventName(event));
  if(!hotkey) return;
  input.value=hotkey;
}

function captureLocalHotkeyInput(event,input){
  captureHotkeyInput(event,input);
}

function bindWheelHotkeyInput(input){
  if(!input || input.dataset.wheelHotkeyBound) return;
  input.dataset.wheelHotkeyBound='1';
  input.addEventListener('wheel', event=>{
    event.preventDefault();
    event.stopPropagation();
    setHotkeyField(input,normalizeHotkey(wheelHotkeyEventName(event)),true);
  }, {passive:false});
}

function bindMouseHotkeyInput(input){
  if(macKeys) return;
  if(!input || input.dataset.mouseHotkeyBound) return;
  input.dataset.mouseHotkeyBound='1';
  input.addEventListener('mousedown', event=>{
    if(event.button!==0 && event.button!==1 && event.button!==2) return;
    if(event.button===0 && document.activeElement!==input) return;
    const hotkey=normalizeHotkey(mouseHotkeyEventName(event));
    if(!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    input.value=hotkey;
  });
  input.addEventListener('contextmenu', event=>{
    if(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) event.preventDefault();
  });
  input.addEventListener('auxclick', event=>{
    if(event.button===1 && (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)) event.preventDefault();
  });
}

function hotkeyDisplay(hotkey){
  return (macKeys ? macKeys.display(hotkey) : normalizeHotkey(hotkey)).replace(/\+/g,' + ');
}

function getHotkeyConflictMessage(hotkey, options={}){
  if(macKeys) return macKeys.error(hotkey);
  const normalized=normalizeHotkey(hotkey);
  if(!normalized) return '快捷键不能为空';
  if(options.allowBareEnter && normalized==='Enter') return '';
  const parts=normalized.split('+');
  const key=parts[parts.length-1];
  const hasMod=parts.length>1;
  if(!hasMod) return '快捷键至少需要包含 Ctrl、Alt、Shift 或 Meta 中的一个修饰键';
  const reserved=new Set([
    'Ctrl+C','Ctrl+V','Ctrl+X','Ctrl+A','Ctrl+S','Ctrl+P','Ctrl+F','Ctrl+R','Ctrl+W','Ctrl+T','Ctrl+N',
    'Ctrl+Shift+I','Ctrl+Shift+J','Ctrl+Shift+C','Alt+F4','Meta+L','Ctrl+L','F5'
  ]);
  if(reserved.has(normalized)) return `快捷键 ${normalized} 与常见系统或浏览器快捷键冲突`;
  if(['F1','F5','F11','F12','Escape','Tab'].includes(key)) return `快捷键 ${normalized} 可能被系统或浏览器占用`;
  return '';
}

function getStickyLocalHotkeyConflict(entries){
  const reserved=new Set([
    'Ctrl+C','Ctrl+V','Ctrl+X','Ctrl+A','Ctrl+S','Ctrl+P','Ctrl+F','Ctrl+R','Ctrl+W','Ctrl+T','Ctrl+N',
    'Ctrl+Shift+I','Ctrl+Shift+J','Ctrl+Shift+C','Alt+F4','Meta+L','Ctrl+L','F5'
  ]);
  const seen=new Map();
  for(const entry of entries){
    const label=entry.label;
    const normalized=normalizeHotkey(entry.value);
    if(!normalized) return `${label}快捷键不能为空`;
    if(entry.type==='wheel' && normalized.split('+').pop()!=='Wheel') return `${label}快捷键需要使用鼠标滚轮`;
    if(macKeys && macKeys.error(normalized,true)) return label+'快捷键'+macKeys.error(normalized,true);
    if(!macKeys && reserved.has(normalized)) return `${label}快捷键 ${normalized} 与常见系统或浏览器快捷键冲突`;
    if(!macKeys && ['F1','F5','F11','F12','Escape','Tab'].includes(normalized.split('+').pop())) return `${label}快捷键 ${normalized} 可能被系统或浏览器占用`;
    if(seen.has(normalized)) return `${label}快捷键不能和${seen.get(normalized)}快捷键相同`;
    seen.set(normalized,label);
  }
  return '';
}

async function pruneExpiredClipboardRecords(){
  const now=Date.now();
  const kept=state.records.filter(record=>{
    if(!record.createdAt) return true;
    const days=Math.max(1, Math.min(365, Number(record.retentionDays || record.retentionDaysAtCreate || 30)));
    return Number(record.createdAt)>=now-days*24*60*60*1000;
  });
  if(kept.length!==state.records.length){
    const retained=new Set(kept.map(record=>record.id));
    const expired=state.records.filter(record=>!retained.has(record.id)).map(record=>record.id);
    state.records=await api.saveRecords(kept,expired);
  }
}

async function clearClipboardCache(){
  const ids=state.records.map(record=>record.id);
  const count=ids.length;
  const confirmed=await showConfirmModal({
    title:'清理剪切板缓存',
    message:`将清空剪切板里的全部历史记录（当前 ${count} 条），包括文本、图片、链接和文件记录。请确认剪切板里没有重要文件或信息。此操作不会影响收藏。`,
    confirmText:'确认清理',
    danger:true,
  });
  if(!confirmed) return;
  state.records=await api.saveRecords([],ids);
  renderClipboard();
  toast('剪切板缓存已清空');
}

async function saveSettings(){
  const hotkey=normalizeHotkey($('#settingHotkey').value);
  const screenshotHotkey=normalizeHotkey($('#settingScreenshotHotkey').value);
  const quickStickyHotkey=normalizeHotkey($('#settingStickyHotkey').value);
  const fileSearchHotkey=normalizeHotkey($('#settingFileSearchHotkey').value);
  const stickyMirrorHotkey=normalizeHotkey($('#settingStickyMirrorHotkey').value) || DEFAULT_HOTKEY_VALUES.settingStickyMirrorHotkey;
  const stickyRotateHotkey=normalizeHotkey($('#settingStickyRotateHotkey').value) || DEFAULT_HOTKEY_VALUES.settingStickyRotateHotkey;
  const stickyOpacityHotkey=normalizeHotkey($('#settingStickyOpacityHotkey').value) || DEFAULT_HOTKEY_VALUES.settingStickyOpacityHotkey;
  for(const [key,value] of Object.entries({quickMenuHotkey:hotkey,screenshotHotkey,quickStickyHotkey,fileSearchHotkey})){
    if(macKeys && value===normalizeHotkey(state.settings[key])) continue;
    const conflict=getHotkeyConflictMessage(value);
    if(conflict){
      await showInfoModal({title:'快捷键冲突',message:(macKeys ? macKeys.labels[key]+'快捷键，' : '')+conflict});
      return;
    }
  }
  if(!macKeys && hotkey && screenshotHotkey && hotkey===screenshotHotkey){
    await showInfoModal({title:'快捷键冲突', message:'截图快捷键不能和快捷窗口快捷键相同'});
    return;
  }
  if(!macKeys && quickStickyHotkey && [hotkey,screenshotHotkey].includes(quickStickyHotkey)){
    await showInfoModal({title:'快捷键冲突', message:'快捷新建便签快捷键不能和快捷窗口或截图快捷键相同'});
    return;
  }
  if(!macKeys && fileSearchHotkey && [hotkey,screenshotHotkey,quickStickyHotkey].includes(fileSearchHotkey)){
    await showInfoModal({title:'快捷键冲突', message:'全盘查找快捷键不能和快捷窗口、截图或快捷新建便签快捷键相同'});
    return;
  }
  const stickyLocalConflict=getStickyLocalHotkeyConflict([
    {label:'镜像',value:stickyMirrorHotkey},
    {label:'旋转',value:stickyRotateHotkey},
    {label:'透明度',value:stickyOpacityHotkey,type:'wheel'},
  ]);
  if(stickyLocalConflict){
    await showInfoModal({title:'快捷键冲突', message:stickyLocalConflict});
    return;
  }
  const retentionDays=Math.max(1, Math.min(365, Number($('#settingRetention').value || 30)));
  const previousRetentionDays=Math.max(1, Math.min(365, Number(state.settings.retentionDays || 30)));
  if(retentionDays!==previousRetentionDays){
    const direction=retentionDays>previousRetentionDays
      ? `保存时间将从 ${previousRetentionDays} 天延长到 ${retentionDays} 天。保存时间越长，剪切板图片、文件和历史记录占用的磁盘空间通常越多。`
      : `保存时间将从 ${previousRetentionDays} 天缩短到 ${retentionDays} 天。较短的保存时间会让后续剪切板记录更快被自动清理，可能出现需要的历史内容已经丢失的情况。`;
    const confirmed=await showConfirmModal({
      title:'确认剪切板保存时间',
      message:`${direction} 此设置只影响剪切板；收藏和灵感仍会永久保存。已有剪切板记录继续按录入时的保存期限处理。确定保存这个设置吗？`,
      confirmText:'确认保存',
    });
    if(!confirmed){
      $('#settingRetention').value=previousRetentionDays;
      return;
    }
  }
  const mediaDownloadPath=String($('#settingMediaDownloadPath')?.value||'').trim();
  const mediaFavoritePath=String($('#settingMediaFavoritePath')?.value||'').trim();
  const normalizedMediaDownload=mediaDownloadPath.replace(/[\\/]+$/,'').toLocaleLowerCase();
  const normalizedMediaFavorite=mediaFavoritePath.replace(/[\\/]+$/,'').toLocaleLowerCase();
  if(normalizedMediaDownload&&normalizedMediaDownload===normalizedMediaFavorite){
    await showInfoModal({title:'媒体路径不能相同',message:'媒体库临时储存路径和媒体库收藏储存路径必须分开，避免清理临时缓存时影响收藏。'});
    return;
  }
  const saved=await api.saveSettings({
    storagePath:$('#settingStorage').value,
    mediaDownloadPath,
    mediaFavoritePath,
    retentionDays,
    quickMenuHotkey:hotkey,
    screenshotHotkey,
    quickStickyHotkey,
    fileSearchHotkey,
    stickyMirrorHotkey,
    stickyRotateHotkey,
    stickyOpacityHotkey,
  }).catch(error=>({ __error:error.message || '请检查存储目录权限。' }));
  if(saved.__error){
    await showInfoModal({title:'设置未保存', message:saved.__error});
    return;
  }
  state.settings=saved;
  $('#settingRetention').value=state.settings.retentionDays;
  renderHotkeys(true);
  const mediaConfig=await api.getMediaConfig();
  state.media.downloadPath=mediaConfig?.downloadPath||state.media.downloadPath;
  state.media.favoritePath=mediaConfig?.favoritePath||state.media.favoritePath;
  if(state.view==='media') await refreshMediaLibrary({quiet:true});
  renderClipboard();
  applyTheme(state.settings.theme || 'light');
  updateFileSearchControls();
  toast('设置已保存');
}
