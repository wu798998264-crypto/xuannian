import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mediaRoute,proxyConnectionFailure,requestViaProxy,virtualAddress} from '../integration/apps/desktop/media-route.mjs';
import {createParserBrowser} from '../integration/apps/desktop/parser-browser.mjs';

const site=new URL('https://media.example.test/m.mp4');
const old='http://127.0.0.1:18811';
const env={HTTPS_PROXY:old,HTTP_PROXY:'http://127.0.0.1:18820'};
let rule='PROXY 127.0.0.1:19008; DIRECT',reloads=0;
const session={
 async resolveProxy(url){assert.equal(url,site.href);return rule;},
 async forceReloadProxyConfig(){reloads++;rule='PROXY 127.0.0.1:19009';}
};
const route=options=>mediaRoute(site,{session,env,...options});
assert.deepEqual(await route(),{proxy:'http://127.0.0.1:19008',source:'system'});
assert.equal((await route({refresh:true})).proxy,'http://127.0.0.1:19009');
assert.equal(reloads,1);
rule='HTTPS secure-proxy.example:4443';
assert.equal((await route()).proxy,'https://secure-proxy.example:4443');
rule='SOCKS5 [::1]:18900';
assert.equal((await route()).proxy,'socks5://[::1]:18900');
// Never forward credentials for a retired endpoint to a different proxy.
const previous={HTTPS_PROXY:'http://demo:synthetic@127.0.0.1:18811'};
assert(!(await route({env:previous})).proxy.includes('synthetic'));
rule='PROXY 127.0.0.1:18811';
assert.equal((await route({env:previous})).proxy,previous.HTTPS_PROXY);
rule='DIRECT';
assert.equal((await route()).source,'environment');
assert.equal((await route({env:{}})).source,'direct');
assert.equal((await route({env:{...env,NO_PROXY:'.example.test:443'}})).source,'direct');
assert.equal((await route({env:{...env,NO_PROXY:'example.test:80'}})).source,'environment');
assert.equal((await route({session:null,env:{HTTPS_PROXY:'127.0.0.1:18811'}})).proxy,old+'/');
assert.equal((await route({session:null,env:{}})).proxy,'');
for(const invalid of ['','QUIC host:90','PROXY host:0','PROXY no-port; DIRECT','PROXY host:65536','PROXY host:8080@not-a-proxy']){
 rule=invalid;await assert.rejects(route(),{code:'MEDIA_PROXY_CONFIG'});
}
const stalled={resolveProxy:()=>new Promise(()=>{})};
await assert.rejects(route({session:stalled,timeout:18}),{code:'MEDIA_PROXY_CONFIG'});
const canceled=new AbortController();
const pending=route({session:stalled,signal:canceled.signal});
canceled.abort();await assert.rejects(pending,{name:'AbortError'});
assert(virtualAddress('198.18.3.5')&&virtualAddress('198.19.22.3')&&!virtualAddress('192.168.0.1'));
assert(proxyConnectionFailure({errno:-130})&&proxyConnectionFailure({cause:{code:'ECONNREFUSED'}}));
assert(!proxyConnectionFailure({code:'CERT_HAS_EXPIRED'}));

const failed=()=>Object.assign(Error('offline'),{code:'ECONNREFUSED'});
let sends=0;
const retried=await requestViaProxy(site,{virtual:true},async proxy=>{
 if(++sends===1){assert.equal(proxy,old);throw failed();}
 return proxy;
},async(_,o)=>({proxy:o.refresh?'http://127.0.0.1:19009':old}));
assert.equal(retried,'http://127.0.0.1:19009');assert.equal(sends,2);
sends=0;
await assert.rejects(requestViaProxy(site,{},async()=>{sends++;throw failed();},async()=>({proxy:old})),{code:'MEDIA_PROXY_UNAVAILABLE'});
assert.equal(sends,2);
sends=0;
await assert.rejects(requestViaProxy(site,{},async()=>{sends++;throw failed();},async(_,o)=>({proxy:o.refresh?'':old})),{code:'MEDIA_PROXY_UNAVAILABLE'});
assert.equal(sends,1);
const direct=async()=>({proxy:''});
assert.equal(await requestViaProxy(site,{},()=>assert.fail('unexpected proxy connection'),direct),null);
await assert.rejects(requestViaProxy(site,{virtual:true},()=>assert.fail('virtual address without a proxy'),direct),{code:'MEDIA_PROXY_UNAVAILABLE'});
sends=0;
await assert.rejects(requestViaProxy(site,{},async()=>{sends++;throw Object.assign(Error('denied'),{status:403});},async()=>({proxy:old})),{status:403});
assert.equal(sends,1);
const controller=new AbortController();
await assert.rejects(requestViaProxy(site,{signal:controller.signal},async()=>{controller.abort();throw failed();},async()=>({proxy:old})),{name:'AbortError'});
console.log('MEDIA_ROUTES_OK proxy changes, refresh, environment fallback, NO_PROXY, credentials, timeout, cancellation, no direct retry');

// Simulate real Chromium main-frame failures without changing OS settings.
let attempts=0,closed=0,mode='recovered';
class SimulatedWindow extends EventEmitter{
 constructor(){
  super();
  const wc=this.webContents=new EventEmitter();
  wc.session={setProxy:async settings=>assert.notEqual(settings.mode,'direct'),setPermissionRequestHandler(){},
   webRequest:{onBeforeRequest(){}},clearStorageData:async()=>{}};
  wc.setAudioMuted=wc.setWindowOpenHandler=()=>{};
  wc.debugger={attach(){},sendCommand:async()=>{}};
  wc.executeJavaScript=async source=>source==='ready'?true:source==='extract'?'found':'';
 }
 async loadURL(url){
  if(url==='about:blank')return;
  attempts++;
  if(mode==='missing')this.webContents.emit('did-navigate',{},url,404);
  else if(mode!=='recovered'||attempts===1)this.webContents.emit('did-fail-load',{},-130,'ERR_PROXY_CONNECTION_FAILED',url,true);
 }
 isDestroyed(){return !!this.done;}
 destroy(){this.done=true;closed++;}
}
const parser=createParserBrowser({BrowserWindow:SimulatedWindow});
const request=()=>parser.extract({url:site.href,ready:'ready',extract:'extract',timeout:1500});
const keys=['HTTPS_PROXY','https_proxy','NO_PROXY','no_proxy'];
const original=keys.map(k=>process.env[k]);
try{
 process.env.HTTPS_PROXY=old;process.env.https_proxy=old;
 delete process.env.NO_PROXY;delete process.env.no_proxy;
 assert.equal(await request(),'found');assert.equal(attempts,2);assert.equal(closed,2);
 attempts=0;mode='unavailable';await assert.rejects(request(),{code:'MEDIA_PROXY_UNAVAILABLE'});assert.equal(attempts,2);
 attempts=0;mode='missing';await assert.rejects(request(),{code:'PARSER_NOT_FOUND'});assert.equal(attempts,1);
 assert.equal(closed,5);
}finally{
 parser.close();
 for(const [i,k] of keys.entries()){
  if(original[i]===undefined)delete process.env[k];else process.env[k]=original[i];
 }
}
console.log('PARSER_RETRY_OK one automatic retry on -130, bounded failure, no retry on removed content, closed browser windows');
