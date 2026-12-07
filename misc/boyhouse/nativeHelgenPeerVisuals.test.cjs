const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), vm=require('node:vm');
const {NativeHelgen,NativeHelgenStore}=require('../../skymp5-server/ts/campaign/nativeHelgen');
const visuals=require('../../skymp5-server/ts/campaign/nativeHelgenPeerVisuals');
const client=path.resolve(__dirname,'../../skymp5-client');
const ts=require(require.resolve('typescript',{paths:[client]}));

function compiled(file,deps) {
  const code=ts.transpileModule(fs.readFileSync(path.join(client,'src',file),'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  const mod={exports:{}};
  vm.runInNewContext(code,{module:mod,exports:mod.exports,require:id=>id.endsWith('/nativeHelgenPeerVisuals')?visuals:deps[id]||{}});
  return mod.exports;
}

test('gear and attacks follow authenticated visible party peers, including a changed or late loadout',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bh-peer-gear-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let clock=1000,seq=0;
  const packets=[], store=new NativeHelgenStore(dir);
  const server=new NativeHelgen({connected:()=>true,supports:()=>true,capture:()=>()=>true,actor:()=>0,
    imported:()=>undefined,recordType:id=>({70:'ARMO',71:'WEAP',72:'SPEL',73:'MISC',79686:'RACE'})[id],
    send:(user,p)=>packets.push({...p,user})},store,()=>clock);
  const members=[0,1,2].map(user=>({user,profile:user+100,name:'Player '+user}));
  server.begin(members.slice(0,2)); server.begin(members.slice(2));
  const seen=(u,op)=>packets.filter(p=>p.user===u && p.op===op);
  const send=(u,op,data={})=>{
    const {token,run}=seen(u,'offer')[0];
    server.packet(u,{version:1,run,token,op,...data});
  };
  const pose=(u,branch=1)=>send(u,'observe',{seq:++seq,stage:220,world:0,cell:0x5de24,pos:[0,0,0],
    rot:[0,0,0],sit:0,completed:false,drawn:true,branch});
  for (const {user} of members) send(user,'ready');
  const id=seen(0,'offer')[0].self;
  const gear={worn:[70,71],left:[71],leftSpell:72,rightSpell:0};
  const changed={...gear,worn:[71],left:[],leftSpell:0};
  send(0,'gear',{gear});
  send(0,'appearance',{appearance:{name:'Prisoner',raceId:79686,isFemale:false,weight:50,hairColor:0,skinColor:0,
    headpartIds:[],headTextureSetId:0,options:Array(19).fill(0),presets:Array(4).fill(0),tints:[]},armor:[70]});
  pose(1); pose(0);
  assert.deepEqual(seen(1,'peerAppearance').at(-1).gear,gear);
  assert.deepEqual(seen(1,'peerAppearance').at(-1).armor,[]);
  assert.equal(seen(1,'peer').at(-1).drawn,true);
  clock+=250;
  send(0,'gear',{gear:{...gear,worn:[73]}});
  pose(0);
  assert.equal(seen(1,'peerGear').length,0);
  clock+=2000;
  send(0,'gear',{gear:changed});pose(0); // Guest is paused.
  assert.equal(seen(1,'peerGear').length,0);
  pose(1);clock+=250;pose(0);clock+=250;pose(0);
  assert.deepEqual(seen(1,'peerGear').map(p=>p.gear),[changed]);
  send(0,'action',{id:1,name:'attackStartLeftHand',peer:999});
  send(0,'action',{id:1,name:'attackStartLeftHand'});
  send(0,'action',{id:2,name:'KillMoveStart'});
  send(0,'action',{id:3,name:'attackPowerStart_2HMSprint'});
  assert.deepEqual(seen(1,'peerAction').map(p=>[p.peer,p.id,p.name]),[[id,1,'attackStartLeftHand'],[id,3,'attackPowerStart_2HMSprint']]);
  clock+=250;pose(1,2);send(0,'action',{id:4,name:'attackStart'});
  assert.equal(seen(1,'peerAction').length,2);
  clock+=250;pose(1);pose(0);clock+=2000;send(0,'action',{id:5,name:'attackStart'});
  assert.equal(seen(1,'peerAction').length,2);
  assert.equal(seen(2,'peerAction').length+seen(2,'peerGear').length+seen(2,'peerAppearance').length,0);
  assert.equal(JSON.stringify(store.data).includes('"worn"'),false);
});

test('local capture filters inventory by equipped hand and replays each remote attack once on its live handle',()=>{
  const gearUpdates=[],player={};
  const {NativeHelgenService}=compiled('services/services/nativeHelgenService.ts',{
    './clientListener':{ClientListener:class{}},
    '../../campaign/nativeHelgenKeepSaves':{NativeHelgenKeepSaves:class{}},
    '../../campaign/nativeHelgenNaming':{NativeHelgenNaming:class{}},'../../messages':{MsgType:{CustomPacket:1}},
    '../../sync/equipment':{getEquipment:()=>({inv:{entries:[
      {baseId:71,count:2,worn:true,wornLeft:true},{baseId:70,count:1,worn:true},{baseId:99,count:1},
      {baseId:73,count:0,worn:true},{baseId:0xfe123456,count:1,worn:true}]},leftSpell:72,rightSpell:0xff000123})}});
  const gearService=Object.assign(Object.create(NativeHelgenService.prototype),{send:(op,data)=>gearUpdates.push(data.gear),
    sp:{Game:{getFormEx:id=>id},Armor:{from:id=>id===70},Weapon:{from:id=>id===71}}});
  gearService.publishGear(player,1000);gearService.publishGear(player,1500);
  assert.deepEqual(JSON.parse(JSON.stringify(gearUpdates)),[{worn:[70,71],left:[71],leftSpell:72,rightSpell:0}]);
  const queue=[], messages=[];
  let hook;
  const controller={on(){},once:(_,cb)=>queue.push(cb),emitter:{on(){},emit:(_,msg)=>messages.push(msg)}};
  const sender=new NativeHelgenService({hooks:{sendAnimationEvent:{add:h=>hook=h}}},controller);
  sender.offer={run:'test',token:'test',party:[1,2]};sender.connected=true;sender.state='playing';
  const graph=(id,name,ok=true)=>hook.leave({selfId:id,animEventName:name,animationSucceeded:ok});
  graph(0x14,'attackStart');graph(0x14,'attackRelease');graph(0x14,'attackStart',false);
  graph(0xff000011,'attackStart');graph(0x14,'KillMoveStart');
  queue.splice(0).forEach(cb=>cb());
  assert.deepEqual(messages.map(msg=>[msg.reliability,JSON.parse(msg.message.contentJsonDump).name]),
    [['reliable','attackStart'],['reliable','attackRelease']]);
  const received=[];
  sender.peers={action:(...args)=>received.push(args)};
  const incoming={op:'peerAction',run:'test',token:'test',peer:2,id:16,name:'MRh_SpellAimedStart'};
  sender.packet(incoming);sender.packet({...incoming,token:'stale'});assert.equal(received.length,0);
  queue.splice(0).forEach(cb=>cb());
  assert.deepEqual(received,[[2,16,'MRh_SpellAimedStart']]);
  graph(0x14,'attackStart');sender.offer=undefined;queue.splice(0).forEach(cb=>cb());
  assert.equal(messages.length,2);
  const events=[], actor={is3DLoaded:()=>true,isDisabled:()=>false,isDead:()=>false};
  let handle=2;
  const {NativeHelgenPeers}=compiled('campaign/nativeHelgenPeers.ts',{});
  const peers=new NativeHelgenPeers({Game:{getFormEx:()=>actor},Actor:{from:a=>a},getReferenceHandle:()=>handle,
    Debug:{sendAnimationEvent:(a,name)=>{assert.equal(a,actor);events.push(name);}}},[{id:2,name:'Guest'}],1);
  peers.receive(2,1,{stage:220,cell:0x5de24,world:0,pos:[0,0,0],rot:[0,0,0],sit:0,branch:0,completed:false});
  Object.assign(peers.peers.get(2),{ref:0xff000011,handle});
  peers.action(2,1,'attackStart');peers.action(2,1,'attackStart');peers.action(2,2,'KillMoveStart');
  peers.action(2,3,'blockStart');handle++;peers.action(2,4,'blockStop');
  assert.deepEqual(events,['attackStart','blockStart']);
});

test('shared-world remote gear revision zero is applied once after the body streams in',()=>{
  let loaded=false;
  const calls=[], body={is3DLoaded:()=>loaded}, model={equipment:{inv:{entries:[]},numChanges:0}};
  const {FormView}=compiled('view/formView.ts',{
    skyrimPlatform:{Actor:{from:ref=>ref},storage:{}},
    './playerCharacterDataHolder':{PlayerCharacterDataHolder:{getCrosshairRefId:()=>0}},
    '../sync/animation':{setDefaultAnimsDisabled(){}},
    '../sync/equipment':{isBadMenuShown:()=>false,applyEquipment:(ref,gear)=>{calls.push([ref,gear]);return true;}},
  });
  const view=Object.assign(Object.create(FormView.prototype),{refrId:0xff000011,spawnMoment:Date.now()-1000,
    isSetNodeTextureSetApplied:true,isSetNodeScaleApplied:true,animState:{}});
  view.eqState=view.getDefaultEquipState();
  view.applyAll(body,model);
  assert.equal(calls.length,0);
  loaded=true;view.applyAll(body,model);view.applyAll(body,model);
  assert.deepEqual(calls,[[body,model.equipment]]);
});
