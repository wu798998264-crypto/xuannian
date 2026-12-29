'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readProfile, applyJournal, prepareUpgradeCheckpoint } = require('../src/upgrade-checkpoint');
const { changeCollection } = require('../src/collection-commands');
const { changeNote } = require('../src/note-changes');
const { mergeImportedFavorites } = require('../src/favorites-backup');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xn-profile-state-'));
const main = path.join(root, '玄念');
const custom = path.join(root, '工作区');
fs.mkdirSync(main);
fs.mkdirSync(custom);
const file = d => path.join(d, 'xuannian-data.json');
const journal = d => path.join(d, 'xuannian-records.json');
const save = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj));
const live = {
  records: [{ id: 'current' }], noteProjects: [{id:'a',name:'a'}, {id:'b',name:'b'}],
  notes: [{ id: 'n', content: '原文', createdAt: 10, updatedAt: 20, projectId: 'a', attachments: [] }],
  stickyNotes: [], inspirationCategories: [{ id: 'ideas' }], inspirations: [], settings: { storagePath: custom },
  persistence: { recordsRevision: 20 },
};
const older = { ...live, notes: [{ id: 'deleted', content: '已删除' }], persistence: { recordsRevision: 19 } };

async function checkRecovery() {
  for (const [newer, stale] of [[custom,main],[main,custom]]) {
    save(file(newer), live);
    save(file(stale), older);
    save(journal(newer), { revision: 17, records: [] });
    save(journal(stale), { revision: 21, records: [{ id: 'fresh' }] });
    const state = readProfile(main);
    const data = applyJournal(state.selected, state.journal);
    assert.equal(state.mirrored, true);
    assert.deepEqual(data.notes, live.notes);
    assert.deepEqual(data.records, [{ id:'fresh' }]);
    assert.equal(data.persistence.recordsRevision, 21);
    assert.equal(data.settings.storagePath, custom);
    assert.equal(applyJournal(live, { revision: 20, records: [] }), live);
  }
  const broken = { ...live,notes:[{ ...live.notes[0],attachments:[null,7,'旧文件.txt',{path:'保留.txt',name:45}] }],persistence:{recordsRevision:30} };
  save(file(main),broken);
  assert.deepEqual(readProfile(main).selected.notes[0].attachments,[{path:'旧文件.txt',name:'旧文件.txt'},{path:'保留.txt'}]);
  const preserved=fs.readdirSync(main).find(name=>name.includes('.damaged-'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(main,preserved))),broken);
  assert.throws(()=>changeNote(live,{collection:'notes',action:'update',id:'n',patch:{attachments:[null]}}),/附件/);
  save(file(main),live);
  const vault = path.join(main, 'backups');
  const perform = () => prepareUpgradeCheckpoint({ profile: main, vault, version: '9.4.0', includeAssets: true });
  const initial = await perform();
  assert.equal(initial.created, true);
  assert.equal(initial.state.selected.notes[0].id,'n');
  const normal = await perform();
  assert.equal(normal.created, false);
  assert.equal(normal.state.journal.revision,21);
  for (const invalid of [ {}, {notes:[null]}, {records:[false]}, { notes:[], settings: [] },
    {notes:[], persistence:{recordsRevision:'Infinity'}}, {notes:[], stickyProjects:42} ]) {
    save(file(main), invalid);
    assert.throws(() => readProfile(main), /停止写入/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(main))),invalid);
  }
  save(file(main)+'.bak',live);
  assert.deepEqual(readProfile(main).selected,live);
  assert(fs.readdirSync(main).some(name => name.includes('.damaged-')));
  for (const revision of [Number.MAX_SAFE_INTEGER,-1,0.2,'not-a-date']) {
    save(journal(custom),{revision,records:[]});
    assert.throws(()=>readProfile(main),/停止写入/);
  }
  save(journal(custom),{revision:22,records:[null]});
  assert.throws(()=>readProfile(main),/停止写入/);
  save(journal(custom)+'.bak',{revision:23,records:[{id:'backup'}]});
  assert.equal(readProfile(main).journal.records[0].id,'backup');
}

function checkMutations(){
  const run=(data,field,action,id,patch)=>changeCollection(data,{field,action,id,patch}).data;
  const category=(data,action,id,patch)=>run(data,'noteProjects',action,id,patch);
  const changed=changeNote(live,{collection:'notes',action:'update',id:'n',patch:{
    content:'编辑后',updatedAt:1,createdAt:40,
  }}).data;
  assert.equal(changed.notes[0].createdAt,10);
  assert(changed.notes[0].updatedAt>20);
  const later=changeNote(changed,{collection:'notes',action:'update',id:'n',patch:{content:'最新'}}).data;
  assert(later.notes[0].updatedAt>changed.notes[0].updatedAt);
  assert.equal(mergeImportedFavorites(later, changed).notes[0].content,'最新');
  const added=changeNote(later,{collection:'notes',action:'add',patch:{projectId:'a',content:'另一个窗口新增'}}).data;
  const moved=category(added,'delete','a');
  assert.deepEqual(moved.notes.map(n=>n.content),['另一个窗口新增','最新']);
  assert(moved.notes.every(n=>n.projectId==='b'));
  assert.equal(moved.records,live.records);
  assert.equal(category(moved,'delete','b'),moved);
  const group=category(live,'add',null,{id:'extra',name:'新增'});
  assert.throws(()=>category(group,'add',null,{id:'extra'}),/已存在/);
  const renamed=category(group,'update','extra',{id:'b',name:'重命名'});
  assert.equal(renamed.noteProjects[2].id,'extra');
  const ordered=category(renamed,'reorder',null,['extra','b','a']);
  assert.deepEqual(ordered.noteProjects.map(p=>p.order),[3,2,1]);
  assert.equal(ordered.notes,live.notes);
  let ideas=run(live,'inspirations','add',null,{content:'新灵感',categoryId:'ideas'});
  ideas=run(ideas,'inspirationCategories','delete','ideas');
  assert.equal(ideas.inspirations[0].favorite,false);
  assert.equal(ideas.inspirations[0].categoryId,null);
  assert.throws(()=>run(ideas,'inspirations','move',ideas.inspirations[0].id,'ideas'),/移除/);
  assert.throws(()=>run(live,'settings','delete','a'));
  assert.throws(()=>run(live,'__proto__','update','a',{}));
  assert.deepEqual(live.notes.map(n=>n.content),['原文']);
}

checkRecovery().then(()=>{
  checkMutations();
  console.log('PROFILE_OK mirror order, journal recovery, failed writes preserved, bad rows, stale imports, multi-window edits');
}).catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  if (path.dirname(root)===path.resolve(os.tmpdir()) && path.basename(root).startsWith('xn-profile-state-')) {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});
