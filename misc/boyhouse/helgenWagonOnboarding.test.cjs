"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {HelgenWagonOnboarding,arrival,road} = require("../../skymp5-server/ts/campaign/helgenWagonOnboarding");
const {helgenCartOriginals} = require("../../skymp5-server/ts/campaign/helgenCartMotion");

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
    findFormsByPropertyValue:() => [],
    getDescFromId:id=>id.toString(16), getIdFromDesc:s=>parseInt(s,16),
    getActorsByProfileId:p=>records.has(p) ? [p] : [], getUserByActor:id=>id-veteran,
    isConnected:u=>Number.isInteger(u) && u>=0 && u<3, getUserGuid:u=>"connection-"+u,
    getUserActor:u=>veteran+u, getGameplayBlocked:()=>false
  };
  const saved = new Map();
  for (const actor of [veteran,first,second]) records.set(actor,{appearance:{},worldInstance:"",
    locationalData:{pos:[80,20,5],rot:[0,0,1]},...(actor===veteran ? {} : {[arrival]:{status:"pending"}})});
  const copies={};
  for (const [i,original] of helgenCartOriginals.entries()) {
    const copy=copy0+i;
    copies[server.getDescFromId(original)]=server.getDescFromId(copy);
    const record={worldInstance:phase,worldOrCellDesc:"3c:Skyrim.esm",isDisabled:i%2===1,
      locationalData:{...road,pos:[22400+i*50,-94000,13905]},[binding]:{
        owner:server.getDescFromId(first),original:server.getDescFromId(original)}};
    records.set(copy,record); saved.set(copy,structuredClone(record));
  }
  records.get(first)["private.boyhouse.referenceAllocations"]={copies};
  const authority={sameParty:()=>true,enter(actor,owner,area) {
    assert.equal(owner,first);assert.equal(area,"helgen");records.get(actor).worldInstance=phase;
  }, transition(actor,owner) { assert.equal(owner,null);records.get(actor).worldInstance=""; }};
  const carts={active:()=>active,hasSample:()=>true,begin(owner) {
    assert.equal(owner,first);active=true;return {arrive(){arrived=true;active=false;return true;},cancel(){active=false;}};
  }};
  const create=(starts=[])=>new HelgenWagonOnboarding(server,authority,carts,()=>now,starts);
  return {create,records,saved,writes,setTime(value){now=value;},arrived:()=>arrived};
}

test("only pending characters join the wagon, restore private placements, and reenter shared play",()=>{
  const f=fixture(), driver=f.create(), veteranBefore=structuredClone(f.records.get(veteran));
  assert.equal(driver.pending(veteran),false);assert.equal(driver.pending(first),true);
  assert.equal(driver.pending(42),true);
  driver.launch([first,second]);
  for(let i=0;i<5;i++)driver.poll();
  assert.equal(driver.groups.get(first).phase,"seated");
  assert.ok(f.records.get(first)[staging]);
  assert.deepEqual(f.records.get(veteran),veteranBefore);
  f.setTime(40000);driver.poll();assert.equal(driver.groups.get(first).phase,"halted");
  f.setTime(48000);driver.poll();assert.equal(f.arrived(),true);
  assert.equal(f.records.get(second)[arrival].status,"arrived");
  f.setTime(54999);driver.poll();assert.equal(f.records.get(first).worldInstance,phase);
  f.setTime(55000);driver.poll();
  for(const id of [first,second]){
    assert.deepEqual(f.records.get(id)[arrival],{status:"complete"});
    assert.equal(f.records.get(id).worldInstance,"");assert.deepEqual(f.records.get(id).locationalData,road);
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
