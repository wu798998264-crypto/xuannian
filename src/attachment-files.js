'use strict';

const path = require('node:path');
const { constants, promises: io } = require('node:fs');

function inside(file, directory) {
  if (!file || !directory) return false;
  const rel = path.relative(directory, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Backups and library migrations both copy into private, previously unused
// paths. Never follow a link in the tree, or silently accept a moving source.
async function copyAsset(source, target, root) {
  const stat = await io.lstat(source, { bigint: true });
  if (stat.isSymbolicLink() || (root && !inside(await io.realpath(source), root))) throw Error('附件包含外部链接');
  if (stat.isDirectory()) {
    if (!root) {
      root = await io.realpath(source);
      if (inside(await io.realpath(path.dirname(target)), root)) throw Error('不能将附件复制到自身目录内。');
    }
    await io.mkdir(target);
    for (const child of await io.readdir(source)) {
      await copyAsset(path.join(source, child), path.join(target, child), root);
    }
  } else if (stat.isFile()) {
    await io.copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    if ((await io.lstat(target, { bigint: true })).size !== stat.size) throw Error('附件未完整复制。');
  } else throw Error('附件类型无法复制');
  assertUnchanged(stat, await io.lstat(source, { bigint: true }));
}

function assertUnchanged(stat, after) {
  if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs ||
      after.ino !== stat.ino || after.dev !== stat.dev) throw Error('复制过程中附件已变更。');
}

module.exports = { inside, copyAsset, assertUnchanged };
