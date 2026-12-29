'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { physicalKey } = require('../upgrade-checkpoint');

const rootFor = folder => path.join(folder, 'xuannian-assets');
const { inside, copyAsset } = require('../attachment-files');

function rewrite(data, convert) {
  function preview(url) {
    if (typeof url !== 'string' || !url.startsWith('file:')) return url;
    let file;
    try { file = fileURLToPath(url); } catch { return url; }
    const result = convert(file);
    return result === file ? url : pathToFileURL(result).href;
  }
  function item(old) {
    if (!old || typeof old !== 'object') return old;
    const file = convert(old.path), alias = convert(old.filePath), url = preview(old.preview);
    if (file === old.path && alias === old.filePath && url === old.preview) return old;
    return { ...old, path: file, filePath: alias, preview: url };
  }
  const next = { ...data };
  for (const key of ['notes','stickyNotes','inspirations','records']) {
    if (!data[key]) continue;
    next[key] = data[key].map(row => {
      let result = item(row);
      if (Array.isArray(row.attachments)) {
        const files = row.attachments.map(item);
        if (files.some((v,i) => v !== row.attachments[i])) result = { ...result, attachments: files };
      }
      if (Array.isArray(row.files)) {
        const files = row.files.map(convert);
        if (files.some((v,i) => v !== row.files[i])) result = { ...result, files };
      }
      return result;
    });
  }
  return next;
}

// Stage owned files without blocking clipboard capture. Never move or remove
// originals. New files get a private directory even if another library has
// attachments with the same name. Rollback uses paths, never note IDs.
function assetMigration(from, to) {
  const source = rootFor(from), target = rootFor(to);
  const original = physicalKey(source);
  if (!inside(original, physicalKey(from))) throw Error('原附件目录指向其他位置。');
  if (inside(physicalKey(to), original) || inside(physicalKey(from), physicalKey(target))) {
    throw Error('不能将资料目录设置在附件目录内。');
  }
  const moved = new Map(), previous = new Map(), folders = new Map();
  async function stage(file) {
    const relative = path.relative(source,file);
    const scope = relative.split(path.sep)[0];
    const parent = path.join(target, ['notes','sticky-notes','imported'].includes(scope) ? scope : 'attachments');
    if (!folders.has(parent)) {
      if (fs.existsSync(target) && !inside(physicalKey(target),physicalKey(to))) throw Error('附件目录指向其他位置。');
      await fs.promises.mkdir(parent, { recursive:true });
      if (!inside(physicalKey(parent),physicalKey(to))) throw Error('附件目标目录指向其他位置。');
      folders.set(parent,await fs.promises.mkdtemp(path.join(parent,'move-')));
    }
    const dest = path.join(folders.get(parent), String(moved.size));
    await fs.promises.mkdir(dest);
    const copy = path.join(dest,path.basename(file));
    await copyAsset(file,copy,original);
    moved.set(file,copy);
    previous.set(copy,file);
  }
  return {
    async prepare(read,commit) {
      for (;;) {
        const data = read(), files = new Set();
        const next = rewrite(data,file => {
          if (typeof file !== 'string' || !path.isAbsolute(file) || !inside(file,source)) return file;
          if (!moved.has(file)) files.add(file);
          return moved.get(file) || file;
        });
        if (!files.size) return commit(next);
        for (const file of files) await stage(file);
      }
    },
    rollback: data => rewrite(data,file => previous.get(file) || file),
  };
}

module.exports = { assetMigration, inside };
