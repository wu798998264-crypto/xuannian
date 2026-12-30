'use strict';

// Rebuild the checked-in Windows notification icon with
// npx electron scripts/create-windows-tray.cjs
const fs = require('node:fs');
const path = require('node:path');

// Draw in 32-unit coordinates. The compact master keeps the inner opening
// clear when the orbit and star have only one or two pixels per stroke.
function artwork(size, pixels = size) {
  const compact = size <= 24;
  const orbit = compact
    ? 'M16 .85 Q17.35 5.1 17.94 6.85 C22.38 5.36 26.75 6 29.51 9.68 C25.42 8.23 22.09 9.11 19.79 10.71 C21.29 13.29 25.69 14.18 31.15 16 C20.58 19.32 19.26 20.57 16 31.15 C13.36 22.77 12.75 20.84 9.67 19.56 C7.59 23.37 8.78 27.52 12.78 30.1 C4.79 29.38 1.74 25.61 4.7 17.43 L.85 16 L5.52 14.35 Q8.4 10.15 13.32 7.4 Z'
    : 'M16 1.12 Q17.19 5.58 17.7 7.08 C22.25 5.6 26.62 6.05 29.29 9.52 C25.3 8.03 21.97 8.97 19.24 10.6 C20.49 13.53 24.6 14.15 30.88 16 C20.64 18.97 19 20.57 16 30.88 C13.49 22.14 12.92 20.63 9.66 19.34 C7.28 23.1 8.75 27.68 12.53 29.99 C4.86 29.22 1.88 25.56 4.98 17.17 L1.12 16 L5.39 14.56 Q9.2 9.48 13.75 7.24 Z';
  const cutout = compact
    ? 'M16 7.45 Q18.05 13.95 24.55 16 Q18.05 18.05 16 24.55 Q13.95 18.05 7.45 16 Q13.95 13.95 16 7.45 Z'
    : 'M16 6.45 Q18.11 13.89 25.55 16 Q18.11 18.11 16 25.55 Q13.89 18.11 6.45 16 Q13.89 13.89 16 6.45 Z';
  const diamond = compact ? 'M16 12.53 19.47 16 16 19.47 12.53 16Z' : 'M16 12.65 19.35 16 16 19.35 12.65 16Z';
  const radius = size <= 20 ? 6.5 : 7.5;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="${radius}" fill="#17181a"/>
    <path fill="#fff" fill-rule="evenodd" d="${orbit} ${cutout} ${diamond}"/>
  </svg>`;
}

async function render(svg, size) {
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, size, size);
  // Each 16px stem has a hand-aligned position. Six levels of coverage
  // preserve the space around the diamond at 100% Windows display scale.
  const hinted = [
    '................',
    '.......++.......',
    '.......@@.......',
    '......*@@@@@#...',
    '.....+@##@@@#*..',
    '....#@@..@*.....',
    '...*@@.++.@#....',
    '.*@@#.+@@+.#@@*.',
    '.*@@*.+@@+.#@@*.',
    '..#@@@.++.@#....',
    '..@@*.@..@+.....',
    '..@@..+##+......',
    '..@@*..@@.......',
    '..*@@..@@.......',
    '...-@*.++.......',
    '................',
  ];
  if (size <= 32) {
    const raster = context.getImageData(0, 0, size, size);
    const bytes = raster.data;
    const contrast = size <= 20 ? 1.55 : size <= 24 ? 1.32 : 1.15;
    const levels = { '.': 0, '-': .17, '+': .35, '*': .62, '#': .84, '@': 1 };
    const background = [23, 24, 26];
    for (let i = 0; i < size * size; i++) {
      const pos = i * 4;
      if (bytes[pos + 3] < 255) continue;
      const coverage = size === 16 ? levels[hinted[Math.floor(i / size)][i % size]]
        : Math.max(0, Math.min(1, .5 + (bytes[pos] - 139) * contrast / 232));
      for (const [channel, base] of background.entries()) bytes[pos + channel] = base + (255 - base) * coverage;
    }
    context.putImageData(raster, 0, 0);
  }
  return canvas.toDataURL().split(',')[1];
}

async function makeIcon() {
  const { app, BrowserWindow } = require('electron');
  const os = require('node:os');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-tray-build-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const sizes = [16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, 96, 128, 256];
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  const frames = [header];
  let offset = header.length;
  for (const [i, size] of sizes.entries()) {
    const svg = artwork(size, size * 8);
    const png = Buffer.from(await win.webContents.executeJavaScript(
      '(' + render + ')(' + JSON.stringify(svg) + ',' + size + ')'), 'base64');
    const pos = 6 + 16 * i;
    header[pos] = header[pos + 1] = size & 255;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(png.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    frames.push(png);
    offset += png.length;
  }
  const file = path.resolve(__dirname, '../src/xuannian-tray-win.ico');
  fs.writeFileSync(file, Buffer.concat(frames));
  console.log('Wrote', sizes.length, 'icon sizes to', file);
  win.destroy();
}

if (process.type === 'browser' && path.resolve(process.argv[1] || '') === __filename) {
  const { app } = require('electron');
  makeIcon().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
module.exports = artwork;
