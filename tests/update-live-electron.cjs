'use strict';
// Opt-in network test. Use the real update handlers, isolated caches and a
// simulated previous app version. Never run an installer or touch real user data.
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm'), os=require('node:os');
const {createRequire}=require('node:module');
const {app,net,session}=require('electron');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'xuannian-feed-'));
app.setPath('userData',root);
app.setPath('sessionData',root);
const bundle=process.env.XUANNIAN_TEST_BUNDLE || path.resolve(__dirname,'..');
const entry=path.join(bundle,'src/main.js');
const local=createRequire(entry);
const [current,expected]=process.argv.slice(2,4);
for(const value of [current,expected])assert.match(value,/^\d+\.\d+\.\d+$/);
const cache=process.env.XUANNIAN_TEST_UPDATE_CACHE || root;
app.setVersion(current);
const {NsisUpdater}=local('electron-updater');
const updater=new NsisUpdater();
updater.forceDevUpdateConfig=true;
const config=path.join(root,'app-update.yml');
const packagedConfig=path.resolve(path.dirname(bundle),'app-update.yml');
if(bundle.endsWith('.asar'))fs.copyFileSync(packagedConfig,config);
else fs.writeFileSync(config,'provider: github\nowner: wu798998264-crypto\nrepo: xuannian\nupdaterCacheDirName: xuannian-updater\n');
updater.updateConfigPath=config;
Object.defineProperty(updater.app,'baseCachePath',{get:()=>cache});
updater.quitAndInstall=()=>{throw Error('Live test must never install')};
const validate=async()=>{
  await app.whenReady();
  const main=fs.readFileSync(entry,'utf8');
  const updateCode=main.slice(main.indexOf('function publicUpdateState()'),main.indexOf("process.on('uncaughtException'"));
  const setup=main.slice(main.indexOf('let updateCheckTimer'),main.indexOf('let alwaysOnTop'));
  const state=main.slice(main.indexOf('const UPDATE_OWNER'),main.indexOf('function configureStableUserDataPath'));
  const sandbox={require:local,fs,path,process,net,session,Buffer,URL,AbortSignal,AbortController,Promise,console,
    app:{isPackaged:true,getVersion:()=>current,getPath:()=>root},mainWindow:null,autoUpdater:updater,
    isQuitting:false,setTimeout,clearTimeout,sleep:ms=>new Promise(r=>setTimeout(r,ms)),
    runtimeLog:message=>{
      if(message.startsWith('update state') || message.startsWith('update feed')) console.log(message.slice(0,135));
      if(message.startsWith('updater error')) console.log(message.split('\n')[0].split('?')[0].slice(0,160));
    }};
  vm.runInNewContext(setup+state+updateCode,sandbox);
  if(process.argv.includes('--fallback')){
    const original=updater.checkForUpdates.bind(updater);
    updater.checkForUpdates=()=>{updater.checkForUpdates=original;throw Error('Simulated outage on first endpoint');};
  }
  const result=await sandbox.checkForAppUpdates();
  if(current===expected)assert.equal(result.status,'current',result.message);
  else{
    assert.equal(result.status,'available',result.message);
    assert.equal(result.version,expected);
    assert.equal(updater.updateInfoAndProvider.info.files[0].url,'XuanNian-'+expected+'-Setup.exe');
    if(!process.argv.includes('--check-only')){
      const final=await sandbox.downloadAppUpdate();
      assert.equal(final.status,'downloaded',final.message);
      const file=updater.installerPath;
      assert.equal(path.basename(file),'XuanNian-'+expected+'-Setup.exe');
      assert.equal(path.relative(cache,file).startsWith('..'),false);
      const manifest=updater.updateInfoAndProvider.info.files[0];
      assert.equal(fs.statSync(file).size,manifest.size);
      const hash=require('node:crypto').createHash('sha512');
      for await(const chunk of fs.createReadStream(file))hash.update(chunk);
      assert.equal(hash.digest('base64'),manifest.sha512);
      console.log('VERIFIED_INSTALLER',path.basename(file),manifest.size);
    }
  }
  const feed=require('../src/release-feed.cjs');
  const {createElectronReleaseFetch}=require('../src/release-download.cjs');
  const fetchImpl=createElectronReleaseFetch(net,session.fromPartition('xn-feed-probe',{cache:false}));
  for(const [platform,arch] of [['darwin','arm64'],['darwin','x64'],['win32','x64']]){
    const release=await feed.manualRelease({platform,arch,newer:()=>true,fetchImpl});
    assert.equal(release.version,expected);
    console.log('VERIFIED_FEED',platform,arch,release.asset.name,release.asset.size,release.asset.algorithm);
  }
  console.log('LIVE_UPDATE_OK',current,expected);
};
const done=code=>{if(cache!==root)console.log('Isolated installer cache retained');app.exit(code);};
validate().then(()=>done(0),e=>{console.error(String(e.stack).split('?')[0].slice(0,650));done(1);});
setTimeout(()=>done(2),12*60*1000).unref();
