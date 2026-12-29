'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
// Dependencies are supplied by the application, including the updater that owns the
// installation cache. Tests exercise the same handlers against isolated files.
module.exports = function createUpdates(services, {
  app, ipcMain, shell, autoUpdater, runtimeLog, sleep, runtime = process, fetchImpl,
  loadUpdater = () => require('electron-updater').autoUpdater,
}) {
  let updateCheckTimer = null;
  let updateCheckInFlight = false;
  let updateDownloadFlight = null;
  let releaseFetch = fetchImpl;
  let installedUpdaterInitialized = false;
  let portableUpdateDownload = null;
  let lastUpdateLogKey = '';
  let lastUpdateBroadcastAt = 0;

  const UPDATE_OWNER = 'wu798998264-crypto';
  const UPDATE_REPO = 'xuannian';
  const UPDATE_REPOSITORY_URL = `https://github.com/${UPDATE_OWNER}/${UPDATE_REPO}`;
  const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
  let updateState = {
    status: 'idle',
    revision: 0,
    currentVersion: app.getVersion(),
    version: '',
    percent: 0,
    message: '',
    releaseNotes: '',
    portable: runtime.platform === 'win32' && !!runtime.env.PORTABLE_EXECUTABLE_FILE,
    manualInstall: false,
    platform: runtime.platform,
    supported: ['win32', 'darwin'].includes(runtime.platform),
    downloadedFile: '',
    retryAction: '',
    repositoryUrl: UPDATE_REPOSITORY_URL,
  };

  function publicUpdateState() {
    return { ...updateState };
  }

  function setUpdateState(patch = {}) {
    const previousStatus = updateState.status;
    const revision = Math.max(0, Number(updateState.revision || 0)) + 1;
    updateState = { ...updateState, ...patch, revision, currentVersion: app.getVersion() };
    const progressBucket = updateState.status === 'downloading' ? Math.floor(Number(updateState.percent || 0) / 10) : '';
    const logKey = `${updateState.status}:${progressBucket}:${updateState.version || ''}:${updateState.status === 'error' ? updateState.message : ''}`;
    if (logKey !== lastUpdateLogKey) {
      lastUpdateLogKey = logKey;
      runtimeLog(`update state ${updateState.status} current=${updateState.currentVersion} next=${updateState.version || '-'} ${updateState.message || ''}`);
    }
    const now = Date.now();
    if (updateState.status === 'downloading' && previousStatus === 'downloading' && Number(updateState.percent || 0) < 100 && now - lastUpdateBroadcastAt < 120) {
      return publicUpdateState();
    }
    lastUpdateBroadcastAt = now;
    if (services.windows.mainWindow && !services.windows.mainWindow.isDestroyed() && !services.windows.mainWindow.webContents.isDestroyed()) {
      services.windows.mainWindow.webContents.send('update:state', publicUpdateState());
    }
    return publicUpdateState();
  }

  function normalizeReleaseNotes(notes) {
    if (Array.isArray(notes)) return notes.map((item) => item?.note || item?.version || '').filter(Boolean).join('\n');
    return String(notes || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function isTransientUpdateError(error) {
    const message = String(error?.message || error || '');
    return error?.retryable === true || /连接中断|超时|ERR_CONNECTION_|ECONNRESET|EAI_AGAIN|ETIMEDOUT|ESOCKETTIMEDOUT|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|socket hang up|network error|timeout|timed out|HTTP (?:408|429|50[0234])\b/i.test(message);
  }

  function formatUpdateError(error, phase = 'check') {
    if (error?.code === 'ENOSPC') return '磁盘空间不足，请清理空间后重试下载。';
    if (['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) return '更新文件被占用或无法写入，请关闭文件后重试。';
    if (/sha512|checksum|完整性|摘要/i.test(error?.message)) return '安装包校验失败，已阻止安装。请重新下载。';
    if (isTransientUpdateError(error)) {
      return phase === 'download'
        ? '网络连接中断，请点击“重试下载”继续。'
        : '连接更新服务器失败，请稍后重试。';
    }
    return phase === 'download' ? '下载更新失败，请重试或前往正式版下载页。' : '暂时无法获取更新信息，请重试或前往正式版下载页。';
  }

  const { stableVersion, isNewerRelease } = require('../release-version');

  function hasKnownAppUpdate(state = updateState) {
    return !!state?.version && isNewerRelease(state.version, app.getVersion());
  }

  const { downloadReleaseFile, createElectronReleaseFetch } = require('../release-download.cjs');

  function fetchUpdate(url, options) {
    if (releaseFetch) return releaseFetch(url, options);
    const {net, session} = require('electron');
    releaseFetch ??= createElectronReleaseFetch(net, session.fromPartition('xuannian-release', {cache:false}));
    return releaseFetch(url, options);
  }

  const { latest: latestReleaseFeed, manualRelease, windowsInstaller, verifyDownloaded } = require('../release-feed.cjs');
  let installerAsset = null;

  // electron-updater still validates the signature and owns caching and installation.
  // Keep partials outside its pending directory, which it clears on a network error.
  function enableResumableInstaller(updater) {
    if (runtime.platform !== 'win32' || !updater.httpExecutor) return;
    const executor = updater.httpExecutor;
    const original = executor.download.bind(executor);
    executor.download = async (url, destination, options) => {
      const asset = installerAsset;
      if (!asset || ![asset.url, latestReleaseFeed + asset.name].includes(url.href)) return original(url, destination, options);
      const digest = Buffer.from(options.sha512 || '', 'base64').toString('hex');
      if (asset.digest !== digest) throw Error('安装包摘要与发布清单不一致');

      const directory = path.join(path.dirname(path.dirname(destination)), 'release-transfer');
      await fs.promises.mkdir(directory,{recursive:true});
      const verified = path.join(directory, digest + '.exe');
      const controller = new AbortController();
      const cancel = () => controller.abort(new Error('cancelled'));
      options.cancellationToken.onCancel(cancel);
      let previous = 0;
      try {
        const downloaded = await downloadReleaseFile({url:asset.url, destination:verified, allowNumbered:true, size:asset.size, digest, algorithm:'sha512',
          attempts:1, fetchImpl:fetchUpdate, signal:controller.signal, onProgress:transferred=>{
            options.onProgress?.({total:asset.size,transferred,percent:100*transferred/asset.size,delta:Math.max(0,transferred-previous),bytesPerSecond:0});
            previous=transferred;
          }});
        controller.signal.throwIfAborted();
        await fs.promises.rename(downloaded,destination);
        return destination;
      } finally {
        options.cancellationToken.removeListener('cancel',cancel);
      }
    };
  }

  function hasTrustedMacSignature() {
    if (runtime.platform !== 'darwin' || !app.isPackaged) return false;
    try {
      const result = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', runtime.execPath], { encoding: 'utf8' });
      const details = `${result.stdout || ''}\n${result.stderr || ''}`;
      return /Authority=Developer ID Application/i.test(details) && !/Signature=adhoc/i.test(details);
    } catch {
      return false;
    }
  }

  async function checkManualPackageUpdate() {
    const { version, asset, notes } = await manualRelease({
      fetchImpl: fetchUpdate, platform: runtime.platform,
      arch: app.runningUnderARM64Translation ? 'arm64' : runtime.arch,
      newer: version => isNewerRelease(version, app.getVersion()),
    });
    portableUpdateDownload = asset || null;
    if (!asset) return setUpdateState({ status: 'current', version: '', percent: 0, message: '当前已是最新版本', releaseNotes: '', downloadedFile: '' });
    return setUpdateState({ status: 'available', version, percent: 0, message: '发现新版本 ' + version,
      releaseNotes: normalizeReleaseNotes(notes), downloadedFile: '', retryAction: '' });
  }

  function initializeInstalledUpdater() {
    if (installedUpdaterInitialized) return;
    // Only installed clients need the native updater. Load it on the first
    // actual check, after startup, and let a later check retry a failed load.
    autoUpdater ??= loadUpdater();
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    // A full installer uses one stable transfer. Differential updates generate
    // many range requests and are much more likely to fail on unstable routes.
    autoUpdater.disableDifferentialDownload = true;
    enableResumableInstaller(autoUpdater);
    autoUpdater.disableWebInstaller = true;
    autoUpdater.logger = {
      info: (message) => runtimeLog(`updater ${message}`),
      warn: (message) => runtimeLog(`updater warning ${message}`),
      error: (message) => runtimeLog(`updater error ${message}`),
      debug: (message) => runtimeLog(`updater debug ${message}`),
    };
    autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking', message: '正在检查更新…', percent: 0, retryAction: '' }));
    autoUpdater.on('update-available', info => {
      const version = stableVersion(info?.version);
      if (!isNewerRelease(version, app.getVersion())) throw Error('更新清单没有更高的正式版本');
      if (runtime.platform === 'win32') installerAsset = windowsInstaller(info);
      setUpdateState({ status: 'available', version, message: '发现新版本 ' + version,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes), percent: 0, downloadedFile: '', retryAction: '' });
    });
    autoUpdater.on('update-not-available', () => setUpdateState({ status: 'current', version: '', message: '当前已是最新版本', releaseNotes: '', percent: 0, downloadedFile: '', retryAction: '' }));
    autoUpdater.on('download-progress', (progress) => setUpdateState({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Number(progress?.percent || 0))),
      message: '正在下载更新…',
      retryAction: '',
    }));
    autoUpdater.on('update-downloaded', (info) => setUpdateState({
      status: 'downloaded',
      downloadedFile: info?.downloadedFile || '',
      version: info?.version || updateState.version,
      percent: 100,
      message: '更新已下载。请保存编辑内容后点击“重启并安装”。',
      retryAction: '',
    }));
    autoUpdater.on('error', (error) => {
      if (updateCheckInFlight || updateDownloadFlight) return; // Report only after both routes or all attempts fail.
      if (launchPending && services.session.isQuitting) {
        launchPending = false;
        services.session.isQuitting = false;
        services.clipboard.startClipboardWatcher();
        setUpdateState({ status:'error', retryAction:'download', downloadedFile:'', message:'无法启动安装程序，请重新下载后重试。' });
        return;
      }
      const retryAction = updateState.status === 'downloading' || updateState.retryAction === 'download' ? 'download' : 'check';
      setUpdateState({ status: 'error', retryAction, message: formatUpdateError(error, retryAction) });
    });
    installedUpdaterInitialized = true;
  }

  async function checkForAppUpdates() {
    if (!app.isPackaged || !updateState.supported) {
      return setUpdateState({ status: 'current', message: app.isPackaged ? '当前系统暂不支持自动更新' : '开发预览版不检查更新' });
    }
    if (updateCheckInFlight || updateDownloadFlight || installingUpdate || ['downloading','downloaded'].includes(updateState.status)) return publicUpdateState();
    updateCheckInFlight = true;
    const previous = publicUpdateState();
    setUpdateState({ status: 'checking', version: '', releaseNotes: '', downloadedFile: '', retryAction: '', message: '正在检查更新…', percent: 0 });
    try {
      if (updateState.manualInstall) {
        return await checkManualPackageUpdate();
      }
      initializeInstalledUpdater();
      try {
        await autoUpdater.checkForUpdates();
      } catch (error) {
        // A feed or tag endpoint can be unavailable while the published
        // versioned assets and latest.yml are still reachable.
        runtimeLog('update feed unavailable, retrying with the public release manifest');
        autoUpdater.setFeedURL({ provider: 'generic', url: latestReleaseFeed, useMultipleRangeRequest: false });
        try {
          await autoUpdater.checkForUpdates();
        } finally {
          autoUpdater.setFeedURL({ provider:'github', owner:UPDATE_OWNER, repo:UPDATE_REPO });
        }
      }
      return publicUpdateState();
    } catch (error) {
      if (hasKnownAppUpdate(previous)) {
        const { revision, ...restore } = previous;
        return setUpdateState(restore);
      }
      return setUpdateState({ status: 'error', retryAction: 'check', message: formatUpdateError(error, 'check') });
    } finally {
      updateCheckInFlight = false;
    }
  }

  function downloadAppUpdate() {
    if (updateCheckInFlight || installingUpdate) return Promise.resolve(publicUpdateState());
    if (!updateDownloadFlight) updateDownloadFlight = runAppDownload().finally(()=>{updateDownloadFlight=null;});
    return updateDownloadFlight;
  }

  async function runAppDownload() {
    if (updateState.status === 'downloaded') return publicUpdateState();
    const retryingDownload = updateState.status === 'error' && updateState.retryAction === 'download' && !!updateState.version;
    if (updateState.status !== 'available' && !retryingDownload && !hasKnownAppUpdate()) return checkForAppUpdates();
    try {
      setUpdateState({ status: 'downloading', retryAction: 'download', message: retryingDownload ? '正在重试下载…' : '正在下载更新…', percent: 0 });
      if (updateState.manualInstall) {
        if (!portableUpdateDownload?.url) throw new Error('更新地址已失效，请重新检查更新');
        const folder = app.getPath('downloads');
        await fs.promises.mkdir(folder, { recursive:true });
        const destination = await downloadReleaseFile({...portableUpdateDownload,
          destination:path.join(folder, portableUpdateDownload.name), allowNumbered:true, fetchImpl:fetchUpdate, onProgress:bytes=>{
          setUpdateState({status:'downloading',percent:100*bytes/portableUpdateDownload.size,message:runtime.platform==='darwin'?'正在下载 macOS 更新…':'正在下载 Windows 便携版更新…'});
        }});
        return setUpdateState({
          status: 'downloaded',
          percent: 100,
          downloadedFile: destination,
          message: runtime.platform === 'darwin' ? 'macOS 更新已下载，可以打开安装包' : '便携版更新已下载，请关闭当前版本后运行新文件',
          retryAction: '',
        });
      }
      initializeInstalledUpdater();
      const attempts = 3;
      let lastError = null;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          await autoUpdater.downloadUpdate();
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (!isTransientUpdateError(error) || attempt === attempts - 1) throw error;
          setUpdateState({ status: 'downloading', retryAction: 'download', message: '网络连接中断，正在自动重试…' });
          await sleep(1000);
        }
      }
      if (lastError) throw lastError;
      return publicUpdateState();
    } catch (error) {
      return setUpdateState({ status: 'error', retryAction: 'download', message: formatUpdateError(error, 'download') });
    }
  }

  let installingUpdate = false;
  let launchPending = false;
  async function installAppUpdate() {
    if (updateState.status !== 'downloaded' || installingUpdate || launchPending) return false;
    installingUpdate = true;
    const automatic = !updateState.manualInstall;
    let watcherStopped = false;
    try {
      if (updateState.manualInstall || runtime.platform === 'win32') {
        const asset = updateState.manualInstall ? portableUpdateDownload : installerAsset;
        const file = updateState.manualInstall ? updateState.downloadedFile : autoUpdater.installerPath;
        const valid = asset?.version === updateState.version && file === updateState.downloadedFile &&
          await verifyDownloaded(file,asset).catch(()=>false);
        if (!valid) {
          if (automatic) await autoUpdater.downloadedUpdateHelper?.clear().catch(()=>{});
          setUpdateState({ status:'error', retryAction:'download', percent:0, downloadedFile:'',
            message:'安装包已移走或校验失败，请重新下载。' });
          return false;
        }
      }
      // A folder migration can retarget both writers while this install waits.
      // Allow it to settle before taking the snapshot, with the watcher still on.
      const preferences = services.shortcuts?.preferences;
      if (preferences?.isSaving()) {
        let timer;
        try {
          await Promise.race([preferences.flush(), new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('设置仍在保存')), 15000);
          })]);
        } finally { clearTimeout(timer); }
      }
      if (automatic) { services.clipboard.stopClipboardWatcher(); watcherStopped = true; }
      await services.store.flushDataWrites(15000);
      if (preferences?.isSaving() || services.store.dataWriter.hasPending() || services.store.recordsWriter.hasPending()) throw new Error('仍有资料等待保存');
      return await launchAppUpdate();
    } catch (error) {
      runtimeLog('update postponed: ' + error.message);
      launchPending = false;
      services.session.isQuitting = false;
      if (watcherStopped) services.clipboard.startClipboardWatcher();
      setUpdateState({ status: 'downloaded', message: '已暂停更新，请确认资料保存完成、存储目录可用后重试。' });
      return false;
    } finally {
      installingUpdate = false;
    }
  }

  async function launchAppUpdate() {
    if (updateState.manualInstall) {
      if (runtime.platform === 'darwin' && !await shell.openPath(updateState.downloadedFile)) return true;
      shell.showItemInFolder(updateState.downloadedFile);
      if (runtime.platform === 'darwin') {
        setUpdateState({status:'downloaded',message:'未能自动打开 DMG，已在访达中定位安装包，请手动打开。'});
        return false;
      }
      return true;
    }
    services.migration.backupStartupData(services.store.storageFileForData(services.store.loadData({ clone: false })), true);
    launchPending = true;
    services.session.isQuitting = true;
    autoUpdater.quitAndInstall(runtime.platform === 'win32', true);
    return services.session.isQuitting;
  }

  function initializeAutoUpdater() {
    const portable = runtime.platform === 'win32' && !!runtime.env.PORTABLE_EXECUTABLE_FILE;
    const manualInstall = portable || (runtime.platform === 'darwin' && !hasTrustedMacSignature());
    updateState = { ...updateState, currentVersion: app.getVersion(), portable, manualInstall };
    if (!app.isPackaged || !updateState.supported) return;
    // No forced exit. Once the user requests installation, the verified
    // Windows setup restarts the application after the backup check.
    const scheduledCheck = async () => {
      if (services.session.isQuitting) return;
      const state = await checkForAppUpdates();
      if (services.session.isQuitting) return;
      const wait = state.status === 'error' && state.retryAction === 'check' ? 5 * 60 * 1000 : UPDATE_CHECK_INTERVAL_MS;
      updateCheckTimer = setTimeout(scheduledCheck, wait);
      updateCheckTimer.unref?.();
    };
    updateCheckTimer = setTimeout(scheduledCheck, 12000);
    updateCheckTimer.unref?.();
  }

  ipcMain.handle('update:getState', () => publicUpdateState());
  ipcMain.handle('update:check', () => checkForAppUpdates());
  ipcMain.handle('update:download', () => downloadAppUpdate());
  ipcMain.handle('update:install', () => installAppUpdate());

  return {
    initializeAutoUpdater, publicUpdateState, checkForAppUpdates, downloadAppUpdate, installAppUpdate,
    dispose() { clearTimeout(updateCheckTimer); updateCheckTimer = null; },
  };
};
