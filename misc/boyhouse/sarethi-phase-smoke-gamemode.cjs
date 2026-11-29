"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

// Independent expectations from winning Skyrim.esm SCEN e4d76 and its two
// placed ACHRs. INAM identifies an action, while SNAM identifies its phase.
const sarethi = {
  quest: 0xe4d75, scene: 0xe4d76, cell: 0x161ec,
  roles: [
    { alias: 2, original: 0x19e11, base: 0x19bfe, pos: [1025.583740234375, -137.5421600341797, 46.036590576171875] },
    { alias: 3, original: 0x19e12, base: 0x19bff, pos: [1162.3525390625, -115.4713134765625, 45.44708251953125] },
  ],
  phases: [
    { action: 1, speaker: 3, topic: 0xe4d3a, looks: [[1, 3, 2], [3, 2, 3]] },
    { action: 4, speaker: 2, topic: 0xe4d39, looks: [] },
    { action: 5, speaker: 3, topic: 0xe4d38, looks: [] },
    { action: 6, speaker: 2, topic: 0xe4d37, looks: [] },
  ],
};

// Valga and Narri in the Dead Man's Drink select this quest through the
// original Actor Dialogue story tree. Its two actions face their listeners
// using headtracking only, in descending authored action-index order.
const deadMansDrink = {
  quest: 0x2b9be, scene: 0x5a10a, cell: 0x3a184, nodeId: 0x9248a,
  roles: [
    { alias: 3, original: 0x3a198, base: 0x13655, pos: [-348.84991455078125, -99.87165832519531, 0] },
    { alias: 4, original: 0x3a199, base: 0x13654, pos: [8.602272033691406, -49.40522766113281, 0.000019073486328125] },
  ],
  phases: [
    { action: 4, speaker: 4, topic: 0x92427, looks: [[4, 4, 3]] },
    { action: 3, speaker: 3, topic: 0x92428, looks: [[3, 3, 4]] },
  ],
};

const sarethiFacing = {
  ...sarethi, quest: 0x303f3, scene: 0x303f5, nodeId: 0x303f8,
  phases: [
    { action: 1, speaker: 2, topic: 0x303cd, looks: [[1, 2, 3, true], [5, 3, 2, true]] },
    { action: 2, speaker: 3, topic: 0x303cc, looks: [] },
    { action: 3, speaker: 2, topic: 0x303cb, looks: [] },
    { action: 4, speaker: 3, topic: 0x303ca, looks: [] },
  ],
};

const selectFixture = (story, body) => body ? sarethiFacing : story ? deadMansDrink : sarethi;

async function run({ server, sleep, login, acknowledge, command, finishCreation, scope }) {
  const story = process.env.BOYHOUSE_STORY_PHASES === "1";
  const body = process.env.BOYHOUSE_BODY_PHASES === "1";
  const fixture = selectFixture(story, body);
  const { quest, scene, cell, phases } = fixture;
  const cast = new Map(fixture.roles.map(role => [role.alias, role]));
  const players = [];
  for (const [i, name] of ["scene-owner", "scene-visitor", "scene-outsider", "scene-legacy"].entries()) {
    // The fourth player still has normal projection/party capabilities.
    const p = await login(6200 + i, name, body || i !== 3 ? 2 : undefined, body && i !== 3 ? 1 : undefined);
    await acknowledge(p);
    await finishCreation(p);
    assert.equal(server.getActorCellOrWorld(p.actor), cell);
    players.push(p);
  }
  const [host, guest, outsider, legacy] = players;
  const journal = "private.boyhouse.questJournal";
  const key = server.getDescFromId(quest);
  // Pin the fresh schedule's random draw. The original node still chooses
  // between full quest entries and fills the aliases from the original event.
  function seedDraw(actor) {
    const initial = server.get(actor, journal);
    assert.equal(initial.story.schedule.revision, 0);
    initial.story.schedule.random = [0,2];
    server.set(actor, journal, initial);
  }
  for (const p of story && body ? [host, outsider, legacy] : [host, outsider]) {
    server.set(p.actor, "campaignReferences", { instanceArea: "fixture",
      references: fixture.roles.map(role => role.original), encounterLevel: 5 });
    await command(p, { action: "enter", area: "fixture" });
    await acknowledge(p);
    assert.equal(scope(p), `campaign:${p.actor}:fixture`);
    if (story && body && p === legacy) {
      seedDraw(p.actor);
      server.set(p.actor, "private.boyhouse.questAdapters", [key]);
      const before = server.get(p.actor, journal);
      const roles = copies(p, p);
      const blocked = server.startCampaignActorDialogue(p.actor, roles.get(2), roles.get(3), 100, 0);
      assert.equal(blocked.storySelection.questId, quest);
      assert.equal(blocked.blocker.code, "scene.body-facing");
      assert.deepEqual(server.get(p.actor, journal), before);
    }
  }
  for (const p of [guest, legacy]) {
    await command(host, { action: "invite", target: p.actor });
    await command(p, { action: "accept", leader: host.actor });
    await command(p, { action: "enter", owner: host.actor, area: "fixture" });
    await acknowledge(p);
    assert.equal(scope(p), scope(host));
  }
  assert.notEqual(scope(outsider), scope(host));

  function copies(player, owner) {
    const manifest = server.get(player.actor, "campaignReferences");
    assert.equal(manifest.campaignOwner, owner.actor);
    const result = new Map();
    for (const role of fixture.roles) {
      const ref = manifest.references.find(item => item.original === role.original);
      assert.ok(ref && ref.copy >= 0xff000000 && ref.kind === "actor" && !ref.deleted && !ref.disabled);
      assert.equal(ref.baseId, role.base);
      assert.equal(server.getActorCellOrWorld(ref.copy), cell);
      assert.deepEqual(server.getActorPos(ref.copy), role.pos);
      result.set(role.alias, ref.copy);
    }
    return result;
  }

  const shared = copies(host, host), other = copies(outsider, outsider);
  assert.deepEqual(copies(guest, host), shared);
  assert.deepEqual(copies(legacy, host), shared);
  for (const id of shared.values()) assert.ok(![...other.values()].includes(id));

  server.set(host.actor, "private.boyhouse.questAdapters", [key]);
  async function durableHandoff() {
    for (let i = 0; i < 500; ++i) {
      const result = server.getCampaignStoryHandoff(host.actor);
      if (result.status === "ready") return result.handoff;
      assert.equal(result.status, "saving");
      await sleep(20);
    }
    throw Error("Story scene did not reach durable storage");
  }
  let handoff;
  if (story) {
    const initial = server.getCampaignStoryHandoff(host.actor);
    assert.deepEqual(initial, {status: "ready", revision: 0, handoff: null});
    if (body) seedDraw(host.actor);
    const [first, second] = fixture.roles.map(role => shared.get(role.alias));
    const started = server.startCampaignActorDialogue(host.actor, first, second, 100, initial.revision);
    assert.equal(started.status, "submitted", JSON.stringify(started));
    assert.equal(started.storySelection.nodeId, fixture.nodeId);
    assert.equal(started.storySelection.questId, quest);
    handoff = await durableHandoff();
    assert.equal(handoff.sequence, started.sequence);
    assert.equal(handoff.sceneId, scene);
    assert.equal(handoff.questId, quest);
  } else {
    server.set(host.actor, "questCommand", { quest, op: "start" });
    const ledger = server.get(host.actor, journal);
    if (!ledger.vm || !Object.keys(ledger.vm).length)
      ledger.vm = { schemaVersion: 6, scripts: {}, arrays: {}, globals: {}, continuations: {}, aliases: {} };
    assert.equal(ledger.vm.schemaVersion, 6);
    for (const role of fixture.roles) ledger.vm.aliases[key + "/alias:" + role.alias] = server.getDescFromId(role.original);
    server.set(host.actor, journal, ledger);
  }
  const saved = server.get(host.actor, journal);

  const native = server.getCampaignSceneDialoguePlanV2(host.actor, quest, scene);
  assert.equal(native.blocker, null);
  assert.equal(native.scenePlan.version, 2);
  assert.equal(native.scenePlan.questId, quest);
  assert.equal(native.scenePlan.sceneId, scene);
  assert.deepEqual(native.scenePlan.lines, phases.map((phase, i) => ({
    index: phase.action, phase: i, speakerAliasId: phase.speaker, speakerFormId: cast.get(phase.speaker).original,
    speakerCopyId: shared.get(phase.speaker), topicId: phase.topic,
    looks: phase.looks.map(([index, src, dst, faceTarget = false]) => ({ index, actorAliasId: src, actorFormId: cast.get(src).original,
      actorCopyId: shared.get(src), targetAliasId: dst, targetFormId: cast.get(dst).original,
      targetCopyId: shared.get(dst), faceTarget })),
  })));

  if (story) assert.deepEqual(handoff.scenePlan, native.scenePlan);

  const timing = JSON.parse(fs.readFileSync(process.env.BOYHOUSE_DIALOGUE_TIMINGS, "utf8"));
  assert.equal(timing.language, "en");
  const durations = phases.map(phase => timing.topics[server.getDescFromId(phase.topic)]);
  assert.ok(durations.every(ms => Number.isSafeInteger(ms) && ms > 0));
  if (body) {
    const play = () => story ? server.playCampaignStoryHandoff(host.actor, handoff.sequence)
      : server.playCampaignScenePhases(host.actor, quest, scene);
    try {
      await require("./body-facing-network.cjs").exercise({server, sleep, players, shared, phases, scene, durations, play});
      if (story) assert.equal(await durableHandoff(), null);
    } finally {
      if (!story) server.set(host.actor, "questCommand", {quest, op:"stop"});
      server.set(host.actor, "private.boyhouse.questAdapters", []);
    }
    return;
  }
  const total = durations.reduce((a, b) => a + b);
  const epochs = players.map(p => p.replica.packetEpoch);
  function drain(i) {
    return players[i].bot.pollCustomPackets(epochs[i]).map(dump => JSON.parse(dump))
      .filter(packet => ["boyhouse.scenePhase", "boyhouse.sceneDialogue"].includes(packet.customPacketType));
  }
  for (let i = 0; i < players.length; ++i) assert.deepEqual(drain(i), []);
  const receipts = [[], []], timestamps = [[], []];
  const start = performance.now();
  const playback = story ? server.playCampaignStoryHandoff(host.actor, handoff.sequence)
    : server.playCampaignScenePhases(host.actor, quest, scene);
  let failure;
  playback.finished.catch(error => { failure = error; });
  const clock = () => Math.round(performance.now() - start);
  try {
    while (receipts.some(list => list.length < phases.length + 1)) {
      await sleep(25);
      if (failure) throw failure;
      assert.ok(clock() < total + 8000, "Timed phase or stop packet did not arrive");
      for (let i = 0; i < players.length; ++i) {
        assert.equal(server.getUserActor(players[i].user), players[i].actor);
        assert.equal(server.getPacketEpoch(players[i].user), epochs[i]);
        assert.equal(server.getGameplayBlocked(players[i].user), false);
        const packets = drain(i);
        if (i > 1) assert.deepEqual(packets, [], i === 2 ? "Cross-campaign leak" : "Legacy guest received scene data");
        else for (const packet of packets) { receipts[i].push(packet); timestamps[i].push(clock()); }
      }
    }
    assert.equal(await playback.finished, "completed");
    const runId = receipts[0][0].runId;
    assert.ok(Number.isSafeInteger(runId) && runId > 0);
    for (const [i, observed] of receipts.entries()) {
      const common = { customPacketType: "boyhouse.scenePhase", protocolVersion: 2, sceneId: scene, runId, packetEpoch: epochs[i] };
      const expected = phases.map((phase, j) => ({ ...common, op: "phase", sequence: j + 1, phaseIndex: j,
        actionIndex: phase.action, topicId: phase.topic, slotMs: durations[j], speaker: shared.get(phase.speaker),
        looks: phase.looks.map(([, src, dst]) => ({ actor: shared.get(src), target: shared.get(dst), faceTarget: false })) }));
      expected.push({ ...common, op: "stop", sequence: phases.length + 1 });
      assert.deepEqual(observed, expected);
      let earliest = 0;
      for (const [j, time] of timestamps[i].entries()) {
        assert.ok(time >= earliest - 25, "Phase or stop preceded its authored English slot");
        earliest += durations[j] || 0;
      }
    }
    await sleep(150);
    for (let i = 0; i < players.length; ++i) assert.deepEqual(drain(i), [], "Unexpected trailing scene packet");
    if (story) {
      assert.equal(await durableHandoff(), null);
      assert.deepEqual(server.get(host.actor, journal).story.schedule, saved.story.schedule);
      for (const p of [guest, outsider, legacy])
        assert.equal(server.get(p.actor, journal).story.schedule.revision, 0);
    } else assert.deepEqual(server.get(host.actor, journal), saved, "Presentation modified the running quest");
    fs.writeSync(1, JSON.stringify({ kind: story ? "story-phase-network" : "scene-phase-network", scene, quest, connections: players.length,
      hostPhaseCues: phases.length, guestPhaseCues: phases.length, stops: 2, phaseZeroLooks: phases[0].looks.length,
      outsiderPackets: 0, legacyGuestPackets: 0, durations, hostElapsedMs: timestamps[0], guestElapsedMs: timestamps[1] }) + "\n");
  } finally {
    playback.cancel();
    if (!story) server.set(host.actor, "questCommand", { quest, op: "stop" });
    server.set(host.actor, "private.boyhouse.questAdapters", []);
  }
}

module.exports = { selectFixture, run };
