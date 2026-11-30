"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CampaignSceneDialogue } = require("../../skymp5-server/ts/campaign/sceneDialogue");

function setup() {
  const speaker = 0xff000011, listener = 0xff000012;
  const roles = [{original:11, copy:speaker, kind:"actor"}, {original:12, copy:listener, kind:"actor"}];
  const look = {actorFormId:12, actorCopyId:listener, targetFormId:11, targetCopyId:speaker, faceTarget:false};
  const plan = {version:2, sceneId:4, questId:3, lines:[
    {phase:0, index:8, topicId:10, speakerFormId:11, speakerCopyId:speaker, looks:[look]},
    {phase:1, index:1, topicId:20, speakerFormId:12, speakerCopyId:listener, looks:[]},
  ]};
  const views = new Map();
  for (const actor of [1, 2, 3, 4]) views.set(actor, {
    release:{actor, scenePhaseVersion: actor === 3 ? 0 : 2},
    manifest:{actor, campaignOwner:1, identity:"campaign-A", references:roles.map(r => ({...r}))},
  });
  const packets = [];
  const positions = new Map([[speaker,[8,4,0]], [listener,[4,4,12]]]);
  const ordinary = new Map([[listener,-30]]);
  const projection = {
    releasedProjection: id => views.get(id),
    isReleased: (id, release) => views.get(id)?.release === release,
    sendScenePhase: (id, release, body, version) => packets.push({id, release, body, version}),
  };
  const controller = new CampaignSceneDialogue(projection, {
    canObserveScene: id => views.has(id),
    snapshot: () => ({members:[2,3,4]}),
  }, {user: id => id, planPhases: () => ({scenePlan:plan}),
      position: actor => positions.get(actor), yaw: actor => ordinary.get(actor),
      inSameSceneCell: id => id !== 4});
  return {controller, views, packets, plan, listener, speaker, positions, ordinary,
    begin: () => controller.begin(1,3,4,true,2)};
}

test("timed phases require compatible clients and every participant in the same private cell", () => {
  const f = setup();
  const cursor = f.begin();
  assert.equal(cursor.advance(8, 2000), 2);
  assert.deepEqual(f.packets.map(p => p.id), [1,2]);
  assert.deepEqual(f.packets[0].body, {op:"phase", runId:1, sceneId:4, phaseIndex:0,
    actionIndex:8, speaker:f.speaker, topicId:10, slotMs:2000,
    looks:[{actor:f.listener,target:f.speaker,faceTarget:false}]});
  f.views.get(2).release = {scenePhaseVersion:2};
  cursor.cancel();
  assert.deepEqual(f.packets.slice(2).map(p => [p.id,p.body]), [[1,{op:"stop", runId:1, sceneId:4}]]);
  const again = f.begin();
  f.views.get(2).manifest.references[1].copy++;
  assert.equal(again.advance(8,1500),1);
  assert.equal(f.packets.at(-1).body.runId,2);
  again.cancel();
});

test("unsupported behavior in a later phase cannot partially play or acquire the host lock", () => {
  const f=setup();
  f.plan.lines[1].looks=[{...f.plan.lines[0].looks[0],faceTarget:true}];
  assert.throws(f.begin,/Unsupported listener/);
  assert.deepEqual(f.packets,[]);
  f.plan.lines[1].looks=[];
  f.views.get(1).release.scenePhaseVersion=0;
  assert.throws(f.begin,/compatible/);
  f.views.get(1).release.scenePhaseVersion=2;
  const run=f.begin();
  assert.throws(() => run.advance(8),/duration/);
  assert.deepEqual(f.packets,[]);
});

test("body directions use one server heading per phase and reach only capable private participants", () => {
  const f = setup();
  f.plan.lines[0].looks[0].faceTarget = true;
  f.views.get(1).release.sceneFacingVersion = 1;
  f.views.get(4).release.sceneFacingVersion = 1;
  const cursor = f.begin();
  assert.equal(cursor.advance(8, 2000), 1);
  let p = f.packets.at(-1);
  const look = {actor:f.listener,target:f.speaker,faceTarget:true,yaw:90,ordinaryYaw:330};
  assert.equal(p.version,3);
  assert.deepEqual(p.body.looks,[look]);
  cursor.refreshFacing();
  assert.equal(f.packets.length,1);
  f.positions.set(f.speaker,[4,-2,100]);
  f.ordinary.set(f.listener,50);
  cursor.refreshFacing();
  p=f.packets.at(-1);
  assert.deepEqual(p.body,{op:"facing",sceneId:4,runId:1,phaseIndex:0,
    headings:[{actor:f.listener,target:f.speaker,yaw:180,ordinaryYaw:50}]});
  assert.equal(cursor.advance(1,1000),1,"v2 guest must receive no part of a mixed v3 run");
  assert.equal(cursor.tracksFacing,false);
  cursor.cancel();
  assert.ok(f.packets.every(p=>p.id === 1 && p.version === 3));
});

test("coincident or invalid bearings publish no cue and a stale visitor cannot receive later headings", () => {
  const f=setup();
  f.plan.lines[0].looks[0].faceTarget=true;
  for (const id of [1,2]) f.views.get(id).release.sceneFacingVersion=1;
  f.positions.set(f.speaker,[4,4,400]);
  assert.throws(()=>f.begin().advance(8,1000),/undefined/);
  assert.deepEqual(f.packets,[]);
  f.positions.set(f.speaker,[0,4,0]);
  const cursor=f.begin();
  assert.equal(cursor.advance(8,1000),2);
  assert.deepEqual(f.packets[0].body.looks, f.packets[1].body.looks);
  f.views.get(2).manifest.references[0].deleted=true;
  cursor.refreshFacing();
  assert.deepEqual([f.packets.at(-1).id, f.packets.at(-1).body.op],[2,"stop"]);
  f.views.get(2).manifest.references[0].deleted=false;
  assert.equal(cursor.advance(1,1000),1);
  cursor.cancel();
});
