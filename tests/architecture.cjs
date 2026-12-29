'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const baseline = require('./fixtures/public-surface-9.3.12.json');
const { mainSources } = require('./source-reader.cjs');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function checkPages() {
  const { files } = require('../scripts/prepare-renderers.cjs').compilePages();
  const routes = require('../package.json').build.files.find(entry => entry.from === 'build/renderers');
  assert.deepEqual([...files.keys()].sort(), [...routes.filter].sort());
  const ids = new Set();
  for (const [page, expected] of Object.entries(baseline.views)) {
    const html = read(page);
    const staticHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
    const seen = new Set();
    for (const [, id] of staticHtml.matchAll(/\bid="([\w-]+)"/g)) {
      assert(!seen.has(id), 'Duplicate ID ' + page + '#' + id);
      seen.add(id);
      ids.add(page + '#' + id);
    }
    for (const id of expected) assert(seen.has(id), 'Missing ' + page + '#' + id);
    const packed = files.get(page);
    const script = page.replace('.html', '.scripts.js');
    if (page === 'screenshot-select.html') {
      assert(require('../package.json').build.files.includes(page));
    } else {
      assert.equal(packed.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''), staticHtml);
      assert(packed.includes('<script src="' + script + '" defer></script>'));
    }
    let offset = 0;
    const code = [];
    for (const [, tag, src, content] of html.matchAll(/<script([^>]*?\bsrc="([^"]+)"[^>]*|[^>]*)>([\s\S]*?)<\/script>/g)) {
      const value = src ? read(src) : content;
      if (!tag.includes('type="module"')) code.push(value);
      if (!src) continue;
      const at = files.get(script).indexOf(value, offset);
      assert(at >= offset, page + ' omits or reorders ' + src);
      offset = at + value.length;
    }
    new vm.Script(code.join('\n;\n'), { filename: page });
    for (const [, css] of html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) {
      assert(read(css).length > 0, css);
    }
  }
  return ids.size;
}

// Concatenating classic scripts hoists later function declarations. Run
// each asset independently as Chromium does, up to the actual DOM bootstrap.
function loadPage(page, nativeAPI) {
  const store = new Map();
  const context = vm.createContext({
    location: { search: '' }, URLSearchParams, URL, structuredClone, Intl,
    innerHeight: 820, innerWidth: 1280, nativeAPI,
    document: { documentElement: { classList: { add() {} } }, querySelector: () => null },
    localStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
  });
  context.window = context;
  const scripts = [...read(page).matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)];
  for (const [, file, inline] of scripts) {
    if (file?.endsWith('/boot.js')) break;
    vm.runInContext(file ? read(file) : inline, context, { filename: file || page });
  }
  return expression => vm.runInContext(expression, context);
}

async function checkPageOrder() {
  for (const platform of ['win32', 'darwin']) {
    for (const page of ['index.html', 'quick.html', 'sticky.html']) {
      const evaluate = loadPage(page, { platform });
      assert.equal(evaluate('typeof state'), 'object');
    }
  }
  const calls = [];
  const desktop = Object.fromEntries(baseline.unified.map(key => [key, function (...args) {
    assert.equal(this, desktop);
    calls.push([key, ...args]);
  }]));
  desktop.platform = 'win32';
  desktop.internalOnly = () => assert.fail('unlisted native method');
  const evaluate = loadPage('index.html', desktop);
  for (const name of baseline.unified) assert.equal(evaluate('typeof api.' + name), 'function', name);
  assert.equal(evaluate('api.internalOnly'), undefined);
  evaluate('api.listLocalMedia(); api.setMediaDownloadTaskPaused("row"); api.downloadParsedMediaVideo("a","b"); api.createStickyNoteWindow()');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['listLocalMedia', {}], ['setMediaDownloadTaskPaused', 'row', true],
    ['downloadParsedMediaVideo', 'a', 'b', 0], ['createStickyNoteWindow', {}],
  ]);
  const partial = loadPage('index.html', { platform: 'win32', getRecords: () => ['native'] });
  assert.deepEqual(await partial('api.getRecords()'), ['native']);
  assert((await partial('api.getNotes()')).length > 0);
  const preview = loadPage('index.html');
  const { VIDEO_PROVIDERS, detectVideoProvider } = require('../src/media-library');
  assert.deepEqual(VIDEO_PROVIDERS.map(row => row.id), ['douyin','tiktok','bilibili','xiaohongshu','kuaishou',
    'youtube','instagram','twitter','facebook']);
  for (const provider of VIDEO_PROVIDERS) {
    for (const host of provider.hosts) {
      const input = '分享 https://m.' + host + '/sample/。 复制';
      const value = detectVideoProvider(input);
      const page = await preview('api.resolveMediaVideoProvider(' + JSON.stringify(input) + ')');
      assert.equal(value.id,provider.id);
      assert.equal(page.id,value.id);
      assert.equal(page.sourceUrl,value.sourceUrl);
      assert.deepEqual(JSON.parse(JSON.stringify(page.portals)),value.portals);
      assert.equal(detectVideoProvider('https://' + host + '.invalid/path'),null);
    }
  }
  const notes = await preview('api.getNotes()');
  assert(notes.length);
  const settings = await preview('api.saveSettings({theme:"dark"})');
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.quickMenuHotkey, 'Ctrl+Alt+X');
  assert.equal((await preview('api.getNotes()')).length, notes.length);
}

async function checkBridge(platform) {
  let api;
  const calls = [];
  const ipc = new EventEmitter();
  ipc.invoke = async (channel, ...args) => {
    calls.push([channel, ...args]);
    if (channel === 'data:load') return { records: [], notes: [] };
    return [];
  };
  const contextBridge = { exposeInMainWorld(name, value) {
    assert.equal(name, 'nativeAPI');
    api = value;
  } };
  vm.runInNewContext(read('src/preload.js'), {
    process: { platform }, require: id => {
      assert.equal(id, 'electron');
      return { contextBridge, ipcRenderer: ipc };
    },
  });
  for (const name of baseline.preload) assert.equal(typeof api[name], name === 'platform' ? 'string' : 'function', name);
  assert.equal(api.platform, platform);
  // A mutation must send the operation, never an array read before another window's edit.
  await api.deleteNoteProject('gone');
  await api.moveInspiration('row', 'target');
  await api.reorderNoteProjects(['p2', 'p1']);
  assert.equal(calls.length, 3);
  for (const [channel, command] of calls) {
    assert.equal(channel, 'collections:change');
    assert(!('notes' in command || 'records' in command || 'settings' in command));
  }
  let delivered = 0;
  const dispose = api.onFileSearchFocus((...args) => {
    assert(!args.includes(ipc));
    delivered++;
  });
  ipc.emit('search:focus', ipc);
  dispose();
  ipc.emit('search:focus', ipc);
  assert.equal(delivered, 1);
  const loads = [];
  ipc.invoke = () => new Promise(resolve => loads.push(resolve));
  const waiting = api.getNotes();
  const off = api.onQuickRefresh(() => {});
  ipc.emit('quick:refresh', {});
  loads[0]({ notes: ['obsolete'] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loads.length, 2, 'an invalidated read must refetch even when no other reader is waiting');
  loads[1]({ notes: ['current'] });
  assert.deepEqual(await waiting, ['current']);
  off();
}

(async () => {
  const main = mainSources() + '\n' + read('src/yunx-hooks.cjs');
  const channels = [...main.matchAll(/ipcMain\.(?:handle|on)\('([^']+)'/g)].map(m => m[1]);
  for (const name of baseline.channels) assert.equal(channels.filter(c => c === name).length, 1, name);
  const ids = checkPages();
  await checkPageOrder();
  for (const platform of ['win32', 'darwin']) await checkBridge(platform);
  assert.equal(require('../integration/packages/official/legacy/video-portal-automation.cjs'),
    require('../src/media-portal-automation'));
  console.log('SURFACE_OK', baseline.preload.length, 'bridge entries,', channels.length,
    'IPC registrations (including parser prefix),', ids, 'static elements, both preload platforms');
})().catch(error => { console.error(error); process.exitCode = 1; });
