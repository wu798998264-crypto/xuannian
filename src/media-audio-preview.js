'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');

// Only used after Chromium rejects the local audio. Never allow playlists,
// network protocols or arbitrary input options. The original stays untouched.
const demuxer = new Map([
  ['.aiff','aiff'], ['.wma','asf'], ['.ape','ape'], ['.aac','aac'], ['.wav','wav'],
  ['.flac','flac'], ['.m4a','mov'], ['.ogg','ogg'], ['.oga','ogg'], ['.opus','ogg'], ['.mp3','mp3'],
]);
const limit = 256 * 1024 * 1024;

function createAudioPreview() {
  let active;
  const clean = job => {
    if (!job) return;
    try { fs.unlinkSync(job.output); } catch {}
    try { fs.rmdirSync(job.directory); } catch {} // Never remove unknown files.
  };
  function release() {
    const job = active;
    active = null;
    if (!job) return;
    if (job.child) job.child.kill();
    clean(job);
  }
  async function prepare(file, ffmpeg, temp) {
    const format = demuxer.get(path.extname(file).toLowerCase());
    if (!format || !ffmpeg || !fs.existsSync(ffmpeg)) return { ok: false };
    release();
    const directory = fs.mkdtempSync(path.join(temp,'xuannian-audio-'));
    const output = path.join(directory,'preview.mp3');
    const job = active = { directory, output };
    try {
      await new Promise((resolve,reject) => {
        job.child = execFile(ffmpeg, [
          '-nostdin','-hide_banner','-loglevel','error','-xerror','-protocol_whitelist','file',
          '-f',format,'-i',file,'-map','0:a:0','-map_metadata','-1','-vn','-sn','-dn',
          '-ac','2','-ar','44100','-c:a','libmp3lame','-b:a','192k','-fs',String(limit),'-n',output,
        ], { windowsHide: true, timeout: 90000, maxBuffer: 65536 }, error => error ? reject(error) : resolve());
      });
      job.child = null;
      const size = fs.statSync(output).size;
      if (active !== job || !size || size >= limit - 4096) throw Error('Audio preview unavailable');
      return { ok: true, url: pathToFileURL(output).href };
    } catch {
      if (active === job) active = null;
      clean(job);
      return { ok: false, reason: '无法解码音频，请尝试“打开文件”' };
    }
  }
  return { prepare, release };
}

module.exports = { createAudioPreview };
