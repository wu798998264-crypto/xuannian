'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const load = name => fs.readFileSync(require.resolve('../src/ui/shared/' + name), 'utf8');
const { createTextSearch, filterLibraryRows, recordType } = vm.compileFunction(
  load('text-search') + '\n' + load('content') + '\nreturn {createTextSearch,filterLibraryRows,recordType};'
)();
for (const type of ['constructor', '__proto__', '"><i>', ['link'], null, undefined, 1]) {
  assert.equal(recordType({type}), 'text');
}
for (const type of ['link','file','text','image']) assert.equal(recordType({type}), type);
const fields = row => [row.name,row.note];
const search = createTextSearch(fields);
const long = '说明段落'.repeat(800);
let rows = [
  {id:1, group:1, name:'一段标题',note:long+'aaab'},
  {id:2, group:2, name:'AB',note:'CD'+long+'💡e\u0301'},
  {id:3, group:2, name:'İstanbul',note:'Ωaab'.repeat(700)+'ZZZ'},
  {id:4, group:1, name:'ΑΒΟΣ',note:'A'.repeat(2500)+'ab'},
  {id:5, group:1, name:'ab',note:null},
  {id:6, group:1, name:'中',note:'文本'},
];
const accepts = scope => row => !scope || row.group === scope;
const compare = (a,b) => b.id-a.id;
let prior;
let checked = 0;
function verify(query, scope = 0) {
  const q = query.trim().toLowerCase();
  const actual = filterLibraryRows(prior,rows,scope,query,search,accepts(scope),compare);
  const expected = rows.filter(accepts(scope)).filter(row =>
    fields(row).some(text=>String(text || '').toLowerCase().includes(q))).sort(compare);
  assert.deepEqual(actual.items,expected,JSON.stringify({query,scope}));
  assert.equal(filterLibraryRows(actual,rows,scope,query,search,accepts(scope),compare),actual);
  prior = actual;
  checked++;
}
for (const query of ['','AA','AAA','AAAb','aab','aa','aaZ','aa','aaab','ab','ABCD','AB CD',
  '中文','中文本','  说明  ','说明段','说明段落说','İST','i\u0307s','ΟΣ','💡e','💡e\u0301',
  'Ωaa','ΩaabZ','ΩaabZZ','ΩaabZZZ','ΩaabZZZZ','Ωaab','Ω','Ωa','Ωaa','Ωaab','a'.repeat(2501)+'b']) verify(query);
verify('ab',1);
const replacement = {...rows[0],note:'重写后的内容'};
rows = [replacement,...rows.slice(1)];
verify('ab',1);
verify('重写',1);
assert.equal(prior.items[0],replacement);
const joined = createTextSearch(item=>[fields(item).join(' ')]);
assert(joined('ab cd')(rows[1]));
assert(!search('ab cd')(rows[1]));
// Independent predicates remain correct even when applied in reverse order.
const old = search('ΩaabZZZ');
search('说明段落')(rows[2]);
assert(old(rows[2]));
let seed = 940;
const random = n => (seed = (1664525 * seed + 1013904223) >>> 0) % n;
const alphabet = ['A','a','b','C','汉','😊','╳','ζ','ß','e\u0301','\0',' ','\n'];
for (let i=0;i<48;i++) rows.push({id:7+i,group:random(3)+1,
  name:alphabet[random(alphabet.length)], note:Array.from({length:1450},()=>alphabet[random(alphabet.length)]).join('')});
let query='汉';
for (let i=0;i<1200;i++) {
  if (i%11===0) query = String(rows[random(rows.length)].note || '').slice(400,405);
  else if (random(4)===1) query = query.slice(0,-1);
  else query += alphabet[random(alphabet.length)];
  verify(query,Math.floor(i/20)%4);
}
console.log('TEXT_SEARCH_OK', checked, 'checks incl. overlapping matches, common prefixes, Unicode, joined and separate fields, edits, scope, replacements');
