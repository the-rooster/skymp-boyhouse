"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sceneCellKey } = require("./scene-replay-location.cjs");

const cueType = "boyhouse.sceneDialogue";
const journal = "private.boyhouse.questJournal";
const framed = player => player.bot.pollCustomPackets(player.replica.packetEpoch)
  .map(dump => JSON.parse(dump)).filter(packet => packet.customPacketType === cueType);

module.exports = async ({ server, sleep, login, acknowledge, command, finishCreation, scope }) => {
  const file = process.env.BOYHOUSE_SCENE_GROUP;
  assert.ok(file && path.isAbsolute(file), "Expected an absolute BOYHOUSE_SCENE_GROUP file");
  const group = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(group.scenes?.length && Number.isInteger(group.worldOrCellId));
  assert.ok(group.center?.length === 3 && group.center.every(Number.isFinite));
  const roles = group.scenes.flatMap(row => row.actors);
  assert.ok(roles.length && roles.every(role => role.worldOrCellId === group.worldOrCellId));
  assert.ok(roles.every(role => sceneCellKey(role) === group.cellKey),
    "Network fixture mixes original placement cells");
  assert.equal(sceneCellKey({ ...roles[0], pos: group.center }), group.cellKey,
    "Network fixture center lies outside the speakers' original cell");
  assert.equal(new Set(group.scenes.map(s => s.sceneId)).size, group.scenes.length);
  const originals = [...new Set(roles.map(role => role.originalId))];
  const players = [];
  for (const [i, name] of ["scene-owner", "scene-guest", "other-owner"].entries()) {
    const player = await login(5100 + i, name);
    await acknowledge(player);
    await finishCreation(player);
    assert.equal(server.getActorCellOrWorld(player.actor), group.worldOrCellId,
      "Configure the smoke spawn inside the original world or cell");
    players.push(player);
  }
  const [host, guest, outsider] = players;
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
  await command(host, { action: "invite", target: guest.actor });
  await command(guest, { action: "accept", leader: host.actor });
  await enter(guest, host);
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
  const privateCopies = speakers(outsider, outsider);
  for (const original of originals) {
    assert.equal(visiting.get(original).copy, shared.get(original).copy);
    assert.notEqual(privateCopies.get(original).copy, shared.get(original).copy);
  }
  // pollCustomPackets must start capturing framed traffic before the first send.
  for (const player of players) assert.deepEqual(framed(player), []);
  const epochs = players.map(p => p.replica.packetEpoch);
  const scenes = [];
  let cues = 0;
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
      run = server.beginCampaignSceneDialogue(host.actor, row.questId, row.sceneId);
      const expected = [...row.lines].sort((a, b) => a.phase - b.phase).map(line => {
        const role = row.actors.find(r => r.aliasId === line.aliasId);
        assert.ok(role && line.type === 0 && line.phase === line.endPhase);
        assert.equal(run.nextActionIndex, line.index);
        assert.equal(run.nextTopicId, line.topicId);
        assert.equal(run.advance(line.index), 2);
        return { actionIndex: line.index, speaker: shared.get(role.originalId).copy, topicId: line.topicId };
      });
      assert.equal(run.nextActionIndex, null);
      const received = [[], []];
      for (let poll = 0; poll < 200 && received.some(list => list.length < expected.length); ++poll) {
        await sleep(25);
        for (const [i, player] of [host, guest].entries()) received[i].push(...framed(player));
        assert.deepEqual(framed(outsider), [], "Scene line leaked into the other campaign");
      }
      for (const [i, observed] of received.entries()) {
        assert.equal(observed.length, expected.length, `Missing or extra cues for scene ${row.sceneId}`);
        for (const [j, cue] of observed.entries())
          assert.deepEqual(cue, { customPacketType: cueType, protocolVersion: 1, packetEpoch: epochs[i],
            sceneId: row.sceneId, sequence: cues + j + 1, ...expected[j] });
      }
      cues += expected.length;
      scenes.push({ sceneId: row.sceneId, questId: row.questId, lines: expected.length });
    } finally {
      run?.cancel();
      server.set(host.actor, "questCommand", { quest: row.questId, op: "stop" });
    }
  }
  server.set(host.actor, "private.boyhouse.questAdapters", []);
  await sleep(100);
  for (const [i, player] of players.entries()) {
    assert.equal(server.getPacketEpoch(player.user), epochs[i]);
    assert.deepEqual(framed(player), [], "Unexpected trailing scene cues");
  }
  fs.writeSync(1, JSON.stringify({ kind: "scene-network-group", scenes, hostCues: cues,
    guestCues: cues, outsideCues: 0 }) + "\n");
};
