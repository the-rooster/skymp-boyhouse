const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {NativeHelgenEncounters}=require('../../skymp5-server/ts/campaign/nativeHelgenEncounter');
const rows=require('../../skymp5-server/ts/campaign/nativeHelgenEncounterRefs.json');
const root=path.resolve(__dirname,'../../skymp5-client');
const ts=require(require.resolve('typescript',{paths:[root]}));
const compiled=ts.transpileModule(fs.readFileSync(path.join(root,'src/campaign/nativeHelgenEncounter.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const door=rows.find(r=>r.kind==='open'), spider=rows.find(r=>r.kind==='death' && !r.branch);
const soldier=rows.find(r=>r.kind==='death' && r.branch===2);
const sample=(row,branch=1)=>({world:0,cell:0x5de24,branch,stage:250,pos:row.pos});
function authority(){
  let now=1000, writes=0;
  const sent=[],sockets=new Map(),runs={a:{},b:{}};
  const host={store:{data:{runs},change:edit=>{writes++;edit(runs);}},record:s=>s.member,
    now:()=>now,current:s=>sockets.get(s.id)===s,live:run=>Array.from(sockets.values()).filter(s=>s.run===run),
    send:(s,op,p)=>sent.push([s.id,op,p])};
  const encounters=new NativeHelgenEncounters(host);
  const add=(id,branch=1,run='a',row=door)=>{
    const socket={id,run,member:{branch,witness:3},sample:sample(row,branch),sampleAt:now,ready:true};
    sockets.set(id,socket);return socket;
  };
  return {add,sent,encounters,runs,writes:()=>writes,advance:ms=>now+=ms};
}
function renderer(row){
  let now=1000,open=false,dead=false,protectedActor=false,hostile=true,locked=false;
  const emitted=[],writes=[];
  let baseId=row.base;
  const form=id=>({getFormID:()=>id});
  const ref={getFormID:()=>row.ref,getBaseObject:()=>form(baseId),getParentCell:()=>form(0x5de24),
    isDisabled:()=>false,isDeleted:()=>false,is3DLoaded:()=>true,isLocked:()=>locked,isActivationBlocked:()=>false,
    getOpenState:()=>open?1:3,setOpen:v=>{open=v;writes.push('open');},
    isDead:()=>dead,isHostileToActor:()=>hostile,isEssential:()=>false,
    getLeveledActorBase:()=>({isEssential:()=>false,isProtected:()=>protectedActor}),
    kill:()=>{dead=true;writes.push('death');}};
  const mod={exports:{}};
  vm.runInNewContext(compiled,{module:mod,exports:mod.exports,Date:{now:()=>now},require:id=>{
    assert.ok(id.endsWith('/nativeHelgenEncounterRefs.json'));return rows;
  }});
  const r=new mod.exports.NativeHelgenEncounter({Game:{getFormEx:id=>id===row.ref?ref:null},
    Actor:{from:x=>x},ObjectReference:{from:x=>x}},(...args)=>emitted.push(args));
  return {emitted,writes,r,setOpen:v=>open=v,setDead:v=>dead=v,setProtected:v=>protectedActor=v,setLocked:v=>locked=v,
    setBase:v=>baseId=v,setHostile:v=>hostile=v, update:(scope=sample(row))=>{now+=1200;r.update({},scope);}};
}
test('installed manifest excludes protected narrative actors, post-escape enemies, scripted/locked doors and aliases',()=>{
  assert.equal(rows.filter(r=>r.kind==='open').length,4);
  assert.equal(rows.filter(r=>r.kind==='death').length,17);
  assert.equal(new Set(rows.map(r=>r.ref)).size,rows.length);
  const ids=new Set(rows.map(r=>r.ref));
  for(const id of [0x14,0x2bf9e,0x2bfa2,0x1b131,0xb301c,0xb79ba,0x91657,0xb167f,0x91608,0xf8250]) assert.ok(!ids.has(id));
});
test('real native closed→open or alive→dead edge reported, persisted once and replayed to same branch only',()=>{
  for(const row of [door,spider]){
    const f=authority(),a=f.add(1,1,'a',row),b=f.add(2,1,'a',row),other=f.add(3,2,'a',row),foreign=f.add(4,1,'b',row);
    const r=renderer(row);r.update();
    if(row.kind==='open')r.setOpen(true);else r.setDead(true);
    r.update();assert.deepEqual(r.emitted,[[row.kind,row.ref,1]]);
    const packet={kind:row.kind,ref:row.ref,branch:1};
    f.encounters.packet(a,packet);f.encounters.packet(a,packet);
    assert.equal(f.writes(),1);assert.deepEqual(f.sent.map(x=>x[0]),[1,2]);
    const late=f.add(5,1,'a',row);f.encounters.observe(late);f.encounters.observe(late);
    assert.deepEqual(f.sent.map(x=>x[0]),[1,2,5]);
    const g=renderer(row);g.r.receive(f.sent.at(-1)[2]);g.update();g.update();
    assert.deepEqual(g.writes,[row.kind]);assert.deepEqual(g.emitted,[]);
    g.r.forgetWorld();if(row.kind==='open')g.setOpen(false);else g.setDead(false);g.update();
    assert.deepEqual(g.writes,[row.kind,row.kind],'restored checkpoint reapplies authenticated effects');
  }
});
test('stale/far/wrong branch or foreign world packets cannot alter persistent encounters',()=>{
  const f=authority(),a=f.add(1),p={kind:'open',ref:door.ref,branch:1};
  f.encounters.packet(a,{...p,ref:0xb167f});f.encounters.packet(a,{...p,kind:'death'});
  f.encounters.packet(a,{kind:'death',ref:soldier.ref,branch:1});
  f.encounters.packet(a,{...p,branch:2});a.member.witness=2;f.encounters.packet(a,p);a.member.witness=3;
  a.sample={...sample(door),world:60};f.encounters.packet(a,p);
  a.sample={...sample(door),pos:[0,0,0]};f.encounters.packet(a,p);a.sample=sample(door);
  f.advance(1501);f.encounters.packet(a,p);assert.equal(f.writes(),0);
});
test('local engine identity, locks, protected status and hostility remain authoritative',()=>{
  const d=renderer(door);d.r.receive({...door,branch:1});d.setLocked(true);d.update();assert.deepEqual(d.writes,[]);
  d.setLocked(false);d.setBase(0x123);d.update();assert.deepEqual(d.writes,[]);
  const n=renderer(soldier);n.r.receive({...soldier,branch:2});n.update(sample(soldier,1));
  n.setProtected(true);n.update(sample(soldier,2));n.setProtected(false);n.setHostile(false);n.update(sample(soldier,2));
  n.setHostile(true);n.update({...sample(soldier,2),cell:4});assert.deepEqual(n.writes,[]);
  n.update(sample(soldier,2));assert.deepEqual(n.writes,['death']);
});
