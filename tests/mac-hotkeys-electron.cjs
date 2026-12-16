'use strict';
// Node launches isolated Electron processes to exercise migration, persistence
// and the OS registry. The separate holder never receives clipboard or app data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const keys = require('../src/mac-hotkeys');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, message, timeout = 12000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await wait(35);
  } while (Date.now() < end);
  throw Error('Timed out: ' + message);
}
const desired = {
  quickMenuHotkey: 'Meta+Alt+K', screenshotHotkey: 'Ctrl+Alt+K',
  quickStickyHotkey: 'Ctrl+Alt+B', fileSearchHotkey: 'Meta+Alt+Shift+9',
};

async function launch() {
  if (process.platform !== 'darwin' || (!process.env.CI && !process.argv.includes('--native'))) {
    console.log('Native Mac shortcut probe runs on macOS CI or with --native.');
    return;
  }
  if (!process.env.XUANNIAN_TEST_BUNDLE) require('../scripts/build-mac-shortcut-check.cjs')();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-mac-keys-'));
  const env = { ...process.env, XN_MAC_SHORTCUT_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = require('electron');
  const run = phase => {
    const result = spawnSync(electron, [__filename,phase], { env, stdio:'inherit', timeout:60000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Mac shortcut probe failed at ' + phase);
  };
  const executable = path.join(profile,'mac-hotkey-holder');
  const build = spawnSync('xcrun',['clang','-fobjc-arc','-framework','AppKit','-framework','Carbon',
    path.join(__dirname,'fixtures','mac-hotkey-holder.m'),'-o',executable],{stdio:'inherit',timeout:60000});
  assert.equal(build.status,0,'Could not build the exclusive shortcut holder');
  const holder = spawn(executable,[profile],{ env, stdio:'inherit' });
  try {
    await until(() => {
      assert.equal(holder.exitCode,null,'Conflict holder failed');
      return fs.existsSync(path.join(profile, 'ready'));
    }, 'shortcuts reserved by a different application');
    run('save');
    fs.writeFileSync(path.join(profile,'release'),'');
    await until(() => holder.exitCode !== null, 'conflict holder cleanup');
    assert.equal(holder.exitCode,0);
    run('restart');
    run('legacy-key-restart');
    console.log('MAC_HOTKEYS_OK ' + JSON.stringify({ arch:process.arch, realRegistry:true,
      coldStarts:3, occupiedBySecondProcess:true, rollback:true, shortcuts:desired }));
  } finally {
    if (holder.exitCode === null) holder.kill('SIGTERM');
    assert.equal(path.dirname(profile),path.resolve(os.tmpdir()));
    assert(path.basename(profile).startsWith('xn-mac-keys-'));
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
}

if (!process.versions.electron) {
  launch().catch(error => { console.error(error); process.exitCode=1; });
  return;
}

const { app, BaseWindow, clipboard, globalShortcut, session } = require('electron');
const root = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname,'..');
const profile = process.env.XN_MAC_SHORTCUT_DIR;
assert(profile && path.basename(profile).startsWith('xn-mac-keys-'));
const phase = process.argv[2];
const fixture = path.join(profile,'玄念','xuannian-data.json');
const readProfile = () => JSON.parse(fs.readFileSync(fixture,'utf8'));
const timeout = setTimeout(() => { console.error('Shortcut test timed out',phase); app.exit(1); },95000);
async function probe() {
  app.setName('XuanNianMacShortcutProbe');
  app.setAppPath(root);
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  const register = globalShortcut.register.bind(globalShortcut);
  require('./isolate-media-probe')(profile,root);
  globalShortcut.register = (name,fn) => {
    const registered=register(name,fn);
    console.log('Native registration',phase,name,registered,globalShortcut.isRegistered(name));
    return registered;
  };
  clipboard.write = clipboard.writeText = clipboard.clear = () => {};
  app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest(
    { urls:['http://*/*','https://*/*'] },(_,done)=>done({cancel:true})));
  if (phase === 'save') {
    const addon = root.endsWith('.asar') ? path.join(path.dirname(root),'native','xuannian-shortcut-check.node')
      : path.join(root,'build','mac-native','xuannian-shortcut-check.node');
    const native = require(addon);
    await app.whenReady();
    assert.equal(native.available('Control+Alt+D'),false,'Exclusive shortcut must be detected');
    assert.equal(native.available('Command+Alt+Shift+P'),false,'Second exclusive shortcut must be detected');
    assert.equal(native.available('Command+Alt+K'),true,'Free shortcut must be available');
    fs.writeFileSync(fixture, JSON.stringify({
      settings:{ quickMenuHotkey:'Ctrl+Alt+X', screenshotHotkey:'Ctrl+Alt+D',
        fileSearchHotkey:'Ctrl+Alt+A', quickStickyHotkey:'Ctrl+Alt+S' },
      records:[{id:'r',type:'text',content:'clipboard fixture',createdAt:Date.now()}],
      notes:[{id:'n',projectId:'cp1',type:'text',content:'favorite fixture',order:1,createdAt:Date.now()}],
    }));
  }
  require(path.join(root,'src/main'));
  await app.whenReady();
  const main = await until(() => BaseWindow.getAllWindows().find(w =>
    w.webContents?.getURL().endsWith('/index.html') && !w.webContents.isLoading()), 'production window');
  const ui = (fn,...args) => main.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  await until(() => ui(() => typeof state==='object' && state.settings.macHotkeysVersion===1), 'production settings');
  await ui(async () => {
    localStorage.setItem(onboardingKeys.firstRun,'seen');
    closeModal();
    await switchView('settings',{skipCoach:true});
  });
  const capture = (id,key,code,modifiers) => ui((id,key,code,modifiers) => {
    const field = document.getElementById(id);
    field.focus();
    field.dispatchEvent(new KeyboardEvent('keydown',{key,code,bubbles:true,cancelable:true,...modifiers}));
    renderSettings(); // A concurrent data refresh must not discard the edit.
    return field.value;
  },id,key,code,modifiers);
  const save = async (expectedError = '') => {
    await ui(() => document.getElementById('saveSettings').click());
    await until(() => ui(() => !document.getElementById('saveSettings').disabled || !!document.querySelector('#confirmModal')), 'save completion');
    const error = await ui(() => document.querySelector('#modalBox .modal-message')?.textContent || '');
    if (expectedError) {
      assert(error.includes(expectedError), 'Wrong conflict prompt: '+error);
      await ui(() => document.querySelector('#confirmModal').click());
      await until(() => ui(() => !document.getElementById('saveSettings').disabled),'dismiss conflict');
    } else {
      assert(!error,'Unexpected error: '+error);
    }
  };
  const check = async expected => {
    const settings = await ui(() => nativeAPI.getSettings());
    const disk = readProfile();
    assert.equal(disk.settings.macHotkeysVersion,1);
    assert.equal(disk.records[0].content,'clipboard fixture');
    assert.equal(disk.notes[0].content,'favorite fixture');
    for (const [key,value] of Object.entries(expected)) {
      assert.equal(disk.settings[key],value,'persisted '+key);
      assert.equal(settings[key],value,'loaded '+key);
      assert(globalShortcut.isRegistered(keys.accelerator(value)),'native binding '+key+' '+value);
    }
  };
  if (phase === 'save') {
    assert.equal(await ui(() => document.querySelector('#settingHotkey').value),'Command+Option+X');
    assert.equal(await ui(() => document.querySelector('#settingScreenshotHotkey').value),'Control+Option+D');
    assert.deepEqual(await ui(async () => Object.keys(await nativeAPI.getShortcutIssues())),['screenshotHotkey']);
    assert.equal(await capture('settingHotkey','˚','KeyK',{metaKey:true,altKey:true}),'Command+Option+K');
    await save();
    await check({quickMenuHotkey:desired.quickMenuHotkey});
    assert(!globalShortcut.isRegistered('Command+Alt+X'));
    await capture('settingHotkey','J','KeyJ',{ctrlKey:true,altKey:true});
    await capture('settingStickyHotkey','P','KeyP',{metaKey:true,altKey:true,shiftKey:true});
    await save('占用');
    await check({quickMenuHotkey:desired.quickMenuHotkey,quickStickyHotkey:keys.defaults.quickStickyHotkey});
    assert(!globalShortcut.isRegistered('Control+Alt+J'));
    await capture('settingHotkey','Dead','KeyK',{metaKey:true,altKey:true});
    await capture('settingStickyHotkey','˚','KeyK',{metaKey:true,altKey:true});
    await save('重复');
    assert.equal(await capture('settingScreenshotHotkey','˚','KeyK',{ctrlKey:true,altKey:true}),'Control+Option+K');
    await capture('settingStickyHotkey','∫','KeyB',{ctrlKey:true,altKey:true});
    await capture('settingFileSearchHotkey','·','Digit9',{metaKey:true,altKey:true,shiftKey:true});
    await save();
    await check(desired);
    assert.deepEqual(await ui(() => nativeAPI.getShortcutIssues()),{});
  } else if (phase === 'restart') {
    await check(desired);
    assert.equal(await ui(() => document.querySelector('#settingStickyHotkey').value),'Control+Option+B');
    await capture('settingHotkey','X','KeyX',{shiftKey:true});
    await save();
    await check({...desired,quickMenuHotkey:'Shift+X'});
  } else {
    assert.equal(phase,'legacy-key-restart');
    await check({...desired,quickMenuHotkey:'Shift+X'});
    await ui(() => document.getElementById('resetAllHotkeys').click());
    await save();
    await check(keys.defaults);
  }
  console.log('Mac settings phase passed:',phase,process.arch);
}

probe().then(() => {
  clearTimeout(timeout);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
