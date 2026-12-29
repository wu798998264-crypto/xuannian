'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// Exercise the production module with small OS doubles, without mutating the
// Node module cache or requiring a real clipboard, profile or shortcut registry.
module.exports = function loadService(name, replacements = {}, globals = {}) {
  const filename = require.resolve('../src/main/' + name);
  const local = createRequire(filename);
  const load = id => Object.hasOwn(replacements, id) ? replacements[id] : local(id);
  const target = { exports: {} };
  const init = vm.compileFunction(fs.readFileSync(filename, 'utf8'),
    ['module', 'exports', 'require', '__dirname', '__filename'], { filename, contextExtensions: [globals] });
  init(target, target.exports, load, path.dirname(filename), filename);
  return target.exports;
};
