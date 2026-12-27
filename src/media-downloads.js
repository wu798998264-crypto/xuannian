const fs = require('node:fs');
const path = require('node:path');
const { readJsonWithRecoverySync, writeJsonAtomicSync } = require('./data-persistence');
const { isLyricsPath, mediaKindForPath, normalizedPathKey, mapWithConcurrency } = require('./media-library');

// Task history can be cleared independently of files. Only an actual download
// completion may enroll a path. Never discover files by scanning Downloads.
function sanitizeMediaDownloadHistory(items = []) {
  return (Array.isArray(items) ? items : [])
    .filter(item => item?.id && item.status === 'completed' && !String(item.id).startsWith('external-media-'))
    .map(item => ({
      id: String(item.id).slice(0, 160),
      name: String(item.name || '下载任务').slice(0, 260),
      path: String(item.path || '').slice(0, 4096),
      location: item.location === 'favorites' ? 'favorites' : 'downloads',
      status: 'completed',
      receivedBytes: Math.max(0, Number(item.receivedBytes) || 0),
      totalBytes: Math.max(0, Number(item.totalBytes) || 0),
      percent: 100,
      updatedAt: Math.max(0, Number(item.updatedAt) || 0),
    }))
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

function fingerprint(stat) {
  // bigint avoids losing precision for Windows file IDs and NTFS timestamps.
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size].join(':');
}

function matches(entry, stat) {
  if (!stat.isFile() || stat.size <= 0n || Number(stat.size) !== entry.size) return false;
  if (entry.fingerprint) return fingerprint(stat) === entry.fingerprint;
  // v1 did not know file IDs. Require a matching recorded size and reject
  // anything created or modified after completion (allow timestamp rounding).
  return entry.updatedAt > 0 && Number(stat.mtimeMs) <= entry.updatedAt + 1000
    && Number(stat.birthtimeMs) <= entry.updatedAt + 1000;
}

function createMediaDownloads(file, onError = () => {}) {
  const payload = readJsonWithRecoverySync(file, { version: 2, items: [], files: [] });
  let items = sanitizeMediaDownloadHistory(payload?.items);
  const files = new Map();
  let cached;
  const legacy = payload?.version === 1;
  const stored = legacy ? items : (Array.isArray(payload?.files) ? payload.files : []);
  for (const item of stored) {
    if (!item || typeof item.path !== 'string' || !path.isAbsolute(item.path) || !mediaKindForPath(item.path)) continue;
    if (!item.id || String(item.id).startsWith('external-media-')) continue;
    const key = normalizedPathKey(item.path);
    if (files.has(key)) continue;
    files.set(key, {
      id: String(item.id), path: item.path, location: item.location === 'favorites' ? 'favorites' : 'downloads',
      updatedAt: Number(item.updatedAt) || 0, size: Number(legacy ? item.receivedBytes || item.totalBytes : item.size),
      fingerprint: String(item.fingerprint || ''),
    });
  }

  function save() {
    cached = null;
    writeJsonAtomicSync(file, JSON.stringify({ version: 2, items, files: [...files.values()] }));
  }

  function record(task) {
    const [item] = sanitizeMediaDownloadHistory([task]);
    if (!item || !path.isAbsolute(item.path) || !mediaKindForPath(item.path)) return;
    const stat = fs.lstatSync(item.path, { bigint: true });
    if (!stat.isFile() || stat.size <= 0n) return;
    const key = normalizedPathKey(item.path);
    files.set(key, {
      id: item.id, path: item.path, location: item.location, updatedAt: item.updatedAt,
      size: Number(stat.size), fingerprint: fingerprint(stat),
    });
    items = [item, ...items.filter(old => old.id !== item.id && normalizedPathKey(old.path) !== key)];
    save();
  }

  function isCurrent(filePath, taskId = '') {
    if (!filePath || !path.isAbsolute(filePath)) return false;
    const entry = files.get(normalizedPathKey(filePath));
    if (!entry || (taskId ? taskId !== entry.id : entry.location !== 'downloads')) return false;
    try { return matches(entry, fs.lstatSync(filePath, { bigint: true })); } catch { return false; }
  }

  async function list({ force = false } = {}) {
    if (!force && cached && cached.until > Date.now()) return cached.value;
    const entries = [...files.values()];
    let upgraded = false;
    const rows = await mapWithConcurrency(entries, 16, async entry => {
      try {
        const stat = await fs.promises.lstat(entry.path, { bigint: true });
        if (!matches(entry, stat) || files.get(normalizedPathKey(entry.path)) !== entry) return null;
        if (!entry.fingerprint) {
          entry.fingerprint = fingerprint(stat);
          upgraded = true;
        }
        return {
          path: entry.path, directory: path.dirname(entry.path), name: path.basename(entry.path),
          kind: mediaKindForPath(entry.path), lyrics: isLyricsPath(entry.path), size: entry.size,
          modifiedAt: entry.updatedAt || Number(stat.mtimeMs), favorite: entry.location === 'favorites',
          location: entry.location, collection: '', taskId: entry.id,
        };
      } catch { return null; } // An offline volume can return on the next refresh.
    });
    if (upgraded) {
      try { save(); } catch (error) { onError(error); }
    }
    const value = rows.filter(Boolean);
    if (entries.length === files.size && entries.every(entry => files.get(normalizedPathKey(entry.path)) === entry)) {
      cached = { value, until: Date.now() + 3000 };
    }
    return value;
  }

  function forget(paths, taskId = '') {
    const keys = new Set(paths.filter(Boolean).map(normalizedPathKey));
    for (const key of keys) {
      if (!taskId || files.get(key)?.id === taskId) files.delete(key);
    }
    items = items.filter(item => taskId ? item.id !== taskId : !keys.has(normalizedPathKey(item.path)));
    save();
  }

  function clearHistory() {
    const cleared = items.length;
    items = [];
    for (const [key, entry] of files) if (entry.location === 'favorites') files.delete(key);
    save();
    return { ok: true, cleared };
  }

  // Resolve identifiers against the original history, never renderer-supplied
  // paths. A newer completion at the same path must survive an in-flight trash.
  async function removeCompleted(ids, recordOnly, trashItem) {
    const wanted = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id) : []);
    const targets = items.filter(item => wanted.has(item.id));
    const removed = new Set();
    const deletedPaths = [];
    const failedIds = [];
    const skippedIds = [];
    for (const item of targets) {
      if (!recordOnly) {
        if (!isCurrent(item.path, item.id)) {
          skippedIds.push(item.id);
          continue;
        }
        try {
          await trashItem(item.path);
          deletedPaths.push(item.path);
        } catch {
          failedIds.push(item.id);
          continue;
        }
      }
      removed.add(item);
    }
    if (removed.size) {
      const next = items.filter(item => !removed.has(item));
      const remaining = new Map(files);
      for (const item of removed) {
        const key = normalizedPathKey(item.path);
        if ((!recordOnly || item.location === 'favorites') && remaining.get(key)?.id === item.id) remaining.delete(key);
      }
      // Commit both views once. Keep the previous in-memory index on write failure.
      writeJsonAtomicSync(file, JSON.stringify({ version: 2, items: next, files: [...remaining.values()] }));
      items = next;
      for (const key of files.keys()) if (!remaining.has(key)) files.delete(key);
      cached = null;
    }
    const removedIds = [...removed].map(item => item.id);
    return {
      ok: !!removed.size, removedIds, deletedPaths, failedIds, skippedIds,
      reason: removed.size ? '' : failedIds.length ? '文件被占用或无法移入回收站，请稍后重试'
        : skippedIds.length ? '原文件已移动或被替换，可仅移除记录' : '下载记录不存在或已被清除',
    };
  }

  return { record, list, history: () => items, isCurrent, forget, clearHistory, removeCompleted };
}

module.exports = { createMediaDownloads, sanitizeMediaDownloadHistory };
