"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {HelgenWagonRehearsal,validateRehearsalSettings} = require("../../skymp5-server/ts/campaign/helgenWagonRehearsal");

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

test("only groups of two through four can depart for the parked rehearsal",() => {
  const driver = new HelgenWagonRehearsal({}, {}, {});
  for (const count of [0,1,5,32]) assert.throws(() => driver.validateSize(count));
  for (const count of [2,3,4]) assert.doesNotThrow(() => driver.validateSize(count));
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
