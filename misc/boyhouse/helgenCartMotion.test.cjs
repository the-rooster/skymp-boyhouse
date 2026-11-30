"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {HelgenCartMotion} = require("../../skymp5-server/ts/campaign/helgenCartMotion");

const references = [
  [0xb9df3, 0x75c16, "object"], [0xbb970, 0x75c16, "object"],
  [0x654f0, 0xcd6bd, "actor"], [0x654ef, 0x1098a1, "actor"], [0x654ee, 0xcd6bc, "actor"],
];
const markers = [0xaa7b7,0xaa7b6,0xaa7c0];

function fixture(count = 2, area = "helgen_cart_test", convoy = false) {
  const owner = 0xff000001, actors = Array.from({length:count}, (_,i) => owner+i);
  const copies = references.map((_,i) => owner+100+i), identity = "c".repeat(32);
  const instance = "campaign:"+owner+":"+area;
  const views = actors.map((actor,i) => ({release:{token:(i+1).toString(16).padStart(32,"0"),helgenCartVersion:2,helgenConvoyVersion:convoy ? 1 : 0},
    manifest:{actor,campaignOwner:owner,instance,identity,
      references:references.map(([original,baseId,kind],i) => ({original,baseId,kind,copy:copies[i],disabled:false,deleted:false}))}}));
  const sent = [], moved = [], membership = [...actors];
  const where = pos => ({cellOrWorldDesc:"3c:Skyrim.esm", pos, rot:[0,0,0]});
  const locations = copies.map((_,i) => where([10*i,0,0]));
  const extras = Array.from({length:Math.max(0,Math.ceil((count-4)/4))},(_,i) => owner+200+i);
  const whereExtra = id => where([200,extras.indexOf(id)*30,50]);
  const destinations = markers.map((_,i) => where([20*i,-120,40]));
  const originalLocations = structuredClone(locations);
  let time = 1000, member = true, enabled = true, stage40 = false, stage50 = false, stage = 12, failWrite;
  const motion = new HelgenCartMotion({
    isReleased:(user,release) => !!views[user] && views[user].release === release,
    releasedProjection:user => views[user],
  },{
    snapshot:() => membership.length === 1 ? {leader:null,members:[]} : {leader:owner,members:membership},
    canObserveScene:(actor,leader) => member && actors.includes(actor) && leader === owner,
    captureGuestPickup:() => () => member,
  },{
    user:actor => actors.indexOf(actor),
    parked:() => convoy, extraWagons:() => extras,
    currentExtraWagons:(_owner,ids) => enabled && ids.every((copy,i) => copy === extras[i]),
    area:() => area,
    activeStage:() => stage,
    hasHalted:() => stage40,
    hasArrived:() => stage50,
    position:copy => (locations[copies.indexOf(copy)] ?? whereExtra(copy)).pos,
    location:copy => locations[copies.indexOf(copy)] ?? whereExtra(copy),
    markerLocation:id => destinations[markers.indexOf(id)],
    setLocation:(copy,loc) => {
      moved.push(copy);
      locations[copies.indexOf(copy)] = loc;
      if (copy === failWrite) { failWrite = undefined; throw Error("Failed after native movement"); }
    },
    enabledPrivateReference:(copy,actor,id,ref,phase) => {
      const expected = references[copies.indexOf(copy)];
      return enabled && actor === owner && id === identity && phase === instance && expected &&
        expected[0] === ref.original && expected[1] === ref.baseId && expected[2] === ref.kind;
    },
    send:(user,packet) => sent.push({user,...packet}),
  },() => time);
  function report(user,op,fields = {}) {
    motion.packet(user,{customPacketType:"boyhouse.helgenCart",version:sent[0].version,op,run:sent[0].run,
      epoch:views[user]?.release.token,...fields});
  }
  return {views,motion,owner,copies,extras,sent,report,actors,membership,moved,locations,originalLocations,destinations,
    step:ms => time+=ms, disable:() => {enabled=false;}, leave:() => {member=false;},
    setStage:value => {stage=value;},
    stage40:() => {stage40=true; stage=40;}, stage50:() => {stage50=true; stage=50;}, failWrite:id => {failWrite=id;},
    ready() {const lease=motion.begin(owner); actors.forEach((_,i) => report(i,"ready")); return lease;}};
}
const poses = [[[0,0,0],[0,0,1]],[[10,0,0],[0,0,1]]];

test("five through 32 compatible parked riders occupy unique seats and use only authoritative parked poses",() => {
  for (const count of [5,8,9,16,31,32]) {
    const f = fixture(count,"helgen",true);
    f.ready();
    const {version,copies,seats} = f.sent[0];
    assert.equal(version,3);
    assert.deepEqual(copies,[...f.copies.slice(0,2),...f.extras]);
    assert.deepEqual(seats,f.actors.map((actor,i) => ({actor,cart:i===0 ? 1 : i<4 ? 0 : 2+Math.floor((i-4)/4),slot:i%4})));
    assert.equal(new Set(seats.map(s => s.cart+"/"+s.slot)).size,count);
    assert.equal(f.sent.filter(p => p.op === "begin").length,count);
    const observed = copies.map(id => [f.motion.api.position(id),[0,0,0]]);
    f.step(150);
    f.report(0,"sample",{sequence:1,poses:observed,version:2});
    f.report(1,"sample",{sequence:1,poses:observed});
    f.report(0,"sample",{sequence:1,poses:observed.slice(0,-1)});
    assert.equal(f.sent.filter(p => p.op === "pose").length,0);
    const shifted = structuredClone(observed);
    shifted.at(-1)[0][0] += 16;
    shifted.at(-1)[1][2] = 90;
    f.report(0,"sample",{sequence:1,poses:shifted});
    const all = f.sent.filter(p => p.op === "pose");
    assert.equal(all.length,count-1);
    assert.deepEqual(all[0].poses,observed);
    f.stage40(); f.motion.poll(); f.stage50(); f.motion.poll();
    assert.equal(f.sent.filter(p => p.op === "stop" && p.reason === "arrived").length,count);
  }
});

test("convoy reservations reject old clients, overlapping objects and private reference substitution",() => {
  for (const alter of [f => { f.views.at(-1).release.helgenConvoyVersion=0; },
    f => { f.extras[0]=f.owner; }, f => { f.extras[0]=f.copies[0]; },
    f => { f.extras[0]=f.copies[3]; }, f => { f.extras.pop(); }, f => { f.extras[1]=f.extras[0]; }]) {
    const f = fixture(9,"helgen",true);
    alter(f);
    assert.throws(() => f.motion.begin(f.owner));
    assert.deepEqual(f.sent,[]);
  }
  assert.throws(() => fixture(33,"helgen",true).motion.begin(0xff000001),/32/);
  assert.throws(() => fixture(5,"helgen",false).motion.begin(0xff000001),/at most four/);
});

test("cart motion admission requires both released compatible private cart bindings",() => {
  for (const alter of [
    f => { f.views[1].release.helgenCartVersion=0; },
    f => { f.views[0].manifest.instance=""; },
    f => { f.views[1].manifest.identity="d".repeat(32); },
    f => { f.views[0].manifest.references[0].copy=0xb9df3; },
    f => { f.views[0].manifest.references[0].disabled=true; },
    f => { f.views[0].manifest.references[0].kind="actor"; },
    f => { f.views[1].manifest.references[1].baseId=0x75c17; },
    f => { f.views[1].manifest.references[0].copy=f.copies[1]; },
  ]) {
    const f=fixture(); alter(f);
    assert.throws(() => f.motion.begin(f.owner));
    assert.equal(f.sent.length,0);
  }
});

test("cart motion rejects samples before all viewers confirm, stale/guest samples and implausible travel",() => {
  const f=fixture();
  f.motion.begin(f.owner);
  f.report(0,"ready"); f.step(150);
  f.report(0,"sample",{sequence:1,poses});
  assert.ok(f.sent.every(p => p.op==="begin"));
  f.report(1,"ready"); f.step(150);
  for (const bad of [ {epoch:"x".repeat(32)}, {run:"d".repeat(32)}, {sequence:0},
    {poses:[poses[0]]}, {poses:[[[99999,0,0],[0,0,0]],poses[1]]},
    {poses:[[[1,0,0],[0,NaN,0]],poses[1]]} ])
    f.report(0,"sample",{sequence:1,poses,...bad});
  f.report(1,"sample",{sequence:1,poses});
  assert.equal(f.sent.filter(p => p.op==="pose").length,0);
  f.report(0,"sample",{sequence:1,poses});
  f.step(200); f.report(0,"sample",{sequence:1,poses});
  const broadcasts=f.sent.filter(p => p.op==="pose");
  assert.equal(broadcasts.length,1);
  assert.equal(broadcasts[0].user,1);
  assert.equal(broadcasts[0].epoch,f.views[1].release.token);
  assert.deepEqual(broadcasts[0].poses,poses);
});

test("loss of epoch, membership, original binding or host signal revokes motion without transfer",() => {
  for (const revoke of [f => f.leave(),f => f.disable(), f => f.step(3001),
    f => { f.views[0].release = {...f.views[0].release}; }]) {
    const f=fixture(); f.ready(); revoke(f); f.motion.poll();
    f.report(0,"sample",{sequence:2,poses});
    assert.equal(f.motion.runs.size,0); assert.equal(f.motion.participants.size,0);
    assert.ok(f.sent.some(p => p.op === "stop"));
    assert.equal(f.sent.some(p => p.op === "pose"),false);
  }
});

test("the leader and party occupy unique authored seats and a fifth rider cannot displace a performer", () => {
  for (const [count,slots] of [[1,[0]], [2,[1,2]], [3,[1,2,3]], [4,[0,1,2,3]]]) {
    const f=fixture(count);
    const lease=f.ready();
    const expected=f.actors.map((actor,i) => ({actor,slot:slots[i]}));
    const begins=f.sent.filter(p => p.op === "begin");
    assert.equal(begins.length,count);
    for (const p of begins) { assert.equal(p.version,2); assert.deepEqual(p.seats,expected); }
    assert.equal(f.motion.active(f.owner),true);
    lease.cancel();
    assert.equal(f.motion.active(f.owner),false);
    assert.deepEqual(f.moved,[]);
    assert.ok(f.sent.filter(p => p.op === "stop").every(p => p.reason === "cancelled"));
  }
  const over=fixture(5);
  assert.throws(() => over.motion.begin(over.owner), /at most four/);
  assert.deepEqual(over.sent,[]);
});

test("every displaced prisoner must be private, enabled, distinct and identical across riders", () => {
  for (const mutation of [
    f => {f.views[1].release.helgenCartVersion=1;},
    f => {f.views[1].manifest.references.pop(); f.views[1].manifest.references.pop();},
    f => {f.views[1].manifest.references[2].copy=f.owner;},
    f => {f.views[1].manifest.references[2].copy=f.copies[0];},
    f => {f.views[1].manifest.references[2].copy+=100;},
    f => {f.views[0].manifest.references[3].disabled=true;},
    f => {f.views[1].manifest.references[3].baseId+=1;},
    f => {f.views[0].manifest.references[3].kind="object";},
    f => {f.views[0].manifest.references.push({...f.views[0].manifest.references[2]});},
  ]) {
    const f=fixture(); mutation(f);
    assert.throws(() => f.motion.begin(f.owner)); assert.deepEqual(f.sent,[]);
    assert.deepEqual(f.moved,[]);
  }
  const f=fixture();
  f.ready(); f.membership.push(f.owner+2); f.motion.poll();
  assert.equal(f.motion.active(f.owner),false);
});

test("original Helgen handoff waits for the owner's new stage 50 and leaves the scripted ExitCart in control",() => {
  const f=fixture(3,"helgen");
  const lease=f.ready();
  assert.equal(lease.arrive(),false);
  for (const op of ["arrive","stop"]) f.report(0,op,{reason:"arrived"});
  assert.equal(f.motion.active(f.owner),true);
  f.stage50(); f.motion.poll();
  assert.equal(f.motion.active(f.owner),false);
  assert.equal(f.sent.filter(p => p.op === "stop" && p.reason === "arrived").length,3);
  assert.deepEqual(f.moved,[]);
  assert.throws(() => f.motion.begin(f.owner),/already arrived/);
  assert.equal(lease.arrive(),false);
});

test("trusted fixture arrival lands only the displaced private clones after motion starts",() => {
  const f=fixture();
  const lease=f.ready();
  assert.equal(lease.arrive(),false);
  f.step(150); f.report(0,"sample",{sequence:1,poses});
  f.report(0,"arrive"); f.report(1,"arrive");
  assert.deepEqual(f.moved,[]);
  assert.equal(lease.arrive(),true);
  assert.deepEqual(f.moved,f.copies.slice(2,4));
  assert.deepEqual(f.locations.slice(2,4),f.destinations.slice(0,2));
  assert.deepEqual(f.locations[4],f.originalLocations[4]);
  assert.equal(lease.arrive(),false);
});

test("a fixture landing failure restores every attempted private actor and cancels the lease",() => {
  const f=fixture();
  const lease=f.ready();
  f.step(150); f.report(0,"sample",{sequence:1,poses});
  f.failWrite(f.copies[3]);
  assert.throws(() => lease.arrive(),/after native movement/);
  assert.deepEqual(f.moved,[f.copies[2],f.copies[3],f.copies[3],f.copies[2]]);
  assert.deepEqual(f.locations,f.originalLocations);
  assert.equal(f.motion.active(f.owner),false);
  assert.equal(f.sent.filter(p => p.op === "stop" && p.reason === "cancelled").length,2);
});


test("stage 40 selects stopped idles exactly once for every mounted party member before stage 50 dismounts",() => {
  const f=fixture(2,"helgen"); f.ready();
  f.report(0,"halt"); f.report(1,"halt"); f.motion.poll();
  assert.equal(f.sent.filter(p => p.op === "halt").length,0);
  f.stage40(); f.motion.poll(); f.motion.poll();
  assert.deepEqual(f.sent.filter(p => p.op === "halt").map(p => p.user),[0,1]);
  assert.equal(f.motion.active(f.owner),true);
  f.stage50(); f.motion.poll();
  assert.deepEqual(f.sent.slice(-4).map(p => [p.op,p.reason]),[
    ["halt",undefined], ["halt",undefined], ["stop","arrived"], ["stop","arrived"],
  ]);
});

test("a halt during boarding waits for all seats, while a dismount during boarding cancels",() => {
  const f=fixture(2,"helgen"); f.motion.begin(f.owner);
  f.report(0,"ready"); f.stage40(); f.motion.poll();
  assert.ok(f.sent.every(p => p.op === "begin"));
  f.report(1,"ready"); f.motion.poll();
  assert.deepEqual(f.sent.slice(-3).map(p => p.op),["drive","halt","halt"]);
  const late=fixture(2,"helgen"); late.motion.begin(late.owner);
  late.report(0,"ready"); late.stage50(); late.report(1,"ready");
  assert.deepEqual(late.sent.slice(-2).map(p => p.reason),["cancelled","cancelled"]);
  assert.equal(late.sent.some(p => p.op === "drive"),false);
});


test("real seating requires a running boarded quest, with no new admissions at the gate",() => {
  for (const stage of [null,0,10,39,40,60,200]) {
    const f=fixture(2,"helgen");
    f.setStage(stage);
    assert.throws(() => f.motion.begin(f.owner),/boarding stages/);
    assert.deepEqual(f.sent,[]);
  }
});

test("a healthy real ride can exceed five minutes and is released when its quest stops or resets",() => {
  const f=fixture(2,"helgen"); f.ready();
  for (let i=1;i<=301;i++) {
    f.step(1000); f.report(0,"sample",{sequence:i,poses}); f.motion.poll();
  }
  assert.equal(f.motion.active(f.owner),true);
  f.setStage(null); f.motion.poll();
  assert.equal(f.motion.active(f.owner),false);
  assert.equal(f.sent.at(-1).reason,"cancelled");
  for (const stage of [0,10,200]) {
    const g=fixture(2,"helgen"); g.ready(); g.setStage(stage); g.motion.poll();
    assert.equal(g.motion.active(g.owner),false);
  }
});
