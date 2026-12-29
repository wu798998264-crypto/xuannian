// Rows are immutable snapshots. A replaced row (even with the same ID) gets
// fresh fields. Keep field boundaries unless the caller explicitly joins them.
function createTextSearch(fields) {
  const rows = new WeakMap();
  let previous = '';
  let prefix = '';
  function read(item) {
    let entry = rows.get(item);
    if (!entry) {
      const values = fields(item).map(field => String(field || '').toLowerCase());
      entry = { values, long: values.some(text => text.length >= 1024) };
      rows.set(item, entry);
    }
    return entry;
  }
  function forQuery(value) {
    const query = String(value || '').trim().toLowerCase();
    if (!query) return () => true;
    if (!prefix || !query.startsWith(prefix)) {
      let n = 0;
      while (n < 64 && n < query.length && previous[n] === query[n]) n++;
      prefix = n >= 2 ? query.slice(0, n) : '';
    }
    previous = query;
    const anchor = prefix;
    return item => {
      const entry = read(item);
      // On adjacent edits a rare shared prefix usually occurs once, often at
      // the very end of a long note. Cap both the number of hits and their
      // lifetime. Common terms and short fields use the native substring scan.
      if (entry.long && anchor) {
        if (entry.anchor !== anchor) {
          entry.anchor = anchor;
          entry.hits = prefixPositions(entry.values, anchor);
        }
        if (entry.hits) return entry.hits.some(([text, i]) => text.startsWith(query, i));
      }
      return entry.values.some(text => text.includes(query));
    };
  }
  // Prepare only the two frequent first searches, in bounded idle slices.
  // Never wait for this work. Oversized entries stay entirely demand-driven.
  forQuery.prepare = getRows => {
    if (typeof requestIdleCallback !== 'function' || forQuery.started) return;
    forQuery.started = true;
    let i = 0, budget = 5 * 1024 * 1024;
    function fill(idle) {
      const list = getRows(), stop = performance.now() + 1.5;
      while (i < list.length && budget > 0) {
        if (idle.timeRemaining() < 1 || performance.now() >= stop) return requestIdleCallback(fill);
        const item = list[i++];
        if ((item.content?.length || 0) + (item.note?.length || 0) > 65536) continue;
        for (const value of read(item).values) budget -= value.length;
      }
    }
    requestIdleCallback(fill);
  };
  return forQuery;
}

function prefixPositions(values, prefix) {
  const hits = [];
  for (const text of values) {
    for (let i = text.indexOf(prefix); i >= 0; i = text.indexOf(prefix, i + 1)) {
      if (hits.length === 16) return null;
      hits.push([text, i]);
    }
  }
  return hits;
}

// Each surface holds just the last result. Narrowing within the same folder
// preserves its order. Backspace, a folder change or a new feed starts afresh.
function filterLibraryRows(prior, source, scope, value, search, accepts, compare) {
  const query = String(value || '').trim().toLowerCase();
  const same = prior?.source === source && prior.scope === scope;
  if (same && query === prior.query) return prior;
  const narrow = same && query.startsWith(prior.query);
  const match = search(query);
  const items = (narrow ? prior.items : source).filter(row => (narrow || accepts(row)) && match(row));
  if (compare && !narrow) items.sort(compare);
  return { source, scope, query, items };
}
