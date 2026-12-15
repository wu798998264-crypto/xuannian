'use strict';
const yaml = require('js-yaml');
const { matches } = require('./release-download.cjs');
const repo = 'wu798998264-crypto/xuannian';
const releaseBase = 'https://github.com/' + repo + '/releases';
const latest = releaseBase + '/latest/download/';
const versionPattern = /^\d+\.\d+\.\d+$/;
const validSize = n => Number.isSafeInteger(n) && n > 0 && n <= 2 * 1024 ** 3;
const allowedHosts = new Set(['github.com', 'api.github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

function stableVersion(raw) {
  const version = String(raw || '').replace(/^v/, '');
  if (!versionPattern.test(version)) throw Error('未取得有效的正式版本号');
  return version;
}
function makePackage(version, suffix, item, fromApi = false) {
  const name = 'XuanNian-' + stableVersion(version) + '-' + suffix;
  const url = releaseBase + '/download/v' + version + '/' + name;
  if (!item || !validSize(item.size)) throw Error('发布清单没有可用的 ' + suffix + ' 更新包');
  if (fromApi) {
    const checksum = /^sha256:([a-f0-9]{64})$/i.exec(item.digest || '');
    if (!checksum || item.name !== name || item.browser_download_url !== url || (item.state && item.state !== 'uploaded')) {
      throw Error('发布文件的版本、地址或摘要不匹配');
    }
    return { version, name, url, size:item.size, algorithm:'sha256', digest:checksum[1].toLowerCase() };
  }
  if (item.url !== name || !/^[a-zA-Z0-9+/]{86}==$/.test(item.sha512 || '')) throw Error('更新清单校验信息无效');
  return { version, name, url, size:item.size, algorithm:'sha512', digest:Buffer.from(item.sha512,'base64').toString('hex') };
}

function windowsInstaller(info) {
  const version = stableVersion(info?.version);
  if ((info.tag && info.tag !== 'v' + version) || info.packages || info.files?.length !== 1) throw Error('Windows 安装版更新清单不匹配');
  return makePackage(version, 'Setup.exe', info.files[0]);
}

async function readMetadata(fetchImpl, url, fromApi) {
  const signal = AbortSignal.timeout(16000);
  for (let i=0; i<6; i++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port || !allowedHosts.has(target.hostname)) {
      throw Error('更新清单跳转地址无效');
    }
    const response = await fetchImpl(target.href, {signal, redirect:'manual', headers:{
      Accept:fromApi ? 'application/vnd.github+json' : 'application/octet-stream',
      'Cache-Control':'no-cache',
    }});
    if (response.status !== 200) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if ([301,302,303,307,308].includes(response.status) && location) {
        url = new URL(location, target).href;
        continue;
      }
      throw Error('更新服务返回 HTTP ' + response.status);
    }
    const chunks=[];
    let length=0;
    for await (const bytes of response.body) {
      length+=bytes.length;
      if (length>1024*1024) throw Error('更新清单超出大小限制');
      chunks.push(bytes);
    }
    const text=Buffer.concat(chunks).toString('utf8');
    return fromApi ? JSON.parse(text) : yaml.load(text, {schema:yaml.JSON_SCHEMA});
  }
  throw Error('更新清单跳转次数过多');
}

// Public release manifests remain available even when the REST API is rate-limited.
// Fetch the exact version's asset; "latest" can change during a long download.
async function manualRelease({fetchImpl, platform, arch, newer}) {
  const mac = platform === 'darwin';
  const suffix = mac ? (arch === 'arm64' ? 'arm64.dmg' : 'x64.dmg') : 'Portable.exe';
  for (const fromApi of [false, true]) {
    try {
      const endpoint = fromApi ? 'https://api.github.com/repos/' + repo + '/releases/latest'
        : latest + (mac ? 'latest-mac.yml' : 'latest.yml');
      const metadata = await readMetadata(fetchImpl, endpoint, fromApi);
      if (metadata?.draft || metadata?.prerelease) throw Error('尚未发布正式版');
      const version = stableVersion(fromApi ? metadata.tag_name : metadata?.version);
      if (!newer(version)) return {version};
      const name = 'XuanNian-' + version + '-' + suffix;
      const item = fromApi ? metadata.assets?.find(a=>a.name===name)
        : mac ? metadata.files?.find(a=>a.url===name)
        : { url:name, size:metadata.portableSize, sha512:metadata.portableSha512 };
      return {version, notes:fromApi ? metadata.body : metadata.releaseNotes,
        asset:makePackage(version,suffix,item,fromApi)};
    } catch (error) {
      if (fromApi) throw error;
    }
  }
}

async function verifyDownloaded(file, asset) {
  if (!file || !asset) return false;
  return matches(file, asset.size, asset.algorithm, asset.digest);
}

module.exports = { latest, manualRelease, windowsInstaller, verifyDownloaded };
