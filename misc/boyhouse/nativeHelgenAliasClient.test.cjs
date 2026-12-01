const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../../skymp5-client'),ts=require(require.resolve('typescript',{paths:[root]}));
const rows=require('../../skymp5-server/ts/campaign/nativeHelgenEncounterAliases.json');
const source=ts.transpileModule(fs.readFileSync(path.join(root,'src/campaign/nativeHelgenAliasEncounter.ts'),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
function fixture(alias,id){
 const row=rows.find(r=>r.alias===alias), sent=[],kills=[],guideId=[0,0x2bfa2,0x2bf9e][row.branch];
 let now=1000;
 const mod={exports:{}};
 vm.runInNewContext(source,{module:mod,exports:mod.exports,Date:{now:()=>now},require:()=>rows});
 const form=id=>({getFormID:()=>id}),cell=form(0x5de24),guide={...form(guideId),getParentCell:()=>cell,getCombatTarget:()=>null};
 const state={id,handle:12,base:row.base,protected:false,dead:false,combat:false,target:guideId,armed:true,stage300:false};
 const actor={getFormID:()=>state.id,getBaseObject:()=>form(state.base),getParentCell:()=>cell,is3DLoaded:()=>true,
   isDisabled:()=>false,isDeleted:()=>false,isEssential:()=>false,getLeveledActorBase:()=>({isEssential:()=>false,isProtected:()=>state.protected}),
   getPositionX:()=>100,getPositionY:()=>4800,getPositionZ:()=>390,isInCombat:()=>state.combat,
   getCombatTarget:()=>form(state.target),isHostileToActor:()=>false,isDead:()=>state.dead,
   kill(killer){assert.equal(killer,null);kills.push(state.id);state.dead=true;}};
 const sp={writeLogs(){},resolveNativeHelgenEnemy:a=>a===alias?state.id:undefined,
   Game:{getFormEx:i=>i===state.id?actor:i===guideId?guide:null},Actor:{from:x=>x},getReferenceHandle:()=>state.handle};
 const quest={...form(0x3372b),isStageDone:n=>n===270?state.armed:n===300?state.stage300:false};
 const render=new mod.exports.NativeHelgenAliasEncounter(sp,(a,b)=>sent.push([a,b]));
 const sample={world:0,cell:0x5de24,stage:270,branch:row.branch,pos:[100,4800,390]};
 const update=(patch={})=>{now+=1100;render.update(form(0x14),quest,{...sample,...patch});};
 return {sent,kills,state,render,update,row};
}
test('a personal native-guided fight publishes its authored alias and replays only when the other local actor fights the guide',()=>{
 for(const row of rows){
   const f=fixture(row.alias,0xff000ce2),g=fixture(row.alias,0xff000837);
   f.state.combat=true;f.update();f.state.dead=true;f.state.combat=false;f.update({stage:280});
   assert.deepEqual(f.sent,[[row.alias,row.branch]]);
   const receipt={alias:row.alias,branch:row.branch,kind:'death'};
   f.render.receive(receipt);f.update();assert.equal(f.sent.length,1);
   g.render.receive(receipt);g.update();assert.deepEqual(g.kills,[]);
   g.state.combat=true;g.update({stage:260});g.update();
   assert.deepEqual(g.kills,[0xff000837]);assert.deepEqual(g.sent,[]);
 }
});
test('unarmed, replaced, protected, distant, retired and cross-branch alias identities cannot be killed',()=>{
 const f=fixture(173,0xff000cee),p={alias:173,branch:2,kind:'death'};f.state.combat=true;
 for(const change of [{ref:0xff000cee},{branch:1},{alias:12},{kind:'open'}]) f.render.receive({...p,...change});
 f.update();assert.deepEqual(f.kills,[]);
 f.state.id++;f.state.handle++;f.state.combat=false;f.render.receive(p);f.update();assert.deepEqual(f.kills,[]);
 f.state.combat=true;f.state.base++;f.update();f.state.base--;
 f.state.protected=true;f.update();f.state.protected=false;
 f.state.armed=false;f.update();f.state.armed=true;f.state.stage300=true;f.update();f.state.stage300=false;
 f.update({world:60});f.update({branch:1});f.update({pos:[0,0,0]});f.update({stage:300});assert.deepEqual(f.kills,[]);
 f.state.target=0x9876;f.update();assert.deepEqual(f.kills,[]);
 f.state.target=0x2bf9e;f.update();assert.deepEqual(f.kills,[0xff000cef]);
 f.state.dead=false;f.state.combat=false;f.render.forgetWorld();f.update();assert.equal(f.kills.length,1);
});

