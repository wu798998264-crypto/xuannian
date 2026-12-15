const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomicSync } = require('./data-persistence');

const MAIN = 'xuannian-data.json';
const JOURNAL = 'xuannian-records.json';
const ASSETS = ['xuannian-assets', 'clipboard-images', 'screenshots'];

function physicalKey(dir) {
  let value;
  try { value = fs.realpathSync.native(dir); } catch { value = path.resolve(dir); }
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function readOptional(file) {
  try { return fs.readFileSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function parseData(bytes, kind) {
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (kind === JOURNAL) return Array.isArray(parsed.records) && Number.isFinite(Number(parsed.revision)) ? parsed : null;
    const arrays = ['notes', 'noteProjects', 'stickyNotes', 'records', 'inspirations'];
    if (!arrays.some(key => Array.isArray(parsed[key]))) return null;
    return arrays.every(key => parsed[key] === undefined || Array.isArray(parsed[key])) ? parsed : null;
  } catch { return null; }
}

function loadChecked(dir, kind) {
  const file = path.join(dir, kind);
  const current = readOptional(file);
  const valid = parseData(current, kind);
  if (valid) return valid;
  const fallback = readOptional(file + '.bak');
  if (current === null && fallback === null) return null;
  const restored = parseData(fallback, kind);
  if (!restored) throw new Error('无法验证 ' + kind + ' 和它的备份，已停止写入。');
  // Preserve the failed copy, including syntactically valid but empty objects.
  if (current) fs.copyFileSync(file, file + '.damaged-' + crypto.randomUUID(), fs.constants.COPYFILE_EXCL);
  writeJsonAtomicSync(file, fallback.toString('utf8'), { backup: false });
  return restored;
}

async function hash(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

async function copyChecked(source, target, relative, manifest) {
  const from = path.join(source, relative);
  const to = path.join(target, relative);
  const stat = await fs.promises.lstat(from);
  if (stat.isSymbolicLink()) throw Error('资料子目录包含无法安全备份的链接。');
  if (stat.isDirectory()) {
    for (const name of await fs.promises.readdir(from)) await copyChecked(source, target, path.join(relative, name), manifest);
  } else if (stat.isFile()) {
    await fs.promises.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    const digest = await hash(from);
    if (digest !== await hash(to)) throw Error('备份校验失败，已保留原文件。');
    manifest.push({ path: relative, bytes: stat.size, sha256: digest });
  }
}

// The Windows installer protects the entire profile before replacement.
// Portable Windows builds and macOS can also be replaced without an installer,
// so checkpoint their assets before running any first-launch data migration.
async function prepareUpgradeCheckpoint({ profile, vault, version, includeAssets }) {
  if (!/^[\w.-]+$/.test(version) || version.startsWith('.')) throw Error('Invalid version');
  const target = path.join(vault, 'profile-' + version);
  const ready = path.join(target, 'manifest.json');
  const previous = readOptional(ready);
  const primary = loadChecked(profile, MAIN);
  const journal = loadChecked(profile, JOURNAL);
  const roots = [profile];
  const custom = primary?.settings?.storagePath;
  if (custom && path.isAbsolute(custom) && physicalKey(custom) !== physicalKey(profile)) {
    if (!fs.statSync(custom).isDirectory()) throw Error('自定义存储目录暂时不可用。');
    loadChecked(custom, MAIN);
    loadChecked(custom, JOURNAL);
    roots.push(custom);
  }
  if (previous) {
    const manifest = JSON.parse(previous.toString('utf8'));
    if (manifest.version !== version || !Array.isArray(manifest.roots)) throw new Error('升级备份清单无效。');
    if (!primary && manifest.roots[0]?.files.some(entry => entry.path === MAIN)) {
      throw Error('找不到原有资料文件，已停止创建空资料库。');
    }
    return { created: false, target };
  }
  if (!primary && !journal) return { created: false, target: '' };
  const staging = target + '.partial-' + crypto.randomUUID();
  await fs.promises.mkdir(staging, { recursive: true, mode: 0o700 });
  const manifest = { version, createdAt: Date.now(), roots: [] };
  for (const [i, source] of roots.entries()) {
    const files = [];
    const folder = i ? 'custom' : 'stable';
    const entries = [MAIN, JOURNAL, 'login-preference.json', 'xuannian-media-download-history.json', 'xuannian-migration-state.json'];
    if (includeAssets) entries.push(...ASSETS);
    for (const relative of entries) {
      try { await fs.promises.lstat(path.join(source, relative)); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      await copyChecked(source, path.join(staging, folder), relative, files);
    }
    manifest.roots.push({ folder, source, files });
  }
  writeJsonAtomicSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest), { backup: false });
  await fs.promises.rename(staging, target);
  return { created: true, target };
}

module.exports = { physicalKey, prepareUpgradeCheckpoint };
