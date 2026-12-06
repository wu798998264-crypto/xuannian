const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function buildMacClipboard() {
  const arch = { arm64: 'arm64', x64: 'x86_64' }[process.arch];
  if (process.platform !== 'darwin' || !arch) throw Error('Build the clipboard helper on a native Mac runner.');
  const root = path.resolve(__dirname, '..');
  const source = path.join(root, 'src/native/mac-file-clipboard.m');
  const output = path.join(root, 'build/mac-native/xuannian-file-clipboard');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temp = fs.mkdtempSync(path.join(path.dirname(output), 'compile-'));
  try {
    const binary = path.join(temp, path.basename(output));
    execFileSync('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-O2', '-arch', arch, '-mmacosx-version-min=12.0',
      '-framework', 'Foundation', '-framework', 'ApplicationServices', source, '-o', binary], { stdio: 'inherit' });
    execFileSync('/usr/bin/lipo', [binary, '-verify_arch', arch], { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', binary], { stdio: 'inherit' });
    fs.renameSync(binary, output);
    console.log(`Built macOS ${arch} clipboard helper.`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module && process.platform === 'darwin') buildMacClipboard();
module.exports = buildMacClipboard;
