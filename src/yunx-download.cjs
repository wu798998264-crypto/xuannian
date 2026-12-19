'use strict';
const { createReadStream, constants } = require('node:fs');
const fs = require('node:fs/promises');
const { basename, dirname, join, toNamespacedPath } = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, createHash } = require('node:crypto');

const bytes = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
const runFile = promisify(execFile);
const moveExecutable = join(basename(dirname(__dirname)) === 'app.asar'
  ? dirname(dirname(__dirname)) : __dirname, 'native', 'XuanNianMediaMove.exe');

async function publishExclusive(tmp, path, signal) {
  if (process.platform === 'win32') {
    // Everything 1.4 misses both creating and removing a hard link. Publish
    // by rename on Windows, but never use fs.rename (it replaces a collision).
    const name = basename(path);
    if (/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name)) throw Error('文件名包含 Windows 不允许的字符');
    // A cheap pre-check skips a run of numbered duplicates. MoveFileW also
    // checks the name atomically if another writer wins after this lookup.
    const exists = await fs.lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (exists) throw Object.assign(Error('同名文件已存在'), {code:'EEXIST'});
    signal.throwIfAborted();
    try {
      await runFile(moveExecutable, [toNamespacedPath(tmp), name], { windowsHide: true });
    } catch (error) {
      if (error.code === 80 || error.code === 183) {
        throw Object.assign(Error('同名文件已存在'), {code:'EEXIST'});
      }
      // Source checkouts and some network filesystems lack the native move.
      if (!['ENOENT', 1, 17, 50, 120].includes(error.code)) {
        throw Error('无法保存文件，请检查下载目录权限或文件是否被占用。');
      }
      signal.throwIfAborted();
      await fs.copyFile(tmp, path, constants.COPYFILE_EXCL);
    }
    return;
  }
  try { await fs.link(tmp, path); }
  catch (error) {
    if (!['EPERM','EOPNOTSUPP','ENOTSUP','ENOSYS','EXDEV','EINVAL','EACCES'].includes(error.code)) throw error;
    await fs.copyFile(tmp, path, constants.COPYFILE_EXCL);
  }
}

// Keep a single identity from the user's click through validation and publication.
// A processing stage has no measurable total. Only a published file is complete.
function createVideoTask({ name, kind, favorite, send, now = Date.now }) {
  const id = 'yunx-' + randomUUID();
  const info = { id, kind, name, location: favorite ? 'favorites' : 'downloads', pausable: false };
  let lastAt = -Infinity;
  let lastPhase = '';
  let ended = false;
  const report = (p = {}) => {
    if (ended) return;
    const updatedAt = now();
    const receivedBytes = bytes(p.bytes);
    const totalBytes = bytes(p.total);
    const phase = p.phase || (receivedBytes || totalBytes ? 'transfer' : 'preparing');
    const status = p.status || (['transfer','audio','saving'].includes(phase) ? 'downloading' : 'preparing');
    const key = [phase, status, !!totalBytes].join('/');
    if (key === lastPhase && updatedAt - lastAt < 90 && !(totalBytes && receivedBytes >= totalBytes)) return;
    lastPhase = key;
    lastAt = updatedAt;
    if (['error','cancelled'].includes(status)) ended = true;
    send({
      ...info, updatedAt, status, phase, receivedBytes, totalBytes, path: '',
      stageLabel: String(p.message || (phase === 'transfer' ? '正在下载' : '正在连接')).slice(0, 100),
      percent: totalBytes ? Math.min(99, Math.floor(100 * receivedBytes / totalBytes)) : 0,
    });
  };
  return {
    id, report,
    finish() { ended = true; },
    fail(cancelled) {
      report({ status: cancelled ? 'cancelled' : 'error', message: cancelled ? '已取消' : '下载失败' });
    },
  };
}

// Write to an exclusive temporary file in the target folder. A cancelled or
// invalid transfer never appears under its final name or in download history.
async function publishVideoFile(out, folder, { signal, onProgress }) {
  signal.throwIfAborted();
  await fs.mkdir(folder, { recursive: true });
  const name = basename(out.name);
  const total = bytes(out.size);
  if (!total || !name || !/^[0-9a-f]{64}$/i.test(out.sha256)) throw Error('下载文件校验信息不完整');
  const tmp = join(folder, '.xuannian-' + randomUUID() + '.part');
  let file = await fs.open(tmp, 'wx', 0o600);
  try {
    let written = 0;
    const hash = createHash('sha256');
    onProgress(0, total);
    for await (const chunk of createReadStream(out.path, { highWaterMark: 512 * 1024, signal })) {
      signal.throwIfAborted();
      if (written + chunk.length > total) throw Error('暂存文件大小发生变化');
      await file.writeFile(chunk);
      written += chunk.length;
      hash.update(chunk);
      onProgress(written, total);
    }
    if (written !== total || hash.digest('hex') !== out.sha256) throw Error('暂存文件校验失败，请重新下载');
    await file.sync();
    await file.close();
    file = null;
    for (let n = 0; n < 100; n++) {
      signal.throwIfAborted();
      const path = join(folder, (n ? '(' + n + ') ' : '') + name);
      try {
        await publishExclusive(tmp, path, signal);
        return { path, name: basename(path), size: written };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    throw Error('同名文件过多，请整理目标目录后重试');
  } finally {
    await file?.close().catch(() => {});
    await fs.unlink(tmp).catch(() => {});
  }
}

module.exports = { createVideoTask, publishVideoFile };
