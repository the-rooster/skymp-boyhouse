"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CampaignLobby } = require("../../skymp5-server/ts/campaign/campaignLobby");
const { ProjectionFeed } = require("../../skymp5-server/ts/campaign/projectionFeed");

function fixture() {
  let now = 1000;
  const events = [], launches = [], errors = [];
  const adapter = {
    connected: () => true,
    send: (user, msg) => events.push({user, ...msg}),
    hold: (user, waiting) => events.push({user, waiting}),
    openingAvailable: () => false,
    deliveryFailed: (...args) => errors.push(args),
    launch: (members, opening) => launches.push({profiles:members.map(m => m.profile), opening}),
  };
  const lobby = new CampaignLobby(adapter, () => now);
  const state = user => events.filter(e => e.user === user && e.op === "state").at(-1);
  function join(user) {
    lobby.join(user, 1000 + user, "", () => user + 9000);
    return state(user).self;
  }
  function act(user, action, more) {
    now += 200;
    lobby.command(user, {version:1, action, ...more});
    return state(user);
  }
  return {lobby, events, errors, launches, adapter, join, act, state, advance:n => {now += n;}};
}

test("pre-world party admission requires every current member and never starts an unavailable opening", () => {
  const f = fixture();
  const a = f.join(0), b = f.join(1), c = f.join(2);
  f.act(0, "ready", {ready:true});
  f.act(0, "invite", {target:b});
  assert.equal(f.state(1).inviteFrom, a);
  assert.match(f.act(2, "accept", {target:a}).error, /missing/);
  f.act(1, "accept", {target:a});
  assert.equal(f.state(2).players.find(p => p.id === a).ready, false);
  assert.match(f.act(1, "explore").error, /leader/);
  f.act(0, "ready", {ready:true});
  assert.match(f.act(0, "explore").error, /ready/);
  f.act(1, "ready", {ready:true});
  assert.match(f.act(0, "start").error, /Helgen/);
  assert.deepEqual(f.launches, []);
  f.act(0, "explore");
  assert.deepEqual(f.launches, [{opening:false, profiles:[1000,1001]}]);
  for (const user of [0,1]) {
    const events = f.events.filter(e => e.user === user).slice(-2);
    assert.equal(events[0].op, "departed");
    assert.equal(events[1].waiting, false);
  }
  assert.deepEqual(f.state(2).players, [{id:c,name:"Player "+c,ready:false,leader:null}]);
  f.act(0, "explore");
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.errors, []);
});

test("membership changes, disconnects, expiring invitations and recycled sockets invalidate stale actions", () => {
  const f = fixture();
  const a = f.join(5), b = f.join(6), c = f.join(7);
  f.act(5, "invite", {target:b});
  f.advance(60001); f.lobby.poll();
  assert.equal(f.state(6).inviteFrom, null);
  f.act(5, "invite", {target:b}); f.act(6, "accept", {target:a});
  f.act(5, "ready", {ready:true}); f.act(6, "ready", {ready:true});
  assert.match(f.act(7, "kick", {target:b}).error, /leader/);
  f.act(5, "kick", {target:b});
  assert.equal(f.state(6).players.find(p => p.id === b).ready, false);
  assert.equal(f.state(5).players.find(p => p.id === a).ready, false);
  f.act(5, "invite", {target:c});
  f.lobby.disconnect(5);
  assert.equal(f.state(7).inviteFrom, null);
  assert.notEqual(f.join(5), a);
  assert.match(f.act(7, "accept", {target:a}).error, /missing/);
  assert.match(f.act(7, "invite", {target:a}).error, /Unknown/);
  const before = f.state(7).players;
  assert.throws(() => f.lobby.join(8, 1007, "", () => {}), /already/);
  assert.deepEqual(f.state(7).players, before);
});

test("solo launch failure stays queued; only a successful trusted opening departs", () => {
  const f = fixture(); f.join(8);
  assert.match(f.act(8,"ready",{ready:"true"}).error,/ready/);
  f.act(8,"name",{name:" Froki "});
  assert.equal(f.state(8).players[0].name,"Froki");
  f.act(8,"ready",{ready:true});
  const success = f.adapter.launch;
  f.adapter.openingAvailable = () => true;
  f.adapter.launch = () => {throw Error("The opening could not start");};
  assert.match(f.act(8,"start").error,/could not/);
  assert.ok(!f.events.some(e => e.op === "departed" || e.waiting === false));
  f.adapter.launch = success;
  f.act(8,"start");
  assert.deepEqual(f.launches,[{opening:true,profiles:[1008]}]);
});

test("the lobby retains the native projection gate during a long wait and restores the ack deadline on departure", () => {
  let now = 0, actor = 0, reads = 0, closed = false;
  const feed = new ProjectionFeed({block(){},beginEpoch:()=>"a".repeat(32),connected:()=>true,
    actor:()=>actor, instance:()=>"", read:()=>{++reads; return null;},close:()=>{closed=true;}},()=>now);
  feed.connect(2); feed.holdLobby(2,true);
  actor=23;
  feed.packet(2,{action:"hello",protocolVersion:2,sessionId:"abc"});
  now=200000; feed.poll();
  assert.equal(closed,false); assert.equal(reads,0);
  feed.holdLobby(2,false);
  now+=30001; feed.poll();
  assert.equal(closed,true);
});

test("failed native admission detaches the partial group and preserves unrelated assignments", () => {
  const {launchLobbyParty} = require("../../skymp5-server/ts/campaign/campaignLobby");
  const assigned = new Map([[3, 99]]);
  const disabled = [], left = [];
  const server = {
    isConnected:()=>true, getUserGuid:user=>"g"+user, getUserActor:user=>assigned.get(user) || 0,
    setUserActor:(user,actor)=>assigned.set(user,actor), setEnabled:(actor,on)=>{assert.equal(on,false);disabled.push(actor);},
    detachCampaignActor:()=>false, kick:()=>assert.fail("Unexpected kick"),
  };
  const authority={leave:actor=>left.push(actor)};
  const group=[
    {user:1,spawn:()=>{assigned.set(1,11);return 11;}},
    {user:2,spawn:()=>{assigned.set(2,12);throw Error("role update failed");}},
    {user:3,spawn:()=>assert.fail("Unattempted admission")},
  ];
  assert.throws(()=>launchLobbyParty(group,authority,server),/role update/);
  assert.deepEqual(disabled,[11,12]);
  assert.deepEqual(left,[11,12]);
  assert.equal(assigned.get(3),99);
});

test("a full 32-player party refuses its remaining invitation and launches all confirmed members", () => {
  const f=fixture(), leader=f.join(0);
  const ids=Array.from({length:32},(_,i)=>f.join(i+1));
  for(const id of ids) f.act(0,"invite",{target:id});
  for(let user=1;user<=31;++user) f.act(user,"accept",{target:leader});
  assert.match(f.act(32,"accept",{target:leader}).error,/Cannot join party/);
  assert.match(f.act(0,"invite",{target:ids[31]}).error,/full/);
  for(let user=0;user<32;++user) f.act(user,"ready",{ready:true});
  f.act(0,"explore");
  assert.deepEqual(f.launches[0].profiles,Array.from({length:32},(_,i)=>1000+i));
  assert.equal(f.state(32).players.length,1);
});

test("exceeding the wagon seat count leaves the whole party free to explore", () => {
  const f = fixture();
  f.adapter.openingAvailable = () => true;
  f.adapter.openingCapacity = 4;
  const ids = Array.from({length:5}, (_,i) => f.join(i));
  for (let i = 1; i < ids.length; ++i) {
    f.act(0,"invite",{target:ids[i]});
    f.act(i,"accept",{target:ids[0]});
  }
  for (let i = 0; i < ids.length; ++i) f.act(i,"ready",{ready:true});
  assert.equal(f.state(0).openingAvailable,false);
  assert.match(f.state(1).openingReason,/up to 4/);
  assert.match(f.act(0,"start").error,/up to 4/);
  f.act(0,"explore");
  assert.deepEqual(f.launches,[{opening:false,profiles:ids.map((_,i) => 1000+i)}]);
});
