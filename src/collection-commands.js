'use strict';

const { randomUUID } = require('node:crypto');
const { applyNoteOrder } = require('./note-order');

const groups = new Map([
  ['noteProjects', ['cp', 'notes', 'projectId']],
  ['stickyProjects', ['sp', 'stickyNotes', 'projectId']],
  ['inspirationCategories', ['icat', 'inspirations', 'categoryId']],
]);

function checkPatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('无效的编辑内容');
  return value;
}

// A category operation is one mutation of the latest vault. A renderer cannot
// move notes by returning an older copy of the collection it previously read.
function changeGroup(data, field, action, id, patch) {
  const [prefix, child, owner] = groups.get(field);
  const list = data[field] || [];
  if (action === 'add') {
    checkPatch(patch);
    const key = String(patch.id || '').trim() || prefix + '_' + randomUUID();
    if (list.some(item => item.id === key)) throw Error('分类编号已存在');
    const item = { ...patch, id: key };
    return { data: { ...data, [field]: [...list, item] }, added: item };
  }
  if (action === 'reorder') {
    if (!Array.isArray(patch)) throw Error('分类顺序无效');
    const ranks = new Map([...new Set(patch)].map((key, i) => [key, i + 1]));
    return { data: { ...data, [field]: list.map(item =>
      ranks.has(item.id) ? { ...item, order: ranks.get(item.id) } : item) } };
  }
  if (!id || !list.some(item => item.id === id)) throw Error('分类已被移除，请刷新后重试');
  if (action === 'update') {
    checkPatch(patch);
    return { data: { ...data, [field]: list.map(item => item.id === id ? { ...item, ...patch, id } : item) } };
  }
  if (action !== 'delete') throw Error('未知分类操作');
  const remaining = list.filter(item => item.id !== id);
  const ideas = owner === 'categoryId';
  if (!ideas && !remaining.length) return { data };
  const move = ideas ? { categoryId: null, favorite: false, updatedAt: Date.now() }
    : { projectId: remaining[0].id };
  const children = (data[child] || []).map(item => item[owner] === id ? { ...item, ...move } : item);
  return { data: { ...data, [field]: remaining, [child]: children } };
}

function changeIdeas(data, action, id, patch) {
  const rows = data.inspirations || [];
  const now = Date.now();
  const category = value => {
    const categoryId = value || null;
    if (categoryId && !data.inspirationCategories?.some(item => item.id === categoryId)) {
      throw Error('目标分类已被移除，请重新选择');
    }
    return { categoryId, favorite: !!categoryId };
  };
  if (action === 'add') {
    const { content, attachments = [], categoryId } = checkPatch(patch);
    return [...rows, { id: 'idea_' + randomUUID(), content, attachments, expandedContent: '',
      ...category(categoryId), createdAt: now, updatedAt: now }];
  }
  if (action === 'reorder') {
    if (!Array.isArray(patch)) throw Error('灵感顺序无效');
    const ranks = new Map(patch.map((key, i) => [key, i]));
    const rank = item => ranks.get(item.id) ?? Infinity;
    return [...rows].sort((a, b) => rank(a) - rank(b));
  }
  if (action === 'delete') return rows.filter(item => item.id !== id);
  const current = rows.find(item => item.id === id);
  if (!current) throw Error('灵感已被移除，请刷新后重试');
  let changes;
  if (action === 'move') changes = category(patch);
  else if (action === 'toggle') changes = { favorite: !current.favorite };
  else if (action === 'update') {
    const { content, expandedContent, attachments } = checkPatch(patch);
    changes = { content, expandedContent };
    if (Array.isArray(attachments)) changes.attachments = attachments;
  } else throw Error('未知灵感操作');
  return rows.map(item => item === current ? { ...item, ...changes, updatedAt: now } : item);
}

function changeCollection(data, { field, action, id, patch }) {
  if (groups.has(field)) return changeGroup(data, field, action, id, patch);
  if (field === 'inspirations') return { data: { ...data, inspirations: changeIdeas(data, action, id, patch) } };
  if (field === 'stickyNotes' && action === 'reorder' && Array.isArray(patch)) {
    const rows = data.stickyNotes || [];
    const moved = applyNoteOrder(rows, id, patch);
    const updatedAt = Date.now();
    return { data: { ...data, stickyNotes: moved.map((item, i) =>
      item === rows[i] ? item : { ...item, updatedAt }) } };
  }
  throw Error('不支持的资料操作');
}

module.exports = { changeCollection };
