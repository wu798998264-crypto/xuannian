'use strict';

// Compare every shipped application file with this checkout. Exercise the same
// manifest parser and byte checks as the app, without using a network feed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const asar = require('@electron/asar');
const yaml = require('js-yaml');
const release = require('../src/release-feed.cjs');
const { version, main, build, dependencies } = require('../package.json');
const project = path.resolve(__dirname, '..');
const out = path.resolve(process.env.XUANNIAN_BUILD_OUTPUT || path.join(project, 'dist'));
const resources = path.join(out, 'win-unpacked', 'resources');
const archive = path.join(resources, 'app.asar');
const extract = name => asar.extractFile(archive, path.normalize(name));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function digest(file) {
  const sha256 = createHash('sha256'), sha512 = createHash('sha512');
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) {
    sha256.update(chunk);
    sha512.update(chunk);
    size += chunk.length;
  }
  return { sha256: sha256.digest('hex'), sha512: sha512.digest('base64'), size };
}

function enumerate(root, dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes:true }).flatMap(entry => {
    const name = dir + '/' + entry.name;
    return entry.isDirectory() ? enumerate(root, name) : [name];
  });
}

async function verifyBundle() {
  const pkg = JSON.parse(extract('package.json'));
  assert.equal(pkg.version, version);
  assert.equal(pkg.main, main);
  const entries = new Set(asar.listPackage(archive).map(name => name.replace(/\\/g, '/').replace(/^\//, '')));
  const ui = require('./prepare-renderers.cjs').compilePages();
  const files = [
    ...ui.files.keys(), 'screenshot-select.html',
    ...enumerate(project, 'src').filter(file => !/^src\/(?:native\/.+\.(?:cs|m|exe)|ui\/.+\.js)$/.test(file)
      && !['src/xuannian-logo.png', 'src/xuannian-tray-win.ico'].includes(file)),
    ...enumerate(project, 'integration'),
  ];
  for (const file of files) {
    assert(entries.has(file), 'Missing ' + file);
    const expected = ui.files.get(file) ?? fs.readFileSync(path.join(project, file));
    assert.equal(sha(extract(file)), sha(expected), file);
  }
  for (const name of [...Object.keys(dependencies), 'pend', 'buffer-crc32']) {
    const json = 'node_modules/' + name + '/package.json';
    assert(entries.has(json), json);
    assert.equal(JSON.parse(extract(json)).version, JSON.parse(fs.readFileSync(path.join(project, json))).version, name);
  }
  for (const name of entries) {
    assert(!/^src\/ui\/.+\.js$/.test(name), 'Unexpected duplicate renderer ' + name);
    assert(!/^(?:artifacts|qa|tests|scripts|dist-|Downloads|build|\.git)(?:\/|$)|(?:^|\/)(?:xuannian-(?:data|records|media-download-history)\.json|upgrade-checkpoints|clipboard-images|xuannian-assets|\.env)(?:\/|$)|\.(?:mp4|wav|sqlite|log|db)$/i.test(name), name);
  }
  const resourcesToCompare = build.extraResources.filter(item => item.to.startsWith('native/') || item.to.startsWith('icons/'));
  assert.equal(resourcesToCompare.filter(item => item.to.startsWith('native/')).length, 4);
  assert.equal(resourcesToCompare.filter(item => item.to.startsWith('icons/')).length, 2);
  assert(!entries.has('src/xuannian-tray-win.ico'));
  const shellIcon = sha(extract('src/xuannian-logo.ico'));
  assert.equal(shellIcon, sha(fs.readFileSync(path.join(resources, 'icons', require('../src/windows-taskbar').ICON_FILE))));
  for (const { from, to } of resourcesToCompare) {
    assert.equal(sha(fs.readFileSync(path.join(resources, to))), sha(fs.readFileSync(path.join(project, from))), to);
  }
  for (const name of ['Everything.exe','es.exe']) {
    const actual = await digest(path.join(resources, 'search-engine/windows', name));
    const vendor = await digest(path.join(project, 'vendor/everything/windows', name));
    assert.equal(actual.sha256, vendor.sha256, name);
  }
  const media = JSON.parse(fs.readFileSync(path.join(resources, '.xuannian-media-resources.json')));
  assert.equal(media.platform, 'win32');
  assert.equal(media.arch, 'x64');
  for (const item of media.files) {
    assert(!item.path.includes('..') && !path.isAbsolute(item.path), item.path);
    const info = await digest(path.join(resources, item.path));
    assert.equal(info.size, item.size, item.path);
    assert.equal(info.sha256, item.sha256, item.path);
  }
  const bytes = fs.readFileSync(archive);
  assert(!bytes.includes('xn-media-actions-') && !bytes.includes('xn-live-task-'));
  return { applicationFiles:files.length, rendererInputs:ui.included.size, mediaFiles:media.files.length, helpers:4, searchBinaries:2,
    shellIcon, trayIcon:sha(fs.readFileSync(path.join(resources,'icons/xuannian-tray-win.ico'))), asarSha256:sha(bytes) };
}

async function run() {
  const checks = await verifyBundle();
  console.log('BUNDLE_OK', version, checks);
  if (process.argv.includes('--bundle-only')) return;
  const metadata = fs.readFileSync(path.join(out, 'latest.yml'));
  const manifest = yaml.load(metadata.toString('utf8'));
  assert.equal(manifest.version, version);
  const setup = release.windowsInstaller(manifest);
  const portable = (await release.manualRelease({
    platform:'win32', arch:'x64', newer:() => true, fetchImpl:async () => new Response(metadata),
  })).asset;
  assert.equal(manifest.path, setup.name);
  assert.equal(manifest.sha512, manifest.files[0].sha512);
  const artifacts = {};
  for (const asset of [setup, portable]) {
    const file = path.join(out, asset.name);
    const fd = fs.openSync(file, 'r'), header = Buffer.alloc(2);
    try { fs.readSync(fd, header); } finally { fs.closeSync(fd); }
    assert.equal(header.toString(), 'MZ');
    assert(await release.verifyDownloaded(file, asset), file);
    artifacts[asset.name] = await digest(file);
  }
  fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'),
    Object.entries(artifacts).map(([name, info]) => info.sha256 + '  ' + name + '\n').join(''));
  fs.writeFileSync(path.join(out, 'package-report.json'), JSON.stringify({ version, checks, artifacts }, null, 2) + '\n');
  console.log('PACKAGES_OK', Object.keys(artifacts));
}

run().catch(error => { console.error(error); process.exitCode = 1; });
