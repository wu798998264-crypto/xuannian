'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: tick, setTimeout: sleep } = require('node:timers/promises');
const loadService = require('./load-service.cjs');
const noop = () => {};
const yes = () => true;
const no = () => false;
const source = 'https://example.test/item1';
const asset = 'https://cdn.example.test/fixture.mp4';

class TestView {
  constructor() {
    this.webContents = Object.assign(new EventEmitter(), {
      isDestroyed: no, getURL: () => source, setAudioMuted: noop, focus: noop,
      debugger: new EventEmitter(), isLoading: no, getTitle: () => '',
      setWindowOpenHandler(fn) { this.open = fn; },
      navigationHistory: { canGoBack: no, canGoForward: no },
      session: { webRequest: { onResponseStarted: noop, onCompleted: noop, onErrorOccurred: noop } },
      sendInputEvent: event => this.events.push(event),
    });
    this.events = [];
  }
  setVisible() {}
  setBounds(bounds) { this.bounds = bounds; }
  getBounds() { return this.bounds; }
}

function fixture() {
  const calls = [];
  const mocks = { electron: { ipcMain: { on: noop, handle: noop }, WebContentsView: TestView },
    './platform': { runtimeLog: noop } };
  const services = {
    session: {}, windows: { mainWindow: { isDestroyed: no, isFocused: no, getContentBounds: () => ({}),
      webContents: { isDestroyed: no, send: (event, payload) => calls.push(payload) },
      contentView: { removeChildView: noop, addChildView: noop } } },
    provider: {
      mediaPortalRequestId: 1, mediaPortalPreviewPromises: new Map(), mediaPortalExpectedPopupDownloads: new WeakMap(),
      scheduleMediaPortalInput: noop, musicDownloadQueue: { wake: noop }, isExpectedMusicDownload: no,
      sanitizeRemoteMediaUrl: value => String(value || ''), expectMediaPortalPopupDownload: noop,
      consumeMediaPortalPopupDownload: noop, markMediaPortalDownloadStarted: noop,
      clearMediaPortalPreviewCapture(result = null) {
        const capture = this.mediaPortalPreviewCapture;
        if (!capture) return;
        this.mediaPortalPreviewCapture = null;
        clearTimeout(capture.timeout);
        clearTimeout(capture.startTimeout);
        if (!result) capture.control.cancel();
        capture.resolve(result);
      },
    },
  };
  const transfer = services.transfer = loadService('media-transfer', mocks)(services);
  transfer.configureMediaDownloadSession = noop;
  transfer.findMediaPreviewCache = () => null;
  const browser = services.browser = loadService('embedded-browser', mocks)(services);
  const view = browser.ensureMediaPortalView();
  const web = view.webContents;
  const preview = loadService('video-preview', mocks, {
    setTimeout: (fn, ms) => setTimeout(fn, ms === 8000 ? 40 : ms),
  })(services);
  const provider = services.provider;
  const state = () => ({ requestId: provider.mediaPortalRequestId, value: source });
  const parsed = { sourceUrl: source, downloadReady: true, candidateCount: 1, downloadActionReady: true };
  provider.mediaPortalParsedVideo = parsed;
  return { preview, view, web, browser, transfer, provider, services, state, parsed, calls };
}

async function oldPreview(which) {
  const { preview, web, browser, provider, transfer, state, parsed } = fixture();
  const oldScript = Promise.withResolvers();
  const secondScript = Promise.withResolvers();
  const clicks = Promise.withResolvers();
  let submitted = 0;
  web.executeJavaScript = () => submitted++ ? secondScript.promise : oldScript.promise;
  browser.dispatchTrustedMediaPortalDownloadClick = () => clicks.promise;
  transfer.startCapturedMediaPortalDownload = () => assert.fail('old preview started after replacement');
  const old = preview.prepareMediaPortalVideoPreview(state(), parsed);
  const first = provider.mediaPortalPreviewCapture;
  assert(first);
  if (which === 'native') {
    oldScript.resolve({ ok: true, nativeClickRequired: true, href: asset });
    await tick();
  }
  provider.mediaPortalRequestId++;
  provider.clearMediaPortalPreviewCapture();
  const next = preview.prepareMediaPortalVideoPreview(state(), parsed);
  const current = provider.mediaPortalPreviewCapture;
  assert(current && current !== first);
  if (which === 'reject') oldScript.reject(new Error('old frame gone'));
  else oldScript.resolve({ ok: true, href: asset });
  clicks.resolve(true);
  assert.equal(await old, null);
  assert.equal(provider.mediaPortalPreviewCapture, current);
  secondScript.resolve({ ok: true });
  await tick();
  provider.clearMediaPortalPreviewCapture({ url: 'file:///fixture.mp4' });
  assert.equal((await next).url, 'file:///fixture.mp4');
}

async function directPreview() {
  const { preview, web, transfer, provider, state, parsed } = fixture();
  const starts = [];
  transfer.startCapturedMediaPortalDownload = (_, url) => starts.push(url);
  const options = { ...parsed, previewUrl: asset, mediaActions: [{ id: 'video', href: asset }],
    qualityOptions: [{ href: asset, index: 0 }], downloadActionReady: false };
  const first = preview.prepareMediaPortalVideoPreview(state(), options);
  provider.clearMediaPortalPreviewCapture();
  assert.equal(await first, null);
  assert.deepEqual(starts, [asset], 'do not retry the same failed URL up to four times');
  const second = preview.prepareMediaPortalVideoPreview(state(), { ...options, mediaActions: [{ id: 'video', href: asset + '?new' }] });
  transfer.bindMediaDownloadTarget(web, {});
  provider.clearMediaPortalPreviewCapture();
  assert.equal(await second, null);
  assert.deepEqual(starts, [asset, asset], 'an explicit download supersedes preview fallbacks');
}

async function clicksAndPopups() {
  const { browser, web, view, provider, transfer } = fixture();
  let calls = 0;
  web.executeJavaScript = async () => { calls++; return { x: 100, y: 50 }; };
  const pending = browser.dispatchTrustedMediaPortalDownloadClick(view, yes);
  provider.mediaPortalRequestId++;
  assert.equal(await pending, false);
  assert.equal(calls,0);
  const navigation = browser.dispatchTrustedMediaPortalDownloadClick(view, yes);
  web.emit('did-start-navigation', { isMainFrame:true });
  assert.equal(await navigation, false);
  const measured = Promise.withResolvers();
  web.executeJavaScript = () => measured.promise;
  const changed = browser.dispatchTrustedMediaPortalDownloadClick(view, yes);
  await sleep(110);
  provider.mediaPortalRequestId++;
  measured.resolve({ x: 20, y: 15 });
  assert.equal(await changed, false);
  web.executeJavaScript = async () => null;
  assert.equal(await browser.dispatchTrustedMediaPortalDownloadClick(view, yes), false);
  assert.deepEqual(view.events, []);
  const submitted = Promise.withResolvers();
  web.executeJavaScript = async () => { submitted.resolve(); return true; };
  const parser = {};
  const paused = browser.dispatchTrustedMediaPortalDownloadClick(view, yes, parser);
  await submitted.promise;
  provider.mediaPortalRequestId++;
  await paused;
  assert.equal(parser.pageSubmitCount,1);
  assert.deepEqual(view.events,[]);
  web.executeJavaScript = async () => ({ x: 100, y: 50 });
  assert.equal(await browser.dispatchTrustedMediaPortalDownloadClick(view, yes), true);
  assert.deepEqual(view.events.map(e => e.type), ['mouseMove','mouseDown','mouseUp']);
  const downloads = [];
  transfer.startCapturedMediaPortalDownload = (_, url) => downloads.push(url);
  web.open({ url: asset });
  transfer.bindMediaDownloadTarget(web, {});
  await tick();
  assert.deepEqual(downloads, []);
  web.open({ url: asset });
  await tick();
  assert.deepEqual(downloads, [asset]);
}

async function waitForStart() {
  const { web, preview, transfer, provider, parsed, calls } = fixture();
  const triggered = [];
  const script = Promise.withResolvers();
  web.executeJavaScript = () => script.promise;
  transfer.startCapturedMediaPortalDownload = (_, url) => triggered.push(url);
  const old = preview.downloadParsedMediaVideo();
  await tick();
  transfer.bindMediaDownloadTarget(web, {});
  assert.equal((await old).code,'cancelled');
  script.resolve({ ok:true, href:asset });
  await tick();
  assert.deepEqual(triggered, []);
  assert.equal(calls.length,1,'new request must not receive a stale failure or hide event');
  const late = Promise.withResolvers();
  web.executeJavaScript = () => late.promise;
  assert.equal((await preview.downloadParsedMediaVideo()).ok,false);
  late.resolve({ ok:true, href:asset });
  await tick();
  assert.deepEqual(triggered, []);
  provider.mediaPortalParsedVideo = { ...parsed, qualityHref: asset };
  const direct = preview.downloadParsedMediaVideo();
  await tick();
  const target = transfer.mediaPortalDownloadTargets.get(web);
  assert(target.pendingStart?.active());
  assert.deepEqual(triggered, [asset]);
  const saved = target.pendingStart;
  saved.finish({ ok:true, filename:'fixture.mp4' });
  assert.equal((await direct).filename,'fixture.mp4');
  assert(!saved.active() && !target.pendingStart);
  saved.finish({ ok:false });
}

async function lateResolver() {
  const { web, transfer, provider } = fixture();
  const deferred = Promise.withResolvers();
  let resolved = false;
  provider.resolveBilibiliProgressiveDownload = async () => { resolved = true; return deferred.promise; };
  provider.mediaPortalPreviewCapture = { webContents: web, sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD' };
  const late = transfer.startCapturedMediaPortalDownload(web,'https://cdn.example.test/1.m4s');
  assert(resolved);
  const replacement = provider.mediaPortalPreviewCapture = { webContents: web, sourceUrl: source };
  deferred.resolve(asset);
  assert((await late).cancelled);
  assert.equal(provider.mediaPortalPreviewCapture, replacement);
}

(async () => {
  for (const direction of ['success','reject','native']) await oldPreview(direction);
  await directPreview();
  await clicksAndPopups();
  await waitForStart();
  await lateResolver();
  console.log('PORTAL_LIFETIME_OK preview ownership, navigation, delayed click, popup, stale retry, start and late resolver');
})().catch(error => { console.error(error); process.exitCode = 1; });
