"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {HelgenWagonOnboarding,arrival,road} = require("../../skymp5-server/ts/campaign/helgenWagonOnboarding");
const {refs} = require("../../skymp5-server/ts/campaign/helgenProcession");
const {createProcessionRoute,landingAt} = require("../../skymp5-server/ts/campaign/helgenProcessionRoute");
const route = createProcessionRoute(2);

const veteran = 0xff000000, first = veteran+1, second = first+1;
const copy0 = first+20, binding = "private.indexed.boyhouse.campaignReference";
const staging = "private.boyhouse.helgenWagonPlacements";
const phase = "campaign:"+first+":helgen";
function fixture() {
  let now = 0, active = false, arrived = false;
  const records = new Map(), get = (id,k) => records.get(id)[k];
  const writes = [], server = {
    get, set(id,k,v) { assert.notEqual(k,"questCommand"); assert.notEqual(k,"private.boyhouse.questAdapters");
      if (id===copy0 || id===copy0+1) assert.notEqual(k,"locationalData","the native setter only supports actors");
      records.get(id)[k]=structuredClone(v); writes.push([id,k]); },
    findFormsByPropertyValue:() => [],setHelgenProcessionRoster(){},
    callPapyrusFunction(type,cls,op,form,values){
      assert.equal(type,"method");assert.equal(cls,"ObjectReference");
      const record=records.get(parseInt(form.desc,16));
      assert.ok(["SetPosition","SetAngle"].includes(op));
      record.locationalData[op === "SetPosition" ? "pos" : "rot"]=[...values];
    },
    getDescFromId:id=>id.toString(16), getIdFromDesc:s=>parseInt(s,16),
    getActorsByProfileId:p=>records.has(p) ? [p] : [], getUserByActor:id=>id-veteran,
    isConnected:u=>Number.isInteger(u) && u>=0 && u<3, getUserGuid:u=>"connection-"+u,
    getUserActor:u=>veteran+u, getGameplayBlocked:()=>false
  };
  const saved = new Map();
  for (const actor of [veteran,first,second]) records.set(actor,{appearance:{},worldInstance:"",
    locationalData:{pos:[80,20,5],rot:[0,0,1]},...(actor===veteran ? {} : {[arrival]:{status:"pending"}})});
  const copies={};
  for (const [i,{original,baseId}] of refs.entries()) {
    const copy=copy0+i;
    copies[server.getDescFromId(original)]=server.getDescFromId(copy);
    const record={baseDesc:server.getDescFromId(baseId),worldInstance:phase,worldOrCellDesc:"3c:Skyrim.esm",isDisabled:i%2===1,
      locationalData:{...road,pos:[22400+i*50,-94000,13905]},[binding]:{
        owner:server.getDescFromId(first),original:server.getDescFromId(original)}};
    if ([0x2bfa2,0x198ba].includes(original)) record.isDisabled=false;
    if (original===0x198ba) record.worldOrCellDesc=record.locationalData.cellOrWorldDesc="213a0:Skyrim.esm";
    if (original===0x1b131) record.worldOrCellDesc=record.locationalData.cellOrWorldDesc="1677c:Skyrim.esm";
    records.set(copy,record); saved.set(copy,structuredClone(record));
  }
  records.get(first)["private.boyhouse.referenceAllocations"]={copies};
  const authority={sameParty:()=>true,enter(actor,owner,area) {
    assert.equal(owner,first);assert.equal(area,"helgen");records.get(actor).worldInstance=phase;
  }, transition(actor,owner) { assert.equal(owner,null);records.get(actor).worldInstance=""; }};
  const carts={active:()=>active,hasSample:()=>true,atDestination:()=>now >= route.durationMs,begin(owner) {
    assert.equal(owner,first);active=true;return {arrive(){arrived=true;active=false;return true;},cancel(){active=false;}};
  }};
  const create=(starts=[])=>new HelgenWagonOnboarding(server,authority,carts,()=>now,starts);
  return {create,server,authority,records,saved,writes,setTime(value){now=value;},arrived:()=>arrived};
}

test("only pending characters join the wagon, restore private placements, and reenter shared play",()=>{
  const f=fixture(), driver=f.create(), veteranBefore=structuredClone(f.records.get(veteran));
  assert.equal(driver.pending(veteran),false);assert.equal(driver.pending(first),true);
  assert.equal(driver.pending(42),true);
  driver.launch([first,second]);
  for(let i=0;i<5;i++)driver.poll();
  assert.equal(driver.groups.get(first).phase,"seated");
  assert.ok(f.records.get(first)[staging]);
  for (const original of [0x2bfa2,0x198ba]) {
    const copy=copy0+refs.findIndex(r=>r.original===original);
    assert.equal(f.records.get(copy).isDisabled,true);
    assert.ok(!driver.groups.get(first).rig.cast.some(row=>row.actor===copy));
    assert.deepEqual(f.records.get(copy).locationalData,f.saved.get(copy).locationalData);
  }
  assert.deepEqual(f.records.get(veteran),veteranBefore);
  f.setTime(route.durationMs);driver.poll();assert.equal(driver.groups.get(first).phase,"halted");
  f.setTime(route.durationMs+8000);driver.poll();assert.equal(f.arrived(),true);
  assert.equal(f.records.get(second)[arrival].status,"arrived");
  f.setTime(route.durationMs+14999);driver.poll();assert.equal(f.records.get(first).worldInstance,phase);
  f.setTime(route.durationMs+15000);driver.poll();
  for(const id of [first,second]){
    assert.deepEqual(f.records.get(id)[arrival],{status:"complete"});
    assert.equal(f.records.get(id).worldInstance,"");assert.deepEqual(f.records.get(id).locationalData,landingAt(route.frame(route.durationMs).poses[0],id===first ? 1 : 2));
    assert.equal(driver.pending(id),false);
  }
  for(const [id,old] of f.saved)assert.deepEqual(f.records.get(id),old);
  assert.deepEqual(f.records.get(veteran),veteranBefore);
});

test("interrupted arrivals recover from persisted actor state after loss of the driver",()=>{
  const f=fixture(), initial=f.create();
  initial.launch([first,second]);initial.poll();initial.poll();
  assert.ok(f.records.get(first)[staging]);
  const reloaded=f.create();
  reloaded.beforeSpawn(second,2);reloaded.beforeSpawn(first,1);
  for(const [id,old] of f.saved)assert.deepEqual(f.records.get(id),old);
  for(const actor of [first,second]){
    assert.equal(f.records.get(actor).worldInstance,"");
    assert.deepEqual(f.records.get(actor)[arrival],{status:"pending"});
  }
  f.records.get(first)[arrival]={status:"arrived",owner:first};
  f.records.get(first).worldInstance=phase;
  reloaded.beforeSpawn(first,1);assert.equal(reloaded.pending(first),false);
});

test("a changed reference binding cannot be restored through another owner's checkpoint",()=>{
  const f=fixture(), driver=f.create();
  driver.launch([first,second]);driver.poll();
  f.records.get(copy0+1)[binding].owner=veteran.toString(16);
  f.writes.length=0;
  assert.throws(()=>driver.restore(first),/identifies/);
  assert.deepEqual(f.writes,[]);
});

test("only an uncreated legacy character at its shared spawn is enrolled",()=>{
  const f=fixture(), start={worldOrCell:"0x3c",pos:[133857,-61130,14662]};
  const driver=f.create([start]), actor=f.records.get(veteran);
  actor.appearance=null;actor.locationalData={cellOrWorldDesc:"3c",pos:[133854,-61130,14667],rot:[0,0,72]};
  const key="private.boyhouse.questJournal";
  actor[key]={schemaVersion:1,quests:{},revision:0,rewardContext:{roll:0},story:{pending:null,schedule:{revision:0}}};
  assert.equal(driver.pending(veteran),true);assert.equal(actor[arrival],undefined);
  actor[key].quests["3372b:Skyrim.esm"]={stage:10};assert.equal(driver.pending(veteran),false);
  actor[key].quests={};actor.worldInstance="campaign:mine";assert.equal(driver.pending(veteran),false);
  actor.worldInstance="";actor.locationalData.pos[1]+=50;assert.equal(driver.pending(veteran),false);
  actor.locationalData.pos[1]-=50;actor.appearance={raceId:1};assert.equal(driver.pending(veteran),false);
  actor.appearance=null;driver.beforeSpawn(veteran,0);
  assert.deepEqual(actor[arrival],{status:"pending"});assert.deepEqual(actor.locationalData,road);
  assert.deepEqual(actor[key].quests,{});
});

test("a released procession advances only from server time and waits for each rider to see the destination",()=>{
  const {HelgenCartMotion}=require("../../skymp5-server/ts/campaign/helgenCartMotion");
  const f=fixture(), boarding=f.create(), members=[first,second];
  boarding.launch(members); boarding.poll();
  const group=boarding.groups.get(first), rig=group.rig;
  group.phase="boarding";
  const copies=rig.bindings;
  const views=members.map((actor,i)=>({release:{token:"token"+i,helgenCartVersion:2,helgenProcessionVersion:2},
    manifest:{actor,campaignOwner:first,instance:phase,identity:"b".repeat(32),
      references:refs.map((r,j)=>({...r,copy:copies[j]}))}}));
  let now=500, enabled=true;
  const events=[],writes=[];
  const motion=new HelgenCartMotion({
    releasedProjection:user=>views[user],isReleased:(user,release)=>views[user]?.release===release
  },{canObserveScene:()=>true,captureGuestPickup:()=>()=>true},{
    user:actor=>members.indexOf(actor),onboarding:()=>group,area:()=>"helgen",position:id=>f.records.get(id).locationalData.pos,
    enabledPrivateReference:()=>enabled,send:(user,msg)=>events.push({user,...msg}),
    move:(owner,rows)=>{assert.equal(owner,first);writes.push(rows);}
  },()=>now);
  views[1].release.helgenProcessionVersion=1;
  assert.throws(()=>motion.begin(first),/seat-compatible/);
  assert.deepEqual(events,[]);
  views[1].release.helgenProcessionVersion=2;
  const lease=motion.begin(first);
  const {run,teams,cast,seats}=events[0];
  assert.equal(events[0].version,4);
  assert.equal(teams.length,2);assert.equal(cast.length,5);
  assert.equal(new Set([...seats,...cast].map(s=>s.cart+"/"+s.slot)).size,7);
  assert.equal(new Set(teams.flatMap(t=>[t.horse,t.driver])).size,4);
  const report=(i,op,more={})=>motion.packet(i,{version:4,epoch:views[i].release.token,run,op,...more});
  report(0,"ready");
  assert.equal(events.filter(e=>e.op==="drive").length,0);
  report(1,"ready"); assert.equal(events.filter(e=>e.op==="drive").length,2);
  assert.equal(writes.length,1);
  const firstFrame=events.find(e=>e.op==="pose");
  assert.deepEqual(firstFrame.poses,route.frame(0).poses);
  report(0,"sample",{sequence:2,poses:[[[0,0,0],[0,0,0]]]});
  report(0,"seen",{sequence:999});report(1,"seen",{sequence:1,epoch:"stale"});
  assert.equal(motion.hasSample(first),false);assert.equal(writes.length,1);
  report(0,"seen",{sequence:1});report(1,"seen",{sequence:1});
  assert.equal(motion.hasSample(first),true);
  for(let ms=1000;ms<route.durationMs;ms+=1000){
    now=500+ms;motion.poll();
    const last=events.at(-1);assert.equal(last.op,"pose");
    assert.deepEqual(last.horsePoses,route.frame(ms).horsePoses);
    for(let i=0;i<2;i++)report(i,"seen",{sequence:last.sequence});
  }
  now=500+route.durationMs; motion.poll();
  const target=events.at(-1);assert.equal(target.op,"pose");
  assert.equal(motion.atDestination(first),false);
  report(0,"seen",{sequence:target.sequence});assert.equal(motion.atDestination(first),false);
  report(1,"seen",{sequence:target.sequence});assert.equal(motion.atDestination(first),true);
  group.phase="halted";now+=250;motion.poll();
  assert.equal(events.filter(e=>e.op==="halt").length,2);
  group.phase="dismount";assert.ok(lease.arrive());
  assert.equal(events.filter(e=>e.op==="stop" && e.reason==="arrived" && e.displaced.length===2).length,2);
});


for (const version of [2,3]) test("an interrupted version "+version+" ride restores only its own checkpointed originals",()=>{
  const f=fixture(), initial=f.create(); initial.launch([first,second]);initial.poll();
  const actor=f.records.get(first), snapshot=actor[staging];
  assert.equal(snapshot.version,4);
  const historical=snapshot.refs.filter(r=>r.original!==0x198ba && (version===3 || r.original!==0x2bfa2));
  actor[staging]={version,refs:historical};
  f.writes.length=0;
  f.create().beforeSpawn(first,1);
  assert.equal(actor[staging],null);
  for (const row of snapshot.refs) {
    if (historical.includes(row)) assert.deepEqual(f.records.get(row.copy),f.saved.get(row.copy));
    else assert.ok(f.writes.every(([id])=>id!==row.copy));
  }
});


test("the gate cast marker follows only the active rider or their completed shared arrival",()=>{
  const f=fixture(), onboarding=f.create(), actor=f.records.get(first);
  const marked = (id=first) => {
    const self={t:33,isMe:true,refrId:id,customPropsJsonDumps:[]};
    const peer={t:33,isMe:false,refrId:veteran,customPropsJsonDumps:[]};
    onboarding.markGateCast({actor:id,messages:[{},self,peer]});
    assert.deepEqual(peer.customPropsJsonDumps,[]);
    return self.customPropsJsonDumps;
  };
  const flag=[{propName:"helgenSharedGateCast",propValueJsonDump:"true"}];
  assert.deepEqual(marked(),[]);
  assert.deepEqual(marked(veteran),[]);
  onboarding.launch([first,second]); onboarding.poll();
  assert.deepEqual(marked(),flag);
  onboarding.disconnect(first);
  assert.deepEqual(marked(),[]);
  actor[arrival]={status:"complete"};
  assert.deepEqual(marked(),flag);
  actor.worldInstance="campaign:"+first+":other";
  assert.deepEqual(marked(),[]);
  actor.worldInstance="";
  actor["private.boyhouse.questJournal"]={quests:{"3372b:Skyrim.esm":{stage:12,running:true}}};
  assert.deepEqual(marked(),[]);
});
