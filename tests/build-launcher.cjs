'use strict';

// Exercise the actual build launcher without compiling, shipping or writing to node_modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const filename = require.resolve('../scripts/build.js');
const source = fs.readFileSync(filename, 'utf8');
const local = createRequire(filename);
const cli = local.resolve('electron-builder/cli.js');
const stock = 'Function .onInit\r\n  SetSilent silent\r\nFunctionEnd\r\n';
const output = path.resolve('temporary build & staging (中文)');
for (const exit of [0, 23, 'ENOENT']) {
  let template = stock, launches = 0;
  const child = {
    spawnSync(command, args, options) {
      assert.equal(command, process.execPath);
      assert.equal(options.shell, undefined);
      if (++launches === 1) {
        assert.equal(path.basename(args[0]), 'prepare-media-resources.cjs');
        return { status: 0 };
      }
      assert.equal(args[0], cli);
      assert.deepEqual(Array.from(args.slice(1, 5)), ['--win', 'portable', '--publish', 'never']);
      assert.equal(args.at(-1), '--config.directories.output=' + output);
      assert.equal(template.match(/XuanNian2PortableLauncher/g)?.length, 1);
      return typeof exit === 'number' ? { status: exit } : { error: Error(exit) };
    },
  };
  const fakeFS = {
    existsSync: () => true,
    readFileSync(file) {
      assert.equal(path.basename(file), 'portable.nsi');
      return template;
    },
    writeFileSync(file, data) {
      assert.equal(path.basename(file), 'portable.nsi');
      template = data;
    },
  };
  const load = id => id === 'fs' ? fakeFS : id === 'child_process' ? child : local(id);
  load.resolve = local.resolve;
  const launch = () => vm.runInNewContext(source, {
    __dirname: path.dirname(filename), require: load,
    process: { argv: [process.execPath, filename, 'portable'], execPath: process.execPath,
      env: { XUANNIAN_SKIP_HELPER_BUILD: '1', XUANNIAN_BUILD_OUTPUT: output } },
  }, { filename });
  if (exit) assert.throws(launch, new RegExp(String(exit)));
  else launch();
  assert.equal(launches, 2);
  assert.equal(template, stock);
}
console.log('Builder arguments and portable template restoration verified.');
