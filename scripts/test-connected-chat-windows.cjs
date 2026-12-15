'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createConnectedChats,conversationUrl,IDLE_GRACE,PROBE_INTERVAL}=require('../connected-chat-windows');
const URL='https://chatgpt.com/c/abc-123';
class Window extends EventEmitter{
 constructor(r){super();this.visible=false;this.destroyed=false;this.max=false;this.geometry={...r.bounds};this.loads=0;this.webContents=Object.assign(new EventEmitter(),{getURL:()=>this.url,isDestroyed:()=>this.destroyed,isLoading:()=>!!this.loading,isCurrentlyAudible:()=>!!this.audible,getOSProcessId:()=>123,executeJavaScriptInIsolatedWorld:async()=>true});}
 show(){this.visible=true;this.emit('show');} showInactive(){this.show();} focus(){}
 hide(){this.visible=false;} isVisible(){return this.visible;} isDestroyed(){return this.destroyed;}
 setSkipTaskbar(v){this.skip=v;} maximize(){this.max=true;} isMaximized(){return this.max;}
 getNormalBounds(){return this.geometry;} getTitle(){return 'Chat';}
 loadURL(url){this.url=url;this.loads++;return Promise.resolve();}
 destroy(){this.destroyed=true;this.visible=false;this.emit('closed');}
 close(){this.destroy();}
}
function fixture(){
 let active=1,visible=true,free=1,time=0;
 const windows=[],missing=new Set();
 const manager=createConnectedChats({createWindow:r=>{const w=new Window(r);windows.push(w);return w;},activeTab:()=>active,tabExists:id=>!missing.has(id),mainVisible:()=>visible,memory:()=>({free,total:64*1024**3}),now:()=>time,inspect:async wc=>wc.safe===false?null:{safe:true,scroll:42}});
 const add=(tabId=active)=>manager.add({tabId,url:URL,bounds:{x:100,y:50,width:1000,height:800}});
 return {manager,windows,add,activate:id=>{active=id;manager.sync();},main:v=>{visible=v;manager.sync();},advance:ms=>time+=ms,free:v=>free=v,missing};
}
test('warm switch preserves renderer, independent unaffected, main hide/restore',()=>{
 const f=fixture(),a=f.add(),b=f.add(null),[w,i]=f.windows;
 f.activate(2);assert.equal(w.visible,false);assert.equal(w.skip,true);assert.equal(i.visible,true);assert.equal(i.skip,false);
 f.activate(1);assert.equal(w.visible,true);assert.equal(w.skip,true);assert.equal(w.loads,1);
 f.main(false);assert.equal(w.visible,false);assert.equal(i.visible,true);
 f.main(true);assert.equal(w.visible,true);assert.equal(f.manager.snapshot()[0].id,a);
 assert.equal(f.manager.snapshot()[1].id,b);
});
test('user-minimized chat is not restored by tab switching; released tab preserves chat',()=>{
 const f=fixture();f.add();const w=f.windows[0];w.visible=false;w.emit('minimize');
 f.activate(2);f.activate(1);assert.equal(w.visible,false);
 w.visible=true;w.emit('restore');assert.equal(f.manager.snapshot()[0].state,'visible');
 f.activate(2);f.manager.release(1);assert.equal(w.visible,true);assert.equal(w.skip,false);assert.equal(f.manager.snapshot()[0].tabId,null);
 w.close();assert.equal(f.manager.snapshot().length,0);
});
test('100 connections, pressure, ten recent warm, protected draft and pin, cold restore',async()=>{
 const f=fixture();for(let i=1;i<=100;i++){f.activate(i);f.add();f.advance(1);}
 f.activate(101);f.advance(IDLE_GRACE);
 f.windows[0].webContents.safe=false;f.manager.pin(2,true);
 f.windows[2].loading=true;f.windows[3].audible=true;
 f.windows[4].url='https://chatgpt.com/';
 await f.manager.sweep();assert.equal(f.manager.snapshot().filter(r=>r.state==='cold').length,0);
 f.advance(PROBE_INTERVAL);await f.manager.sweep();
 const states=f.manager.snapshot();assert.equal(states.filter(r=>r.state==='cold').length,85);
 assert.equal(states.slice(0,5).every(r=>r.state==='warm'),true);
 assert.equal(states.slice(-10).every(r=>r.state==='warm'),true);
 const old=f.windows[5];assert.equal(old.destroyed,true);
 f.activate(6);assert.equal(f.windows.at(-1).url,URL);assert.deepEqual(f.windows.at(-1).geometry,old.geometry);assert.equal(f.windows.at(-1).visible,true);
 f.activate(101);assert.equal(f.manager.pin(7,true),true);assert.equal(f.windows.at(-1).visible,false);
 assert.equal(f.manager.snapshot().find(r=>r.id===7).keepLoaded,true);
});
test('no eviction under normal memory and stale probe cannot discard active window',async()=>{
 const f=fixture();for(let i=1;i<=12;i++){f.activate(i);f.add();}
 f.activate(13);f.advance(IDLE_GRACE);f.free(32*1024**3);
 await f.manager.sweep();f.advance(PROBE_INTERVAL);await f.manager.sweep();
 assert.equal(f.manager.snapshot().every(r=>r.state==='warm'),true);
 f.free(1);await f.manager.sweep();f.advance(PROBE_INTERVAL);const pending=f.manager.sweep();
 f.activate(1);await pending;assert.equal(f.windows[0].destroyed,false);
});
test('only exact persisted ChatGPT conversation URLs can unload',()=>{
 for(const url of [URL,'https://chatgpt.com/c/123/'])assert.equal(conversationUrl(url),true);
 for(const url of ['https://chatgpt.com/','https://chatgpt.com/c/123?x=1','https://chatgpt.com.evil/c/123','https://chatgpt.com/g/g-123/c/123','http://chatgpt.com/c/123','invalid'])assert.equal(conversationUrl(url),false);
});
