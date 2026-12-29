'use strict';
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {app,BrowserWindow,session}=require('electron');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'xn-gestures-'));
const bundle=process.env.XUANNIAN_TEST_BUNDLE||path.resolve(__dirname,'..');
app.setPath('userData',root);
async function exercise(){
  const strip=document.querySelector('#windowDragStrip');
  const edge=document.querySelector('[data-resize-edge]');
  const calls=[];
  const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const emit=(target,type,x,y,id=7,button=0)=>target.dispatchEvent(
    new PointerEvent('pointer'+type,{pointerId:id,button,screenX:x,screenY:y,bubbles:true,cancelable:true}));
  const expect=(...events)=>{
    const actual=calls.splice(0);
    if (actual.join(' ')!==events.join(' ')) throw Error(JSON.stringify({events,actual}));
  };
  const start=(p)=>{calls.push('start:'+p.x+','+p.y);return true;};
  const move=p=>calls.push('move:'+p.x+','+p.y);
  const end=()=>calls.push('end');
  let begin=start,ack;
  window.nativeAPI={
    beginWindowMove:p=>begin(p),updateWindowMove:move,endWindowMove:end,
    beginWindowResize:(name,p)=>{calls.push(name);return start(p);},updateWindowResize:move,endWindowResize:end,
  };
  bindWindowMoveStrip();bindWindowMoveStrip();
  bindWindowResizeHandles();
  begin=p=>{start(p);return new Promise(resolve=>ack=resolve);};
  emit(strip,'down',1,2);
  emit(window,'move',10,15);
  emit(window,'up',20,25);
  await pause();expect('start:1,2');
  // The new gesture must not end before its predecessor has acknowledged.
  emit(edge,'down',-1,-2);
  emit(window,'up',-10,-20);
  ack(true);
  await pause();expect('move:20,25','end',edge.dataset.resizeEdge,'start:-1,-2','move:-10,-20','end');
  begin=start;
  emit(strip,'down',0,0,7,2);await pause();expect();
  emit(strip,'down',0,0);await pause();
  emit(window,'up',50,50,42);
  for(let i=0;i<100;i++)emit(window,'move',i,2*i);
  await frame();expect('start:0,0','move:99,198');
  emit(window,'up',0,0);await pause();expect('move:0,0','end');
  emit(strip,'down',1,4);await pause();
  strip.dispatchEvent(new FocusEvent('blur'));
  emit(window,'move',2,3);
  window.dispatchEvent(new FocusEvent('blur'));
  emit(window,'move',99,99);await pause();expect('start:1,4','move:2,3','end');
  begin=async()=>{throw Error('closed')};
  emit(strip,'down',3,3);await pause();emit(window,'up',4,4);await pause();expect();
  begin=start;
  emit(strip,'down',1,1);emit(window,'cancel',7,8);await pause();expect('start:1,1','end');
  const attachment=document.body.appendChild(document.createElement('article'));
  bindWindowGesture(attachment,{begin:start,update:move,end,threshold:5,onDrag:()=>calls.push('drag')});
  emit(attachment,'down',2,2);emit(window,'move',5,6);emit(window,'up',5,6);
  await pause();expect();
  emit(attachment,'down',2,2);emit(window,'move',9,12);emit(window,'move',11,12);
  emit(window,'up',70,92);
  await pause();expect('drag','start:2,2','move:70,92','end');
  await frame();expect();
}
app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}));
  const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
  try{
    await win.loadFile(path.join(bundle,'index.html'));
    await win.webContents.executeJavaScript('('+exercise.toString()+')()',true);
    console.log('WINDOW_GESTURE_OK delayed start, concurrent move and resize, rapid release, 100 updates/frame, blur, cancel, refused start, threshold');
  } finally { win.destroy(); }
}).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  try { fs.rmSync(root,{recursive:true,force:true,maxRetries:3}); } catch {}
  app.exit(process.exitCode||0);
});
