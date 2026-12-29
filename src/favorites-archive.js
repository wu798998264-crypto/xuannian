'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const { Readable } = require('node:stream');
const { buffer } = require('node:stream/consumers');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { memberName } = require('./favorites-zip-encoding');
const exec = promisify(require('node:child_process').execFile);
const io = fs.promises;

// Only open an input when the preceding member has drained. A lazy manifest
// can then contain hashes computed over the actual bytes sent to the ZIP.
async function createZipFromDirectory(sourceDir, zipPath, entries = new Map()) {
  const files = sourceDir ? await io.readdir(sourceDir, { recursive: true, withFileTypes: true }) : [];
  const zip = new (require('yazl').ZipFile)();
  const handle = await io.open(zipPath, 'wx');
  const writing = pipeline(zip.outputStream, handle.createWriteStream());
  let active;
  zip.on('error', error => zip.outputStream.destroy(error));
  try {
    for (const file of files) {
      const source = path.join(file.parentPath, file.name);
      const name = path.relative(sourceDir, source).split(path.sep).join('/');
      if (file.isDirectory()) zip.addEmptyDirectory(name);
      else if (file.isFile()) zip.addFile(source, name);
      else throw Error('收藏附件中不能包含链接或特殊文件。');
    }
    if (!sourceDir && entries.size) zip.addEmptyDirectory('assets');
    for (const [name, content] of entries) {
      if (typeof content !== 'function') zip.addBuffer(content, name);
      else zip.addReadStreamLazy(name, callback => {
        active = Readable.from(content(), { objectMode: false });
        active.once('error', error => zip.emit('error', error));
        callback(null, active);
      });
    }
    zip.end();
    await writing;
  } catch (error) {
    active?.destroy();
    zip.outputStream.destroy(error);
    await writing.catch(() => {});
    await io.unlink(zipPath).catch(() => {});
    throw Error('无法写入收藏 ZIP。' + error.message, { cause: error });
  }
}

function checkedMember(entry, names) {
  const name = memberName(entry).replace(/\\/g, '/');
  const parts = name.split('/').filter(part => part && part !== '.');
  const type = (entry.externalFileAttributes >>> 16) & 0xf000;
  const directory = name.endsWith('/') || type === 0x4000;
  if (![0, 0x4000, 0x8000].includes(type) || (entry.externalFileAttributes & 0x400) || entry.isEncrypted()) {
    throw Error('收藏备份包含链接、加密文件或不支持的文件类型。');
  }
  if (name.startsWith('/') || (!parts.length && !directory) || (directory && entry.uncompressedSize !== 0)
    || parts.some(part => part === '..' || /[<>:"|?*\x00-\x1f\x7f]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw Error('收藏备份包含不安全的文件路径。');
  }
  const relative = parts.join('/');
  const key = relative.normalize('NFC').toLowerCase();
  if (names.has(key)) throw Error('收藏备份包含重名条目。');
  names.set(key, directory);
  return { entry, relative, directory };
}

async function* verifiedChunks(zip, entry, hash) {
  let checksum = 0;
  const stream = await zip.openReadStreamPromise(entry);
  for await (const chunk of stream) {
    checksum = crc32(chunk, checksum);
    hash?.update(chunk);
    yield chunk;
  }
  if (checksum !== entry.crc32) throw Error('收藏备份文件校验失败，请重新传输。');
}

async function extractZip(archive, target, cache) {
  const zip = await require('yauzl').openPromise(archive, { autoClose:false, decodeStrings:false });
  try {
    const names = new Map(), entries = [];
    let size = 0;
    for await (const entry of zip.eachEntry()) {
      const item = checkedMember(entry, names);
      if (item.relative) entries.push(item);
      size += entry.uncompressedSize;
      if (!Number.isSafeInteger(size)) throw Error('收藏包文件大小无效。');
    }
    // Check the entire table before creating even the first member.
    for (const key of names.keys()) {
      for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
        if (names.get(key.slice(0,i)) === false) throw Error('收藏备份内文件与文件夹重名。');
      }
    }
    const volume = await io.statfs(path.dirname(target), { bigint:true }).catch(() => null);
    if (volume?.bsize && volume.bavail * volume.bsize < BigInt(size)) throw Error('没有足够的磁盘空间解压收藏备份。');
    await io.mkdir(target, { recursive: true });
    const directories = new Set([target]);
    for (const { entry, relative, directory } of entries) {
      const file = path.join(target, relative);
      const parent = directory ? file : path.dirname(file);
      if (!directories.has(parent)) {
        await io.mkdir(parent, { recursive: true });
        directories.add(parent);
      }
      if (directory) continue;
      // The package reader can consume root JSON directly. Nested and large
      // packages keep the same on-disk path as the legacy TAR reader.
      if (cache && cache.metadata.has(relative) && entry.uncompressedSize <= cache.budget) {
        cache.metadata.set(relative, await buffer(verifiedChunks(zip, entry)));
        cache.budget -= entry.uncompressedSize;
        continue;
      }
      const hash = cache && createHash('sha256');
      const output = await io.open(file, 'wx');
      try {
        await pipeline(verifiedChunks(zip, entry, hash), output.createWriteStream());
        if (hash) cache.digests.set(file, hash.digest('hex'));
      } catch (error) {
        await output.close().catch(() => {});
        await io.unlink(file).catch(() => {});
        throw error;
      }
    }
  } finally { zip.close(); }
}

function archiveLines(value) {
  return String(value).replace(/\r?\n$/, '').split(/\r?\n/);
}

function validateArchiveMembers(names, details) {
  if (!names.length || names.length !== details.length) {
    throw new Error('收藏备份的文件列表无法安全读取。');
  }
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const normalized = name.replace(/\\/g, '/');
    if (!name || /[\x00-\x1f\x7f]/.test(name)
      || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)
      || normalized.split('/').includes('..')) {
      throw new Error('收藏备份包含不安全的文件路径。');
    }
    // bsdtar's verbose listing identifies symlinks as l, hard links as h and
    // special files with their own type letters. Only regular files and
    // directories belong in an exported favorites package.
    if (!/^[d-][rwxstST-]{9}(?:\s|[+@])/.test(details[index])) {
      throw new Error('收藏备份包含链接或不受支持的文件类型。');
    }
  }
}

async function extractZipToDirectory(zipPath, targetDir, cache) {
  const archive = path.resolve(zipPath);
  const target = path.resolve(targetDir);
  const existing = await io.lstat(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink() || (await io.readdir(target)).length)) {
    throw Error('收藏备份只能解压到新的临时目录。');
  }
  const file = await io.open(archive, 'r');
  const signature = Buffer.alloc(4);
  try {
    if (!(await file.stat()).isFile() || (await file.read(signature)).bytesRead !== 4) throw Error('收藏备份文件为空或无法读取。');
  } finally { await file.close(); }
  if ([0x04034b50, 0x06054b50].includes(signature.readUInt32LE())) return extractZip(archive, target, cache);

  // Historical Windows versions sometimes named uncompressed TAR files .zip.
  const command = process.platform === 'win32' ? 'tar.exe' : '/usr/bin/tar';
  const tar = args => exec(command, args, { windowsHide:true, timeout:120000, maxBuffer:16 * 1024 * 1024 });
  const list = async flag => archiveLines((await tar([flag,archive])).stdout);
  validateArchiveMembers(await list('-tf'),await list('-tvf'));
  await io.mkdir(target, { recursive:true });
  await tar(['-xf',archive,'-C',target]);
}

module.exports = { createZipFromDirectory, extractZipToDirectory };
