(function expose(root, create) {
  const api = create();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.XuanNianMacHotkeys = api;
})(globalThis, function createMacHotkeys() {
  const defaults = {
    quickMenuHotkey: 'Meta+Alt+X',
    screenshotHotkey: 'Ctrl+Alt+D',
    quickStickyHotkey: 'Meta+Alt+S',
    fileSearchHotkey: 'Meta+Alt+A',
  };
  const labels = {
    quickMenuHotkey: '快捷窗口', screenshotHotkey: '截图',
    quickStickyHotkey: '快捷新建便签', fileSearchHotkey: '全盘查找',
  };
  const modifiers = ['Ctrl', 'Meta', 'Alt', 'Shift'];
  const aliases = {
    ctrl: 'Ctrl', control: 'Ctrl', '⌃': 'Ctrl',
    meta: 'Meta', command: 'Meta', cmd: 'Meta', win: 'Meta', super: 'Meta',
    cmdorctrl: 'Meta', commandorcontrol: 'Meta', '⌘': 'Meta',
    alt: 'Alt', option: 'Alt', '⌥': 'Alt', shift: 'Shift', '⇧': 'Shift',
    arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down',
    return: 'Enter', esc: 'Escape', spacebar: 'Space', '空格': 'Space',
    mousewheel: 'Wheel', '滚轮': 'Wheel',
  };
  const punctuation = {
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '\x60',
  };
  const namedKeys = [
    'Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Enter', 'Escape',
    'Up', 'Down', 'Left', 'Right', 'PageUp', 'PageDown', 'Home', 'End', 'Plus', 'Wheel',
  ];
  for (const name of namedKeys) aliases[name.toLowerCase()] = name;
  const displayNames = { Ctrl: 'Control', Meta: 'Command', Alt: 'Option' };

  function normalize(value) {
    const mods = new Set();
    const keys = [];
    for (const part of String(value || '').split('+').map(x => x.trim()).filter(Boolean)) {
      const low = part.toLowerCase();
      const name = Object.hasOwn(aliases, low) ? aliases[low]
        : part.length === 1 || /^f\d+$/i.test(part) ? part.toUpperCase() : part;
      if (modifiers.includes(name)) mods.add(name);
      else keys.push(name);
    }
    return [...modifiers.filter(mod => mods.has(mod)), ...keys].join('+');
  }

  function display(value) {
    return normalize(value).split('+').map(part => Object.hasOwn(displayNames, part) ? displayNames[part] : part).join('+');
  }

  function eventName(event) {
    const { code = '', key = '' } = event;
    if (event.isComposing || ['Control', 'Alt', 'Shift', 'Meta', 'CapsLock', 'Fn', 'Process'].includes(key)) return '';
    // Option can produce a symbol or a dead key. Register the underlying key
    // with Electron, not the text resulting from the keyboard layout.
    const physical = /^Key[A-Z]$/.test(code) ? code.slice(3)
      : /^Digit[0-9]$/.test(code) ? code.slice(5)
      : Object.hasOwn(punctuation, code) ? punctuation[code]
      : code === 'Space' || key === ' ' ? 'Space' : '';
    if (!physical && (!key || ['Dead', 'Unidentified'].includes(key))) return '';
    return normalize([event.ctrlKey && 'Ctrl', event.metaKey && 'Meta', event.altKey && 'Alt',
      event.shiftKey && 'Shift', physical || key].filter(Boolean).join('+'));
  }

  function error(value, local = false) {
    const parts = normalize(value).split('+');
    const key = parts.pop();
    if (!key || modifiers.includes(key)) return '请按下完整的快捷键组合。';
    if (!local && !parts.length) return '请同时按住 Command、Control、Option 或 Shift 中的至少一个。';
    if (!parts.every(part => modifiers.includes(part)) ||
        !(/^[A-Z0-9]$|^F(?:[1-9]|1\d|2[0-4])$/.test(key) ||
          namedKeys.includes(key) || Object.values(punctuation).includes(key)) ||
        (!local && key === 'Wheel')) return '此组合无法在 Mac 上使用，请换一个键盘组合。';
    if (!local && normalize(value) === 'Meta+Alt+D') return 'Command+Option+D 是系统的程序坞快捷键，请换一个组合。';
    if (!local && ['Meta+C', 'Meta+V', 'Meta+X', 'Meta+A', 'Meta+Q', 'Meta+W', 'Meta+Tab', 'Meta+Space'].includes(normalize(value))) {
      return display(value) + ' 与常用 Mac 快捷键冲突，请换一个组合。';
    }
    return '';
  }

  function accelerator(value) {
    return display(value).replace(/\bOption\b/g, 'Alt');
  }

  function migrate(settings = {}) {
    const next = { ...settings };
    for (const [key, fallback] of Object.entries(defaults)) {
      let value = normalize(settings[key]);
      if (value && !settings.macHotkeysVersion) {
        // On previous releases Ctrl registered as CommandOrControl. Keep the
        // actual working combination, except for the Dock shortcut.
        if (key === 'screenshotHotkey' && (value === 'Ctrl+Alt+D' ||
            (value === 'Ctrl+Alt+A' && !settings.fileSearchHotkey))) value = fallback;
        else if (!value.includes('Meta+')) value = value.replace(/^Ctrl\+/, 'Meta+');
      }
      next[key] = value || fallback;
    }
    next.macHotkeysVersion = 1;
    return next;
  }

  return { defaults, labels, normalize, display, eventName, error, accelerator, migrate };
});
