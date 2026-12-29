const fs = require('node:fs');
const io = fs.promises;
const { copyAsset, assertUnchanged } = require('./attachment-files');
const path = require('node:path');
const crypto = require('node:crypto');
const { createZipFromDirectory, extractZipToDirectory } = require('./favorites-archive');
const {
  FAVORITES_BACKUP_FORMAT, createFavoritesBackupSnapshot, normalizeImportedFavorites,
  attachmentAssetPaths, rewriteAttachmentAsset, favoriteContentCounts,
} = require('./favorites-backup');

const legacyAssetDirs = ['xuannian-assets', 'clipboard-images', 'screenshots', 'drag-images'];

async function findPackage(root, metadata) {
  const candidates = [];
  async function visit(dir) {
    const entries = await io.readdir(dir, { withFileTypes: true });
    const names = new Set(entries.filter(e => e.isFile()).map(e => e.name));
    if (dir === root) for (const [name, bytes] of metadata) if (bytes) names.add(name);
    if (names.has('manifest.json') || names.has('favorites-data.json')) {
      if (!names.has('manifest.json') || !names.has('favorites-data.json')) throw Error('收藏备份缺少清单或收藏数据文件。');
      candidates.push({ dir, legacy: false });
    } else if (names.has('xuannian-data.json')) {
      candidates.push({ dir, legacy: true });
    } else {
      for (const e of entries) {
        if (e.isDirectory() && !['__MACOSX', 'assets', ...legacyAssetDirs].includes(e.name)) await visit(path.join(dir, e.name));
      }
    }
  }
  await visit(root);
  if (candidates.length !== 1) throw Error(candidates.length ? '压缩包内有多份收藏备份，请选择单份备份。' : '未找到玄念收藏备份。');
  return candidates[0];
}

async function readPackageJson(dir, name, bytes, expected) {
  const content = bytes || await io.readFile(path.join(dir, name));
  if (expected !== undefined && expected !== crypto.createHash('sha256').update(content).digest('hex')) {
    throw Error('收藏内容校验失败，请重新传输完整备份。');
  }
  try {
    return JSON.parse(content.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Error('收藏备份中的 ' + name + ' 无法读取。');
  }
}

function relativeAsset(value, legacy) {
  const parts = value.replace(/\\/g, '/').replace(/^\.\//, '').split('/');
  const index = legacy ? parts.findIndex(p => legacyAssetDirs.includes(p.toLowerCase())) : 0;
  if (index < 0 || (!legacy && parts[0] !== 'assets')) return '';
  const relative = parts.slice(index);
  if (relative.length < 2 || relative.some(p => !p || p === '.' || p === '..' || /[:\x00-\x1f]/.test(p))) return '';
  return relative.join('/');
}

async function optionalStat(file) {
  try { return await io.lstat(file, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
}

async function findAsset(dir, relative) {
  if (!relative) return '';
  const exact = path.join(dir, relative);
  if (await optionalStat(exact)) return exact;
  let current = dir;
  for (const segment of relative.split('/')) {
    if (!(await optionalStat(current))?.isDirectory()) return '';
    const key = segment.normalize('NFC').toLowerCase();
    const matches = (await io.readdir(current)).filter(entry => entry.normalize('NFC').toLowerCase() === key);
    if (matches.length !== 1) return '';
    current = path.join(current, matches[0]);
  }
  return current;
}

function inlineBytes(item) {
  const url = [item.dataUrl, item.preview].find(s => typeof s === 'string' && s.startsWith('data:'));
  if (!url) return null;
  const match = /^data:([^,]*),(.*)$/s.exec(url);
  if (!match) throw Error('内嵌附件格式错误。');
  const buffer = /;base64$/i.test(match[1]) ? Buffer.from(match[2], 'base64') : Buffer.from(decodeURIComponent(match[2]));
  if (!buffer.length && match[2]) throw Error('内嵌附件无法解码。');
  return buffer;
}

async function directoryOnly(dir) {
  const info = await io.lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('收藏附件目录包含外部链接或不是文件夹。');
}

async function prepareImportRoot(root) {
  const parent = path.dirname(root);
  await io.mkdir(parent, { recursive: true });
  await directoryOnly(parent);
  await io.mkdir(root, { recursive: true });
  await directoryOnly(root);
}

// Import requests may overlap while an earlier exclusive copy is still held
// open by Windows. Share the completed write, never an in-progress file.
const installing = new Map();
function installOnce(root, entry) {
  const key = JSON.stringify([root, entry.digest, entry.name, entry.file]);
  let pending = installing.get(key);
  if (!pending) {
    pending = installAsset(root, entry).finally(() => installing.delete(key));
    installing.set(key, pending);
  }
  return pending;
}

// Reserve the entire digest folder exclusively. Another import or a local edit
// can claim an old path at any time. Only reuse byte-identical, same-kind data.
async function installAsset(root, { digest, name, source, file }) {
  for (let n = 0; ; n++) {
    const parent = path.join(root, n ? digest + '-' + n : digest);
    const target = path.join(parent, name);
    try {
      await io.mkdir(parent);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await directoryOnly(parent);
      try {
        const stat = await optionalStat(target);
        if (stat?.isSymbolicLink()) throw Error('已有附件指向外部链接。');
        if (stat && (file ? stat.isFile() : stat.isDirectory()) && await assetDigest(target) === digest) return target;
      } catch (error) {
        // A file in use by another application cannot be compared. Keep it
        // untouched and restore the archived copy into the next free folder.
        if (!['EBUSY', 'ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
      continue;
    }
    await copyAsset(source, target);
    return target;
  }
}

async function assetDigest(source, cache) {
  if (cache?.has(source)) return cache.get(source);
  const hash = crypto.createHash('sha256');
  const stat = await io.lstat(source);
  if (stat.isFile()) {
    for await (const chunk of fs.createReadStream(source)) hash.update(chunk);
  } else if (stat.isDirectory()) {
    hash.update('directory\0');
    const entries = (await io.readdir(source)).map(name => [name.normalize('NFC'), name])
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const portableNames = new Set();
    for (const [name, actual] of entries) {
      const key = name.toLowerCase();
      if (portableNames.has(key) || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
        throw Error('文件夹内的名称无法跨系统还原：' + name);
      }
      portableNames.add(key);
      const digest = await assetDigest(path.join(source, actual), cache);
      hash.update(JSON.stringify([name, digest]) + '\n');
    }
  } else {
    throw Error('附件含链接或特殊文件：' + path.basename(source));
  }
  return hash.digest('hex');
}

function attachmentName(item, fallback) {
  let name = path.win32.basename(String(item.name || fallback || '附件')).normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '附件';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
  return name;
}

async function eachAttachment(data, callback) {
  for (const note of data.notes) {
    for (const [i, item] of (note.attachments || []).entries()) {
      try {
        note.attachments[i] = await callback(item);
      } catch (error) {
        throw Error('收藏「' + (note.title || note.content?.slice(0, 24) || note.id) + '」的附件「'
          + (item?.name || '第 ' + (i + 1) + ' 项') + '」：' + error.message);
      }
    }
  }
}

async function* streamAsset(source, expected, digests, relative) {
  const handle = await io.open(source, 'r');
  try {
    assertUnchanged(expected, await handle.stat({ bigint: true }));
    const hash = crypto.createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      yield chunk;
    }
    assertUnchanged(expected, await io.lstat(source, { bigint: true }));
    digests[relative] = hash.digest('hex');
  } finally { await handle.close(); }
}

async function exportFavoritesArchive(data, destination, tempDir, storageRoot) {
  const snapshot = createFavoritesBackupSnapshot(data);
  const previous = await optionalStat(destination);
  if (previous && !previous.isFile()) throw Error('备份目标必须是普通文件。');
  let root, outputDir;
  try {
    const entries = new Map();
    const digests = {};
    const copied = new Map();
    let sequence = 0;
    await eachAttachment(snapshot.data, async item => {
      const candidates = attachmentAssetPaths(item);
      const local = candidates.flatMap(value => {
        const relative = relativeAsset(value, true);
        return [value, ...(relative ? [path.join(storageRoot, relative)] : [])];
      });
      let source, info;
      for (const file of local) {
        if (!path.isAbsolute(file)) continue;
        if (!copied.has(file)) info = await optionalStat(file);
        if (copied.has(file) || info) { source = file; break; }
      }
      let relative = source && copied.get(source);
      const name = attachmentName(item, source);
      if (!relative) {
        const ext = path.extname(name) || path.extname(source || '');
        relative = 'assets/' + (++sequence) + (/^\.[a-z0-9]{1,15}$/i.test(ext) ? ext.toLowerCase() : '');
        if (source) {
          if (previous && previous.ino === info.ino && previous.dev === info.dev) throw Error('备份不能覆盖原附件。');
          if (info.isFile()) {
            entries.set(relative, () => streamAsset(source, info, digests, relative));
          } else {
            // A directory snapshot retains its nested structure, including empty folders.
            if (!root) {
              root = await io.mkdtemp(path.join(tempDir, 'xuannian-export-'));
              await io.mkdir(path.join(root, 'assets'));
            }
            const target = path.join(root, relative);
            await copyAsset(source, target);
            digests[relative] = await assetDigest(target);
          }
          copied.set(source, relative);
        } else {
          const buffer = inlineBytes(item);
          if (!buffer) throw Error('找不到原文件，请在源电脑恢复或重新添加附件后导出。');
          entries.set(relative, buffer);
          digests[relative] = crypto.createHash('sha256').update(buffer).digest('hex');
        }
      }
      return rewriteAttachmentAsset({ ...item, name: item.name || name }, relative);
    });
    const counts = favoriteContentCounts(snapshot.data);
    const { format, version, exportedAt } = snapshot;
    const content = Buffer.from(JSON.stringify(snapshot.data));
    const dataSha256 = crypto.createHash('sha256').update(content).digest('hex');
    entries.set('favorites-data.json', content);
    entries.set('README.txt', Buffer.from('玄念收藏数据包\r\n请在玄念“设置 > 收藏导入”中选择此 ZIP 文件。'));
    entries.set('manifest.json', function* () {
      yield Buffer.from(JSON.stringify({ format, version, exportedAt, counts, dataSha256, digests }));
    });
    outputDir = await io.mkdtemp(path.join(path.dirname(destination), '.xuannian-backup-'));
    const archive = path.join(outputDir, 'favorites.zip');
    await createZipFromDirectory(root, archive, entries);
    const current = await optionalStat(destination);
    if (previous && current) assertUnchanged(previous, current);
    else if (previous || current) throw Error('保存位置的文件已变更，请重新选择备份位置。');
    await io.rename(archive, destination);
    return counts;
  } finally {
    if (outputDir) await io.rm(outputDir, { recursive: true, force: true });
    if (root) await io.rm(root, { recursive: true, force: true });
  }
}

async function importFavoritesArchive(archive, tempDir, importedRoot) {
  const root = await io.mkdtemp(path.join(tempDir, 'xuannian-import-'));
  let pending;
  try {
    const metadata = new Map(['manifest.json', 'favorites-data.json', 'xuannian-data.json', 'README.txt'].map(key => [key, null]));
    const digestCache = new Map();
    await extractZipToDirectory(archive, root, { metadata, digests: digestCache, budget: 32 * 1024 * 1024 });
    const { dir, legacy } = await findPackage(root, metadata);
    const read = (name, expected) => readPackageJson(dir, name, dir === root && metadata.get(name), expected);
    const manifest = legacy ? null : await read('manifest.json');
    if (!legacy && manifest?.format !== FAVORITES_BACKUP_FORMAT) throw Error('这不是有效的玄念收藏备份。');
    const raw = await read(legacy ? 'xuannian-data.json' : 'favorites-data.json', manifest?.dataSha256);
    const data = normalizeImportedFavorites(legacy ? raw : { format: manifest.format, version: manifest.version, data: raw });
    // Older packages can omit counts or include legacy sticky notes.
    if (Number(manifest?.version) === 3 && manifest.counts !== undefined) {
      const counts = favoriteContentCounts(data);
      if (Object.keys(counts).some(key => manifest.counts?.[key] !== counts[key])) {
        throw Error('收藏分类、条目或附件数量与备份清单不符，请重新导出。');
      }
    }
    const files = new Map(), plans = new Map();
    let inlineCount = 0;
    await eachAttachment(data, async item => {
      let relative;
      let source;
      for (const value of attachmentAssetPaths(item)) {
        relative = relativeAsset(value, legacy);
        source = await findAsset(dir, relative);
        if (source) break;
      }
      if (!source) {
        const bytes = inlineBytes(item);
        if (!bytes) throw Error('备份内缺少原文件，请从源电脑重新导出完整收藏。');
        pending ||= await io.mkdtemp(path.join(tempDir, 'xuannian-inline-'));
        source = path.join(pending, String(++inlineCount));
        await io.writeFile(source, bytes);
      }
      const digest = await assetDigest(source, digestCache);
      digestCache.set(source, digest);
      if (manifest?.digests && manifest.digests[relative] !== digest) throw Error('附件内容校验失败，请重新传输收藏备份。');
      let name = attachmentName(item, relative);
      const extension = path.extname(relative || '') || (item.ext ? '.' + item.ext : '');
      const file = (await io.lstat(source)).isFile();
      if (!path.extname(name) && /^\.[a-z0-9]{1,15}$/i.test(extension) && file) name += extension;
      const key = JSON.stringify([digest, name, file]);
      if (!files.has(key)) files.set(key, { name, digest, source, file });
      plans.set(item, files.get(key));
      return item;
    });
    // Validate every reference before installing any attachment or merging any note.
    if (files.size) {
      await prepareImportRoot(importedRoot);
      const folder = await io.realpath(importedRoot);
      for (const entry of files.values()) entry.path = await installOnce(folder, entry);
    }
    await eachAttachment(data, item => {
      const saved = plans.get(item);
      return rewriteAttachmentAsset({ ...item, name: item.name || saved.name, assetSha256: saved.digest }, saved.path);
    });
    return data;
  } finally {
    if (pending) await io.rm(pending, { recursive: true, force: true });
    await io.rm(root, { recursive: true, force: true });
  }
}

module.exports = { exportFavoritesArchive, importFavoritesArchive };
