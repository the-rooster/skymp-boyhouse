"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { performance } = require("node:perf_hooks");

const quest = "e49e7:Skyrim.esm";
const manager = "2e11b:Skyrim.esm/dialogueshorsstonequestscript";
const original = 0xd53ff;
const profile = 48000;

module.exports = async function run({server, sleep, login, acknowledge, command, finishCreation, scope, pairs}) {
  assert.ok(pairs === 8 || pairs === 16);
  const players = await Promise.all(Array.from({length: pairs * 2}, (_, i) => login(profile + i, "mine-" + i)));
  await Promise.all(players.map(acknowledge));
  await Promise.all(players.map(finishCreation));
  const parties = Array.from({length: pairs}, (_, i) => ({owner: players[i * 2], guest: players[i * 2 + 1]}));
  const active = parties.slice(0, -1);
  const control = parties.at(-1);
  const journal = p => server.get(p.actor, "private.boyhouse.questJournal");
  const counter = p => {
    const values = journal(p).vm?.scripts?.[manager]?.values ?? {};
    const record = Object.entries(values).find(([name]) =>
      name.split("/").at(-1).toLowerCase() === "::pssdspidersdead_var");
    if (!record) return 0; // The original manager may initialize lazily on its first event.
    assert.equal(record[1].type, 3);
    return record[1].value;
  };
  const copy = owner => server.get(owner.actor, "campaignReferences").references.find(r => r.original === original).copy;
  const healthy = group => !server.get(group.target, "isDead") && server.get(group.target, "percentages").health === 1;
  const hit = (guest, target) => guest.bot.send({t:34, epoch:guest.replica.packetEpoch,
    message:{t:17, data:{aggressor:0x14, target, source:0x1f4, projectile:0,
      isBashAttack:false, isHitBlocked:false, isPowerAttack:false, isSneakAttack:false}}});
  function connected() {
    assert.equal(new Set(players.map(p => p.user)).size, players.length);
    assert.equal(new Set(players.map(p => p.actor)).size, players.length);
    for (const p of players) {
      assert.equal(server.isConnected(p.user), true);
      assert.equal(server.getUserActor(p.user), p.actor);
      assert.equal(server.getGameplayBlocked(p.user), false);
    }
  }
  function checkProjection(group) {
    for (const p of [group.owner, group.guest]) {
      const snapshot = p.replica.snapshot();
      assert.equal(snapshot.campaignOwner, group.owner.actor);
      assert.deepEqual(snapshot.references.filter(r => r.original === original).map(r => r.copy), [group.target]);
    }
  }
  async function invite(group) {
    await command(group.owner, {action:"invite", target:group.guest.actor});
    await command(group.guest, {action:"accept", leader:group.owner.actor});
    await command(group.guest, {action:"enter", owner:group.owner.actor, area:"fixture"});
    await acknowledge(group.guest);
    assert.equal(scope(group.guest), scope(group.owner));
  }
  await Promise.all(parties.map(async group => {
    const {owner, guest} = group;
    assert.equal(journal(owner).quests[quest].stage, 10);
    assert.equal(journal(guest).quests[quest].stage, 10);
    await command(owner, {action:"enter", area:"fixture"});
    await acknowledge(owner);
    assert.equal(scope(owner), "campaign:" + owner.actor + ":fixture");
    await invite(group);
    group.target = copy(owner);
    checkProjection(group);
    // The fixture supplies stage 20. Every damage/death event is an ordinary guest hit.
    server.set(owner.actor, "private.boyhouse.questAdapters", [quest]);
    server.set(owner.actor, "questCommand", {quest:0xe49e7, op:"setStage", index:20});
    server.set(owner.actor, "private.boyhouse.questAdapters", []);
    assert.equal(counter(owner), 0);
    assert.equal(healthy(group), true);
  }));
  connected();
  assert.equal(new Set(parties.map(g => g.target)).size, pairs);
  // All parties and all original placements share the same mine coordinates.
  const location = server.get(parties[0].target, "locationalData");
  for (const [i, g] of parties.entries()) {
    assert.deepEqual(server.get(g.target, "locationalData"), location);
    hit(g.guest, parties[(i + 1) % pairs].target);
  }
  await sleep(300);
  for (const group of parties) assert.equal(healthy(group), true);
  const started = performance.now();
  const completedMs = new Map();
  for (let round = 0; round < 8 && completedMs.size !== active.length; ++round) {
    for (const g of active) if (!completedMs.has(g.target)) hit(g.guest, g.target);
    await sleep(1150);
    for (const g of active)
      if (!completedMs.has(g.target) && server.get(g.target, "isDead"))
        completedMs.set(g.target, Math.round(performance.now() - started));
  }
  assert.equal(completedMs.size, active.length);
  await Promise.all(active.flatMap(g => [acknowledge(g.owner), acknowledge(g.guest)]));
  function checkIsolation() {
    for (const g of parties) {
      assert.equal(counter(g.owner), g === control ? 0 : 1);
      assert.equal(counter(g.guest), 0);
      assert.equal(journal(g.owner).quests[quest].stage, 20);
      assert.equal(journal(g.guest).quests[quest].stage, 10);
      assert.equal(server.get(g.target, "isDead"), g !== control);
    }
    assert.equal(healthy(control), true);
  }
  checkIsolation();
  for (const g of active) hit(g.guest, g.target);
  await sleep(300);
  checkIsolation();
  const first = parties[0];
  const oldGuest = first.guest;
  oldGuest.bot.destroy();
  await sleep(250);
  first.guest = await login(profile + 1, "mine-returning");
  assert.equal(first.guest.actor, oldGuest.actor);
  await acknowledge(first.guest);
  players[1] = first.guest;
  if (scope(first.guest) !== scope(first.owner)) await invite(first);
  assert.equal(copy(first.owner), first.target);
  checkProjection(first);
  connected();
  checkIsolation();
  fs.writeSync(1, JSON.stringify({scenario:"concurrent private Redbelly deaths", headlessPlayers:players.length,
    privatePairs:pairs, uniqueSpiderCopies:pairs, activeFights:active.length, simultaneousControlParties:1,
    guestReconnects:1, initialOwnerStageFixture:20, guestStage:10, originalDeathsPerActiveOwner:1,
    earliestObservedDeathMs:Math.min(...completedMs.values()), latestObservedDeathMs:Math.max(...completedMs.values()),
    hitRoundIntervalMs:1150}) + "\n");
};
