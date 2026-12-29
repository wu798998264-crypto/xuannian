'use strict';

const path = require('node:path');
const { runtimeLog } = require('./platform');

if (process.platform === 'darwin') {
  const bundle = path.resolve(__dirname, '../..');
  const binary = path.basename(bundle) === 'app.asar'
    ? path.join(path.dirname(bundle), 'native', 'xuannian-shortcut-check.node')
    : path.join(bundle, 'build', 'mac-native', 'xuannian-shortcut-check.node');
  try { module.exports = require(binary); }
  catch (error) { runtimeLog('Mac desktop integration unavailable: ' + error.message); }
}
