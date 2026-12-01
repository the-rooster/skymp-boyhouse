"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {NativeHelgen,NativeHelgenStore}=require("../../skymp5-server/ts/campaign/nativeHelgen");
const {validateCharacter}=require("../../skymp5-server/ts/campaign/nativeHelgenCharacter");
const limits=require("../../skymp5-server/ts/campaign/nativeHelgenLoot.json");
const recordType=id=>({79686:"RACE",15:"MISC",77772:"SPEL"})[id];
const appearance={name:"Prisoner",raceId:79686,isFemale:false,weight:50,hairColor:0,skinColor:0,headpartIds:[],
  headTextureSetId:0,options:Array(19).fill(0),presets:Array(4).fill(0),tints:[]};
function character(count=1) {
  const inventory={entries:[{baseId:15,count}]};
  return {appearance,inventory,equipment:{inv:inventory,numChanges:0},spells:[77772],actorValues:{...limits.actorValues[79686],level:3,health:120,healthPercentage:0.65,staminaPercentage:0.3,magickaPercentage:1}};
}
test("the intro validates stock races, acquired items, matching equipment and known spells",()=>{
  assert.deepEqual(validateCharacter(character(338),recordType,limits),character(338));
  assert.throws(()=>validateCharacter(character(339),recordType,limits),/count/);
  for (const altered of [{level:1},{health:121},{healRate:5},{magickaPercentage:1.1}]) {
    const c=character(); Object.assign(c.actorValues,altered); assert.throws(()=>validateCharacter(c,recordType,limits));
  }
  const pilot=character();
  pilot.appearance={...appearance,options:[...Array(18).fill(0.25),3.4028234663852886e38]};
  const actual=validateCharacter(pilot,recordType,limits);
  assert.deepEqual(actual.appearance.options,[...Array(18).fill(0.25),0]);
  pilot.appearance.options[17]=3.4028234663852886e38;
  assert.throws(()=>validateCharacter(pilot,recordType,limits),/morph at 17/);
  const trained=character();
  trained.actorValues.level=65535;
  trained.actorValues.health=100+limits.levelUpPoints*65534;
  trained.actorValues.stamina=100;
  assert.deepEqual(validateCharacter(trained,recordType,limits).actorValues,trained.actorValues);
  trained.actorValues.magicka=100+limits.levelUpPoints;
  assert.throws(()=>validateCharacter(trained,recordType,limits),/level budget/);
  const wrong=character();wrong.equipment.inv={entries:[]};
  assert.throws(()=>validateCharacter(wrong,recordType,limits),/disagree/);
  for(const invalid of [{spells:[123]}, {appearance:{...appearance,extra:"arbitrary"}}])
    assert.throws(()=>validateCharacter({...character(),...invalid},recordType,limits));
});
test("original player perks and DLC startup passives survive import and cannot be equipped",()=>{
  const spells=[0x1711d,0x1711f,0x2012ccc,0x4027332,0x403b563];
  assert.deepEqual(limits.startupAbilities,spells);
  const survivor=character(), lookup=id=>spells.includes(id) || id===0x17120 ? "SPEL" : recordType(id);
  survivor.spells.push(...spells);
  assert.deepEqual(validateCharacter(survivor,lookup,limits).spells,survivor.spells);
  survivor.equipment.leftSpell=spells[0];
  assert.throws(()=>validateCharacter(survivor,lookup,limits),/unsupported equipped spell/);
  delete survivor.equipment.leftSpell;
  survivor.spells.push(0x17120);
  assert.throws(()=>validateCharacter(survivor,lookup,limits),/unsupported spell/);
});
test("a Ralof survivor retains the original captain's armor, Gunjar's gear and the Keep key",()=>{
  const survivor=character(), inventory=survivor.inventory;
  const items=[
    [10,12,"MISC"],[79288,1,"WEAP"],[79567,1,"ARMO"],[79572,1,"ARMO"],[79573,1,"ARMO"],
    [79574,1,"ARMO"],[79760,1,"WEAP"],[80253,15,"AMMO"],[80254,1,"WEAP"],[243042,1,"WEAP"],
    [248318,1,"ARMO"],[248320,1,"ARMO"],[683387,1,"ARMO"],[683391,1,"ARMO"],[741752,1,"KEYM"],
  ];
  const types=new Map(items.map(([id,,type])=>[id,type]));
  const lookup=id=>types.get(id)??recordType(id);
  inventory.entries=items.map(([baseId,count])=>({baseId,count,...([79760,683387,683391].includes(baseId)?{worn:true}:{})}));
  assert.deepEqual(validateCharacter(survivor,lookup,limits).inventory,inventory);
  // Exactly one created captain wears this helmet. The officer and the
  // original Warden chest each carry one Keep key.
  assert.equal(limits.items[0x136cf],1);
  assert.equal(limits.items[0xb5178],2);
  inventory.entries.find(e=>e.baseId===0x136cf).count=2;
  assert.throws(()=>validateCharacter(survivor,lookup,limits),/count for 0x136cf/);
  inventory.entries.find(e=>e.baseId===0x136cf).count=1;
  inventory.entries.find(e=>e.baseId===0xb5178).count=3;
  assert.throws(()=>validateCharacter(survivor,lookup,limits),/count for 0xb5178/);
});
test("private start, observed milestones, compatible peers, restart and authenticated adoption",t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"bh-native-helgen-"));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const offers=new Map(),packets=[],receipts=new Map(),actors=new Map();let time=1, failImport=true;
  const api={connected:()=>true,supports:()=>true,capture:()=>()=>true,actor:u=>actors.get(u)??0,recordType,imported:p=>receipts.get(p),
    send:(user,p)=>{packets.push({...p,user});if(p.op==="offer") offers.set(user,p);},
    adopt:(s,m,party)=>{
      if (failImport) { failImport=false;throw Error("Temporary import failure"); }
      assert.deepEqual(m.character,character());assert.deepEqual(party,[100,101,102]);
      receipts.set(s.profile,s.run);actors.set(s.user,2222);return 2222;
    }};
  const create=()=>new NativeHelgen(api,new NativeHelgenStore(directory),()=>time+=300);
  let native=create();
  const me={profile:100,user:0,name:"Host"},peer={profile:101,user:1,name:"Guest"};
  native.begin([me,peer],[100,101,102]);native.begin([{user:2,profile:222,name:"Other"}]);
  const send=(user,op,more={})=>{const {token,run}=offers.get(user);native.packet(user,{version:1,token,run,op,...more});};
  const seen=(user,op)=>packets.filter(p=>p.user===user&&p.op===op);
  const initial=offers.get(0);
  assert.notEqual(initial.token,offers.get(1).token);assert.notEqual(initial.checkpointKey,offers.get(1).checkpointKey);
  send(0,"ready");assert.equal(seen(0,"start").length,0);send(1,"ready");send(2,"ready");
  assert.equal(seen(1,"start").length,1);
  let seq=1;
  const observe=(u,stage,world,branch=0,completed=false)=>send(u,"observe",{seq:seq++,stage,world,cell:world?111:0x5de24,
    pos:world?[12772,-72186,6067]:[0,0,0],rot:[0,0,0],sit:0,branch,completed});
  observe(0,900,60,0,true);send(0,"escape",{character:character()});assert.equal(seen(0,"adopt").length,0);
  observe(0,15,60);observe(1,15,60);observe(0,14,60);
  assert.ok(seen(1,"peer").some(p=>p.stage===14));assert.equal(seen(2,"peer").length,0);
  for(const u of [0,1]) observe(u,80,60);
  observe(1,220,0,2);observe(0,210,0,1);
  assert.ok(seen(1,"peerLeft").length);
  native.disconnect(0);native=create();
  assert.equal(native.attach(me),true);
  const resumed=offers.get(0);
  assert.equal(resumed.resume,true);assert.equal(resumed.run,initial.run);
  assert.equal(resumed.checkpointKey,initial.checkpointKey);assert.notEqual(resumed.token,initial.token);
  assert.equal(resumed.checkpoint,3);send(0,"ready");
  native.packet(0,{...initial,op:"observe",version:1,seq:999,world:60,stage:900,completed:true});
  observe(0,900,60,1,true);send(0,"escape",{character:character(339)});
  assert.ok(seen(0,"error").at(-1).message.includes("count"));
  send(0,"escape",{character:character()});assert.equal(seen(0,"adopt").at(-1).self,1);
  send(0,"adopted");assert.equal(seen(0,"adoptFailed").length,1);
  assert.equal(seen(0,"entered").length,0);assert.equal(actors.size,0);
  send(0,"adopted");assert.equal(seen(0,"entered").length,1);assert.equal(native.attach(me),false);
  assert.equal(native.checkpointKey(100,resumed.run),resumed.checkpointKey);
  assert.equal(native.checkpointKey(101,"different"),undefined);
});

test("a rider dropped before New Game can return after the group's start",t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"bh-native-ready-"));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  let now=100;
  const messages=[];
  const api={connected:()=>true,supports:()=>true,capture:()=>()=>true,actor:()=>0,imported:()=>undefined,
    send:(user,p)=>messages.push({user,...p})};
  const native=new NativeHelgen(api,new NativeHelgenStore(directory),()=>now);
  const group=Array.from({length:5},(_,i)=>({user:i,profile:500+i,name:"Rider "+i}));
  assert.throws(()=>native.begin(group),/up to four/);
  assert.equal(Object.keys(native.store.data.runs).length,0);
  native.begin(group.slice(0,2));
  native.packet(0,{...messages[0],op:"ready"});
  native.disconnect(1);native.poll();
  assert.equal(messages.filter(p=>p.op==="start").length,0);
  now+=30001;native.poll();assert.equal(messages.filter(p=>p.op==="start").length,1);
  native.attach(group[1]);assert.equal(messages.at(-1).resume,true);
});

test("an experimental large original intro needs every rider's capability and persists the decision",t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"bh-native-large-"));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  let legacy=30;
  const sent=[], api={overflow:true,connected:()=>true,capture:()=>()=>true,actor:()=>0,supports:()=>true,
    supportsOverflow:user=>user!==legacy,imported:()=>undefined,send:(user,p)=>sent.push({user,...p})};
  const create=()=>new NativeHelgen(api,new NativeHelgenStore(directory));
  const group=Array.from({length:32},(_,user)=>({user,profile:10000+user,name:"Prisoner "+user}));
  let service=create();
  assert.throws(()=>service.begin(group),/convoy client/);
  assert.equal(sent.length,0);legacy=-1;service.begin(group);
  assert.equal(sent.length,32);assert.equal(new Set(sent.map(p=>p.checkpointKey)).size,32);
  assert.ok(sent.every(p=>p.overflow===true && p.party.length===32 && p.run===sent[0].run));
  service=create();service.attach(group[30]);assert.equal(sent.at(-1).overflow,true);
  assert.equal(sent.at(-1).checkpointKey,sent[30].checkpointKey);
});
