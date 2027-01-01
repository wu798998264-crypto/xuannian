const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomicSync, renameWithRetry } = require('./data-persistence');

const MAIN = 'xuannian-data.json';
const JOURNAL = 'xuannian-records.json';
const ASSETS = ['xuannian-assets', 'clipboard-images', 'screenshots'];

function physicalKey(dir) {
  // A not-yet-created child may sit below a junction, symlink or DOS alias.
  // Resolve the nearest existing ancestor before comparing storage roots.
  let current = path.resolve(dir), value;
  const missing = [];
  for (;;) {
    try { value = path.join(fs.realpathSync.native(current), ...missing.reverse()); break; }
    catch {
      const parent = path.dirname(current);
      if (parent === current) { value = path.resolve(dir); break; }
      missing.push(path.basename(current));
      current = parent;
    }
  }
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
    const validRows = rows => Array.isArray(rows) && rows.every(row =>
      row && typeof row === 'object' && !Array.isArray(row));
    const revision = Number(kind === JOURNAL ? parsed.revision : parsed.persistence?.recordsRevision ?? 0);
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) return null;
    if (kind === JOURNAL) return validRows(parsed.records) ? parsed : null;
    const arrays = ['notes', 'noteProjects', 'stickyNotes', 'stickyProjects', 'records', 'inspirations', 'inspirationCategories'];
    if (!arrays.some(key => Array.isArray(parsed[key]))) return null;
    if (parsed.settings?.storagePath != null && typeof parsed.settings.storagePath !== 'string') return null;
    if (parsed.settings != null && (typeof parsed.settings !== 'object' || Array.isArray(parsed.settings))) return null;
    return arrays.every(key => parsed[key] === undefined || validRows(parsed[key])) ? parsed : null;
  } catch { return null; }
}

// Legacy exporters sometimes emitted a bare path or a single object.
// Salvage usable files next to a broken entry and preserve the raw JSON.
function validAttachment(item) {
  return !!item && typeof item === 'object' && !Array.isArray(item) &&
    ['path','filePath','name','preview','kind','dataUrl','mime','ext'].every(key =>
      item[key] == null || typeof item[key] === 'string');
}

function validAttachments(row) {
  return row.attachments === undefined ||
    (Array.isArray(row.attachments) && row.attachments.every(validAttachment));
}

function repairAttachments(data, file) {
  let changed = false;
  for (const key of ['notes','stickyNotes','inspirations']) {
    for (const row of data[key] || []) {
      if (validAttachments(row)) continue;
      const files = Array.isArray(row.attachments) ? row.attachments : [row.attachments];
      row.attachments = files.flatMap(item => {
        if (typeof item === 'string' && item.trim()) return [{ path:item, name:path.basename(item) }];
        if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
        const result = { ...item };
        for (const field of ['path','filePath','name','preview','kind','dataUrl','mime','ext']) {
          if (result[field] != null && typeof result[field] !== 'string') delete result[field];
        }
        return result.path || result.filePath || result.preview || result.dataUrl || result.name ? [result] : [];
      });
      changed = true;
    }
  }
  if (changed && file) {
    fs.copyFileSync(file, file + '.damaged-' + crypto.randomUUID(), fs.constants.COPYFILE_EXCL);
    writeJsonAtomicSync(file, JSON.stringify(data), { backup:false });
  }
  return data;
}

// Read retired profiles without restoring, overwriting or repairing their files.
// A journal belongs to its own snapshot. Applying it after a cross-profile
// merge can replace the entire combined history, including unrelated copies.
function readLegacySnapshot(dir) {
  function read(kind) {
    const file = path.join(dir, kind);
    const bytes = readOptional(file);
    const current = parseData(bytes, kind);
    if (current) return current;
    const backup = readOptional(file + '.bak');
    return bytes || backup ? parseData(backup, kind) : undefined;
  }
  try {
    const data = read(MAIN);
    if (!data) return null;
    const journal = read(JOURNAL);
    // Defer a damaged profile instead of resurrecting deleted copies. It
    // remains eligible for import after the original is repaired or remounted.
    return journal === null ? null : applyJournal(repairAttachments(data), journal);
  } catch { return null; }
}

function loadChecked(dir, kind) {
  const file = path.join(dir, kind);
  const current = readOptional(file);
  const valid = parseData(current, kind);
  if (valid) return kind === MAIN ? repairAttachments(valid,file) : valid;
  const fallback = readOptional(file + '.bak');
  if (current === null && fallback === null) return null;
  const restored = parseData(fallback, kind);
  if (!restored) throw new Error('无法验证 ' + kind + ' 和它的备份，已停止写入。');
  // Preserve the failed copy, including syntactically valid but empty objects.
  if (current) fs.copyFileSync(file, file + '.damaged-' + crypto.randomUUID(), fs.constants.COPYFILE_EXCL);
  writeJsonAtomicSync(file, fallback.toString('utf8'), { backup: false });
  return kind === MAIN ? repairAttachments(restored,file) : restored;
}

// Both copies receive the same revision on each save. A crash between the two
// renames must not allow the older one to bring back a deleted note. A journal
// can only replace records, never the rest of the newer full snapshot.
function readProfile(profile) {
  const primary = loadChecked(profile, MAIN);
  const roots = [profile];
  const custom = primary?.settings?.storagePath;
  let secondary;
  if (typeof custom === 'string' && path.isAbsolute(custom) && physicalKey(custom) !== physicalKey(profile)) {
    if (!fs.existsSync(custom) || !fs.statSync(custom).isDirectory()) throw Error('自定义存储目录暂时不可用。');
    secondary = loadChecked(custom, MAIN);
    roots.push(custom);
  }
  const left = Number(primary?.persistence?.recordsRevision || 0);
  const right = Number(secondary?.persistence?.recordsRevision || 0);
  // Unversioned custom directories may be independent pre-migration libraries.
  const mirrored = !!secondary && left > 0 && right > 0;
  const selected = secondary && right >= left
    ? { ...secondary, settings: { ...secondary.settings, storagePath: custom } } : primary;
  let journal;
  for (const dir of roots) {
    const candidate = loadChecked(dir, JOURNAL);
    if (candidate && (!journal || Number(candidate.revision) > Number(journal.revision))) journal = candidate;
  }
  return { roots, primary, selected, secondary, mirrored, journal };
}

function applyJournal(data, journal) {
  if (!journal || Number(journal.revision) <= Number(data.persistence?.recordsRevision || 0)) return data;
  return { ...data, records: journal.records,
    persistence: { ...data.persistence, recordsRevision: Number(journal.revision) } };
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
  const state = readProfile(profile);
  const { roots, primary, journal } = state;
  if (previous) {
    const manifest = JSON.parse(previous.toString('utf8'));
    if (manifest.version !== version || !Array.isArray(manifest.roots)) throw new Error('升级备份清单无效。');
    if (!primary && manifest.roots[0]?.files.some(entry => entry.path === MAIN)) {
      throw Error('找不到原有资料文件，已停止创建空资料库。');
    }
    return { created: false, target, state };
  }
  if (!primary && !journal) return { created: false, target: '', state };
  const physicalVault = physicalKey(vault);
  if (includeAssets) {
    for (const root of roots) {
      for (const asset of ASSETS) {
        const folder = physicalKey(path.join(root, asset));
        if (physicalVault === folder || physicalVault.startsWith(folder + path.sep)) {
          throw Error('升级备份不能放在附件目录内。');
        }
      }
    }
  }
  await fs.promises.mkdir(vault, { recursive:true, mode:0o700 });
  const staging = await fs.promises.mkdtemp(target + '.partial-');
  try {
    const manifest = { version, createdAt: Date.now(), roots: [] };
    const entries = [MAIN, JOURNAL, 'login-preference.json', 'xuannian-media-download-history.json', 'xuannian-migration-state.json'];
    if (includeAssets) entries.push(...ASSETS);
    for (const [i, source] of roots.entries()) {
      const files = [];
      const folder = i ? 'custom' : 'stable';
      for (const relative of entries) {
        try { await fs.promises.lstat(path.join(source, relative)); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        await copyChecked(source, path.join(staging, folder), relative, files);
      }
      manifest.roots.push({ folder, source, files });
    }
    writeJsonAtomicSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest), { backup: false });
    await renameWithRetry(staging, target);
    return { created: true, target, state };
  } catch (error) {
    // Only remove our exclusively created, unpublished scratch directory.
    // A changed parent may point at a different volume after a sync failure.
    if (physicalKey(path.dirname(staging)) === physicalVault) {
      await fs.promises.rm(staging, { recursive:true, force:true, maxRetries:3 }).catch(() => {});
    }
    throw error;
  }
}

module.exports = { validAttachments, physicalKey, prepareUpgradeCheckpoint, readProfile, readLegacySnapshot, applyJournal };
