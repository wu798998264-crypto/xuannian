'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const load = require('./load-service.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(),'xn-platform-'));
const resources = path.join(root,'resources');
const profile = path.join(root,'profile');
const name = 'XuanNianClipboardHelper.exe';
const original = path.join(resources,'native',name);
const cached = path.join(profile,'native',name);
const logfile = path.join(profile,'xuannian-runtime.log');
const app = {isPackaged:true,getPath:()=>profile};
const fakeProcess = {resourcesPath:resources,env:{}};
let syncReads=0;
const io={
  ...fs,
  readFileSync(...args) {syncReads++;return fs.readFileSync(...args);},
  appendFileSync(){ throw Error('unexpected blocking write'); },
};
const create = disk => load('platform',{electron:{app},fs:disk},{process:fakeProcess});
async function check() {
  for (const file of [original,cached]) fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(original,'new');
  fs.writeFileSync(cached,'old');
  const when = new Date(Date.now()+86400000);
  fs.utimesSync(cached,when,when);
  const platform = create(io);
  assert.equal(platform.clipboardHelperPath(),cached);
  assert.equal(fs.readFileSync(cached,'utf8'),'new','same length and older time still needs replacement');
  const started = syncReads;
  for (let i=0;i<1000;i++) assert.equal(platform.clipboardHelperPath(),cached);
  assert.equal(syncReads,started,'hot path reopened the binary');
  fs.writeFileSync(original,'xyz');
  const denied=create({...io,renameSync(){throw Object.assign(Error('locked'),{code:'EBUSY'});}});
  assert.equal(denied.clipboardHelperPath(),original,'use bundled current helper when the old one is locked');
  assert.deepEqual(fs.readdirSync(path.dirname(cached)),[name]);
  fs.writeFileSync(logfile,'x'.repeat(1024*1024+1));
  for(let i=0;i<300;i++)platform.runtimeLog('entry '+i);
  // Rotation can create a new, empty file before the async append completes.
  let log = '';
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r,10));
    if (fs.statSync(logfile,{throwIfNoEntry:false})?.size < 65536) {
      log = fs.readFileSync(logfile,'utf8');
      if (log.endsWith('entry 299\n')) break;
    }
  }
  assert.equal((log.match(/entry /g)||[]).length,300);
  assert(log.includes('entry 299\n'));
  assert(fs.existsSync(path.join(profile,'xuannian-runtime.old.log')));
  const exit=create(fs);
  exit.runtimeLog('before close');exit.flushExitLog();
  assert(fs.readFileSync(logfile,'utf8').endsWith('before close\n'));
  const createMigration=load('migration',{electron:{app},'./platform':{}});
  const migration=createMigration({});
  const source=path.join(profile,'xuannian-data.json');
  const records=path.join(profile,'xuannian-records.json');
  fs.writeFileSync(source,'{"notes":[{"id":"old"}]}');
  fs.writeFileSync(records,'{"revision":10,"records":[]}');
  migration.backupStartupData(source,true);
  migration.backupStartupData(source,true);
  const files=fs.readdirSync(profile).filter(file=>file.includes('.startup-backup-'));
  assert.equal(files.length,4,'two checkpoints within a second cannot overwrite each other');
  for(const file of files){
    assert.deepEqual(fs.readFileSync(path.join(profile,file)),fs.readFileSync(file.includes('records')?records:source));
  }
  const full=load('migration',{electron:{app},'./platform':{},fs:{...fs,copyFileSync(){throw Object.assign(Error('full'),{code:'ENOSPC'});}}})({});
  assert.throws(()=>full.backupStartupData(source,true),{code:'ENOSPC'});
  console.log('PLATFORM_IO_OK helper freshness and reuse, locked helper, bounded async logs, paired snapshots, no overwrite, ENOSPC');
}
check().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert(path.basename(root).startsWith('xn-platform-'));
  fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
});
