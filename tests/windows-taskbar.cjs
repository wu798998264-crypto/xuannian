'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { windowsTaskbarIcon, refreshInstalledIcons, ICON_FILE } = require('../src/windows-taskbar');

// A single large fallback frame would look fine in an enlarged preview but
// lose the pixel-aligned drawing that Explorer needs at 100% and 125% DPI.
const trayName = 'xuannian-tray-win.ico';
const build = require('../package.json').build;
assert(build.extraResources.some(r => r.from === 'src/' + trayName && r.to === 'icons/' + trayName));
const tray = fs.readFileSync(path.resolve(__dirname, '../src', trayName));
const sizes = [16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, 96, 128, 256];
function checkFrames(tray) {
  assert.equal(tray.readUInt32LE(0), 65536);
  assert.equal(tray.readUInt16LE(4), sizes.length);
  let offset = 6 + sizes.length * 16;
  for (const [i, size] of sizes.entries()) {
    const entry = 6 + i * 16;
    assert.equal(tray[entry] || 256, size);
    assert.equal(tray[entry + 1] || 256, size);
    assert.equal(tray.readUInt16LE(entry + 6), 32);
    assert.equal(tray.readUInt32LE(entry + 12), offset);
    assert.equal(tray.toString('hex', offset, offset + 8), '89504e470d0a1a0a');
    assert.equal(tray.readUInt32BE(offset + 16), size);
    assert.equal(tray.readUInt32BE(offset + 20), size);
    offset += tray.readUInt32LE(entry + 8);
  }
  assert.equal(offset, tray.length);
}
checkFrames(tray);
assert.equal(ICON_FILE, 'xuannian-taskbar-v3.ico');
assert(build.extraResources.some(r => r.from === build.win.icon && r.to === 'icons/' + ICON_FILE));
const artwork = require('../scripts/create-windows-tray.cjs');
for (const n of [16,24,32,48,256,1024]) {
  const svg = artwork(n);
  assert(svg.includes('viewBox="0 0 32 32"') && svg.includes('<path') && !/<image|data:|href=/i.test(svg));
  assert(svg.includes('width="' + n + '" height="' + n + '"'));
}
assert.notEqual(artwork(16,256),artwork(256));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-icons-'));
try {
  const source = path.join(root, 'resources/app.asar/src');
  const resources = path.join(root, 'resources');
  const userData = path.join(root, 'profile');
  const executable = path.join(root, '玄念.exe');
  const resource = path.join(resources, 'icons', ICON_FILE);
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(path.dirname(resource), { recursive: true });
  const ico = fs.readFileSync(path.resolve(__dirname, '../src/xuannian-logo.ico'));
  checkFrames(ico);
  const ui = fs.readFileSync(path.resolve(__dirname, '../src/xuannian-logo-256.png'));
  assert(ico.subarray(ico.readUInt32LE(6 + 16 * (sizes.length - 1) + 12)).equals(ui));
  fs.writeFileSync(path.join(source, 'xuannian-logo.ico'), ico);
  fs.writeFileSync(path.join(source, 'xuannian-logo-256.png'), 'thumbnail');
  fs.writeFileSync(resource, ico);
  const nativeImage = { createFromPath: file => ({ file, isEmpty: () => !fs.statSync(file).size }) };
  const args = { source, resources, executable, nativeImage, userData };
  const installed = windowsTaskbarIcon(args);
  assert.equal(installed.image.file, resource);
  assert.equal(installed.resource, resource);
  const portable = windowsTaskbarIcon({ ...args, portable: true });
  const stable = path.join(userData, 'native', ICON_FILE);
  assert.equal(portable.resource, stable);
  assert.deepEqual(fs.readFileSync(stable), ico);
  fs.writeFileSync(stable, 'partial');
  fs.writeFileSync(resource, '');
  assert.equal(windowsTaskbarIcon(args).resource, stable);
  assert.deepEqual(fs.readFileSync(stable), ico);
  fs.writeFileSync(path.join(source, 'xuannian-logo.ico'), '');
  const fallback = windowsTaskbarIcon(args);
  assert.equal(fallback.image.file, path.join(source, 'xuannian-logo-256.png'));
  assert.equal(fallback.resource, executable);
  const appId = 'app.xuannian.desktop';
  const writes = [];
  const details = { target: executable, appUserModelId: appId, icon: executable };
  const prior = path.join(userData, 'native/xuannian-taskbar-v2.ico');
  const custom = path.join(root, 'xuannian-taskbar-v2.ico');
  for (const f of [prior, custom]) fs.writeFileSync(f, 'present');
  const shortcuts = [details, { ...details, icon: 'missing.ico' }, { ...details, icon: prior },
    { ...details, icon: stable }, { ...details, icon: custom }, { ...details, icon: resource },
    { ...details, appUserModelId: 'another-app' }, { ...details, target: 'another.exe' }];
  const links = shortcuts.map((_, i) => path.join(root, String(i) + '.lnk'));
  for (const link of links) fs.writeFileSync(link, '');
  const shell = {
    readShortcutLink: file => shortcuts[links.indexOf(file)],
    writeShortcutLink: (...args) => writes.push(args),
  };
  refreshInstalledIcons({ shell, links, executable, appId, resource: stable });
  assert.deepEqual(writes, links.slice(0, 3).map(link => [link, 'update', { icon: stable, iconIndex: 0 }]));
  console.log('TASKBAR_SOURCE_OK installed, portable, repaired cache, PNG fallback, SVG, 15 sizes, shortcut migration and custom icons');
} finally {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('xuannian-icons-')) {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
