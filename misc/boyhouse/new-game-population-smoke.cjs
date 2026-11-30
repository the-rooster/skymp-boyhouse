"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {readSavedForms} = require("./inspect-saved-forms.cjs");
const {setTimeout: delay} = require("node:timers/promises");

const journal = "private.boyhouse.questJournal";
const first = 0xff005900;
const file = (dir, name) => path.join(dir, name + ".json");
const read = (dir, name) => JSON.parse(fs.readFileSync(file(dir, name), "utf8"));

async function run(mode, dir) {
  const catalog = read(dir, "catalog");
  const sqlite = path.join(dir, "world.sqlite3");
  const {ScampServer} = require(path.resolve(__dirname, "../../build/dist/server/scam_native.node"));
  const selection = mode === "explicit" ? catalog.quests : mode === "bulk" ? "all-supported" : [];
  const server = new ScampServer(JSON.stringify({
    port:0, maxPlayers:4, listenHost:"127.0.0.1", offlineMode:true, npcEnabled:false,
    dataDir:path.join(dir, "data"), loadOrder:catalog.masters, archives:[catalog.archive],
    databaseDriver:"sqlite", databaseName:sqlite,
    boyhouseInstances:{experimental:true, newGameQuests:selection}
  }));
  server._setSelf(server);
  server.attachSaveStorage();
  const profiles = mode === "explicit" ? {} : read(dir, "saved");
  for (const [key, snapshot] of Object.entries(profiles)) {
    const actor = Number(key);
    assert.deepEqual(server.getActorsByProfileId(1700 + actor - first), [actor]);
    assert.deepEqual(server.get(actor, journal), snapshot, "A restart changed a personal quest journal");
  }
  const actor = first + Object.keys(profiles).length;
  server.createActor(actor, [0,0,0], 0, 0x3c, 1700 + actor - first, true);
  const born = server.get(actor, journal);
  const selected = Object.keys(born.quests);
  assert.deepEqual(Object.keys(born.originalStarts ?? {}).sort(), [...selected].sort());
  for (const key of selected) {
    const stages = born.quests[key].stages;
    assert.equal(born.originalStarts[key], stages.length ? stages[0] : null, "Original birth provenance " + key);
  }
  assert.equal(born.story.schedule.owner, server.getDescFromId(actor));
  assert.equal(server.get(actor, "private.boyhouse.questAdapters") ?? null, null);
  if (mode === "restore") assert.deepEqual(selected, []);
  else {
    assert.ok(selected.includes("3d47c:Dragonborn.esm") && selected.includes("10074f:Skyrim.esm"));
    for (const key of ["dba41:Skyrim.esm", "43bab:Skyrim.esm"])
      assert.deepEqual(born.quests[key]?.stages, [0], "Missing authored objective quest startup " + key);
    assert.ok(selected.every(key => catalog.quests.includes(key) && born.quests[key].running));
    const dialogue = "e76e1:Skyrim.esm"; // DialogueHighHrothgar has a later stage 10.
    assert.deepEqual(born.quests[dialogue], {running:true, started:true, completed:false,
      active:false, stage:0, stages:[], objectives:{}});
    assert.ok(Object.hasOwn(born.vm.scripts, dialogue + "/qf_dialoguehighhrothgar_000e76e1"));
    // DialogueTrainers has an attached quest script and no INDX records.
    const trainers = "e3a7c:Skyrim.esm";
    assert.deepEqual(born.quests[trainers]?.stages, []);
    assert.ok(Object.hasOwn(born.vm.scripts, trainers + "/dialoguetrainersquestscript"));
    // Both original aliases allow their unique actor to be disabled at birth.
    for (const [key, alias, ref] of [
      ["dc53c:Skyrim.esm", 0, "a733c:Skyrim.esm"],
      ["13768:Dawnguard.esm", 13, "7b88:Dawnguard.esm"],
    ]) {
      assert.deepEqual(born.quests[key]?.stages, []);
      assert.equal(born.vm.aliases[key + "/alias:" + alias], ref);
    }
    // The original save binds Bards College quest MS05Start to Viarmo. His
    // ACHR is temporary, while the winning NPC is unique and has one placement.
    const bards = "42868:Skyrim.esm";
    assert.deepEqual(born.quests[bards]?.stages, []);
    assert.equal(born.vm.aliases[bards + "/alias:0"], "198cb:Skyrim.esm");
    // These original starts share no script naming convention or stage number.
    for (const [key, stages] of [
      ["212be:Skyrim.esm", [0]], ["71d2:Dawnguard.esm", [0]],
      ["9b248:Skyrim.esm", [10]], ["c07c1:Skyrim.esm", [0]],
      ["e316e:Skyrim.esm", []],
    ]) assert.deepEqual(born.quests[key]?.stages, stages, key);
    assert.ok(!selected.includes("108059:Skyrim.esm"),
      "The Companions tracking quest needs a real Setup call at character creation");
    assert.ok(!selected.includes("18b4b:Skyrim.esm"), "MS01 requires unresolved scripted aliases");
    if (mode === "bulk") {
      assert.deepEqual(born.quests, profiles[first].quests, "Bulk and individual registration lists differed");
      assert.deepEqual(born.vm, profiles[first].vm, "Bulk and individual registrations initialized different scripts");
    }
  }
  profiles[actor] = born;
  const key = server.getDescFromId(actor);
  const deadline = Date.now() + 15000;
  for (;;) {
    server.tick();
    const row = readSavedForms(sqlite, [key]).get(key);
    if (row && JSON.stringify(row.dynamicFields[journal]) === JSON.stringify(born)) break;
    if (Date.now() >= deadline) throw Error("Fresh profile's quest population did not reach SQLite");
    await delay(20);
  }
  fs.writeFileSync(file(dir, "saved"), JSON.stringify(profiles));
}

if (process.argv[2]) {
  run(process.argv[2], process.argv[3]).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quest-population-"));
  try {
    fs.mkdirSync(path.join(dir, "data", "scripts"), {recursive:true});
    const data = process.env.BOYHOUSE_GAME_DATA_IN_CONTAINER || "/game-data";
    const source = JSON.parse(execFileSync("python3", [path.join(__dirname, "quest_start_sequences.py"), "--data-dir", data]));
    const quests = source.entries.filter(row => row.status === "registered").map(row => {
      const [plugin, hex] = row.id.split(":");
      return parseInt(hex, 16).toString(16) + ":" + plugin;
    });
    const paths = source.sources.map(entry => path.resolve(data, entry.file));
    const masters = paths.slice(0, -1), archive = paths.at(-1);
    fs.writeFileSync(file(dir, "catalog"), JSON.stringify({quests, archive, masters}));
    for (const mode of ["explicit", "bulk", "restore"])
      execFileSync(process.execPath, [__filename, mode, dir], {timeout:120000, stdio:["ignore", "pipe", "pipe"]});
    const fresh = read(dir, "saved")[first].quests;
    const initialized = Object.keys(fresh).length;
    const rows = source.entries.filter(row => row.status === "registered").flatMap(row => {
      const [plugin, hex] = row.id.split(":");
      const quest = fresh[parseInt(hex, 16).toString(16) + ":" + plugin];
      return quest ? [{ id:row.id, editorId:row.editorId, status:"started", stages:quest.stages }] : [];
    });
    assert.equal(rows.length, initialized);
    fs.writeFileSync(file(dir, "initial-stages"), JSON.stringify({quests:rows}));
    execFileSync("python3", [path.join(__dirname, "quest_template_stages.py"),
      file(dir, "initial-stages"), "--output", file(dir, "comparison")]);
    assert.deepEqual(read(dir, "comparison").summary, {"same-stages":initialized},
      "The new character's visited stages differ from the supplied Skyrim save");
    console.log(JSON.stringify({registered:quests.length, initialized, vanillaStageMatches:initialized,
      profiles:3, sqliteRestarts:2}));
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
}
