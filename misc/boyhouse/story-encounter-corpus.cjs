"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { parseArgs } = require("node:util");
const { selectQuests, verifySources, selectFixture } = require("./quest-startup-runner.cjs");
const { sceneCellKey } = require("./scene-replay-location.cjs");

function collectEncounters(fixtures) {
  const pairs = new Map(), excluded = {};
  for (const scene of fixtures.scenes) {
    const roles = [...new Map(scene.actors.map(role => [role.originalId, role])).values()]
      .sort((a, b) => a.originalId - b.originalId);
    let reason;
    if (roles.length !== 2) reason = "requires-different-number-of-speakers";
    else if (roles.some(r => r.initiallyDisabled)) reason = "disabled-at-original-placement";
    else if (sceneCellKey(roles[0]) !== sceneCellKey(roles[1])) reason = "different-original-cells";
    if (reason) { excluded[reason] = (excluded[reason] ?? 0) + 1; continue; }
    const ids = roles.map(r => r.originalId).join(",");
    if (!pairs.has(ids)) pairs.set(ids, {roles, sourceQuests:[]});
    pairs.get(ids).sourceQuests.push(scene.questId);
  }
  return {pairs: [...pairs.values()], excluded};
}

const journal = "private.boyhouse.questJournal";
async function exercise(server, owner, roles, adapters, sourceQuests) {
  const originals = roles.map(r => r.originalId);
  const base = {originals, cell:sceneCellKey(roles[0]), sourceQuests};
  const frame = roles[0].worldOrCellId;
  server.createActor(owner, roles[0].pos, 0, frame, owner - 0xff000000, true);
  server.set(owner, "worldInstance", "campaign:" + owner + ":encounter");
  server.set(owner, "campaignReferences", {references:originals, encounterLevel:1});
  const manifest = server.get(owner, "campaignReferences");
  const copies = roles.map(role => {
    const row = manifest.references.find(r => r.original === role.originalId);
    assert.equal(row.kind, "actor");
    assert.equal(row.baseId, role.baseId);
    assert.deepEqual(server.getActorPos(row.copy), role.pos);
    assert.equal(server.getActorCellOrWorld(row.copy), frame);
    return row;
  });
  if (copies.some(row => row.disabled || row.deleted || server.get(row.copy, "isDead")))
    return {...base, status:"unavailable-private-participant"};
  server.set(owner, "private.boyhouse.questAdapters", adapters);
  // Keep the original quest draw identical when comparing two implementations.
  // Only the two PRNG words of a fresh disposable profile are controlled.
  const fresh = server.get(owner, journal);
  assert.deepEqual(fresh.quests, {});
  assert.equal(fresh.story.schedule.revision, 0);
  fresh.story.schedule.random = [...originals];
  server.set(owner, journal, fresh);
  const before = server.get(owner, journal);
  assert.deepEqual(server.getCampaignStoryHandoff(owner), {status:"ready", revision:0, handoff:null});
  let started;
  try {
    started = server.startCampaignActorDialogue(owner, copies[0].copy, copies[1].copy, 100, 0);
  } catch (error) {
    if (error.message !== "Actor dialogue exterior grid cell has no assigned Location" &&
        error.message !== "Actor dialogue cell has no interior Location") throw error;
    assert.deepEqual(server.get(owner, journal), before);
    return {...base, status:"cell-without-location"};
  }
  if (started.status === "blocked") {
    assert.deepEqual(server.get(owner, journal), before, "Declined event changed the owner's journal");
    return {...base, status:"blocked", blocker:started.blocker, selection:started.storySelection};
  }
  assert.equal(started.status, "submitted");
  const selected = started.storySelection.questId;
  assert.equal(started.storySelection.outcome, "attempt");
  const key = server.getDescFromId(selected);
  for (let i = 0; i < 500; ++i) {
    const saved = server.getCampaignStoryHandoff(owner);
    if (saved.status === "ready") {
      assert.equal(saved.revision, 1);
      assert.equal(server.get(owner, journal).quests[key].running, true);
      if (saved.handoff) {
        assert.equal(saved.handoff.questId, selected);
        assert.ok(saved.handoff.scenePlan.lines.length);
        for (const line of saved.handoff.scenePlan.lines)
          assert.ok(manifest.references.some(r => r.original === line.speakerFormId && r.copy === line.speakerCopyId));
      }
      return {...base, status:"started", quest:selected, scene:saved.handoff?.sceneId,
        topics:saved.handoff?.scenePlan.lines.length ?? 0, selection:started.storySelection};
    }
    assert.equal(saved.status, "saving");
    server.tick();
    await sleep(10);
  }
  throw Error("Timed out waiting for encounter journal storage");
}

async function main() {
  const {values} = parseArgs({options:{fixtures:{type:"string"},catalog:{type:"string"},out:{type:"string"},
    "data-dir":{type:"string",default:"/game-data"},
    addon:{type:"string",default:path.resolve(__dirname,"../../build/dist/server/scam_native.node")}}});
  const fixtures = JSON.parse(fs.readFileSync(values.fixtures)), catalog = JSON.parse(fs.readFileSync(values.catalog));
  const out = path.resolve(values.out), dataDir = path.resolve(values["data-dir"]);
  const {sources, loadOrder, archives} = await verifySources(catalog, dataDir);
  assert.equal(fixtures.kind, "adia-unique-speaker-replay-fixtures");
  assert.deepEqual(fixtures.masters.map(({name,sha256})=>({file:name,sha256})), sources.slice(0,loadOrder.length));
  const {pairs, excluded} = collectEncounters(fixtures);
  const addon = path.resolve(values.addon), fixtureFile = path.resolve(values.fixtures);
  const {ScampServer} = require(addon);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skymp-story-encounters-"));
  const prior = process.cwd();
  try {
    process.chdir(dir);
    fs.mkdirSync("scripts");
    const server = new ScampServer(JSON.stringify({port:0,maxPlayers:1,listenHost:"127.0.0.1",
      dataDir:dir, databaseDriver:"sqlite",databaseName:path.join(dir,"world.sqlite3"),
      loadOrder,archives,npcEnabled:false,offlineMode:true,logLevel:"error"}));
    server._setSelf(server);
    server.attachSaveStorage();
    const adapters = selectQuests(catalog).quests.filter(q => selectFixture(server,q,"actor-dialogue") === "actor-dialogue")
      .map(q => server.getDescFromId(q.formId));
    assert.equal(adapters.length, fixtures.adiaQuests);
    const rows = [], outcomes = {};
    for (const {roles,sourceQuests} of pairs) {
      for (const ordered of [roles,[...roles].reverse()]) {
        let row;
        try { row = await exercise(server, 0xff800000 + rows.length, ordered, adapters, sourceQuests); }
        catch (error) { throw new Error("Encounter " + ordered.map(r=>r.originalId.toString(16)).join("/") +
          " failed in " + sceneCellKey(ordered[0]) + ": " + error.message, {cause:error}); }
        rows.push(row);
        const code = row.blocker?.code ?? row.status;
        outcomes[code] = (outcomes[code] ?? 0) + 1;
      }
    }
    assert.equal(rows.length, pairs.length*2);
    const started = rows.filter(r=>r.status === "started");
    assert.ok(started.length);
    const knownMasters = require("./content-baseline.json").sources;
    if (fixtures.masters.every((m, i) => m.sha256 === knownMasters[i]?.sha256)) {
      // Both orders currently admit this same authored quest independently.
      for (const first of [0x1a66e, 0x1a671]) {
        const match = rows.find(r => r.originals[0] === first &&
          r.originals[1] === (first === 0x1a66e ? 0x1a671 : 0x1a66e));
        assert.equal(match?.quest, 0x17f32);
        assert.equal(match.scene, 0x17f33);
        assert.equal(match.topics, 6);
      }
    }
    const summary = {sourceScenes:fixtures.scenes.length, excluded, pairs:pairs.length, orderedEncounters:rows.length,
      outcomes, distinctStartedQuests:new Set(started.map(r=>r.quest)).size};
    const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    fs.writeFileSync(out, JSON.stringify({kind:"trusted-actor-dialogue-encounters",schemaVersion:1,
      sources, fixturesSha256:digest(fixtureFile), addonSha256:digest(addon),
      seedPolicy:"one fresh campaign per encounter, PRNG words are the ordered original actor IDs",summary,rows},null,2)+"\n");
    console.log(JSON.stringify(summary));
  } finally {
    process.chdir(prior);
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
main().then(()=>process.exit(0), error=>{console.error(error);process.exit(1);});
