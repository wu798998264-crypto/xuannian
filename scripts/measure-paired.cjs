'use strict';

// Run both trusted versions locally in the SAME Electron, using independent
// profiles. Keep all runs and distinguish batched operations from layout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { measure } = require('./test-suite.cjs');
const project = path.resolve(__dirname, '..');
const [previous, candidate = project, count = '3', mode = 'full'] = process.argv.slice(2);
assert(previous && Number.isSafeInteger(+count) && +count > 0, 'Expected a baseline directory, optional candidate and rounds');
assert(['full','daily'].includes(mode), 'Use full or daily as the benchmark mode');
const versions = [path.resolve(previous), path.resolve(candidate)];
const parent = fs.realpathSync(os.tmpdir());
const runs = [];
// Separate fresh process launches, spaced openings, and the real renderer
// response to a synthetic copy notification from the saturation benchmarks.
const interactions = measure.find(test => test.marker === 'INTERACTION_METRICS_OK');
const daily = [
  { ...interactions, marker: 'STARTUP_METRICS_OK', env: { XUANNIAN_STARTUP_METRICS: '1' } },
  { ...measure.find(test => test.marker === 'QUICK_REBUILD'), marker: 'CADENCE_METRICS', env: { XUANNIAN_PERF_CADENCE: '1' } },
];
if (process.platform === 'win32') {
  for (const size of ['short','long']) daily.push({
    ...interactions, marker: 'CLIPBOARD_SURFACE_OK', env: { XUANNIAN_PERF_CLIPBOARD_UI: size },
  });
}

function probe(test, side) {
  const temp = fs.mkdtempSync(path.join(parent, 'xn-paired-'));
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, ELECTRON_NO_ATTACH_CONSOLE: '1',
    XUANNIAN_TEST_BUNDLE: versions[side] };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'XUANNIAN_STARTUP_METRICS', 'XUANNIAN_TEST_GEOMETRY',
    'XUANNIAN_TEST_RECOVER', 'XUANNIAN_TEST_NAVIGATION', ...Object.keys(env).filter(key=>key.startsWith('XUANNIAN_PERF_'))]) delete env[key];
  Object.assign(env, test.env, { XUANNIAN_PERF_BASELINE: side ? '0' : '1' });
  try {
    const binary = test.electron ? require('electron') : process.execPath;
    const result = spawnSync(binary, [path.join(project, 'tests', test.name), ...test.args], {
      env, cwd: project, windowsHide: true, timeout: 240000, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || !result.stdout.includes(test.marker + ' {')) {
      throw Error(test.name + ' failed\n' + result.stdout.slice(-2000) + '\n' + result.stderr.slice(-2000));
    }
    const values = {};
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^([A-Z_]+) (\{.*\})$/.exec(line);
      if (match) values[match[1]] = JSON.parse(match[2]);
    }
    assert(values[test.marker], test.marker);
    return values;
  } finally {
    assert.equal(path.dirname(temp), parent);
    assert(path.basename(temp).startsWith('xn-paired-'));
    fs.rmSync(temp, { force: true, recursive: true, maxRetries: 6, retryDelay: 150 });
  }
}

function med(numbers) {
  assert(numbers.every(Number.isFinite));
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarize(data) {
  const rows = {};
  function collect(group, metrics) {
    for (const [key, value] of Object.entries(metrics)) {
      if (!key.endsWith('Ms')) continue;
      (rows[group + '.' + key] ||= []).push(typeof value === 'number' ? { median: value } : value);
    }
  }
  for (const run of data) {
    const m = run.metrics;
    if (mode === 'daily') {
      const fresh = m.STARTUP_METRICS_OK;
      collect('startup', { bootstrapMs:fresh.stages.bootstrap, mainReadyMs:fresh.mainReadyMs, allDataReadyMs:fresh.allDataReadyMs });
      collect('paced', m.CADENCE_METRICS);
      for (const key of ['short','long']) if (m[key]) collect(key, m[key].metrics);
      continue;
    }
    for (const [key, values] of Object.entries(run.metrics)) {
      if (key.startsWith('media-')) collect(key, values.results);
    }
    collect('files', m.FILE_WINDOW_OK);
    collect('interaction', m.INTERACTION_METRICS_OK.metrics);
    collect('startupAndBurst', m.INTERACTION_METRICS_OK);
    collect('quick', m.QUICK_METRICS);
    collect('quickWithMain', m.QUICK_WITH_MAIN);
    collect('quick', { deepMs: m.QUICK_SCROLLED.deepMs, rebuildMs: m.QUICK_REBUILD, burstMs: m.QUICK_INTEGRITY.burstMs });
  }
  const summary = {};
  for (const [key, items] of Object.entries(rows)) {
    assert.equal(items.length, data.length, key);
    const point = { median: med(items.map(i => i.median)) };
    if (items.some(i => i.p95 !== undefined)) point.p95 = med(items.map(i => i.p95));
    if (items.some(i => i.batch !== undefined)) point.batches = items.map(i => i.batch);
    summary[key] = point;
  }
  return summary;
}

for (let i = 0; i < +count; i++) {
  for (const side of i % 2 ? [1, 0] : [0, 1]) {
    const metrics = {};
    for (const test of mode === 'daily' ? daily : measure) {
      const result = probe(test, side);
      for (const [name, values] of Object.entries(result)) {
        const key = name === 'MEDIA_METRICS_OK' ? 'media-' + values.count
          : name === 'CLIPBOARD_SURFACE_OK' ? values.surface : name;
        assert(!Object.hasOwn(metrics, key), key);
        metrics[key] = values;
      }
      console.error('PASS', i + 1, side ? 'candidate' : 'control', test.name, ...test.args, test.env || '');
    }
    const version = (metrics.INTERACTION_METRICS_OK || metrics.STARTUP_METRICS_OK).version;
    const expected = mode === 'full' ? ['media-3000','media-18000','FILE_WINDOW_OK']
      : process.platform === 'win32' ? ['short','long'] : [];
    for (const name of expected) assert.equal(metrics[name].version, version);
    runs.push({ round: i + 1, side, version, metrics });
  }
}
const [control, current] = [0, 1].map(side => summarize(runs.filter(run => run.side === side)));
assert.deepEqual(Object.keys(current).sort(), Object.keys(control).sort());
const stats = Object.fromEntries(Object.keys(control).map(key => [key, {
  control: control[key], current: current[key],
  factor: current[key].median > 0 ? +(control[key].median / current[key].median).toFixed(3) : null,
}]));
console.log(JSON.stringify({ mode, units: 'ms', aggregation: 'median of per-run medians and per-run p95', stats, runs }, null, 2));
