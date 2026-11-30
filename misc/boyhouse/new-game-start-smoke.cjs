"use strict";

// Drives the same fresh actor creation and existing profile lookup used by login.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {readSavedForms} = require("./inspect-saved-forms.cjs");
const {setTimeout: delay} = require("node:timers/promises");

const masters = ["Skyrim.esm", "Update.esm", "Dawnguard.esm", "HearthFires.esm", "Dragonborn.esm"];
const seeker = "3d47c:Dragonborn.esm", dremora = "10074f:Skyrim.esm", temple = "e38c7:Skyrim.esm";
const tutorial = "dba41:Skyrim.esm", ship = "43bab:Skyrim.esm";
const riften = "53306:Skyrim.esm", shors = "e49e7:Skyrim.esm";
const originals = {
  [riften]: [0x19dd3, 0x19e03],
  [shors]: [0x19e09, 0xdb28d],
};
const roots = {
  [riften]: "qf_freeformriften02_00053306",
  [shors]: "qf_freeformshorsstone01_000e49e7",
  [tutorial]: "qf_dialoguetutorial_000dba41",
  [ship]: "qf_dunshipwreck04qst_00043bab",
};
const unsupported = ["18b4b:Skyrim.esm", "3372b:Skyrim.esm", "108059:Skyrim.esm"]; // MS01, unregistered MQ101, and the Companions quest that writes to placed fragments.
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
      mode === "birth" ? [tutorial, seeker, ...unsupported, ship, riften, shors, dremora, dremora] :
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
    assert.deepEqual(Object.keys(ledger.originalStarts ?? {}).sort(), [...keys].sort());
    for (const key of keys) {
      if (Object.hasOwn(roots, key)) {
        const index = originals[key] ? 10 : 0;
        assert.equal(ledger.originalStarts[key], index);
        assert.deepEqual(ledger.quests[key], {...accepted, stage:index, stages:[index]});
        for (const [alias, original] of (originals[key] || []).entries()) {
          assert.equal(ledger.vm.aliases[key + "/alias:" + alias], server.getDescFromId(original));
        }
        const root = ledger.vm?.scripts?.[key + "/" + roots[key]];
        assert.equal(root?.schemaVersion, 1, "original QF attachment missing");
        assert.equal(typeof root.values, "object");
      } else {
        assert.equal(ledger.originalStarts[key], null);
        assert.deepEqual(ledger.quests[key], accepted);
      }
    }
    if (keys.some(key => Object.hasOwn(roots, key))) assert.ok(ledger.revision > 1);
    else assert.equal(ledger.revision, keys.length ? 1 : 0);
    if (keys.includes(riften)) {
      const scripts = Object.keys(ledger.vm.scripts).filter(k => k.startsWith(riften + "/alias:") || k.startsWith(shors + "/alias:"));
      assert.deepEqual(scripts.sort(), [
        riften + "/alias:0/defaultsetstagealiasscript", riften + "/alias:1/defaultsetstagealiasscript",
        riften + "/alias:1/ffriften02lynlyscript", shors + "/alias:0/defaultsetstagealiasscript",
      ].sort());
      assert.equal(server.get(actor, "private.boyhouse.referenceAllocations") ?? null, null);
    }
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
  const roleReceipt = path.join(dir, "riften-roles.json");
  const expectedPhases = new Map();
  if (mode === "phase" || mode === "restore-phase") {
    const {PartyInstances} = require("../../skymp5-server/ts/campaign/partyInstances.js");
    const sibbi = originals[riften][0], cell = 0xa8b23;
    const area = {id:"riftenjail", worldOrCell:cell, center:[426,657,256], radius:16, encounterLevel:1};
    const party = new PartyInstances({
      exists:id => server.get(id,"type") === "MpActor",
      getInstance:id => server.get(id,"worldInstance"),
      setInstance:(id,key) => server.set(id,"worldInstance",key),
      isInside:(id, room) => server.getActorCellOrWorld(id) === room.worldOrCell &&
        Math.hypot(...server.get(id,"locationalData").pos.map((v,i) => v - room.center[i])) <= room.radius,
      prepareInstance:(id,room) => server.set(id,"campaignReferences", {
        instanceArea:room.id, encounterLevel:room.encounterLevel, area:{worldOrCell:room.worldOrCell,center:room.center,radius:room.radius}}),
      disable:id => server.setEnabled(id,false),
    }, [area]);
    const manifest = id => server.get(id, "campaignReferences").references;
    if (mode === "restore-phase") {
      const expected = JSON.parse(fs.readFileSync(roleReceipt, "utf8"));
      for (const id of [first, second]) {
        party.recover(id);
        assert.deepEqual(party.snapshot(id).visit, {owner:id, area:area.id});
        const role = manifest(id).find(r => r.original === sibbi);
        assert.equal(role.copy, expected[id], "Restart replaced the owner's private Sibbi");
        assert.equal(server.getActorCellOrWorld(role.copy), cell);
        assert.equal(server.get(role.copy, "worldInstance"), party.key(id, area.id));
      }
      party.recover(legacy);
      assert.equal(party.snapshot(legacy).visit, null);
      assert.equal(server.get(legacy, "questJournal").quests[riften], undefined);
      assert.deepEqual(state(first).quests[riften].stages, [10,20]);
      assert.equal(state(first).quests[riften].objectives["10"].displayed, true);
      assert.deepEqual(state(second).quests[riften].stages, [10]);
      return;
    }
    for (const id of [first, second, legacy])
      server.set(id, "locationalData", {cellOrWorldDesc:server.getDescFromId(cell),pos:area.center,rot:[0,0,0]});
    party.enter(first,first,area.id);
    assert.throws(() => party.enter(legacy,first,area.id));
    party.enter(second,second,area.id);
    party.invite(first,legacy); party.accept(legacy,first); party.enter(legacy,first,area.id);
    const own = manifest(first).find(r => r.original === sibbi);
    const other = manifest(second).find(r => r.original === sibbi);
    assert.ok(own.copy !== other.copy && own.copy !== sibbi);
    assert.equal(server.getActorCellOrWorld(own.copy), cell);
    assert.equal(server.get(own.copy, "worldInstance"), server.get(legacy, "worldInstance"));
    assert.equal(server.get(other.copy, "worldInstance"), server.get(second, "worldInstance"));
    assert.notEqual(server.get(other.copy, "worldInstance"), server.get(legacy, "worldInstance"));
    for (const id of [first, second]) {
      assert.deepEqual(state(id).vm.aliases, snapshots[id].vm.aliases);
      assert.ok(!manifest(id).some(r => r.original === originals[riften][1]), "Lynly belongs to another authored cell");
    }
    server.set(first, adapter, [riften]);
    server.set(first, "questExecuteStage", {quest:server.getIdFromDesc(riften),stage:20});
    assert.deepEqual(state(first).quests[riften].stages,[10,20]);
    assert.equal(state(first).quests[riften].objectives["10"].displayed,true);
    assert.deepEqual(server.get(legacy,"questJournal").quests[riften], state(first).quests[riften]);
    assert.deepEqual(state(second).quests[riften],snapshots[second].quests[riften]);
    assert.deepEqual(state(legacy).quests,snapshots[legacy].quests);
    assert.throws(() => party.exit(legacy), /Leave the altered area/);
    server.set(legacy, "locationalData", {cellOrWorldDesc:server.getDescFromId(cell),pos:[460,657,256],rot:[0,0,0]});
    party.exit(legacy);
    assert.equal(server.get(legacy,"questJournal").quests[riften],undefined);
    snapshots[first] = state(first);
    for (const id of [first, second, legacy, own.copy, other.copy])
      expectedPhases.set(server.getDescFromId(id), server.get(id, "worldInstance"));
    fs.writeFileSync(roleReceipt, JSON.stringify({[first]:own.copy, [second]:other.copy}));
  }
  if (mode === "shutdown" || mode === "restore-shutdown") {
    const execute = (actor, key, stage) =>
      server.set(actor, "questExecuteStage", {quest:server.getIdFromDesc(key), stage});
    const released = (ledger, key) =>
      Object.keys(ledger.vm.aliases).every(alias => !alias.startsWith(key + "/alias:"));
    if (mode === "restore-shutdown") {
      for (const key of [riften, shors]) {
        assert.equal(state(first).quests[key].running, false);
        assert.equal(state(first).quests[key].objectives["10"].failed, true);
        assert.ok(released(state(first), key));
        execute(first, key, 250);
        assert.deepEqual(state(first), snapshots[first], "retry replayed a stopped fragment");
      }
      assert.equal(state(second).quests[riften].running, true);
      assert.equal(state(second).quests[shors].running, true);
      return;
    }

    // A legacy journal advanced without a real alias fill must roll back the
    // stage and FailAllObjectives together when shutdown cannot release it.
    server.set(legacy, adapter, [riften]);
    const quest = server.getIdFromDesc(riften);
    server.set(legacy, "questCommand", {quest, op:"setStage", index:20});
    server.set(legacy, "questCommand", {quest, op:"setObjectiveDisplayed", index:10, value:true});
    const incomplete = state(legacy);
    assert.throws(() => execute(legacy, riften, 250), /shutdown alias bindings/);
    assert.deepEqual(state(legacy), incomplete);
    const crown = "fff50:Skyrim.esm", crafting = "fde7d:Skyrim.esm";
    server.set(legacy, adapter, [riften, crown, crafting]);
    for (const key of [crown, crafting])
      server.set(legacy, "questCommand", {quest:server.getIdFromDesc(key), op:"start"});
    // TGCrownPerk's own stage 200 is marked Shut Down Stage and calls
    // self.Stop(). Record it once. The CRFT event quest needs its separate
    // Story Manager lifecycle even though its terminal PEX also just stops.
    execute(legacy, crown, 200);
    assert.deepEqual(state(legacy).quests[crown].stages, [200]);
    assert.equal(state(legacy).quests[crown].running, false);
    const beforeStory = state(legacy);
    assert.throws(() => execute(legacy, crafting, 200), /unsupported lifecycle metadata/);
    assert.deepEqual(state(legacy), beforeStory);
    snapshots[legacy] = beforeStory;

    server.set(first, adapter, [riften, shors]);
    execute(first, shors, 20);
    const prior = state(first);
    const priorRoles = server.get(first, "campaignReferences").references;
    for (const key of [riften, shors]) {
      assert.equal(prior.quests[key].objectives["10"].displayed, true);
      assert.equal(released(prior, key), false);
      execute(first, key, 250);
      const current = state(first);
      assert.deepEqual(current.quests[key].stages, [10,20,250]);
      assert.equal(current.quests[key].running, false);
      assert.equal(current.quests[key].active, false);
      assert.equal(current.quests[key].completed, false);
      assert.deepEqual(current.quests[key].objectives["10"], {displayed:true, completed:false, failed:true});
      assert.ok(released(current, key));
      assert.deepEqual(server.get(first, "campaignReferences").references, priorRoles, "stopping a quest changed private actor copies");
      for (const [name, saved] of Object.entries(prior.vm.scripts))
        if (name.startsWith(key + "/alias:"))
          assert.deepEqual(current.vm.scripts[name], saved, "alias script identity or variables were lost");
      if (key === riften) {
        assert.deepEqual(current.quests[shors], prior.quests[shors]);
        assert.equal(released(current, shors), false);
      }
      execute(first, key, 250);
      assert.deepEqual(state(first), current);
      assert.deepEqual(state(second), snapshots[second], "another owner's bindings or quest changed");
    }
    snapshots[first] = state(first);
  }
  const fresh = {legacy:[legacy], birth:[first, second], reconnect:[later], partial:[partial,partialRetry], phase:[], shutdown:[]}[mode];
  const keys = mode === "legacy" ? [] : mode === "birth" ? [tutorial,seeker,ship,riften,shors,dremora] : mode === "partial" ? [ship,temple] : [temple];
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
  const profiles = Object.entries(snapshots).map(([id, expected]) => [server.getDescFromId(Number(id)), expected]);
  const formKeys = new Set([...profiles.map(([key]) => key), ...expectedPhases.keys()]);
  const deadline = Date.now() + 15000;
  for (;;) {
    server.tick();
    const stored = readSavedForms(databaseName, formKeys);
    const phasesDurable = [...expectedPhases].every(([id, phase]) => stored.get(id)?.worldInstance === phase);
    if (phasesDurable && profiles.every(([key, expected]) => {
      const actual = stored.get(key);
      return actual && JSON.stringify(actual.dynamicFields[journal]) === JSON.stringify(expected);
    })) break;
    if (Date.now() >= deadline) throw Error("New character journals did not become durable");
    await delay(20);
  }
  fs.writeFileSync(previous, JSON.stringify(snapshots));
}

if (process.argv[2]) {
  exercise(process.argv[2], process.argv[3]).then(() => process.exit(0), e => {console.error(e); process.exit(1);});
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "new-game-quests-"));
  fs.mkdirSync(path.join(dir, "data", "scripts"), {recursive:true});
  for (const mode of ["legacy","birth","reconnect","partial","phase","restore-phase","shutdown","restore-shutdown"]) {
    const child = spawnSync(process.execPath, [__filename, mode, dir], {encoding:"utf8", timeout:90000});
    assert.equal(child.status, 0, `New-game ${mode} failed in ${dir}: signal=${child.signal ?? "none"} ${child.error ?? ""}\n${child.stdout}\n${child.stderr}`);
  }
  fs.rmSync(dir, {recursive:true, force:true});
  console.log(JSON.stringify({profiles:6, sqliteRestarts:7, terminalQuestStops:3, restoredPrivateRoles:2, objectiveBearingStarts:4, fixedAliasQuests:2, privatePartyPhase:true, restoredFragment:100, failedBindingRollback:true}));
}
