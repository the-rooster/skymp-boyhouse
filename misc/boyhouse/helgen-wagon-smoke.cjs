"use strict";

const assert = require("node:assert/strict");

// A disposable quest invokes the real ObjectReference.Enable/Disable native
// methods. Neither its stages nor its script are part of MQ101 or a live game.
module.exports = async function run({server, login, prepared, acknowledge, finishCreation, command, scope}, plan) {
  const originals = [plan.enableRoot, ...plan.enableChildren];
  assert.equal(new Set(originals).size, 6);
  const roles = plan.wagons.flatMap(w => [w.cart, w.horse]);
  const party = [];
  for (const [i, name] of ["owner", "guest", "outsider"].entries()) {
    const p = await login(61001 + i, "wagon-" + name);
    await acknowledge(p);
    await finishCreation(p);
    party.push(p);
  }
  const [host, guest, outsider] = party;
  for (const owner of [host, outsider, guest]) server.set(owner.actor, "campaignReferences", {
    instanceArea:"fixture", references:originals, encounterLevel:1,
  });

  function inspect(player, owner, disabled = true) {
    const manifest = player.replica.snapshot();
    assert.equal(manifest.actor, player.actor);
    assert.equal(manifest.campaignOwner, owner.actor);
    assert.equal(manifest.instance, "campaign:" + owner.actor + ":fixture");
    const rows = originals.map(original => {
      const refs = manifest.references.filter(ref => ref.original === original);
      assert.equal(refs.length, 1);
      const row = refs[0];
      assert.ok(row.copy >= 0xff000000 && row.copy <= 0xffffffff);
      assert.equal(row.deleted, false);
      assert.equal(row.disabled, disabled);
      assert.equal(server.get(row.copy, "isDisabled"), disabled);
      const expected = roles.find(r => r.original === original);
      if (expected) {
        assert.equal(row.baseId, expected.base);
        assert.equal(server.get(row.copy, "worldInstance"), manifest.instance);
        assert.equal(row.kind, plan.wagons.some(w => w.cart.original === original) ? "object" : "actor");
      } else assert.equal(row.kind, "actor"); // Tullius and Hadvar escort horses.
      return row;
    });
    assert.equal(new Set(rows.map(ref => ref.copy)).size, originals.length);
    return rows.map(row => row.copy);
  }

  await command(host, {action:"enter", area:"fixture"});
  await acknowledge(host);
  const hostCopies = inspect(host, host);

  await command(outsider, {action:"enter", area:"fixture", owner:host.actor});
  assert.equal(scope(outsider), "");
  assert.ok(outsider.replica.snapshot().references.every(ref => !hostCopies.includes(ref.copy)));
  await command(host, {action:"invite", target:guest.actor});
  await command(guest, {action:"accept", leader:host.actor});
  assert.equal(scope(guest), "");
  await command(guest, {action:"enter", owner:host.actor, area:"fixture"});
  await acknowledge(guest);
  assert.deepEqual(inspect(guest, host), hostCopies);

  await command(outsider, {action:"enter", area:"fixture"});
  await acknowledge(outsider);
  const outsiderCopies = inspect(outsider, outsider);
  assert.ok(outsiderCopies.every(id => !hostCopies.includes(id)));
  const outsiderEpoch = outsider.replica.packetEpoch;
  const quest = server.getIdFromDesc("800:BoyhouseWagonVisibilityProbe.esp");
  assert.equal(quest, 0x05000800);
  server.set(host.actor, "private.boyhouse.questAdapters", [server.getDescFromId(quest)]);
  function execute(stage) {
    server.set(host.actor, "questExecuteStage", {quest, stage});
    assert.equal(server.get(host.actor, "questJournal").quests[server.getDescFromId(quest)].stage, stage);
  }
  async function checkVisibility(stage, disabled) {
    const previous = [host, guest].map(p => p.replica.packetEpoch);
    execute(stage);
    for (const [i, p] of [host, guest].entries()) {
      assert.notEqual(server.getPacketEpoch(p.user), previous[i]);
      assert.equal(server.getGameplayBlocked(p.user), true);
      await prepared(p);
      const messages = p.replica.preparedBaseline().messages;
      const visible = new Set(messages.filter(m => m.refrId !== undefined).map(m => m.refrId));
      for (const id of hostCopies) assert.equal(visible.has(id), !disabled, "Unexpected baseline visibility for " + id);
      for (const id of outsiderCopies) assert.ok(!visible.has(id));
      await acknowledge(p);
      assert.deepEqual(inspect(p, host, disabled), hostCopies);
    }
    assert.equal(server.getPacketEpoch(outsider.user), outsiderEpoch);
    assert.equal(server.getGameplayBlocked(outsider.user), false);
    assert.deepEqual(inspect(outsider, outsider), outsiderCopies);
  }
  await checkVisibility(10, false);
  await checkVisibility(20, true);
  await checkVisibility(30, false);

  await command(host, {action:"kick", target:guest.actor});
  await acknowledge(guest);
  const guestCopies = inspect(guest, guest);
  assert.ok(guestCopies.every(id => !hostCopies.includes(id) && !outsiderCopies.includes(id)));
  assert.deepEqual(inspect(host, host, false), hostCopies);
  const guestEpoch = guest.replica.packetEpoch;
  execute(40);
  await acknowledge(host);
  assert.deepEqual(inspect(host, host), hostCopies);
  assert.equal(server.getPacketEpoch(guest.user), guestEpoch);
  assert.equal(server.getPacketEpoch(outsider.user), outsiderEpoch);
  assert.deepEqual(inspect(guest, guest), guestCopies);
  assert.deepEqual(inspect(outsider, outsider), outsiderCopies);
  require("node:fs").writeSync(1,
    "Unbound wagon: six private references toggled together through the quest VM, owner/guest projection barriers, independent outsider and revoked guest verified.\n");
};
