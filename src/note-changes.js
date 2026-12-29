'use strict';

const { recordFromNoteBackup } = require('./copy-content');
const { validAttachments } = require('./upgrade-checkpoint');

function uid(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

// Apply one edit to the current vault. The renderer may have been hidden
// or still editing when another window saved a note or copied a file.
function changeNote(data, { collection, action, id, patch }, localize) {
  const sticky = collection === 'stickyNotes';
  if (!sticky && collection !== 'notes') throw Error('未知收藏类型');
  const rows = data[collection] || [];
  const current = action === 'add' ? null : rows.find(item => item.id === id);
  if (action === 'delete') {
    if (!current) return { data, id };
    const next = { ...data, [collection]: rows.filter(item => item !== current) };
    if (!sticky) next.records = [recordFromNoteBackup(current, data.settings, uid('rec')), ...data.records];
    return { data: next, id };
  }
  if (!['add', 'update'].includes(action) || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Error('无效的收藏修改');
  }
  if (!validAttachments(patch)) throw Error('附件格式无效，请重新选择文件');
  if (action === 'update' && !current) throw Error('收藏已被移除，请刷新后重试');
  const now = Date.now();
  const projectId = patch.projectId ?? current?.projectId ?? '';
  const nextOrder = () => rows.reduce((max, item) => item.projectId === projectId
    ? Math.max(max, Number(item.order) || 0) : max, 0) + 1;
  let item;
  if (current) {
    item = { ...current, ...patch, id: current.id };
    if (sticky && projectId && projectId !== current.projectId) item.order = nextOrder();
  } else {
    const newId = patch.id || uid(sticky ? 'sticky' : 'note');
    if (rows.some(row => row.id === newId)) throw Error('收藏编号已存在');
    item = { createdAt: now, order: nextOrder(), projectId, ...patch, id: newId };
  }
  // A later ZIP import must be able to distinguish an edit from the original
  // even when both saves happened during the same timer tick.
  if (current) {
    item.createdAt = current.createdAt;
    item.updatedAt = Math.max(now, (Number(current.updatedAt || current.createdAt) || 0) + 1);
  } else if (sticky || !item.updatedAt) item.updatedAt = now;
  if (sticky) item.ordinary = true;
  if (!current || Object.hasOwn(patch, 'attachments')) {
    const scope = sticky ? 'sticky-notes' : 'notes';
    item.attachments = Array.isArray(item.attachments)
      ? item.attachments.map(file => localize(file, data, scope)) : [];
  }
  const updated = current ? rows.map(row => row === current ? item : row) : [item, ...rows];
  return { data: { ...data, [collection]: updated }, id: item.id };
}

module.exports = { changeNote };
