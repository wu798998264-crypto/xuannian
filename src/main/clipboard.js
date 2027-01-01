'use strict';

const { copyContent } = require('../copy-content');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, ipcMain, clipboard, nativeImage } = require('electron');
const { execFile, spawn } = require('child_process');
const { writeMacFilesToClipboard, readMacFilesFromClipboard } = require('../mac-file-clipboard');
const {
  clipboardHelperPath, runtimeLog, normalizeExistingFilePaths, isImageFile, filePreviewUrl,
  parseFileUrl, trimMapSize,
} = require('./platform');
const {
  withRecordRetention, moveExistingClipboardRecordToTop, textDigestForContent,
} = require('./clipboard-history');

module.exports = function createClipboard(services) {
  let generation = 0;
  let clipboardTimer;
  let fileClipboardTimer;
  let imageClipboardTimer;
  let clipboardWatcherProcess;
  let clipboardWatcherBuffer = '';
  let lastClipboardDigest = '';
  let lastCapturedClipboardSequence = 0;

  let imageClipboardPollCount = 0;

  let clipboardHelperRetryCount = 0;

  const recentClipboardSequences = new Map();
  const pendingClipboardSequences = new Set();
  const selfClipboardDigests = new Map();
  const selfClipboardSequences = new Map();
  const compositeTextSuppressions = new Map();

  const SELF_IMAGE_SUPPRESS_MS = 2500;

  const RECENT_CACHE_LIMIT = 512;
  const SELF_CACHE_LIMIT = 256;

  function stopClipboardWatcher() {
    generation++;
    clearInterval(clipboardTimer);
    clearInterval(fileClipboardTimer);
    clearInterval(imageClipboardTimer);
    clipboardTimer = null;
    fileClipboardTimer = null;
    imageClipboardTimer = null;
    const process = clipboardWatcherProcess;
    clipboardWatcherProcess = null;
    clipboardWatcherBuffer = '';
    if (process && !process.killed) process.kill();
  }

  function startClipboardPollingTimers({ nativeBackstop = false } = {}) {
    pollFileClipboard();
    if (!nativeBackstop) pollImageClipboard();
    clipboardTimer = setInterval(() => {
      // Files and images have their own watchers. Passing null here requests
      // a full rescan and can replay the clipboard from the previous session.
      const payload = readFastClipboardPayload();
      if (payload && (payload.type !== 'text' || payload.text)) {
        captureClipboardToData(payload).catch(() => {});
      }
    }, nativeBackstop ? 5000 : 1000);
    fileClipboardTimer = setInterval(pollFileClipboard, nativeBackstop ? 12000 : 2500);
    imageClipboardTimer = setInterval(pollImageClipboard, nativeBackstop ? 15000 : 3500);
  }

  function copyFileToClipboard(filePaths, action = 'copy', text = '', options = {}) {
    return new Promise((resolve) => {
      const files = normalizeExistingFilePaths(filePaths);
      if (!files.length) {
        resolve(false);
        return;
      }
      const effect = String(action || '').toLowerCase() === 'cut' ? 'cut' : 'copy';
      const clipboardText = copyContent(text);
      const richImageComposite = process.platform !== 'darwin' && !!clipboardText
        && files.length === 1
        && isImageFile(files[0])
        && (() => {
          try { return fs.statSync(files[0]).size <= 4 * 1024 * 1024; } catch { return false; }
        })();
      const textHash = clipboardText ? crypto.createHash('sha256').update(clipboardText).digest('hex') : '';
      const clipboardDigest = `file:${effect}:${richImageComposite ? 'rich-image:' : ''}${files.join('|')}${textHash ? `:text:${textHash}` : ''}`;
      if (process.platform === 'darwin') {
        writeMacFilesToClipboard(files, clipboardText).then((copied) => {
          if (copied) {
            rememberSelfClipboardDigest(clipboardDigest, 1200);
            lastClipboardDigest = clipboardDigest;
          }
          resolve(copied);
        }, () => resolve(false));
        return;
      }
      if (clipboardText && files.length && options.stagePaste !== false) {
        services.focus.pendingCompositePaste = {
          files,
          action: effect,
          text: clipboardText,
          createdAt: Date.now(),
        };
      } else if (!clipboardText && options.stagePaste !== false) {
        services.focus.pendingCompositePaste = null;
      }
      const encodedFiles = files.map((filePath) => Buffer.from(filePath, 'utf8').toString('base64'));
      const encodedText = clipboardText ? Buffer.from(clipboardText, 'utf8').toString('base64') : '';
      rememberSelfClipboardDigest(clipboardDigest, 1200);

      const helper = clipboardHelperPath();
      if (process.platform === 'win32' && fs.existsSync(helper)) {
        execFile(helper, ['write-files', effect, ...(richImageComposite ? ['--rich-image'] : []), ...(encodedText ? ['--text', encodedText] : []), ...encodedFiles], {
          windowsHide: true,
          timeout: 5000,
          maxBuffer: 4096,
        }, (error, stdout) => {
          if (!error) {
            const match = String(stdout || '').match(/^OK\t(\d+)/);
            const sequence = match ? Number(match[1]) || 0 : 0;
            if (sequence) {
              rememberSelfClipboardSequence(sequence, 30000);
              rememberClipboardSequence(sequence);
              lastCapturedClipboardSequence = sequence;
            }
            lastClipboardDigest = sequence ? `${clipboardDigest}:seq:${sequence}` : clipboardDigest;
          }
          resolve(!error);
        });
        return;
      }

      const script = [
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -AssemblyName System.Drawing',
        'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XnSequence { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
        '$action = $env:XUANNIAN_CLIPBOARD_ACTION',
        '$richImage = $env:XUANNIAN_CLIPBOARD_RICH_IMAGE -eq "1"',
        '$encodedPaths = @()',
        'if ($env:XUANNIAN_CLIPBOARD_FILES) { $encodedPaths = ConvertFrom-Json -InputObject $env:XUANNIAN_CLIPBOARD_FILES }',
        '$paths = New-Object System.Collections.Specialized.StringCollection',
        'foreach ($encodedPath in $encodedPaths) {',
        '  $decoded = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$encodedPath))',
        '  if (Test-Path -LiteralPath $decoded) { $paths.Add((Resolve-Path -LiteralPath $decoded).Path) | Out-Null }',
        '}',
        'if ($paths.Count -lt 1) { exit 2 }',
        '$data = New-Object System.Windows.Forms.DataObject',
        '$data.SetFileDropList($paths)',
        'if ($env:XUANNIAN_CLIPBOARD_TEXT) {',
        '  $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:XUANNIAN_CLIPBOARD_TEXT))',
        '  if (-not [string]::IsNullOrWhiteSpace($text)) {',
        '    $data.SetText($text, [System.Windows.Forms.TextDataFormat]::UnicodeText)',
        '    $data.SetText($text, [System.Windows.Forms.TextDataFormat]::Text)',
        '    $escaped = [System.Net.WebUtility]::HtmlEncode($text).Replace("`r`n","`n").Replace("`r","`n").Replace("`n","<br>")',
        '    $fragment = "<div>" + $escaped + "</div>"',
        '    foreach ($p in $paths) {',
        '      $ext = [System.IO.Path]::GetExtension([string]$p).ToLowerInvariant()',
        '      if (@(".png",".jpg",".jpeg",".gif",".webp",".bmp") -contains $ext) {',
        '        $uri = [Uri]([System.IO.Path]::GetFullPath([string]$p))',
        '        $fragment += "<div><img src=`"" + [System.Net.WebUtility]::HtmlEncode($uri.AbsoluteUri) + "`" /></div>"',
        '      } else {',
        '        $uri = [Uri]([System.IO.Path]::GetFullPath([string]$p))',
        '        $name = [System.IO.Path]::GetFileName([string]$p)',
        '        $fragment += "<div><a href=`"" + [System.Net.WebUtility]::HtmlEncode($uri.AbsoluteUri) + "`">" + [System.Net.WebUtility]::HtmlEncode($name) + "</a></div>"',
        '      }',
        '    }',
        '    $html = "<html><body><!--StartFragment-->" + $fragment + "<!--EndFragment--></body></html>"',
        '    $headerTemplate = "Version:0.9`r`nStartHTML:{0:D10}`r`nEndHTML:{1:D10}`r`nStartFragment:{2:D10}`r`nEndFragment:{3:D10}`r`n"',
        '    $header = [string]::Format($headerTemplate,0,0,0,0)',
        '    $enc = [System.Text.Encoding]::UTF8',
        '    $startHtml = $enc.GetByteCount($header)',
        '    $startFragment = $startHtml + $enc.GetByteCount("<html><body><!--StartFragment-->")',
        '    $endFragment = $startFragment + $enc.GetByteCount($fragment)',
        '    $endHtml = $startHtml + $enc.GetByteCount($html)',
        '    $data.SetData([System.Windows.Forms.DataFormats]::Html, [string]::Format($headerTemplate,$startHtml,$endHtml,$startFragment,$endFragment) + $html)',
        '  }',
        '}',
        'if ($richImage) {',
        '  try {',
        '    $img = [System.Drawing.Image]::FromFile([string]$paths[0])',
        '    $bmp = New-Object System.Drawing.Bitmap($img)',
        '    $img.Dispose()',
        '    $data.SetImage($bmp)',
        '  } catch {}',
        '}',
        '$dropEffect = if ($action -eq "cut") { 2 } else { 1 }',
        '$bytes = [BitConverter]::GetBytes([Int32]$dropEffect)',
        '$stream = New-Object System.IO.MemoryStream',
        '$stream.Write($bytes, 0, $bytes.Length)',
        '$stream.Position = 0',
        '$data.SetData("Preferred DropEffect", $stream)',
        '[System.Windows.Forms.Clipboard]::Clear()',
        '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)',
        '$written = [XnSequence]::GetClipboardSequenceNumber()',
        '$check = [System.Windows.Forms.Clipboard]::GetFileDropList()',
        'if ($written -ne [XnSequence]::GetClipboardSequenceNumber()) { exit 3 }',
        '[Console]::Out.Write($written)',
        'if (-not $check -or $check.Count -ne $paths.Count) { exit 3 }',
      ].join('\n');
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
        windowsHide: true,
        env: {
          ...process.env,
          XUANNIAN_CLIPBOARD_ACTION: effect,
          XUANNIAN_CLIPBOARD_RICH_IMAGE: richImageComposite ? '1' : '0',
          XUANNIAN_CLIPBOARD_FILES: JSON.stringify(encodedFiles),
          XUANNIAN_CLIPBOARD_TEXT: encodedText,
        },
      }, (error, stdout) => {
        if (!error) {
          const sequence = Number(stdout) || 0;
          lastClipboardDigest = sequence ? `${clipboardDigest}:seq:${sequence}` : clipboardDigest;
          if (sequence) {
            rememberSelfClipboardSequence(sequence, 30000);
            rememberClipboardSequence(sequence);
            lastCapturedClipboardSequence = sequence;
          }
          rememberSelfClipboardDigest(lastClipboardDigest, 1200);
        }
        resolve(!error);
      });
    });
  }

  function nativeImageFromStickyAttachment(item) {
    if (!item || item.kind !== 'image') return null;
    try {
      const directPath = item.path && path.isAbsolute(String(item.path)) ? String(item.path) : '';
      const previewPath = parseFileUrl(item.preview || '');
      const sourcePath = directPath || previewPath;
      if (sourcePath && fs.existsSync(sourcePath)) {
        const image = nativeImage.createFromPath(sourcePath);
        return image.isEmpty() ? null : image;
      }
      const dataUrl = String(item.dataUrl || item.preview || '');
      if (dataUrl.startsWith('data:image/')) {
        const image = nativeImage.createFromDataURL(dataUrl);
        return image.isEmpty() ? null : image;
      }
    } catch {}
    return null;
  }

  function stickyAttachmentFilePathForClipboard(item) {
    if (!item) return '';
    const directPath = item.path && path.isAbsolute(String(item.path)) ? String(item.path) : '';
    const previewPath = parseFileUrl(item.preview || '');
    const sourcePath = directPath || previewPath;
    if (sourcePath && fs.existsSync(sourcePath)) {
      return isImageFile(sourcePath) ? (cacheImageFile(sourcePath) || sourcePath) : sourcePath;
    }
    const image = nativeImageFromStickyAttachment(item);
    if (!image) return '';
    const buffer = image.toPNG();
    if (!buffer?.length) return '';
    return saveClipboardImageBuffer(buffer, imageHashFromBuffer(buffer));
  }

  function stickyAttachmentFilesForClipboard(attachments = []) {
    const seen = new Set();
    const files = [];
    for (const item of attachments) {
      const filePath = stickyAttachmentFilePathForClipboard(item);
      if (!filePath || seen.has(filePath)) continue;
      seen.add(filePath);
      files.push(filePath);
    }
    return files;
  }

  async function backupStickyDraftToClipboard(payload = {}) {
    const text = copyContent(payload?.content);
    const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
    const attachmentFiles = stickyAttachmentFilesForClipboard(attachments);
    const attachment = attachments.find((item) => item?.kind === 'image');
    const image = nativeImageFromStickyAttachment(attachment);
    if (!text && !image && !attachmentFiles.length) return { ok: false };

    const imageBuffer = image ? image.toPNG() : null;
    const imageHash = imageBuffer?.length ? imageHashFromBuffer(imageBuffer) : '';
    const textDigest = text ? `text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
    const imageDigest = imageHash ? `image:${imageHash}` : '';
    const hasCompositeAttachments = attachmentFiles.length > 1 || attachmentFiles.some((filePath) => !isImageFile(filePath));
    const useFileClipboard = attachmentFiles.length > 0 && (text || hasCompositeAttachments);
    const fileDigest = useFileClipboard
      ? `file:copy:${attachmentFiles.join('|')}${text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : ''}`
      : '';
    if (textDigest) rememberSelfClipboardDigest(textDigest, 4000);
    if (imageDigest) rememberSelfClipboardDigest(imageDigest, 4000);
    if (fileDigest) rememberSelfClipboardDigest(fileDigest, 4000);

    if (useFileClipboard) {
      const copied = await copyFileToClipboard(attachmentFiles, 'copy', text);
      if (!copied) return { ok: false };
    } else {
      const clipboardPayload = {};
      if (text) clipboardPayload.text = text;
      if (image) clipboardPayload.image = image;
      clipboard.write(clipboardPayload);
    }

    lastClipboardDigest = fileDigest || imageDigest || textDigest;
    if (imageDigest && textDigest) rememberSelfClipboardDigest(imageDigest + ':' + textDigest, 4000);

    const data = services.store.loadMutableData();
    if (useFileClipboard) {
      const record = clipboardRecordFromPayload({ type: 'files', files: attachmentFiles, action: 'copy', text });
      if (record) {
        moveExistingClipboardRecordToTop(data, {
          ...record,
          content: text || record.content,
          source: 'sticky-backup',
        }, record.clipboardDigest || fileDigest);
      }
    } else if (text) {
      moveExistingClipboardRecordToTop(data, {
        type: /^https?:\/\//i.test(text.trimStart()) ? 'link' : 'text',
        content: text,
        source: 'sticky-backup',
      }, textDigest);
    }
    if (!useFileClipboard && imageBuffer?.length) {
      const cachedPath = saveClipboardImageBuffer(imageBuffer, imageHash);
      moveExistingClipboardRecordToTop(data, {
        type: 'image',
        content: '图片内容',
        preview: filePreviewUrl(cachedPath),
        files: [cachedPath],
        fileBacked: false,
        cachedImage: true,
        imageHash,
        source: 'sticky-backup',
      }, imageDigest);
    }
    const saved = await services.store.saveRecordsDataDurable(data);
    sendDataChanged(saved);
    return { ok: true, text: !!text, image: !!image, files: attachmentFiles.length };
  }

  function imageClipboardPayload() {
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    const png = image.toPNG();
    const hash = imageHashFromBuffer(png);
    return {
      type: 'image',
      buffer: png,
      hash,
      imageHash: hash,
      text: services.assets.clipboardTextForComposite(),
    };
  }

  function readClipboardSequence() {
    if (process.platform !== 'win32') return Promise.resolve(0);
    const helper = clipboardHelperPath();
    if (process.platform === 'win32' && fs.existsSync(helper)) {
      return new Promise((resolve) => {
        execFile(helper, ['sequence'], {
          windowsHide: true,
          timeout: 1200,
          maxBuffer: 1024,
        }, (_error, stdout) => {
          resolve(Number(String(stdout || '').trim()) || 0);
        });
      });
    }
    return new Promise((resolve) => {
      const script = [
        'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianClipboardSeqOnly { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
        '[Console]::Out.Write([XuanNianClipboardSeqOnly]::GetClipboardSequenceNumber())',
      ].join('\n');
      execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 1500 }, (_error, stdout) => {
        resolve(Number(String(stdout || '').trim()) || 0);
      });
    });
  }

  const cachedImages = new Map();
  function imageHashFromBuffer(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  function saveClipboardImageBuffer(buffer, imageHash = '') {
    if (!buffer?.length) return '';
    const hash = /^[a-f0-9]{64}$/.test(imageHash) ? imageHash : imageHashFromBuffer(buffer);
    const folder = path.join(app.getPath('userData'), 'clipboard-images');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder,'image-' + hash.slice(0,24) + '.png');
    try { fs.writeFileSync(file,buffer,{flag:'wx'}); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const old = fs.lstatSync(file);
      if (!old.isFile() || old.size !== buffer.length || !buffer.equals(fs.readFileSync(file))) {
        const unique = path.join(folder,'image-' + crypto.randomUUID() + '.png');
        fs.writeFileSync(unique,buffer,{flag:'wx'});
        return unique;
      }
    }
    return file;
  }

  function imageVersion(file) {
    if (!file) return '';
    try {
      const stat = fs.statSync(file, {bigint:true,throwIfNoEntry:false});
      if (!stat?.isFile()) return '';
      // A small image or cached copy can be replaced within one Windows clock
      // tick without changing its size. Include its bytes in the cache key.
      const id = [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs];
      if (stat.size <= 64n * 1024n) id.push(imageHashFromBuffer(fs.readFileSync(file)));
      return id.join(':');
    } catch { return ''; }
  }

  // Keep only file identities, paths and digests, never raw pixels. Reusing
  // one image must not keep its old caption or hide a new clipboard event.
  function readImageFile(file, save) {
    const version = imageVersion(file);
    if (!version) return null;
    const existing = cachedImages.get(file);
    if (existing?.version === version && (!save || (existing.copy && imageVersion(existing.path) === existing.copy))) return existing;
    let buffer;
    try {
      const image = nativeImage.createFromPath(file);
      if (image.isEmpty()) return null;
      buffer = image.toPNG();
    } catch { return null; } // A removable drive can disappear during a multi-file copy.
    if (!buffer.length) return null;
    const hash = imageHashFromBuffer(buffer);
    const entry = { version, hash };
    if (save) {
      entry.path = saveClipboardImageBuffer(buffer,hash);
      entry.copy = imageVersion(entry.path);
      cachedImages.set(entry.path,{ ...entry,version:entry.copy });
    }
    cachedImages.set(file,entry);
    trimMapSize(cachedImages,512);
    return entry;
  }

  const cacheImageFile = file => readImageFile(file,true)?.path || '';
  const imageHashFromFile = file => readImageFile(file,false)?.hash || '';
  const imageDigest = (hash,text) => 'image:' + hash + (text ? ':' + textDigestForContent(text) : '');

  async function readSystemImageClipboardPayload() {
    // Sample before reading the pixels. The native READY sequence suppresses
    // an image already on the clipboard at startup without consuming a new copy.
    const sequence = await readClipboardSequence();
    const direct = imageClipboardPayload();
    if (direct) return { ...direct, sequence };
    if (process.platform !== 'win32') return null;
    return new Promise((resolve) => {
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -AssemblyName System.Drawing',
        'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianClipboardSeqImage { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
        '$image = [System.Windows.Forms.Clipboard]::GetImage()',
        'if ($image) {',
        '  $ms = New-Object System.IO.MemoryStream',
        '  $image.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
        '  [Console]::Out.Write("__SEQ__=" + [XuanNianClipboardSeqImage]::GetClipboardSequenceNumber() + "`n")',
        '  if ([System.Windows.Forms.Clipboard]::ContainsText()) {',
        '    $text = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText)',
        '    if (-not [string]::IsNullOrWhiteSpace($text)) { [Console]::Out.Write("__TEXT64__=" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text)) + "`n") }',
        '  }',
        '  [Console]::Out.Write("data:image/png;base64," + [Convert]::ToBase64String($ms.ToArray()))',
        '}',
      ].join('\n');
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, maxBuffer: 25 * 1024 * 1024 }, (error, stdout) => {
        const dataUrl = !error ? String(stdout || '').trim() : '';
        const sequenceMatch = dataUrl.match(/__SEQ__=(\d+)/);
        const textMatch = dataUrl.match(/__TEXT64__=([A-Za-z0-9+/=]+)/);
        const text = textMatch ? copyContent(Buffer.from(textMatch[1], 'base64').toString('utf8')) : '';
        const cleanDataUrl = dataUrl.replace(/__SEQ__=\d+\s*/,'').replace(/__TEXT64__=[A-Za-z0-9+/=]+\s*/,'');
        if (cleanDataUrl.startsWith('data:image/')) {
          const raw = cleanDataUrl.split(',')[1] || cleanDataUrl;
          const buffer = Buffer.from(raw, 'base64');
          const hash = imageHashFromBuffer(buffer);
          resolve({
            type: 'image',
            buffer,
            hash,
            imageHash: hash,
            text,
            sequence: sequenceMatch ? Number(sequenceMatch[1]) || 0 : 0,
          });
          return;
        }
        resolve(null);
      });
    });
  }

  function readFastClipboardPayload() {
    const richPayload = services.assets.readRichHtmlClipboardPayload();
    if (richPayload) return richPayload;
    const formats = availableClipboardFormats();
    if (mayContainFileClipboard(formats) || mayContainImageClipboard(formats)) return null;
    return { type: 'text', text: clipboard.readText() };
  }

  function availableClipboardFormats() {
    try {
      return clipboard.availableFormats().map((format) => String(format || ''));
    } catch {
      return [];
    }
  }

  function mayContainFileClipboard(formats = availableClipboardFormats()) {
    return formats.some(format => /file|drop|shell/i.test(format) || (process.platform === 'darwin' && /uri-list/i.test(format)));
  }

  function mayContainImageClipboard(formats = availableClipboardFormats()) {
    return formats.some((format) => /^image\//i.test(format) || /png|bitmap|dib|image/i.test(format));
  }

  function parseFileClipboardSnapshotOutput(stdout) {
    const lines = String(stdout || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    if (!lines.length || lines.some((line) => line.startsWith('__CHANGED__='))) return null;
    const seqLine = lines.find((line) => line.startsWith('__SEQ__='));
    const sequence = seqLine ? Number(seqLine.split('=')[1] || 0) : 0;
    const effectLine = lines.find((line) => line.startsWith('__DROPEFFECT__='));
    const dropEffect = effectLine ? Number(effectLine.split('=')[1] || 0) : 0;
    const files = lines
      .filter((line) => line.startsWith('__PATH64__='))
      .map((line) => {
        try {
          return Buffer.from(line.slice('__PATH64__='.length), 'base64').toString('utf8');
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    const textLine = lines.find((line) => line.startsWith('__TEXT64__='));
    const text = textLine ? copyContent(Buffer.from(textLine.slice('__TEXT64__='.length), 'base64').toString('utf8')) : '';
    return files.length ? { type: 'files', files, text, action: (dropEffect & 2) ? 'cut' : 'copy', sequence } : null;
  }

  function readFileClipboardPayload() {
    if (process.platform === 'darwin') return readMacFilesFromClipboard();
    if (process.platform !== 'win32') return Promise.resolve(null);
    return new Promise((resolve) => {
      const helper = clipboardHelperPath();
      if (process.platform === 'win32' && fs.existsSync(helper)) {
        execFile(helper, ['read-files'], {
          windowsHide: true,
          timeout: 12000,
          maxBuffer: 6 * 1024 * 1024,
        }, (error, stdout) => {
          if (!error) {
            const payload = parseFileClipboardSnapshotOutput(stdout);
            if (payload) {
              resolve(payload);
              return;
            }
          }
          resolve(null);
        });
        return;
      }
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class XuanNianClipboardSeq { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }\'',
        '$seqStart = [XuanNianClipboardSeq]::GetClipboardSequenceNumber()',
        '$data = [System.Windows.Forms.Clipboard]::GetDataObject()',
        '$dropEffect = 0',
        'if ($data) {',
        '  $effect = $data.GetData("Preferred DropEffect")',
        '  if ($effect -is [System.IO.MemoryStream]) { $bytes = $effect.ToArray(); if ($bytes.Length -ge 4) { $dropEffect = [BitConverter]::ToInt32($bytes, 0) } }',
        '  elseif ($effect -is [byte[]] -and $effect.Length -ge 4) { $dropEffect = [BitConverter]::ToInt32($effect, 0) }',
        '  elseif ($effect -is [int]) { $dropEffect = $effect }',
        '}',
        '[Console]::Out.WriteLine("__DROPEFFECT__=" + $dropEffect)',
        '$allPaths = New-Object System.Collections.Generic.List[string]',
        '$hasFileDrop = $false',
        '$files = [System.Windows.Forms.Clipboard]::GetFileDropList()',
        'if ($files -and $files.Count -gt 0) {',
        '  $hasFileDrop = $true',
        '  $files | ForEach-Object { if ($_ -and (Test-Path -LiteralPath ([string]$_))) { $allPaths.Add([System.IO.Path]::GetFullPath([string]$_)) } }',
        '}',
        'if ($data -and -not $hasFileDrop) {',
        '  foreach ($fmt in @("FileNameW","FileName")) {',
        '    try {',
        '      $value = $data.GetData($fmt)',
        '      if ($value -is [System.Array]) { foreach ($p in $value) { if ($p -and (Test-Path -LiteralPath ([string]$p))) { $allPaths.Add([System.IO.Path]::GetFullPath([string]$p)) } } }',
        '      elseif ($value -and (Test-Path -LiteralPath ([string]$value))) { $allPaths.Add([System.IO.Path]::GetFullPath([string]$value)) }',
        '    } catch {}',
        '  }',
        '}',
        'if ($allPaths.Count -gt 0) {',
        '  $allPaths | Select-Object -Unique | ForEach-Object { [Console]::Out.WriteLine("__PATH64__=" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$_))) }',
        '}',
        'if ([System.Windows.Forms.Clipboard]::ContainsText()) {',
        '  $text = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText)',
        '  if (-not [string]::IsNullOrWhiteSpace($text)) { [Console]::Out.WriteLine("__TEXT64__=" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text))) }',
        '}',
        '$seqEnd = [XuanNianClipboardSeq]::GetClipboardSequenceNumber()',
        'if ($seqStart -ne $seqEnd) { [Console]::Out.WriteLine("__CHANGED__=1"); exit 0 }',
        '[Console]::Out.WriteLine("__SEQ__=" + $seqEnd)',
      ].join('\n');
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (!error && stdout.trim()) {
          const payload = parseFileClipboardSnapshotOutput(stdout);
          if (payload) {
            resolve(payload);
            return;
          }
        }
        resolve(null);
      });
    });
  }

  function uniqueExistingFiles(files = []) {
    const seen = new Set();
    const result = [];
    for (const filePath of normalizeExistingFilePaths(files)) {
      const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(filePath);
    }
    return result;
  }

  async function readClipboardPayload() {
    const formats = availableClipboardFormats();
    const mayHaveFiles = mayContainFileClipboard(formats);
    const mayHaveImages = mayContainImageClipboard(formats);
    const filePayload = mayHaveFiles ? await readFileClipboardPayload() : null;
    const richPayload = services.assets.readRichHtmlClipboardPayload();
    const needsImagePayload = !filePayload?.files?.length && mayHaveImages;
    const imagePayload = needsImagePayload ? await readSystemImageClipboardPayload() : null;
    const text = copyContent(
      filePayload?.text ||
      richPayload?.text ||
      imagePayload?.text ||
      services.assets.clipboardTextForComposite() ||
      ''
    );
    const mergedFiles = uniqueExistingFiles([
      ...(filePayload?.files || []),
      ...(richPayload?.files || []),
    ]);
    if (mergedFiles.length) {
      return {
        type: 'files',
        files: mergedFiles,
        text,
        action: filePayload?.action || richPayload?.action || 'copy',
        sequence: filePayload?.sequence || imagePayload?.sequence || 0,
        composite: !!text,
      };
    }
    if (imagePayload) return { ...imagePayload, text };
    return readFastClipboardPayload();
  }

  function clipboardRecordFromPayload(payload) {
    if (payload?.type === 'files' && payload.files?.length) {
      const files = normalizeExistingFilePaths(payload.files);
      if (!files.length) return null;
      const first = files[0];
      const text = copyContent(payload.text);
      const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
      if (files.every(isImageFile)) {
        const images = files.map(file => readImageFile(file,true));
        const cachedFiles = images.map((image,index) => image?.path || files[index]);
        const imageHash = images.every(Boolean) ? images.map(item => item.hash).join('|') : '';
        return {
          type: 'image',
          content: text || '\u56fe\u7247\u5185\u5bb9',
          preview: filePreviewUrl(cachedFiles[0] || first),
          files: cachedFiles,
          originalFiles: files,
          fileBacked: false,
          cachedImage: true,
          imageHash,
          clipboardAction: payload.action || 'copy',
          clipboardDigest: `image-file:${payload.action || 'copy'}:${files.join('|')}:${imageHash || ''}${textDigestPart}`,
          sizeText: files.length > 1 ? `${files.length} \u4e2a\u56fe\u7247\u6587\u4ef6` : '',
        };
      }
      const storedFiles = files.map((filePath) => (isImageFile(filePath) ? (cacheImageFile(filePath) || filePath) : filePath));
      return {
        type: 'file',
        content: text || storedFiles[0] || first,
        files: storedFiles,
        originalFiles: files,
        fileBacked: true,
        clipboardAction: payload.action || 'copy',
        clipboardDigest: `file:${payload.action || 'copy'}:${files.join('|')}${textDigestPart}`,
        sizeText: files.length > 1 ? `${files.length} \u4e2a\u6587\u4ef6` : '',
      };
    }
    if (payload?.type === 'image' && (payload.buffer || payload.dataUrl)) {
      const text = copyContent(payload.text);
      const raw = String(payload.dataUrl || '').split(',')[1] || '';
      const buffer = payload.buffer ? (Buffer.isBuffer(payload.buffer) ? payload.buffer : Buffer.from(payload.buffer))
        : raw ? Buffer.from(raw, 'base64') : null;
      if (!buffer?.length) return null;
      const imageHash = payload.imageHash || payload.hash || imageHashFromBuffer(buffer);
      const filePath = saveClipboardImageBuffer(buffer, imageHash);
      return {
        type: 'image', content: text || '图片内容', preview: filePreviewUrl(filePath),
        files: [filePath], fileBacked: false, cachedImage: true, imageHash,
        clipboardDigest: imageDigest(imageHash,text),
      };
    }
    const text = copyContent(payload?.text ?? clipboard.readText());
    if (!text) return null;
    return {
      type: /^https?:\/\//i.test(text.trimStart()) ? 'link' : 'text',
      content: text,
      clipboardDigest: `text:${crypto.createHash('sha256').update(text).digest('hex')}`,
    };
  }

  function clipboardDigestFromPayload(payload) {
    if (!payload) return '';
    if (payload?.type === 'files' && payload.files?.length) {
      const files = normalizeExistingFilePaths(payload.files);
      if (!files.length) return '';
      const effect = payload.action || 'copy';
      const images = files.every(isImageFile);
      // Same canonical key as normalizeClipboardRecord for cached image files.
      const hashes = images ? files.map(imageHashFromFile) : [];
      const imageHash = images && hashes.every(Boolean) ? hashes.join('|') : '';
      if (imageHash) return imageDigest(imageHash,copyContent(payload.text));
      const text = copyContent(payload.text);
      const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
      return `${images ? 'image-file' : 'file'}:${effect}:${files.join('|')}${images ? ':' : ''}${textDigestPart}`;
    }
    if (payload?.type === 'image') {
      const hash = payload.imageHash || payload.hash || (payload.buffer ? imageHashFromBuffer(Buffer.isBuffer(payload.buffer) ? payload.buffer : Buffer.from(payload.buffer)) : '');
      const text = copyContent(payload.text);
      const textDigestPart = text ? `:text:${crypto.createHash('sha256').update(text).digest('hex')}` : '';
      if (hash) return `image:${hash}${textDigestPart}`;
      if (payload.dataUrl) return `image:${crypto.createHash('sha256').update(String(payload.dataUrl)).digest('hex')}${textDigestPart}`;
      return '';
    }
    return textDigestForContent(payload.text);
  }

  function seedClipboardDigest(payload) {
    const digest = clipboardDigestFromPayload(payload);
    if (!digest) return;
    lastClipboardDigest = digest;
    if (payload.sequence) {
      lastCapturedClipboardSequence = Number(payload.sequence);
      rememberClipboardSequence(lastCapturedClipboardSequence);
    }
  }

  function sendDataChanged(data) {
    services.sync.broadcastDataRefresh(data, { recordsOnly: true });
  }

  function hasMojibake(value) {
    return /[\u00c3\u00c2\u00e2\u00a5\u00ba\u00bb]/.test(String(value || ''));
  }

  function normalizeClipboardRecord(record) {
    if (!record) return record;
    if (typeof record !== 'object' || Array.isArray(record)) return null;
    if (record.files !== undefined) {
      const files = Array.isArray(record.files) ? record.files.filter(file => typeof file === 'string' && file) : [];
      if (files.length !== record.files?.length || !Array.isArray(record.files)) record = { ...record, files };
    }
    for (const key of ['clipboardDigest', 'imageHash', 'preview', 'sizeText']) {
      if (record[key] !== undefined && typeof record[key] !== 'string') record = { ...record, [key]: '' };
    }
    if (record.type === 'image') {
      const isScreenshot = record.sizeText === '\u622a\u56fe' || (record.files || []).some((filePath) => /screenshots/i.test(String(filePath)));
      let sizeText = record.sizeText || '';
      if (hasMojibake(sizeText)) {
        sizeText = isScreenshot ? '\u622a\u56fe' : ((record.files || []).length > 1 ? `${record.files.length} \u4e2a\u56fe\u7247\u6587\u4ef6` : '');
      }
      let imageHash = record.imageHash || '';
      let preview = record.preview;
      let files = Array.isArray(record.files) ? record.files : [];
      if (/^data:image\//i.test(String(record.preview || ''))) {
        try {
          const buffer = Buffer.from(String(record.preview).split(',')[1] || '', 'base64');
          if (!buffer.length) throw Error('空图片');
          const hash = imageHashFromBuffer(buffer);
          const filePath = saveClipboardImageBuffer(buffer, hash);
          preview = filePreviewUrl(filePath);
          files = [filePath];
          imageHash = hash;
        } catch {}
      }
      if (!imageHash && (record.files || []).length === 1 && isImageFile(record.files[0])) {
        try {
          const stat = fs.statSync(record.files[0]);
          if (stat.size <= 2 * 1024 * 1024) imageHash = imageHashFromFile(record.files[0]);
        } catch {}
      }
      const content = copyContent(record.content);
      const caption = content === '图片内容' ? '' : content;
      const clipboardDigest = imageHash && !record.fileBacked &&
        (!record.clipboardDigest || record.clipboardDigest.startsWith('image-file:'))
        ? imageDigest(imageHash,caption) : record.clipboardDigest;
      const normalizedContent = content || '\u56fe\u7247\u5185\u5bb9';
      return { ...record, content: normalizedContent, preview, files, sizeText, imageHash, clipboardDigest, cachedImage: record.cachedImage || (!record.fileBacked && files.length > 0) };
    }
    if (record.type === 'file' && hasMojibake(record.sizeText)) {
      return { ...record, sizeText: (record.files || []).length > 1 ? `${record.files.length} \u4e2a\u6587\u4ef6` : '' };
    }
    return record;
  }

  // Values are bounded and expire individually. Looking up one sequence
  // never sweeps hundreds of unrelated keys on every clipboard event.
  function remember(map, key, ttl, limit = SELF_CACHE_LIMIT) {
    if (!key) return;
    map.delete(key);
    map.set(key, Date.now() + ttl);
    trimMapSize(map, limit);
  }

  const recent = (map, key) => (map.get(key) || 0) > Date.now();
  const rememberClipboardSequence = value => remember(recentClipboardSequences, Number(value), 60000, RECENT_CACHE_LIMIT);
  const hasRecentClipboardSequence = value => recent(recentClipboardSequences, Number(value));
  const rememberSelfClipboardSequence = (key, ttl = 30000) => remember(selfClipboardSequences, Number(key), ttl);
  const isSelfClipboardSequence = key => recent(selfClipboardSequences, Number(key));
  const rememberSelfClipboardDigest = (key, ttl = 1500) => remember(selfClipboardDigests, key, ttl);
  const isSelfClipboardDigest = key => recent(selfClipboardDigests, key);
  const rememberCompositeTextSuppression = text => remember(compositeTextSuppressions, textDigestForContent(text), 30000);
  const isCompositeTextSuppressed = text => compositeTextSuppressions.size && recent(compositeTextSuppressions, textDigestForContent(text));

  function claimClipboardSequence(sequence) {
    const value = Number(sequence) || 0;
    if (!value) return 0;
    if (
      pendingClipboardSequences.has(value) ||
      hasRecentClipboardSequence(value) ||
      value === lastCapturedClipboardSequence ||
      isSelfClipboardSequence(value)
    ) {
      return 0;
    }
    pendingClipboardSequences.add(value);
    return value;
  }

  async function captureClipboardToData(payload = null, options = {}) {
    const trustedNativePayload = options.trustedNativePayload === true;
    let claimedSequence = 0;
    const initialSequence = Number(payload?.sequence) || (!payload ? await readClipboardSequence().catch(() => 0) : 0);
    if (initialSequence) {
      if (isSelfClipboardSequence(initialSequence)) return false;
      if (!trustedNativePayload) {
        claimedSequence = claimClipboardSequence(initialSequence);
        if (!claimedSequence) return false;
      }
    }
    try {
      payload = payload || await readClipboardPayload();
      if (!payload) return false;
      const sequence = Number(payload?.sequence) || initialSequence || 0;
      if (sequence && isSelfClipboardSequence(sequence)) return false;
      if (sequence && !trustedNativePayload && sequence !== claimedSequence) {
        if (claimedSequence) pendingClipboardSequences.delete(claimedSequence);
        claimedSequence = claimClipboardSequence(sequence);
        if (!claimedSequence) return false;
      }
      const record = normalizeClipboardRecord(clipboardRecordFromPayload(payload));
      if (!record) return false;
      if (!sequence && (record.type === 'text' || record.type === 'link') && isCompositeTextSuppressed(record.content)) {
        return false;
      }
      if (Array.isArray(record.files) && record.files.length && copyContent(record.content)) {
        rememberCompositeTextSuppression(record.content);
      }
      const baseDigest = record.clipboardDigest || `${record.type}:${record.files?.join('|') || record.preview || record.content}`;
      const digest = sequence ? `${baseDigest}:seq:${sequence}` : baseDigest;
      if (sequence && !trustedNativePayload && (hasRecentClipboardSequence(sequence) || sequence === lastCapturedClipboardSequence || isSelfClipboardSequence(sequence))) {
        return false;
      }
      if (isSelfClipboardDigest(baseDigest) || isSelfClipboardDigest(digest)) return false;
      // The native event includes a sequence, while the polling backstop
      // only knows the content. A real new sequence still counts as a copy.
      if (!sequence && baseDigest === lastClipboardDigest.replace(/:seq:\d+$/i, '')) return false;
      const data = services.store.loadMutableData();
      services.focus.pendingCompositePaste = null;
      lastClipboardDigest = digest;
      if (sequence) {
        lastCapturedClipboardSequence = sequence;
        rememberClipboardSequence(sequence);
      }
      moveExistingClipboardRecordToTop(data, record, digest);
      const saved = services.store.saveRecordsData(data);
      sendDataChanged(saved);
      return true;
    } finally {
      if (claimedSequence) pendingClipboardSequences.delete(claimedSequence);
    }
  }

  function handleNativeClipboardSnapshot(line) {
    const parts = String(line || '').trim().split('\t');
    if (parts[0] === 'READY') {
      lastCapturedClipboardSequence = Number(parts[1]) || 0;
      rememberClipboardSequence(lastCapturedClipboardSequence);
      return;
    }
    const sequence = Number(parts[0]) || 0;
    const kind = parts[1] || '';
    const dropEffect = Number(parts[2]) || 0;
    const textPart = parts.find((value) => String(value || '').startsWith('__TEXT64__='));
    const compositeText = textPart
      ? copyContent(Buffer.from(textPart.slice('__TEXT64__='.length), 'base64').toString('utf8'))
      : '';
    if (
      !sequence ||
      sequence === lastCapturedClipboardSequence ||
      pendingClipboardSequences.has(sequence) ||
      hasRecentClipboardSequence(sequence) ||
      isSelfClipboardSequence(sequence)
    ) return;

    if (kind === 'text' && compositeText) {
      captureClipboardToData({ type: 'text', text: compositeText, sequence }).catch(() => {});
      return;
    }
    const nativeFilePayload = kind === 'files' ? (() => {
      const files = normalizeExistingFilePaths(parts.slice(3).filter((value) => !String(value || '').startsWith('__TEXT64__=')).map((value) => {
        try {
          return Buffer.from(value, 'base64').toString('utf8');
        } catch {
          return '';
        }
      }));
      return files.length ? {
        type: 'files',
        files,
        text: compositeText,
        action: (dropEffect & 2) ? 'cut' : 'copy',
        sequence,
      } : null;
    })() : null;

    if (nativeFilePayload) {
      captureClipboardToData(nativeFilePayload, { trustedNativePayload: true }).catch(() => {});
      return;
    }

    const active = generation;
    readClipboardPayload()
      .then((payload) => {
        if (!payload || generation !== active) return;
        const merged = {
          ...payload,
          sequence: Number(payload.sequence) || sequence,
          text: copyContent(payload.text || compositeText),
          action: payload.action || 'copy',
        };
        captureClipboardToData(merged).catch(() => {});
      })
      .catch(() => {});
    return;
  }

  function startNativeClipboardWatcher() {
    if (process.platform !== 'win32') return false;
    const helper = clipboardHelperPath();
    runtimeLog(`startNativeClipboardWatcher helper=${helper} exists=${fs.existsSync(helper)}`);
    if (!fs.existsSync(helper)) return false;

    let child;
    try {
      child = spawn(helper, ['watch'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (error) {
      runtimeLog(`clipboard helper spawn failed: ${error?.message || error}`);
      return false;
    }
    const active = generation;
    clipboardWatcherProcess = child;
    clipboardWatcherBuffer = '';
    child.stdout.setEncoding('utf8');
    clipboardHelperRetryCount = 0;
    child.stdout.on('data', (chunk) => {
      if (active !== generation || clipboardWatcherProcess !== child) return;
      clipboardWatcherBuffer += chunk;
      const lines = clipboardWatcherBuffer.split(/\r?\n/);
      clipboardWatcherBuffer = lines.pop() || '';
      for (const line of lines) handleNativeClipboardSnapshot(line);
    });
    child.on('exit', () => {
      runtimeLog('clipboard helper exited');
      if (clipboardWatcherProcess !== child) return;
      clipboardWatcherProcess = null;
      if (!services.session.isQuitting) setTimeout(() => restartWatcher(active), 800);
    });
    child.on('error', (error) => {
      runtimeLog(`clipboard helper error: ${error?.message || error}`);
      if (clipboardWatcherProcess !== child) return;
      clipboardWatcherProcess = null;
      if (!services.session.isQuitting && !clipboardTimer) startClipboardPollingTimers();
    });
    runtimeLog(`clipboard helper spawned pid=${child.pid || 0}`);
    return true;
  }

  function restartWatcher(active) {
    if (generation === active && !services.session.isQuitting) startClipboardWatcher();
  }

  function startClipboardWatcher() {
    stopClipboardWatcher();
    const active = generation;
    if (startNativeClipboardWatcher()) {
      // READY covers sequence-bearing snapshots. Seed the plain text / HTML
      // backstop too, without inserting the clipboard left over at launch.
      try { seedClipboardDigest(readFastClipboardPayload()); } catch {}
      setTimeout(() => {
        if (active === generation && clipboardWatcherProcess && !services.session.isQuitting) startClipboardPollingTimers({ nativeBackstop: true });
      }, 500);
      return;
    }
    const helperExists = process.platform === 'win32' && fs.existsSync(clipboardHelperPath());
    if (!helperExists && process.platform === 'win32' && app.isPackaged && clipboardHelperRetryCount < 12) {
      clipboardHelperRetryCount += 1;
      runtimeLog(`clipboard helper missing, retry=${clipboardHelperRetryCount}`);
      setTimeout(() => restartWatcher(active), 500);
      return;
    }
    runtimeLog('using fallback clipboard polling');
    readClipboardPayload()
      .then(payload => { if (generation === active) seedClipboardDigest(payload); })
      .catch(() => {})
      .finally(() => {
        if (active === generation && !services.session.isQuitting) startClipboardPollingTimers();
      });
  }

  // An old read may finish after the watcher has been restarted. Never
  // commit it or let it clear the in-flight flag of the replacement watcher.
  const polling = new Map();
  function poll(kind, read) {
    const active = generation;
    if (polling.get(kind) === active) return;
    polling.set(kind, active);
    Promise.resolve().then(read).then(payload => {
      if (payload && active === generation) return captureClipboardToData(payload);
    }).catch(() => {}).finally(() => {
      if (polling.get(kind) === active) polling.delete(kind);
    });
  }

  function pollFileClipboard() {
    if (mayContainFileClipboard()) poll('files', readFileClipboardPayload);
  }

  function pollImageClipboard() {
    const formats = availableClipboardFormats();
    imageClipboardPollCount = (imageClipboardPollCount + 1) % 10;
    if (mayContainFileClipboard(formats)) return;
    if (mayContainImageClipboard(formats) || imageClipboardPollCount === 0) poll('image', readSystemImageClipboardPayload);
  }

  function addClipboardRecord(record) {
    record = normalizeClipboardRecord(record);
    const data = services.store.loadMutableData();
    if (!record) return data.records;
    const digest = record.clipboardDigest || `${record.type}:${record.preview || record.content || Date.now()}`;
    const exists = data.records.some((item) => (
      item.clipboardDigest === digest ||
      (record.type === 'image' && item.type === 'image' && record.content === item.content &&
        ((record.imageHash && item.imageHash === record.imageHash) || (record.preview && item.preview === record.preview)))
    ));
    lastClipboardDigest = digest;
    if (!exists) {
      data.records = [{
        id: `rec_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
        createdAt: Date.now(),
        ...withRecordRetention(record, data.settings),
        clipboardDigest: digest,
      }, ...data.records];
      const saved = services.store.saveRecordsData(data);
      sendDataChanged(saved);
    }
    return data.records;
  }

  ipcMain.handle('clipboard:copyFile', (_event, filePath, action, text) => copyFileToClipboard(filePath, action, text));

  ipcMain.handle('clipboard:readPayload', async (_event, format) => {
    const payload = await readClipboardPayload();
    if (format !== 'dataUrl' || payload?.type !== 'image' || !payload.buffer) return payload;
    const { buffer, ...image } = payload;
    return { ...image, dataUrl: 'data:image/png;base64,' + buffer.toString('base64') };
  });

  ipcMain.handle('clipboard:captureNow', () => captureClipboardToData());

  function copyText(text, ttl = 1200) {
    const value = String(text || '');
    const digest = textDigestForContent(value);
    services.focus.pendingCompositePaste = null;
    clipboard.writeText(value);
    rememberSelfClipboardDigest(digest, ttl);
    lastClipboardDigest = digest;
    // No asynchronous sequence probe here. It can read the *next* external
    // copy and suppress that unrelated item for 30 seconds.
    return true;
  }

  ipcMain.handle('clipboard:copyText', (_event, text) => copyText(text));

  function imageFromCopySource(value = '') {
    const source = String(value || '');
    if (!source) return { image: nativeImage.createEmpty(), sourceFilePath: '' };
    if (/^file:\/\//i.test(source)) {
      const filePath = parseFileUrl(source) || decodeURIComponent(source.replace(/^file:\/\/\/?/i, '')).replace(/\//g, path.sep);
      return { image: nativeImage.createFromPath(filePath), sourceFilePath: filePath };
    }
    if (path.isAbsolute(source)) {
      return { image: nativeImage.createFromPath(source), sourceFilePath: source };
    }
    return { image: nativeImage.createFromDataURL(source), sourceFilePath: '' };
  }

  function saveDragImageSource(value = '', name = '') {
    const { image, sourceFilePath } = imageFromCopySource(value);
    if (sourceFilePath && fs.existsSync(sourceFilePath) && isImageFile(sourceFilePath)) {
      return { filePath: sourceFilePath, image: image && !image.isEmpty() ? image : nativeImage.createFromPath(sourceFilePath) };
    }
    if (!image || image.isEmpty()) return null;
    const buffer = image.toPNG();
    if (!buffer?.length) return null;
    const hash = imageHashFromBuffer(buffer);
    const folder = path.join(app.getPath('userData'), 'drag-images');
    fs.mkdirSync(folder, { recursive: true });
    const base = services.assets.safeBaseName(name || 'image.png');
    const stem = (path.basename(base, path.extname(base)) || 'image').slice(0, 80);
    const filePath = path.join(folder, `${stem}-${hash.slice(0, 12)}.png`);
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buffer);
    return { filePath, image };
  }

  function startStickyImageDrag(event, dataUrl, name) {
    const result = saveDragImageSource(dataUrl, name);
    if (!result?.filePath) return false;
    const icon = result.image.resize({ width: 96, height: 96, quality: 'best' });
    event.sender.startDrag({
      file: result.filePath,
      icon: icon && !icon.isEmpty() ? icon : nativeImage.createFromPath(result.filePath),
    });
    return true;
  }

  ipcMain.on('sticky:startImageDrag', (event, dataUrl, name) => {
    try {
      startStickyImageDrag(event, dataUrl, name);
    } catch (error) {
      runtimeLog(`sticky image drag failed: ${error?.message || error}`);
    }
  });

  ipcMain.handle('clipboard:copyImage', async (_event, dataUrl) => {
    if (!dataUrl) return false;
    const { image } = imageFromCopySource(dataUrl);
    if (image.isEmpty()) return false;
    const buffer = image.toPNG();
    const imageHash = imageHashFromBuffer(buffer);
    const imageDigest = `image:${imageHash}`;
    rememberSelfClipboardDigest(imageDigest, 1200);
    services.focus.pendingCompositePaste = null;
    clipboard.writeImage(image);
    lastClipboardDigest = imageDigest;
    return true;
  });

  return {
    SELF_IMAGE_SUPPRESS_MS, stopClipboardWatcher, copyFileToClipboard,
    backupStickyDraftToClipboard, copyText, readClipboardSequence, saveClipboardImageBuffer,
    imageHashFromBuffer, cacheImageFile, sendDataChanged, normalizeClipboardRecord,
    rememberSelfClipboardDigest, startClipboardWatcher, addClipboardRecord,
  };
};
