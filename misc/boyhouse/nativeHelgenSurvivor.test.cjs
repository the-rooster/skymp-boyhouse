const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const root=path.resolve(__dirname,'../../skymp5-client'),ts=require(require.resolve('typescript',{paths:[root]}));
function load(name,clock){
 const p=path.join(root,'src/services/services',name+'.ts'),mod={exports:{}};
 const js=ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(js,{module:mod,exports:mod.exports,Date:{now:clock},require:()=>({ClientListener:class {}})});
 return Object.values(mod.exports)[0];
}
function fixture(){
 let now=10000;
 const key='a'.repeat(32),calls=[],logs=[],engine=new EventEmitter(),emitter=new EventEmitter();
 const world={cleanSurvivorWorld:true}, spawn={readySurvivorKey:key};
 const state={combat:false,health:1,menu:false,stage:10,complete:false,signed:true};
 const q={getFormID:()=>0x4e50d,getCurrentStageID:()=>state.stage,isStageDone:n=>n<=state.stage};
 const actor={getSitState:()=>0,isSwimming:()=>false,isDead:()=>false,isBleedingOut:()=>false,isInCombat:()=>state.combat,
  getCombatState:()=>+state.combat,isOnMount:()=>false,isInKillMove:()=>false,getActorValuePercentage:()=>state.health};
 const sp={Quest:{from:x=>x},Game:{getFormEx:()=>q,getPlayer:()=>actor,isMovementControlsEnabled:()=>true},
  Ui:{isMenuOpen:()=>state.menu},Utility:{isInMenuMode:()=>state.menu},writeLogs:(_k,_t,msg)=>logs.push(msg),
  nativeHelgenSurvivor:(k,op,t)=>{calls.push([k,op,t]);return op==='save'?'245':op==='commit'?state.complete:true}};
 const ctrl={on:engine.on.bind(engine),emitter,lookupListener:()=>spawn};
 new (load('nativeHelgenSurvivorService',()=>now))(sp,ctrl,world);
 const step=n=>{for(let i=0;i<n;i++){now+=250;engine.emit('update')}};
 emitter.emit('campaignProjectionReady');step(20);
 return {key,state,calls,engine,emitter,step,world,spawn,logs,q};
}
test('returning to an unchanged original journal earns no save; a genuine later stage commits one keyed ticket while safe',()=>{
 const f=fixture(); f.step(160);assert.deepEqual(f.calls,[]);
 f.state.stage=20;f.state.combat=true;f.step(24);f.state.combat=false;f.state.health=0.1;f.step(24);
 f.state.health=1;f.state.menu=true;f.step(24);assert.deepEqual(f.calls,[]);
 f.state.menu=false;f.step(15);assert.deepEqual(f.calls,[[f.key,'save',undefined]]);
 f.state.complete=true;f.step(4);assert.deepEqual(f.calls.at(-1),[f.key,'commit','245']);
 f.step(150);assert.equal(f.calls.length,2);assert.ok(f.logs.some(m=>m.includes('stage 20')));
});
test('a clone, a private projection, a load, or a disconnected account cancels an unconfirmed save',()=>{
 for(const event of ['clone','private','gameLoad','connectionDisconnect','campaignProjectionPending']){
  const f=fixture();f.state.stage=20;f.step(15);assert.equal(f.calls.at(-1)[1],'save');
  if(event==='clone') f.emitter.emit('createActorMessage',{message:{isMe:false,refrId:0xff000ef2}});
  else if(event==='private') f.world.cleanSurvivorWorld=false;
  else f.emitter.emit(event);
  f.state.complete=true;f.step(2);assert.deepEqual(f.calls.at(-1),[f.key,'discard','245']);
  assert.ok(!f.calls.some(c=>c[1]==='commit'));
 }
});
test('a genuinely advanced secondary vanilla quest is eligible; projected worlds and unkeyed spawns are ineligible',()=>{
 const f=fixture(); const e={quest:{getFormID:()=>0x12345},stage:10};
 f.world.cleanSurvivorWorld=false;f.engine.emit('questStage',e);f.step(20);assert.deepEqual(f.calls,[]);
 f.world.cleanSurvivorWorld=true;f.step(1);f.engine.emit('questStage',e);f.step(15);assert.equal(f.calls.at(-1)[1],'save');
 const unsigned=fixture();unsigned.spawn.readySurvivorKey=undefined;unsigned.step(1);
 unsigned.engine.emit('questStage',e);unsigned.state.stage=20;unsigned.step(24);assert.deepEqual(unsigned.calls,[]);
});
test('normal join prefers the latest confirmed native VM, falls back to its immutable escape, and refuses an unrelated world',()=>{
 const Service=load('loadGameService',()=>10000),controller={on(){},emitter:{on(){}}};
 for(const [newer,escaped,allowed] of [[true,true,true],[false,true,true],[false,false,false]]){
  const seen=[],sp={nativeHelgenSurvivor:(k,op)=>{seen.push(op);return newer},nativeHelgenCheckpoint:(k,op)=>{seen.push(op);return escaped}};
  const svc=new Service(sp,controller);
  if(allowed)svc.loadHelgenEscape('a'.repeat(32));else assert.throws(()=>svc.loadHelgenEscape('a'.repeat(32)),/missing its Helgen escape/);
  assert.deepEqual(seen,newer?['load']:['load','loadEscape']);assert.equal(svc.isLoadingPlatformSave,allowed);
 }
});
