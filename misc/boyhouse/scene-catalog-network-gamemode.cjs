"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { verifyDirectedPlan } = require("./scene-replay-directed.cjs");
const { sceneCellKey } = require("./scene-replay-location.cjs");

const cueType = "boyhouse.sceneDialogue";
const { heading } = require("./body-facing-network.cjs");
const journal = "private.boyhouse.questJournal";
const framed = player => player.bot.pollCustomPackets(player.replica.packetEpoch)
  .map(dump => JSON.parse(dump)).filter(packet => packet.customPacketType === cueType || packet.customPacketType === "boyhouse.scenePhase");

module.exports = async ({ server, sleep, login, acknowledge, command, finishCreation, scope }) => {
  const file = process.env.BOYHOUSE_SCENE_GROUP;
  assert.ok(file && path.isAbsolute(file), "Expected an absolute BOYHOUSE_SCENE_GROUP file");
  const group = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(group.scenes?.length && Number.isInteger(group.worldOrCellId));
  assert.ok(group.center?.length === 3 && group.center.every(Number.isFinite));
  const timing = group.directed ? JSON.parse(fs.readFileSync(process.env.BOYHOUSE_DIALOGUE_TIMINGS, "utf8")) : undefined;
  if (timing) assert.equal(timing.language, "en");
  const roles = group.scenes.flatMap(row => row.actors);
  assert.ok(roles.length && roles.every(role => role.worldOrCellId === group.worldOrCellId));
  assert.ok(roles.every(role => sceneCellKey(role) === group.cellKey),
    "Network fixture mixes original placement cells");
  assert.equal(sceneCellKey({ ...roles[0], pos: group.center }), group.cellKey,
    "Network fixture center lies outside the speakers' original cell");
  assert.equal(new Set(group.scenes.map(s => s.sceneId)).size, group.scenes.length);
  const originals = [...new Set(roles.map(role => role.originalId))];
  const players = [];
  const names = ["scene-owner", "scene-guest", "other-owner"];
  if (group.bodyFacing) names.push("v2-guest");
  for (const [i, name] of names.entries()) {
    const player = await login(5100 + i, name, group.directed ? 2 : undefined, group.bodyFacing && i !== 3 ? 1 : undefined);
    await acknowledge(player);
    await finishCreation(player);
    assert.equal(server.getActorCellOrWorld(player.actor), group.worldOrCellId,
      "Configure the smoke spawn inside the original world or cell");
    players.push(player);
  }
  const [host, guest, outsider, legacy] = players;
  async function enter(player, owner) {
    const beforeEpoch = player.replica.packetEpoch;
    player.bot.pollCustomPackets(beforeEpoch);
    const expected = `campaign:${owner.actor}:fixture`;
    const message = { action: "enter", area: "fixture" };
    if (owner !== player) message.owner = owner.actor;
    await command(player, message);
    const replies = player.bot.pollCustomPackets(beforeEpoch).map(dump => JSON.parse(dump))
      .filter(packet => packet.customPacketType === "boyhouse.instance");
    try {
      assert.equal(scope(player), expected, "Server did not enter the requested campaign");
      await acknowledge(player);
    } catch (error) {
      const unframed = player.bot.pollCustomPackets().map(dump => JSON.parse(dump))
        .filter(packet => packet.customPacketType === "boyhouse.instance");
      const actualEpoch = server.getPacketEpoch(player.user);
      throw Error("Scene fixture entry failed: " + JSON.stringify({
        actor: player.actor, owner: owner.actor, expected, actual: scope(player),
        worldOrCell: server.getActorCellOrWorld(player.actor), pos: server.getActorPos(player.actor),
        expectedWorldOrCell: group.worldOrCellId, center: group.center,
        previousEpoch: beforeEpoch, actualEpoch,
        assignedActor: server.getUserActor(player.user), actorDisabled: server.get(player.actor, "isDisabled"),
        blocked: server.getGameplayBlocked(player.user), replies: [...replies, ...unframed],
        error: error.message
      }), { cause: error });
    }
  }
  for (const p of [host, outsider]) {
    server.set(p.actor, "campaignReferences", { instanceArea: "fixture", references: originals, encounterLevel: 5 });
    await enter(p, p);
  }
  for (const visitor of legacy ? [guest, legacy] : [guest]) {
    await command(host, {action:"invite", target:visitor.actor});
    await command(visitor, {action:"accept", leader:host.actor});
    await enter(visitor, host);
  }
  assert.equal(scope(guest), scope(host));
  assert.notEqual(scope(host), scope(outsider));

  function speakers(player, owner) {
    const manifest = server.get(player.actor, "campaignReferences");
    assert.equal(manifest.campaignOwner, owner.actor);
    const copies = new Map(manifest.references.map(r => [r.original, r]));
    for (const role of roles) {
      const ref = copies.get(role.originalId);
      assert.ok(ref?.kind === "actor" && !ref.disabled && !ref.deleted && ref.copy >= 0xff000000);
      assert.equal(ref.baseId, role.baseId);
      assert.equal(server.getActorCellOrWorld(ref.copy), group.worldOrCellId);
      assert.deepEqual(server.getActorPos(ref.copy), role.pos, "Private NPC left its original placement");
    }
    return copies;
  }
  const shared = speakers(host, host);
  const visiting = speakers(guest, host);
  if (legacy) assert.deepEqual(speakers(legacy, host), visiting);
  const privateCopies = speakers(outsider, outsider);
  for (const original of originals) {
    assert.equal(visiting.get(original).copy, shared.get(original).copy);
    assert.notEqual(privateCopies.get(original).copy, shared.get(original).copy);
  }
  // pollCustomPackets must start capturing framed traffic before the first send.
  for (const player of players) assert.deepEqual(framed(player), []);
  const epochs = players.map(p => p.replica.packetEpoch);
  const scenes = [];
  let cues = 0, stops = 0, looks = 0, previousRunId = 0;
  for (const row of group.scenes) {
    assert.ok(row.lines.length);
    const key = server.getDescFromId(row.questId);
    server.set(host.actor, "private.boyhouse.questAdapters", [key]);
    server.set(host.actor, "questCommand", { quest: row.questId, op: "start" });
    let run;
    try {
      const ledger = server.get(host.actor, journal);
      // Restore this quest's known roles in the existing VM, preserving earlier quests.
      if (!ledger.vm || !Object.keys(ledger.vm).length)
        ledger.vm = { schemaVersion: 6, scripts: {}, arrays: {}, globals: {}, continuations: {}, aliases: {} };
      assert.equal(ledger.vm.schemaVersion, 6);
      for (const role of row.actors)
        ledger.vm.aliases[key + "/alias:" + role.aliasId] = server.getDescFromId(role.originalId);
      server.set(host.actor, journal, ledger);
      let expected;
      if (group.directed) {
        const planned = server.getCampaignSceneDialoguePlanV2(host.actor, row.questId, row.sceneId);
        assert.equal(planned.blocker, null);
        const phases = verifyDirectedPlan(server, host.actor, row, shared, planned.scenePlan);
        expected = phases.map(line => {
          const slotMs = timing.topics[server.getDescFromId(line.topicId)];
          assert.ok(Number.isSafeInteger(slotMs) && slotMs >= 1 && slotMs <= 0x7fffffff);
          return { op: "phase", phaseIndex: line.phase, actionIndex: line.index, topicId: line.topicId,
            speaker: line.speakerCopyId, slotMs, looks: line.looks.map(look => {
              if (look.faceTarget) {
                assert.equal(group.bodyFacing, true);
                return {...heading(server, look.actorCopyId, look.targetCopyId), faceTarget:true};
              }
              return {actor:look.actorCopyId, target:look.targetCopyId, faceTarget:false};
            }) };
        });
        run = server.beginCampaignScenePhases(host.actor, row.questId, row.sceneId);
      } else {
        expected = [...row.lines].sort((a, b) => a.phase - b.phase).map(line => {
          const role = row.actors.find(r => r.aliasId === line.aliasId);
          assert.ok(role && line.type === 0 && line.phase === line.endPhase);
          return { actionIndex: line.index, speaker: shared.get(role.originalId).copy, topicId: line.topicId };
        });
        run = server.beginCampaignSceneDialogue(host.actor, row.questId, row.sceneId);
      }

      for (const line of expected) {
        assert.equal(run.nextActionIndex, line.actionIndex);
        assert.equal(run.nextTopicId, line.topicId);
        assert.equal(run.advance(line.actionIndex, line.slotMs), 2);
      }
      assert.equal(run.nextActionIndex, null);
      if (group.directed) run.cancel();
      const count = expected.length + (group.directed ? 1 : 0);
      const received = [[], []];
      for (let poll = 0; poll < 200 && received.some(list => list.length < count); ++poll) {
        await sleep(25);
        for (const [i, player] of [host, guest].entries()) received[i].push(...framed(player));
        assert.deepEqual(framed(outsider), [], "Scene packet leaked into the other campaign");
        if (legacy) assert.deepEqual(framed(legacy), [], "Body scene leaked to a v2 guest");
      }
      const runId = received[0][0]?.runId;
      if (group.directed) {
        assert.ok(Number.isSafeInteger(runId) && runId > previousRunId, "Scene run ID was reused");
        previousRunId = runId;
      }
      for (const [i, observed] of received.entries()) {
        const prefix = group.directed
          ? {customPacketType:"boyhouse.scenePhase", protocolVersion:group.bodyFacing ? 3 : 2, runId}
          : {customPacketType:cueType, protocolVersion:1};
        const envelope = { ...prefix, packetEpoch:epochs[i], sceneId:row.sceneId };
        const packets = expected.map((line, j) => ({ ...envelope, sequence:cues + stops + j + 1, ...line }));
        if (group.directed) packets.push({ ...envelope, sequence:cues + stops + count, op:"stop" });
        assert.deepEqual(observed, packets, `Unexpected packets for scene ${row.sceneId} on listener ${i}`);
      }
      cues += expected.length;
      const scene = {sceneId:row.sceneId, questId:row.questId, lines:expected.length};
      if (group.directed) {
        ++stops;
        scene.looks = expected.reduce((sum, line) => sum + line.looks.length, 0);
        looks += scene.looks;
        if (group.bodyFacing) scene.turns = expected.reduce(
          (sum, line) => sum + line.looks.filter(look => look.faceTarget).length, 0);
      }
      scenes.push(scene);
    } finally {
      run?.cancel();
      server.set(host.actor, "questCommand", { quest: row.questId, op: "stop" });
    }
  }
  server.set(host.actor, "private.boyhouse.questAdapters", []);
  await sleep(100);
  for (const [i, player] of players.entries()) {
    assert.equal(server.getUserActor(player.user), player.actor);
    assert.equal(server.getPacketEpoch(player.user), epochs[i]);
    assert.equal(server.getGameplayBlocked(player.user), false);
    assert.deepEqual(framed(player), [], "Unexpected trailing scene cues");
  }
  const turns = scenes.reduce((sum, scene) => sum + (scene.turns ?? 0), 0);
  fs.writeSync(1, JSON.stringify({ kind: "scene-network-group", scenes, hostCues: cues,
    ...(legacy ? {hostTurns:turns, guestTurns:turns, v2GuestCues:0} : {}),
    guestCues: cues, outsideCues: 0, ...(group.directed ? {hostStops:stops, guestStops:stops, hostLooks:looks, guestLooks:looks} : {}) }) + "\n");
};
