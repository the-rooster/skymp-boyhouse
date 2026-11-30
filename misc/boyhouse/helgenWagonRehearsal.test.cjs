"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {HelgenWagonRehearsal,validateRehearsalSettings} = require("../../skymp5-server/ts/campaign/helgenWagonRehearsal");
const {HelgenRehearsalCarts,sites} = require("../../skymp5-server/ts/campaign/helgenRehearsalCarts");

test("parked rehearsal requires its own SQLite database, complete opt-in and private Helgen",() => {
  const config = {experimental:true,projection:true,helgenWagonSeats:true,campaignLobby:true,
    areas:[{id:"helgen",worldOrCell:60}]};
  const settings = {databaseDriver:"sqlite",databaseName:"./helgen-wagon-rehearsal.sqlite3",boyhouseInstances:config};
  assert.doesNotThrow(() => validateRehearsalSettings(settings));
  for (const name of ["world.sqlite3","other/helgen-wagon-rehearsal.sqlite3",undefined])
    assert.throws(() => validateRehearsalSettings({...settings,databaseName:name}));
  assert.throws(() => validateRehearsalSettings({...settings,databaseDriver:"file"}));
  for (const key of ["experimental","projection","helgenWagonSeats","campaignLobby","areas"])
    assert.throws(() => validateRehearsalSettings({...settings,boyhouseInstances:{...config,[key]:undefined}}));
});

test("one through 32 players can depart for the parked rehearsal",() => {
  const driver = new HelgenWagonRehearsal({}, {}, {});
  for (const count of [0,33,NaN]) assert.throws(() => driver.validateSize(count));
  for (const count of [1,2,3,4,5,32]) assert.doesNotThrow(() => driver.validateSize(count));
});

test("an ungrouped owner boards beside PlayerRef's original wagon after both projection releases",() => {
  const owner = 0xff000001, user = 7;
  const near = owner+1, rear = owner+2, firstPrisoner = owner+3;
  const originals = [0xb9df3,0xbb970,0x654f0];
  const positions = [[2000,3000,150],[3000,4000,170]];
  const changes = [], entries = [], stages = new Set();
  const key = id => id.toString(16);
  let blocked = true;
  const server = {getUserByActor:() => user,getUserGuid:() => "connection",getUserActor:() => owner,isConnected:() => true,
    getGameplayBlocked:() => blocked,getDescFromId:key,getIdFromDesc:s => parseInt(s,16),
    get:(id,property) => {
      if (property === "appearance") return {name:"Solo"};
      if (property === "private.boyhouse.referenceAllocations")
        return {copies:Object.fromEntries(originals.map((original,i) => [key(original),key(near+i)]))};
      if (property === "worldInstance") return "campaign:"+owner+":helgen";
      if (property === "worldOrCellDesc") return "3c:Skyrim.esm";
      if (property === "private.indexed.boyhouse.campaignReference") return {owner:key(owner),original:key(originals[id-near])};
      if (property === "locationalData") return {cellOrWorldDesc:"3c:Skyrim.esm",pos:positions[id-near],rot:[0,0,0]};
      if (property === "questJournal") return {quests:{}};
      assert.fail(property);
    },
    set:(id,property,value) => {
      changes.push({id,property,value});
      if (property === "questCommand") stages.add(value.index);
    },
    hasPersonalCampaignStage:(_owner,_quest,stage) => stages.has(stage)};
  const authority = {snapshot:() => ({leader:null,members:[]}),
    enter:(actor,host,area) => { entries.push([actor,host,area]); blocked=true; },canObserveScene:() => true};
  const driver = new HelgenWagonRehearsal(server,authority,{});
  driver.launch(owner,[owner]);
  const group = driver.groups.get(owner);
  driver.advance(group);
  assert.deepEqual(changes,[]);
  blocked=false; driver.advance(group);
  assert.deepEqual(entries,[[owner,owner,"helgen"]]);
  assert.deepEqual(changes.filter(e => e.property === "isDisabled").map(e => e.id),[near,rear]);
  assert.deepEqual(changes.find(e => e.property === "locationalData").value.pos,[2865,3935,178]);
  assert.equal(changes.some(e => e.id === firstPrisoner),false);
  driver.advance(group);
  assert.equal(driver.isSoloBoarding(owner),false);
  blocked=false; driver.advance(group);
  assert.deepEqual([...stages],[10,12]);
  assert.equal(driver.isSoloBoarding(owner),true);
  assert.equal(driver.isSoloBoarding(owner+10),false);
  authority.snapshot = () => ({leader:owner,members:[owner,owner+10]});
  assert.throws(() => driver.advance(group),/party or its connection changed/);
});

test("returning visitors cannot stop a foreign owner's journal, or replace a connected player",() => {
  const calls = [];
  const server = {getUserByActor:() => 3, isConnected:() => true,
    get:(_actor,key) => { assert.equal(key,"worldInstance"); return "campaign:99:helgen"; }};
  const driver = new HelgenWagonRehearsal(server,{transition:(actor,owner) => calls.push([actor,owner])},{});
  driver.beforeSpawn(7,4);
  assert.deepEqual(calls,[]);
  driver.beforeSpawn(7,3);
  assert.deepEqual(calls,[[7,null]]);
});

test("an interrupted personal rehearsal stops its running alias journal before publishing a returning actor",() => {
  const writes = [];
  const server = {getUserByActor:() => 4,isConnected:() => false,getDescFromId:() => "3372b:Skyrim.esm",
    get:(_actor,key) => ({"worldInstance":"campaign:7:helgen","private.boyhouse.questAdapters":["3372b:Skyrim.esm"],
      "questJournal":{quests:{"3372b:Skyrim.esm":{running:true}}}})[key],
    set:(actor,key,value) => writes.push([actor,key,value])};
  const driver = new HelgenWagonRehearsal(server,{transition:(actor,owner) => writes.push([actor,"enter",owner])},{});
  driver.beforeSpawn(7,8);
  assert.deepEqual(writes,[[7,"questCommand",{quest:0x3372b,op:"stop"}],[7,"private.boyhouse.questAdapters",[]],[7,"enter",null]]);
});

test("private overflow allocations retain dismounts, discard partial allocations, and recover after restart",() => {
  const owner = 0xff000001, other = owner+1, source = owner+2, second = owner+3;
  const tag = "private.indexed.boyhouse.parkedOverflowWagon", binding = "private.indexed.boyhouse.campaignReference";
  let next = owner+10, now = 0, failPosition = 0;
  const cast = new Map();
  const record = (owner,extra={}) => ({worldInstance:"campaign:"+owner+":helgen",worldOrCellDesc:"3c:Skyrim.esm",
    baseDesc:"75c16",isDisabled:false,locationalData:{pos:[0,0,0],rot:[0,0,0]},...extra});
  cast.set(source,record(owner,{[binding]:{original:"b9df3"}}));
  cast.set(second,record(other,{[binding]:{original:"b9df3"}}));
  const server = {get:(id,k) => cast.get(id)[k],set:(id,k,v) => { cast.get(id)[k]=v; },
    getIdFromDesc:desc => parseInt(desc,16),getDescFromId:id => id.toString(16),
    findFormsByPropertyValue:(k,v) => [...cast].filter(([,r]) => r[k] === v).map(([id]) => id),
    callPapyrusFunction:(_type,_class,method,target,args) => {
      const id = parseInt(target.desc,16), ref = cast.get(id);
      if (method === "PlaceAtMe") {
        assert.deepEqual(args,[{type:"espm",desc:"75c16"},1,false,true]);
        const copy = ++next;
        cast.set(copy,{...ref,[binding]:undefined,isDisabled:true,locationalData:{pos:[0,0,0],rot:[0,0,0]}});
        return {type:"form",desc:copy.toString(16)};
      }
      if (method === "SetPosition") {
        if (id === failPosition) throw Error("Fixture setup failure");
        ref.locationalData.pos = [...args];
      } else if (method === "SetAngle") ref.locationalData.rot = [...args];
      else if (method === "Delete") ref.deleted=true;
      else assert.fail(method);
    }};
  const reservations = new HelgenRehearsalCarts(server,() => now);
  reservations.create({owner},source,sites);
  const first = reservations.ids(owner);
  assert.equal(first.length,7);
  assert.ok(reservations.current(owner,first));
  assert.equal(reservations.current(other,first),false);
  assert.throws(() => reservations.create({owner:other},source,sites));
  reservations.create({owner:other},second,sites.slice(0,1));
  const guestCart = reservations.ids(other)[0];
  assert.ok(!first.includes(guestCart));
  reservations.retire(owner);
  now = 6900; reservations.collect();
  assert.ok(first.every(copy => !server.get(copy,"isDisabled")));
  now = 7000; reservations.collect();
  assert.ok(first.every(copy => cast.get(copy).deleted && server.get(copy,"isDisabled") && !server.get(copy,tag)));
  assert.ok(reservations.current(other,[guestCart]));
  failPosition=next+2;
  assert.throws(() => reservations.create({owner},source,sites.slice(0,2)),/setup failure/);
  assert.deepEqual(server.findFormsByPropertyValue(tag,true),[guestCart]);
  // All still-tagged ordinary wagons are recovered after a cold start. An
  // original quest copy cannot be deleted, even with an unexpected marker.
  server.set(source,tag,true);
  const recovered = new HelgenRehearsalCarts(server,() => now);
  recovered.collect();
  assert.ok(cast.get(guestCart).deleted);
  assert.equal(server.get(source,"isDisabled"),false);
  assert.equal(server.get(second,"isDisabled"),false);
});
