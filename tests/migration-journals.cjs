'use strict';
const assert = require('node:assert/strict');
const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
const load = require('./load-service.cjs');
const { readJsonWithRecoverySync } = require('../src/data-persistence');
const root = fs.mkdtempSync(path.join(os.tmpdir(),'xn-migrate-both-'));
const save = (filename,data) => fs.writeFileSync(filename,JSON.stringify(data));
const entry = (id,createdAt) => ({ id, createdAt, type:'text', content:'合成内容'+id });
function check(dir,hasMain,mode='current') {
  const primary = path.join(dir,'玄念');
  const legacy = path.join(dir,'玄念6.0.2');
  for(const d of [primary,legacy])fs.mkdirSync(d,{recursive:true});
  const main = dir=>path.join(dir,'xuannian-data.json');
  const journal = dir=>path.join(dir,'xuannian-records.json');
  const profile = (id,records,rev)=>({ notes:[{id,projectId:'cp1',content:id}], records, persistence:{recordsRevision:rev} });
  const mocks = {
    electron:{app:{getName:()=> '玄念',getPath:key=>key==='appData'?dir:primary}},
    child_process:{execFileSync:()=>''},
    './platform':{userDataFile:()=>main(primary),readDataJson:readJsonWithRecoverySync,runtimeLog(){}},
  };
  function launch() {
    const services={clipboard:{normalizeClipboardRecord: row=>row}};
    services.store=load('store',mocks)(services);
    const migration=load('migration',mocks)(services);
    migration.protectUserDataOnStartup();
    return services.store;
  }
  if(hasMain) {
    save(main(primary),profile('new-note',[entry('deleted-current',2)],4));
    save(journal(primary),{revision:5,records:[entry('current',4)]});
  }
  save(main(legacy),profile('old-note',[entry('deleted-legacy',1)],2));
  save(journal(legacy),{revision:3,records:[entry('legacy-latest',3)]});
  if(mode==='backup') {
    fs.renameSync(main(legacy),main(legacy)+'.bak');
    fs.renameSync(journal(legacy),journal(legacy)+'.bak');
    fs.writeFileSync(journal(legacy),'{');
  }
  if(mode==='damaged') {
    save(journal(legacy),{revision:4,records:[null]});
    const deferred=launch().loadData();
    assert.deepEqual(deferred.records.map(r=>r.id),['current']);
    save(journal(legacy),{revision:3,records:[entry('legacy-latest',3)]});
  }
  const expect=hasMain?['current','legacy-latest']:['legacy-latest'];
  const first=launch(), data=first.loadData();
  const ids=rows=>rows.map(r=>r.id);
  assert.deepEqual(ids(data.records),expect);
  assert.deepEqual(ids(data.notes).sort(),hasMain?['new-note','old-note']:['old-note']);
  const read=fs.readFileSync;
  const reads=[];
  try {
    fs.readFileSync=(file,...args)=>{
      if(typeof file==='string' && path.dirname(file)===legacy)reads.push(file);
      return read(file,...args);
    };
    assert.deepEqual(ids(launch().loadData().records),expect);
    assert.equal(reads.length,0,'unchanged legacy profiles need no repeated file reads');
  } finally { fs.readFileSync=read; }
  first.saveData({...data,records:[]},{sync:true,preserveRecords:true,skipLocalizeAssets:true});
  assert.deepEqual(launch().loadData().records,[],'restarting should not revive deleted records');
  if (mode==='backup') {
    assert(!fs.existsSync(main(legacy)));
    assert.equal(fs.readFileSync(journal(legacy),'utf8'),'{');
  }
  const raw=fs.readFileSync(journal(legacy)+(mode==='backup'?'.bak':''));
  assert.deepEqual(JSON.parse(raw).records,[entry('legacy-latest',3)]);
}
try {
  check(path.join(root,'first'),false);
  check(path.join(root,'existing'),true);
  check(path.join(root,'backup'),false,'backup');
  check(path.join(root,'damaged'),true,'damaged');
  console.log('MIGRATION_JOURNAL_OK initial, combined, damaged, backup-only, no repeat reads or resurrections');
}finally{
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert(path.basename(root).startsWith('xn-migrate-both-'));
  fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}
