const assert = require('node:assert/strict');
const mac = require('../src/mac-hotkeys');
const { createMacShortcutRegistry } = require('../src/mac-shortcut-registry');

const old = { quickMenuHotkey: 'Ctrl+Alt+X', screenshotHotkey: 'Ctrl+Alt+D',
  quickStickyHotkey: 'Ctrl+Alt+S', fileSearchHotkey: 'Ctrl+Alt+A' };
const defaults = mac.migrate(old);
assert.deepEqual(defaults, { ...mac.defaults, macHotkeysVersion: 1 });
assert.equal(mac.migrate({ quickMenuHotkey: 'Ctrl+Shift+J' }).quickMenuHotkey, 'Meta+Shift+J');
assert.equal(mac.migrate({ screenshotHotkey: 'Ctrl+Alt+A' }).screenshotHotkey, 'Ctrl+Alt+D');
assert.equal(mac.migrate({ ...defaults, quickMenuHotkey: 'Shift+X' }).quickMenuHotkey, 'Shift+X');
assert.equal(mac.migrate({ ...defaults, quickStickyHotkey: 'Ctrl+Alt+B' }).quickStickyHotkey, 'Ctrl+Alt+B');
assert.deepEqual(mac.migrate(defaults), defaults);
assert.equal(mac.normalize('Option+Cmd+Ctrl+K'), 'Ctrl+Meta+Alt+K');
assert.equal(mac.normalize('commandorcontrol+Option+Spacebar'), 'Meta+Alt+Space');
assert.equal(mac.accelerator('Meta+Alt+K'), 'Command+Alt+K');
assert.equal(mac.accelerator('Ctrl+Alt+K'), 'Control+Alt+K');
assert.equal(mac.display('Ctrl+Meta+Alt+K'), 'Control+Command+Option+K');
assert.equal(mac.eventName({ key: '˚', code: 'KeyK', altKey: true, metaKey: true }), 'Meta+Alt+K');
assert.equal(mac.eventName({ key: 'Dead', code: 'KeyE', altKey: true, ctrlKey: true }), 'Ctrl+Alt+E');
assert.equal(mac.eventName({ key: '¡', code: 'Digit1', altKey: true }), 'Alt+1');
assert.equal(mac.eventName({ key: '+', code: 'Equal', shiftKey: true }), 'Shift+=');
assert.equal(mac.eventName({ key: ' ', code: 'Space', ctrlKey: true }), 'Ctrl+Space');
assert.equal(mac.eventName({ key: 'ArrowLeft', metaKey: true }), 'Meta+Left');
for (const event of [{ key:'Meta',metaKey:true },{key:'Dead'},{key:'Process',code:'KeyA'},{key:'a',code:'KeyA',isComposing:true}]) {
  assert.equal(mac.eventName(event), '');
}
for (const value of ['Ctrl+Alt+D','Ctrl+Meta+K','Alt+Shift+1','Command+F6','Shift+X']) assert.equal(mac.error(value),'');
for (const value of ['Alt+Ctrl','X','Meta+Alt+D','Ctrl+MouseLeft','Cmd+Q','Ctrl+Wheel','Ctrl+K+X']) assert(mac.error(value));

const registered = new Map();
const unavailable = new Set(['Control+Alt+D', 'Command+Alt+P']);
const dispatched = [];
const registry = createMacShortcutRegistry({
  register(name, callback) {
    if (name === 'Control+Alt+F9') throw Error('native error');
    assert(!registered.has(name), 'registered a duplicate without reusing its routing');
    if (unavailable.has(name)) return false;
    registered.set(name, callback);
    return true;
  },
  unregister(name) { assert(registered.delete(name)); },
}, Object.fromEntries(Object.keys(mac.labels).map(key => [key, () => dispatched.push(key)])));
registry.stage(defaults).commit();
assert.deepEqual(Object.keys(registry.issues()), ['screenshotHotkey']);
assert.equal(registered.size, 3);
const changed = { ...defaults, quickMenuHotkey: 'Ctrl+Alt+K' };
let transaction = registry.stage(changed, defaults);
assert(transaction.ok);
assert(registered.has('Command+Alt+X'), 'old binding must stay active until persistence succeeds');
registered.get('Command+Alt+X')();
assert.equal(dispatched.pop(), 'quickMenuHotkey');
transaction.commit();
assert(!registered.has('Command+Alt+X'));
assert(registered.has('Control+Alt+K'));
const before = new Map(registered);
for (const value of ['Meta+Alt+P','Ctrl+Alt+F9','Cmd+Option+A','Ctrl+MouseLeft']) {
  transaction = registry.stage({ ...changed, quickMenuHotkey:'Ctrl+Alt+J', quickStickyHotkey:value },changed);
  assert(!transaction.ok && transaction.reason.includes('快捷新建便签'), value);
  assert.deepEqual(registered,before);
}
registry.stage({ ...changed, quickMenuHotkey:'Meta+Shift+N' }, changed).rollback();
assert.deepEqual(registered,before);
const swapped = { ...changed, quickMenuHotkey:changed.fileSearchHotkey, fileSearchHotkey:changed.quickMenuHotkey };
unavailable.clear();
registry.stage(swapped,changed).commit();
assert.deepEqual(registry.issues(),{});
assert.equal(registered.size,4);
registered.get('Control+Alt+K')();
registered.get('Command+Alt+A')();
assert.deepEqual(dispatched,['fileSearchHotkey','quickMenuHotkey']);
console.log('Mac shortcut migration, keyboard mapping, conflict isolation, rollback and swaps passed.');
