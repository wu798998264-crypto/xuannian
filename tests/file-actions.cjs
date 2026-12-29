'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const { createMediaDownloads } = require('../src/media-downloads');
const loadService = require('./load-service.cjs');

async function exercise(dir) {
  const store = createMediaDownloads(path.join(dir, 'downloads.json'));
  const original = path.join(dir, '文件 #1.mp4');
  const hidden = path.join(dir, 'archive.mp4');
  const missing = path.join(dir, 'not-found.mp4');
  const spaced = path.join(dir, 'mac-file.txt') + ' ';
  const blocked = path.join(dir, 'pending');
  const pending = Promise.withResolvers();
  const calls = [];
  const handlers = {};
  let menu, decoded = 0, destroyed = false, active = 0, peak = 0, lookups = 0;
  fs.writeFileSync(original, 'ABCD');
  store.record({ id:'clip', name:'clip', status:'completed', path:original, receivedBytes:4, updatedAt:Date.now() });
  const bridge = loadService('file-actions', {
    fs: { promises: {
      async lstat(value, opts) { lookups++; return fs.promises.lstat(value, opts); },
      async stat(value) {
        if (value === blocked) return pending.promise;
        active++;
        peak = Math.max(active, peak);
        try { await tick(); return await fs.promises.stat(value === spaced ? original : value); }
        finally { active--; }
      },
    } },
    './platform': { appIconPath: () => '', attachmentKindFromPath: () => 'file', runtimeLog() {} },
    electron: {
      ipcMain: { handle(name, fn) { handlers[name] = fn; }, on() {} },
      shell: {
        openPath: async value => { calls.push(['open',value]); return ''; },
        showItemInFolder: value => calls.push(['reveal',value]),
      },
      nativeImage: { createFromPath() { decoded++; return { isEmpty: () => false, resize: () => 'small' }; } },
      dialog: { showOpenDialog: async () => ({ filePaths: [missing, dir, ...Array(20).fill(original)] }) },
      Menu: { buildFromTemplate(items) { menu = items; return { popup() {} }; } },
    },
  })({ windows: { applicationWindowForWebContents: () => null }, downloads: { mediaDownloads: () => store } });
  const event = { sender: { isDestroyed: () => destroyed, startDrag({file,icon}) { calls.push(['drag',file,icon]); } } };
  const invoke = (key, value, id) => handlers['file:' + key](event,value,id);
  assert(await invoke('open',original,'clip'));
  assert.equal(lookups,1,'one stat for an owned file');
  assert(!await invoke('open',original,'outdated'));
  assert(!await invoke('open',{ path:original }));
  assert(!await invoke('open','relative'));
  assert(!await invoke('showInFolder',original+'\0'));
  assert(!await invoke('showContextMenu',missing));
  assert(await invoke('startDrag',original,'clip'));
  assert(await invoke('startDrag',spaced));
  assert.deepEqual(calls.at(-1),['drag',spaced,'small']);
  assert.equal(decoded,1,'reuse native drag icon');
  assert(await invoke('showContextMenu',original,'clip'));
  const n = calls.length;
  fs.renameSync(original,hidden);
  fs.writeFileSync(original,'EFGH');
  assert(!await menu[0].click());
  assert(!await menu[1].click());
  assert(!await invoke('startDrag',original,'clip'));
  assert.equal(calls.length,n,'open menu must not authorize a replacement');
  const late = invoke('startDrag',blocked);
  assert(await invoke('showInFolder',spaced));
  assert.deepEqual(calls.at(-1),['reveal',spaced]);
  destroyed = true;
  pending.resolve(fs.statSync(original));
  assert(!await late,'a detached renderer must not start a drag');
  const selected = await bridge.selectInspirationFiles();
  assert.equal(selected.length,20);
  assert(selected.every(item => item.path === original && item.size === 4));
  assert(peak > 1 && peak <= 8, 'multi-selection must have bounded concurrency');
  console.log('FILE_ACTIONS_OK exact path, late drag, cached icon, missing inputs, one stat and menu revalidation');
}

const root = fs.mkdtempSync(path.join(os.tmpdir(),'xn-file-actions-'));
exercise(root).catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root,{ recursive:true, force:true }));
