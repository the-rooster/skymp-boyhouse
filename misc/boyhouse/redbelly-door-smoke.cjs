"use strict";
const assert = require("node:assert/strict");

// Vanilla Skyrim.esm places 303 REFRs and six ACHRs inside this one area.
// Stage 20 is earned from Filnjar before anyone approaches the outside door.
const mine = {
  id: "redbelly-mine", worldOrCell: 0x1382e, center: [500, 0, -150], radius: 2400,
  encounterLevel: 5, automaticInterior: {quest: 0xe49e7, stage: 20},
};
const exterior = 0x3c;
const outsideDoor = 0x60c5f, insideDoor = 0x17525;
const outsidePos = [160122.5625, -60755.109375, 7587.505859375];
const insidePos = [2178.6982421875, -304.35760498046875, 486.15350341796875];
const insideLanding = [1521.3955078125, -340.5740966796875, 217.80494689941406];
const outsideLanding = [160720.890625, -60713.30859375, 7526.70458984375];

async function enterMine({server, sleep, players, command, prepared, acknowledge}) {
  const [owner, guest, outsider] = players;
  const house = 79958, houseExit = 0x174f5, houseEntry = 0x177dc;
  const streetLanding = [161923.09375, -61445.3828125, 7489.8798828125];
  const houseLanding = [1282.48291015625, -336.2005310058594, 240];
  const walker = process.env.BOYHOUSE_REDBELLY_WALK &&
    require("./redbelly-walk-smoke.cjs").createWalker(server, sleep, process.env.BOYHOUSE_REDBELLY_WALK, acknowledge);
  const phase = "campaign:" + owner.actor + ":" + mine.id;
  const scope = p => server.get(p.actor, "worldInstance");
  const neighbors = p => server.get(p.actor, "actorNeighbors");
  const cross = (p, target) => p.bot.send({ t:34, epoch:p.replica.packetEpoch,
    message:{t:6, data:{caster:0x14, target, isSecondActivation:false}} });
  const near = (a, b) => a.length === 3 && a.every((v,i) => Math.abs(v-b[i]) < 1);
  const move = (p, world, pos) => server.set(p.actor, "locationalData", {
    ...server.get(p.actor, "locationalData"), cellOrWorldDesc: server.getDescFromId(world), pos,
  });

  async function arrive(p, world, key, landing, gated) {
    const limit = Date.now() + 15000;
    while (server.getActorCellOrWorld(p.actor) !== world || scope(p) !== key ||
           server.getGameplayBlocked(p.user) !== gated) {
      assert.equal(server.getUserActor(p.user), p.actor, "Door detached its traveler");
      assert.ok(Date.now() < limit, "Door arrival " + JSON.stringify({
        world, key, gated, actualWorld:server.getActorCellOrWorld(p.actor),
        actualPhase:scope(p), actualGate:server.getGameplayBlocked(p.user),
      }));
      await sleep(25);
    }
    assert.ok(near(server.getActorPos(p.actor), landing), "Expected original XTEL landing");
    if (!gated) return;
    const view = await prepared(p);
    assert.equal(view.instance, key);
    const self = p.replica.preparedBaseline().messages[1];
    assert.equal(self.transform.worldOrCell, world);
    assert.ok(near(self.transform.pos, landing));
    await acknowledge(p);
    return view;
  }

  if (walker) await walker.walk(players, house, "house-out");
  for (const p of [guest, owner, outsider]) {
    if (!walker) move(p, exterior, outsidePos);
    if (scope(p)) {
      await command(p, {action:"exit"});
      await acknowledge(p);
    } else if (server.getGameplayBlocked(p.user)) {
      await acknowledge(p);
    }
    assert.equal(scope(p), "");
    if (walker) {
      // This original house door carries XLOC. Transport uses the normal public
      // activation path. Lock, key and ownership decisions are outside this test.
      cross(p, houseExit);
      await arrive(p, exterior, "", streetLanding, false);
    }
  }
  if (walker) await walker.walk(players, exterior, "street-out");
  const hasStage = p => server.hasPersonalCampaignStage(p.actor, mine.automaticInterior.quest, 20);
  assert.ok(hasStage(owner));
  assert.equal(hasStage(guest), false);
  assert.equal(hasStage(outsider), false);
  assert.ok(neighbors(outsider).includes(owner.actor));
  outsider.bot.watchActor(server.get(owner.actor, "idx"));
  cross(owner, outsideDoor);
  const hostView = await arrive(owner, mine.worldOrCell, phase, insideLanding, true);
  assert.equal(hostView.campaignOwner, owner.actor);
  assert.equal(hostView.references.length, 309);
  assert.deepEqual(hostView.references.filter(r => r.kind === "actor").map(r => r.original).sort((a,b) => a-b),
    [0xd53ff, 0xd5400, 0xd5401, 0xd5402, 0xd5403, 0xd5404]);
  const returnDoor = hostView.references.find(r => r.original === insideDoor)?.copy;
  assert.ok(returnDoor, "Expected original mine exit in the private projection");
  assert.deepEqual(outsider.bot.pollActorTrace(), [false], "The owner should disappear from shared space");

  cross(outsider, outsideDoor);
  await arrive(outsider, mine.worldOrCell, "", insideLanding, false);
  assert.equal(neighbors(outsider).includes(owner.actor), false);
  assert.deepEqual(outsider.replica.snapshot().references, []);
  cross(guest, outsideDoor);
  const guestView = await arrive(guest, mine.worldOrCell, phase, insideLanding, true);
  assert.equal(guestView.campaignOwner, owner.actor);
  assert.equal(guestView.identity, hostView.identity);
  assert.deepEqual(guestView.references, hostView.references);
  assert.ok(neighbors(guest).includes(owner.actor));
  assert.equal(neighbors(outsider).includes(guest.actor), false);
  assert.deepEqual(outsider.bot.pollActorTrace(), []);

  return {
    walking: Boolean(walker),
    async walkToSpider(pos, index) {
      if (walker) return walker.walk([owner, guest], mine.worldOrCell, "mine", index);
      for (const p of [owner, guest]) {
        assert.equal(scope(p), phase);
        assert.equal(server.getActorCellOrWorld(p.actor), mine.worldOrCell);
        // Both bots stay in the same existing cell/phase for all six kills.
        server.set(p.actor, "locationalData", {...server.get(p.actor, "locationalData"), pos});
      }
    },
    async leave() {
      assert.deepEqual(outsider.bot.pollActorTrace(), [], "Public mine received private owner frames");
      if (walker) await walker.walk([owner, guest], mine.worldOrCell, "mine", 6);
      for (const p of [guest, owner]) {
        if (!walker) move(p, mine.worldOrCell, insidePos);
        cross(p, returnDoor);
        await arrive(p, exterior, "", outsideLanding, true);
      }
      assert.equal(server.getActorCellOrWorld(outsider.actor), mine.worldOrCell);
      assert.equal(scope(outsider), "");
      assert.equal(hasStage(guest), false);
      assert.equal(hasStage(outsider), false);
      if (walker) {
        await walker.walk([owner, guest], exterior, "street-back");
        for (const p of [owner, guest]) {
          cross(p, houseEntry);
          await arrive(p, house, "", houseLanding, false);
        }
        await walker.walk([owner, guest], house, "house-back");
      }
      require("node:fs").writeSync(1, JSON.stringify({kind:"redbelly-original-doors",
        originalReferences:hostView.references.length, outsideDoor, insideDoor, partyEntered:true,
        outsiderPublic:true, partyExited:true, walking:walker ? "headless original navmesh" : "fixture positioning",
        ...(walker ? {acceptedMovementPackets:walker.count(), houseExit, houseEntry, renderedPhysics:false} : {})}) + "\n");
    },
  };
}
module.exports = {mine, enterMine};
