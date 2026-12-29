'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { CancellationToken } = require('builder-util-runtime');
const { downloadReleaseFile } = require('../src/release-download.cjs');
const feed = require('../src/release-feed.cjs');
const { stableVersion, isNewerRelease } = require('../src/release-version');
const createUpdates = require('../src/main/updates');
const repo = 'https://github.com/wu798998264-crypto/xuannian/releases';
const bytes = Buffer.from('test release bytes, never launched');
const sha512 = createHash('sha512').update(bytes).digest('base64');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const version = '10.0.0';
const portable = 'XuanNian-10.0.0-Portable.exe';
const make = suffix => ({url:'XuanNian-'+version+'-'+suffix,size:bytes.length,sha512});
const win = {version,files:[make('Setup.exe')],portableSize:bytes.length,portableSha512:sha512};
const mac = {version,files:['x64.zip','arm64.zip','x64.dmg','arm64.dmg'].map(make)};
const root = fs.mkdtempSync(path.join(os.tmpdir(),'xuannian-update-test-'));

async function exercise(platform,arch,manual) {
  const dir = fs.mkdtempSync(path.join(root,'profile-'));
  const name = platform==='darwin' ? make(arch+'.dmg').url : manual ? portable : win.files[0].url;
  const url = repo+'/download/v'+version+'/'+name;
  const destination = path.join(dir,'pending',name);
  fs.mkdirSync(path.dirname(destination));
  const updater = new EventEmitter();
  const calls = [], launches = [], checks = [], events = [];
  let saved = true, stopped = false, backupFails = false;
  const token = new CancellationToken();
  updater.httpExecutor={download:async()=>{throw Error('unexpected transfer')}};
  updater.setFeedURL=({provider})=>checks.push(provider);
  updater.checkForUpdates=async()=>{
    updater.emit('checking-for-update');
    if(!checks.length) {
      const error=Error('feed unavailable');
      updater.emit('error',error);
      throw error;
    }
    updater.emit('update-available',win);
  };
  updater.downloadedUpdateHelper={clear:async()=>{fs.rmSync(destination,{force:true});}};
  updater.downloadUpdate=async()=>{
    await updater.httpExecutor.download(new URL(feed.latest+name),destination,{sha512,cancellationToken:token,
      onProgress:p=>updater.emit('download-progress',p)});
    updater.installerPath=destination;
    updater.emit('update-downloaded',{version,downloadedFile:destination});
  };
  updater.quitAndInstall=(silent,reopen)=>launches.push([silent,reopen]);
  const fetchUpdate=async(target,options)=>{
    if(target.startsWith(feed.latest)){
      checks.push('manifest');
      return Response.json(platform==='darwin'?mac:win);
    }
    assert.equal(target,url);
    calls.push(options.headers.Range||'');
    if(calls.length===1)return new Response(bytes.subarray(0,9));
    if(calls.length===2)return new Response(bytes.subarray(9),{status:206,headers:{'Content-Range':'bytes 9-'+(bytes.length-1)+'/'+bytes.length}});
    return new Response(bytes);
  };
  let migrating = false, flushes = 0, loads = 0;
  const ctx = createUpdates({
    session: { isQuitting: false }, windows: { mainWindow: null },
    shortcuts: { preferences: {
      isSaving: () => migrating,
      async flush() { assert(!stopped); flushes++; },
    } },
    clipboard: { stopClipboardWatcher: () => { stopped = true; }, startClipboardWatcher: () => { stopped = false; } },
    store: { flushDataWrites: async () => {}, dataWriter: { hasPending: () => !saved },
      recordsWriter: { hasPending: () => false }, loadData: () => ({}), storageFileForData: () => '' },
    migration: { backupStartupData(_file, required) {
      assert.equal(required,true);
      if (backupFails) throw Object.assign(Error('drive full'), {code:'ENOSPC'});
    } },
  }, {
    ipcMain: { handle() {} }, loadUpdater: () => { loads++; return updater; }, fetchImpl: fetchUpdate, sleep: async () => {},
    app: { getVersion: () => '9.3.4', getPath: () => dir, isPackaged: true },
    runtime: { platform, arch, env: manual && platform === 'win32' ? { PORTABLE_EXECUTABLE_FILE: portable } : {} },
    runtimeLog: line => events.push(line),
    shell: { openPath: async file => { launches.push(file); return ''; }, showItemInFolder: file => launches.push(file) },
  });
  ctx.initializeAutoUpdater();
  ctx.dispose();
  assert.equal(loads, 0, 'startup should not load the installer');
  assert.equal((await ctx.checkForAppUpdates()).status,'available');
  assert.equal(loads, manual ? 0 : 1, 'load once on the first installed update check');
  if(!manual)assert.deepEqual(checks,['generic','github']);
  const p=ctx.downloadAppUpdate();
  assert.equal(p,ctx.downloadAppUpdate(),'two clicks must use one transfer');
  assert.equal((await ctx.checkForAppUpdates()).status,'downloading');
  const result=await p;
  assert.equal(result.status,'downloaded',JSON.stringify(result));
  assert.equal(path.basename(result.downloadedFile),name);
  assert.deepEqual(calls,['','bytes=9-']);
  assert.deepEqual(fs.readFileSync(result.downloadedFile),bytes);
  assert.equal(token.listenerCount('cancel'),0);
  assert.equal((await ctx.checkForAppUpdates()).status,'downloaded','automatic checks must not discard pending updates');
  assert(!events.some(line=>line.startsWith('update state error')),'a successful retry should not emit a terminal error');
  saved=false;
  assert.equal(await ctx.installAppUpdate(),false);
  assert(!stopped && !launches.length,'unsaved records must block installation');
  saved=true;
  migrating=true;
  assert.equal(await ctx.installAppUpdate(),false);
  assert.equal(flushes,1);
  assert(!stopped && !launches.length,'new storage migration must prevent installation');
  migrating=false;
  if (!manual) {
    backupFails=true;
    assert.equal(await ctx.installAppUpdate(),false);
    assert(!stopped && !launches.length, 'backup failure must restore clipboard capture and prevent installation');
    assert.equal(ctx.publicUpdateState().status,'downloaded');
    backupFails=false;
  }
  fs.writeFileSync(result.downloadedFile,Buffer.alloc(bytes.length));
  assert.equal(await ctx.installAppUpdate(),false);
  assert.equal(ctx.publicUpdateState().retryAction,'download');
  assert(!stopped && !launches.length,'a changed package must not launch');
  const fresh=await ctx.downloadAppUpdate();
  assert.equal(fresh.status,'downloaded');
  assert.equal(await ctx.installAppUpdate(),true);
  assert.deepEqual(launches,manual?[fresh.downloadedFile]:[[true,true]]);
  if (!manual) {
    assert.equal(await ctx.installAppUpdate(), false, 'a double click cannot launch a second installer');
    updater.emit('error',Error('installer refused'));
    assert.equal(ctx.publicUpdateState().retryAction,'download');
    assert(!stopped, 'an asynchronous failure must restore clipboard capture');
  }
  console.log('UPDATE_OK',platform,arch,manual?'manual':'installed',name);
}

async function integrity(){
  for(const invalid of ['9.4','9.3.5-rc.1','10.0.1-beta','99.0.1+dev','9.00.0','9.4.2.1','9007199254740992.0.0',1,null,['10.0.0']]){
    assert.throws(()=>stableVersion(invalid));
    assert(!isNewerRelease(invalid,'9.3.4'));
  }
  assert(isNewerRelease('v9.10.0','9.9.20'));
  assert(!isNewerRelease('9.4.0','9.4.0'));
  assert(!isNewerRelease('9.4.999','10.1.2'));
  const url=repo+'/download/v10.0.0/'+portable;
  const apiAsset={name:portable,browser_download_url:url,size:bytes.length,digest:'sha256:'+sha256};
  const lookup=fetchImpl=>feed.manualRelease({platform:'win32',arch:'x64',newer:()=>true,fetchImpl});
  const release=await lookup(async target=>target.startsWith(feed.latest)?new Response('',{status:503}):
    Response.json({tag_name:'v10.0.0',assets:[apiAsset]}));
  assert.equal(release.asset.digest,sha256);
  await assert.rejects(lookup(async()=>Response.json({tag_name:'v10.0.0-beta.1',assets:[apiAsset]})));
  await assert.rejects(lookup(async()=>Response.json({tag_name:'v10.0.0',assets:[{...apiAsset,browser_download_url:'https://example.invalid/'}]})));
  assert.throws(()=>feed.windowsInstaller({...win,files:[make('Portable.exe')]}));
  assert.throws(()=>feed.windowsInstaller({...win,tag:'v9.9.0'}));
  const destination=path.join(root,'target.exe'),partial=destination+'.'+sha256.slice(0,16)+'.part';
  const options={url,destination,digest:sha256,size:bytes.length,retryMs:2};
  await assert.rejects(downloadReleaseFile({...options,fetchImpl:async()=>new Response(Buffer.alloc(bytes.length))}),/校验/);
  assert(!fs.existsSync(destination)&&!fs.existsSync(partial));
  await assert.rejects(downloadReleaseFile({...options,fetchImpl:async()=>Response.redirect('https://example.invalid/wrong')}),/不可信/);
  fs.writeFileSync(partial,bytes.subarray(0,5));
  let attempts=0;
  await downloadReleaseFile({...options,fetchImpl:async(_url,{headers})=>{
    if(++attempts===1){assert.equal(headers.Range,'bytes=5-');return new Response(null,{status:416});}
    assert(!headers.Range);return new Response(bytes);
  }});
  assert.deepEqual(fs.readFileSync(destination),bytes);
  fs.unlinkSync(destination);
  fs.writeFileSync(partial,bytes.subarray(0,5));
  await downloadReleaseFile({...options,fetchImpl:async()=>new Response(bytes)});
  assert.deepEqual(fs.readFileSync(destination),bytes,'server ignored Range: rewrite, do not append');
  fs.unlinkSync(destination);
  const raced = await downloadReleaseFile({...options,allowNumbered:true,fetchImpl:async()=>{
    fs.writeFileSync(destination,'unrelated');
    return new Response(bytes);
  }});
  assert.equal(path.basename(raced),'target (1).exe');
  assert.equal(fs.readFileSync(destination,'utf8'),'unrelated');
  assert.deepEqual(fs.readFileSync(raced),bytes);
  assert(!fs.existsSync(partial));
  await assert.rejects(downloadReleaseFile({...options,fetchImpl:async()=>new Response(bytes)}),{code:'EEXIST'});
  assert.equal(fs.readFileSync(destination,'utf8'),'unrelated');
  assert.deepEqual(fs.readFileSync(partial),bytes);
  const recovered = await downloadReleaseFile({...options,allowNumbered:true,fetchImpl:()=>assert.fail('complete part should be reused')});
  assert.equal(path.basename(recovered),'target (2).exe');
  assert.deepEqual(fs.readFileSync(recovered),bytes);
  console.log('UPDATE_INTEGRITY_OK API fallback, wrong versions, bad checksum, expired range, server ignored Range');
}
(async()=>{
  try{
    for(const args of [['win32','x64',false],['win32','x64',true],['darwin','arm64',true],['darwin','x64',true]])await exercise(...args);
    await integrity();
  }finally{
    if(path.dirname(root)===path.resolve(os.tmpdir())&&path.basename(root).startsWith('xuannian-update-test-'))fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
