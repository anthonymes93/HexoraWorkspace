const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../toolbar.js'),'utf8');

function toolbar(){
 const actions=[],handlers={};
 let time=100;
 const target={addEventListener(type,fn){handlers[type]=fn;}};
 const document={...target,querySelector:()=>target,body:{classList:{toggle(){}}}};
 const window={innerWidth:1440,hexora:{async action(name,value){
  assert.equal(name,'compact-frame');
  actions.push(value);
 }}};
 vm.runInNewContext(source.slice(source.indexOf('let frameCompact='),source.indexOf('// The development marker')),
  {document,window,performance:{now:()=>time}});
 return {
  actions,
  move(y,x=700,buttons=0){time+=20;handlers.pointermove({clientX:x,clientY:y,buttons});},
  tap(){handlers.pointerdown({button:0,preventDefault(){}});},
  pause(){time+=450;}
 };
}

test('repeat flicks fit inside the 69px compact header',()=>{
 const t=toolbar();
 for(const start of [90,60,35,26]){
  t.move(start);
  t.move(0);
  t.tap(); // Same approach must only toggle once.
  t.pause();
 }
 assert.deepEqual(t.actions,[true,false,true,false]);
});

test('rail, controls, dragging and parked cursor do not toggle, direct taps do',()=>{
 const t=toolbar();
 for(const [x,buttons] of [[12,0],[1400,0],[700,1],[700,0]]){
  t.move(x===700&&!buttons?0:60,x,buttons);
  t.move(0,x,buttons);
  t.pause();
 }
 assert.deepEqual(t.actions,[]);
 t.tap();t.pause();t.tap();
 assert.deepEqual(t.actions,[true,false]);
});
