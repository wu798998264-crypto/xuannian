const { execFile } = require('node:child_process');
const path = require('node:path');

const bundle = path.dirname(__dirname);
const helperPath = path.basename(bundle) === 'app.asar'
  ? path.join(path.dirname(bundle), 'native', 'xuannian-file-clipboard')
  : path.join(bundle, 'build', 'mac-native', 'xuannian-file-clipboard');

function writeMacFilesToClipboard(files, text = '') {
  return new Promise((resolve) => {
    const child = execFile(helperPath, [], { timeout: 10000, maxBuffer: 4096 }, (error) => resolve(!error));
    child.stdin.on('error', () => resolve(false));
    child.stdin.end(JSON.stringify({ files, text }), 'utf8');
  });
}

module.exports = { writeMacFilesToClipboard };
