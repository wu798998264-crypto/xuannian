const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const { extractZipToDirectory } = require('../src/favorites-archive');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-zip-encoding-'));
const payload = Buffer.from('中文文件内容 🌄\n');
const gbkName = Buffer.from('6173736574732fd6d0cec42e62696e', 'hex'); // assets/中文.bin in CP936
const utf8Name = Buffer.from('assets/中文.bin');

// Create a genuine one-file stored ZIP without relying on the host's active code page.
// The raw name must remain identical between the local and central headers.
function fixture(id, name, { utf8Flag = 0, unicode = '', zip64 = false, attrs = 0 } = {}) {
  const filename = path.join(root, id + '.zip');
  const unicodeBytes = Buffer.from(unicode);
  const extra = unicode ? Buffer.alloc(9 + unicodeBytes.length) : Buffer.alloc(0);
  if (unicode) {
    extra.writeUInt16LE(0x7075, 0);
    extra.writeUInt16LE(extra.length - 4, 2);
    extra[4] = 1;
    extra.writeUInt32LE(crc32(name), 5);
    unicodeBytes.copy(extra, 9);
  }
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(utf8Flag, 6);
  local.writeUInt32LE(crc32(payload), 14);
  const encryption = Buffer.alloc(utf8Flag & 1 ? 12 : 0);
  local.writeUInt32LE(payload.length + encryption.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(extra.length, 28);
  const prefix = Buffer.concat([local, name, extra, encryption, payload]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4, 30);
  central.writeUInt32LE(attrs, 38);
  const directory = Buffer.concat([central, name, extra]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : 1, 8);
  end.writeUInt16LE(zip64 ? 0xffff : 1, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : prefix.length, 16);
  const extension = zip64 ? Buffer.alloc(56 + 20) : Buffer.alloc(0);
  if (zip64) {
    extension.writeUInt32LE(0x06064b50, 0);
    extension.writeBigUInt64LE(44n, 4);
    extension.writeUInt16LE(45, 12);
    extension.writeUInt16LE(45, 14);
    extension.writeBigUInt64LE(1n, 24);
    extension.writeBigUInt64LE(1n, 32);
    extension.writeBigUInt64LE(BigInt(directory.length), 40);
    extension.writeBigUInt64LE(BigInt(prefix.length), 48);
    extension.writeUInt32LE(0x07064b50, 56);
    extension.writeBigUInt64LE(BigInt(prefix.length + directory.length), 64);
    extension.writeUInt32LE(1, 72);
  }
  fs.writeFileSync(filename, Buffer.concat([prefix, directory, extension, end]));
  return filename;
}

// Combine complete single-member fixtures without decoding or re-encoding names.
function combine(id, ...files) {
  const locals = [], entries = [];
  let offset = 0;
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    const central = bytes.readUInt32LE(bytes.length - 6);
    const record = bytes.subarray(central, -22);
    record.writeUInt32LE(offset, 42);
    locals.push(bytes.subarray(0, central));
    entries.push(record);
    offset += central;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(entries).length, 12);
  end.writeUInt32LE(offset, 16);
  const file = path.join(root, id + '.zip');
  fs.writeFileSync(file, Buffer.concat([...locals, ...entries, end]));
  return file;
}

async function main() {
  for (const [id, name, options, expected] of [
    ['legacy', gbkName], ['zip64', gbkName, { zip64: true }],
    ['unicode', gbkName, { unicode: 'assets/中文.bin' }],
    ['unrelated-unicode', gbkName, { unicode: 'assets/unrelated.bin' }, 'assets/unrelated.bin'],
    ['ascii', Buffer.from('assets/a.bin'), {}, 'assets/a.bin'],
    ['utf8', utf8Name], ['flagged', utf8Name, { utf8Flag: 0x0800 }],
  ]) {
    const destination = path.join(root, id);
    await extractZipToDirectory(fixture(id, name, options), destination);
    assert.deepEqual(fs.readFileSync(path.join(destination, expected || 'assets/中文.bin')), payload);
  }

  const classic = path.join(root, 'legacy.zip');
  const mixed = combine('mixed', classic, fixture('second', Buffer.from('assets/第二项 🌈.bin')));
  const destination = path.join(root, 'mixed');
  await extractZipToDirectory(mixed, destination);
  for (const file of ['中文.bin', '第二项 🌈.bin']) assert.deepEqual(fs.readFileSync(path.join(destination, 'assets', file)), payload);
  await assert.rejects(extractZipToDirectory(classic, destination), /新的临时目录/);
  assert.deepEqual(fs.readFileSync(path.join(destination, 'assets', '中文.bin')), payload);

  const bytes = fs.readFileSync(classic);
  const broken = path.join(root, 'broken.zip');
  fs.writeFileSync(broken, bytes.subarray(0, 18));
  await assert.rejects(extractZipToDirectory(broken, broken + '-out'));
  bytes[30 + gbkName.length] ^= 0x40;
  fs.writeFileSync(broken, bytes);
  await assert.rejects(extractZipToDirectory(broken, broken + '-out'), /校验/);
  assert(!fs.existsSync(path.join(broken + '-out', 'assets', '中文.bin')));

  for (const [i, [name, options]] of [
    ['../escaped'], ['sub\\..\\escaped'], ['/root'], ['X:/outside'], ['a:stream'], ['CON.txt'], ['bad.'],
    ['regular', { unicode: 'sub/../bad' }], ['link', { attrs: 0xa0000000 }], ['junction', { attrs: 0x400 }],
    ['device', { attrs: 0x20000000 }], ['encrypted', { utf8Flag: 1 }], [gbkName, { utf8Flag: 0x800 }],
  ].entries()) {
    const file = fixture('unsafe-' + i, Buffer.from(name), options);
    await assert.rejects(extractZipToDirectory(file, file + '-out'), /不安全|链接|UTF-8|加密/);
    assert(!fs.existsSync(file + '-out'));
  }
  for (const [i, pair] of [['a/A.bin', 'A/a.bin'], ['é.txt', 'e\u0301.txt'], ['file', 'file/child'], ['FILE/B', 'file']].entries()) {
    const file = combine('collision-' + i, ...pair.map((name, k) => fixture('case-' + k, Buffer.from(name))));
    await assert.rejects(extractZipToDirectory(file, file + '-out'), /重名/);
    assert(!fs.existsSync(file + '-out'));
  }
  console.log('PASS legacy CP936 ZIP filenames, ZIP64 directory, UTF-8 flags and Unicode extra fields, mixed names, CRC and invalid members');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('xn-zip-encoding-')) throw Error('Unexpected temporary test path');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
