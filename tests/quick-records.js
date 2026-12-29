const assert = require('node:assert/strict');
const { createFeed, merge } = require('../src/quick-records');

const feed = createFeed();
const a = { id:'a', content:'甲'.repeat(10000) };
const b = { id:'b', content:'乙' };
const c = { id:'c', content:'丙' };
const primed = createFeed();
primed.prime([a,b]);
const mainUpdate = primed.read([c,a,b]);
assert.deepEqual(mainUpdate.changed,[c]);
assert.deepEqual(merge([a,b],0,mainUpdate),[c,a,b]);
const stable = [c,a,b];
const metadataOnly = primed.read(stable);
assert.equal(merge(stable,1,metadataOnly),stable);
assert.equal(merge(stable,1,{...metadataOnly,order:['c','a','a']}),null);
assert.equal(merge([c,a,a],1,{...metadataOnly,order:['c','a','a']}),null);
let version = 0;
let records = [];
function receive(packet, expected) {
  const next = merge(records, version, structuredClone(packet));
  assert.deepEqual(next, expected);
  records = next;
  version = packet.version;
}
const initial = feed.read([a,b], 0);
assert(initial.records);
receive(initial, [a,b]);
const first = records[0];
const inserted = feed.read([c,a,b]);
assert.deepEqual(inserted.changed, [c]);
assert(JSON.stringify(inserted).length < 200, 'the unchanged long text must not cross IPC again');
receive(inserted,[c,a,b]);
assert.equal(records[1], first);
const reorder = feed.read([b,c,a]);
assert.deepEqual(reorder.changed, []);
receive(reorder, [b,c,a]);
const edit = { ...b, content:'已修改' };
const replace = feed.read([edit,a]);
assert.deepEqual(replace.changed, [edit]);
receive(replace,[edit,a]);
const missed = feed.read([a,c]);
const later = feed.read([c,a]);
assert.equal(merge(records, version, later), null);
const recovered = feed.read([c,a],version);
assert(recovered.records);
receive(recovered,[c,a]);
assert.equal(merge(records,version,missed),null);
assert.equal(merge(records,version,initial),null);
const reload = feed.read([c,a],0);
assert(reload.records);
receive(reload,[c,a]);
const next = feed.read([a,c]);
for(const broken of [{order:['absent']},{order:['c','c']},{changed:[null]},{changed:null},{version:NaN}]){
  assert.equal(merge(records,version,{...next,...broken}), null);
}
receive(next,[a,c]);
for(const list of [[a,a],[{content:'缺少编号'}],[b],[],[a,b]]){
  const packet = feed.read(list);
  assert(packet.records);
  receive(packet,list);
}
console.log('quick records delta, reload and recovery checks passed');
