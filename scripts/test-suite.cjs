'use strict';

// Deliberately exclude live providers, real library downloads, real update
// feeds and operations that change the user's clipboard or installed app.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const node = (name, marker = '', ...args) => ({ name, marker, args });
const desktop = (...values) => ({ ...node(...values), electron: true });
const windows = test => ({ ...test, platform: 'win32' });
const mac = test => ({ ...test, platform: 'darwin' });
const core = [
  ...[
    'architecture.cjs', 'build-launcher.cjs', 'quick-records.js', 'collection-changes.cjs', 'record-encoding.cjs',
    'text-search.cjs', 'mac-hotkeys.js', 'clipboard-events.cjs', 'capture-lifecycle.cjs',
    'favorites-backup.js', 'favorites-archive.js', 'favorites-package.js', 'favorites-zip-encoding.js',
    'asset-migration.cjs', 'upgrade-checkpoint.js', 'profile-state.cjs', 'migration-journals.cjs', 'failure-recovery.cjs',
    'persistence-stress.js', 'file-search.js', 'search-recovery.cjs', 'file-actions.cjs', 'thumbnails.cjs',
    'update-resume.cjs', 'media-library.js', 'media-downloads.js', 'media-integrity.cjs',
    'media-app-launcher.js', 'media-portal-automation.js', 'portal-lifetime.cjs', 'media-route.mjs',
    'video-share.mjs', 'music-lyrics.js', 'music-search-sync.js', 'music-operation.js',
    'editable-context-menu.js', 'performance-smoke.js',
  ].map(name => node(name)),
  windows(node('windows-upgrade.js')), windows(node('windows-taskbar.cjs')), windows(node('platform-io.cjs')),
];
const clipboard = ['', '--preflight=custom', '--preflight=migration', '--preflight=two-journals', '--preflight=recovery',
  '--rich', '--image', '--file', '--fallback'].map(flag => windows(desktop('clipboard-startup-electron.js',
  flag.startsWith('--preflight') ? 'STARTUP_PREFLIGHT_OK' : flag === '--fallback' ? 'CLIPBOARD_FALLBACK_OK' : 'CLIPBOARD_BOOT_OK',
  ...flag ? [flag] : [])));
const benchmarks = [
  desktop('media-latency-electron.cjs', 'MEDIA_METRICS_OK'),
  desktop('media-latency-electron.cjs', 'MEDIA_METRICS_OK', '--count=18000'),
  desktop('file-window-electron.cjs', 'FILE_WINDOW_OK', '--metrics-only'),
  node('performance-interactions-electron.cjs', 'INTERACTION_METRICS_OK'),
  node('quick-latency-electron.js', 'QUICK_REBUILD'),
];
const ui = [
  desktop('editable-context-menu-electron.js', 'context menu probe passed'),
  desktop('fullscreen-permission-probe.js', 'permission probe passed'),
  desktop('screenshot-selection-electron.cjs', 'SCREENSHOT_PIXELS_OK'),
  node('login-preference-electron.js', 'Login preference verified'),
  desktop('favorites-preview-electron.js', 'FAVORITE_PREVIEW_OK'),
  node('video-task-electron.cjs', 'VIDEO_TASK_OK'),
  desktop('mac-window-controls-electron.js', 'window controls regression passed'),
  desktop('media-navigation-electron.js', 'MEDIA_NAV_OK'),
  node('quick-latency-electron.js', 'QUICK_REBUILD'),
  node('quick-latency-electron.js', 'RECOVERY_RENDERER_OK', '--recover'),
  node('quick-latency-electron.js', 'WINDOW_OWNERS_OK', '--gestures'),
  windows(node('quick-latency-electron.js', 'STARTUP_NAVIGATION_OK', '--navigation')),
  node('quick-favorites-drag-electron.js', 'Drag caused zero copy/paste commands'),
  node('favorites-drag-electron.js', 'Filtered drag preserves hidden favorites'),
  node('performance-interactions-electron.cjs', 'CONCURRENT_EDIT_OK'),
  desktop('electron-runtime-probe.js', 'electron runtime probes passed'),
  desktop('media-actions-electron.cjs', 'TASK_BATCH_OK'),
  desktop('media-progress-electron.js', 'media progress UI metrics'),
  desktop('media-portal-automation-probe.js', 'music-result and download probes passed'),
  desktop('media-cover-electron.js', 'video cover generation probe passed'),
  desktop('downloads-native-electron.js', 'DOWNLOAD_NATIVE_OK'),
  desktop('search-surface-electron.js', 'CATALOG_RECOVERY_OK'),
  desktop('file-window-electron.cjs', 'FILE_WINDOW_OK'),
  desktop('window-gesture-electron.cjs', 'WINDOW_GESTURE_OK'),
  desktop('music-embedded-search-probe.js', 'Hidden embedded verification passed', '--hidden-fixture'),
  desktop('music-embedded-search-probe.js', 'Embedded music search probe passed'),
  desktop('music-reload-deadline-probe.js', 'Music reload deadline probe passed'),
  desktop('media-endurance.js', 'media endurance metrics', '--smoke'),
  desktop('attachment-intake-electron.cjs', 'ATTACHMENT_INTAKE_OK'),
  desktop('media-stream-electron.cjs', 'TRANSFER_INTEGRITY_OK'),
  desktop('mac-quick-panel-electron.js', process.platform === 'darwin'
    ? 'Native macOS quick panel regression passed' : 'Quick window platform policy checks passed'),
  mac(node('mac-hotkeys-electron.cjs', 'MAC_HOTKEYS_OK', '--native')),
];

const windowsAndPanels = [...ui, ...clipboard];
const suites = {
  core, clipboard, desktop: windowsAndPanels, measure: benchmarks, all: [...core, ...windowsAndPanels],
  package: windowsAndPanels.filter(test => test.name !== 'fullscreen-permission-probe.js'),
};

function run(suite) {
  if (!Object.hasOwn(suites, suite)) throw new Error('Choose ' + Object.keys(suites).join(', '));
  const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: '1' };
  if (suite === 'package') {
    const archive = path.resolve(env.XUANNIAN_TEST_BUNDLE || 'dist/win-unpacked/resources/app.asar');
    if (!fs.statSync(archive).isFile() || !archive.endsWith('.asar')) throw Error('Expected a real application ASAR');
    env.XUANNIAN_TEST_BUNDLE = archive;
  } else delete env.XUANNIAN_TEST_BUNDLE;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.XUANNIAN_PERF_BASELINE;
  const failed = [];
  let passed = 0, skipped = 0;
  for (const test of suites[suite]) {
    const { name, args, platform, marker } = test;
    const label = [name, ...args].join(' ');
    if (platform && platform !== process.platform) {
      console.log('SKIP', label, 'requires', platform);
      skipped++;
      continue;
    }
    const executable = test.electron ? require('electron') : process.execPath;
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-suite-'));
    const result = spawnSync(executable, [path.join(root, 'tests', name), ...args], {
      cwd: root, windowsHide: true, env: { ...env, TEMP: temp, TMP: temp, TMPDIR: temp }, encoding: 'utf8', timeout: 240000, maxBuffer: 32 * 1024 * 1024,
    });
    if (path.dirname(temp) === path.resolve(os.tmpdir()) && path.basename(temp).startsWith('xn-suite-')) {
      try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }); }
      catch (error) { console.warn('Temporary profile still in use', error.code); }
    }
    const output = result.stdout || '';
    if (!result.error && result.status === 0 && output.trim() && output.includes(marker)) {
      passed++;
      console.log('PASS', label);
      if (suite === 'measure') process.stdout.write(output);
    } else {
      failed.push(label);
      console.error('FAIL', label, result.error || result.signal || result.status, marker && 'expected ' + marker);
      console.error(output.slice(-2000), result.stderr?.slice(-2000));
    }
  }
  console.log({ suite, passed, skipped, failed });
  if (failed.length) process.exitCode = 1;
}
if (require.main === module) run(process.argv[2] || 'core');
module.exports = suites;
