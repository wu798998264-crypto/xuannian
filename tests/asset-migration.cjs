'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const loadService = require('./load-service.cjs');
const { readProfile } = require('../src/upgrade-checkpoint');
const { inside, assetMigration } = require('../src/main/asset-migration');

const root = fs.mkdtempSync(path.join(os.tmpdir(),'xn-asset-move-'));
const oldDir = path.join(root,'主目录');
const newDir = path.join(root,'新目录');
const main = path.join(oldDir,'xuannian-data.json');
const mocks = {
  electron:{ app:{ getPath:()=>oldDir }, ipcMain:{ handle() {} } },
  './platform':{ userDataFile:()=>main, runtimeLog() {}, parseFileUrl:()=>'', attachmentKindFromPath:()=> 'file' },
  child_process:{ execFile() {} },
};
const content = file => fs.readFileSync(file,'utf8');
const write = (base,name,data) => {
  const file = path.join(base,name);
  fs.mkdirSync(path.dirname(file),{ recursive:true });
  fs.writeFileSync(file,data);
  return file;
};

async function exercise() {
  const services = { clipboard:{ normalizeClipboardRecord:row=>row }, sync:{ broadcastDataRefresh() {},notifySettingsChanged() {} } };
  const store = services.store = loadService('store',mocks)(services);
  const assets = services.assets = loadService('attachments',mocks)(services);
  const prefs = loadService('preferences',mocks)(services,()=>({ok:true}));
  const original = write(oldDir,'xuannian-assets/notes/旧 图 #1.png','PNG1');
  const folder = path.join(oldDir,'xuannian-assets/imported/资料');
  write(folder,'子目录/同名.md','来自旧目录');
  const existing = write(newDir,'xuannian-assets/imported/资料/子目录/同名.md','独立文件');
  const linked = write(root,'另一个位置/外部.txt','外部');
  const previous = store.defaultData();
  const first = { path:original,preview:pathToFileURL(original).href,localCopy:true,kind:'image' };
  previous.notes = [{id:'n',projectId:'cp1',content:'原文',attachments:[first,{path:folder,kind:'folder'},{path:linked,localCopy:false}]}];
  previous.stickyNotes = [{id:'s',ordinary:true,attachments:[first]}];
  previous.records = [{id:'r',files:[original,linked],preview:first.preview,type:'image'}];
  await store.saveDataDurable(previous,{ skipLocalizeAssets:true,preserveRecords:true });
  const read = () => store.loadData({clone:false});
  const save = data => store.saveDataDurable(data,{skipLocalizeAssets:true,preserveRecords:true,clone:false});
  const rename = fs.promises.rename,copy = fs.promises.copyFile;
  let duringCopy=false,duringWrite=false,concurrent;
  try {
    fs.promises.copyFile=async (src,dst,...options)=>{
      if(src===original && !duringCopy){
        duringCopy=true;
        const latest=read();
        await save({...latest,notes:[{...latest.notes[0],content:'复制时编辑'}]});
      }
      return copy(src,dst,...options);
    };
    fs.promises.rename=async (from,to)=>{
      if(path.dirname(to)===newDir && path.basename(to)==='xuannian-data.json'){
        if(!duringWrite){
          duringWrite=true;
          const latest=read(),note=latest.notes[0];
          assert.equal(note.content,'复制时编辑');
          assert.notEqual(note.attachments[0].path,original);
          const fresh=write(newDir,'xuannian-assets/notes/新图.png','PNG2');
          concurrent=save({...latest,notes:[{...note,content:'提交时编辑',attachments:[...note.attachments,{path:fresh,kind:'image'}]}]});
          concurrent.catch(()=>{});
        }
        throw Object.assign(Error('drive full'),{code:'ENOSPC'});
      }
      return rename(from,to);
    };
    const result=await prefs.save({storagePath:newDir});
    assert(result.__error,'interrupted switch must fail');
    assert(duringCopy&&duringWrite);
    await assert.rejects(concurrent,/drive full/);
  } finally { fs.promises.rename=rename;fs.promises.copyFile=copy; }
  await store.flushDataWrites();
  const recovered=readProfile(oldDir).selected;
  const note=recovered.notes[0];
  assert.equal(note.content,'提交时编辑');
  assert.equal(note.attachments[0].path,original);
  assert.equal(note.attachments[0].preview,first.preview);
  assert.equal(note.attachments[1].path,folder);
  assert.equal(note.attachments[2].path,linked);
  assert(inside(note.attachments[3].path,oldDir));
  assert.equal(content(note.attachments[3].path),'PNG2');
  assert.equal(recovered.settings.storagePath,oldDir);
  assert.equal(content(existing),'独立文件');
  assert.equal((await prefs.save({storagePath:newDir})).__error,undefined);
  const current=readProfile(oldDir).selected;
  assert.equal(current.settings.storagePath,newDir);
  const rows=current.notes[0].attachments;
  assert.equal(current.stickyNotes[0].attachments[0].path,rows[0].path);
  assert.equal(current.records[0].files[0],rows[0].path);
  assert.equal(current.records[0].preview,pathToFileURL(rows[0].path).href);
  assert.equal(content(rows[0].path),'PNG1');
  assert.equal(content(path.join(rows[1].path,'子目录','同名.md')),'来自旧目录');
  assert.equal(rows[2].path,linked);
  assert.equal(content(rows[3].path),'PNG2');
  assert.equal(content(existing),'独立文件');
  assert.equal(content(original),'PNG1');
  const setTime = () => fs.utimesSync(linked,1200000000,1200000000);
  setTime();
  const a = assets.localizeAttachment({path:linked},read(),'notes');
  assert(a.localCopy);
  const other=write(root,'另一个位置/替换.tmp','变更');
  fs.renameSync(other,linked);
  setTime();
  const b = assets.localizeAttachment({path:linked},read(),'notes');
  assert.equal(content(a.path),'外部');
  assert.equal(content(b.path),'变更');
  assert.notEqual(a.path,b.path);
  assert.throws(()=>assetMigration(oldDir,path.join(oldDir,'xuannian-assets','nested')),/附件目录/);
  const redirected=path.join(root,'redirected');
  fs.mkdirSync(redirected);
  fs.symlinkSync(path.join(root,'另一个位置'),path.join(redirected,'xuannian-assets'),process.platform==='win32'?'junction':'dir');
  assert((await prefs.save({storagePath:redirected})).__error);
  assert.throws(()=>assetMigration(redirected,newDir),/原附件目录/);
  assert.equal(read().settings.storagePath,newDir);
  assert(!fs.existsSync(path.join(root,'另一个位置','notes')));
  console.log('ASSET_MIGRATION_OK failed volume, concurrent attachments, shared files, nested folders, restart, same timestamp and links');
}
exercise().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert(path.basename(root).startsWith('xn-asset-move-'));
  fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
});
