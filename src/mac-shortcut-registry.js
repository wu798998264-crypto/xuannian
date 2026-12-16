const shortcuts = require('./mac-hotkeys');

// Stage only new accelerators. Keep the previous callbacks live until the
// settings write succeeds, including when two actions swap their shortcuts.
function createMacShortcutRegistry(globalShortcut, actions, available = () => true) {
  let routes = new Map();
  let problems = {};
  function stage(settings, previous = null) {
    const pending = new Map();
    const added = [];
    const issues = {};
    const rollback = () => {
      for (const accelerator of added) globalShortcut.unregister(accelerator);
    };
    const keys = Object.keys(shortcuts.labels);
    // An unchanged binding wins over a new duplicate even when it appears last.
    const changed = key => previous && shortcuts.normalize(settings[key]) !== shortcuts.normalize(previous[key]);
    keys.sort((a, b) => Number(!!changed(a)) - Number(!!changed(b)));
    for (const key of keys) {
      const value = settings[key];
      const accelerator = shortcuts.accelerator(value);
      const label = shortcuts.labels[key];
      let error = shortcuts.error(value);
      if (!error && pending.has(accelerator)) {
        error = '与' + shortcuts.labels[pending.get(accelerator)] + '的快捷键重复，请换一个组合。';
      }
      if (!error && !routes.has(accelerator)) {
        let ok = false;
        try {
          ok = available(accelerator) && globalShortcut.register(accelerator, () => {
            const action = routes.get(accelerator);
            if (action) actions[action]();
          });
        } catch {
          error = '此组合无法在 Mac 上注册，请换一个组合。';
        }
        if (ok) added.push(accelerator);
        else if (!error) error = '已被系统或其他应用占用，请换一个组合。';
      }
      if (error) {
        issues[key] = label + '快捷键（' + shortcuts.display(value) + '）' + error;
        if (changed(key)) {
          rollback();
          return { ok: false, reason: issues[key] };
        }
      } else {
        pending.set(accelerator, key);
      }
    }
    return {
      ok: true,
      rollback,
      commit() {
        const previousRoutes = routes;
        routes = pending;
        problems = issues;
        for (const accelerator of previousRoutes.keys()) {
          if (!routes.has(accelerator)) globalShortcut.unregister(accelerator);
        }
      },
    };
  }
  return { stage, issues: () => ({ ...problems }) };
}

module.exports = { createMacShortcutRegistry };
