const { execFile } = require('node:child_process');
const path = require('node:path');

const bundle = path.dirname(__dirname);
const helperPath = path.basename(bundle) === 'app.asar'
  ? path.join(path.dirname(bundle), 'native', 'xuannian-file-clipboard')
  : path.join(bundle, 'build', 'mac-native', 'xuannian-file-clipboard');

function writeMacFilesToClipboard(files, text = '') {
  return new Promise(resolve => {
    const child = execFile(helperPath, [], { timeout: 10000, maxBuffer: 4096 }, error => resolve(!error));
    child?.stdin?.on('error', () => resolve(false));
    child?.stdin?.end(JSON.stringify({ files, text }), 'utf8');
  });
}

function parseFileSnapshot(raw) {
  try {
    const { files, text, sequence } = JSON.parse(raw);
    if (!Array.isArray(files) || !files.length || !files.every(file => typeof file === 'string' && path.posix.isAbsolute(file))) return null;
    return { type: 'files', files, text: typeof text === 'string' ? text : '', action: 'copy',
      sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0 };
  } catch { return null; }
}

function readMacFilesFromClipboard() {
  return new Promise(resolve => {
    execFile(helperPath, ['--read'], { timeout: 3000, maxBuffer: 6 * 1024 * 1024 },
      (error, stdout) => resolve(error ? null : parseFileSnapshot(stdout)));
  });
}

module.exports = { writeMacFilesToClipboard, readMacFilesFromClipboard, parseFileSnapshot };
