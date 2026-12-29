'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const loadService = require('./load-service.cjs');
const handlers = new Map();
const events = new EventEmitter();
const invoke = (name, sender, rect) => handlers.get('screenshot-selector:' + name)({ sender }, rect);
let selected, failLoad, failWrite, captures = 0, saved = 0, cropped;
const fakeImage = {
  isEmpty: () => false, getSize: () => ({ width: 640, height: 480 }),
  toJPEG: () => Buffer.from('preview'), toPNG: () => Buffer.from('test'),
  crop(rect) { cropped = rect; return this; },
};
class Selector extends EventEmitter {
  constructor() {
    super();
    this.webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {}, isDestroyed: () => !!this.destroyed,
      send: name => events.emit(name, this.webContents),
    });
    selected = this;
  }
  setMenuBarVisibility() {}
  isDestroyed() { return !!this.destroyed; }
  destroy() { this.destroyed = true; this.emit('closed'); }
  focus() {}
  show() { this.shown = true; }
}
const services = {
  windows: {}, clipboard: {
    imageHashFromBuffer: () => 'abc', rememberSelfClipboardDigest() {}, rememberDigest() {},
    addClipboardRecord() { saved++; },
  },
};
const capture = loadService('screenshot', {
  electron: {
    BrowserWindow: Selector, app: { getPath: () => 'fake' },
    ipcMain: { handle(name, fn) { assert(!handlers.has(name)); handlers.set(name, fn); } },
    clipboard: { writeImage: image => assert.equal(image, fakeImage) },
    screen: { getPrimaryDisplay: () => ({ id: 42, bounds: { width: 640, height: 480 } }) },
    desktopCapturer: { async getSources({ thumbnailSize }) {
      if (!thumbnailSize.width) return [];
      captures++;
      return [{ display_id: 42, thumbnail: fakeImage }];
    } },
  },
  fs: { mkdirSync() {}, writeFileSync() { if (failWrite) throw Error('Full'); } },
  './platform': {
    loadAppHtml: async () => { if (failLoad === true) throw Error('Failed'); return failLoad !== 'both'; },
    filePreviewUrl: filename => 'test:' + filename, runtimeLog() {},
  },
})(services).captureScreenshotToClipboard;

async function select(action, opacity = 0.4, focused = true) {
  let restored, refocused = 0;
  const owner = {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    isFocused: () => focused, focus: () => refocused++,
    getOpacity: () => opacity, setOpacity: next => { restored = next; },
  };
  const ready = once(events, 'screenshot-selector:init');
  const pending = capture({ hideWindow: true }, owner);
  assert.equal(restored, 0);
  assert.equal(await capture(), null);
  const [sender] = await ready;
  assert.equal(invoke('ready', {}), false);
  assert.equal(invoke('done', {}, { canceled: true }), null);
  assert(!selected.isDestroyed());
  assert(invoke('ready', sender) && selected.shown);
  action(sender);
  const result = await pending;
  assert(selected.isDestroyed());
  assert.equal(restored, opacity);
  assert.equal(refocused, Number(focused));
  assert.equal(invoke('ready', sender), false);
  return result;
}

const deadline = setTimeout(() => { console.error('Selector did not settle'); process.exit(1); }, 5000);
(async () => {
  handlers.get('screenshot:warmup')();
  const ok = await select(sender => invoke('done', sender, { x: -5, y: 470, width: 25, height: 42 }));
  assert.equal(ok.kind, 'image');
  assert.deepEqual(cropped, { x: 0, y: 470, width: 20, height: 10 });
  assert.equal(captures, 1);
  for (const rect of [{ canceled: true }, { x: NaN }, { x: 640 }, { height: 0 }, { width: Infinity }]) {
    assert.equal(await select(sender => invoke('done', sender, { x: 1, y: 1, width: 8, height: 8, ...rect }), 0, false), null);
  }
  assert.equal(await select(sender => sender.emit('render-process-gone')), null);
  assert.equal(await select(() => selected.destroy()), null);
  failLoad = true;
  assert.equal(await capture(), null);
  failLoad = 'both';
  assert.equal(await capture(), null);
  failLoad = false;
  failWrite = true;
  assert.equal(await select(sender => invoke('done', sender, { x: 0, y: 0, width: 4, height: 4 })), null);
  assert.equal(saved, 1);
  assert.equal(handlers.size, 4);
  console.log('CAPTURE_OK overlap, owner, current pixels, clipping, invalid rectangles, startup, crash, cancellation, disk failure, focus and opacity');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
