'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {EventEmitter} = require('node:events');
const load = require('./load-service.cjs');
const file = name => path.resolve('test-images',name);
const forever = () => new Promise(()=>{});
const data = 'data:image/png;base64,AAAA';
const image = text => ({
  isEmpty:()=>false, toDataURL:()=>text, getSize:()=>({width:16,height:16}),
  resize:({width,height})=>image(text+'-'+width+'x'+height),
});
async function run(platform) {
  const handlers = new Map();
  let next=0, decodes=0, icons=0, frames=0, mode='ok', version=1;
  const windows=[];
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      assert(options.webPreferences.sandbox && !options.webPreferences.nodeIntegration);
      this.webContents=new EventEmitter();
      this.webContents.executeJavaScript=async script=>{
        assert.match(script,/^window\.capture(?:Image|Video)Thumbnail\("file:/);
        frames++;
        if(mode==='crash') {
          this.webContents.emit('render-process-gone');
          throw Error('renderer lost');
        }
        if(mode==='hung-frame') return forever();
        return data+this.id;
      };
      this.id=++next;
      windows.push(this);
    }
    loadFile(target) {
      assert.equal(path.basename(target),'video-thumbnail.html');
      if(mode==='load-error') return Promise.reject(Error('bad load'));
      if(mode==='hung-load') return forever();
      return Promise.resolve();
    }
    isDestroyed(){return !!this.dead;}
    destroy(){this.dead=true;this.emit('closed');}
  }
  const fs={promises:{
    access:async()=>{},
    stat:async p=>{
      if(p.endsWith('denied.png')) throw Error('permission denied');
      if(p.endsWith('offline.png')) return forever();
      return {isFile:()=>true,size:5n,dev:2n,ino:BigInt(version),mtimeNs:12n,ctimeNs:123n};
    },
  }};
  const create=load('thumbnails',{
    fs,
    './platform':{runtimeLog(){},trimMapSize:(m,n)=>{while(m.size>n)m.delete(m.keys().next().value);}},
    '../file-search':{fileTypeForPath:p=>p.endsWith('.png')?'image':p.endsWith('.mp4')?'video':'document'},
    electron:{
      app:{async getFileIcon(p){icons++;if(mode==='icon-error')throw Error();return image(p);}},
      ipcMain:{handle:(key,fn)=>handlers.set(key,fn)},BrowserWindow,
      nativeImage:{async createThumbnailFromPath(p,{width,height}){
        decodes++;
        if(mode==='slow-system')return forever();
        if(mode!=='ok')throw Error('no native decoder');
        return image(data+p+width+'x'+height);
      }},
    },
  }, {process:{platform},setTimeout:(fn,ms)=>setTimeout(fn,ms===15000?3000:Math.ceil(ms/40))});
  const service=create({});
  const get=(name,options)=>handlers.get('file:getThumbnail')({},file(name),options);
  const icon=name=>handlers.get('file:getIcon')({},file(name));
  try {
    assert.equal(await handlers.get('file:getThumbnail')({},'relative.png'),'');
    for(const name of ['denied.png','offline.png','notes.txt'])assert.equal(await get(name),'');
    assert.equal(decodes,0);
    const same=await Promise.all(Array.from({length:25},()=>get('A.png')));
    assert.equal(new Set(same).size,1);
    assert.equal(decodes,1,'concurrent requests share decoding');
    await get('a.png');
    assert.equal(decodes,platform==='win32'?1:2,'case-sensitive volumes must keep both files');
    let before=decodes;
    version++;
    await get('A.png');
    assert.equal(decodes,before+1,'replaced file cannot reuse old result');
    assert((await get('A.png',{width:999,height:-10})).endsWith('160x32'));
    mode='icon-error';
    assert.equal(await icon('new.txt'),'');
    mode='ok';
    assert((await icon('new.txt')).endsWith('128x128'));
    await icon('new.txt');
    assert.equal(icons,2,'failed requests cannot poison the icon cache');
    for(let i=0;i<194;i++)await get('thumb-'+i+'.png');
    before=decodes;await get('A.png');assert.equal(decodes,before+1,'bounded LRU must evict');
    for(const scenario of ['load-error','hung-load','crash','hung-frame']) {
      mode=scenario;
      assert.equal(await get('clip.mp4'),'');
      assert(windows.at(-1).dead,'abandoned renderer retained after '+scenario);
    }
    mode='slow-system';
    const result=await get('clip.mp4');
    assert(result.startsWith(data));
    assert.equal(await get('clip.mp4'),result);
    assert.equal(next,5);
    mode='fallback';
    await Promise.all([get('left.png'),get('right.png')]);
    assert.equal(next,5,'healthy renderer should be shared');
    windows.at(-1).webContents.emit('render-process-gone');
    assert((await get('again.mp4')).startsWith(data));
    assert.equal(next,6);
    assert(frames>=5);
  } finally {service.destroyVideoThumbnailWindow();}
  assert(windows.every(win=>win.dead));
}
(async()=>{
  await run('win32');
  await run('darwin');
  console.log('THUMBNAILS_OK simulated platform keys, stable identity, overlapping reads, LRU, timeout, crash and decoder recovery');
})().catch(error=>{console.error(error);process.exitCode=1;});
