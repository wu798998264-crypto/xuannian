'use strict';

// Keep classic scripts separate in development. For distribution, assemble one
// local deferred script per page in its declared order, without minification.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function compilePages() {
  const files = new Map(), included = new Set();
  for (const name of ['index', 'quick', 'sticky']) {
    const file = name + '.html', script = name + '.scripts.js';
    const inputs = [];
    const page = read(file).replace(/<script src="(src\/[\w/-]+\.js)"><\/script>/g, (_, source) => {
      inputs.push(source);
      included.add(source);
      return '';
    });
    assert(inputs.includes('src/ui/' + name + '/boot.js') && new Set(inputs).size === inputs.length, file);
    assert(!/<script\b[^>]*\bsrc\s*=/i.test(page), 'Unsupported script tag in ' + file);
    assert(page.includes('</head>'), file);
    const code = inputs.map(source => '// ' + source + '\n' + read(source)).join('\n;\n');
    new vm.Script(code, { filename: script });
    files.set(script, code);
    files.set(file, page.replace('</head>', '<script src="' + script + '" defer></script></head>'));
  }
  // The app archive excludes the individual renderer scripts. A forgotten
  // include must break the build, instead of silently shipping an incomplete UI.
  for (const name of fs.readdirSync(path.join(root, 'src/ui'), { recursive:true })) {
    if (name.endsWith('.js')) assert(included.has('src/ui/' + name.split(path.sep).join('/')), 'Unused UI script ' + name);
  }
  return { files, included };
}

function beforePack() {
  const { files } = compilePages();
  const dir = path.join(root, 'build', 'renderers');
  fs.mkdirSync(dir, { recursive:true });
  for (const [name, data] of files) fs.writeFileSync(path.join(dir, name), data);
}

module.exports = beforePack;
module.exports.compilePages = compilePages;
if (require.main === module) beforePack();
