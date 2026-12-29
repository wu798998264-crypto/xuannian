'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
function read(file) {
  return fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
}
function mainSources() {
  const files = fs.readdirSync(path.join(root, 'src/main')).filter(file => file.endsWith('.js'));
  return [read('src/main.js'), ...files.map(file => read('src/main/' + file))].join('\n');
}

// Only include files the page actually loads. A stale orphan must not satisfy a regression check.
function pageSources(file) {
  const html = read(file);
  const files = [...html.matchAll(/<(?:script src|link rel="stylesheet" href)="(src\/[^"]+)"[^>]*>/g)];
  return [html, ...files.map(([, asset]) => read(asset))].join('\n');
}

module.exports = { mainSources, pageSources };
