const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../../skymp5-client');
const ts=require(require.resolve('typescript',{paths:[root]}));
const source=ts.transpileModule(fs.readFileSync(path.join(root,'src/campaign/nativeHelgenCombat.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
function client(self,id,proxy,deferAnimations=false){
  let now=2000, target=0x14,health=1,handle=7,visible=true,engaged=true;
  const events=[],attacks=[],mod={exports:{}},deps={
    '../sync/actorvalues':{getMaximumActorValue:()=>100},
    '../../../skymp5-server/ts/campaign/nativeHelgenEncounterRefs.json':require('../../skymp5-server/ts/campaign/nativeHelgenEncounterRefs.json'),
    '../../../skymp5-server/ts/campaign/nativeHelgenEncounterAliases.json':require('../../skymp5-server/ts/campaign/nativeHelgenEncounterAliases.json')};
  vm.runInNewContext(source,{module:mod,exports:mod.exports,Date:{now:()=>now},require:name=>deps[name]});
  const ref=id=>({getFormID:()=>id,getPositionX:()=>0,getPositionY:()=>4736,getPositionZ:()=>393,
    getParentCell:()=>({getFormID:()=>0x5de24}),is3DLoaded:()=>true,isDead:()=>false});
  const guide=ref(0x2bf9e),player=ref(0x14);
  const poses=[],pending=[];
  const enemy={...ref(id),isInCombat:()=>engaged,getAngleZ:()=>0,
    translateTo:(...args)=>poses.push(args),isDeleted:()=>false,isDisabled:()=>false,getBaseObject:()=>ref(0xaafac),
    getCombatTarget:()=>ref(target),getActorValuePercentage:()=>health,getActorValue:()=>health*100,
    damageActorValue:(_name,amount)=>{health-=amount/100;},stopCombat:()=>{},startCombat:t=>{engaged=true;target=t.getFormID();events.push(target);}};
  const sp={setNativeHelgenCombatTarget:(_id,h,to)=>{if(h===handle)target=to;},getReferenceHandle:()=>handle,Actor:{from:o=>o},Game:{getFormEx:k=>k===id?enemy:k===0x2bf9e?guide:null},
    resolveNativeHelgenEnemy:a=>a===173?id:0,writeLogs(){},Debug:{sendAnimationEvent:(_a,n)=>{
      if (deferAnimations) pending.push(n);
      else if(renderer.animationAllowed(id,n))attacks.push(n);
    }}};
  const renderer=new mod.exports.NativeHelgenCombat(sp,self,{combatMember:x=>x===proxy?3-self:0,combatBody:m=>m===3-self&&visible?ref(proxy):null});
  const sample={cell:0x5de24,world:0,branch:2,stage:270,pos:[0,4736,393]};
  return {renderer,events,attacks,poses,sample,idle:()=>{engaged=false;target=0;},
    flush:()=>{for(const n of pending.splice(0))if(renderer.animationAllowed(id,n))attacks.push(n);},
    read:(delta=0)=>{now+=delta;return renderer.sample(player,{isStageDone:k=>k===270 && sample.stage>=270},sample);},
    target:n=>{target=n;},health:()=>health,replace:()=>handle++,visible:value=>{visible=value;}};
}
test('an observer maps the host player to a local party body, follows a guide switch and replays one accepted attack',()=>{
  const host=client(1,0xff010301,0xff030310), guest=client(2,0xff000417,0xff00099a);
  assert.equal(host.read()[0].target,1); assert.equal(guest.read()[0].target,2);
  const state={actor:-173,target:1,health:0.67,owner:1,attacks:[{id:100,name:'attackStart'}]};
  guest.renderer.receive({branch:2,seq:1,states:[state]},1);guest.read();
  guest.target(0x14);guest.renderer.update();assert.equal(guest.read()[0].target,1);
  assert.deepEqual(guest.events,[0xff00099a]);assert.deepEqual(guest.attacks,['attackStart']);
  assert.ok(Math.abs(guest.health()-0.67)<1e-6);assert.equal(guest.renderer.animationAllowed(0xff000417,'attackStart'),false);
  guest.read(300);assert.equal(guest.read()[0].target,1);assert.equal(guest.attacks.length,1);
  guest.renderer.receive({branch:2,seq:2,states:[{...state,target:0x2bf9e}]},2);guest.read();
  assert.equal(guest.events.at(-1),0x2bf9e);
  guest.renderer.receive({branch:2,seq:1,states:[state]},2);guest.read();
  assert.equal(guest.events.length,2);
  guest.replace();assert.equal(guest.renderer.animationAllowed(0xff000417,'attackStart'),true);
  guest.read(1400);assert.equal(guest.renderer.animationAllowed(0xff000417,'attackStart'),true);
  host.renderer.animationSent(0xff010301,'attackStart');assert.equal(host.read()[0].attacks[0].name,'attackStart');
  host.read(800);assert.equal(host.read()[0].attacks,undefined);
});
test('a loaded but idle alias at stage 250 follows the host pose and enters the same fight before native stage 270',()=>{
  const guest=client(2,0xff000417,0xff00099a);
  guest.sample.stage=250;guest.idle();
  const row=guest.read()[0];assert.equal(row.engaged,false);assert.deepEqual([...row.pos],[0,4736,393]);
  const d={actor:-173,target:1,owner:1,pos:[160,4700,395],yaw:80,health:0.75,attacks:[{id:1,name:'bowAttackStart'}]};
  guest.renderer.receive({branch:2,seq:1,states:[d]},1);
  guest.read();assert.equal(guest.poses.length,1);assert.deepEqual(guest.poses[0].slice(0,6),[160,4700,395,0,0,80]);
  assert.deepEqual(guest.events,[0xff00099a]);assert.deepEqual(guest.attacks,['bowAttackStart']);
  assert.equal(guest.health(),0.75);
});

test('a missing party body leaves the enemy free to attack until the target streams in',()=>{
  const guest=client(2,0xff000417,0xff00099a);
  guest.read();guest.visible(false);
  guest.renderer.receive({branch:2,seq:1,states:[{actor:-173,owner:1,target:1,health:1}]},1);
  guest.read();
  assert.equal(guest.renderer.animationAllowed(0xff000417,'attackStart'),true);
  assert.deepEqual(guest.events,[]);
  guest.visible(true);guest.read();
  assert.equal(guest.renderer.animationAllowed(0xff000417,'attackStart'),false);
});
test('all graph events in a queued authoritative attack batch replay once',()=>{
  const id=0xff000417,guest=client(2,id,0xff00099a,true);guest.read();
  const state={actor:-173,target:2,health:1,owner:1,attacks:[
    {id:11,name:'bowAttackStart'},{id:12,name:'bowRelease'}]};
  guest.renderer.receive({branch:2,seq:1,states:[state]},1);
  guest.read();guest.flush();guest.read();guest.flush();
  assert.deepEqual(guest.attacks,['bowAttackStart','bowRelease']);
  assert.equal(guest.renderer.animationAllowed(id,'bowAttackStart'),false);
});
