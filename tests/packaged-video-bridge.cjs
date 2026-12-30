'use strict';
// Run in native Electron against the actual app archive, JVM and signed binaries.
// The required checks use only local fixtures. An explicit live check uses the
// existing public test sample, never a device's clipboard or signed-in profile.
const { app, BrowserWindow } = require('electron');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const bundle = process.env.XUANNIAN_TEST_BUNDLE;
assert(bundle && path.isAbsolute(bundle) && path.basename(bundle) === 'app.asar');
const dir = path.dirname(bundle);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-packaged-parser-'));
app.setName('XuanNianPackagedParserTest');
app.setPath('userData', tmp);
app.setPath('sessionData', tmp);
app.on('window-all-closed', event => event.preventDefault());
process.env.SHENSI_YUNX_ROOT = path.join(dir, 'yunx', 'runtime');
process.env.SHENSI_YUNX_CLASSES = path.join(dir, 'yunx', 'classes');
const load = name => import(pathToFileURL(path.join(bundle, 'integration', 'apps', 'desktop', name + '.mjs')).href);
const timer = setTimeout(() => { console.error('Packaged parser timed out'); app.exit(1); }, 80000);

async function run() {
  await app.whenReady();
  const { createYunxEngine } = await load('yunx-engine');
  const { createParserBrowser } = await load('parser-browser');
  const { createYunxVideoParser } = await load('yunx-video-parser');
  const engine = createYunxEngine();
  try {
    const response = await engine.request({ action:'version' }, { signal:AbortSignal.timeout(15000) });
    assert.equal(response.version, '1.3.4');
    await assert.rejects(engine.request({ action:'parse', url:'https://example.invalid/invalid' },
      { signal:AbortSignal.timeout(12000) }), /不支持此视频链接/);
    assert.equal((await engine.request({ action:'version' })).version, response.version);
  } finally { engine.close(); }

  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' });
    res.end('<!doctype html><main data-id="42">本地测试作品</main>');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const browser = createParserBrowser({ BrowserWindow, allowTestLoopback:true });
  try {
    const result = await browser.extract({
      url:'http://127.0.0.1:' + server.address().port + '/work',
      ready:'!!document.querySelector("main")',
      extract:'document.querySelector("main").textContent',
      key:randomUUID(), timeout:12000,
    }, { signal:AbortSignal.timeout(15000) });
    assert.equal(result, '本地测试作品');
  } finally {
    browser.close();
    server.closeAllConnections();
    server.close();
  }
  console.log('PACKAGED_PARSER_OK', process.platform, process.arch, 'ASAR imports, Java parsing and isolated browser');
  if (!process.argv.includes('--public-sample')) return;
  const parser = createYunxVideoParser({ BrowserWindow });
  const jobId = 'video-' + randomUUID(), start = Date.now();
  try {
    // Same published sample as tests/media-real-sites.js. Only request the
    // result/short header probe. Do not save the media or log any URLs.
    const result = await parser.parse({ jobId,
      sourceText:'公开作品 https://v.douyin.com/RSoqNxKyWQE/ 复制此链接，打开抖音',
      signal:AbortSignal.timeout(26000) });
    const videos = result.options.filter(item => item.kind === 'video');
    console.log('PUBLIC_LINK_RESULT', JSON.stringify({ arch:process.arch, ms:Date.now() - start,
      videos:videos.length, checkedMp4Header:videos.some(item => item.shareFallback === true) }));
  } catch (error) {
    // Availability and regional restrictions of an external service cannot
    // certify or invalidate an installer. Keep a separate, explicit outcome.
    console.log('PUBLIC_LINK_UNAVAILABLE', JSON.stringify({ arch:process.arch, ms:Date.now() - start,
      code:String(error.code || error.name).replace(/[^A-Za-z0-9_]/g, '').slice(0, 60) }));
  } finally { parser.stop(jobId); parser.close(); }
}
run().then(() => { clearTimeout(timer); app.exit(0); },
  error => { console.error(error); app.exit(1); });
