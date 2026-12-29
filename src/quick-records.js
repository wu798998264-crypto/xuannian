// Shared by the main process and both clipboard views. Entries are replaced,
// never edited in place. Keep the full payload in the panel for search / copy.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.XuanNianQuickRecords = api;
})(globalThis, () => {
  function keyed(records) {
    const map = new Map();
    for (const item of records) {
      if (!item?.id || map.has(item.id)) return null;
      map.set(item.id, item);
    }
    return map;
  }

  function createFeed() {
    let previous = null;
    let version = 0;
    function read(records = [], base = version) {
      const current = keyed(records);
      const full = !previous || !current || base !== version;
      const packet = { base: version, version: ++version };
      if (full) packet.records = records;
      else {
        packet.order = records.map(item => item.id);
        packet.changed = records.filter(item => previous.get(item.id) !== item);
        if (packet.changed.length === records.length) {
          delete packet.order;
          delete packet.changed;
          packet.records = records;
        }
      }
      previous = current;
      return packet;
    }
    // The main window already receives full records in its data:load response.
    // Prime its next delta without sending a second copy across the bridge.
    function prime(records) {
      previous = keyed(records);
    }
    return { read, prime };
  }

  function merge(records, version, packet) {
    if (!packet || !Number.isSafeInteger(packet.version) || packet.version <= version) return null;
    if (Array.isArray(packet.records)) return packet.records;
    if (version !== packet.base || !Array.isArray(packet.order) || !Array.isArray(packet.changed)) return null;
    if (new Set(packet.order).size !== packet.order.length) return null;
    // Keep identity-based search and render caches on a category-only edit.
    if (!packet.changed.length && packet.order.length === records.length &&
      packet.order.every((id, index) => id && id === records[index]?.id)) return records;
    const byId = keyed(records);
    if (!byId) return null;
    for (const item of packet.changed) {
      if (!item?.id) return null;
      byId.set(item.id, item);
    }
    const next = packet.order.map(id => byId.get(id));
    return next.every(Boolean) ? next : null;
  }

  return { createFeed, merge };
});
