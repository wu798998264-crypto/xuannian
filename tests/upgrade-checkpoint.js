const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareUpgradeCheckpoint } = require('../src/upgrade-checkpoint');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-checkpoint-'));
  try {
    const profile = path.join(root, 'profile'), custom = path.join(root, 'custom');
    const vault = path.join(profile, 'upgrade-checkpoints');
    const prepare = (version = '9.3.3') => prepareUpgradeCheckpoint({ profile, vault, version, includeAssets: true });
    const write = (file, value) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, value);
      return file;
    };
    assert.equal((await prepare()).created, false);
    const main = JSON.stringify({ notes: [{ id: 101 }], records: [{ id: 2 }], settings: { storagePath: custom } });
    const journal = JSON.stringify({ revision: 999, records: [{ id: 3 }] });
    const file = write(path.join(profile, 'xuannian-data.json'), main);
    const records = write(path.join(profile, 'xuannian-records.json'), journal);
    write(path.join(custom, 'xuannian-data.json'), main);
    write(path.join(custom, 'xuannian-assets', 'notes', '嵌套', 'sample.bin'), 'attachment');
    write(path.join(profile, 'clipboard-images', 'image.png'), 'image');
    const first = await prepare();
    assert(first.created);
    assert.equal(fs.readFileSync(path.join(first.target, 'stable', 'xuannian-records.json'), 'utf8'), journal);
    assert.equal(fs.readFileSync(path.join(first.target, 'custom', 'xuannian-assets', 'notes', '嵌套', 'sample.bin'), 'utf8'), 'attachment');
    assert.equal((await prepare()).created, false);
    // A failed checkpoint must not keep consuming space on each restart.
    const other = write(path.join(vault, 'profile-9.3.5.partial-other', 'keep.txt'), 'not owned');
    const copy = fs.promises.copyFile;
    fs.promises.copyFile = async (from, ...args) => {
      if (path.basename(from) === 'sample.bin') throw Object.assign(Error('disk full'), { code:'ENOSPC' });
      return copy(from, ...args);
    };
    try { await assert.rejects(prepare('9.3.5'), { code:'ENOSPC' }); }
    finally { fs.promises.copyFile = copy; }
    assert.equal(fs.readFileSync(other, 'utf8'),'not owned');
    assert.deepEqual(fs.readdirSync(vault).filter(name=>name.startsWith('profile-9.3.5')), ['profile-9.3.5.partial-other']);
    assert.equal(fs.readFileSync(file, 'utf8'),main);
    // Indexers may still have a file open after the manifest has been written.
    const rename = fs.promises.rename;
    let blocked = false;
    fs.promises.rename = async (from, to) => {
      if (!blocked && path.basename(to) === 'profile-9.3.5') {
        blocked = true;
        throw Object.assign(Error('temporary lock'), { code:'EPERM' });
      }
      return rename(from, to);
    };
    try {
      const retried = await prepare('9.3.5');
      assert(blocked && retried.created);
      assert.equal(fs.readFileSync(path.join(retried.target, 'stable', 'xuannian-data.json'), 'utf8'), main);
      assert.equal(fs.readFileSync(other, 'utf8'), 'not owned');
    } finally { fs.promises.rename = rename; }
    const nestedVault = path.join(custom, 'xuannian-assets', 'notes', 'bad-checkpoints');
    await assert.rejects(prepareUpgradeCheckpoint({ profile, vault:nestedVault, version:'9.3.6', includeAssets:true }),/附件目录/);
    assert(!fs.existsSync(nestedVault));
    fs.copyFileSync(file, file + '.bak');
    fs.writeFileSync(file, '{}');
    await prepare();
    assert.equal(fs.readFileSync(file, 'utf8'), main);
    assert(fs.readdirSync(profile).some(name => name.includes('.damaged-')));
    fs.writeFileSync(records, 'broken');
    await assert.rejects(prepare('9.3.4'), /停止写入/);
    assert.equal(fs.readFileSync(records, 'utf8'), 'broken');
    fs.writeFileSync(records + '.bak', journal);
    await prepare('9.3.4');
    assert.equal(fs.readFileSync(records, 'utf8'), journal);
    fs.unlinkSync(file + '.bak');
    fs.unlinkSync(file);
    await assert.rejects(prepare(), /空资料库/);
    assert(!fs.existsSync(file));
    assert.equal(fs.readFileSync(path.join(first.target, 'stable', 'xuannian-data.json'), 'utf8'), main);
    console.log('Versioned profile checkpoints, attachments, damaged JSON and journal recovery passed');
  } finally {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('xuannian-checkpoint-')) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
