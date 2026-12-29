'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-media-latency-'));
app.setPath('userData', root);
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');

// Run identical work on a 9.3.12 checkout and the current build. Durations
// include synchronous style/layout for visual operations, without network I/O.
async function exercise(count) {
  const assert = (ok, what) => { if (!ok) throw Error(what); };
  const results = {};
  const measure = (name, rounds, batch, work) => {
    const samples = [];
    // Quantization of performance.now() hides very short cached operations.
    // Increase repetition only when a complete batch is under one millisecond.
    if (batch > 1) {
      // Warm each input, including the first sort for every requested kind.
      // A single cold miss must not set the batch size for a cache-hit test.
      for (let i = 0; i < batch; i++) work(i);
      for (;;) {
        const start = performance.now();
        for (let i = 0; i < batch; i++) work(i);
        if (performance.now() - start >= 3 || batch >= 65536) break;
        batch *= 2;
      }
    }
    for (let i = -3; i < rounds; i++) {
      const start = performance.now();
      for (let j = 0; j < batch; j++) work((i + 3) * batch + j);
      if (i >= 0) samples.push((performance.now() - start) / batch);
    }
    samples.sort((a, b) => a - b);
    const at = q => +samples[Math.ceil(samples.length * q) - 1].toFixed(6);
    const mean = samples.reduce((sum, item) => sum + item, 0) / rounds;
    results[name] = { median: at(.5), p95: at(.95), mean: +mean.toFixed(7), rounds, batch };
  };
  const items = Array.from({ length: 18000 }, (_, index) => {
    const location = index < 12000 ? 'downloads' : 'favorites';
    const directory = 'C:/' + location;
    const kind = ['video', 'audio', 'image'][index % 3];
    const name = '演示-' + String(index).padStart(5, '0') + ['.mp4', '.wav', '.jpg'][index % 3];
    return { location, name, kind, directory, path: directory + '/' + name, size: index + 1,
      favorite: location === 'favorites', collection: '', modifiedAt: 1800000000000 - index };
  });
  const tasks = Array.from({ length: count }, (_, i) => ({
    id: 'done-' + i, name: '任务' + i + '.mp4', path: 'C:/example/' + i + '.mp4', totalBytes: i + 1,
    status: 'completed', available: true, receivedBytes: i + 1, updatedAt: 1800000000000 - i,
  }));
  api.listLocalMedia = async () => ({ items, ok: true, collections: { downloads: {}, favorites: {} } });
  api.setMediaBrowserBounds = () => true;
  state.media.downloadTasks = tasks;
  await switchView('media', { skipCoach: true });
  setMediaTab('downloads');
  await refreshMediaLibrary({ quiet: true });
  const list = document.querySelector('#mediaDownloadsList');
  const search = document.querySelector('#mediaDownloadsSearch');
  const bubble = document.querySelector('#mediaDownloadCount');
  const progress = i => updateMediaDownloadTask({
    id: 'active', videoJobId: 'local', name: '进行中.mp4', status: 'downloading',
    receivedBytes: i % 99, totalBytes: 100, phase: 'transfer', pausable: false,
  });
  progress(1);
  measure('progressMs', 21, 32, progress);
  progress(61);
  assert(bubble.textContent === '61%', 'visible progress stopped updating');
  measure('lookupMs', 17, 128, i => {
    const id = 'done-' + (count - 1 - (i % 127));
    assert(mediaDownloadTaskById(id)?.id === id, 'missing history');
  });
  measure('typeFilterMs', 23, 3, i => {
    state.media.localKinds.downloads = ['all', 'audio', 'video'][i % 3];
    assert(filteredMediaItems('downloads').length === (i % 3 ? 4000 : 12000), 'filter count');
  });
  state.media.localKinds.downloads = 'all';
  measure('textFilterMs', 21, 2, i => {
    search.value = '演示-' + String(i % 11).padStart(2, '0');
    assert(filteredMediaItems('downloads').length === 1000, 'text match');
  });
  search.value = '';
  setMediaLocalKind('downloads', 'all');
  measure('scrollOneRowMs', 43, 1, i => {
    list.scrollTop = 61 * (40 + i);
    renderMediaList('downloads');
    assert(list.querySelector('[data-media-row="' + (40 + i) + '"]'), 'missing row');
    void list.scrollHeight;
  });
  measure('jumpMs', 23, 1, i => {
    list.scrollTop = (i * 1621 % 11500) * 61;
    renderMediaList('downloads');
    void list.scrollHeight;
  });
  for (const i of [39, 46, 59, 50, 47, 31, 22, 18, 9, 0, 11999, 11988, 11976]) {
    list.scrollTop = i * 61;
    renderMediaList('downloads');
    const rows = [...list.querySelectorAll('[data-media-row]')];
    assert(rows.some(row => Number(row.dataset.mediaRow) === i), 'reverse scroll lost row ' + i);
    assert(rows.every((row, j) => Number(row.dataset.mediaRow) === Number(rows[0].dataset.mediaRow) + j
      && row.dataset.mediaPath === items[Number(row.dataset.mediaRow)].path), 'incorrect row binding');
  }
  measure('modeToLayoutMs', 21, 1, i => {
    setMediaLocalKind('downloads', ['audio', 'image', 'video'][i % 3]);
    void list.scrollHeight;
  });
  updateMediaDownloadTask({ id: 'active', status: 'completed', name: '完成.mp4', path: 'C:/done.mp4' });
  assert(mediaDownloadTaskById('active').status === 'completed', 'stale completion');
  assert(state.media.downloadTasks.length === count + 1, 'history lost');
  assert(list.querySelectorAll('[data-media-row]').length < 60, 'unbounded list');
  return { count, items: items.length, units: 'milliseconds', results };
}

async function run() {
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1280, height: 820, webPreferences: { backgroundThrottling: false } });
  try {
    await win.loadFile(path.join(bundle, 'index.html'));
    await win.webContents.executeJavaScript("localStorage.setItem('xuannian.onboarding.first-run.v1','seen')");
    const n = Number(process.argv.find(v => v.startsWith('--count='))?.slice(8) || 3000);
    assert(Number.isInteger(n) && n >= 256 && n <= 100000);
    const result = await win.webContents.executeJavaScript('(' + exercise.toString() + ')(' + n + ')', true);
    console.log('MEDIA_METRICS_OK ' + JSON.stringify({ version: require(path.join(bundle, 'package.json')).version, ...result }));
  } finally { win.destroy(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  app.exit(process.exitCode || 0);
});
