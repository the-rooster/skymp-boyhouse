"use strict";
const assert = require("node:assert/strict");

// Sleeping Giant Inn's original reciprocal XTEL doors. MQ106 stage 50 changes
// Delphine's original OnLoad behaviour in this inn.
const inn = {
  exterior: 0x3c, outsideDoor: 0x13424, insideDoor: 0x13419,
  outsideStart: [23259.771484375, -44476.1640625, -8.254834175109863],
  area: { id: "sleeping-giant", worldOrCell: 0x133c6, center: [-250.34255981445312, -360.3992919921875, 0],
    radius: 96, encounterLevel: 5, automaticInterior: {quest: 0x32926, stage: 50} },
};

async function run({server, sleep, login, acknowledge, prepared, finishCreation, command, scope}) {
  const users = [];
  for (const [i, role] of ["owner", "guest", "outside"].entries()) {
    const p = await login(41001 + i, "door-" + role);
    await acknowledge(p); await finishCreation(p); users.push(p);
  }
  let [owner, guest, outside] = users;
  const area = inn.area.worldOrCell, phase = "campaign:" + owner.actor + ":" + inn.area.id;
  const rule = inn.area.automaticInterior;
  const crossing = (p, door) => p.bot.send({t:34, epoch:p.replica.packetEpoch,
    message:{t:6, data:{t:6, caster:0x14, target:door, isSecondActivation:false}}});
  const arrived = async (p, cell, key, gated) => {
    for (let i = 0; i < 100; ++i) {
      if (server.getUserActor(p.user) !== p.actor) throw Error("Door detached " + p.actor);
      if (server.getActorCellOrWorld(p.actor) === cell && scope(p) === key &&
          server.getGameplayBlocked(p.user) === gated) return;
      await sleep(30);
    }
    throw Error("Door failed to arrive " + JSON.stringify({ who:p.actor, cell, key, gated,
      actualCell:server.getActorCellOrWorld(p.actor), phase:scope(p), pos:server.getActorPos(p.actor), blocked:server.getGameplayBlocked(p.user) }));
  };
  const release = async (p, cell, key) => {
    const projection = await prepared(p);
    assert.equal(projection.instance, key);
    const self = p.replica.preparedBaseline().messages[1];
    assert.equal(self.refrId, p.actor);
    assert.equal(self.transform.worldOrCell, cell);
    assert.deepEqual(self.transform.pos, server.getActorPos(p.actor));
    await acknowledge(p);
  };
  const neighbors = p => server.get(p.actor, "actorNeighbors");
  const copy = () => server.get(owner.actor, "campaignReferences").references.find(r => r.original === inn.insideDoor).copy;
  // Model a historical MQ106 save through the trusted journal adapter.
  // Stage 200 is its authored shutdown stage. The routing test does not run
  // the quest's fragments or synthesize alias bindings for a running MQ106.
  server.set(owner.actor, "private.boyhouse.questAdapters", [server.getDescFromId(rule.quest)]);
  server.set(owner.actor, "questCommand", {quest:rule.quest, op:"setStage", index:rule.stage});
  server.set(owner.actor, "questCommand", {quest:rule.quest, op:"setStage", index:200});
  server.set(owner.actor, "questCommand", {quest:rule.quest, op:"stop"});
  assert.equal(server.hasPersonalCampaignStage(owner.actor, rule.quest, rule.stage), true);
  assert.equal(server.hasPersonalCampaignStage(guest.actor, rule.quest, rule.stage), false);
  const far = [...inn.outsideStart]; far[0] += 700;
  const positionOwner = pos => server.set(owner.actor, "locationalData", {...server.get(owner.actor, "locationalData"), pos});
  positionOwner(far);
  crossing(owner, inn.outsideDoor); await sleep(200);
  assert.equal(scope(owner), "");
  assert.equal(server.getUserActor(owner.user), owner.actor);
  assert.equal(server.getGameplayBlocked(owner.user), false);
  assert.equal(server.getActorCellOrWorld(owner.actor), inn.exterior);
  positionOwner(inn.outsideStart);
  await command(owner, {action:"invite", target:guest.actor});
  await command(guest, {action:"accept", leader:owner.actor});

  // A nonmember is already in the public destination while the owner enters.
  crossing(outside, inn.outsideDoor); await arrived(outside, area, "", false);
  outside.bot.watchActor(server.get(owner.actor, "idx"));
  guest.bot.watchActor(server.get(owner.actor, "idx"));
  crossing(owner, inn.outsideDoor); await arrived(owner, area, phase, true);
  assert.equal(neighbors(outside).includes(owner.actor), false);
  assert.deepEqual(outside.bot.pollActorTrace(), []);
  assert.deepEqual(guest.bot.pollActorTrace(), [false]);
  await release(owner, area, phase);
  crossing(guest, inn.outsideDoor); await arrived(guest, area, phase, true);
  await release(guest, area, phase);
  assert.ok(neighbors(guest).includes(owner.actor));
  assert.equal(neighbors(outside).includes(guest.actor), false);
  assert.deepEqual(outside.bot.pollActorTrace(), []);
  assert.equal(server.hasPersonalCampaignStage(guest.actor, rule.quest, rule.stage), false);

  crossing(guest, copy()); await arrived(guest, inn.exterior, "", true);
  await release(guest, inn.exterior, "");
  assert.equal(neighbors(owner).includes(guest.actor), false);
  crossing(guest, inn.outsideDoor); await arrived(guest, area, phase, true);
  await release(guest, area, phase);

  // Guest permission ends at disconnect. The unaltered guest sees public
  // history, while reconnecting the owner restores only their own saved phase.
  const prior = owner.actor;
  owner.bot.destroy();
  await arrived(guest, area, "", true); await release(guest, area, "");
  assert.ok(neighbors(outside).includes(guest.actor));
  owner = await login(41001, "door-owner-reconnect"); assert.equal(owner.actor, prior);
  await release(owner, area, phase); await arrived(owner, area, phase, false);
  assert.equal(neighbors(outside).includes(owner.actor), false);
  crossing(owner, copy()); await arrived(owner, inn.exterior, "", true);
  await release(owner, inn.exterior, "");
  assert.deepEqual(outside.bot.pollActorTrace(), []);
  require("node:fs").writeSync(1, JSON.stringify({kind:"automatic-interior-door", cell:area, quest:rule.quest, stage:rule.stage,
    ownerEntered:true, partyEntered:true, guestExited:true, guestRevoked:true, ownerReconnected:true,
    ownerExited:true, publicInteriorOwnerFrames:0}) + "\n");
}
module.exports = {inn, run};
