'use strict';

const { copyContent } = require('../copy-content');
const crypto = require('crypto');

const MAX_CLIPBOARD_RECORDS = 500;

const DEFAULT_RECORD_RETENTION_DAYS = 30;

function normalizeRetentionDays(value, fallback = DEFAULT_RECORD_RETENTION_DAYS) {
  const days = Number(value || fallback);
  if (!Number.isFinite(days)) return fallback;
  return Math.max(1, Math.min(365, Math.round(days)));
}

function recordRetentionDays(record) {
  return normalizeRetentionDays(record?.retentionDays || record?.retentionDaysAtCreate || DEFAULT_RECORD_RETENTION_DAYS);
}

function withRecordRetention(record, settings = {}) {
  return { ...record, retentionDays: normalizeRetentionDays(settings.retentionDays) };
}

// Full text and file lists are immutable for the lifetime of a row. A reused
// id with changed content has a new object and must get fresh metadata.
const clipboardFacts = new WeakMap();
function recordFacts(record) {
  let facts = clipboardFacts.get(record);
  if (facts) return facts;
  const digest = String(record.clipboardDigest || '');
  const match = digest.match(/:seq:(\d+)$/i);
  const key = digest ? (match ? digest.slice(0, match.index) : digest) : fallbackRecordKey(record);
  facts = { key, sequence: Number(match?.[1]) || 0 };
  clipboardFacts.set(record, facts);
  return facts;
}

function recordTextKey(record) {
  const facts = recordFacts(record);
  return facts.textDigest ??= textDigestForContent(record.content);
}

function burstDedupeClipboardKey(record) {
  return record && typeof record === 'object' ? recordFacts(record).key : '';
}

function fallbackRecordKey(record) {
  if (!record) return '';
  if (record.type === 'image' && record.imageHash) return `image:${record.imageHash}:${record.content || ''}`;
  if (Array.isArray(record.files) && record.files.length) return `${record.type}:${record.files.join('|')}:${record.content || ''}`;
  return `${record.type}:${copyContent(record.content || record.preview)}`;
}

function moveExistingClipboardRecordToTop(data, record, digest) {
  if (!data || !record) return false;
  const nextRecord = {
    id: `rec_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
    createdAt: Date.now(),
    ...withRecordRetention(record, data.settings),
    clipboardDigest: digest,
  };
  const key = burstDedupeClipboardKey(nextRecord);
  const records = Array.isArray(data.records) ? data.records : [];
  const existingIndex = key ? records.findIndex((item) => burstDedupeClipboardKey(item) === key) : -1;
  if (existingIndex < 0) {
    data.records = [nextRecord, ...records];
    markUniqueTextInsertion(records, data.records, nextRecord);
    return false;
  }
  const existing = records[existingIndex];
  const updated = {
    ...existing,
    ...withRecordRetention(record, data.settings),
    id: existing.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    clipboardDigest: digest,
  };
  data.records = [updated, ...records.slice(0, existingIndex), ...records.slice(existingIndex + 1)];
  return true;
}

function removeBurstDuplicateRecords(records = []) {
  const seen = new Map();
  const result = [];
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const { key, sequence } = recordFacts(record);
    const createdAt = Number(record?.createdAt) || 0;
    const last = key ? seen.get(key) : null;
    if (key && last) {
      const sameSequence = sequence && last.sequence && sequence === last.sequence;
      const missingSequencePair = !sequence || !last.sequence;
      const isTextLike = record?.type === 'text' || record?.type === 'link';
      const windowMs = isTextLike ? 30 * 60 * 1000 : (missingSequencePair ? 15000 : 2000);
      if (Math.abs(last.createdAt - createdAt) <= windowMs && (isTextLike || sameSequence || missingSequencePair)) continue;
    }
    if (key && createdAt) seen.set(key, { createdAt, sequence });
    result.push(record);
  }
  return result;
}

function removeCompositeTextShadowRecords(records = []) {
  const compositeTextRecords = new Map();
  let earliest = Infinity;
  let latest = -Infinity;
  const lengths = new Set();
  for (const record of records) {
    if (!Array.isArray(record?.files) || !record.files.length) continue;
    const digest = recordTextKey(record);
    if (!digest) continue;
    const createdAt = Number(record.createdAt || record.updatedAt || 0);
    if (!createdAt) continue;
    earliest = Math.min(earliest, createdAt);
    latest = Math.max(latest, createdAt);
    lengths.add(String(record.content || '').length);
    const entries = compositeTextRecords.get(digest);
    const row = { createdAt, sequence: recordFacts(record).sequence };
    if (entries) entries.push(row);
    else compositeTextRecords.set(digest, [row]);
  }
  if (!compositeTextRecords.size) return records;
  return records.filter((record) => {
    if (record?.type !== 'text' && record?.type !== 'link') return true;
    const createdAt = Number(record.createdAt || record.updatedAt || 0);
    if (!createdAt || createdAt < earliest - 45000 || createdAt > latest + 45000) return true;
    if (!lengths.has(String(record.content || '').length)) return true;
    const digest = recordTextKey(record);
    if (!digest) return true;
    const entries = compositeTextRecords.get(digest);
    const { sequence } = recordFacts(record);
    // Separate native copy events may contain the very same caption. Only a
    // duplicate representation from one copy (or legacy polling) is a shadow.
    return !entries?.some(row => (!sequence || !row.sequence || sequence === row.sequence)
      && Math.abs(row.createdAt - createdAt) <= 45000);
  });
}

// A new, unmatched plain-text row cannot introduce a duplicate into an
// already unique snapshot. Reuse that proof only until the first expiration.
// Recopies, composites, imports and arbitrary replacements take the full path.
const prunedRecords = new WeakMap();
function markUniqueTextInsertion(previous, next, row) {
  if ((row.type !== 'text' && row.type !== 'link') || row.files?.length || !row.createdAt) return;
  const facts = prunedRecords.get(previous);
  if (!facts || !facts.unique || next.length !== previous.length + 1) return;
  const created = Number(row.createdAt);
  if (!Number.isFinite(created)) return;
  if (created <= facts.lastComposite + 45000 && facts.compositeLengths.has(String(row.content || '').length)) return;
  prunedRecords.set(next, {
    ...facts,
    expires: Math.min(facts.expires, created + recordRetentionDays(row) * 86400000),
  });
}

function pruneSavedData(data) {
  const next = { ...data, records: Array.isArray(data.records) ? data.records : [] };
  const now = Date.now();
  const known = prunedRecords.get(next.records);
  if (known?.unique && now <= known.expires) {
    if (next.records.length > MAX_CLIPBOARD_RECORDS) {
      next.records = next.records.slice(0, MAX_CLIPBOARD_RECORDS);
      prunedRecords.set(next.records, known);
    }
    return next;
  }
  next.records = removeCompositeTextShadowRecords(removeBurstDuplicateRecords(next.records))
    .filter((item) => {
      if (!item.createdAt) return true;
      const cutoff = now - recordRetentionDays(item) * 24 * 60 * 60 * 1000;
      return Number(item.createdAt) >= cutoff;
    })
    .slice(0, MAX_CLIPBOARD_RECORDS);
  const keys = new Set();
  const facts = { expires: Infinity, lastComposite: -Infinity, compositeLengths: new Set(), unique: true };
  for (const row of next.records) {
    const key = recordFacts(row).key;
    if (!key || keys.has(key)) facts.unique = false;
    keys.add(key);
    if (row.createdAt) facts.expires = Math.min(facts.expires, Number(row.createdAt) + recordRetentionDays(row) * 86400000);
    if (row.files?.length) {
      facts.lastComposite = Math.max(facts.lastComposite, Number(row.createdAt || row.updatedAt) || 0);
      facts.compositeLengths.add(String(row.content || '').length);
    }
  }
  prunedRecords.set(next.records, facts);
  return next;
}

function textDigestForContent(value = '') {
  const text = copyContent(value);
  return text ? `text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
}

module.exports = {
  normalizeRetentionDays, withRecordRetention, moveExistingClipboardRecordToTop,
  pruneSavedData, textDigestForContent,
};
