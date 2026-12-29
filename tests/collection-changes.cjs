'use strict';

const assert = require('node:assert/strict');
const { changeNote } = require('../src/note-changes');
const { createMediaSnapshot } = require('../src/media-snapshot');
const current = { id: 'n1', content: '原有', attachments: [{ path: 'D:/note.bin' }], projectId: 'p', order: 3 };
const vault = {
  notes: [current], stickyNotes: [], records: [{ id: 'new', content: '刚复制' }],
  settings: { retentionDays: 9 }, inspirations: [{ id: 'keep' }],
};
const localized = [];
const localize = (file, data, scope) => {
  localized.push(scope);
  return { ...file, localCopy: true };
};
const update = (data, action, id, patch, collection = 'notes') =>
  changeNote(data, { collection, action, id, patch }, localize).data;
const edited = update(vault, 'update', 'n1', { id: 'spoof', content: '修改' });
assert.equal(edited.notes[0].id, 'n1');
assert.equal(edited.notes[0].content, '修改');
assert.equal(current.content, '原有');
assert.equal(edited.notes[0].attachments, current.attachments);
assert.equal(edited.records, vault.records);
assert.deepEqual(localized, []);
const added = update(edited, 'add', '', { projectId: 'p', id: 'n2', attachments: [{ path: 'D:/sample' }] });
assert.equal(added.notes[0].order, 4);
assert(added.notes[0].attachments[0].localCopy);
assert.equal(added.notes[1], edited.notes[0]);
assert.throws(() => update(added, 'add', '', { id: 'n1' }));
assert.throws(() => update(added, 'update', 'missing', {}));
assert.throws(() => update(added, 'add', '', {}, 'settings'));
const sticky = update(added, 'add', '', { id: 's1', ordinary: true, attachments: [{ name: 'image' }] }, 'stickyNotes');
assert.deepEqual(localized, ['notes', 'sticky-notes']);
assert.equal(sticky.stickyNotes[0].order, 1);
assert.equal(update(sticky, 'delete', 's1', null, 'stickyNotes').records, vault.records);
const deleted = update(sticky, 'delete', 'n1');
assert.equal(deleted.records[0].sourceNoteId, 'n1');
assert.equal(deleted.records[0].retentionDays, 9);
assert.equal(deleted.records[0].content, '修改');
assert.deepEqual(deleted.records[0].files, ['D:/note.bin']);
assert.deepEqual(deleted.records.slice(1), vault.records);
assert.equal(deleted.inspirations, vault.inspirations);
assert.equal(update(deleted, 'delete', 'n1'), deleted);
const formatted = '    if (ready) {\r\n\tcopy();  \r\n    }\r\n';
const afterDelete = update(update(vault, 'update', 'n1', { content: formatted }), 'delete', 'n1');
assert.equal(afterDelete.records[0].content, formatted, 'preserve whitespace in the recovery record');

const snapshot = createMediaSnapshot();
const files = [{ path: 'D:/track.wav', size: 100, favorite: false, taskId: 't' }];
const v = snapshot(files, files);
assert.deepEqual(v.availableTaskIds, ['t']);
assert.equal(v.items, files);
assert.deepEqual(snapshot(files.map(f => ({ ...f })), files, v.revision), { revision: v.revision, unchanged: true });
assert(snapshot(files, files).items, 'a new renderer always needs a full copy');
const missing = snapshot(files, [], v.revision);
assert(missing.revision > v.revision);
assert.deepEqual(missing.availableTaskIds, []);
for (const key of ['path', 'kind', 'name', 'favorite', 'size', 'modifiedAt', 'taskId', 'collection', 'location', 'directory', 'lyrics']) {
  const baseline = snapshot(files, files);
  const result = snapshot([{ ...files[0], [key]: 'changed' }], files, baseline.revision);
  assert(result.items && result.revision > baseline.revision, 'must detect a change to ' + key);
}
console.log('COLLECTION_CHANGES_OK scoped edits, deleted-note backup, attachment reuse, media refresh and changed task ids');
