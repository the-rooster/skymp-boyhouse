"use strict";

// Drives the same fresh actor creation and existing profile lookup used by login.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {DatabaseSync} = require("node:sqlite");
const {setTimeout: delay} = require("node:timers/promises");

const masters = ["Skyrim.esm", "Update.esm", "Dawnguard.esm", "HearthFires.esm", "Dragonborn.esm"];
const seeker = "3d47c:Dragonborn.esm", dremora = "10074f:Skyrim.esm", temple = "e38c7:Skyrim.esm";
const tutorial = "dba41:Skyrim.esm", ship = "43bab:Skyrim.esm";
const roots = {
  [tutorial]: "qf_dialoguetutorial_000dba41",
  [ship]: "qf_dunshipwreck04qst_00043bab",
};
const unsupported = ["18b4b:Skyrim.esm", "3372b:Skyrim.esm"]; // MS01 needs scripted aliases; MQ101 has no registration.
const journal = "private.boyhouse.questJournal", adapter = "private.boyhouse.questAdapters";
const first = 0xff001631, second = first + 1, legacy = first + 2, later = first + 3, partial = first + 4, partialRetry = first + 5;
const accepted = {running:true, started:true, completed:false, active:false, stage:0, stages:[], objectives:{}};

async function exercise(mode, dir) {
  const {ScampServer} = require(path.resolve(__dirname, "../../build/dist/server/scam_native.node"));
  const data = process.env.BOYHOUSE_GAME_DATA_IN_CONTAINER || "/game-data";
  const databaseName = path.join(dir, "world.sqlite3");
  if (mode === "partial") {
    // A valid PEX with a deliberately mismatched class name exercises a
    // recoverable script-binding failure. All subsequent candidates still
    // load their actual game data from the unmodified archive.
    fs.copyFileSync(path.resolve(__dirname, "../../skymp5-server/standard_scripts/quest.pex"),
      path.join(dir, "data", "scripts", roots[tutorial] + ".pex"));
  }
  const server = new ScampServer(JSON.stringify({
    port:0, maxPlayers:4, listenHost:"127.0.0.1", offlineMode:true, npcEnabled:false,
    dataDir:path.join(dir, "data"), databaseDriver:"sqlite", databaseName,
    loadOrder:masters.map(name => path.join(data, name)), archives:[path.join(data, "Skyrim - Misc.bsa")],
    boyhouseInstances:{experimental:true, newGameQuests: mode === "legacy" ? [] :
      mode === "birth" ? [tutorial, seeker, ...unsupported, ship, dremora, dremora] :
      mode === "partial" ? [tutorial, ship, temple] : [temple]},
  }));
  server._setSelf(server);
  server.attachSaveStorage();
  const state = id => server.get(id, journal);
  const profile = actor => 1000 + actor - first;
  function login(actor) {
    const existing = server.getActorsByProfileId(profile(actor));
    if (existing.length) {
      assert.deepEqual(existing, [actor]);
      return existing[0];
    }
    return server.createActor(actor, [10000,10000,10000], 0, 0x3c, profile(actor), true);
  }
  function check(actor, keys) {
    const ledger = state(actor);
    assert.deepEqual(Object.keys(ledger.quests).sort(), [...keys].sort());
    for (const key of keys) {
      if (Object.hasOwn(roots, key)) {
        assert.deepEqual(ledger.quests[key], {...accepted, stages:[0]});
        const root = ledger.vm?.scripts?.[key + "/" + roots[key]];
        assert.equal(root?.schemaVersion, 1, "original QF attachment missing");
        assert.equal(typeof root.values, "object");
      } else assert.deepEqual(ledger.quests[key], accepted);
    }
    if (keys.some(key => Object.hasOwn(roots, key))) assert.ok(ledger.revision > 1);
    else assert.equal(ledger.revision, keys.length ? 1 : 0);
    assert.equal(ledger.story.pending, null);
    assert.equal(ledger.story.schedule.owner, server.getDescFromId(actor));
    assert.equal(server.get(actor, adapter) ?? null, null, "startup granted a general quest adapter");
  }

  const previous = path.join(dir, "saved.json");
  const snapshots = fs.existsSync(previous) ? JSON.parse(fs.readFileSync(previous, "utf8")) : {};
  for (const [id, expected] of Object.entries(snapshots)) {
    assert.equal(login(+id), +id);
    assert.deepEqual(state(+id), expected, "existing profile replayed birth with a different configuration");
  }
  const fresh = mode === "legacy" ? [legacy] : mode === "birth" ? [first, second] : mode === "partial" ? [partial,partialRetry] : [later];
  const keys = mode === "legacy" ? [] : mode === "birth" ? [tutorial,seeker,ship,dremora] : mode === "partial" ? [ship,temple] : [temple];
  for (const id of fresh) {
    assert.equal(login(id), id);
    check(id, keys);
    snapshots[id] = state(id);
    assert.equal(login(id), id);
    assert.deepEqual(state(id), snapshots[id], "retry changed a fresh journal");
  }
  // Exercise real owner separation after initial publication. A subsequent
  // authorized change to one character cannot reach the other new character.
  if (mode === "birth") {
    const id = server.getIdFromDesc(seeker);
    assert.throws(() => server.set(first, "questCommand", {op:"stop",quest:id}), /adapter is not enabled/);
    server.set(first, adapter, [seeker]);
    server.set(first, "questCommand", {op:"stop",quest:id});
    assert.equal(state(first).quests[seeker].running, false);
    assert.deepEqual(state(second), snapshots[second]);
    snapshots[first] = state(first);
  }
  if (mode === "reconnect") {
    // Drive the original stage-100 fragment after initial stage/VM recovery.
    const quest = server.getIdFromDesc(ship);
    assert.throws(() => server.set(second, "questExecuteStage", {quest, stage:100}), /adapter is not enabled/);
    server.set(second, adapter, [ship]);
    server.set(second, "questExecuteStage", {quest, stage:100});
    const completed = state(second).quests[ship];
    assert.deepEqual(completed.stages, [0, 100]);
    assert.equal(completed.completed, true);
    assert.deepEqual(completed.objectives, {"10":{completed:true, displayed:false, failed:false}});
    assert.deepEqual(state(first), snapshots[first]);
    snapshots[second] = state(second);
  }
  if (mode === "partial") {
    for (const id of fresh)
      assert.deepEqual(Object.keys(state(id).vm.scripts), [ship + "/" + roots[ship]],
        "a rejected PEX entered the birth journal or contaminated the next owner");
  }
  const db = new DatabaseSync(databaseName, {readOnly:true});
  try {
    const deadline = Date.now() + 15000;
    for (;;) {
      server.tick();
      const stored = new Map(db.prepare("SELECT form_desc,body FROM change_forms").all()
        .map(row => [row.form_desc, JSON.parse(row.body)]));
      if (Object.entries(snapshots).every(([id, expected]) => {
        const actual = stored.get((Number(id) & 0xffffff).toString(16));
        return actual && JSON.stringify(actual.dynamicFields[journal]) === JSON.stringify(expected);
      })) break;
      if (Date.now() >= deadline) throw Error("New character journals did not become durable");
      await delay(20);
    }
  } finally { db.close(); }
  fs.writeFileSync(previous, JSON.stringify(snapshots));
}

if (process.argv[2]) {
  exercise(process.argv[2], process.argv[3]).then(() => process.exit(0), e => {console.error(e); process.exit(1);});
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "new-game-quests-"));
  fs.mkdirSync(path.join(dir, "data", "scripts"), {recursive:true});
  for (const mode of ["legacy","birth","reconnect","partial"]) {
    const child = spawnSync(process.execPath, [__filename, mode, dir], {encoding:"utf8", timeout:90000});
    assert.equal(child.status, 0, `New-game ${mode} failed in ${dir}: ${child.error ?? ""}\n${child.stdout}\n${child.stderr}`);
  }
  fs.rmSync(dir, {recursive:true, force:true});
  console.log(JSON.stringify({profiles:6, sqliteRestarts:3, objectiveBearingStarts:2, restoredFragment:100, failedBindingRollback:true}));
}
