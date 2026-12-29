'use strict';

// The public feed, the updater and both update indicators use one stable channel.
function stableVersion(value) {
  const version = typeof value === 'string' ? value.replace(/^v/i, '') : '';
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version) ||
      !version.split('.').every(n => Number.isSafeInteger(Number(n)))) {
    throw Error('未取得有效的正式版本号');
  }
  return version;
}

function isNewerRelease(version, current) {
  try {
    const a = stableVersion(version).split('.').map(Number);
    const b = stableVersion(current).split('.').map(Number);
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  } catch { /* Invalid or prerelease versions cannot advertise a stable update. */ }
  return false;
}

if (typeof module !== 'undefined') module.exports = { stableVersion, isNewerRelease };
