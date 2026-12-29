const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const {
  quickWindowPlatformOptions,
  configureQuickWindowPlatform,
  showQuickWindowPlatform,
} = require(path.join(process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname,'..'),'src/quick-window-policy'));

function verifyPolicy() {
  for (const platform of ['win32', 'darwin']) {
    const calls = [];
    const window = Object.fromEntries(['setVisibleOnAllWorkspaces', 'showInactive', 'show', 'focus']
      .map(method => [method, (...args) => calls.push([method, ...args])]));
    window.webContents = { focus: () => calls.push(['pageFocus']) };
    assert.deepEqual(quickWindowPlatformOptions(platform), platform === 'darwin' ? { type: 'panel', acceptFirstMouse: true } : {});
    configureQuickWindowPlatform(window, platform);
    showQuickWindowPlatform(window, platform);
    assert.deepEqual(calls, platform === 'darwin' ? [
      ['setVisibleOnAllWorkspaces', true, { visibleOnFullScreen: true, skipTransformProcessType: true }],
      ['showInactive'], ['focus'], ['pageFocus'],
    ] : [['show'], ['focus']]);
  }
  console.log('Quick window platform policy checks passed.');
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(predicate, label, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await sleep(80);
  }
  throw Error(`Timed out waiting for ${label}.`);
}

function execute(executable, args) {
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 60000 });
  if (result.error || result.status !== 0) {
    throw Error(`${executable} failed: ${result.error?.message || result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function frontmostPid() {
  // NSWorkspace is a read-only AppKit query; no System Events or TCC grant.
  const output = execute('osascript', ['-l', 'JavaScript', '-e',
    "ObjC.import('AppKit'); Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);"]);
  const pid = Number(output.trim());
  assert(Number.isInteger(pid) && pid > 0, `Unexpected foreground application PID: ${output}`);
  return pid;
}

function readStatus(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

async function verifyNativeMac() {
  const { app, BaseWindow, clipboard, session } = require('electron');
  assert(app?.whenReady, 'Run this native macOS probe with Electron.');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-mac-quick-panel-'));
  const root = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname,'..');
  app.setName('XuanNianMacQuickWindowProbe');
  app.setAppPath(root);
  const addon = path.join(temporary,'quick-panel-click.node');
  const node = execute('node',['-p','process.execPath']).trim();
  const headers = path.resolve(path.dirname(node),'..','include','node');
  execute('xcrun',['clang','-fobjc-arc','-bundle','-undefined','dynamic_lookup','-framework','AppKit',
    '-I',headers,path.join(__dirname,'fixtures','mac-quick-panel-click.m'),'-o',addon]);
  const {clickPanel} = require(addon);
  require('./isolate-media-probe')(temporary,root);
  let copies = 0;
  clipboard.write = clipboard.writeText = clipboard.clear = () => { copies += 1; };
  fs.writeFileSync(path.join(app.getPath('userData'),'xuannian-data.json'),JSON.stringify({
    settings:{theme:'light'},
    records:[{id:'r1',type:'text',content:'quick clipboard entry',createdAt:Date.now()}],
    noteProjects:[{id:'cp1',name:'Test favorites'}],
    notes:[{id:'n1',projectId:'cp1',type:'text',content:'favorite fixture',order:1,createdAt:Date.now()}],
  }));
  const windows = require(path.join(root,'src/application-window'));
  const make = windows.createApplicationWindow;
  windows.createApplicationWindow = options => make({...options,show:false,
    webPreferences:{...options.webPreferences,backgroundThrottling:false}});
  app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest(
    {urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true})));
  require(path.join(root,'src/main'));
  let main;
  let panel;
  let host;
  const statusPath = path.join(temporary, 'host-status.json');
  try {
    const contents = path.join(temporary, 'QuickPanelHost.app', 'Contents');
    const executable = path.join(contents, 'MacOS', 'QuickPanelHost');
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
      <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
      <plist version="1.0"><dict>
        <key>CFBundleExecutable</key><string>QuickPanelHost</string>
        <key>CFBundleIdentifier</key><string>app.xuannian.quick-panel-probe-host</string>
        <key>CFBundleName</key><string>QuickPanelHost</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        <key>NSHighResolutionCapable</key><true/>
      </dict></plist>`);
    execute('xcrun', ['swiftc', path.join(__dirname, 'fixtures', 'mac-quick-panel-host.swift'), '-o', executable]);
    await app.whenReady();
    const find = name => BaseWindow.getAllWindows().find(w =>
      w.webContents?.getURL().endsWith('/'+name+'.html') && !w.webContents.isLoading());
    await waitUntil(() => find('index') && find('quick'), 'production windows');
    main = find('index');
    panel = find('quick');
    const read = script => panel.webContents.executeJavaScript(script);
    await waitUntil(() => read("!!document.querySelector('[data-record=r1]') && state.notes.length===1"),'loaded synthetic data');
    let mainShows = 0;
    let mainFocuses = 0;
    main.on('show', () => { mainShows += 1; });
    main.on('focus', () => { mainFocuses += 1; });
    host = spawn(executable, [statusPath, String(process.pid)], { stdio: 'ignore' });
    let hostError;
    host.once('error', error => { hostError = error; });
    await waitUntil(() => {
      if (hostError) throw hostError;
      assert.equal(host.exitCode, null, 'External fixture exited before becoming ready.');
      return readStatus(statusPath).pid === host.pid;
    }, 'external application startup');
    await waitUntil(() => frontmostPid() === host.pid, 'external application activation');

    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        fs.writeFileSync(`${statusPath}.command`, 'fullscreen');
        await waitUntil(() => readStatus(statusPath).fullscreen === true, 'external application fullscreen Space', 15000);
        await waitUntil(() => frontmostPid() === host.pid, 'fullscreen external application activation');
      }
      const before = frontmostPid();
      await main.webContents.executeJavaScript("nativeAPI.showQuickPanel()");
      await waitUntil(() => panel.isVisible() && panel.isFocused(), 'visible keyboard-focused panel');
      const panelWindowId = Number(panel.getMediaSourceId().split(':')[1]);
      assert(Number.isInteger(panelWindowId) && panelWindowId > 0, 'Panel did not expose its native window ID.');
      await waitUntil(() => {
        const status = readStatus(statusPath);
        return status.hostOnActiveSpace === true && status.electronOnScreenWindowIds?.includes(panelWindowId);
      }, 'panel on the external application active Space');
      await sleep(350);
      const after = frontmostPid();
      assert.equal(before, host.pid);
      assert.equal(after, host.pid, 'Panel activated Electron or changed the foreground application.');
      assert.equal(main.isVisible(), false, 'Quick panel showed the main window.');
      assert.equal(main.isFocused(), false, 'Quick panel focused the main window.');
      assert.equal(mainShows, 0);
      assert.equal(mainFocuses, 0);
      assert.equal(panel.isVisibleOnAllWorkspaces(), true);
      const click = async selector => {
        const {x,y,hit} = await read(`(()=>{
          const target=document.querySelector(${JSON.stringify(selector)});
          const r=target.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
          return {x,y,hit:target.contains(document.elementFromPoint(x,y))};
        })()`);
        assert(hit,'Click target is covered: '+selector);
        assert(clickPanel(panelWindowId,x,y));
      };
      const checkTab = async tab => {
        const row=tab==='notes'?'[data-note=n1]':'[data-record=r1]';
        await waitUntil(() => read(`state.tab==='${tab}' && document.querySelector('.tab[aria-selected=true]')?.dataset.tab==='${tab}' &&
            document.querySelectorAll('.pane.active').length===1 &&
            !!document.querySelector('.pane.active ${row}')?.getBoundingClientRect().height`),
          'visible '+tab+' row after one AppKit click',3000);
        assert(panel.isVisible() && panel.isFocused(),'Panel lost focus during interaction');
        assert.equal(main.isVisible(),false);
      };
      for(let i=0;i<12;i+=1){
        const tab=i%2?'clipboard':'notes';
        await click('#'+tab+'Tab');
        await checkTab(tab);
        if(i===0 || i===11) assert.equal(frontmostPid(),host.pid);
        if(i===4){
          await read('loadData()');
          await checkTab(tab);
        }
      }
      await click('#quickSearchInput');
      await waitUntil(() => read("document.activeElement.id==='quickSearchInput'"),'search field focus');
      for (const character of 'quick') panel.webContents.sendInputEvent({ type: 'char', keyCode: character });
      await waitUntil(() => read("state.quickSearch==='quick'"),'panel keyboard input');
      await click('#notesTab');
      await checkTab('notes');
      assert.equal(await read("document.getElementById('quickSearchInput').value"),'');
      await click('#clipboardTab');
      await checkTab('clipboard');
      assert.equal(await read("document.getElementById('quickSearchInput').value"),'quick');
      await read("(()=>{const input=document.getElementById('quickSearchInput');input.value='';input.dispatchEvent(new Event('input'))})()");
      panel.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
      panel.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
      await waitUntil(() => !panel.isVisible() && frontmostPid() === host.pid, 'return to external application after hide');
      assert.equal(main.isVisible(), false);
      assert.equal(copies,0,'Tab switches must not copy anything');
      assert.equal(mainShows+mainFocuses,0);
      console.log(JSON.stringify({ nativeMac: true, arch: process.arch, fullscreen, before, after, panelWindowId, hostOnActiveSpace: true, panelOnScreen: true, appKitTabClicks:14, productionPanel:true, mainHidden: true, input: 'quick', hiddenWithoutActivation: true }));
    }
    fs.writeFileSync(`${statusPath}.command`, 'windowed');
    await waitUntil(() => readStatus(statusPath).fullscreen === false, 'fixture fullscreen cleanup', 15000);
    console.log('Native macOS quick panel regression passed (windowed and fullscreen external application).');
  } finally {
    if (host && host.exitCode === null && !host.killed) host.kill('SIGTERM');
    if (panel && !panel.isDestroyed()) panel.destroy();
    if (main && !main.isDestroyed()) main.destroy();
  }
}

verifyPolicy();
if (process.platform !== 'darwin') {
  console.log('Native macOS foreground/Space checks skipped on this platform; policy mocks passed.');
  const { app } = require('electron');
  if (app) app.whenReady().then(() => app.quit());
} else {
  const { app } = require('electron');
  const timeout = setTimeout(() => { console.error('Native quick panel probe timed out.'); app.exit(1); }, 120000);
  verifyNativeMac().then(() => {
    clearTimeout(timeout);
    app.quit();
  }).catch(error => {
    clearTimeout(timeout);
    console.error(error);
    app.exit(1);
  });
}
