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
  const projection = {
    releasedProjection: id => views.get(id),
    isReleased: (id, release) => views.get(id)?.release === release,
    sendScenePhase: (id, release, body) => packets.push({id, release, body}),
  };
  const controller = new CampaignSceneDialogue(projection, {
    canObserveScene: id => views.has(id),
    snapshot: () => ({members:[2,3,4]}),
  }, {user: id => id, planPhases: () => ({scenePlan:plan}),
      inSameSceneCell: id => id !== 4});
  return {controller, views, packets, plan, listener, speaker,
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
