'use strict';

const edges = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const valid = p => Number.isFinite(p?.x) && Number.isFinite(p?.y)
  && Math.abs(p.x) < 0x10000000 && Math.abs(p.y) < 0x10000000;

function resizeBounds({ bounds, cursor, edge }, point, minWidth, minHeight) {
  const next = { ...bounds };
  const dx = Math.round(point.x - cursor.x), dy = Math.round(point.y - cursor.y);
  if (edge.includes('w')) {
    next.width = Math.max(minWidth, bounds.width - dx);
    next.x += bounds.width - next.width;
  } else if (edge.includes('e')) next.width = Math.max(minWidth, bounds.width + dx);
  if (edge.includes('n')) {
    next.height = Math.max(minHeight, bounds.height - dy);
    next.y += bounds.height - next.height;
  } else if (edge.includes('s')) next.height = Math.max(minHeight, bounds.height + dy);
  return next;
}

// One gesture per renderer. Late messages cannot end a different gesture or
// move a reopened window. Keep no per-frame timer or reference to dead windows.
function windowGestures(resolve, { move, resize, prepare, allowed } = {}) {
  const sessions = new WeakMap();
  function watch(win) {
    const sender = win.webContents;
    const cancel = () => sessions.delete(sender);
    win.on('hide', cancel);
    win.on('minimize', cancel);
    sender.on('render-process-gone', cancel);
    sender.on('did-start-loading', cancel);
  }
  function owner(sender, edge) {
    const win = resolve(sender);
    if (!win || win.isDestroyed() || sender !== win.webContents || !win.isVisible()) return null;
    return !allowed || allowed(win, edge) ? win : null;
  }
  function begin({ sender }, point, edge) {
    if (!valid(point) || (edge && (!resize || !edges.has(edge)))) return false;
    const win = owner(sender, edge);
    if (!win) return false;
    const bounds = win.getBounds();
    sessions.set(sender, { cursor: point, bounds, edge, ...prepare?.(win, bounds, edge) });
    return true;
  }
  function update({ sender }, point, resizing) {
    const session = sessions.get(sender);
    if (!session || !!session.edge !== resizing || !valid(point)) return;
    const win = owner(sender, session.edge);
    if (!win) return void sessions.delete(sender);
    if (resizing) return win.setBounds(resize(session, point), false);
    const x = session.bounds.x + Math.round(point.x - session.cursor.x);
    const y = session.bounds.y + Math.round(point.y - session.cursor.y);
    if (move) move(win, { ...session.bounds, x, y }, point);
    else win.setPosition(x, y, false);
  }
  return {
    watch,
    moveStart: (event, point) => begin(event, point),
    resizeStart: (event, edge, point) => edges.has(edge) && begin(event, point, edge),
    moveMove: (event, point) => update(event, point, false),
    resizeMove: (event, point) => update(event, point, true),
    moveEnd: ({ sender }) => { if (!sessions.get(sender)?.edge) sessions.delete(sender); },
    resizeEnd: ({ sender }) => { if (sessions.get(sender)?.edge) sessions.delete(sender); },
  };
}
module.exports = { windowGestures, resizeBounds };
