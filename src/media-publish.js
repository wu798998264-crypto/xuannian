'use strict';
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const { basename, dirname, extname, join, toNamespacedPath } = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');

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
    signal?.throwIfAborted();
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
      signal?.throwIfAborted();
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

// Publish a completed private file. A second writer may have claimed the
// requested name during the transfer, so retry only the publish, never the I/O.
function temporaryMediaPath(destination) {
  return join(dirname(destination), '.xuannian-' + randomUUID() + '.part');
}

async function publishMediaFile(tmp, requested, signal) {
  if (dirname(requested) !== dirname(tmp) || !/^\.xuannian-[\da-f-]{36}\.part$/i.test(basename(tmp))) {
    throw new Error('临时文件路径无效');
  }
  const ext = extname(requested);
  const stem = basename(requested, ext);
  for (let n = 1; n <= 10000; n++) {
    const target = n === 1 ? requested : join(dirname(requested), stem + ' (' + n + ')' + ext);
    signal?.throwIfAborted();
    try {
      await publishExclusive(tmp, target, signal);
      return target;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('目标文件夹中同名文件过多');
}

async function relocateMedia(source, target) {
  try {
    await runFile(moveExecutable, ['--move-library', source, target], { windowsHide: true });
    return true;
  } catch (error) {
    if ([80, 183].includes(error.code)) throw Object.assign(Error('目标已存在'), { code: 'EEXIST' });
    if (['ENOENT', 1, 17, 50, 87, 120].includes(error.code)) return false;
    throw error;
  }
}

module.exports = { relocateMedia, publishExclusive, publishMediaFile, temporaryMediaPath };
