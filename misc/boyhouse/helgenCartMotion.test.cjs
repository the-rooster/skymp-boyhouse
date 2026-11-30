"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {HelgenCartMotion} = require("../../skymp5-server/ts/campaign/helgenCartMotion");

function fixture() {
  const owner = 0xff000001, guest = owner+1, actors = [owner,guest], copies = [owner+8,owner+9];
  const originals = [0xb9df3,0xbb970], identity = "c".repeat(32);
  const views = actors.map((actor,i) => ({release:{token:(i ? "b" : "a").repeat(32),helgenCartVersion:1},
    manifest:{actor,campaignOwner:owner,instance:"campaign:"+owner+":helgen_cart_test",identity,
      references:originals.map((original,n) => ({original,copy:copies[n],kind:"object",baseId:0x75c16,
        disabled:false,deleted:false}))}}));
  const sent = [];
  let time = 1000, member = true, enabled = true;
  const motion = new HelgenCartMotion({
    isReleased:(user,release) => !!views[user] && views[user].release === release,
    releasedProjection:user => views[user],
  },{
    snapshot:() => ({leader:owner,members:actors}),
    canObserveScene:(actor,leader) => member && actors.includes(actor) && leader === owner,
    captureGuestPickup:() => () => member,
  },{
    user:actor => actors.indexOf(actor),
    position:copy => [10*copies.indexOf(copy),0,0],
    enabledPrivateCart:(copy,actor,id,original) =>
      enabled && actor === owner && id === identity && copies[originals.indexOf(original)] === copy,
    send:(user,packet) => sent.push({user,...packet}),
  },() => time);
  function report(user,op,fields = {}) {
    motion.packet(user,{customPacketType:"boyhouse.helgenCart",version:1,op,run:sent[0].run,
      epoch:views[user]?.release.token,...fields});
  }
  return {views,motion,owner,copies,sent,report,step:ms => time+=ms,disable:() => {enabled=false;},
    leave:() => {member=false;}, ready() {motion.begin(owner); report(0,"ready");report(1,"ready");}};
}
const poses = [[[0,0,0],[0,0,1]],[[10,0,0],[0,0,1]]];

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
