'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const io = fs.promises;
const { relocateMedia } = require('./media-publish');

// Comparing names or byte counts can silently discard a different recording.
// Hash only collisions, and reuse results while both the file ID and timestamps match.
const fingerprints = new Map();
async function fileVersion(file, stat) {
  const s = stat || await io.lstat(file, { bigint: true });
  if (!s.isFile()) return null;
  return [file, s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.ctimeNs, s.size].join('\0');
}

function keep(key, value) {
  if (!fingerprints.has(key) && fingerprints.size >= 4096) fingerprints.delete(fingerprints.keys().next().value);
  fingerprints.set(key, value);
  return value;
}

function digest(file, version) {
  const cached = fingerprints.get(version);
  if (cached && typeof cached !== 'symbol') return cached;
  const pending = (async () => {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (await fileVersion(file) !== version) throw new Error('文件已更改，请重试');
    return hash.digest('hex');
  })();
  pending.catch(() => { if (fingerprints.get(version) === pending) fingerprints.delete(version); });
  return keep(version, pending);
}

async function sameMediaFile(a, b) {
  const [left, right] = await Promise.all([fileVersion(a), fileVersion(b)]);
  if (!left || !right) return false;
  const known = fingerprints.get(left);
  if (typeof known === 'symbol' && known === fingerprints.get(right)) return true;
  const [x, y] = await Promise.all([digest(a, left), digest(b, right)]);
  return x === y;
}

function conflictName(file, number) {
  if (number === 1) return file;
  const ext = path.extname(file);
  return path.basename(file, ext) + ' (' + number + ')' + ext;
}

// Operations on the same destination share a queue. Independent folders do
// not block each other. COPYFILE_EXCL also protects files created externally.
const pendingCopies = new Map();
async function copyUnique(source, directory, size) {
  const name = path.basename(source);
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const want = normalize(name);
  const ext = path.extname(want);
  const stem = path.basename(want, ext);
  // A user can remove (2) but leave (3). Check the entire family before
  // claiming the first gap, otherwise the same recording keeps reappearing.
  const occupied = new Set();
  for (const child of await io.readdir(directory)) {
    const candidate = normalize(child);
    const suffix = candidate === want ? 1 : candidate.startsWith(stem + ' (') && path.extname(candidate) === ext
      ? Number(/^ \((\d+)\)$/.exec(path.basename(candidate, ext).slice(stem.length))?.[1]) : 0;
    if (!suffix || normalize(conflictName(name, suffix)) !== candidate) continue;
    occupied.add(suffix);
    const target = path.join(directory, child);
    if (await equalCandidate(source, target, size)) return { ok: true, path: target, alreadyFavorite: true };
  }
  for (let n = 1; ; n++) {
    if (occupied.has(n)) continue;
    const target = path.join(directory, conflictName(name, n));
    try {
      await io.copyFile(source, target, fs.constants.COPYFILE_EXCL);
      return { ok: true, path: target, alreadyFavorite: false };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await equalCandidate(source, target, size)) return { ok: true, path: target, alreadyFavorite: true };
    }
  }
}

async function equalCandidate(source, target, size) {
  try {
    const stat = await io.lstat(target);
    return stat.isFile() && stat.size === size && await sameMediaFile(source, target);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function copyToFolder(source, directory) {
  const entry = path.resolve(directory, path.basename(source)).normalize('NFC').toLowerCase();
  const previous = pendingCopies.get(entry);
  const operation = (async () => {
    if (previous) await previous.catch(() => {});
    const stat = await io.lstat(source, { bigint: true });
    const before = await fileVersion(source, stat);
    if (!before) throw new Error('原文件无效');
    const result = await copyUnique(source, directory, Number(stat.size));
    if (result.alreadyFavorite) {
      if (await fileVersion(source) !== before) throw Error('收藏时原文件已更改，请重试');
    } else {
      await io.utimes(result.path, stat.atime, stat.mtime).catch(() => {});
      const [after, target] = await Promise.all([fileVersion(source), fileVersion(result.path)]);
      if (!before || before !== after || !target) throw new Error('收藏过程中原文件已更改，请重新检查');
      // A successful copy is already evidence of equality. Never read an
      // entire movie back immediately just to draw the bookmark icon.
      const known = fingerprints.get(before);
      const shared = typeof known === 'symbol' ? known : keep(before, Symbol());
      keep(target, shared);
    }
    return result;
  })();
  pendingCopies.set(entry, operation);
  try { return await operation; }
  finally { if (pendingCopies.get(entry) === operation) pendingCopies.delete(entry); }
}

async function movePathAcrossVolumes(source, target) {
  const stat = await io.lstat(source, { bigint: true });
  if (!stat.isFile()) {
    // Collections can contain non-media subfolders or links. Do not follow
    // links during a move or recursively delete a concurrently edited tree.
    try { await io.lstat(target); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try { await io.rename(source, target); }
      catch (moveError) {
        if (moveError.code !== 'EXDEV' || !stat.isDirectory()) throw moveError;
        await io.mkdir(target);
        for (const name of await io.readdir(source)) {
          await movePathAcrossVolumes(path.join(source, name), path.join(target, name));
        }
        await io.rmdir(source);
      }
      return;
    }
    throw Object.assign(new Error('目标已存在'), { code: 'EEXIST' });
  }
  // Avoid rewriting a large movie on the same Windows volume. A hard link
  // alone is invisible to some Windows search indexers.
  if (process.platform === 'win32' && stat.size >= 16n * 1024n * 1024n && await relocateMedia(source, target)) {
    return { before: stat, after: stat };
  }
  let linked = false;
  if (process.platform !== 'win32') {
    try { await io.link(source, target); linked = true; }
    catch (error) {
      if (!['EXDEV','EPERM','ENOSYS','ENOTSUP','EOPNOTSUPP','EMLINK','EINVAL'].includes(error.code)) throw error;
    }
  }
  if (!linked) await io.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  const [after, current] = await Promise.all([io.lstat(target, { bigint: true }), io.lstat(source, { bigint: true })]);
  if (!after.isFile() || after.size !== stat.size || !sameVersion(stat, current)
      || (linked ? !sameVersion(current, after) : current.ctimeNs !== stat.ctimeNs)) {
    throw new Error('移动过程中原文件发生变化，已保留原文件');
  }
  await io.unlink(source);
  return { before: stat, after };
}

function sameVersion(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size;
}

async function moveUnique(source, directory, onMove) {
  for (let n = 1; ; n++) {
    const target = path.join(directory, conflictName(path.basename(source), n));
    try {
      const proof = await movePathAcrossVolumes(source, target);
      onMove?.(source, target, proof);
      return target;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

module.exports = { sameMediaFile, copyToFolder, movePathAcrossVolumes, moveUnique };
