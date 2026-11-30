"use strict";
const assert = require("node:assert/strict");

module.exports = async ({server, sleep, login, acknowledge, command, finishCreation}) => {
  const players = [];
  for (const [i, name] of ["owner", "visitor", "outsider"].entries()) {
    const player = await login(8400 + i, name);
    await acknowledge(player);
    await finishCreation(player);
    players.push(player);
  }
  const [owner, visitor, outsider] = players;
  const formerEpoch = visitor.replica.packetEpoch;
  for (const p of [owner, outsider]) {
    await command(p, {action:"enter", area:"fixture"});
    await acknowledge(p);
  }
  await command(owner, {action:"invite", target:visitor.actor});
  await command(visitor, {action:"accept", leader:owner.actor});
  await command(visitor, {action:"enter", owner:owner.actor, area:"fixture"});
  await acknowledge(visitor);
  const copy = (actor) => server.get(actor, "campaignReferences").references.find((entry) => entry.original === 0xd53ff).copy;
  const target = copy(owner.actor), outside = copy(outsider.actor);
  const health = (actor) => server.get(actor, "percentages").health;
  const hit = (p, target, overrides = {}, epoch = p.replica.packetEpoch) => p.bot.send({t:34, epoch, message:{
    t:17, data:{aggressor:0x14, target, source:0x1f4, projectile:0,
      isBashAttack:false, isHitBlocked:false, isPowerAttack:false, isSneakAttack:false, ...overrides}
  }});
  assert.notEqual(target, outside);
  assert.equal(server.get(target, "isDead"), false);
  for (const p of players) p.bot.watchActor(server.get(target, "idx"));
  const before = health(target), otherBefore = health(outside);
  hit(outsider, target);
  hit(visitor, outside);
  hit(visitor, target, {}, formerEpoch);
  hit(visitor, target, {isPowerAttack:true});
  hit(visitor, target, {projectile:0x1397d});
  await sleep(200);
  assert.equal(health(target), before);
  assert.equal(health(outside), otherBefore);
  hit(visitor, target);
  for (let i = 0; i < 100 && health(target) >= before; i++) await sleep(25);
  assert.ok(health(target) > 0 && health(target) < before, "The server must apply a real nonlethal hit");
  const after = health(target);
  await sleep(100);
  for (const p of [owner, visitor])
    assert.deepEqual(p.bot.pollActorHealthTrace(), [{epoch: p.replica.packetEpoch, health: after}]);
  assert.deepEqual(outsider.bot.pollActorHealthTrace(), []);
  const damage = before - after;
  // An ordinary successful hit records its cadence. Once the next hit would
  // kill, the unsupported death transaction must leave the original alive.
  const limit = Math.ceil(after / damage) + 1;
  assert.ok(limit < 90, "Unexpected unarmed damage against the original spider");
  let held = false;
  for (let i = 0; i <= limit; i++) {
    const previous = health(target);
    await sleep(1150);
    hit(visitor, target);
    await sleep(100);
    const current = health(target);
    if (previous <= damage + 1e-5 && current === previous) {
      held = true;
      break;
    }
    assert.ok(current > 0 && current < previous, "A nonlethal hit must reduce health");
  }
  assert.equal(held, true, "Lethal damage must wait for the authored death transaction");
  assert.equal(server.get(target, "isDead"), false);
  assert.equal(health(outside), otherBefore);
  assert.equal(server.get(owner.actor, "private.boyhouse.questJournal").quests["e49e7:Skyrim.esm"].stage, 10);
  require("node:fs").writeSync(1, JSON.stringify({originalSpider:0xd53ff, guestUnarmedHit:true, before, after, lethalHeldAt:health(target), outsiderHealth:health(outside)}) + "\n");
};
