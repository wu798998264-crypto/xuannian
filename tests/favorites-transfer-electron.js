const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectId = 'transfer-test-project';
const projectName = '跨电脑收藏分类';
const sourceContent = '跨电脑提示词\n保留换行、空格与中文 🎵';
const plainPrompt = '可复制的纯文本提示词\n保留换行 🎵';
const localContent = '接收机原有收藏';
const imageName = '收藏 #50% 图片 🎵.png';
const fileName = '包含 # 和 %.bin';
const folderName = '参考 #50% 🎵';
const nestedName = '子目录/内容 🎵 %.bin';
const imageBytes = fs.readFileSync(path.join(__dirname, '../src/xuannian-logo-256.png'));
const binaryBytes = Buffer.from([0, 9, 35, 37, 127, 128, 254, 255]);
const otherBytes = Buffer.from([255, 254, 128, 127, 37, 35, 9, 0]);
let closingTestInstance = false;

function runDriver(mode, archive) {
  assert(['export', 'import'].includes(mode), 'Use export|import <archive.zip>');
  if (mode === 'export') {
    assert(!fs.existsSync(archive), 'Choose a new path for this synthetic backup');
    fs.mkdirSync(path.dirname(archive), { recursive: true });
  } else {
    assert(fs.statSync(archive).isFile());
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-favorites-transfer-'));
  // Each origin/destination is a separate installation profile. Special characters in the
  // receiving path also exercise conversion of native paths into renderer preview URLs.
  const profile = path.join(root, '测试电脑 #50%');
  fs.mkdirSync(profile);
  const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    for (const operation of mode === 'import' ? ['import', 'verify'] : ['export']) {
      const nativeBoard = process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true' && mode === 'import'
        ? require('./favorites-mac-pasteboard') : null;
      const previousCount = nativeBoard?.readNativeCount();
      const electron = require('electron');
      const child = spawnSync(electron, [__filename, operation, archive, profile], {
        env, encoding: 'utf8', timeout: 150000, windowsHide: true,
      });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      const marker = path.join(profile, operation + '.completed');
      const completed = fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === operation;
      if (child.error || child.status !== 0 || !completed) {
        const diagnostic = path.join(profile, operation + '.log');
        if (fs.existsSync(diagnostic)) process.stderr.write(fs.readFileSync(diagnostic, 'utf8'));
      }
      if (!completed && child.signal === 'SIGTRAP' && nativeBoard) {
        // Preserve the clean profile needed to replay an import, or the actual
        // persisted receiver profile for a failure while reopening.
        const replay = operation === 'verify' ? profile : fs.mkdtempSync(path.join(root, 'LLDB #50%-'));
        const result = spawnSync('/usr/bin/lldb', ['--batch', '-o', 'settings set target.disable-aslr false',
          '-o', 'run', '-k', 'thread backtrace all -c 16', '--', electron, __filename, operation, archive, replay], {
          env, encoding: 'utf8', timeout: 150000, maxBuffer: 4 * 1024 * 1024,
        });
        process.stderr.write(`LLDB replay: ${result.error || result.status}\n${result.stdout || ''}${result.stderr || ''}`);
        const replayLog = path.join(replay, operation + '.log');
        if (fs.existsSync(replayLog)) process.stderr.write(fs.readFileSync(replayLog, 'utf8'));
      }
      if (child.error) throw child.error;
      assert(completed, `Electron ${operation} ended before all assertions and normal shutdown (${child.signal || child.status})`);
      assert.equal(child.status, 0, `Electron ${operation} failed (${child.signal || child.status})`);
      if (nativeBoard) {
        const expected = JSON.parse(fs.readFileSync(path.join(profile, operation + '.pasteboard.json'), 'utf8'));
        nativeBoard.verifyNativeContents(previousCount, expected);
      }
      console.log(`${process.platform} ${operation}: confirmed completion marker after production shutdown`);
    }
    const sha = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    console.log(`${process.platform} ${process.arch} ${mode} archive SHA256 ${sha}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function waitFor(read, label) {
  const deadline = Date.now() + 30000;
  do {
    const result = await read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function runElectron(mode, archive, profile) {
  const { app, clipboard, dialog, shell, webContents } = require('electron');
  const bundle = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
  app.setAppPath(bundle);
  const trace = message => fs.appendFileSync(path.join(profile, mode + '.log'), `${new Date().toISOString()} ${message}\n`);
  trace(`Starting ${mode} using Electron ${process.versions.electron}`);
  const fail = error => {
    if (closingTestInstance) return;
    closingTestInstance = true;
    trace(String(error?.stack || error));
    app.exit(1);
  };
  process.on('uncaughtException', fail);
  process.on('unhandledRejection', fail);
  // The archive module captures the real system ZIP/tar tool. Isolate every other native
  // subprocess before production startup (registry, auto-start, clipboard and hotkeys).
  require(path.join(bundle, 'src/favorites-archive'));
  const verifyMacFavoritePasteboard = process.platform === 'darwin' ? require('./favorites-mac-pasteboard') : null;
  const childProcesses = require('node:child_process');
  const nativeExecFile = childProcesses.execFile;
  let macWriteRequest;
  require('./isolate-media-probe')(profile, bundle, { stubWindowsClipboard: true });
  if (verifyMacFavoritePasteboard && process.env.GITHUB_ACTIONS === 'true') {
    const nativeClipboard = process.env.XUANNIAN_TEST_BUNDLE
      ? path.join(path.dirname(bundle), 'native/xuannian-file-clipboard')
      : path.join(bundle, 'build/mac-native/xuannian-file-clipboard');
    fs.accessSync(nativeClipboard, fs.constants.X_OK);
    const isolatedExecFile = childProcesses.execFile;
    childProcesses.execFile = (binary, ...args) => binary === nativeClipboard
      ? nativeExecFile(binary, ...args) : isolatedExecFile(binary, ...args);
    const macClipboard = require(path.join(bundle, 'src/mac-file-clipboard'));
    const nativeWrite = macClipboard.writeMacFilesToClipboard;
    macClipboard.writeMacFilesToClipboard = (files, text) => {
      macWriteRequest = { files, text };
      return nativeWrite(files, text);
    };
  }
  let copiedText;
  clipboard.writeText = value => { copiedText = value; };
  if (process.platform === 'win32') {
    // Production subscribes to stdout on the hotkey helper at startup. Keep the
    // native clipboard and global input hooks disconnected throughout the test.
    const child = require('node:child_process');
    const isolatedSpawn = child.spawn;
    child.spawn = (binary, args, ...rest) => {
      if (path.basename(binary) !== 'XuanNianClipboardHelper.exe' || !['hotkeys', 'watch'].includes(args[0])) {
        return isolatedSpawn(binary, args, ...rest);
      }
      const stub = new (require('node:events').EventEmitter)();
      stub.stdout = new (require('node:stream').PassThrough)();
      stub.kill = () => { stub.stdout.end(); stub.killed = true; stub.emit('exit', 0); };
      return stub;
    };
  }
  app.setName('XuanNianFavoritesTransferTest');
  app.disableHardwareAcceleration();
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: archive });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] });
  shell.showItemInFolder = selected => assert.equal(path.resolve(selected), archive);
  require(path.join(bundle, 'src/main'));
  trace('Loaded production main process');
  await app.whenReady();
  trace('Electron ready');
  const page = await waitFor(() => webContents.getAllWebContents().find(item =>
    !item.isLoading() && /\/index\.html(?:$|[?#])/.test(item.getURL())), 'production favorites interface');
  // Unattended desktop runs can be fully occluded. Chromium otherwise defers
  // decoding lazy thumbnails indefinitely, even after changing loading to eager.
  page.setBackgroundThrottling(false);
  const evaluate = script => page.executeJavaScript(script);
  trace('Production renderer ready');
  await evaluate("localStorage.setItem('xuannian.onboarding.first-run.v1', 'seen')");
  // init() populates the native data and the toolbar icon before binding navigation.
  await waitFor(() => evaluate("Boolean(document.querySelector('.shot-icon svg'))"), 'initialized production interface');
  await evaluate("document.querySelector('[data-view=\"notes\"]').click()");
  await waitFor(() => evaluate("Boolean(document.querySelector('#notesView.active [data-project-id]'))"), 'initial favorites view');
  trace('Opened initialized favorites interface');

  if (mode !== 'verify') {
    const source = mode === 'export';
    const attachments = [];
    if (source) {
      const image = path.join(profile, imageName);
      const file = path.join(profile, fileName);
      const otherFile = path.join(profile, '同名文件', fileName);
      const folder = path.join(profile, folderName);
      const nestedFile = path.join(folder, nestedName);
      fs.mkdirSync(path.dirname(nestedFile), { recursive: true });
      fs.mkdirSync(path.dirname(otherFile));
      fs.writeFileSync(image, imageBytes);
      fs.writeFileSync(file, binaryBytes);
      fs.writeFileSync(otherFile, otherBytes);
      fs.writeFileSync(nestedFile, binaryBytes);
      attachments.push({ kind: 'image', name: imageName, path: image },
        { kind: 'file', name: fileName, path: file }, { kind: 'file', name: fileName, path: otherFile },
        { kind: 'folder', name: folderName, path: folder });
    }
    const project = { id: projectId, name: source ? projectName : '接收机原有分类' };
    const note = { id: 'same-note-id', projectId, type: 'text', content: source ? sourceContent : localContent, attachments };
    await evaluate(`nativeAPI.addNoteProject(${JSON.stringify(project)})`);
    await evaluate(`nativeAPI.addNote(${JSON.stringify(note)})`);
    if (source) {
      await evaluate(`nativeAPI.addNote(${JSON.stringify({ projectId, type: 'text', content: plainPrompt })})`);
    }
    await evaluate(`document.querySelector('[data-view="settings"]').click()`);
    for (let attempt = 0; attempt < (source ? 1 : 2); attempt++) {
      trace(`Beginning ${mode} attempt ${attempt + 1}`);
      await evaluate(`document.querySelector('#toast').textContent = '';
        document.querySelector('#${source ? 'export' : 'import'}UserData').click();`);
      if (!source) {
        await waitFor(() => evaluate("document.querySelector('#confirmModal')?.textContent.includes('选择导入包')"), 'import confirmation');
        await evaluate("document.querySelector('#confirmModal').click()");
      }
      const expected = source ? '已导出' : '已导入';
      await waitFor(async () => {
        const feedback = await evaluate(`({toast: document.querySelector('#toast')?.textContent,
          error: document.querySelector('.modal-header h3')?.textContent.includes('失败') && document.querySelector('.modal-message')?.textContent})`);
        if (feedback.error) throw Error(feedback.error);
        return feedback.toast?.includes(expected);
      }, `application ${mode} result`);
      trace(`Completed ${mode} attempt ${attempt + 1}`);
    }
    if (source) {
      assert.equal(fs.readFileSync(archive).subarray(0, 4).toString('hex'), '504b0304', 'must emit standard ZIP data');
      return;
    }
  }

  trace('Reading saved notes and projects');
  const notes = await evaluate('nativeAPI.getNotes()');
  const projects = await evaluate('nativeAPI.getNoteProjects()');
  const incoming = notes.find(note => note.content === sourceContent);
  const existing = notes.find(note => note.content === localContent);
  const textOnly = notes.find(note => note.content === plainPrompt);
  for (const content of [sourceContent, plainPrompt, localContent]) {
    assert.equal(notes.filter(note => note.content === content).length, 1, 'repeated import must retain exactly one copy of each note');
  }
  assert.equal(projects.filter(p => p.name === projectName).length, 1);
  assert(incoming && existing, 'both imported and existing favorites must survive');
  assert.equal(projects.find(p => p.id === incoming.projectId)?.name, projectName);
  assert.equal(projects.find(p => p.id === existing.projectId)?.name, '接收机原有分类');
  trace('Recovered existing and imported projects and notes');
  const expectedAttachments = [[imageName, imageBytes], [fileName, binaryBytes], [fileName, otherBytes], [folderName, binaryBytes]];
  assert.equal(incoming.attachments.length, expectedAttachments.length);
  // macOS aliases /var to /private/var. The importer canonicalizes storage
  // before publishing files. Compare physical paths and reject escaped links.
  const receiver = fs.realpathSync.native(profile);
  const assertLocal = file => {
    const relative = path.relative(receiver, fs.realpathSync.native(file));
    assert(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative),
      'imported attachment must be inside the receiving profile');
  };
  for (const [index, [name, bytes]] of expectedAttachments.entries()) {
    const attachment = incoming.attachments[index];
    assert.equal(attachment.name, name);
    assert(attachment?.path, `missing receiver-local path for ${name}`);
    assertLocal(attachment.path);
    const target = name === folderName ? path.join(attachment.path, nestedName) : attachment.path;
    if (target !== attachment.path) assertLocal(target);
    assert.deepEqual(fs.readFileSync(target), bytes, `received bytes for ${name}`);
  }
  trace('Verified receiver-local attachment bytes');
  await evaluate("document.querySelector('[data-view=\"notes\"]').click()");
  const projectSelector = `'[data-project-id="' + CSS.escape(${JSON.stringify(incoming.projectId)}) + '"]'`;
  await waitFor(() => evaluate(`Boolean(document.querySelector(${projectSelector}))`), 'imported project in the favorites sidebar');
  await evaluate(`document.querySelector(${projectSelector}).click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('[data-note-card="' + CSS.escape(${JSON.stringify(incoming.id)}) + '"]'))`), 'imported card in the selected project');
  trace('Opened the imported favorite card');
  const preview = await evaluate(`(async () => {
    const card = document.querySelector('[data-note-card="' + CSS.escape(${JSON.stringify(incoming.id)}) + '"]');
    const image = card?.querySelector('img.previewable-image');
    if (!image) throw Error('Favorite card has no image');
    image.loading = 'eager';
    try {
      await Promise.race([image.decode(), new Promise((_, reject) => setTimeout(() =>
        reject(Error(JSON.stringify({complete:image.complete,visible:document.visibilityState,width:image.naturalWidth,
          connected:image.isConnected,rect:image.getBoundingClientRect().width}))), 12000))]);
    } catch (error) { throw Error('Favorite preview failed: ' + image.src + ' (' + error + ')'); }
    return {width: image.naturalWidth, height: image.naturalHeight, content: card.querySelector('.record-title')?.textContent};
  })()`);
  assert.equal(preview.content, sourceContent);
  assert.equal(preview.width, imageBytes.readUInt32BE(16));
  assert.equal(preview.height, imageBytes.readUInt32BE(20));
  trace('Decoded the imported PNG');
  if (process.platform === 'darwin') {
    for (const { path: file } of incoming.attachments.filter(item => ['file', 'folder'].includes(item.kind))) {
      const icon = await evaluate(`nativeAPI.getFileIcon(${JSON.stringify(file)})`);
      assert.match(icon, /^data:image\/png;base64,/, 'imported files and folders must have a native icon');
    }
    trace('Loaded native file and folder icons');
  }
  await evaluate(`document.querySelector('[data-note-card="' + CSS.escape(${JSON.stringify(textOnly.id)}) + '"]').click()`);
  await waitFor(() => copiedText === plainPrompt, 'copying the imported prompt card into the isolated clipboard');
  trace('Copied the imported text card');
  if (verifyMacFavoritePasteboard && process.env.GITHUB_ACTIONS === 'true') {
    trace('Clicking imported attachment card');
    const expected = await verifyMacFavoritePasteboard({ evaluate, incoming, trace });
    assert(macWriteRequest, 'the favorite card must reach the native clipboard writer');
    assert.deepEqual(macWriteRequest.files, expected.paths.map(file => fs.realpathSync.native(file)),
      'the renderer and IPC must pass all imported paths to the native writer');
    assert.equal(macWriteRequest.text, expected.text);
    console.log(`The native writer received all ${macWriteRequest.files.length} paths from the imported favorite`);
    fs.writeFileSync(path.join(profile, mode + '.pasteboard.json'), JSON.stringify(expected));
    trace('Finished attachment click, handed expected values to independent native reader');
  }
  console.log(`${process.platform} Electron ${process.versions.electron} ${mode}: duplicate import, ID collisions, copied prompt, decoded PNG ${preview.width}x${preview.height}, same-name binaries and nested folder verified`);
}

const [mode, inputPath, profile] = process.argv.slice(2);
if (process.versions.electron) {
  const { app } = require('electron');
  runElectron(mode, path.resolve(inputPath), profile).then(() => {
    fs.appendFileSync(path.join(profile, mode + '.log'), 'All assertions passed, requesting normal quit\n');
    app.once('will-quit', () => {
      fs.writeFileSync(path.join(profile, mode + '.completed'), mode, { flag: 'wx' });
      closingTestInstance = true;
    });
    app.quit();
  }).catch(error => {
    fs.appendFileSync(path.join(profile, mode + '.log'), String(error?.stack || error) + '\n');
    closingTestInstance = true;
    console.error(error);
    app.exit(1);
  });
} else {
  runDriver(mode, path.resolve(inputPath));
}
