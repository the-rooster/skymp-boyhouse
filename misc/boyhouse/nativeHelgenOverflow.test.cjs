const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../../skymp5-client'),ts=require(require.resolve('typescript',{paths:[root]}));
const source=ts.transpileModule(fs.readFileSync(path.join(root,'src/campaign/nativeHelgenOverflow.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
function fixture(defer=false){
 let now=0,id=0xff000001,x=0,fail=false;const forms=new Map(),writes=[],logs=[];
 const mod={exports:{}};
 vm.runInNewContext(source,{module:mod,exports:mod.exports,Date:{now:()=>now}});
 function ref(n,base,original=false){
   const o={id:n,base,pos:[0,0,0],rot:[0,0,0],handle:n,deleted:false,disabled:!original,sit:0,
    getFormID:()=>n,getBaseObject:()=>({getFormID:()=>base}),is3DLoaded:()=>true,
    getPositionX:()=>o.pos[0],getPositionY:()=>o.pos[1],getPositionZ:()=>o.pos[2],
    getAngleX:()=>o.rot[0],getAngleY:()=>o.rot[1],getAngleZ:()=>o.rot[2],isDisabled:()=>o.disabled,isDeleted:()=>o.deleted,getSitState:()=>o.sit};
   for(const k of ['setPosition','setAngle','setGhost','blockActivation','setActorValue','setRestrained','enableNoWait',
    'disableNoWait','delete','clearKeepOffsetFromActor','stopCombat','sheatheWeapon','setVehicle','playIdle',
    'keepOffsetFromActor','tetherToHorse','setMotionType'])o[k]=(...args)=>{
     assert.equal(original,false,'mutated original stock ref '+n.toString(16)+' '+k);writes.push([n,k,args]);
     if(k==='setPosition'){if(defer)o.requested=args;else o.pos=args;}
     if(k==='setAngle')o.rot=args;
     if(k==='enableNoWait')o.disabled=false;
     if(k==='setMotionType')return {then(ok){ok();}};
     if(k==='delete')o.deleted=true;
     if(k==='keepOffsetFromActor')o.lead=args[0];
     if(k==='tetherToHorse')o.horse=args[0];
     if(k==='playIdle')o.sit=fail?0:3;
     return true;
   };
   forms.set(n,o);return o;
 }
 const originalHorse=ref(0xbb971,0xb9e1d,true),originalCart=ref(0xbb970,0x75c16,true);
 const sp={Game:{getFormEx:n=>forms.get(n)||{id:n}},Actor:{from:r=>r&&r.base&&r.base!==0x75c16?r:null},
    ObjectReference:{from:r=>r&&r.base?r:null},Idle:{from:r=>r},getReferenceHandle:n=>forms.get(n)?.handle,
    setCollision:(n,on)=>{assert.ok(n>=0xff000000);writes.push([n,'setCollision',[on]]);},
    setCarriageIgnoreCombat:(n,h)=>{assert.ok(n>=0xff000000);return false;},writeLogs:(...a)=>logs.push(a.at(-1))};
 const marker=ref(0xa9de8,0x3b,true);
 Object.assign(marker,{placeAtMe:(form,count,persist,disabled)=>{assert.deepEqual([count,persist,disabled],[1,false,true]);return ref(id++,form.id);}});
 const render=new mod.exports.NativeHelgenOverflow(sp);
 const step=(guests,stage=15)=>{
    now+=250;x+=60;originalHorse.pos=[x,1000,500];originalCart.pos=[x-200,1000,500];
    // Fixtures have a simple real translation from the simulated tether and
    // follow target; the implementation is forbidden to place either again.
    for(const r of forms.values())if(!r.deleted&&r.lead)r.pos=[r.lead.pos[0]-900,1000,500];
    for(const r of forms.values())if(!r.deleted&&r.horse)r.pos=[r.horse.pos[0]-200,1000,500];
    render.update(stage,guests);
 };
 return {render,writes,logs,forms,step,fail:()=>fail=true};
}
test('extra teams spawn on travelled samples only, drive by real tether/follow, never write to stock teams',()=>{
  const f=fixture(),riders=new Set([0,1,2,3,4]);for(let i=0;i<15;i++)f.step(riders);
  assert.equal(f.writes.length,0);
  for(let i=0;i<60;i++)f.step(riders);
  assert.ok(f.render.seat(0)>=0xff000000);assert.ok(f.render.seat(4)>=0xff000000);
  assert.equal(f.writes.filter(c=>c[1]==='keepOffsetFromActor').length,2);
  assert.equal(f.writes.filter(c=>c[1]==='tetherToHorse'&&c[2][0]).length,2);
  for(const r of f.forms.values())if(r.id>=0xff000000){
    assert.equal(f.writes.filter(c=>c[0]===r.id && c[1]==='setPosition').length,1);
    assert.equal(f.writes.filter(c=>c[0]===r.id && c[1]==='setAngle').length,1);
  }
  assert.ok(f.logs.filter(s=>s.includes('Observed independent')).length>=1);
  for(const r of f.forms.values())if(r.id>=0xff000000 && r.base===0x75c16) {
    const actions=f.writes.filter(w=>w[0]===r.id).map(w=>w[1]);
    assert.ok(actions.indexOf('enableNoWait')>actions.indexOf('setPosition'));
    assert.ok(actions.indexOf('tetherToHorse')>actions.indexOf('setMotionType'));
  }
  f.step(riders,40);assert.equal(f.render.seat(0),undefined);
  assert.ok([...f.forms.values()].filter(r=>r.id>=0xff000000).every(r=>r.deleted));
});
test('an unseated extra team retires without changing vanilla quest, carts or original actors',()=>{
  const f=fixture();f.fail();for(let i=0;i<100;i++)f.step(new Set([0]));
  assert.ok(f.logs.some(s=>s.includes('Removed trailing teams')));
  assert.ok([...f.forms.values()].filter(r=>r.id>=0xff000000).every(r=>r.deleted));
});
test('late cleanup does not delete a reused local ref handle',()=>{
  const f=fixture();for(let i=0;i<29;i++)f.step(new Set([0]));
  const id=f.render.seat(0);assert.ok(id);f.forms.get(id).handle++;
  f.step(new Set(),40);assert.equal(f.forms.get(id).deleted,false);
});

test('32 members use all 28 distinct trailing seats across exactly seven extra teams',()=>{
  const f=fixture(),guests=new Set(Array.from({length:28},(_,i)=>i));
  for(let frame=0;frame<170;frame++)f.step(guests);
  const physical=new Set(Array.from(guests,i=>f.render.seat(i)));
  assert.equal(physical.size,28);assert.ok([...physical].every(ref=>ref>=0xff000000));
  assert.equal(f.writes.filter(c=>c[1]==='tetherToHorse'&&c[2][0]).length,7);
  assert.equal(f.writes.filter(c=>c[1]==='keepOffsetFromActor').length,7);
  f.step(guests,40);
  assert.ok([...f.forms.values()].filter(r=>r.id>=0xff000000).every(r=>r.deleted));
});
test('a still-pending position cannot enable a rigid body at its spawn anchor',()=>{
  const f=fixture(true), guests=new Set([0]);for(let i=0;i<24;i++)f.step(guests);
  const bodies=[...f.forms.values()].filter(r=>r.id>=0xff000000);
  assert.equal(bodies.length,2);assert.ok(bodies.every(r=>r.disabled));
  assert.ok(!f.writes.some(w=>w[1]==='enableNoWait'));
  for(const ref of bodies)ref.pos=ref.requested;f.step(guests);
  assert.ok(bodies.every(r=>!r.disabled));assert.ok(!f.writes.some(w=>w[1]==='tetherToHorse'));
});
