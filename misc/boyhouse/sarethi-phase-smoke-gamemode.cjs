"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

// Independent expectations from winning Skyrim.esm SCEN e4d76 and its two
// placed ACHRs. INAM identifies an action, while SNAM identifies its phase.
const fixture = {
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

async function run({ server, sleep, login, acknowledge, command, finishCreation, scope }) {
  const { quest, scene, cell, phases } = fixture;
  const cast = new Map(fixture.roles.map(role => [role.alias, role]));
  const players = [];
  for (const [i, name] of ["sarethi-owner", "sarethi-visitor", "sarethi-outsider", "sarethi-legacy"].entries()) {
    // The fourth player still has normal projection/party capabilities.
    const p = await login(6200 + i, name, i === 3 ? undefined : 2);
    await acknowledge(p);
    await finishCreation(p);
    assert.equal(server.getActorCellOrWorld(p.actor), cell);
    players.push(p);
  }
  const [host, guest, outsider, legacy] = players;
  for (const p of [host, outsider]) {
    server.set(p.actor, "campaignReferences", { instanceArea: "fixture",
      references: fixture.roles.map(role => role.original), encounterLevel: 5 });
    await command(p, { action: "enter", area: "fixture" });
    await acknowledge(p);
    assert.equal(scope(p), `campaign:${p.actor}:fixture`);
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

  const key = server.getDescFromId(quest);
  const journal = "private.boyhouse.questJournal";
  server.set(host.actor, "private.boyhouse.questAdapters", [key]);
  server.set(host.actor, "questCommand", { quest, op: "start" });
  const ledger = server.get(host.actor, journal);
  if (!ledger.vm || !Object.keys(ledger.vm).length)
    ledger.vm = { schemaVersion: 6, scripts: {}, arrays: {}, globals: {}, continuations: {}, aliases: {} };
  assert.equal(ledger.vm.schemaVersion, 6);
  for (const role of fixture.roles) ledger.vm.aliases[key + "/alias:" + role.alias] = server.getDescFromId(role.original);
  server.set(host.actor, journal, ledger);
  const saved = server.get(host.actor, journal);

  const native = server.getCampaignSceneDialoguePlanV2(host.actor, quest, scene);
  assert.equal(native.blocker, null);
  assert.equal(native.scenePlan.version, 2);
  assert.equal(native.scenePlan.questId, quest);
  assert.equal(native.scenePlan.sceneId, scene);
  assert.deepEqual(native.scenePlan.lines, phases.map((phase, i) => ({
    index: phase.action, phase: i, speakerAliasId: phase.speaker, speakerFormId: cast.get(phase.speaker).original,
    speakerCopyId: shared.get(phase.speaker), topicId: phase.topic,
    looks: phase.looks.map(([index, src, dst]) => ({ index, actorAliasId: src, actorFormId: cast.get(src).original,
      actorCopyId: shared.get(src), targetAliasId: dst, targetFormId: cast.get(dst).original,
      targetCopyId: shared.get(dst), faceTarget: false })),
  })));

  const timing = JSON.parse(fs.readFileSync(process.env.BOYHOUSE_DIALOGUE_TIMINGS, "utf8"));
  assert.equal(timing.language, "en");
  const durations = phases.map(phase => timing.topics[server.getDescFromId(phase.topic)]);
  assert.ok(durations.every(ms => Number.isSafeInteger(ms) && ms > 0));
  const total = durations.reduce((a, b) => a + b);
  const epochs = players.map(p => p.replica.packetEpoch);
  function drain(i) {
    return players[i].bot.pollCustomPackets(epochs[i]).map(dump => JSON.parse(dump))
      .filter(packet => ["boyhouse.scenePhase", "boyhouse.sceneDialogue"].includes(packet.customPacketType));
  }
  for (let i = 0; i < players.length; ++i) assert.deepEqual(drain(i), []);
  const receipts = [[], []], timestamps = [[], []];
  const start = performance.now();
  const playback = server.playCampaignScenePhases(host.actor, quest, scene);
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
    assert.deepEqual(server.get(host.actor, journal), saved, "Presentation modified the running quest");
    fs.writeSync(1, JSON.stringify({ kind: "scene-phase-network", scene, quest, connections: players.length,
      hostPhaseCues: phases.length, guestPhaseCues: phases.length, stops: 2, phaseZeroLooks: phases[0].looks.length,
      outsiderPackets: 0, legacyGuestPackets: 0, durations, hostElapsedMs: timestamps[0], guestElapsedMs: timestamps[1] }) + "\n");
  } finally {
    playback.cancel();
    server.set(host.actor, "questCommand", { quest, op: "stop" });
    server.set(host.actor, "private.boyhouse.questAdapters", []);
  }
}

module.exports = { fixture, run };
