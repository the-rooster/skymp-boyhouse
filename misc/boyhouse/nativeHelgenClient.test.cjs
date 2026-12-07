const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {EventEmitter} = require('node:events');
const root = path.resolve(__dirname,'../../skymp5-client');
const ts = require(require.resolve('typescript',{paths:[root]}));
function load(file, deps, clock) {
  const module={exports:{}};
  const source=ts.transpileModule(fs.readFileSync(path.join(root,'src',file),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(source,{module,exports:module.exports,Date:{now:clock},require:name=>{
    if (name.endsWith('/campaign/nativeHelgenPeerVisuals')) return require('../../skymp5-server/ts/campaign/nativeHelgenPeerVisuals');
    assert.ok(Object.hasOwn(deps,name),'unexpected dependency '+name); return deps[name];
  }});
  return module.exports;
}
const offer={op:'offer',version:1,customPacketType:'boyhouse.nativeHelgen',run:'1'.repeat(32),token:'2'.repeat(32),
  checkpointKey:'3'.repeat(32),self:1,leader:1,party:[{id:1,name:'Host'},{id:2,name:'Guest'}],checkpoint:0,resume:false};
function fixture(){
  const calls=[],sent=[],events=new EventEmitter(),bus=new EventEmitter();
  let now=1000,slot=false,escaped=false,menu=true,stage=12,cell=500,world=60,sit;
  const form=id=>({getFormID:()=>id});
  const player={is3DLoaded:()=>true,getParentCell:()=>form(cell),getWorldSpace:()=>world?form(world):null,
    getPositionX:()=>12772,getPositionY:()=>-72186,getPositionZ:()=>6067,
    isDead:()=>false,isBleedingOut:()=>false,isOnMount:()=>false,isSwimming:()=>false,isInKillMove:()=>false,isWeaponDrawn:()=>false,
    isInCombat:()=>false,getCombatState:()=>0,getActorValuePercentage:()=>1,
    getAngleX:()=>0,getAngleY:()=>0,getAngleZ:()=>75,getSitState:()=>sit??(stage<50?3:0)};
  const sp={storage:{},browser:{setVisible(){},setFocused(){}},printConsole(){},writeLogs(){},
    blockPapyrusEvents:b=>calls.push(['papyrus',b]),nativeHelgenMainMenu:start=>{calls.push(['menu',start]);return menu;},
    Ui:{isMenuOpen:()=>false},Utility:{isInMenuMode:()=>false},Game:{getPlayer:()=>player,getFormEx:form,isMovementControlsEnabled:()=>true},
    Quest:{from:()=>({getCurrentStageID:()=>stage,isCompleted:()=>stage>=900,isStageDone:n=>n===210&&stage>=210})},
    Actor:{from:()=>null},Armor:{from:x=>x}};
  const controller={on:events.on.bind(events),once:events.once.bind(events),emitter:bus};
  const peerModule=load('campaign/nativeHelgenPeers.ts',{'./nativeHelgenOverflow':{},'../sync/appearance':{},'../sync/movementApply':{},'../sync/equipment':{}},()=>now);
  class MockPeers {
    frame(){}
    update(){calls.push(['peers']);} clear(){calls.push(['clear']);return true;}
    receive(...args){calls.push(['peer',...args]);} forgetWorld(){} resetSequences(){} releaseCombat(){}
  }
  class Save {
    revision(){return String(calls.filter(c=>c[0]==='save').length);}
    available(){return slot;} resume(){calls.push(['resume']);return slot;}
    save(){calls.push(['save']);} saveEscape(){calls.push(['saveEscape']);}
    escapeAvailable(){return escaped;}
  }
  const {NativeHelgenService,validOffer}=load('services/services/nativeHelgenService.ts',{
    '../../campaign/nativeHelgenNaming':load('campaign/nativeHelgenNaming.ts',{},()=>now),
    '../../campaign/lobbyState':load('campaign/lobbyState.ts',{},()=>now),
    '../../campaign/nativeHelgenKeepSaves':load('campaign/nativeHelgenKeepSaves.ts',{},()=>now),
    '../../campaign/nativeHelgenCombat':{NativeHelgenCombat:class { sample(){return [];} reset(){} update(){} }},
    '../../campaign/nativeHelgenAliasEncounter':{NativeHelgenAliasEncounter:class { update(){} forgetWorld(){} }},
    '../../campaign/nativeHelgenEncounter':{NativeHelgenEncounter:class { update(){} forgetWorld(){} }},
    '../../campaign/nativeHelgenCheckpoints':{NativeHelgenCheckpoints:Save,captureHelgenCharacter:()=>({actual:true})},
    '../../campaign/nativeHelgenPeers':{...peerModule,NativeHelgenPeers:MockPeers},
    '../../sync/appearance':{getAppearance:()=>({name:'Prisoner'})},'../../sync/equipment':{getEquipment:()=>({inv:{entries:[]}})},
    '../../messages':{MsgType:{CustomPacket:1}},'./clientListener':{ClientListener:class {}}
  },()=>now);
  new NativeHelgenService(sp,controller);
  bus.on('sendMessage',e=>sent.push(JSON.parse(e.message.contentJsonDump)));
  const packet=(op,fields={})=>bus.emit('customPacketMessage',{message:{contentJsonDump:JSON.stringify({...offer,op,...fields})}});
  const tick=()=>events.emit('tick'), update=(ms=300)=>{now+=ms;events.emit('update');};
  return {calls,sent,sp,events,bus,packet,validOffer,peerModule,tick,update,
    ready(){bus.emit('connectionAccepted');packet('offer');tick();},
    start(){packet('start');bus.emit('gameLoad',{isNativeHelgen:true,isNewGame:true});menu=false;},
    stage:(s,c,w)=>{stage=s;cell=c;world=w;}, setSit:v=>sit=v, slot:v=>slot=v, escaped:v=>escaped=v};
}
test('native launch requires a bound offer, title readiness and authenticated all-ready start',()=>{
  const f=fixture();
  f.packet('offer');f.tick();assert.equal(f.sent.length,0);
  assert.equal(f.validOffer({...offer,party:[...offer.party,offer.party[0]]}),false);
  assert.equal(f.validOffer({...offer,party:Array.from({length:5},(_,i)=>({id:i+1,name:'P'}))}),false);
  const convoy=Array.from({length:32},(_,i)=>({id:i+1,name:'P'}));
  assert.equal(f.validOffer({...offer,overflow:true,party:convoy}),false);
  assert.equal(f.validOffer({...offer,overflow:true,visualOverflow:true,party:convoy}),true);
  assert.equal(f.validOffer({...offer,overflow:true}),false);
  assert.equal(f.validOffer({...offer,overflow:true,party:[...convoy,{id:33,name:'X'}]}),false);
  f.ready();assert.deepEqual(f.sent.map(s=>s.op),['ready']);
  f.packet('start',{token:'0'.repeat(32)});assert.deepEqual(f.calls,[['menu',false]]);
  f.start();assert.deepEqual(f.calls,[['menu',false],['papyrus',false],['menu',true]]);
  assert.equal(f.sp.storage.boyhouseNativeHelgenExpected,'new');assert.equal(f.sp.storage.boyhouseNativeHelgenActive,true);
  f.packet('start');f.update();assert.equal(f.calls.filter(c=>c[0]==='menu'&&c[1]).length,1);
  assert.equal(f.sent.at(-1).stage,12);assert.equal(f.sent.at(-1).sit,3);
});
test('checkpoint restoration, disconnected socket token renewal and no double new game',()=>{
  const f=fixture();f.slot(true);f.bus.emit('connectionAccepted');f.packet('offer',{resume:true});f.tick();
  f.packet('start');assert.equal(f.sp.storage.boyhouseNativeHelgenExpected,'checkpoint');
  assert.equal(f.calls.some(c=>c[0]==='resume'),true);
  f.bus.emit('gameLoad',{isNativeHelgen:true});f.bus.emit('connectionDisconnect');
  const n=f.sent.length;f.update();assert.equal(f.sent.length,n);
  f.bus.emit('connectionAccepted');const token='a'.repeat(32);
  f.packet('offer',{resume:true,token});f.tick();f.packet('start',{token});
  f.update();assert.equal(f.sent.findLast(s=>s.op==='observe').token,token);
  assert.equal(f.calls.filter(c=>c[0]==='resume').length,1);
});
test('native capture waits for actual completion plus confirmed durable final save',()=>{
  const f=fixture();f.ready();f.start();f.update(3000);
  assert.equal(f.calls.some(c=>c[0]==='save'),false);
  f.stage(210,0x5de24,0);f.packet('checkpoint',{checkpoint:3});f.update();for(let i=0;i<9;i++)f.update();
  assert.equal(f.calls.filter(c=>c[0]==='save').length,1);
  f.stage(900,600,60);f.packet('checkpoint',{checkpoint:4});f.update(2000);f.update(1300);f.update(1800);
  assert.equal(f.calls.filter(c=>c[0]==='saveEscape').length,1);
  assert.equal(f.sent.some(p=>p.op==='escape'),false);
  f.escaped(true);f.update();assert.deepEqual(f.sent.at(-1).character,{actual:true});
  f.packet('adopt',{self:2});f.update();assert.equal(f.sp.storage.boyhouseAdoptNativeHelgen,undefined);
  f.packet('adopt',{self:1});f.update();
  assert.equal(f.sp.storage.boyhouseAdoptNativeHelgen,true);assert.equal(f.sp.storage.boyhouseNativeHelgenActive,false);
  assert.equal(f.sent.at(-1).op,'adopted');
});
test('wrong peer sample, foreign world and branch never bind an authored role',()=>{
  const f=fixture(),anchors=[],removed=[];
  const renderer=new f.peerModule.NativeHelgenPeers({Game:{getFormEx:x=>x},Actor:{from:()=>({is3DLoaded:()=>true})},
    getTextsVisibility:()=> 'inheritBrowser',setTextsVisibility(){},createText:()=>0,setTextRefr:(_,id)=>anchors.push(id),
    destroyText:id=>removed.push(id),setTextRefrOffset(){},setTextRefrNode(){}},offer.party,1);
  const sample={stage:12,branch:0,cell:123,world:60,pos:[0,0,0],rot:[0,0,0],sit:3,completed:false};
  renderer.receive(3,1,sample);renderer.update(null,sample);assert.deepEqual(anchors,[]);
  renderer.receive(2,1,{...sample,pos:[NaN,0,0]});renderer.update(null,sample);assert.deepEqual(anchors,[]);
  renderer.receive(2,2,sample);renderer.update(null,sample);assert.deepEqual(anchors,[0x654f0]);
  renderer.receive(2,1,{...sample,world:0});renderer.update(null,sample);assert.deepEqual(removed,[]);
  renderer.left(2);renderer.update(null,sample);assert.deepEqual(removed,[0]);
});

test('shared locomotion steers horizontally in every gait and corrects pure elevation drift',()=>{
  const offsets=[],translations=[],ref={getAngleZ:()=>0,getPositionX:()=>2,getPositionY:()=>3,
    is3DLoaded:()=>true,translateTo:(...args)=>translations.push(args),
    keepOffsetFromActor:(_actor,x,y,z)=>offsets.push([x,y,z])};
  const {keepOffsetFromActor,applyMovement}=load('sync/movementApply.ts',{
    skyrimPlatform:{Actor:{from:()=>null}},'../lib/errors':{},'../services/spApiInteractor':{},
    '../extensions/objectReferenceEx':{ObjectReferenceEx:{getWorldOrCell:()=>1,getPos:()=>[2,3,-80],
      getDistance:(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]))}}
  },()=>1000);
  for(const runMode of ['Standing','Walking','Running','Sprinting'])
    keepOffsetFromActor(ref,{runMode,direction:0,rot:[0,0,0]},false);
  assert.deepEqual(offsets,[[0,0,0],[0,3,0],[0,3,0],[0,3,0]]);
  applyMovement(ref,{runMode:'Standing',direction:0,worldOrCell:1,pos:[2,3,20],rot:[0,0,0]});
  assert.deepEqual(translations.map(t=>t.slice(0,3)),[[2,3,20]]);
});

test('named peer keeps its own actor base across stream-out and clears dynamic identity on a native load',()=>{
  const forms=new Map(),collisions=[],removed=[],worn=[],labels=[],tints=[],refreshed=[],translations=[],gaits=[];
  let next=0xff000100, bases=0, clock=1000;
  const newBase=()=>{const id=next++;const b={type:'base',renderId:id,getFormID(){return this.renderId;},setEssential(){}};forms.set(id,b);++bases;return b;};
  const clone=(base,count,persist,disabled)=>{
    assert.deepEqual([count,persist,disabled],[1,false,true]);
    const id=next++,a={type:'actor',handle:id,getFormID:()=>id,getBaseObject:()=>base,is3DLoaded:()=>true,
      getPositionX:()=>10,getPositionY:()=>5,getPositionZ:()=>3,getAngleZ:()=>0,queueNiNodeUpdate:()=>refreshed.push(id),
      setGhost(){},setRestrained(){},blockActivation(){},setActorValue(){},setAngle(){},setPosition(){},
      enableNoWait(){},translateTo(...args){translations.push(args);},
      clearKeepOffsetFromActor(){},disableNoWait(){},delete(){removed.push(id);forms.delete(id);}};
    forms.set(id,a);return a;
  };
  const peers=load('campaign/nativeHelgenPeers.ts',{'./nativeHelgenOverflow':{},'../sync/appearance':{applyAppearance:newBase,
    applyTints(actor){tints.push(actor.getFormID());actor.getBaseObject().renderId=7;}},
    '../sync/equipment':{isBadMenuShown:()=>false,applyEquipment(_actor,gear){worn.push(...gear.inv.entries.map(e=>e.baseId));return true;}},
    '../sync/movementApply':{keepOffsetFromActor(_actor,movement){gaits.push(movement.runMode);}}},()=>clock);
  const sp={Game:{getFormEx:id=>forms.get(id)||{id}},Actor:{from:r=>r?.type==='actor'?r:null},
    ActorBase:{from:r=>r?.type==='base'?r:null},Armor:{from:r=>r},getReferenceHandle:id=>forms.get(id)?.handle,
    getTextsVisibility:()=> 'inheritBrowser',setTextsVisibility(){},createText:(_x,_y,name)=>{labels.push(name);return 3;},
    setTextRefr(){},setTextRefrNode(){},setTextRefrOffset(){},destroyText(){},setCollision:(id,on)=>collisions.push([id,on])};
  const r=new peers.NativeHelgenPeers(sp,offer.party,1),player={placeAtMe:clone};
  const p={stage:220,branch:2,cell:0x5de24,world:0,pos:[10,5,3],rot:[0,0,0],sit:0,completed:false};
  r.appearance(2,{name:'Named player',raceId:15,options:[],presets:[],headpartIds:[]},[18]);
  r.receive(2,1,p);r.update(player,p);r.update(player,p);
  assert.equal(bases,1);assert.equal(collisions.length,1);assert.deepEqual(worn,[18]);assert.deepEqual(labels,['Named player']);
  assert.deepEqual(tints,refreshed);assert.equal(tints.length,1);assert.equal(collisions[0][1],true);
  assert.deepEqual(translations,[]);
  clock+=250;r.receive(2,2,{...p,pos:[10,25,15],rot:[30,0,0]});r.update(player,p);
  assert.equal(gaits.at(-1),'Walking');assert.deepEqual(translations.at(-1).slice(0,6),[10,25,15,0,0,0]);
  clock+=250;r.receive(2,3,{...p,pos:[10,25,15],rot:[30,0,0]});r.update(player,p);
  assert.equal(gaits.at(-1),'Standing');
  r.update(player,{...p,branch:1});assert.equal(removed.length,1);
  r.update(player,p);assert.equal(bases,1);assert.equal(collisions.length,2);
  assert.deepEqual(tints,refreshed);assert.equal(tints.length,2);
  r.clear();r.forgetWorld();r.receive(2,1,p);r.update(player,p);assert.equal(bases,2);
});

test('original named square creates one checkpoint on foot, after the creator closes and menus release, with stock movement still locked',()=>{
  const f=fixture();f.ready();f.start();f.sp.Game.isMovementControlsEnabled=()=>false;
  f.packet('checkpoint',{checkpoint:2});f.stage(75,300,60);f.update();
  f.events.emit('menuClose',{name:'RaceSex Menu'});f.update();
  assert.equal(f.calls.some(c=>c[0]==='save'),false);assert.equal(f.sent.some(s=>s.op==='appearance'),false);
  f.events.emit('menuOpen',{name:'RaceSex Menu'});f.update();
  f.events.emit('menuClose',{name:'RaceSex Menu'});f.sp.Ui.isMenuOpen=m=>m==='MessageBoxMenu';f.update();
  f.sp.Ui.isMenuOpen=()=>false;f.sp.Utility.isInMenuMode=()=>true;f.update();
  f.sp.Utility.isInMenuMode=()=>false;f.setSit(3);f.update();
  assert.equal(f.calls.some(c=>c[0]==='save'),false);
  f.setSit(0);f.update();f.update();assert.equal(f.calls.filter(c=>c[0]==='save').length,1);
  f.stage(160,300,60);f.sp.Game.isMovementControlsEnabled=()=>true;f.update(5000);
  assert.equal(f.calls.filter(c=>c[0]==='save').length,2);
});
test('a resumed enrolled rider without an actual named local save restarts in the prospective player state',()=>{
  const f=fixture();f.bus.emit('connectionAccepted');f.packet('offer',{resume:true,checkpoint:2});f.tick();f.start();
  f.stage(75,300,60);f.update();assert.equal(f.sp.storage.boyhouseNativeHelgenExpected,'new');
  assert.equal(f.sent.some(p=>p.op==='appearance'),false);assert.equal(f.calls.some(c=>c[0]==='save'),false);
});

test('a rejected cosmetic appearance never interrupts the original quest, regular saving or authenticated observations',()=>{
  const f=fixture();f.ready();f.start();f.events.emit('menuOpen',{name:'RaceSex Menu'});
  f.events.emit('menuClose',{name:'RaceSex Menu'});f.packet('checkpoint',{checkpoint:2});f.stage(75,400,60);f.update();
  assert.ok(f.sent.some(p=>p.op==='appearance'));f.packet('appearanceRejected',{message:'invalid head part'});
  f.update(2600);assert.equal(f.sent.filter(p=>p.op==='appearance').length,2);
  assert.equal(f.calls.filter(c=>c[0]==='save').length,1);
  f.stage(220,0x5de24,0);f.packet('checkpoint',{checkpoint:3});f.update(2500);for(let i=0;i<9;i++)f.update();
  assert.equal(f.sent.findLast(p=>p.op==='observe').stage,220);assert.equal(f.calls.filter(c=>c[0]==='save').length,2);
});
test('confirmed handoff retains completed native save through a retry and releases only on authenticated entered',()=>{
  const f=fixture();f.sp.Debug={notification:s=>f.calls.push(['notification',s])};
  f.bus.emit('connectionAccepted');f.packet('offer',{adoptionAck:true});f.tick();f.start();
  f.stage(900,600,60);f.packet('checkpoint',{checkpoint:4});f.escaped(true);f.update();f.update(2000);
  f.packet('adopt',{self:1});f.update();f.packet('adopt',{self:1});f.update(2000);
  assert.equal(f.sent.filter(p=>p.op==='adopted').length,1);
  f.packet('entered',{self:2});f.packet('entered',{token:'0'.repeat(32)});
  assert.equal(f.sp.storage.boyhouseNativeHelgenActive,true);assert.equal(f.sp.storage.boyhouseAdoptNativeHelgen,undefined);
  f.packet('adoptFailed',{self:1,message:'retry'});f.packet('entered',{self:1});f.update(999);
  assert.equal(f.sent.filter(p=>p.op==='adopted').length,1);assert.equal(f.calls.filter(c=>c[0]==='notification').length,1);
  f.update(1);assert.equal(f.sent.filter(p=>p.op==='adopted').length,2);
  f.packet('entered',{self:1});assert.equal(f.sp.storage.boyhouseAdoptNativeHelgen,true);
  assert.equal(f.sp.storage.boyhouseNativeHelgenActive,false);f.packet('adopt',{self:1});f.update();
  assert.equal(f.sent.filter(p=>p.op==='adopted').length,2);assert.equal(f.calls.filter(c=>c[0]==='saveEscape').length,1);
});


test('a disconnected import confirmed by the returning lobby resumes through the saved survivor baseline',()=>{
  const f=fixture();f.bus.emit('connectionAccepted');f.packet('offer',{adoptionAck:true});f.tick();f.start();
  f.stage(900,600,60);f.packet('checkpoint',{checkpoint:4});f.escaped(true);f.update();f.update(2000);
  f.packet('adopt');f.update();
  const lobby=(fresh)=>f.packet('state',{customPacketType:'boyhouse.lobby',nativeHelgen:true,
    inviteFrom:null,openingAvailable:false,players:[{id:1,name:'Me',leader:null,ready:false,wagonOnboarding:fresh}]});
  lobby(false);assert.equal(f.sp.storage.boyhouseNativeHelgenActive,true);
  f.bus.emit('connectionDisconnect');f.bus.emit('connectionAccepted');
  lobby(true);assert.equal(f.sp.storage.boyhouseNativeHelgenActive,true);
  lobby(false);assert.equal(f.sp.storage.boyhouseNativeHelgenActive,false);
  assert.equal(f.sp.storage.boyhouseAdoptNativeHelgen,undefined); // Normal exact .ess restoration.
});


function namingFixture(heartbeat=false) {
  const f=fixture(),calls=f.calls;
  Object.assign(f.sp,{
    setNativeHelgenNamingPause:value=>(calls.push(['pause',value]),true),
    getTextsVisibility:()=> 'inheritBrowser',setTextsVisibility:v=>calls.push(['visibility',v]),
    createText:()=>0,setTextSize:()=>{},destroyText:id=>calls.push(['destroyText',id]),
  });
  f.bus.emit('connectionAccepted');f.packet('offer',{namingRendezvous:true,namingReleased:false,named:false,...(heartbeat?{namingHeartbeat:true}:{})});
  f.tick();f.start();f.packet('checkpoint',{checkpoint:2});f.stage(75,300,60);f.update();
  f.events.emit('menuOpen',{name:'RaceSex Menu'});
  return f;
}
test('a slower creator remains untouched while the named party member pauses through real-time network ticks',()=>{
  const quick=namingFixture(),slow=namingFixture();
  quick.events.emit('menuClose',{name:'RaceSex Menu'});
  quick.update(100); assert.ok(quick.calls.some(c=>c[0]==='save'));
  assert.equal(quick.calls.some(c=>c[0]==='pause'),false);quick.slot(true);quick.update(501);
  quick.update(10000);quick.tick();slow.update(10000);slow.tick();
  assert.deepEqual(quick.calls.filter(c=>c[0]==='pause'),[['pause',true]]);
  assert.equal(quick.sent.filter(p=>p.op==='named').length,2);
  assert.equal(slow.calls.some(c=>c[0]==='pause'),false);
  quick.packet('namedRelease',{token:'a'.repeat(32)});
  assert.equal(quick.calls.filter(c=>c[0]==='pause').length,1);
  slow.events.emit('menuClose',{name:'RaceSex Menu'});slow.update(100);slow.slot(true);slow.update(501);
  for(const f of [quick,slow]) {
    f.packet('namedRelease');f.packet('namedRelease');f.update();f.tick();
    assert.deepEqual(f.calls.filter(c=>c[0]==='pause'),[['pause',true],['pause',false]]);
    assert.deepEqual(f.calls.filter(c=>c[0]==='destroyText'),[['destroyText',0]]);
    assert.ok(f.calls.some(c=>c[0]==='save'));
  }
});
test('loss of connection and a lost party release cannot leave the native game paused',()=>{
  for(const mode of ['disconnect','timeout']) {
    const f=namingFixture();f.events.emit('menuClose',{name:'RaceSex Menu'});f.update(100);f.update(2000);
    if(mode==='disconnect')f.bus.emit('connectionDisconnect');else {f.update(126000);f.tick();}
    assert.deepEqual(f.calls.filter(c=>c[0]==='pause'),[['pause',true],['pause',false]]);
  }
});


test('an unconfirmed square save never delays the native pause beyond two seconds and is retried after release',()=>{
  const f=namingFixture();f.events.emit('menuClose',{name:'RaceSex Menu'});f.update(20);
  assert.equal(f.calls.filter(c=>c[0]==='save').length,1);f.update(2000);
  assert.deepEqual(f.calls.filter(c=>c[0]==='pause'),[['pause',true]]);
  f.packet('namedRelease');f.update(300);
  assert.equal(f.calls.filter(c=>c[0]==='save').length,2);
});


test('a connected creator may take ten minutes with signed heartbeats while stale or legacy heartbeats never extend the fallback',()=>{
  for(const mode of ['matched','legacy','wrongToken']){
    const f=namingFixture(mode!=='legacy');f.events.emit('menuClose',{name:'RaceSex Menu'});f.update(20);f.slot(true);f.update(501);
    for(let i=0;i<61;i++){f.update(10000);f.tick();f.packet('namedPending',mode==='wrongToken'?{token:'0'.repeat(32)}:{});}
    const pauses=f.calls.filter(c=>c[0]==='pause');
    assert.equal(pauses.length,mode==='matched'?1:2);
    if(mode==='matched'){f.packet('namedRelease');assert.equal(f.calls.filter(c=>c[0]==='pause').length,2);}
  }
});

