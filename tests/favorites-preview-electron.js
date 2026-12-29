const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const project = process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'xuannian-favorite-preview-'));
app.setPath('userData', temp);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

async function verify() {
  const fixture = path.join(temp, '收藏 #100% %23.png');
  const video = pathToFileURL(path.resolve(__dirname,'../qa-fixtures/xn_test_video_valid.webm')).href;
  fs.copyFileSync(path.join(project, 'src', 'xuannian-logo-256.png'), fixture);
  for (const [page, render] of [
    ['index.html', 'renderNoteAttachments([item])'],
    ['quick.html', 'renderNoteThumbs({ attachments: [item] })'],
    ['sticky.html', 'attachmentMarkup(item)'],
  ]) {
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: page === 'index.html' ? undefined : path.join(__dirname, 'quick-probe-preload.js'),
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    try {
      console.log('Checking', page);
      window.webContents.on('render-process-gone', (_event, details) => console.error(page, details.reason));
      await window.loadFile(path.join(project, page));
      const item = { name: path.basename(fixture), kind: 'image', path: fixture, preview: fixture };
      const result = await window.webContents.executeJavaScript(`
        (async () => {
          const item = ${JSON.stringify(item)};
          const holder = document.createElement('div');
          holder.innerHTML = ${render};
          const img = holder.querySelector('img');
          img.loading = 'eager';
          document.body.appendChild(holder);
          await img.decode();
          const popup = document.querySelector('#imageHoverPreview, #hoverPreview');
          if (${JSON.stringify(page)} !== 'sticky.html') {
            const visible = () => popup.classList.contains('show');
            const check = (ok,message) => { if (!ok) throw Error(message); };
            img.dispatchEvent(new MouseEvent('mouseenter'));
            check(visible() && popup.querySelector('img').src === img.currentSrc,'new row image preview');
            let clicks = 0;
            holder.onclick = () => clicks++;
            img.click();
            check(clicks === Number(${JSON.stringify(page)} === 'quick.html'),'preserve quick-copy and main preview click');
            img.dispatchEvent(new MouseEvent('mouseleave'));
            check(!visible(),'preview left');
            const clip = document.createElement('span');
            clip.className = 'video-thumb';
            const thumb = document.createElement('video');
            thumb.setAttribute('data-video-thumb','');
            thumb.muted = true;
            const loaded = new Promise((yes,no) => {
              thumb.onloadeddata = yes;
              thumb.onerror = () => no(Error('video could not decode'));
            });
            thumb.src = ${JSON.stringify(video)};
            thumb.preload = 'auto';
            clip.append(thumb);
            holder.append(clip);
            await loaded;
            clip.dispatchEvent(new MouseEvent('mouseenter'));
            check(visible() && popup.classList.contains('video'),'nested video preview');
            clip.remove();
            await Promise.resolve();
            check(!visible() && !popup.querySelector('video').hasAttribute('src'),'release video on row removal');
          }
          return { url: img.currentSrc, size: [img.naturalWidth, img.naturalHeight], path: filePathFromPreview(img.currentSrc) };
        })()
      `);
      assert.equal(fileURLToPath(result.url), fixture);
      assert.deepEqual(result.size, [256, 256]);
      assert.equal(result.path, fixture);
      console.log(page, 'decoded a 256×256 favorite attachment');
    } finally {
      window.destroy();
    }
  }
  console.log('FAVORITE_PREVIEW_OK decoded images, delegated clicks, video hover and release');
}

const timeout = setTimeout(() => {
  console.error('Timed out waiting for Electron to render favorite attachments');
  app.exit(1);
}, 90000);
app.whenReady().then(verify).then(() => app.quit()).catch(error => {
  console.error(error);
  app.exit(1);
});
app.on('quit', () => {
  clearTimeout(timeout);
  const directory = path.resolve(temp);
  if (path.dirname(directory) === path.resolve(os.tmpdir()) && path.basename(directory).startsWith('xuannian-favorite-preview-')) {
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      console.warn('Temporary profile cleanup:', error.message);
    }
  }
});
