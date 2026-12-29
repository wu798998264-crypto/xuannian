'use strict';
const assert = require('node:assert/strict');
const { FileSearchService, constants } = require('../src/file-search');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');

function fakeService() {
  const s = new FileSearchService({platform:'win32'});
  s.ensureWindowsEngineFiles = () => ({});
  s.isManagedServiceInstalled = async () => true;
  s.queryWindowsHelper = async (_e,_i,query) => ({results:[{name:query+'.txt',kind:'file'}],total:1});
  return s;
}
async function main() {
  let starts=0, connected=false, probes=0;
  const s=fakeService();
  s.windowsResultCount=async (_e,instance)=>{
    probes++;
    return {connected:!!instance&&connected,count:connected?100:0,code:connected?0:8};
  };
  s.startManagedClient=()=>{starts++;connected=true;};
  const [a,b,c]=await Promise.all([s.getStatus(),s.getStatus({force:true}),s.search('新词')]);
  assert(a.ready && b.ready && c.results[0].name==='新词.txt');
  assert.equal(starts,1);assert.equal(probes,3);
  const normal=s.queryWindowsHelper;
  connected=false;
  s.queryWindowsHelper=async (...args)=>{
    if (!connected) throw Error('文件索引进程未运行');
    return normal(...args);
  };
  const restored=await s.search('恢复');
  assert.equal(restored.results[0].name,'恢复.txt');
  assert.equal(starts,2);
  const cold=fakeService();
  cold.windowsResultCount=async()=>{await wait(30);return {connected:true,count:1200}};
  const obsolete=cold.search('过期');
  const latest=cold.search('保留');
  assert.equal((await obsolete).status,'canceled');
  assert.equal((await latest).results[0].name,'保留.txt');
  const external=fakeService();
  external.windowsResultCount=async(_,i)=>({connected:!i,count:351});
  external.startManagedClient=()=>assert.fail('should not start a second index');
  assert.equal((await external.getStatus()).managed,false);
  const loadingExternal=fakeService();
  let hasLoaded=false;
  loadingExternal.windowsResultCount=async(_,instance)=>({connected:!instance,count:hasLoaded?12:0});
  loadingExternal.isManagedServiceInstalled=()=>assert.fail('wait for a connected external database');
  loadingExternal.startManagedClient=()=>assert.fail('must not launch a duplicate index');
  assert.equal((await loadingExternal.getStatus()).status,'indexing');
  hasLoaded=true;
  assert.equal((await loadingExternal.getStatus({force:true})).managed,false);
  const loading=fakeService();
  loading.windowsResultCount=async()=>({connected:false, count:0, timedOut:true});
  loading.startManagedClient=()=>assert.fail('must not start duplicate clients during a slow index load');
  for(let i=0;i<5;i++)assert.equal((await loading.getStatus({force:true})).status,'indexing');
  const missing=fakeService();
  missing.windowsResultCount=async()=>({connected:false,count:0,code:8});
  missing.startManagedClient=()=>{};
  for(let i=0;i<2;i++)assert.equal((await missing.getStatus({force:true})).status,'indexing');
  assert.equal((await missing.getStatus({force:true})).status,'error');
  missing.isManagedServiceInstalled=async()=>false;
  assert.equal((await missing.getStatus({force:true})).status,'needs-initialization');
  const failure=fakeService();
  failure.activeWindowsInstance=constants.EVERYTHING_INSTANCE;
  failure.lastWindowsStatus={ready:true,managed:true};
  failure.startManagedClient({everything:require('node:path').join(__dirname,'missing-index-client.exe'),config:'unused'});
  const client=failure.managedClient;
  if(client)await once(client,'error');
  assert.equal(failure.managedClient,null);assert.equal(failure.lastWindowsStatus,null);
  const previous={};const replacement={};
  failure.helperProcess=replacement;
  failure.handleHelperExit(Error('old client closed'),previous);
  assert.equal(failure.helperProcess,replacement);
  const fast=fakeService();
  fast.ensureWindowsEngineFiles=()=>({helper:'test-helper'});
  fast.isManagedServiceInstalled=()=>assert.fail('live index must not wait for service enumeration');
  fast.windowsResultCount=()=>assert.fail('native ready check must not trigger a whole-index count');
  let probeCount=0;
  fast.queryWindowsHelper=async (_engine,instance,word)=>{
    if(word!==undefined)return {results:[{name:word+'.md',kind:'file'}],total:1};
    probeCount++;
    return {connected:!!instance,loaded:!!instance,size:true,modified:false};
  };
  assert((await fast.getStatus()).ready);
  assert.equal(probeCount,2);
  fast.lastWindowsStatusAt-=4500;
  assert.equal((await fast.getStatus()).indexedFields.modified,false);
  assert.equal(probeCount,2);
  assert.equal((await fast.search('中文')).results[0].fileType,'document');
  let timedOut=0;
  fast.queryWindowsHelper=async()=>{timedOut++;throw Object.assign(Error('timeout'),{code:'INDEX_QUERY_TIMEOUT'});};
  const slow=await fast.search('慢查询');
  assert.equal(slow.status,'error');
  assert.match(slow.message,/超时/);
  assert.equal(timedOut,1);
  assert.equal(fast.lastWindowsStatus,null);
  let stopped=0;
  fast.helperPending.set(101,{probe:true,reject:()=>assert.fail('shared probe was cancelled')});
  fast.helperPending.set(102,{reject:()=>stopped++});
  fast.cancel();
  assert.equal(stopped,1);assert(fast.helperPending.has(101));assert(!fast.helperPending.has(102));
  fast.helperPending.clear();
  const busy=fakeService();
  busy.ensureWindowsEngineFiles=()=>({helper:'native'});
  busy.startManagedClient=()=>assert.fail('never restart an unresponsive client');
  let healthy=false,blocked=false,catalogCount=0,primaryCount=0,recover;
  busy.queryWindowsHelper=async(_engine,instance,word,options)=>{
    if(word===undefined)return {connected:!!instance,loaded:!!instance&&healthy,timedOut:!!instance&&!healthy,
      size:true,modified:true,catalog:true};
    if(!options.catalog){
      primaryCount++;
      if(blocked)throw Object.assign(Error('timeout'),{code:'INDEX_QUERY_TIMEOUT'});
      return {results:[{name:'full.txt',kind:'file'}],total:1};
    }
    catalogCount++;
    if(word==='delayed')await new Promise(resolve=>{recover=resolve;});
    if(word==='offline')throw Error('unavailable');
    return {results:[
      {name:'C2.mp4',kind:'file',size:2},{name:'C12.mp4',kind:'file',size:10},
      {name:'C1.mp3',kind:'file',size:1},{name:'C3',kind:'folder'},
    ],elapsedMs:24};
  };
  assert((await busy.getStatus()).partial);
  const partial=await busy.search('C',{type:'video',sort:'size',direction:'desc',limit:1});
  assert(partial.ready&&partial.partial&&partial.truncated);
  assert.deepEqual(partial.results.map(row=>row.name),['C12.mp4']);
  assert.equal(partial.results[0].fileType,'video');
  assert.equal(primaryCount,0);
  const slowCatalog=busy.search('delayed');
  await wait(5);
  const newer=await busy.search('C',{type:'folder'});
  assert.equal(newer.results[0].name,'C3');
  recover();
  assert.equal((await slowCatalog).status,'canceled');
  const unavailable=await busy.search('offline');
  assert(unavailable.partial&&!unavailable.ready&&unavailable.status==='error');
  healthy=true;
  assert(!(await busy.getStatus({force:true})).partial);
  assert.equal((await busy.search('C')).results[0].name,'full.txt');
  assert.equal(primaryCount,1);
  blocked=true;
  assert((await busy.search('C')).partial);
  assert.equal(primaryCount,2,'no timeout replays');
  assert.equal(catalogCount,5);
  const dispatched = new Promise((resolve,reject)=>busy.helperPending.set(121,{resolve,reject}));
  busy.handleHelperLine('E\t121\t'+Buffer.from('INDEX_DISPATCH_TIMEOUT').toString('base64'));
  await assert.rejects(dispatched,{code:'INDEX_QUERY_TIMEOUT'});
  assert(!busy.helperPending.has(121));
  console.log('WINDOWS_CATALOG_OK hung index, filters, stale reply, both offline and primary recovery');
  console.log('SEARCH_RECOVERY_OK restart, shared native probes, cancellation, slow index, no timeout replay, failed spawn and helper replacement');
}
main().catch(e=>{console.error(e);process.exitCode=1});
