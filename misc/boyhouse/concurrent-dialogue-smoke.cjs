"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const quest = 0x17f32, scene = 0x17f33;
const originals = [0x1a66e, 0x1a671];
const topics = [0x17f2b, 0x17f2a, 0x17f29, 0x17f28, 0x17f27, 0x17f1f];

module.exports = async ({server, sleep, login, acknowledge, command, finishCreation, scope}) => {
  const players = [];
  for (let first = 0; first < 32; first += 4) {
    players.push(...await Promise.all(Array.from({length:4}, async (_, j) => {
      const id = first + j;
      const p = await login(6200 + id, "scene-player-" + id);
      await acknowledge(p);
      await finishCreation(p);
      return p;
    })));
  }
  const parties = [];
  for (let i = 0; i < players.length; i += 2) {
    const host = players[i], guest = players[i + 1];
    parties.push({host, guest});
  }
  async function request(p, action, enteredScope) {
    const epoch = p.replica.packetEpoch;
    p.bot.pollCustomPackets(epoch);
    await command(p, action);
    for (let i=0; i<100; ++i) {
      if (enteredScope && scope(p) === enteredScope) return;
      const replies = p.bot.pollCustomPackets(epoch).map(dump => JSON.parse(dump))
        .filter(packet => packet.customPacketType === "boyhouse.instance" && typeof packet.ok === "boolean");
      for (const reply of replies) {
        assert.ok(reply.ok, JSON.stringify({actor:p.actor, action, reply}));
        if (!enteredScope) return;
      }
      await sleep(20);
    }
    throw Error("Missing instance action reply: " + JSON.stringify({actor:p.actor, action, scope:scope(p),
      epoch, serverEpoch:server.getPacketEpoch(p.user), connected:server.isConnected(p.user)}));
  }
  const storyStart = process.env.BOYHOUSE_STORY_PARTIES === "1";
  async function durableHandoff(owner) {
    for (let i=0; i<500; ++i) {
      const result = server.getCampaignStoryHandoff(owner);
      if (result.status === "ready") return result.handoff;
      assert.equal(result.status, "saving");
      await sleep(20);
    }
    throw Error("Story scene did not reach durable storage");
  }
  const storyAdmissions = [];
  const key = server.getDescFromId(quest);
  await Promise.all(parties.map(async party => {
    const {host, guest} = party;
    server.set(host.actor, "campaignReferences", {instanceArea:"fixture", references:originals, encounterLevel:5});
    await request(host, {action:"enter", area:"fixture"}, "campaign:" + host.actor + ":fixture");
    await acknowledge(host);
    await request(host, {action:"invite", target:guest.actor});
    await request(guest, {action:"accept", leader:host.actor});
    await request(guest, {action:"enter", owner:host.actor, area:"fixture"}, scope(host));
    await acknowledge(guest);
    assert.equal(scope(guest), scope(host));
    assert.equal(scope(host), "campaign:" + host.actor + ":fixture");
    server.set(host.actor, "private.boyhouse.questAdapters", [key]);
    const manifest = server.get(host.actor, "campaignReferences");
    let plan;
    if (storyStart) {
      const before = server.getCampaignStoryHandoff(host.actor);
      assert.deepEqual(before, {status:"ready", revision:0, handoff:null});
      const copies = originals.map(original => manifest.references.find(ref => ref.original === original).copy);
      // Game time and both private NPC handles come from this trusted driver.
      // The winning masters choose the quest, aliases and auto-start scene.
      const admittedAt = performance.now();
      const started = server.startCampaignActorDialogue(host.actor, ...copies, 100, before.revision);
      const admission = { callMs: performance.now() - admittedAt, durableMs: undefined };
      storyAdmissions.push(admission);
      assert.equal(started.status, "submitted", JSON.stringify(started));
      assert.equal(started.storySelection.nodeId, 0x18955);
      assert.equal(started.storySelection.questId, quest);
      const handoff = await durableHandoff(host.actor);
      admission.durableMs = performance.now() - admittedAt;
      assert.equal(handoff.questId, quest);
      assert.equal(handoff.sceneId, scene);
      party.sequence = handoff.sequence;
      plan = handoff.scenePlan;
    } else {
      server.set(host.actor, "questCommand", {quest, op:"start"});
      const ledger = server.get(host.actor, "private.boyhouse.questJournal");
      ledger.vm = {schemaVersion:6, scripts:{}, arrays:{}, globals:{}, continuations:{}, aliases:{
        [key + "/alias:1"]:server.getDescFromId(originals[0]), [key + "/alias:2"]:server.getDescFromId(originals[1])}};
      server.set(host.actor, "private.boyhouse.questJournal", ledger);
      plan = server.getCampaignSceneDialoguePlan(host.actor, quest, scene).scenePlan;
    }
    assert.deepEqual(plan.lines.map(l => l.topicId), topics);
    party.expected = plan.lines.map(line => {
      assert.ok(originals.includes(line.speakerFormId));
      const copy = manifest.references.find(ref => ref.original === line.speakerFormId);
      assert.equal(copy.copy, line.speakerCopyId);
      return {speaker:copy.copy, actionIndex:line.index, topicId:line.topicId};
    });
    party.received = [[], []];
  }));
  assert.equal(new Set(parties.map(p => scope(p.host))).size, 16);
  assert.equal(new Set(parties.flatMap(p => p.expected.map(l => l.speaker))).size, 32);
  const timing = JSON.parse(fs.readFileSync(process.env.BOYHOUSE_DIALOGUE_TIMINGS));
  const durations = topics.map(id => timing.topics[server.getDescFromId(id)]);
  assert.ok(durations.every(n => Number.isSafeInteger(n) && n > 0));
  const totalMs = durations.reduce((a,b) => a+b,0);
  const drain = p => p.bot.pollCustomPackets(p.replica.packetEpoch).map(s => JSON.parse(s))
    .filter(cue => cue.customPacketType === "boyhouse.sceneDialogue");
  for (const p of players) assert.deepEqual(drain(p), []);
  const began = performance.now();
  for (const party of parties) {
    party.began = performance.now();
    party.run = storyStart ? server.playCampaignStoryHandoff(party.host.actor, party.sequence)
      : server.playCampaignSceneDialogue(party.host.actor, quest, scene);
  }
  const lateness = [];
  let count = 0;
  while (count < players.length * topics.length) {
    assert.ok(performance.now() - began < totalMs + 10000, "Concurrent scene delivery timed out");
    await sleep(15);
    for (const party of parties) {
      for (const [i, p] of [party.host, party.guest].entries()) {
        for (const cue of drain(p)) {
          const j = party.received[i].length;
          assert.ok(j < topics.length, "Extra cue from another party");
          assert.deepEqual(cue, {customPacketType:"boyhouse.sceneDialogue", protocolVersion:1,
            packetEpoch:p.replica.packetEpoch, sequence:j+1, sceneId:scene, ...party.expected[j], slotMs:durations[j]});
          const elapsed = performance.now() - party.began;
          const offset = durations.slice(0, j).reduce((a,b) => a+b,0);
          assert.ok(elapsed + 1 >= offset, "A timed cue preceded its slot");
          lateness.push(elapsed - offset);
          party.received[i].push(cue.topicId);
          ++count;
        }
      }
    }
  }
  const outcomes = await Promise.all(parties.map(p => p.run.finished));
  assert.ok(outcomes.every(o => o === "completed"));
  await sleep(100);
  for (const p of players) {
    assert.equal(server.isConnected(p.user), true);
    assert.deepEqual(drain(p), []);
  }
  const endMs = Math.round(performance.now() - began);
  if (storyStart) {
    await Promise.all(parties.map(async ({host, guest}) => {
      assert.equal(await durableHandoff(host.actor), null);
      const saved = server.get(host.actor, "private.boyhouse.questJournal");
      assert.equal(saved.quests[key].started, true);
      assert.equal(saved.quests[key].running, false);
      assert.equal(saved.quests[key].active, false);
      assert.equal(saved.quests[key].completed, false);
      assert.equal(saved.story.schedule.revision, 1);
      assert.ok(Object.keys(saved.vm.aliases).every(id => !id.startsWith(key + "/alias:")));
      assert.equal(server.get(guest.actor, "private.boyhouse.questJournal").story.schedule.revision, 0);
    }));
  }
  // A guest can accept and enter consecutively. An actual flood still has
  // a bounded reply, and the connection recovers a credit after 200 ms.
  const probe = players[0], epoch = probe.replica.packetEpoch;
  const statusPacket = {t:34, epoch, message:{t:1,
    contentJsonDump:JSON.stringify({customPacketType:"boyhouse.instance",action:"status"})}};
  for (let i=0; i<6; ++i) probe.bot.send(statusPacket);
  await sleep(160);
  const replies = () => probe.bot.pollCustomPackets(epoch).map(s => JSON.parse(s))
    .filter(m => m.customPacketType === "boyhouse.instance" && typeof m.ok === "boolean");
  const burst = replies();
  assert.equal(burst.filter(r => r.ok).length, 2);
  const limited = burst.filter(r => !r.ok);
  assert.equal(limited.length, 1);
  assert.ok(limited[0].retryAfterMs > 0 && limited[0].retryAfterMs <= 200);
  await sleep(250);
  await request(probe, {action:"status"});
  lateness.sort((a,b) => a-b);
  let admissionTiming;
  if (storyStart) {
    assert.equal(storyAdmissions.length, parties.length);
    // The first call includes lazy initialization of the winning story tree.
    const warm = storyAdmissions.slice(1).map(a => a.callMs).sort((a,b) => a-b);
    const saves = storyAdmissions.map(a => a.durableMs).sort((a,b) => a-b);
    admissionTiming = { firstNativeCallMs:Math.round(storyAdmissions[0].callMs),
      warmMedianNativeCallMs:Math.round(warm[Math.floor(warm.length / 2)]),
      maxWarmNativeCallMs:Math.round(warm[warm.length - 1]),
      maxEventToDurableMs:Math.round(saves[saves.length - 1]) };
  }
  fs.writeSync(1, JSON.stringify({kind:"concurrent-private-dialogue", parties:16, connections:32,
    deliveries:count, authoredQuestStarts:storyStart ? parties.length : 0, admissionTiming, endMs, voiceSlotsMs:totalMs,
    observedP95LatenessMs:Math.round(lateness[Math.ceil(count*0.95)-1]),
    observedMaxLatenessMs:Math.round(lateness[count-1]), otherPartyCues:0})+"\n");
};
