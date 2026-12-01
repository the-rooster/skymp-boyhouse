const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../../skymp5-client'),ts=require(require.resolve('typescript',{paths:[root]}));
const source=ts.transpileModule(fs.readFileSync(path.join(root,'src/campaign/nativeHelgenKeepSaves.ts'),'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
function fixture(){
 let now=0;const calls=[],mod={exports:{}};
 vm.runInNewContext(source,{module:mod,exports:mod.exports,Date:{now:()=>now}});
 const v={health:1,combat:false,guideCombat:false,menu:false,foot:true,retired:true,stage:210,done:new Set([210]),
  mount:false,bleeding:false,swimming:false,killMove:false,dead:false,controls:true,generation:'first',witness:3};
 const guide={getParentCell:()=>({getFormID:()=>0x5de24}),is3DLoaded:()=>true,isInCombat:()=>v.guideCombat,
   getPositionX:()=>20,getPositionY:()=>20,getPositionZ:()=>0};
 const sp={Game:{getFormEx:()=>guide,isMovementControlsEnabled:()=>v.controls},Actor:{from:a=>a},
   Ui:{isMenuOpen:()=>v.menu},Utility:{isInMenuMode:()=>v.menu},writeLogs:(_tag,_time,msg)=>calls.push(msg)};
 const save={revision:()=>v.generation,save:()=>calls.push('save')},q={isStageDone:n=>v.done.has(n)};
 const actor={getActorValuePercentage:()=>v.health,getCombatState:()=>v.combat?1:0,isInCombat:()=>v.combat,
   isBleedingOut:()=>v.bleeding,isDead:()=>v.dead,isSwimming:()=>v.swimming,isOnMount:()=>v.mount,isInKillMove:()=>v.killMove};
 const m=new mod.exports.NativeHelgenKeepSaves(sp),step=(frames=1)=>{
   for(let i=0;i<frames;i++){now+=250;m.update(actor,q,{cell:0x5de24,world:0,branch:1,sit:v.foot?0:3,stage:v.stage,pos:[0,0,0]},
     v.witness,save,()=>v.retired);}
 };
 return {v,step,m,calls,count:()=>calls.filter(x=>x==='save').length};
}
test('a restored stage 460 Keep save never rewrites itself, subsequent authored progress waits for a safe confirmed revision',()=>{
 const f=fixture();f.v.stage=460;f.v.done.add(400);f.m.reset(true);f.v.combat=true;f.step(30);
 f.v.combat=false;f.step(25);assert.equal(f.count(),0);
 f.v.stage=500;f.v.done.add(500);
 for(const flag of ['guideCombat','combat','menu','mount','bleeding','swimming','killMove','dead']){
   f.v[flag]=true;f.step(12);f.v[flag]=false;
 }
 f.v.health=0.35;f.step(14);f.v.health=0.95;f.v.foot=false;f.step(14);f.v.foot=true;
 f.v.controls=false;f.step(12);f.v.controls=true;f.v.witness=2;f.step(12);f.v.witness=3;
 f.v.retired=false;f.step(20);assert.equal(f.count(),0);
 f.v.retired=true;f.step();assert.equal(f.count(),1);f.step(8);
 assert.ok(!f.calls.some(c=>c.includes('Confirmed')));f.v.generation='second';f.step(5);
 assert.ok(f.calls.some(c=>c.includes('Confirmed')&&c.includes('500')));f.step(65);assert.equal(f.count(),1);
 f.v.stage=650;f.v.done.add(650);f.step(12);assert.equal(f.count(),2);
});
test('an unchanged old save cannot acknowledge a failed write, retry only after a new safe opportunity',()=>{
 const f=fixture();f.step(14);assert.equal(f.count(),1);f.v.combat=true;f.step(70);
 assert.ok(f.calls.some(c=>c.includes('not confirmed')));assert.equal(f.count(),1);
 f.v.combat=false;f.step(8);assert.equal(f.count(),1);f.step(6);assert.equal(f.count(),2);
 f.v.generation='second';f.step(5);f.step(60);assert.equal(f.count(),2);
 f.m.reset(true);f.step(20);assert.equal(f.count(),2);
});

