'use strict';

const assert = require('node:assert/strict');
const { screen } = require('electron');

module.exports = async function checkGeometry({ main, quick, show, hide, showDraft, find, until, pause }) {
  const call = (win, method, ...args) => win.webContents.executeJavaScript(
    'window.nativeAPI[' + JSON.stringify(method) + '](...' + JSON.stringify(args) + ')');
  const start = { x: 320, y: 240 };
  const next = { x: 344, y: 264 };
  const center = win => {
    const area = screen.getPrimaryDisplay().workArea;
    const size = win.getBounds();
    win.setPosition(Math.round(area.x + (area.width - size.width) / 2), Math.round(area.y + (area.height - size.height) / 2));
    return win.getBounds();
  };
  async function move(win, kind) {
    const before = center(win);
    assert(await call(win, 'begin' + kind + 'Move', start), kind + ' start');
    await call(win, 'update' + kind + 'Move', next);
    await call(win, 'end' + kind + 'Move');
    await until(() => Math.abs(win.getBounds().x - before.x - 24) <= 1, kind + ' x');
    const saved = win.getBounds();
    assert(Math.abs(saved.y - before.y - 24) <= 1, kind + ' y ' + JSON.stringify({ before, saved }));
    await call(win, 'update' + kind + 'Move', start);
    await pause(35);
    assert.deepEqual(win.getBounds(), saved);
  }

  main.showInactive();
  assert.equal(await call(main, 'beginStickyMove', start), false);
  assert.equal(await call(main, 'beginWindowResize', 'xx', start), false);
  assert.equal(await call(main, 'beginWindowMove', {x: 1e30, y: 1}), false);
  await move(main, 'Window');
  const original = main.getBounds();
  assert(await call(main, 'beginWindowMove', start));
  assert(await call(main, 'beginWindowResize', 'se', start));
  await call(main, 'endWindowMove');
  await call(main, 'updateWindowResize', next);
  await call(main, 'endWindowResize');
  await until(() => Math.abs(main.getBounds().width - original.width - 24) <= 1, 'resize');
  assert(Math.abs(main.getBounds().height - original.height - 24) <= 1);
  assert(await call(main, 'beginWindowMove', start));
  main.hide();
  main.showInactive();
  const fresh = main.getBounds();
  await call(main, 'updateWindowMove', next);
  await pause(60);
  assert.deepEqual(main.getBounds(), fresh, 'late update after hide and show');
  main.hide();

  assert.equal(await call(quick, 'beginQuickWindowMove', start), false);
  show();
  await until(() => quick.isVisible(), 'quick shown');
  assert.equal(await call(quick, 'beginWindowMove', start), false);
  await move(quick, 'QuickWindow');
  hide();

  const sticky = await until(() => find('sticky', true), 'draft prepared');
  showDraft();
  await until(() => sticky.isVisible(), 'draft shown');
  await move(sticky, 'Sticky');
  const size = sticky.getBounds();
  assert(await call(sticky, 'beginStickyResize', 'nw', start));
  await call(sticky, 'updateStickyResize', next);
  await call(sticky, 'endStickyResize');
  await until(() => Math.abs(sticky.getBounds().width - size.width + 24) <= 1, 'sticky left edge');
  const final = sticky.getBounds();
  assert(Math.abs(final.x + final.width - size.x - size.width) <= 1);
  assert(Math.abs(final.y + final.height - size.y - size.height) <= 1);

  // Inject a work area to the left of the primary display. Observe requested
  // bounds without moving the real test window off the attached monitor.
  const locate = screen.getDisplayNearestPoint;
  const setBounds = sticky.setBounds;
  const second = { x: -1920, y: 0, width: 1920, height: 1040 };
  let requested;
  try {
    screen.getDisplayNearestPoint = point => point.x < 0 ? { workArea: second } : locate.call(screen, point);
    sticky.setBounds = bounds => { requested = bounds; };
    assert(await call(sticky, 'beginStickyMove', { x: final.x + 30, y: final.y + 30 }));
    await call(sticky, 'updateStickyMove', { x: -1000, y: 100 });
    await call(sticky, 'endStickyMove');
    await until(() => requested, 'secondary work area');
    assert.equal(requested.x, -1030);
    assert.equal(requested.y, 70);
  } finally {
    screen.getDisplayNearestPoint = locate;
    sticky.setBounds = setBounds;
  }
  console.log('WINDOW_OWNERS_OK real IPC move and resize, hidden window cancellation, foreign sender rejection, negative simulated second display');
};
