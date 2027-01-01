'use strict';
// Exercise production main/preload/renderer with isolated storage and generated test tones.
// Windows inspects the in-memory file-drop data. Only an ephemeral GitHub-hosted
// Mac may write a generated test tone to the native pasteboard.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const { execFile, spawnSync } = child;
const { app, BaseWindow, Menu, session, shell, nativeImage } = require('electron');
const root = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
const out = process.env.XUANNIAN_MEDIA_SCREENSHOTS;
const tempBase = fs.realpathSync.native(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempBase, 'xn-media-actions-'));
const win32 = process.platform === 'win32';
const mac = process.platform === 'darwin';
const testMacBoard = mac && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
if (mac && process.env.GITHUB_ACTIONS === 'true') assert(testMacBoard, 'Native pasteboard checks require a hosted Mac');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const records = [], errors = [], opened = [], trashed = [], menus = [], writes = [];
if (out) fs.mkdirSync(out, { recursive: true });
app.setName('XuanNianMediaActionTests');
app.setAppPath(root);
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const csc = win32 && ['Framework64','Framework'].map(name =>
  path.join(process.env.WINDIR,'Microsoft.NET',name,'v4.0.30319','csc.exe')).find(file => fs.existsSync(file));
function runNative(binary, args) {
  const result = spawnSync(binary, args, { windowsHide: true, timeout: 25000, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
  return result.stdout.trim();
}
const dropTest = path.join(temp, 'DropTest.exe');
const iconTest = path.join(temp, 'IconTest.exe');
if (win32) {
  assert(csc);
  runNative(csc, ['/nologo','/reference:System.Drawing.dll','/out:'+iconTest,path.join(__dirname,'windows-icon-probe.cs')]);
  const cs = fs.readFileSync(path.join(__dirname,'../src/native/XuanNianClipboardHelper.cs'),'utf8');
  const body = cs.slice(cs.indexOf('private static int WriteFiles(')).split('Clipboard.Clear();')[0];
  assert(body.includes('data.SetFileDropList(paths)') && body.includes('data.SetData("Preferred DropEffect", stream)'));
  assert(!body.includes('Clipboard.'));
  const source = path.join(temp, 'DropTest.cs');
  fs.writeFileSync(source, cs.slice(0,cs.indexOf('internal static class')) +
    'class Test { [STAThread] static int Main(string[] args) { return WriteFiles(args); } ' + body +
    'StringCollection received = data.GetFileDropList();' +
    'var drop = (MemoryStream)data.GetData("Preferred DropEffect");' +
    'if (received.Count != 1 || received[0] != Encoding.UTF8.GetString(Convert.FromBase64String(args[2]))) return 5;' +
    'Console.Write(BitConverter.ToInt32(drop.ToArray(), 0)); return 0; }' +
    'static string HtmlClipboardFormat(string text, StringCollection files) { throw new Exception(); } }');
  runNative(csc, ['/nologo','/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll','/out:'+dropTest,source]);
}
require('./isolate-media-probe')(temp,root);
app.setPath('temp',temp);
const downloads = app.getPath('downloads');
const favorites = path.join(app.getPath('documents'),'玄念收藏','媒体','音乐','音效');
const bin = path.join(temp,'private-recycle-bin');
for (const d of [favorites,bin]) fs.mkdirSync(d,{recursive:true});
const history = path.join(app.getPath('userData'),'xuannian-media-download-history.json');
const registry = require(path.join(root,'src/media-downloads')).createMediaDownloads(history);
const wav = Buffer.alloc(44+8000*35);
wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8);
wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
wav.writeUInt32LE(8000,24); wav.writeUInt32LE(8000,28); wav.writeUInt16LE(1,32);
wav.writeUInt16LE(8,34); wav.write('data',36); wav.writeUInt32LE(wav.length-44,40);
for (let i=44;i<wav.length;i++) wav[i]=128+Math.round(8*Math.sin((i-44)*Math.PI*2*310/8000));
const tone = path.join(downloads,'海边采样 #1 100%.wav');
fs.writeFileSync(tone,wav);
const ffmpeg = path.join(root.endsWith('.asar') ? path.dirname(root) : path.join(root,'build','media-resources'),
  'ffmpeg',win32?'ffmpeg.exe':'ffmpeg');
const sound = path.join(favorites,'收藏 · 环境音 #2.flac');
const legacyAudio = path.join(favorites,'历史采样.wma');
const mp3 = path.join(downloads,'录音片段 · 第三段.mp3');
for (const file of [sound,mp3]) runNative(ffmpeg,['-v','error','-i',tone,file]);
process.env.SHENSI_FFMPEG_PATH=ffmpeg;
runNative(ffmpeg,['-v','error','-i',tone,'-ar','44100','-c:a','wmav2',legacyAudio]);
const png = path.join(downloads,'山林 · 封面.png');
fs.copyFileSync(path.join(root,'src/xuannian-logo-256.png'),png);
const lrc = path.join(downloads,'时间标记.lrc');
const replaced = path.join(downloads,'已更换文件.wav');
const moved = path.join(downloads,'已移动文件.wav');
const other = path.join(downloads,'其他程序文件.mp3');
for (const file of [lrc,replaced,moved,other]) fs.writeFileSync(file,wav);
let i=0;
for (const [id,file] of Object.entries({tone,mp3,png,lrc,replaced,moved})) {
  const task={id,path:file,name:path.basename(file),status:'completed',location:'downloads',
    updatedAt:Date.now()-(++i)*1000,receivedBytes:fs.statSync(file).size};
  registry.record(task);
  records.push(task);
}
fs.renameSync(moved,path.join(temp,'elsewhere.wav'));
fs.renameSync(replaced,path.join(temp,'original.wav'));
fs.writeFileSync(replaced,wav);
const forbidden = new Set([other,replaced,moved]);
let simulateBusy = '';
shell.trashItem = async file => {
  assert(records.some(item=>item.path===file) && !forbidden.has(file));
  if (file===simulateBusy) throw Error('test sharing violation');
  fs.renameSync(file,path.join(bin,path.basename(file)));
  trashed.push(file);
};
shell.openPath = async file => { opened.push(file); return ''; };
shell.showItemInFolder = file => opened.push('reveal:'+file);
let choice = '';
const buildMenu = Menu.buildFromTemplate.bind(Menu);
Menu.buildFromTemplate = template => {
  const menu = buildMenu(template);
  if (!template.some(i=>['复制','批量删除','仅移除记录','取消排队'].includes(i.label))) return menu;
  menu.popup = options => {
    const invoke = choice;
    choice = '';
    const labels = menu.items.map(i=>i.label).filter(Boolean);
    menus.push(labels);
    const entry = menu.items.find(item => item.label === invoke);
    if (invoke && !entry) errors.push('Missing menu item ' + invoke + ' in ' + labels.join(','));
    if (entry) entry.click();
    options.callback();
  };
  return menu;
};
const isolatedExec = child.execFile;
const macWriter = path.join(path.dirname(root),'native','xuannian-file-clipboard');
const reader = path.join(temp,'ReadMediaFile');
if (testMacBoard) {
  fs.accessSync(macWriter,fs.constants.X_OK);
  const source = path.join(temp,'ReadMediaFile.m');
  fs.writeFileSync(source, `#import <AppKit/AppKit.h>
  int main(void) {
    @autoreleasepool {
      NSPasteboard *board = NSPasteboard.generalPasteboard;
      NSArray *urls = [board readObjectsForClasses:@[[NSURL class]]
        options:@{NSPasteboardURLReadingFileURLsOnlyKey:@YES}];
      NSDictionary *data = @{@"count":@(board.changeCount), @"files":[urls valueForKey:@"path"] ?: @[]};
      NSData *json = [NSJSONSerialization dataWithJSONObject:data options:0 error:NULL];
      [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
      return 0;
    }
  }`);
  runNative('/usr/bin/xcrun',['clang','-fobjc-arc','-framework','AppKit',source,'-o',reader]);
}
child.execFile = (binary,args,options,done) => {
  if (testMacBoard && binary === macWriter) return execFile(binary,args,options,done);
  const native = args?.[0] === 'write-files' && path.basename(binary)==='XuanNianClipboardHelper.exe';
  const ps = options?.env?.XUANNIAN_CLIPBOARD_FILES;
  if (!native && !ps) return isolatedExec(binary,args,options,done);
  try {
    const params = native ? args : ['write-files',options.env.XUANNIAN_CLIPBOARD_ACTION,...JSON.parse(ps)];
    const file = Buffer.from(params[2],'base64').toString('utf8');
    assert([tone,png,mp3,sound].includes(file), 'expected a generated file, got '+path.basename(file));
    const effect = runNative(dropTest,params);
    assert.equal(effect,params[1]==='cut'?'2':'1');
    writes.push([file,params[1],effect]);
    setImmediate(done,null,'OK\t987654');
  } catch (err) { errors.push(String(err)); setImmediate(done,err); }
};
app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest(
  {urls:['http://*/*','https://*/*']},(_request,done)=>done({cancel:true})));
require(path.join(root,'src/main'));

async function until(read, label, timeout=12000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {
    const value=await read();
    if(value) return value;
    if(errors.length) throw Error(errors.join('; '));
    await wait(50);
  }
  throw Error('Timed out: '+label);
}
async function main() {
  await app.whenReady();
  if (win32) {
    const { refreshInstalledIcons, windowsTaskbarIcon, ICON_FILE }=require(path.join(root,'src/windows-taskbar'));
    const resources=root.endsWith('.asar') ? path.dirname(root) : path.join(temp,'resources');
    const trayFolder=root.endsWith('.asar') ? path.join(resources,'icons') : path.join(root,'src');
    const tray=runNative(iconTest,['tray',path.join(trayFolder,'xuannian-tray-win.ico'),...(out?[out]:[])]);
    assert.equal(tray.split(/\r?\n/).length,15);
    console.log('NATIVE_TRAY_OK',tray.split(/\r?\n/)[0]);
    const executable=process.execPath;
    const appId='app.xuannian.desktop';
    const icon=windowsTaskbarIcon({nativeImage,source:path.join(root,'src'),resources,userData:app.getPath('userData'),executable});
    assert(icon.image && !icon.image.isEmpty() && fs.existsSync(icon.resource));
    assert(!icon.resource.includes('app.asar'));
    if (root.endsWith('.asar')) assert.equal(icon.resource,path.join(resources,'icons',ICON_FILE));
    const taskbar=runNative(iconTest,['taskbar',icon.resource,...(out?[out]:[])]);
    assert.equal(taskbar.split(/\r?\n/).length,15);
    console.log('NATIVE_TASKBAR_OK',taskbar.split(/\r?\n/)[0]);
    const link=path.join(temp,'test-launcher.lnk');
    assert(shell.writeShortcutLink(link,'create',{target:executable,icon:executable,iconIndex:0,
      args:'--test-only',appUserModelId:appId,description:'Isolated shortcut'}));
    refreshInstalledIcons({shell,links:[link],executable,appId,resource:icon.resource});
    const details=shell.readShortcutLink(link);
    assert.equal(details.args,'--test-only');
    assert.equal(details.appUserModelId,appId);
    assert.equal(details.icon.toLowerCase(),icon.resource.toLowerCase());
    assert.equal(details.iconIndex,0);
    assert.equal(details.description,'Isolated shortcut');
    console.log('NATIVE_SHORTCUT_OK',path.basename(details.icon));
  }
  const win=await until(()=>BaseWindow.getAllWindows().find(w=>w.webContents?.getURL().endsWith('/index.html')
    && !w.webContents.isLoading()),'window',30000);
  const run=expression=>win.webContents.executeJavaScript(expression,true);
  const click=sel=>run('document.querySelector('+JSON.stringify(sel)+').click()');
  const check=expression=>until(()=>run(expression),expression);
  const context=async(sel,label='')=>{
    const n=menus.length;
    choice=label;
    await run('document.querySelector('+JSON.stringify(sel)+').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
    await until(()=>menus.length>n,'menu '+sel);
    if (errors.length) throw Error(errors.join('; '));
    await wait(80);
    return menus.at(-1);
  };
  const shot=async label=>{
    if (!out) return;
    await wait(180);
    const image=await win.webContents.capturePage();
    assert(!image.isEmpty());
    fs.writeFileSync(path.join(out,label+'.png'),image.toPNG());
  };
  const icons=async label=>{
    if (!win32) return;
    const handle=win.getNativeWindowHandle();
    const hwnd=handle.length===8 ? handle.readBigUInt64LE(0).toString() : String(handle.readUInt32LE(0));
    const output=await new Promise((resolve,reject)=>execFile(iconTest,
      ['window',hwnd,String(process.pid),label,...(out?[out]:[])],{timeout:10000,windowsHide:true},
      (error,stdout,stderr)=>error?reject(Error(stdout+stderr+error)):resolve(stdout)));
    console.log('NATIVE_ICONS',output.trim());
  };
  await check('state.media.downloadTasks.length===6');
  if (win32) {
    await icons('initial');
    await run('closeModal();document.querySelector("#windowMinBtn").click()');
    await until(()=>win.isMinimized(),'minimize');
    win.restore();
    await until(()=>win.isVisible()&&!win.isMinimized(),'restore');
    await icons('restored');
  } else if (mac) {
    assert(await run('document.documentElement.classList.contains("platform-mac") && !document.querySelector("#windowMinBtn").getClientRects().length'));
  }
  await run('closeModal();localStorage.setItem("xuannian.onboarding.first-run.v1","seen");localStorage.setItem("xuannian.quick-guide.v4","seen")');
  await run('(async()=>{await switchView("media",{skipCoach:true});setMediaTab("downloads");await refreshMediaLibrary({force:true});})()');
  assert.equal(await run('filteredMediaItems("downloads").length'),4);
  assert.equal(await run('filteredMediaItems("favorites").length'),2);
  assert.equal(await run('document.querySelectorAll("#mediaDownloadsList [data-media-action=play]").length'),2);
  const d='#mediaDownloadsList [data-media-row="0"]';
  const t='[data-download-task-id="tone"]';
  const audio='document.querySelector("#mediaInlineAudio")';
  async function verifyMacActions(selector) {
    const read = () => JSON.parse(runNative(reader,[]));
    for (const [label,feedback] of [['复制','已复制文件'],['剪切（在访达中移动）','⌥⌘V']]) {
      const before=read().count;
      await run('document.querySelector("#toast").textContent=""');
      await context(selector,label);
      await check('document.querySelector("#toast").textContent.includes('+JSON.stringify(feedback)+')');
      const board=read();
      assert(board.count>before,'pasteboard must change on each action');
      assert.deepEqual(board.files.map(f=>fs.realpathSync.native(f).normalize('NFC')),[tone.normalize('NFC')]);
      assert.deepEqual(fs.readFileSync(tone),wav,'cut must leave the source intact until a Finder move');
    }
    console.log('NATIVE_MAC_FILE_ACTIONS_OK',process.arch,selector);
  }
  const fail=async(action,file,id,location='downloads')=>assert.equal(await run('api.mediaFileAction(...'+
    JSON.stringify([action,file,id,location])+').then(r=>r.ok)'),false);
  await fail('copy',other,'');
  await fail('cut',replaced,'replaced');
  await fail('play',lrc,'lrc');
  await fail('play',png,'png');
  await fail('play',other,'','favorites');
  await fail('play',tone,'mp3');
  assert.equal(writes.length,0);
  const menu=await context(d);
  for (const label of ['复制','打开文件','打开所在文件夹','播放音频','批量删除']) assert(menu.includes(label));
  if(win32) {
    await context(d,'复制');
    await until(()=>writes.length===1,'copy from library');
    await context(d,'剪切');
    await until(()=>writes.length===2,'cut from library');
    assert.deepEqual(writes,[[tone,'copy','1'],[tone,'cut','2']]);
  }
  if(testMacBoard) await verifyMacActions(d);
  assert(fs.existsSync(tone));
  await click(d+' [data-media-action=open]');
  await until(()=>opened[0]===tone,'system open');
  await click(d+' [data-media-action=play]');
  await check(audio+'.currentTime>0.15 && !'+audio+'.paused');
  assert(await run(audio+'.src.includes("%23") && '+audio+'.src.includes("%25")'));
  await click('#mediaTrackToggle');
  await check(audio+'.paused');
  await run('(()=>{const s=document.querySelector("#mediaTrackSeek");s.value="8";s.dispatchEvent(new Event("input",{bubbles:true}));})()');
  assert(Math.abs((await run(audio+'.currentTime'))-8)<0.25);
  await click('#mediaTrackToggle');
  await check(audio+'.currentTime>8.05 && !'+audio+'.paused');
  await shot('downloads');
  await click('#mediaDownloadToggle');
  await check('!!document.querySelector("#mediaDownloadPopover #mediaNowPlaying:not([hidden])")');
  assert(await run(audio+'.currentTime>=8 && !'+audio+'.paused'));
  const menu2=await context(t,'暂停播放');
  await check(audio+'.paused');
  for(const label of ['仅移除记录','删除文件','批量删除','打开文件','复制']) assert(menu2.includes(label));
  await click('[data-task-play=mp3]');
  await check(audio+'.currentTime>0.1 && '+audio+'.src.endsWith(".mp3")');
  await run('toast("已复制文件")');
  await wait(230);
  const toastLayout=await run('(()=>{const box=document.querySelector("#toast").getBoundingClientRect();return {height:box.height,bottom:box.bottom,drawerTop:document.querySelector("#mediaDownloadPopover").getBoundingClientRect().top,expanded:state.media.downloadsExpanded,view:state.view};})()');
  assert(toastLayout.height>15 && toastLayout.height<65 && toastLayout.bottom<toastLayout.drawerTop,
    'a toast over the open drawer and player must not stretch between the two surfaces '+JSON.stringify(toastLayout));
  await shot('tasks');
  await click('[data-task-play=mp3]');
  await check(audio+'.paused');
  await click('[data-task-play=tone]');
  await check(audio+'.currentTime>0.1 && '+audio+'.src.endsWith(".wav")');
  assert(!await run('!!document.querySelector("[data-task-play=lrc],[data-task-play=png],[data-task-play=replaced],[data-task-play=moved]")'));
  assert.deepEqual(await context('[data-download-task-id=replaced]'),['仅移除记录','批量删除']);
  if(win32) {
    await context(t,'复制');
    await until(()=>writes.length===3,'copy from drawer');
    await context(t,'剪切');
    await until(()=>writes.length===4,'cut from drawer');
    assert.deepEqual(writes.slice(2),[[tone,'copy','1'],[tone,'cut','2']]);
    await check('document.querySelector("#mediaNowPlaying").hidden && !mediaPlayback.item');
  }
  if(testMacBoard) {
    await verifyMacActions(t);
    await check('document.querySelector("#mediaNowPlaying").hidden && !mediaPlayback.item');
  }
  await context(t,'打开所在文件夹');
  await until(()=>opened.includes('reveal:'+tone),'reveal file');
  await click('#mediaDownloadClose');
  await click('[data-media-tab=favorites]');
  await check('!!document.querySelector("#mediaFavoritesList [data-media-action=play]")');
  await click('#mediaFavoritesList [data-media-path$=".flac"] [data-media-action=play]');
  await check(audio+'.currentTime>0.1 && '+audio+'.src.endsWith(".flac")');
  await run('refreshMediaLibrary({quiet:true,force:true})');
  await check(audio+'.currentTime>0.3 && !'+audio+'.paused');
  await shot('favorites');
  await run(audio+'.currentTime='+audio+'.duration-0.2');
  await check(audio+'.ended && '+audio+'.paused');
  await click('#mediaTrackToggle');
  await check('!'+audio+'.paused && '+audio+'.currentTime<5');
  await click('#mediaTrackClose');
  await check(audio+'.paused && !'+audio+'.getAttribute("src")');
  const previewFiles = ()=>fs.readdirSync(temp).filter(file=>file.startsWith('xuannian-audio-'));
  const oldBytes = fs.readFileSync(legacyAudio);
  await click('#mediaFavoritesList [data-media-path$=".wma"] [data-media-action=play]');
  await check(audio+'.currentTime>0.1 && !'+audio+'.paused && mediaPlayback.item?.path.endsWith(".wma")');
  if (await run('mediaPlayback.preview')) {
    assert.equal(previewFiles().length,1);
    await click('#mediaTrackToggle');
    await check(audio+'.paused');
    await click('#mediaTrackToggle');
    await check('!'+audio+'.paused && '+audio+'.currentTime>0.2');
  }
  console.log('LEGACY_AUDIO_OK',await run('mediaPlayback.preview?"local transcode":"native"'));
  await click('#mediaTrackClose');
  await until(()=>!previewFiles().length,'discard temporary preview');
  assert.deepEqual(fs.readFileSync(legacyAudio),oldBytes);
  assert.equal(await run('api.listLocalMedia({force:true}).then(r=>r.items.length)'),6);
  console.log('AUDIO_AND_FILE_OPERATIONS_OK',JSON.stringify({formats:['wav','mp3','flac','wma'],seek:true,replay:true,open:true,clipboardEffects:writes.map(i=>i[2])}));
  await click('#mediaDownloadToggle');
  await context('[data-download-task-id=moved]','仅移除记录');
  await check('!!document.querySelector("#confirmModal")');
  await click('#confirmModal');
  await check('!mediaDownloadTaskById("moved") && !taskSelection.busy');
  assert.equal(trashed.length,0);
  assert(await run('state.media.downloadsExpanded'));
  await context('[data-download-task-id=png]','删除文件');
  await check('!!document.querySelector("#cancelModal")');
  await click('#cancelModal');
  assert(fs.existsSync(png));
  await context('[data-download-task-id=png]','删除文件');
  await check('!!document.querySelector("#confirmModal")');
  await click('#confirmModal');
  await check('!mediaDownloadTaskById("png") && !taskSelection.busy');
  assert.deepEqual(trashed,[png]);
  await run('updateMediaDownloadTask({id:"live",status:"downloading",name:"仍在下载.mp4",totalBytes:100,receivedBytes:37})');
  await context(t,'批量删除');
  await check('taskSelection.active && taskSelection.ids.has("tone")');
  await click('[data-task-select=mp3]');
  await run('updateMediaDownloadTask({id:"live",status:"downloading",name:"仍在下载.mp4",totalBytes:100,receivedBytes:68})');
  await check('taskSelection.ids.size===2 && document.querySelectorAll("[data-task-select][aria-checked=true]").length===2');
  await shot('selection');
  await click('#mediaTaskSelectAll');
  assert.equal(await run('taskSelection.ids.size'),4);
  assert(!await run('taskSelection.ids.has("live")'));
  await click('#mediaTaskSelectAll');
  assert(await run('document.querySelector("#mediaTaskTrash").disabled && taskSelection.ids.size===0'));
  await click('[data-task-select=lrc]');
  await click('[data-task-select=replaced]');
  await click('#mediaTaskForget');
  await check('!!document.querySelector("#confirmModal")');
  await click('#confirmModal');
  await check('!taskSelection.active && !taskSelection.busy && state.media.downloadTasks.length===3');
  assert(fs.existsSync(lrc) && fs.existsSync(replaced));
  assert(await run('api.listLocalMedia({force:true}).then(r=>r.items.some(i=>i.taskId==="lrc"))'));
  await click('#mediaTaskBatchStart');
  await click('#mediaTaskSelectAll');
  win.setContentSize(760,580);
  await run('document.body.classList.add("dark")');
  await wait(150);
  await shot('compact-dark');
  assert(await run('document.querySelector("#mediaTaskBatchBar").scrollWidth<=document.querySelector("#mediaTaskBatchBar").clientWidth'));
  simulateBusy=mp3;
  await click('#mediaTaskTrash');
  await check('!!document.querySelector("#confirmModal")');
  await click('#confirmModal');
  await check('!taskSelection.busy && !!mediaDownloadTaskById("mp3") && !mediaDownloadTaskById("tone")');
  assert(await run('taskSelection.active && taskSelection.ids.size===1 && taskSelection.ids.has("mp3")'));
  simulateBusy='';
  await click('#mediaTaskTrash');
  await check('!!document.querySelector("#confirmModal")');
  await click('#confirmModal');
  await check('!taskSelection.busy && !taskSelection.active && state.media.downloadTasks.length===1');
  assert.deepEqual(trashed.sort(),[png,tone,mp3].sort());
  assert(fs.existsSync(other) && fs.existsSync(replaced) && fs.existsSync(sound) && fs.existsSync(lrc));
  assert.equal(JSON.parse(fs.readFileSync(history,'utf8')).items.length,0);
  assert(await run('mediaDownloadTaskById("live").receivedBytes===68'));
  const outcome=await run(`(async()=>{
    const make=(id,updatedAt)=>({id,name:id+'.wav',status:'completed',path:id+'.wav',updatedAt,percent:100});
    updateMediaDownloadTask(make('ready',1));
    updateMediaDownloadTask(make('replacement',2));
    let got,done;
    api.clearMediaDownloadHistory=rows=>new Promise(resolve=>{got=rows;done=resolve;});
    const clearing=clearMediaDownloadHistory();
    updateMediaDownloadTask(make('new',3));
    $('#confirmModal').click();
    await Promise.resolve();
    await Promise.resolve();
    updateMediaDownloadTask(make('replacement',12));
    updateMediaDownloadTask({...make('replacement',2),status:'downloading',receivedBytes:5});
    const sent=got.map(row=>row.id);
    done({ok:true,cleared:2,removedIds:['replacement','ready']});
    await clearing;
    return [sent.sort(),mediaDownloadTaskById('ready')===null,mediaDownloadTaskById('replacement')?.updatedAt,
      mediaDownloadTaskById('replacement')?.status,!!mediaDownloadTaskById('new'),!!mediaDownloadTaskById('live')];
  })()`);
  assert.deepEqual(outcome,[['ready','replacement'],true,12,'completed',true,true]);
  assert.deepEqual(errors,[]);
  console.log('TASK_BATCH_OK',JSON.stringify({menus:menus.length,removed:3,recordOnly:3,partialRetry:true,inFlightPreserved:true,unrelatedPreserved:true}));
}
function finish(code) {
  if (path.dirname(temp)===tempBase && path.basename(temp).startsWith('xn-media-actions-')) {
    try { fs.rmSync(temp,{recursive:true,force:true,maxRetries:2,retryDelay:40}); } catch {}
  }
  app.exit(code);
}
main().then(()=>finish(0),error=>{console.error(error,errors);finish(1);});
setTimeout(()=>{console.error('Timeout in media actions probe');finish(2);},110000).unref();
