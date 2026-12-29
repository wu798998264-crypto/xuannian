'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-attachment-test-'));
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.join(__dirname, '..');
app.setPath('userData', root);

async function exercise() {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const wait = async condition => {
    for (let i = 0; i < 120; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw Error('Timed out: ' + condition.toString());
  };
  const file = last => new File(['x'.repeat(480), last], '附件.bin',
    { type: 'application/octet-stream', lastModified: 1024 });
  const a = file('A'), b = file('B');
  const data = new DataTransfer();
  data.items.add(a);
  data.items.add(b);
  const paste = target => {
    const event = new ClipboardEvent('paste', { cancelable: true, bubbles: true, clipboardData: data });
    target.dispatchEvent(event);
    assert(event.defaultPrevented, 'paste must claim the FileList during dispatch');
  };
  await switchView('notes',{skipCoach:true});
  showNoteEditorModal();
  $('#noteContent').value='未保存的文字';
  paste($('#noteContent'));
  await wait(() => state.pendingNoteAttachments.length === 2);
  const attachments = state.pendingNoteAttachments;
  assert(attachments[0].dataUrl.slice(0, 160) === attachments[1].dataUrl.slice(0, 160), 'bad fixture');
  assert(attachments[0].dataUrl.length === attachments[1].dataUrl.length, 'bad fixture size');
  assert(attachmentsChanged([attachments[0]], attachmentSnapshot([attachments[1]])), 'changed data was missed');
  assert(!attachmentsChanged(attachments, attachmentSnapshot(attachments)), 'unchanged attachment');
  paste($('#noteContent'));
  await wait(() => !readingAttachments.get(attachments));
  assert(attachments.length === 2, 'same data pasted twice must not duplicate');
  const fromItems = await pastedAttachments({ preventDefault() {}, clipboardData: { items: data.items } });
  assert(fromItems.length === 2, 'empty FileList should use item API');
  assert($('#noteContent').value === '未保存的文字', 'paste lost text');
  $('#cancelModal').click();
  await wait(() => document.querySelector('[data-inline-cancel]'));
  document.querySelector('[data-inline-cancel]').click();
  assert(state.pendingNoteAttachments === attachments && attachments.length === 2, 'cancel replaced a draft');
  assert($('#noteContent').value === '未保存的文字', 'cancel lost text');
  let resolve;
  window.nativeAPI = { platform: 'darwin', readClipboardPayload() { throw Error('text triggered native read'); } };
  const text = await pastedAttachments({ clipboardData: { types: ['text/plain'] } });
  assert(!text.length && !noteFilePathsForCopy({ content: '/翻译 这段文字' }).length, 'text treated as file');
  assert(recordFiles({ type: 'file', content: '/Users/test/资料.txt' }).length === 1, 'Mac file lost');
  const paths = [{ path: '/A.jpg' }, { path: '/a.jpg' }];
  assert(appendAttachments([], paths) === 2, 'case-sensitive volume');
  window.nativeAPI.platform = 'win32';
  assert(appendAttachments([], paths) === 1, 'Windows path aliases');
  assert(normalizeHotkey('shift+control+滚轮') === 'Ctrl+Shift+Wheel', 'wheel shortcut');
  assert(normalizeHotkey('win + 右键') === 'Meta+MouseRight', 'mouse shortcut');
  window.nativeAPI.readClipboardPayload = () => new Promise(done => { resolve = done; });
  showNoteEditorModal();
  const old = state.pendingNoteAttachments;
  const reading = receiveNoteAttachments(() => pastedAttachments({ clipboardData: {} }));
  assert(attachmentReadPending(old), 'pending read lost');
  showNoteEditorModal();
  resolve({ type: 'image', dataUrl: 'data:image/png;base64,AA==' });
  await reading;
  assert(!old.length && !state.pendingNoteAttachments.length && !attachmentReadPending(old), 'late read leaked to new editor');
  paste($('#noteContent'));
  await wait(() => state.pendingNoteAttachments.length === 2);
  showStickyEditorModal();
  const imageData = 'data:image/png;base64,' + 'x'.repeat(512);
  await receiveStickyImage(async () => [{kind:'image',name:'截图.png',dataUrl:imageData+'A'}]);
  const originalImage = attachmentSnapshot(state.pendingStickyAttachments);
  await receiveStickyImage(async () => [{kind:'image',name:'截图.png',dataUrl:imageData+'B'}]);
  assert(attachmentsChanged(state.pendingStickyAttachments, originalImage), 'same header swallowed changed sticky image');
  assert(state.pendingStickyAttachments.length===1 && state.pendingStickyAttachments[0].dataUrl.endsWith('B'), 'wrong sticky image');
  const dismiss=()=>{ document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})); };
  const promiseResult=p=>Promise.race([p,new Promise((_,reject)=>setTimeout(()=>reject(Error('Unsettled modal result')),1200))]);
  const first=showConfirmModal({title:'测试取消'}); dismiss();
  assert(await promiseResult(first)===false,'Esc did not cancel');
  const replaced=showTextInputModal({title:'不应保留'});
  const staleSubmit=$('#confirmModal');
  const info=showInfoModal({message:'下一步'});
  assert(await promiseResult(replaced)==='','replaced modal changed value');
  staleSubmit.click();
  assert($('#modalBackdrop').classList.contains('show'),'stale button closed a new modal');
  $('#confirmModal').click();
  assert(await promiseResult(info),'info not settled');
  const backdrop=showTextInputModal();
  for(const type of ['pointerdown','pointerup']) $('#modalBackdrop').dispatchEvent(new PointerEvent(type,{bubbles:true}));
  assert(await promiseResult(backdrop)==='','backdrop did not cancel input');
  showNoteEditorModal();
  $('#noteContent').value='不应丢失的草稿';
  const closing=guardedCloseModal();
  assert(document.querySelectorAll('.modal-inline-confirm').length===1,'confirmation missing');
  dismiss();
  assert(await promiseResult(closing)===false&&$('#noteContent').value==='不应丢失的草稿','double Escape discarded a draft');
  let writes=0,rejectWrite;
  api.addNote=()=>{writes++;return new Promise((_,reject)=>{rejectWrite=reject;});};
  $('#confirmNote').click();
  $('#confirmNote').click();
  dismiss();
  assert(writes===1&&$('#modalBox').inert&&$('#noteContent'),'duplicate submit or dismissal while saving');
  rejectWrite(new Error('测试磁盘写入失败'));
  await wait(()=>!$('#modalBox').inert);
  assert($('#noteContent').value==='不应丢失的草稿'&&!$('#confirmNote').disabled,'save failure lost draft');
  let finishSave;
  api.addNote=()=>new Promise(done=>{finishSave=done;});
  $('#confirmNote').click();
  showNoteEditorModal();
  $('#noteContent').value='新草稿';
  finishSave([]);
  await new Promise(resolve=>setTimeout(resolve,40));
  assert($('#noteContent')?.value==='新草稿','late completion closed a different editor');
  const oldFiles=[{name:'a.txt',kind:'file',path:'/example/a.txt'},{name:'b.txt',kind:'file',path:'/example/b.txt'}];
  state.stickyNotes=[{id:'original',content:'保留',attachments:oldFiles}];
  let updated;
  api.updateStickyNote=async(id,patch)=>{updated=patch;return [{id,...patch}];};
  showStickyEditorModal('original');
  $('#stickyContent').value='只修改文字';
  $('#confirmSticky').click();
  await wait(()=>updated&&!$('#confirmSticky'));
  assert(updated.attachments.length===2&&updated.attachments[1].name==='b.txt','multi-attachment edit lost data');
  return 'paste, history, late reads, hotkeys, Esc, backdrop, repeated submit, write failure, concurrent editors and multi-attachment sticky';
}

async function run() {
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    await win.loadFile(path.join(bundle, 'index.html'));
    const result = await win.webContents.executeJavaScript('(' + exercise.toString() + ')().catch(error=>({error:error.stack}))', true);
    if (result.error) throw Error(result.error);
    console.log('ATTACHMENT_INTAKE_OK ' + result);
  } finally { win.destroy(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  app.exit(process.exitCode || 0);
});
