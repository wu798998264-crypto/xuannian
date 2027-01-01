'use strict';

// npx electron scripts/create-windows-tray.cjs          -> Windows resources + UI
// npx electron scripts/create-windows-tray.cjs --mac    -> native macOS iconset
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const master = compact => fs.readFileSync(path.join(root,'build/icons',
  compact ? 'xuannian-compact.svg' : 'xuannian.svg'), 'utf8');
const large = master(false), small = master(true);
const sizes = [16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, 96, 128, 256];

const isCompact = (size, tray) => size <= (tray ? 48 : 32);
function artwork(size, pixels = size, tray = false) {
  const svg = isCompact(size, tray) ? small : large;
  return svg.replace(/width="\d+" height="\d+"/, 'width="' + pixels + '" height="' + pixels + '"');
}

// Rasterize each size directly from curves. Windows reads the corresponding
// ICO frame at the monitor DPI, including 20px and 28px at 125% and 175%.
async function render(svg, size, compact) {
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  if (!compact) {
    context.drawImage(image, 0, 0, size, size);
  } else {
    // Drawing SVG directly to a small canvas skips its intrinsic resolution.
    // Rasterize at 8x for stable coverage at every point and curve.
    const work = document.createElement('canvas');
    const scale = 8;
    const width = work.width = work.height = size * scale;
    const paint = work.getContext('2d', { willReadFrequently:true });
    paint.drawImage(image, 0, 0, width, width);
    context.drawImage(work, 0, 0, size, size);
    // At 16px some stems are less than one pixel. Specify their coverage
    // explicitly to preserve both the white strokes and the dark inner gap.
    const hint = [
      '................',
      '.......**.......',
      '.......@@.......',
      '......+@@#@#*...',
      '.....*@#*#@@@*..',
      '....*@#..@#..+..',
      '...*@#.++.@#....',
      '.*@@#.+@@+.#@@*.',
      '.*@@#.+@@+.#@@*.',
      '..#@@#.++.@#....',
      '..@@#.#..#*.....',
      '..@@..*##*......',
      '..#@*..@@.......',
      '...@@..@@.......',
      '....**.**.......',
      '................',
    ];
    const raster = context.getImageData(0, 0, size, size);
    const bytes = raster.data;
    const levels = { '.':0, '+':.23, '*':.63, '#':.9, '@':1 };
    const contrast = size <= 20 ? 1.48 : size <= 24 ? 1.38 : size <= 32 ? 1.25 : 1.13;
    const enlarged = paint.getImageData(0, 0, width, width).data;
    for (let i = 0; i < size * size; i++) {
      const pos = i * 4;
      const x = i % size, y = Math.floor(i / size);
      if (bytes[pos + 3] < 255 || x === 0 || y === 0 || x === size - 1 || y === size - 1) continue;
      let sum = 0;
      for (let sy = 0; sy < scale; sy++) {
        const row = ((scale * y + sy) * width + scale * x) * 4;
        for (let sx = 0; sx < scale; sx++) sum += enlarged[row + sx * 4];
      }
      const coverage = size === 16 ? levels[hint[y][x]]
        : Math.max(0, Math.min(1, .5 + (sum / (scale * scale) - 137.5) * contrast / 235));
      for (const [channel, base] of [20,21,23].entries()) bytes[pos + channel] = base + (255 - base) * coverage;
    }
    context.putImageData(raster, 0, 0);
  }
  return canvas.toDataURL().split(',')[1];
}

function ico(frames) {
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [i, size] of sizes.entries()) {
    const pos = 6 + 16 * i;
    header[pos] = header[pos + 1] = size & 255;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(frames[i].length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += frames[i].length;
  }
  return Buffer.concat([header, ...frames]);
}

async function makeIcons() {
  const { app, BrowserWindow } = require('electron');
  const os = require('node:os');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-icon-build-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: {
    sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false,
  } });
  await win.loadURL('about:blank');
  const cache = new Map();
  async function png(size, tray = false) {
    const svg = artwork(size, Math.min(size * 8, 2048), tray);
    const key = size + svg;
    if (!cache.has(key)) {
      const args = [svg, size, isCompact(size, tray)].map(value => JSON.stringify(value));
      const encoded = await win.webContents.executeJavaScript('(' + render + ')(' + args.join(',') + ')');
      cache.set(key, Buffer.from(encoded, 'base64'));
    }
    return cache.get(key);
  }
  if (process.argv.includes('--mac')) {
    const dir = path.join(root, 'build/mac/icon.iconset');
    fs.mkdirSync(dir, { recursive:true });
    for (const size of [16, 32, 128, 256, 512]) {
      const name = path.join(dir, 'icon_' + size + 'x' + size);
      fs.writeFileSync(name + '.png', await png(size));
      fs.writeFileSync(name + '@2x.png', await png(size * 2));
    }
    console.log('MAC_ICONSET_OK 16-1024px');
  } else {
    for (const tray of [false, true]) {
      const frames = [];
      for (const size of sizes) frames.push(await png(size, tray));
      const name = tray ? 'xuannian-tray-win.ico' : 'xuannian-logo.ico';
      fs.writeFileSync(path.join(root, 'src', name), ico(frames));
      console.log('WINDOWS_ICON_OK',name,sizes.join(','));
    }
    fs.writeFileSync(path.join(root, 'src/xuannian-logo-256.png'), await png(256));
  }
  win.destroy();
}

if (process.type === 'browser' && path.resolve(process.argv[1] || '') === __filename) {
  const { app } = require('electron');
  makeIcons().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
module.exports = artwork;
