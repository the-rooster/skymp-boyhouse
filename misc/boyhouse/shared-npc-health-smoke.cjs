"use strict";

// Run from a disposable state directory with the native addon and the five game masters.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { ScampServer } = require(path.resolve(process.env.BOYHOUSE_NATIVE_ADDON || "scam_native.node"));
const settings = JSON.parse(fs.readFileSync("server-settings.json", "utf8"));
const target = 0x2e2fa, wireId = 0x100000000 + target, cell = 0x5de24;
const pos = [-6991, -13060, -2140];

async function run() {
  assert.equal(settings.npcEnabled, true);
  // No save storage is attached. Exercise the same original actor before and after an AI host is elected.
  const server = new ScampServer(JSON.stringify({ ...settings, port: 0, listenHost: "127.0.0.1" }));
  server._setSelf(server);
  const players = [1, 2, 3].map(profile => {
    const bot = server.createBot(true);
    server.tick();
    const user = bot.getUserId();
    const actor = server.createActor(0, pos, 0, cell, profile);
    server.setUserActor(user, actor);
    if (profile === 3) server.set(actor, "worldInstance", "other-party");
    return { bot, user, actor, epoch: "" };
  });
  const baseline = p => {
    server.setGameplayBlocked(p.user, true);
    p.epoch = server.beginPacketEpoch(p.user);
    const model = server.getWorldBaseline(p.user, p.epoch).messages.find(m => m.refrId === wireId);
    server.setGameplayBlocked(p.user, false);
    return model;
  };
  const advance = async ms => {
    const end = Date.now() + ms;
    do { server.tick(); await delay(20); } while (Date.now() < end);
  };
  const send = (p, message) => p.bot.send({ t: 34, epoch: p.epoch, message });
  const [first, second, outsider] = players;
  for (const p of [first, second]) assert.equal(baseline(p).props.healthPercentage, 1);
  assert.equal(baseline(outsider), undefined);
  const idx = server.get(target, "idx");
  for (const p of players) p.bot.watchActor(idx);

  for (const attacker of [first, second]) {
    if (attacker === second) {
      send(first, { t: 14, remoteId: wireId });
      await advance(150);
    }
    // Use different attackers so their independent attack timers do not overlap.
    send(attacker, { t: 17, data: { aggressor: 0x14, target, source: 0x1f4, projectile: 0,
      isBashAttack: false, isHitBlocked: false, isPowerAttack: false, isSneakAttack: false } });
    await advance(150);
    const health = server.get(target, "percentages").health;
    assert.ok(health < 1);
    for (const p of [first, second]) {
      assert.ok(p.bot.pollActorHealthTrace().some(h => h.epoch === p.epoch && h.health === health));
      assert.equal(baseline(p).props.healthPercentage, health);
    }
    assert.deepEqual(outsider.bot.pollActorHealthTrace(), []);
    assert.equal(baseline(outsider), undefined);
  }
}

run().then(() => { console.log("Shared NPC health reached both observers and stayed inside the phase."); process.exit(0); },
  error => { console.error(error); process.exit(1); });
