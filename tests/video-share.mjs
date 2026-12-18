import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {createServer} from 'node:http';
import {extractMediaUrl,inspectShareLink} from '../integration/packages/ui/share-link.js';
import {douyinTarget,readDouyinWork,fetchDouyinShare,douyinPoster} from '../integration/apps/desktop/douyin-share.mjs';
import {resolveDouyin,preferredDouyinMedia,canRetryFromShare,requireOptions} from '../integration/apps/desktop/douyin-resolver.mjs';
import {createYunxVideoParser} from '../integration/apps/desktop/yunx-video-parser.mjs';
import {openMediaResponse} from '../integration/apps/desktop/video-transfer.mjs';

// Synthetic page, IDs and media. Tests never need network or a login.
const id='7123456789012345678',short='https://v.douyin.com/Example938/';
const desktop='https://www.douyin.com/video/'+id;
const share='https://www.iesdouyin.com/share/video/'+id+'/';
const src='https://aweme.snssdk.com/aweme/v1/playwm/?a=preserved&auth=2';
const poster='https://p9-test.douyinpic.com/test.webp';
const info={aweme_id:id,desc:'山水同行',video:{width:1920,height:1080,duration:86000,play_addr:{url_list:[src]},cover:{url_list:[poster]}}};
const html=(items,status=0)=>'<script>window._ROUTER_DATA = '+JSON.stringify({loaderData:{layout:{},page:{videoInfoRes:{status_code:status,item_list:items}}}})+';</script>';
const controller=new AbortController(),signal=controller.signal;
const target=douyinTarget(short);
const result={title:'作品页',provider:'解析 · DOUYIN',options:[{id:'original',kind:'video',label:'完整视频'}]};
const response=(buffer,headers,statusCode=200)=>Object.assign(Readable.from([buffer]),{headers,statusCode});

for(const text of ['口令 👀 '+short+' 复制链接','（'+short+'）','《'+short+'》',short+'复制此链接，打开抖音',short+'，点击打开']){
  assert.equal(extractMediaUrl(text),short);
}
assert.equal(extractMediaUrl('分享 '+desktop+'。复制此链接'),desktop);
assert.equal(extractMediaUrl('https://example.org/path.mp4?sig=a%2B1&id=1-2'),'https://example.org/path.mp4?sig=a%2B1&id=1-2');
assert.deepEqual(douyinTarget(desktop),{url:share,id});
assert.equal(douyinTarget('https://www.douyin.com/user/person?modal_id='+id).id,id);
assert.equal(douyinTarget('https://www.douyin.com/note/'+id),null);
assert.equal(douyinTarget('https://www.douyin.com.evil.test/video/'+id),null);
assert.equal(douyinTarget('https://user@www.douyin.com/video/'+id),null);
assert.equal(douyinTarget('https://www.douyin.com:8543/video/'+id),null);
assert.equal(douyinTarget('http://127.0.0.1/'),null);
const cloud=inspectShareLink('分享 https://pan.baidu.com/s/1sample?pwd=hi92 复制');
assert.equal(cloud.platform,'baidu');assert.equal(cloud.accessCode,'hi92');assert(!cloud.url.includes('hi92'));
assert.equal(readDouyinWork(html([{...info,aweme_id:'7999000111222333444',desc:'推荐内容'},info]),id).title,info.desc);
for(const invalid of ['<p>请登录</p>','<script>window._ROUTER_DATA={broken}</script>',html([info],10),
    html([{...info,aweme_id:Number(id)}]),html([{...info,aweme_id:'7999000111222333444'}]),html([{...info,images:[{}]}]),
    html([{...info,video:{play_addr:{url_list:['http://127.0.0.1/test','https://bad.example/test.mp4']}}}])]){
  assert.throws(()=>readDouyinWork(invalid,id));
}
for(const extra of [{is_private:1},{status:{is_delete:true}},{video_control:{allow_download:false}}]){
  assert.throws(()=>readDouyinWork(html([{...info,...extra}]),id),{code:'DOUYIN_RESTRICTED'});
}
assert.throws(()=>requireOptions({options:[]}),{code:'YUNX_EMPTY_RESULT'});
const mp4=Buffer.alloc(1024);mp4.writeUInt32BE(24,0);mp4.write('ftyp',4);
const page=Buffer.from(html([info]));
const webp=Buffer.alloc(64);webp.write('RIFF');webp.write('WEBP',8);
let read=0;
const open=async(url,options)=>{
  assert(!options.headers.Cookie&&!options.headers.Authorization);
  options.checkTarget(new URL(url));
  if(url===short){
    options.checkTarget(new URL(share));
    return response(page,{'content-type':'text/html; charset=utf-8'});
  }
  if(url===src){
    assert.equal(options.range,'bytes=0-1023');
    assert.throws(()=>options.checkTarget(new URL('https://douyinvod.com.example.test/a')));
    assert.throws(()=>options.checkTarget(new URL('http://aweme.snssdk.com/test')));
    options.checkTarget(new URL('https://video-test.douyinvod.com/video.mp4'));
    read+=mp4.length;
    return response(mp4,{'content-range':'bytes 0-1023/9302109','content-type':'video/mp4'},206);
  }
  assert.equal(url,poster);
  return response(webp,{'content-type':'image/webp'});
};
let resolved;
const work=await fetchDouyinShare(target,{signal,open,onId:value=>{resolved=value;}});
assert.equal(resolved,id);assert.equal(work.media.url,src);assert.equal(read,1024);
assert.match(await douyinPoster(work,signal,open),/^data:image\/webp;base64,/);
assert.equal(await douyinPoster(work,signal,async()=>response(Buffer.alloc(40),{'content-type':'image/jpeg'})),null);
for(const bad of [
  ()=>response(mp4,{'content-type':'video/mp4'},200),
  ()=>response(mp4,{'content-type':'text/html','content-range':'bytes 0-1023/9302109'},206),
  ()=>response(Buffer.alloc(1024),{'content-type':'video/mp4','content-range':'bytes 0-1023/9302109'},206),
  ()=>response(mp4.subarray(0,128),{'content-type':'video/mp4','content-range':'bytes 0-1023/9302109'},206)
]){
  await assert.rejects(fetchDouyinShare(target,{signal,open:(u,o)=>u===src?bad():open(u,o)}));
}
await assert.rejects(fetchDouyinShare(douyinTarget(desktop),{signal,open:async(_,o)=>{o.checkTarget(new URL(share.replace(id,'7999000111222333444')));}}),{code:'DOUYIN_ID_MISMATCH'});
await assert.rejects(fetchDouyinShare(target,{signal,open:async(_,o)=>{o.checkTarget(new URL(share));return response(page,{'content-type':'text/html','content-length':3*1024*1024});}}),/超出限制/);
console.log('DOUYIN_PAGE_OK exact IDs, permissions, URLs, malformed data, image and bounded video probe');

const media={url:'https://media.example.org/desktop.mp4'};
const reader=async(t,{onId})=>{onId(id);return work;};
let closes=0;
const engineFactory=()=>({
  async request(q){if(q.action==='parse'){assert.equal(q.url,desktop);await pause(15);return result;}assert.equal(q.id,'original');return media;},
  close(){closes++;}
});
const entry={};
const opts={url:short,signal,engineFactory,shareReader:reader};
const quick=await resolveDouyin(entry,opts);
assert.equal(quick.title,info.desc);assert(!JSON.stringify(quick).includes('https://'));
assert.equal(await preferredDouyinMedia(entry,signal),media);assert.equal(closes,1);
const slow={};
await resolveDouyin(slow,{...opts,preferredMs:10,engineFactory:()=>({request:()=>pause(75),close(){closes++;}})});
assert.equal(await preferredDouyinMedia(slow,signal),work.media);assert.equal(closes,2);
const failed={};
await resolveDouyin(failed,{...opts,engineFactory:()=>{throw Error('desktop engine unavailable');}});
assert.equal(await preferredDouyinMedia(failed,signal),work.media);
const normal=await resolveDouyin({}, {...opts,url:desktop,shareReader:async()=>{throw Error('unknown page');}});
assert.equal(normal.title,result.title);
const early=await resolveDouyin({}, {...opts,url:desktop,shareReader:async(_,{signal})=>{await pause(70,undefined,{signal});return work;}});
assert.equal(early.title,result.title);
await assert.rejects(resolveDouyin({}, {...opts,url:desktop,shareReader:async()=>{throw Error('bad page');},
  engineFactory:()=>({request:async()=>({options:[]}),close(){}})}),{code:'YUNX_EMPTY_RESULT'});
const gated={};
await resolveDouyin(gated,{...opts,engineFactory:()=>({request:async()=>{await pause(15);throw Object.assign(Error('login'),{code:'PARSER_LOGIN_REQUIRED'});},close(){}})});
await assert.rejects(preferredDouyinMedia(gated,signal),{code:'PARSER_LOGIN_REQUIRED'});
assert(!canRetryFromShare({code:'PARSER_VERIFICATION_REQUIRED'}));assert(!canRetryFromShare({status:403}));
assert(canRetryFromShare({status:410}));assert(canRetryFromShare({code:'ECONNRESET'}));

const parser=createYunxVideoParser({shareReader:async(t,{signal})=>{await pause(100,undefined,{signal});return work;},engineFactory});
const jobId='video-'+randomUUID();
const pending=parser.parse({jobId,sourceText:short});
parser.stop(jobId);
const replacement=await parser.parse({jobId,sourceText:'https://example.org/source.png'});
await assert.rejects(pending);
assert.equal(replacement.title,'source.png');assert(parser.has(jobId));
assert.equal((await parser.parse({jobId,resume:true})).title,'source.png');
parser.close();assert(!parser.has(jobId));
const abort=new AbortController();
const cancel=resolveDouyin({}, {...opts,url:desktop,signal:abort.signal,shareReader:()=>pause(50),engineFactory:()=>({request:()=>pause(75),close(){}})});
abort.abort();await assert.rejects(cancel,{name:'AbortError'});
console.log('DOUYIN_RACE_OK quality preference, fallback, timeout, verification, stop, late completion and replacement');

let delivered=0;
const server=createServer((req,res)=>{
  if(req.url==='/start'){res.writeHead(302,{Location:'/offsite'});res.end();}
  else if(req.url==='/empty.mp4'){res.writeHead(200,{'Content-Length':0});res.end();}
  else if(req.url==='/fake.mp4'){res.writeHead(200,{'Content-Type':'text/html'});res.end('<h1>login</h1>');}
  else if(req.url==='/missing.mp4'){res.writeHead(404);res.end();}
  else if(req.url==='/auth.mp4'){res.writeHead(403);res.end();}
  else{delivered++;res.end('should not be contacted');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
  await assert.rejects(openMediaResponse('http://127.0.0.1:'+server.address().port+'/start',{
    allowTestLoopback:true,checkTarget:u=>{if(u.pathname!=='/start')throw Error('redirect refused');}
  }),/redirect refused/);
  const direct=createYunxVideoParser({allowTestLoopback:true});
  for(const [name,code] of [['empty','VIDEO_UNEXPECTED_RESPONSE'],['fake','VIDEO_UNEXPECTED_RESPONSE'],['missing','VIDEO_URL_UNAVAILABLE'],['auth','VIDEO_URL_RESTRICTED']]){
    const sourceText='http://127.0.0.1:'+server.address().port+'/'+name+'.mp4';
    await assert.rejects(direct.parse({jobId,sourceText}),{code});
    assert(!direct.has(jobId));
  }
  direct.close();
  assert.equal(delivered,0);
}finally{server.close();}
console.log('VIDEO_REDIRECT_OK every destination is checked before requesting it');
