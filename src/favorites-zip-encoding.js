'use strict';

const { isUtf8 } = require('node:buffer');
const { crc32 } = require('node:zlib');
const gbk = new TextDecoder('gbk', { fatal: true });

// Decode each member independently. Old Windows ZIPs can contain CP936 and
// unmarked UTF-8 side by side. Never apply a guessed code page to the archive.
function memberName(entry) {
  const raw = entry.fileNameRaw;
  for (const { id, data } of entry.extraFields) {
    if (id === 0x7075 && data.length > 5 && data[0] === 1 && data.readUInt32LE(1) === crc32(raw)) {
      const unicode = data.subarray(5);
      if (isUtf8(unicode)) return unicode.toString('utf8');
    }
  }
  if (isUtf8(raw)) return raw.toString('utf8');
  if (entry.generalPurposeBitFlag & 0x800) throw Error('收藏备份的 UTF-8 文件名损坏。');
  try {
    const name = gbk.decode(raw);
    if (/\p{Script=Han}/u.test(name)) return name;
  } catch {}
  return require('yauzl').getFileNameLowLevel(0, raw, [], true);
}

module.exports = { memberName };
