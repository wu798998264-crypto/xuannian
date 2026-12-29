const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, nativeImage } = require('electron');
const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname,'..');
const { writeVideoCover } = require(path.join(bundle,'src/media-cover'));
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(),'xn-cover-profile-')));
// The decoder window may close before the asynchronous PNG write completes.
app.on('window-all-closed', () => {});
const guard = setTimeout(() => { console.error('video cover test timed out'); app.exit(1); }, 45000);

async function run() {
  await app.whenReady();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-cover-test-'));
  try {
    const source = path.join(__dirname, '..', 'qa-fixtures', 'xn_test_video_valid.webm');
    const destination = path.join(directory, 'cover.png');
    const result = await writeVideoCover(source, destination, 640);
    assert.strictEqual(result.path, destination);
    assert(result.bytes > 100);
    assert(result.size.width > 0 && result.size.height > 0);
    assert.strictEqual(fs.existsSync(destination), true);
    const saved = nativeImage.createFromPath(destination);
    assert(!saved.isEmpty());
    assert.deepEqual(saved.getSize(),result.size);
    assert.equal(fs.statSync(destination).size,result.bytes);
    assert(Math.max(result.size.width,result.size.height) <= 640);
    const original = fs.readFileSync(destination);
    await assert.rejects(writeVideoCover(source,destination,320), { code:'EEXIST' });
    assert.deepEqual(fs.readFileSync(destination),original);
    console.log('media video cover generation probe passed');
  } finally {
    clearTimeout(guard);
    fs.rmSync(directory, { recursive: true, force: true });
    app.quit();
  }
}

run().catch((error) => {
  console.error(error);
  app.exit(1);
});
