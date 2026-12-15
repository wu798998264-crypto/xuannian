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
  console.log('SEARCH_RECOVERY_OK restart, shared probes, cancellation, slow index, retries, failed spawn and helper replacement');
}
main().catch(e=>{console.error(e);process.exitCode=1});
