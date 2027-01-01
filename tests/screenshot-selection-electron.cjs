'use strict';
// Use the real selector, compositor, IPC and PNG writer. No real desktop pixels,
// clipboard writes or profile data are involved in this test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { app, BrowserWindow, clipboard, desktopCapturer, nativeImage, screen } = require('electron');
const root = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-selection-'));
app.setName('XuanNianSelectionTest');
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.on('window-all-closed', () => {});
let source, representation, shown, display, placed, copied, records = 0;
let width, height;
const errors = [];
function makeGrid(w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++) {
    data[i++] = x % 2 ? 255 : 0;
    data[i++] = y % 2 ? 211 : 32;
    data[i++] = (x + 3*y) % 256;
    data[i++] = 255;
  }
  return data;
}
function checkPixels(image, rect, label) {
  const scaleFactor = Math.max(...image.getScaleFactors());
  const physical = nativeImage.createFromBuffer(image.toPNG({scaleFactor}));
  const size = physical.getSize(), bytes = physical.toBitmap();
  assert(Math.abs(size.width - rect.width) <= (label === 'surface' ? 2 : 0), label + ' width ' + size.width);
  assert(Math.abs(size.height - rect.height) <= (label === 'surface' ? 2 : 0), label + ' height ' + size.height);
  const length = Math.min(size.width, rect.width) * 4;
  for (let y = 0; y < Math.min(rect.height, size.height); y++) {
    const input = ((rect.y + y) * width + rect.x) * 4;
    const output = y * size.width * 4;
    assert(source.subarray(input,input+length).equals(bytes.subarray(output,output+length)), label + ' row ' + y);
  }
}
async function run() {
  await app.whenReady();
  display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // Do not follow a real cursor that moves between screens during this probe.
  if (process.argv.includes('--4k')) {
    display = {...display, bounds:{...display.bounds,
      width:Math.round(3840/display.scaleFactor), height:Math.round(2160/display.scaleFactor)}};
  }
  screen.getDisplayNearestPoint = () => display;
  const { bounds, scaleFactor:dpr } = display;
  width = Math.round(bounds.width * dpr);
  height = Math.round(bounds.height * dpr);
  source = makeGrid(width, height);
  desktopCapturer.getSources = async ({types, thumbnailSize}) => {
    assert.deepEqual(types, ['screen']);
    assert.deepEqual(thumbnailSize, {width,height});
    return [{display_id:String(display.id), thumbnail:nativeImage.createFromBitmap(source,
      {width,height,scaleFactor:representation})}];
  };
  clipboard.writeImage = image => { copied = image; };
  app.on('browser-window-created', (_event, win) => {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.show = () => win.showInactive();
    win.focus = () => {};
    win.webContents.on('console-message', detail => {
      if (detail.level === 'error') errors.push(detail.message);
    });
    shown = win;
  });
  const capture = require(path.join(root, 'src/main/screenshot'))({
    windows:{}, clipboard:{
      imageHashFromBuffer:()=>'test', rememberSelfClipboardDigest(){},
      addClipboardRecord() { records++; },
    },
    store:{loadData:()=>({stickyNotes:[]}),saveData:data=>data},
    sync:{broadcastDataRefresh(data) { placed = data.stickyNotes[0]; }},
    sticky:{showStickyNoteWindow(){}},
  }).captureScreenshotToClipboard;
  const evaluate = code => shown.webContents.executeJavaScript(code);
  const frame = () => evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  async function start(rep) {
    representation = rep;
    const pending = capture();
    const win = shown;
    assert(win && !win.isDestroyed());
    await Promise.race([once(win,'show'), pending.then(() => { throw Error('Selector closed before ready ' + errors); })]);
    const actual = win.getContentBounds();
    for (const key of ['x','y','width','height']) {
      assert(Math.abs(actual[key] - bounds[key]) <= 1, JSON.stringify({actual,bounds}));
    }
    const metrics = await evaluate('[innerWidth,innerHeight,devicePixelRatio,shot.width,shot.height]');
    assert.deepEqual(metrics.slice(2),[dpr,width,height]);
    assert(Math.abs(metrics[0]-bounds.width)<=1 && Math.abs(metrics[1]-bounds.height)<=1);
    await evaluate('document.getElementById("hint").hidden = true');
    await frame();
    const surface = await win.webContents.capturePage();
    checkPixels(surface, {x:0,y:0,width,height}, 'surface');
    console.log('FRAME_OK', JSON.stringify({bounds, actual, dpr, width, height, representation}));
    return {pending};
  }
  async function drag(x, y, tx, ty) {
    const send = (type,x,y) => shown.webContents.sendInputEvent({type, x, y, button:'left', clickCount:1,
      modifiers:type === 'mouseMove' ? ['leftButtonDown'] : []});
    send('mouseDown',x,y); send('mouseMove',tx,ty); send('mouseUp',tx,ty);
    await frame();
    assert.deepEqual(errors,[]);
  }
  const one = await start(1);
  await drag(188,136,40,32);
  await drag(80,80,92,96);
  await drag(200,152,216,164);
  const x = Math.round(52*dpr), y = Math.round(48*dpr);
  const expected = { x, y, width:Math.round(216*dpr)-x, height:Math.round(164*dpr)-y };
  assert.deepEqual(await evaluate('({...rect})'), expected);
  assert.equal(await evaluate('getComputedStyle(selection).backgroundColor'), 'rgba(0, 0, 0, 0)');
  await evaluate('document.getElementById("pinBtn").click();true');
  const result = await one.pending;
  assert(result.pin && placed.attachments[0].path === result.path);
  checkPixels(nativeImage.createFromPath(result.path), expected, 'png');
  checkPixels(copied, expected, 'clipboard');
  const two = await start(2);
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"a",ctrlKey:true}));true');
  await evaluate('document.getElementById("okBtn").click();true');
  const full = await two.pending;
  checkPixels(nativeImage.createFromPath(full.path), {x:0,y:0,width,height}, 'full');
  const three = await start(1);
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));true');
  assert.equal(await three.pending,null);
  const four = await start(1);
  await drag(40,32,188,136);
  const target = shown.webContents;
  for (const clickCount of [1,2]) {
    for (const type of ['mouseDown','mouseUp']) {
      target.sendInputEvent({type,x:92,y:84,button:'left',clickCount});
    }
  }
  const doubleClick = await Promise.race([four.pending,new Promise((_,reject) =>
    setTimeout(()=>reject(Error('Double click did not finish')),2400))]);
  assert(doubleClick?.path);
  const five = await start(1);
  await evaluate('window.dispatchEvent(new MouseEvent("contextmenu"));true');
  assert.equal(await five.pending,null);
  assert.equal(records,3);
  assert.equal(BrowserWindow.getAllWindows().length,0);
  assert.deepEqual(errors,[]);
  console.log('SCREENSHOT_PIXELS_OK draw, move, resize, pin, PNG, clipboard, Retina, select all, double click, cancel');
}
run().then(()=>app.exit(0),error=>{console.error(error,errors);app.exit(1);});
setTimeout(()=>{console.error('Screenshot selector timed out',errors);app.exit(2);},55000).unref();
