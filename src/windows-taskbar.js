'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ICON_FILE = 'xuannian-taskbar-v3.ico';

// Explorer cannot follow Electron's virtual app.asar paths. Portable launchers
// also delete the temporary resources directory when they exit.
function windowsTaskbarIcon({ nativeImage, source, resources, userData, executable, portable }) {
  const original = path.join(source, 'xuannian-logo.ico');
  const installed = path.join(resources, 'icons', ICON_FILE);
  const load = file => {
    try {
      if (!fs.existsSync(file)) return null;
      const icon = nativeImage.createFromPath(file);
      return icon.isEmpty() ? null : icon;
    } catch { return null; }
  };
  const external = load(installed);
  if (external && !portable) return { image: external, resource: installed };
  const ico = load(original);
  if (ico && !portable && !source.includes('app.asar' + path.sep)) {
    return { image: ico, resource: original };
  }
  if (ico || external) {
    try {
      const directory = path.join(userData, 'native');
      const stable = path.join(directory, ICON_FILE);
      const bytes = fs.readFileSync(ico ? original : installed);
      fs.mkdirSync(directory, { recursive: true });
      if (!fs.existsSync(stable) || !fs.readFileSync(stable).equals(bytes)) {
        const tmp = stable + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, bytes);
        fs.renameSync(tmp, stable);
      }
      const cached = load(stable);
      if (cached) return { image: cached, resource: stable };
    } catch { /* Read-only profiles can still use the launcher icon. */ }
  }
  return { image: ico || external || load(path.join(source, 'xuannian-logo-256.png')) || undefined,
    resource: executable };
}

// Only update our own existing installer shortcuts. Leave pins, custom icons,
// launch commands, missing shortcuts and other installations alone.
function refreshInstalledIcons({ shell, links, executable, appId, resource }) {
  const same = (left, right) => !!left && path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
  if (!resource || same(resource, executable) || !fs.existsSync(resource)) return;
  const previous = path.join(path.dirname(resource), 'xuannian-taskbar-v2.ico');
  for (const link of links) {
    try {
      if (!fs.existsSync(link)) continue;
      const details = shell.readShortcutLink(link);
      if (details.appUserModelId !== appId || !same(details.target, executable)) continue;
      if (same(details.icon, resource) && !details.iconIndex) continue;
      if (details.icon && !same(details.icon, executable) && !same(details.icon, previous) && fs.existsSync(details.icon)) continue;
      shell.writeShortcutLink(link, 'update', { icon: resource, iconIndex: 0 });
    } catch { /* Shortcut updates are optional, including for machine-wide installs. */ }
  }
}

module.exports = { windowsTaskbarIcon, refreshInstalledIcons, ICON_FILE };
