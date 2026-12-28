'use strict';

const { performance } = require('node:perf_hooks');

// The main process replaces edited rows and their attachment lists. Ids can
// be reused on recopy, so only the exact same object can reuse its bytes.
// Freeze array membership now, before the writer yields or merges a burst.
function createRecordEncoder() {
  const encoded = new WeakMap();
  const closeArray = Buffer.from(']');
  const closeObject = Buffer.from('}');
  return function prepare(data) {
    const metadata = { ...data };
    const lists = [];
    for (const key of ['records', 'notes', 'stickyNotes']) {
      if (!Array.isArray(data[key])) continue;
      lists.push([key, data[key].slice()]);
      delete metadata[key];
    }
    const header = JSON.stringify(metadata);
    if (!lists.length) return header;
    // The writer only materializes snapshots it actually needs to persist.
    // Yield on a cold vault so shortcuts and native copy events can run.
    return async function encode() {
      const chunks = [Buffer.from(header.slice(0, -1))];
      let comma = header !== '{}';
      let deadline = performance.now() + 3;
      for (const [key, rows] of lists) {
        chunks.push(Buffer.from((comma ? ',' : '') + JSON.stringify(key) + ':['));
        comma = true;
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const object = row && typeof row === 'object';
          let bytes = object && encoded.get(row);
          if (!bytes) {
            bytes = Buffer.from(',' + (JSON.stringify(row) ?? 'null'));
            if (object) encoded.set(row, bytes);
            if (performance.now() >= deadline) {
              await new Promise(resolve => setImmediate(resolve));
              deadline = performance.now() + 3;
            }
          }
          chunks.push(i ? bytes : bytes.subarray(1));
        }
        chunks.push(closeArray);
      }
      chunks.push(closeObject);
      return chunks;
    };
  };
}

module.exports = { createRecordEncoder };
