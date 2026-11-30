"use strict";
const assert = require("node:assert/strict");
const { PartyInstances } = require("../../skymp5-server/ts/campaign/partyInstances.js");

module.exports = function runGuestPickup(server) {
  const pos = [-811.7686157226562, -1229.807373046875, -181.41412353515625];
  const original = 0x457aa, base = 0x457ab, quest = 0x443f4, cell = 0x2f83d;
  const key = "443f4:Skyrim.esm", journal = "private.boyhouse.questJournal";
  const players = [0xff006980, 0xff006981, 0xff006982].map((actor, i) => {
    const bot = server.createBot(true);
    server.tick();
    const user = bot.getUserId();
    server.createActor(actor, pos, 0, cell, 42 + i);
    server.setUserActor(user, actor);
    server.setGameplayBlocked(user, true);
    server.beginPacketEpoch(user);
    server.setGameplayBlocked(user, false);
    return { actor, bot, user };
  });
  const [host, guest, outsider] = players;
  const authority = new PartyInstances({
    exists: id => players.some(p => p.actor === id && server.isConnected(p.user)),
    getInstance: id => server.get(id, "worldInstance"),
    setInstance: (id, phase) => server.set(id, "worldInstance", phase),
    isInside: (id, area) => server.getActorCellOrWorld(id) === area.worldOrCell &&
      Math.hypot(...server.getActorPos(id).map((v, i) => v - area.center[i])) <= area.radius,
    isReady: id => !server.getGameplayBlocked(server.getUserByActor(id)),
    prepareInstance: (actor, area) => server.set(actor, "campaignReferences", {
      instanceArea: area.id, references: [original], encounterLevel: 1,
    }),
    disable: id => server.setEnabled(id, false),
  }, [{ id: "highgate", center: pos, radius: 1000, worldOrCell: cell, encounterLevel: 1 }]);
  authority.enter(host.actor, host.actor, "highgate");
  authority.invite(host.actor, guest.actor);
  authority.accept(guest.actor, host.actor);
  authority.enter(guest.actor, host.actor, "highgate");
  // This fixture resumes a running campaign. Its saved Scroll alias is the
  // winning QUST ALFR validated independently in the native regression.
  server.set(host.actor, "private.boyhouse.questAdapters", [key]);
  server.set(host.actor, "questCommand", { quest, op: "start" });
  const saved = server.get(host.actor, journal);
  saved.vm.aliases[key + "/alias:8"] = "457aa:Skyrim.esm";
  server.set(host.actor, journal, saved);
  const copyKey = server.get(host.actor, "private.boyhouse.referenceAllocations").copies["457aa:Skyrim.esm"];
  const copy = 0xff000000 + parseInt(copyKey, 16);
  const count = id => (server.get(id, "inventory").entries || [])
    .filter(e => e.baseId === base).reduce((sum, e) => sum + e.count, 0);
  let observed;
  server.setCampaignVisibilityCallbacks(
    (owner, users) => {
      assert.equal(owner, host.actor);
      assert.deepEqual(new Set(users), new Set([host.user, guest.user]));
      for (const user of users) server.beginPacketEpoch(user);
      return true;
    },
    (owner, users, synchronized) => {
      observed = synchronized;
      return true;
    },
    (actor, owner) => authority.captureGuestPickup(actor, owner)
  );
  const send = (player, epoch) => {
    player.bot.send({ t: 34, epoch, message: {
      t: 6, data: { caster: 0x14, target: copy, isSecondActivation: false }
    } });
    server.tick();
  };
  send(outsider, server.getPacketEpoch(outsider.user));
  assert.equal(count(host.actor), 0);
  authority.kick(host.actor, guest.actor);
  send(guest, server.getPacketEpoch(guest.user));
  assert.equal(count(host.actor), 0);
  authority.invite(host.actor, guest.actor);
  authority.accept(guest.actor, host.actor);
  authority.enter(guest.actor, host.actor, "highgate");
  const before = players.map(p => ({ inventory: server.get(p.actor, "inventory"), journal: server.get(p.actor, journal) }));
  const guestEpoch = server.getPacketEpoch(guest.user);
  send(guest, guestEpoch);
  assert.equal(observed, true);
  const result = server.get(host.actor, "questJournal").quests[key];
  assert.deepEqual(result.stages, [90]);
  assert.equal(result.objectives["20"].completed, true);
  assert.equal(result.objectives["90"].displayed, true);
  assert.equal(count(host.actor), 1);
  send(guest, guestEpoch);
  server.setGameplayBlocked(guest.user, false);
  send(guest, server.getPacketEpoch(guest.user));
  assert.equal(count(host.actor), 1);
  for (const p of [guest, outsider]) {
    const index = players.indexOf(p);
    assert.deepEqual(server.get(p.actor, "inventory"), before[index].inventory);
    assert.deepEqual(server.get(p.actor, journal), before[index].journal);
  }
  console.log("Accepted High Gate party guest advanced the host to stage 90 with one scroll");
};
