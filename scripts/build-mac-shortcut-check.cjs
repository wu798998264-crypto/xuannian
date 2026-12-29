const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function buildMacShortcutCheck() {
  if (process.platform !== 'darwin') return;
  const arch = { arm64: 'arm64', x64: 'x86_64' }[process.arch];
  if (!arch) throw Error('Unsupported Mac architecture');
  const root = path.resolve(__dirname, '..');
  const output = path.join(root,'build/mac-native/xuannian-shortcut-check.node');
  const headers = path.resolve(path.dirname(process.execPath),'..','include','node');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  execFileSync('/usr/bin/xcrun',['clang','-fobjc-arc','-O2','-arch',arch,'-mmacosx-version-min=12.0',
    '-bundle','-undefined','dynamic_lookup','-framework','AppKit','-framework','Carbon','-framework','ApplicationServices',
    '-I',headers,path.join(root,'src/native/mac-shortcut-check.m'),'-o',output],{stdio:'inherit'});
  execFileSync('/usr/bin/lipo',[output,'-verify_arch',arch],{stdio:'inherit'});
  execFileSync('/usr/bin/codesign',['--force','--sign','-',output],{stdio:'inherit'});
  console.log('Built native Mac shortcut availability check for '+arch);
}
if (require.main === module) buildMacShortcutCheck();
module.exports = buildMacShortcutCheck;
