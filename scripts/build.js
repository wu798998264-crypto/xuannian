const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const projectDir = path.resolve(__dirname, '..');
const targets = process.argv.slice(2).filter(Boolean);
const requestedTargets = targets.length ? targets : ['portable', 'nsis'];
const builderTargets = requestedTargets.includes('nsis')
  ? [...new Set(['portable', ...requestedTargets])]
  : requestedTargets;
const nativeHelpers = [
  {
    source: path.join(projectDir, 'src', 'native', 'XuanNianMediaMove.cs'),
    output: path.join(projectDir, 'src', 'native', 'XuanNianMediaMove.exe'),
    references: [],
  },
  {
    source: path.join(projectDir, 'src', 'native', 'XuanNianUpgrade.cs'),
    output: path.join(projectDir, 'src', 'native', 'XuanNianUpgrade.exe'),
    references: ['System.Web.Extensions.dll'],
  },
  {
    source: path.join(projectDir, 'src', 'native', 'XuanNianClipboardHelper.cs'),
    output: path.join(projectDir, 'src', 'native', 'XuanNianClipboardHelper.exe'),
    references: ['System.Drawing.dll', 'System.Windows.Forms.dll'],
  },
  {
    source: path.join(projectDir, 'src', 'native', 'XuanNianFileSearchHelper.cs'),
    output: path.join(projectDir, 'src', 'native', 'XuanNianFileSearchHelper.exe'),
    references: ['System.Data.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll'],
  },
  {
    source: path.join(projectDir, 'src', 'native', 'XuanNianSearchSetup.cs'),
    output: path.join(projectDir, 'src', 'native', 'XuanNianSearchSetup.exe'),
    references: [],
    icon: path.join(projectDir, 'src', 'xuannian-logo.ico'),
  },
];
const frameworkRoots = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft Visual Studio', '2022', 'Enterprise', 'MSBuild', 'Current', 'Bin', 'Roslyn', 'csc.exe'),
  path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft Visual Studio', '2022', 'Professional', 'MSBuild', 'Current', 'Bin', 'Roslyn', 'csc.exe'),
  path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft Visual Studio', '2022', 'Community', 'MSBuild', 'Current', 'Bin', 'Roslyn', 'csc.exe'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', '2022', 'BuildTools', 'MSBuild', 'Current', 'Bin', 'Roslyn', 'csc.exe'),
  path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft Visual Studio', '2022', 'BuildTools', 'MSBuild', 'Current', 'Bin', 'Roslyn', 'csc.exe'),
];

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: projectDir,
    stdio: 'inherit',
    windowsHide: true,
  });
  // Allow the surrounding finally to restore the stock portable template.
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(path.basename(command) + ' failed: ' + (result.signal || result.status));
}

const skipHelperBuild = process.env.XUANNIAN_SKIP_HELPER_BUILD === '1';
const missingHelpers = nativeHelpers.filter(({ output }) => !fs.existsSync(output));
run(process.execPath, [path.join(__dirname, 'prepare-media-resources.cjs')]);
if (skipHelperBuild && missingHelpers.length) {
  throw new Error(`Native helper is required but missing: ${missingHelpers.map(({ output }) => output).join(', ')}`);
}

// A git archive can give the previous executable, the new ICO and C# source
// the exact same timestamp. Never ship yesterday's embedded icon for that reason.
const helpersToBuild = skipHelperBuild ? [] : nativeHelpers;

if (helpersToBuild.length) {
  const csc = frameworkRoots.find((file) => fs.existsSync(file));
  if (!csc) {
    throw new Error('Windows C# compiler was not found.');
  }
  for (const helper of helpersToBuild) {
    run(csc, [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      '/platform:anycpu',
      ...helper.references.map((reference) => `/reference:${reference}`),
      ...(helper.icon ? [`/win32icon:${helper.icon}`] : []),
      `/out:${helper.output}`,
      helper.source,
    ]);
  }
}

const portableTemplate = path.join(
  projectDir,
  'node_modules',
  'app-builder-lib',
  'templates',
  'nsis',
  'portable.nsi',
);
const originalTemplate = fs.readFileSync(portableTemplate, 'utf8');
function stripXuanNianPortableMutex(template) {
  return String(template).replace(
    /  System::Call 'kernel32::CreateMutexW\(i 0, i 0, w "Local\\\\*XuanNian2PortableLauncher"\) p\.r1'\r?\n  System::Call 'kernel32::GetLastError\(\) i\.r0'\r?\n  \$\{If\} \$0 = 183\r?\n    Quit\r?\n  \$\{EndIf\}\r?\n/g,
    '',
  );
}
const cleanTemplate = stripXuanNianPortableMutex(originalTemplate);
const mutexBlock = [
  'Function .onInit',
  '  System::Call \'kernel32::CreateMutexW(i 0, i 0, w "Local\\XuanNian2PortableLauncher") p.r1\'',
  '  System::Call \'kernel32::GetLastError() i.r0\'',
  '  ${If} $0 = 183',
  '    Quit',
  '  ${EndIf}',
].join('\n');
const patchedTemplate = cleanTemplate.replace('Function .onInit', mutexBlock);

try {
  if (builderTargets.includes('portable')) {
    if (patchedTemplate === cleanTemplate) throw Error('Portable template has no .onInit entry');
    fs.writeFileSync(portableTemplate, patchedTemplate, 'utf8');
  }

  const builder = require.resolve('electron-builder/cli.js');
  const electronDist = path.join(projectDir, 'node_modules', 'electron', 'dist');
  const electronDistArg = fs.existsSync(electronDist) ? [`--config.electronDist=${electronDist}`] : [];
  const outputDir = process.env.XUANNIAN_BUILD_OUTPUT
    ? path.resolve(process.env.XUANNIAN_BUILD_OUTPUT)
    : '';
  run(process.execPath, [
    builder,
    '--win',
    ...builderTargets,
    '--publish',
    'never',
    ...electronDistArg,
    ...(outputDir ? [`--config.directories.output=${outputDir}`] : []),
  ]);
  if (builderTargets.includes('nsis')) {
    // The standard files list is reserved for NSIS. Portable clients can
    // verify the matching EXE without depending on a second API request.
    const yaml = require('js-yaml');
    const out = outputDir || path.join(projectDir, 'dist');
    const file = path.join(out, 'latest.yml');
    const manifest = yaml.load(fs.readFileSync(file, 'utf8'));
    const version = require('../package.json').version;
    if (manifest.version !== version) throw Error('Unexpected Windows update version');
    require('../src/release-feed.cjs').windowsInstaller(manifest);
    const portable = path.join(out, 'XuanNian-' + version + '-Portable.exe');
    const hash = require('crypto').createHash('sha512');
    const fd = fs.openSync(portable, 'r');
    try {
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let n;
      while ((n = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
    } finally { fs.closeSync(fd); }
    fs.appendFileSync(file, '\n' + yaml.dump({ portableSize: fs.statSync(portable).size, portableSha512: hash.digest('base64') }, { lineWidth: -1 }));
  }
} finally {
  fs.writeFileSync(portableTemplate, cleanTemplate, 'utf8');
}
