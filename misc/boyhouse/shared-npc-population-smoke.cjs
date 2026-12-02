"use strict";

// Run from disposable server state with the five masters. No save storage is attached.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ScampServer } = require(path.resolve(process.env.BOYHOUSE_NATIVE_ADDON || "scam_native.node"));
const settings = JSON.parse(fs.readFileSync("server-settings.json", "utf8"));
assert.equal(settings.npcEnabled, true);
const server = new ScampServer(JSON.stringify({ ...settings, port: 0, listenHost: "127.0.0.1" }));
server._setSelf(server);

const nazeem = 0x1a6a4;
const location = server.get(nazeem, "locationalData");
const [local, master] = location.cellOrWorldDesc.split(":");
assert.equal(master, "Skyrim.esm");

function join(profile, phase) {
  const bot = server.createBot(true);
  server.tick();
  const user = bot.getUserId();
  const actor = server.createActor(0, location.pos, 0, parseInt(local, 16), profile);
  server.setUserActor(user, actor);
  if (phase) server.set(actor, "worldInstance", phase);
  server.setGameplayBlocked(user, true);
  const epoch = server.beginPacketEpoch(user);
  const baseline = server.getWorldBaseline(user, epoch).messages;
  server.setGameplayBlocked(user, false);
  return baseline.filter(message => message.refrId === 0x100000000 + nazeem);
}

for (const [profile, phase, expected] of [[1, "", 1], [2, "", 1], [3, "other-party", 0], [4, "", 1]]) {
  const found = join(profile, phase);
  assert.equal(found.length, expected);
  if (found.length) assert.ok(found[0].props.healthPercentage > 0);
}
console.log("Nazeem reached both shared-world players and a late joiner, and stayed outside the other phase.");
process.exit(0);
