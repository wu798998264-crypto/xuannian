const onboardingKeys={
  firstRun:'xuannian.onboarding.first-run.v1',
  quickContext:'xuannian.onboarding.quick-context.v1',
  page:view=>`xuannian.onboarding.page.${view}.v1`,
};
const pageCoachCopy={
  clipboard:{title:'剪切板',text:'复制或剪切文字、图片和文件后，内容会自动出现在这里。'},
  notes:{title:'收藏',text:'单击收藏条可复制内容。按住上下拖动，松手即可保存顺序。拖到左侧分类可更改归类。'},
  search:{title:'全盘查找',text:'输入文件名即可查看本机文件和文件夹。'},
  stickies:{title:'便签',text:'新建便签后点击置顶，可以把参考文字或图片留在桌面上。'},
};
let pageCoachActionHandler=null;
let pageCoachTimer=null;
function hidePageCoach(){
  clearTimeout(pageCoachTimer);
  pageCoachTimer=null;
  $('#pageCoach')?.classList.remove('show');
  pageCoachActionHandler=null;
}
function showCoach({title,text,actionLabel='',onAction=null}){
  const coach=$('#pageCoach');
  if(!coach) return;
  $('#pageCoachTitle').textContent=title;
  $('#pageCoachText').textContent=text;
  const action=$('#pageCoachAction');
  action.textContent=actionLabel;
  action.hidden=!actionLabel;
  pageCoachActionHandler=onAction;
  coach.classList.add('show');
}
function showPageCoach(view,force=false){
  const copy=pageCoachCopy[view];
  if(!copy){
    hidePageCoach();
    return;
  }
  const key=onboardingKeys.page(view);
  if(!force&&localStorage.getItem(key)==='seen') return;
  localStorage.setItem(key,'seen');
  showCoach(copy);
}
function registerClipboardLearningEvent(previousTopId,nextTopId){
  if(!nextTopId||nextTopId===previousTopId||localStorage.getItem(onboardingKeys.quickContext)==='seen') return;
  if(state.view!=='clipboard') return;
  state.clipboardLearningCount+=1;
  if(state.clipboardLearningCount<3) return;
  localStorage.setItem(onboardingKeys.quickContext,'seen');
  const hotkey=hotkeyDisplay(state.settings.quickMenuHotkey||'Ctrl+Alt+X');
  showCoach({
    title:'更快找回刚才的内容',
    text:`按 ${hotkey} 可以在鼠标旁打开快捷窗口，点击内容即可复制或自动粘贴。`,
    actionLabel:'立即体验',
    onAction:()=>window.nativeAPI?.showQuickPanel?.(),
  });
}
function iconSvg(name){
  const map={
    copy:'<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h9"></path></svg>',
    star:'<svg viewBox="0 0 24 24"><path d="m12 3 2.7 5.46 6.03.88-4.36 4.24 1.03 5.98L12 16.7l-5.4 2.86 1.03-5.98L3.27 9.34l6.03-.88L12 3Z"></path></svg>',
    bookmark:'<svg viewBox="0 0 24 24"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-3.5L6 20V5a1 1 0 0 1 1-1Z"></path></svg>',
    delete:'<svg viewBox="0 0 24 24"><path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path></svg>',
    pin:'<svg viewBox="0 0 24 24"><path d="M9 4h6"></path><path d="M10 4l1 6-4 4v2h10v-2l-4-4 1-6"></path><path d="M12 16v5"></path></svg>',
    pinOff:'<svg viewBox="0 0 24 24"><path d="m3 3 18 18"></path><path d="M9 4h6"></path><path d="M10 4l1 6-2.2 2.2"></path><path d="M14.6 14.6H17v-2l-4-4 1-4"></path><path d="M12 16v5"></path></svg>',
    sort:'<svg viewBox="0 0 24 24"><path d="M8 6h12"></path><path d="M8 12h12"></path><path d="M8 18h12"></path><path d="M4 6h.01"></path><path d="M4 12h.01"></path><path d="M4 18h.01"></path></svg>',
    more:'<svg viewBox="0 0 24 24"><path d="M12 5h.01"></path><path d="M12 12h.01"></path><path d="M12 19h.01"></path></svg>',
    edit:'<svg viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"></path></svg>',
    reclassify:'<svg viewBox="0 0 24 24"><path d="M4 6h6l2 2h8v10a2 2 0 0 1-2 2H4Z"></path><path d="m14 12 2 2 4-4"></path></svg>',
    mic:'<svg viewBox="0 0 24 24"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z"></path><path d="M19 11a7 7 0 0 1-14 0"></path><path d="M12 18v3"></path><path d="M8 21h8"></path></svg>',
    idea:'<svg viewBox="0 0 24 24"><path d="M9 18h6"></path><path d="M10 22h4"></path><path d="M8 14c-1.7-1.2-3-3.3-3-5.6A7 7 0 1 1 19 8.4c0 2.3-1.3 4.4-3 5.6-.5.4-1 1.1-1 1.8V16H9v-.2c0-.7-.5-1.4-1-1.8Z"></path></svg>',
    paperclip:'<svg viewBox="0 0 24 24"><path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.5-9.5a4 4 0 0 1 5.7 5.7l-9.6 9.6a2 2 0 0 1-2.8-2.8l8.9-8.9"></path></svg>',
    camera:'<svg viewBox="0 0 24 24"><path d="M14.5 4 16 7h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h3l1.5-3h5Z"></path><circle cx="12" cy="13" r="3.5"></circle></svg>',
    play:'<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"></path></svg>',
    pause:'<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7z"></path><path d="M13 5h4v14h-4z"></path></svg>',
    scissors:'<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M20 4 8.1 15.9"></path><path d="M14.5 14.5 20 20"></path><path d="M8.1 8.1 12 12"></path></svg>',
    chevronDown:'<svg viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"></path></svg>',
    screenshot:'<svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M16 3h3a2 2 0 0 1 2 2v3"></path><path d="M8 21H5a2 2 0 0 1-2-2v-3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path><path d="M8 12h8"></path><path d="M12 8v8"></path></svg>'
  };
  return map[name] || '';
}
