"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {setTimeout: delay} = require("node:timers/promises");

const masters = ["Skyrim.esm", "Update.esm", "Dawnguard.esm", "HearthFires.esm", "Dragonborn.esm"];
const [owner, outsider, legacy] = [0xff002100, 0xff002101, 0xff002102];
const cell = 0x1605e, originals = [0x1a66e, 0x1a671], quest = 0x17f32, scene = 0x17f33;
const topics = [0x17f2b, 0x17f2a, 0x17f29, 0x17f28, 0x17f27, 0x17f1f];
const journal = "private.boyhouse.questJournal", enabled = "private.boyhouse.questAdapters";

async function exercise(mode, dir) {
  const {ScampServer} = require(path.resolve(__dirname, "../../build/dist/server/scam_native.node"));
  const server = new ScampServer(JSON.stringify({
    port:17784, maxPlayers:4, listenHost:"127.0.0.1", npcEnabled:false, offlineMode:true, logLevel:"error",
    dataDir:path.join(dir, "data"), databaseDriver:"sqlite", databaseName:path.join(dir, "world.sqlite3"),
    loadOrder:masters.map(name => path.join("/game-data", name)), archives:["/game-data/Skyrim - Misc.bsa"],
  }));
  server._setSelf(server);
  server.attachSaveStorage();
  const ledger = id => server.get(id, journal);
  const key = id => server.getDescFromId(id);
  const speakers = id => {
    const manifest = server.get(id, "campaignReferences").references;
    return originals.map(original => manifest.find(row => row.original === original).copy);
  };
  const start = (id, hours) => server.startCampaignActorDialogue(id, ...speakers(id), hours);
  async function durable(id) {
    for (let i = 0; i < 500; ++i) {
      const result = server.getCampaignStoryHandoff(id);
      if (result.status === "ready") return result.handoff;
      assert.deepEqual(result, {status:"saving"});
      server.tick();
      await delay(20);
    }
    throw Error("The private story journal did not become durable");
  }
  const questAliases = saved => Object.keys(saved.vm.aliases).filter(alias => alias.startsWith(key(quest) + "/alias:")).sort();
  const assertStopped = saved => {
    const status = saved.quests[key(quest)];
    assert.equal(status.started, true);
    assert.equal(status.running, false);
    assert.equal(status.active, false);
    assert.equal(status.completed, false);
    assert.deepEqual(questAliases(saved), []);
    assert.equal(saved.story.pending, null);
  };
  if (mode === "write") {
    for (const [i, id] of [owner, outsider, legacy].entries()) {
      server.createActor(id, [0, 0, 0], 0, cell, 8801 + i, id !== legacy);
      server.set(id, "worldInstance", `campaign:${id}:inn`);
      server.set(id, "campaignReferences", {references:originals, encounterLevel:1});
    }
    assert.throws(() => start(legacy, 100), /initialized story history/);
    const initial = ledger(owner);
    assert.throws(() => start(owner, 100), /adapter is not enabled/);
    assert.deepEqual(ledger(owner), initial);
    server.set(owner, enabled, [key(quest)]);
    server.set(outsider, enabled, [key(quest)]);
    assert.throws(() => server.startCampaignActorDialogue(owner, speakers(outsider)[0], speakers(owner)[1], 100), /phase|campaign|cell/);
    assert.deepEqual(ledger(owner), initial);
    const captured = server.getCampaignStoryHandoff(owner);
    assert.deepEqual(captured, {status:"ready", revision:0, handoff:null});
    const delayedObservation = server.captureCampaignActorDialogue(owner, ...speakers(owner));
    assert.throws(() => server.captureCampaignActorDialogue(owner, speakers(outsider)[0], speakers(owner)[1]), /phase|campaign|cell/);
    const result = server.startCampaignActorDialogue(owner, ...speakers(owner), 100, captured.revision);
    assert.equal(result.status, "submitted", JSON.stringify(result));
    assert.equal(result.storySelection.questId, quest);
    assert.equal(result.storySelection.nodeId, 0x18955);
    assert.equal(ledger(outsider).story.schedule.revision, 0);
    const handoff = await durable(owner);
    assert.equal(handoff.sequence, 1);
    assert.equal(delayedObservation().blocker.code, "story.stale-event");
    assert.equal(delayedObservation().blocker.code, "story.stale-event");
    assert.equal(handoff.questId, quest);
    assert.equal(handoff.sceneId, scene);
    assert.deepEqual(handoff.scenePlan.lines.map(line => line.topicId), topics);
    const copies = speakers(owner);
    assert.deepEqual(handoff.scenePlan.lines.map(line => line.speakerCopyId),
      topics.map((_, i) => copies[i % 2]));
    const saved = ledger(owner);
    assert.equal(saved.quests[key(quest)].running, true);
    assert.equal(saved.story.pending.stopQuestOnEnd, true);
    assert.deepEqual(questAliases(saved), [1, 2, 3, 4].map(id => key(quest) + "/alias:" + id));
    assert.equal(saved.vm.aliases[key(quest) + "/alias:1"], key(originals[0]));
    assert.equal(saved.vm.aliases[key(quest) + "/alias:2"], key(originals[1]));
    assert.equal(saved.story.schedule.nodes[key(0x18955)].runs[key(quest)].hour, 100);
    assert.deepEqual(saved.story.schedule.random, initial.story.schedule.random);
    assert.equal(start(owner, 110).blocker.code, "scene.pending");
    assert.throws(() => server.captureCampaignActorDialogue(owner, ...speakers(owner)), /pending scene handoff/);
    assert.deepEqual(ledger(owner), saved);
    const observed = server.captureCampaignActorDialogue(outsider, ...speakers(outsider).reverse());
    const beforeObservation = ledger(outsider).story.clockUtcMs;
    assert.throws(() => observed(999999999), /no arguments/);
    const independent = observed();
    assert.equal(observed().blocker.code, "story.stale-event");
    const timed = ledger(outsider).story;
    assert.ok(timed.clockUtcMs >= beforeObservation);
    assert.equal(timed.schedule.gameHours, (timed.clockUtcMs - beforeObservation) / 3600000);
    assert.equal(independent.status, "submitted", JSON.stringify(independent));
    const other = await durable(outsider);
    assert.equal(other.sequence, 1);
    assert.notEqual(other.scenePlan.lines[0].speakerCopyId, handoff.scenePlan.lines[0].speakerCopyId);
    fs.writeFileSync(path.join(dir, "expected.json"), JSON.stringify({saved, handoff, outsiderSaved:ledger(outsider)}));
  } else {
    const expected = JSON.parse(fs.readFileSync(path.join(dir, "expected.json"), "utf8"));
    // Storage keeps returning characters disabled until Spawn reattaches their
    // profile. Exercise the ordinary login path for these movement-unenrolled owners.
    const returning = [owner, outsider].map((id, index) => {
      assert.deepEqual(server.getActorsByProfileId(8801 + index), [id]);
      assert.equal(server.get(id, "isDisabled"), true);
      assert.throws(() => server.getCampaignStoryHandoff(id), /active personal campaign owner/);
      const bot = server.createBot();
      server.tick();
      const user = bot.getUserId();
      server.setEnabled(id, true);
      server.setUserActor(user, id);
      assert.equal(server.getUserActor(user), id);
      return bot;
    });
    if (mode === "restore") {
      // Re-enabling a character delivers the genuine OnInit/OnCellLoad jobs
      // for the inn's private actors. Those may advance the overall journal.
      const resumed = ledger(owner);
      assert.ok(resumed.revision >= expected.saved.revision);
      assert.deepEqual(resumed.story, expected.saved.story);
      assert.deepEqual(resumed.quests, expected.saved.quests);
      assert.deepEqual(resumed.vm.aliases, expected.saved.vm.aliases);
      assert.deepEqual(await durable(owner), expected.handoff);
      assert.throws(() => server.acknowledgeCampaignStoryHandoff(owner, 2), /Stale/);
      assert.deepEqual(ledger(owner), resumed);
      server.set(owner, enabled, []);
      assert.throws(() => server.acknowledgeCampaignStoryHandoff(owner, 1), /adapter is not enabled/);
      assert.deepEqual(ledger(owner), resumed);
      server.set(owner, enabled, [key(quest)]);
      server.acknowledgeCampaignStoryHandoff(owner, 1);
      assert.equal(await durable(owner), null);
      const delayed = server.startCampaignActorDialogue(owner, ...speakers(owner), 124, 0);
      assert.equal(delayed.blocker.code, "story.stale-event");
      assert.deepEqual(ledger(owner).story.schedule, expected.saved.story.schedule);
      assertStopped(ledger(owner));
    } else if (mode === "confirmed") {
      assert.equal(await durable(owner), null);
      const stopped = ledger(owner);
      assertStopped(stopped);
      assert.deepEqual(stopped.story.schedule, expected.saved.story.schedule);
      const delayed = server.startCampaignActorDialogue(owner, ...speakers(owner), 124, 0);
      assert.equal(delayed.blocker.code, "story.stale-event");
      // A lower-priority node can remain unresolved or select an unenrolled
      // quest once the actual winning quest is excluded by its 24-hour gate.
      try {
        const early = start(owner, 123.999);
        assert.equal(early.status, "blocked", JSON.stringify(early));
      } catch (error) {
        assert.match(error.message, /adapter is not enabled/);
      }
      assert.deepEqual(ledger(owner), stopped);
      const repeat = server.startCampaignActorDialogue(owner, ...speakers(owner), 124, 1);
      assert.equal(repeat.status, "submitted", JSON.stringify(repeat));
      assert.equal(repeat.sequence, 2);
      assert.equal(repeat.storySelection.questId, quest);
      assert.equal((await durable(owner)).sequence, 2);
    } else if (mode === "repeat-restored") {
      const handoff = await durable(owner);
      assert.equal(handoff.sequence, 2);
      assert.deepEqual(handoff.scenePlan, expected.handoff.scenePlan);
      const active = ledger(owner);
      assert.equal(active.quests[key(quest)].running, true);
      assert.deepEqual(questAliases(active), questAliases(expected.saved));
      const node = active.story.schedule.nodes[key(0x18955)];
      assert.equal(node.cycle, 1);
      assert.equal(node.runs[key(quest)].hour, 124);
      assert.throws(() => server.acknowledgeCampaignStoryHandoff(owner, 1), /Stale/);
      assert.deepEqual(ledger(owner), active);
      server.acknowledgeCampaignStoryHandoff(owner, 2);
      assert.equal(await durable(owner), null);
      assertStopped(ledger(owner));
    } else throw Error("Unexpected story smoke phase " + mode);
    assert.equal((await durable(outsider)).sequence, 1);
    const independent = ledger(outsider);
    assert.ok(independent.revision >= expected.outsiderSaved.revision);
    assert.deepEqual(independent.story, expected.outsiderSaved.story);
    assert.deepEqual(independent.quests, expected.outsiderSaved.quests);
    assert.deepEqual(independent.vm.aliases, expected.outsiderSaved.vm.aliases);
    for (const bot of returning) bot.destroy();
  }
}

if (process.argv[2]) {
  exercise(process.argv[2], process.argv[3]).then(() => process.exit(0), e => {
    console.error(e);
    process.exit(1);
  });
} else {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "story-start-"));
  fs.mkdirSync(path.join(temp, "data", "scripts"), {recursive:true});
  for (const phase of ["write", "restore", "confirmed", "repeat-restored"]) {
    const child = spawnSync(process.execPath, [__filename, phase, temp], {encoding:"utf8", timeout:90000});
    assert.equal(child.status, 0, `Story ${phase} failed (${temp}): ${child.error ?? ""}\n${child.stdout}\n${child.stderr}`);
  }
  fs.rmSync(temp, {recursive:true, force:true});
  console.log(JSON.stringify({originalQuest:quest, originalScene:scene, topics:topics.length,
    owners:2, sqliteRestarts:3, authoredQuestStops:2, replayAtGameHour:124}));
}
