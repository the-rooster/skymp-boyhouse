"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const cell = 0x1382e;
const positions = [
  [440, -815, -305], [269, 654, 84], [688, -672, -1023],
  [606, -172, -1014], [505, 223, -637], [-804, -312, 78],
];
const areas = positions.map((center, index) => ({
  id: "redbelly" + index, worldOrCell: cell, center, radius: 16, encounterLevel: 5,
}));
const key = "e49e7:Skyrim.esm", manager = "2e11b:Skyrim.esm/dialogueshorsstonequestscript";
const ledger = (server, p) => server.get(p.actor, "private.boyhouse.questJournal");
const checkOther = (server, p) => assert.equal(ledger(server, p).quests[key].stage, 10);

function gold(server, actor) {
  return server.get(actor, "inventory").entries.filter(e => e.baseId === 0xf)
    .reduce((sum, e) => sum + e.count, 0);
}

async function run({server, sleep, players, acknowledge, prepared, command, turnIn, useDoor}) {
  const [owner, visitor, outsider] = players;
  const initialGold = players.map(p => gold(server, p.actor));
  const corpses = [];
  // Cell crossing and walking between placements use fixture positioning.
  // Original dialogue and ordinary hit messages earn every quest stage.
  async function travel(worldOrCell, pos, area) {
    for (const p of [visitor, owner]) {
      server.set(p.actor, "locationalData", {
        ...server.get(p.actor, "locationalData"), cellOrWorldDesc: server.getDescFromId(worldOrCell), pos,
      });
      await command(p, {action:"exit"});
      await acknowledge(p);
    }
    for (const p of [owner, visitor]) {
      await command(p, {action:"enter", owner:owner.actor, area});
      await acknowledge(p);
    }
  }
  const mineVisit = useDoor && await require("./redbelly-door-smoke.cjs").enterMine({
    server, sleep, players, acknowledge, prepared, command,
  });
  for (let i = 0; i < areas.length; ++i) {
    if (mineVisit) mineVisit.walkToSpider(areas[i].center);
    else await travel(cell, areas[i].center, areas[i].id);
    const original = 0xd53ff+i;
    const target = server.get(owner.actor, "campaignReferences").references.find(r => r.original === original).copy;
    assert.equal(server.get(target, "isDead"), false);
    let hits = 0;
    while (!server.get(target, "isDead") && hits < 8) {
      visitor.bot.send({t:34, epoch:visitor.replica.packetEpoch, message:{t:17, data:{
        aggressor:0x14, source:0x1f4, target, projectile:0, isBashAttack:false, isHitBlocked:false,
        isPowerAttack:false, isSneakAttack:false,
      }}});
      ++hits;
      await sleep(1150);
    }
    assert.equal(server.get(target,"isDead"), true, "Original actor " + original.toString(16));
    await Promise.all([acknowledge(owner), acknowledge(visitor)]);
    const saved = ledger(server, owner);
    assert.equal(saved.quests[key].stage, i<5 ? 20 : 30);
    const vars = saved.vm.scripts[manager].values;
    const counter = Object.entries(vars).find(([name]) => name.split("/").at(-1).toLowerCase() === "::pssdspidersdead_var");
    assert.deepEqual(counter?.[1], {type:3, value:i+1}, JSON.stringify(vars));
    const revision = saved.revision;
    visitor.bot.send({t:34, epoch:visitor.replica.packetEpoch, message:{t:17, data:{
      aggressor:0x14, source:0x1f4, target, projectile:0, isBashAttack:false, isHitBlocked:false,
      isPowerAttack:false, isSneakAttack:false,
    }}});
    await sleep(100);
    assert.equal(ledger(server, owner).revision, revision);
    checkOther(server, visitor);
    checkOther(server, outsider);
    corpses.push({original, copy:target, hits, stage:saved.quests[key].stage, loot:server.get(target,"inventory")});
  }
  const saved = ledger(server,owner);
  assert.equal(saved.vm.globals["e49f6:Skyrim.esm"], 1);
  assert.equal(saved.quests[key].objectives["10"].completed, true);
  assert.equal(saved.quests[key].objectives["20"].displayed, true);
  fs.writeSync(1, JSON.stringify({quest:key, stage:30, corpses, travel:mineVisit ? "original mine doors, fixture walking" : "fixture positioning", guestStage:10, outsiderStage:10}) + "\n");
  const route = require("./player-dialogue-smoke.cjs").routes.find(r => r.key === key);
  if (mineVisit) {
    await mineVisit.leave();
    // Return from the exterior to the existing Filnjar dialogue fixture.
    for (const p of [owner, visitor]) {
      server.set(p.actor, "locationalData", {
        ...server.get(p.actor, "locationalData"), cellOrWorldDesc: server.getDescFromId(route.cell), pos:route.pos,
      });
      await command(p, {action:"enter", owner:owner.actor, area:"fixture"});
      await acknowledge(p);
    }
  } else await travel(route.cell, route.pos, "fixture");
  await turnIn();
  const final = ledger(server,owner);
  assert.equal(final.quests[key].stage, 200);
  assert.deepEqual(final.quests[key].stages, [10,20,30,200]);
  assert.equal(final.quests[key].running, false);
  assert.equal(final.quests[key].completed, true);
  assert.ok(Object.keys(final.vm.aliases).every(alias => !alias.startsWith(key + "/alias:")));
  assert.equal(final.vm.playerRelationships["136c3:Skyrim.esm"], 1);
  assert.equal(final.completedDialogue["6a6fa:Skyrim.esm"], true);
  for (const [i,p] of players.entries())
    assert.equal(gold(server,p.actor), initialGold[i] + (i === 0 ? 500 : 0));
  const finalGold = players.map(p => gold(server,p.actor));
  const proof = {finalGold, owner:owner.actor, visitor:visitor.actor, outsider:outsider.actor, corpses};
  const keys = [owner.actor, ...corpses.map(c=>c.copy)].map(id=>server.getDescFromId(id));
  const deadline = Date.now()+15000;
  for (;;) {
    const rows = require("./inspect-saved-forms.cjs").readSavedForms("world.sqlite3", keys);
    const persisted = rows.get(keys[0])?.dynamicFields?.["private.boyhouse.questJournal"];
    if (persisted?.quests?.[key]?.stage === 200 && keys.slice(1).every(k=>rows.get(k)?.isDead)) break;
    assert.ok(Date.now()<deadline, "Wait for SQLite to persist the quest and six corpses");
    await sleep(100);
  }
  fs.writeFileSync("redbelly-proof.json", JSON.stringify(proof));
}
module.exports = {areas, run};


if (require.main === module) {
  const path = require("node:path");
  const dir = process.argv[2];
  const proof = JSON.parse(fs.readFileSync(path.join(dir,"redbelly-proof.json")));
  const settings = JSON.parse(fs.readFileSync(path.join(dir,"server-settings.json")));
  settings.port = 0;
  settings.dataDir = path.join(dir,"data");
  const {ScampServer} = require(path.join(__dirname,"../../build/dist/server/scam_native.node"));
  const server = new ScampServer(JSON.stringify(settings));
  server._setSelf(server);
  server.attachSaveStorage();
  assert.equal(ledger(server,{actor:proof.owner}).quests[key].stage,200);
  for (const id of [proof.visitor,proof.outsider]) checkOther(server,{actor:id});
  for (const [i,id] of [proof.owner,proof.visitor,proof.outsider].entries())
    assert.equal(gold(server,id),proof.finalGold[i]);
  assert.equal(ledger(server,{actor:proof.owner}).completedDialogue["6a6fa:Skyrim.esm"], true);
  for (const corpse of proof.corpses) {
    assert.equal(server.get(corpse.copy,"isDead"),true);
    assert.equal(server.get(corpse.copy,"percentages").health,0);
    assert.deepEqual(server.get(corpse.copy,"inventory"),corpse.loot);
  }
  fs.writeSync(1, JSON.stringify({restoredCorpses:proof.corpses.length, earnedOwnerStage:200, originalGoldReward:500, visitorStage:10, outsiderStage:10}) + "\n");
  process.exit(0);
}
