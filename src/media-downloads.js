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
  let files = new Map();
  let cached;
  let scanning;
  let scanGeneration = 0;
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

  // Exchange both views only after the new index is on disk. The map identity
  // is also a generation token for outstanding asynchronous directory reads.
  function commit(next, remaining) {
    writeJsonAtomicSync(file, JSON.stringify({ version: 2, items: next, files: [...remaining.values()] }));
    items = next;
    files = remaining;
    cached = null;
    scanning = null;
    scanGeneration++;
  }

  function record(task) {
    const [item] = sanitizeMediaDownloadHistory([task]);
    if (!item || !path.isAbsolute(item.path) || !mediaKindForPath(item.path)) return;
    const stat = fs.lstatSync(item.path, { bigint: true });
    if (!stat.isFile() || stat.size <= 0n) return;
    const key = normalizedPathKey(item.path);
    const next = new Map(files);
    for (const [oldKey, old] of next) if (old.id === item.id) next.delete(oldKey);
    next.set(key, {
      id: item.id, path: item.path, location: item.location, updatedAt: item.updatedAt,
      size: Number(stat.size), fingerprint: fingerprint(stat),
    });
    commit([item, ...items.filter(old => old.id !== item.id && normalizedPathKey(old.path) !== key)], next);
  }

  function isCurrent(filePath, taskId = '', stat) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return false;
    const entry = files.get(normalizedPathKey(filePath));
    if (!entry || (taskId ? taskId !== entry.id : entry.location !== 'downloads')) return false;
    try { return matches(entry, stat || fs.lstatSync(filePath, { bigint: true })); } catch { return false; }
  }

  function list({ force = false } = {}) {
    if (!force && cached && cached.until > Date.now()) return Promise.resolve(cached.value);
    if (!force && scanning) return scanning;
    const generation = ++scanGeneration;
    const request = readRows(files, generation).finally(() => {
      if (scanning === request) scanning = null;
    });
    scanning = request;
    return request;
  }

  async function readRows(snapshot, generation) {
    const entries = [...snapshot.values()];
    const upgrades = new Map();
    const rows = await mapWithConcurrency(entries, 16, async entry => {
      try {
        const stat = await fs.promises.lstat(entry.path, { bigint: true });
        if (!matches(entry, stat)) return null;
        if (!entry.fingerprint) upgrades.set(normalizedPathKey(entry.path), { ...entry, fingerprint: fingerprint(stat) });
        return {
          path: entry.path, directory: path.dirname(entry.path), name: path.basename(entry.path),
          kind: mediaKindForPath(entry.path), lyrics: isLyricsPath(entry.path), size: entry.size,
          modifiedAt: entry.updatedAt || Number(stat.mtimeMs), favorite: entry.location === 'favorites',
          location: entry.location, collection: '', taskId: entry.id,
        };
      } catch { return null; } // An offline volume can return on the next refresh.
    });
    if (files !== snapshot || generation !== scanGeneration) return list();
    if (upgrades.size) {
      try { commit(items, new Map([...snapshot, ...upgrades])); } catch (error) { onError(error); }
    }
    const value = rows.filter(Boolean);
    cached = { value, until: Date.now() + 3000 };
    return value;
  }

  // Capture immutable registry entries before asking the OS to move files
  // to Trash. The same name may already have been downloaded again by the
  // time the shell returns, even when the new task reuses an ID.
  function beginRemoval(paths) {
    const snapshot = files;
    const targets = new Set(paths.filter(Boolean).map(normalizedPathKey));
    function current(value) {
      const key = normalizedPathKey(value);
      return targets.has(key) && files.get(key) === snapshot.get(key);
    }
    function finish(successful) {
      const confirmed = successful.filter(current);
      if (confirmed.length) forget(confirmed);
      return confirmed;
    }
    return { current, finish };
  }

  function forget(paths, taskId = '') {
    const keys = new Set(paths.filter(Boolean).map(normalizedPathKey));
    const remaining = new Map(files);
    for (const key of keys) {
      if (!taskId || remaining.get(key)?.id === taskId) remaining.delete(key);
    }
    const next = items.filter(item => !keys.has(normalizedPathKey(item.path)) || (taskId && item.id !== taskId));
    if (next.length !== items.length || remaining.size !== files.size) commit(next, remaining);
  }

  // Only the main process can provide a successful move. Verify ownership
  // before I/O and recheck the registry entry after it, including folder moves.
  async function trackMoves(source, operation, publish) {
    const snapshot = files;
    const prefix = normalizedPathKey(source);
    const affected = [...snapshot].filter(([key]) => key === prefix || key.startsWith(prefix + path.sep));
    const confirmed = await mapWithConcurrency(affected, 16, async ([key, entry]) => {
      const stat = await fs.promises.lstat(entry.path, { bigint: true }).catch(() => null);
      return stat && matches(entry, stat) ? [key, entry] : null;
    });
    const moved = new Map();
    try {
      return await operation((from, to, proof) => moved.set(normalizedPathKey(from), { to, proof }));
    } finally {
      if (moved.size && confirmed.length) {
        const updates = await mapWithConcurrency(confirmed.filter(Boolean), 16, async ([key, entry]) => {
          let parent = key;
          while (!moved.has(parent)) {
            if (parent === prefix || parent === path.dirname(parent)) return;
            parent = path.dirname(parent);
          }
          const { to, proof } = moved.get(parent);
          const target = path.join(to, path.relative(parent, entry.path));
          const stat = await fs.promises.lstat(target, { bigint: true }).catch(() => null);
          if (!stat?.isFile() || Number(stat.size) !== entry.size) return;
          if (proof ? !matches(entry, proof.before) || fingerprint(stat) !== fingerprint(proof.after) : !matches(entry, stat)) return;
          return { key, entry, next: { ...entry, path: target, fingerprint: fingerprint(stat) } };
        });
        const remaining = new Map(files);
        const changes = new Map();
        for (const change of updates) {
          if (!change || files.get(change.key) !== change.entry) continue;
          const { key, entry, next } = change;
          const dest = normalizedPathKey(next.path);
          if (files.get(dest) !== snapshot.get(dest)) continue;
          remaining.delete(key);
          remaining.set(dest, next);
          changes.set(entry.id, { id: entry.id, from: entry.path, path: next.path, name: path.basename(next.path) });
        }
        if (changes.size) {
          const history = items.map(item => {
            const changed = changes.get(item.id);
            return changed?.from === item.path ? { ...item, path: changed.path, name: changed.name } : item;
          });
          commit(history, remaining);
          publish([...changes.values()]);
        }
      }
    }
  }

  // A confirmation dialog can remain open while more files finish or a
  // task ID is reused. Paths from the UI are only equality guards.
  function matchesSelection(snapshot) {
    if (snapshot === undefined) return () => true;
    const entries = new Map((Array.isArray(snapshot) ? snapshot : []).filter(x => typeof x?.id === 'string').map(x => [x.id,x]));
    return item => {
      const expected = entries.get(item.id);
      return expected?.updatedAt === item.updatedAt && expected.path === item.path;
    };
  }

  function clearHistory(snapshot) {
    const selected = matchesSelection(snapshot);
    const removed = items.filter(selected);
    const ids = new Set(removed.map(item => item.id));
    if (ids.size) {
      const remaining = new Map([...files].filter(([,entry]) => entry.location !== 'favorites' || !ids.has(entry.id)));
      commit(items.filter(item => !ids.has(item.id)),remaining);
    }
    return { ok:true, cleared:removed.length, removedIds:[...ids] };
  }

  // Resolve identifiers against the original history, never renderer-supplied
  // paths. A newer completion at the same path must survive an in-flight trash.
  async function removeCompleted(ids, recordOnly, trashItem, snapshot) {
    const wanted = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id) : []);
    const originalHistory = items;
    const selected = matchesSelection(snapshot);
    const targets = items.filter(item => wanted.has(item.id) && selected(item));
    const removed = new Map();
    const deletedPaths = [];
    const failedIds = [];
    const skippedIds = [];
    for (const item of targets) {
      const original = files.get(normalizedPathKey(item.path));
      if (originalHistory !== items && !items.includes(item)) { skippedIds.push(item.id); continue; }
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
      removed.set(item, original);
    }
    if (removed.size) {
      const next = items.filter(item => !removed.has(item));
      const remaining = new Map(files);
      for (const [item, original] of removed) {
        const key = normalizedPathKey(item.path);
        if ((!recordOnly || item.location === 'favorites') && remaining.get(key) === original && original?.id === item.id) {
          remaining.delete(key);
        }
      }
      commit(next, remaining);
    }
    const activeIds = new Set(items.map(item => item.id));
    const removedIds = [...removed.keys()].map(item => item.id).filter(id => !activeIds.has(id));
    const deleted = deletedPaths.filter(value => !files.has(normalizedPathKey(value)));
    return {
      ok: !!removed.size, removedIds, deletedPaths: deleted, failedIds, skippedIds,
      reason: removed.size ? '' : failedIds.length ? '文件被占用或无法移入回收站，请稍后重试'
        : skippedIds.length ? '原文件已移动或被替换，可仅移除记录' : '下载记录不存在或已被清除',
    };
  }

  return { trackMoves, record, list, history: () => items, isCurrent, beginRemoval, forget, clearHistory, removeCompleted };
}

module.exports = { createMediaDownloads, sanitizeMediaDownloadHistory };
