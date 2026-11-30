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

test("only groups of two through 32 can depart for the parked rehearsal",() => {
  const driver = new HelgenWagonRehearsal({}, {}, {});
  for (const count of [0,1,33,NaN]) assert.throws(() => driver.validateSize(count));
  for (const count of [2,3,4,5,32]) assert.doesNotThrow(() => driver.validateSize(count));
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
