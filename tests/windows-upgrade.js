const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
if (process.platform !== 'win32') process.exit(0);
const tempRoot = fs.realpathSync.native(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot, 'xuannian-upgrade-'));
const appData = path.join(temp, 'Roaming');
const physical = path.join(temp, '真实目录');
const custom = path.join(temp, '用户选择的路径');
const stable = path.join(appData, '玄念');
const legacy = path.join(appData, 'xuannian');
const vault = path.join(temp, 'vault');
const install = path.join(temp, 'installed');
const helper = path.join(temp, 'UpgradeTest.exe');
const env = { ...process.env, XN_TEST_APPDATA: appData, XN_TEST_STORAGE: custom, XN_TEST_VAULT: vault };
delete env.XUANNIAN_UPGRADE_BACKUP_DRIVE;
const ticket = n => path.join(temp, 'ticket-' + n);
const backup = n => path.join(vault, fs.readFileSync(ticket(n), 'utf8').split('\n')[0]);
const run = (action, n, expect = 0, dest = install) => {
  const result = spawnSync(helper, [action, ticket(n), '9.3.3', dest], { env, windowsHide: true, timeout: 30000 });
  assert.equal(result.status, expect, JSON.stringify({ action, n, error: result.error?.message,
    log: fs.existsSync(path.join(vault, 'upgrade-errors.log')) && fs.readFileSync(path.join(vault, 'upgrade-errors.log'), 'utf8') }));
};
try {
  const compiler = ['Framework64', 'Framework'].map(folder => path.join(process.env.WINDIR, 'Microsoft.NET', folder, 'v4.0.30319', 'csc.exe')).find(f => fs.existsSync(f));
  const built = spawnSync(compiler, ['/nologo', '/target:winexe', '/optimize+', '/reference:System.Web.Extensions.dll',
    '/define:UPGRADE_TEST', '/out:' + helper, path.resolve(__dirname, '../src/native/XuanNianUpgrade.cs')],
  { windowsHide: true, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  for (const dir of [appData, physical, custom, legacy, install]) fs.mkdirSync(dir, { recursive: true });
  // Seed the physical profile first, then present it to the installer and
  // all verification steps exclusively through a junction.
  const write = (target, contents) => {
    const file = target.startsWith(stable + path.sep) ? path.join(physical, path.relative(stable, target)) : target;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    return target;
  };
  const data = JSON.stringify({ settings: { storagePath: custom }, notes: [{ id: '保留' }], records: [{ id: 'old' }] });
  const journal = JSON.stringify({ revision: 99, records: [{ id: 'new' }] });
  const primary = write(path.join(stable, 'xuannian-data.json'), data);
  const records = write(path.join(stable, 'xuannian-records.json'), journal);
  write(records + '.bak', '{"revision":98,"records":[]}');
  write(path.join(legacy, 'xuannian-data.json'), '{"notes":[{"id":"older"}]}');
  write(path.join(custom, 'xuannian-data.json'), data);
  const attachment = write(path.join(custom, 'xuannian-assets', 'notes', '子目录', '附件.dat'), 'custom attachment');
  const image = write(path.join(stable, 'clipboard-images', 'image.png'), 'clipboard image');
  write(path.join(stable, 'screenshots', 'nested', 'screenshot.png'), 'screen');
  write(path.join(stable, 'login-preference.json'), '{"enabled":false}');
  write(path.join(stable, 'xuannian-media-download-history.json'), '{"version":2,"items":[],"files":[]}');
  write(path.join(stable, 'Cache', 'unrelated'), 'never include me');
  fs.symlinkSync(physical, stable, 'junction');
  assert.equal(fs.realpathSync.native(stable), physical);
  assert.equal(fs.readFileSync(primary, 'utf8'), data);
  run('prepare', 1);
  const first = backup(1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(first, 'manifest.json'))).Files.length, 10);
  assert(!fs.existsSync(path.join(first, 'stable', 'Cache')));
  assert.notEqual(fs.statSync(image, { bigint: true }).ino, fs.statSync(path.join(first, 'stable', 'clipboard-images', 'image.png'), { bigint: true }).ino);
  fs.unlinkSync(attachment);
  fs.unlinkSync(records);
  run('verify', 1);
  assert.equal(fs.readFileSync(records, 'utf8'), journal);
  assert.equal(fs.readFileSync(attachment, 'utf8'), 'custom attachment');
  assert(fs.readFileSync(path.join(first, 'verified.ok'), 'utf8').includes('Restored=2'));
  assert(fs.lstatSync(stable).isSymbolicLink(), 'the profile junction must remain intact');
  run('prepare', 2);
  const second = backup(2);
  const archived = path.join(second, 'stable', 'clipboard-images', 'image.png');
  assert(fs.statSync(archived).nlink >= 2, 'identical snapshots on NTFS should share backup bytes');
  fs.writeFileSync(primary, '{"notes":[{"id":"newer"}]}');
  run('verify', 2, 1);
  assert.equal(JSON.parse(fs.readFileSync(primary)).notes[0].id, 'newer');
  assert.equal(fs.readFileSync(path.join(second, 'stable', 'xuannian-data.json'), 'utf8'), data);
  assert(!fs.existsSync(path.join(second, 'verified.ok')));
  fs.writeFileSync(primary, data);
  run('prepare', 3);
  fs.appendFileSync(path.join(backup(3), 'manifest.json'), ' ');
  run('verify', 3, 1);
  fs.writeFileSync(primary, '{broken');
  run('prepare', 4, 1);
  assert(!fs.existsSync(ticket(4)));
  fs.writeFileSync(primary, JSON.stringify({ settings: { storagePath: path.join(temp, 'offline') } }));
  run('prepare', 5, 1);
  fs.writeFileSync(primary, data);
  run('prepare', 6, 1, physical);
  assert.equal(fs.readFileSync(primary, 'utf8'), data);
  for (const [i, drive] of ['D:/arbitrary', '\\\\server\\share', '../outside', 'Q:\n'].entries()) {
    env.XUANNIAN_UPGRADE_BACKUP_DRIVE = drive;
    run('prepare', 7 + i, 1);
    assert(!fs.existsSync(ticket(7 + i)));
  }
  env.XUANNIAN_UPGRADE_BACKUP_DRIVE = path.parse(physical).root.slice(0, 2);
  run('prepare', 11);
  const privateVault = fs.readdirSync(temp).find(name => /^XuanNian-LocalBackups-S-1-/.test(name));
  assert(privateVault);
  const saved = path.join(temp, privateVault, path.basename(backup(11)));
  assert.equal(fs.readFileSync(path.join(saved, 'stable', 'xuannian-records.json'), 'utf8'), journal);
  delete env.XUANNIAN_UPGRADE_BACKUP_DRIVE;
  run('verify', 11, 1);
  env.XUANNIAN_UPGRADE_BACKUP_DRIVE = path.parse(physical).root.slice(0, 2);
  run('verify', 11);
  assert(fs.existsSync(path.join(saved, 'verified.ok')));
  fs.renameSync(path.join(temp, privateVault), path.join(temp, 'saved-vault'));
  fs.mkdirSync(path.join(temp, privateVault));
  run('prepare', 12, 1);
  assert.equal(fs.readdirSync(path.join(temp, privateVault)).length, 0);
  console.log('Verified separate private backup on relocated profile volume, ticket binding, unsafe directory and invalid drive rejection');
  console.log('Windows upgrade tests passed: nested attachments, independent journal, custom storage, junction, deduplication, repair, conflicts, invalid data, offline or overlapping storage');
} finally {
  if (path.dirname(temp) === tempRoot && path.basename(temp).startsWith('xuannian-upgrade-')) {
    if (fs.existsSync(stable) && fs.lstatSync(stable).isSymbolicLink()) fs.unlinkSync(stable);
    fs.rmSync(temp, { force: true, recursive: true, maxRetries: 3 });
  }
}
