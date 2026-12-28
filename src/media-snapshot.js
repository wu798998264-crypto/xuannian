'use strict';

// Rechecking files is required even if the renderer has a recent view.
// Avoid crossing both IPC and the context bridge with the same large result.
function sameItems(previous, next) {
  return previous === next || (previous?.length === next.length && next.every((item, i) => {
    const row = previous[i];
    return row.path === item.path && row.taskId === item.taskId && row.kind === item.kind
      && row.modifiedAt === item.modifiedAt && row.size === item.size && row.name === item.name
      && row.location === item.location && row.collection === item.collection && row.favorite === item.favorite
      && row.lyrics === item.lyrics && row.directory === item.directory;
  }));
}

function createMediaSnapshot() {
  let previous;
  let revision = 0;
  return (items, verified, knownRevision) => {
    const same = previous && sameItems(previous.items, items)
      && previous.ids.length === verified.length && verified.every((item, i) => item.taskId === previous.ids[i]);
    if (!same) {
      revision++;
      previous = { items, ids: verified.map(item => item.taskId) };
    } else {
      previous.items = items;
      if (knownRevision === revision) return { revision, unchanged: true };
    }
    return { revision, items, availableTaskIds: previous.ids };
  };
}

module.exports = { createMediaSnapshot };
