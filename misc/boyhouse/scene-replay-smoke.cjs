"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { sceneCellKey } = require("./scene-replay-location.cjs");
const { CampaignSceneDialogue } = require("../../skymp5-server/ts/campaign/sceneDialogue");
const { playTimedScene } = require("../../skymp5-server/ts/campaign/sceneDialogueClock");
const { loadSceneTimingIndex } = require("../../skymp5-server/ts/campaign/sceneTimingIndex");

const masters = ["Skyrim.esm", "Update.esm", "Dawnguard.esm", "HearthFires.esm", "Dragonborn.esm"];
const journal = "private.boyhouse.questJournal";
const count = (object, key) => { object[key] = (object[key] || 0) + 1; };
const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
function form(id) { assert.ok(Number.isSafeInteger(id) && id > 0 && id < 0xff000000, "Expected an original form ID"); }
async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyFixtures(data, dataDir) {
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.kind, "adia-unique-speaker-replay-fixtures");
  assert.deepEqual(data.masters.map(m => m.name), masters);
  for (const m of data.masters) {
    const source = path.join(dataDir, m.name);
    assert.equal(fs.statSync(source).size, m.bytes, m.name);
    assert.equal(await sha256(source), m.sha256, m.name + " hash differs from fixture input");
  }
  assert.ok(data.scenes.length && Number.isSafeInteger(data.adiaQuests) && data.adiaQuests >= data.autoScenes);
  assert.equal(data.scenes.length + data.skipped.length, data.autoScenes);
  const skipped = {};
  for (const row of data.skipped) count(skipped, row.reason);
  assert.deepEqual(skipped, data.unavailable);
  const quests = new Set(), scenes = new Set();
  for (const row of [...data.scenes, ...data.skipped]) {
    form(row.questId); form(row.sceneId);
    assert.ok(!scenes.has(row.sceneId) && !quests.has(row.questId), "Duplicate representative quest or scene");
    quests.add(row.questId); scenes.add(row.sceneId);
  }
}

function validateRecords(server, row) {
  function record(id, type) {
    const result = server.lookupEspmRecordById(id).record;
    assert.equal(result?.type, type);
    assert.equal(result.flags & 0x20, 0);
    return result;
  }
  const event = record(row.questId, "QUST").fields.find(f => f.type === "ENAM");
  assert.equal(Buffer.from(event.data).toString("ascii"), "ADIA");
  record(row.sceneId, "SCEN");
  assert.ok(row.actors.length);
  const aliases = new Set();
  for (const role of row.actors) {
    form(role.originalId); form(role.baseId); form(role.worldOrCellId); form(role.cellId);
    assert.ok(Number.isSafeInteger(role.aliasId) && role.aliasId >= 0 && !aliases.has(role.aliasId));
    aliases.add(role.aliasId);
    const flags = record(role.baseId, "NPC_").fields.find(f => f.type === "ACBS");
    assert.ok(flags && (Buffer.from(flags.data).readUInt32LE() & 0x20), "Speaker NPC is not unique");
    record(role.originalId, "ACHR");
  }
}

async function virtualPlayback(server, owner, plan, manifest, timing) {
  const durations = plan.lines.map(l => timing.topics[server.getDescFromId(l.topicId)]);
  if (durations.some(value => value === undefined)) return { status: "missing-topic-timing" };
  const release = {};
  const view = { release, manifest };
  let now = 0, pending = null, sent = 0;
  const clock = {
    now: () => now,
    setTimeout(fn, ms) { assert.equal(pending, null); return pending = { fn, ms }; },
    clearTimeout(token) { assert.equal(token, pending); pending = null; },
  };
  const projection = {
    releasedProjection: user => user === owner ? view : null,
    isReleased: (user, key) => user === owner && key === release,
    sendSceneLine(user, key, scene, line, slotMs) {
      assert.equal(user, owner); assert.equal(key, release); assert.equal(scene, plan.sceneId);
      assert.deepEqual(line, plan.lines[sent]);
      assert.equal(slotMs, durations[sent]);
      ++sent;
    },
  };
  // This sink models one ready host. No network, party, rendering or audio is simulated.
  const controller = new CampaignSceneDialogue(projection, {
    canObserveScene: (actor, id) => actor === owner && id === owner,
    snapshot: () => ({ members: [] }),
  }, {
    user: actor => actor,
    plan: (...ids) => server.getCampaignSceneDialoguePlan(...ids),
  });
  const run = playTimedScene(controller.begin(owner, plan.questId, plan.sceneId, true),
    timing, id => server.getDescFromId(id), clock);
  for (const duration of durations) {
    assert.ok(pending && pending.ms === duration, "Expected the measured voice interval");
    const { fn, ms } = pending;
    pending = null;
    now += ms;
    fn();
  }
  assert.equal(await run.finished, "completed");
  assert.equal(pending, null);
  assert.equal(sent, plan.lines.length);
  return { status: "virtual-clock-completed", cues: sent, durationMs: now };
}

async function replay(server, owner, row, timing) {
  validateRecords(server, row);
  const frames = [...new Set(row.actors.map(r => r.worldOrCellId))];
  const cells = [...new Set(row.actors.map(r => r.cellId))];
  const cellKeys = [...new Set(row.actors.map(sceneCellKey))];
  const base = { questId: row.questId, sceneId: row.sceneId,
    originalWorldOrCells: frames, originalCellIds: cells, originalCellKeys: cellKeys };
  server.createActor(owner, [0, 0, 0], 0, frames[0]);
  const owned = [owner];
  try {
    server.set(owner, "worldInstance", `campaign:${owner}:scene-replay`);
    const key = server.getDescFromId(row.questId);
    server.set(owner, "private.boyhouse.questAdapters", [key]);
    server.set(owner, "questCommand", { quest: row.questId, op: "start" });
    const saved = server.get(owner, journal);
    const aliases = Object.fromEntries(row.actors.map(role =>
      [key + "/alias:" + role.aliasId, server.getDescFromId(role.originalId)]));
    saved.vm = { schemaVersion: 6, scripts: {}, arrays: {}, globals: {}, continuations: {}, aliases };
    server.set(owner, journal, saved);
    const originals = [...new Set(row.actors.map(r => r.originalId))];
    server.set(owner, "campaignReferences", { references: originals, encounterLevel: 1 });
    const manifest = server.get(owner, "campaignReferences");
    assert.equal(manifest.actor, owner); assert.equal(manifest.campaignOwner, owner);
    const copies = new Map(manifest.references.map(r => [r.original, r]));
    for (const ref of manifest.references) {
      assert.ok(ref.copy >= 0xff000000 && copies.get(ref.original) === ref);
      if (originals.includes(ref.original)) {
        assert.equal(ref.kind, "actor");
        assert.ok(!owned.includes(ref.copy));
        owned.push(ref.copy);
      } else {
        const marker = server.lookupEspmRecordById(ref.baseId).record;
        assert.ok(ref.kind === "object" && marker?.type === "STAT" && (marker.flags & 0x00800000),
          "Unexpected reference outside the restored speaker roster");
        // Passive marker copies stay in this unique owner's phase until the
        // disposable server exits. destroyActor accepts actors only.
      }
    }
    for (const role of row.actors) {
      const copy = copies.get(role.originalId);
      assert.equal(copy?.baseId, role.baseId);
      assert.equal(server.getActorCellOrWorld(copy.copy), role.worldOrCellId);
      assert.deepEqual(server.getActorPos(copy.copy), role.pos, "Private NPC placement differs from original");
    }
    const result = server.getCampaignSceneDialoguePlan(owner, row.questId, row.sceneId);
    const { scenePlan, blocker } = result;
    if (blocker) {
      assert.equal(scenePlan, null);
      assert.match(blocker.code, /^scene\./);
      assert.equal(typeof blocker.detail, "string");
      assert.deepEqual(server.get(owner, journal), saved);
      return { ...base, status: "planner-blocked", blocker };
    }
    assert.equal(blocker, null);
    assert.equal(scenePlan.questId, row.questId);
    assert.equal(scenePlan.sceneId, row.sceneId);
    assert.ok(row.lines.length);
    const expected = [...row.lines].sort((a, b) => a.phase - b.phase).map(action => {
      assert.equal(action.type, 0);
      assert.equal(action.phase, action.endPhase);
      const role = row.actors.find(r => r.aliasId === action.aliasId);
      assert.ok(role);
      form(action.topicId);
      const copy = copies.get(role.originalId);
      assert.ok(!copy.disabled && !copy.deleted);
      return { index: action.index, phase: action.phase, speakerAliasId: role.aliasId,
        speakerFormId: role.originalId, speakerCopyId: copy.copy, topicId: action.topicId };
    });
    assert.deepEqual(scenePlan.lines, expected);
    assert.deepEqual(server.getCampaignSceneDialoguePlan(owner, row.questId, row.sceneId), result);
    const playback = cellKeys.length > 1 ? { status: "different-original-frames" }
      : timing ? await virtualPlayback(server, owner, scenePlan, manifest, timing)
      : { status: "timing-index-not-supplied" };
    assert.deepEqual(server.get(owner, journal), saved);
    assert.deepEqual(server.get(owner, "campaignReferences"), manifest);
    return { ...base, status: "plan-verified", lines: expected.length, playback };
  } finally {
    for (const id of owned.reverse()) server.destroyActor(id);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    fixtures: { type: "string" }, out: { type: "string" }, "timing-index": { type: "string" },
    "data-dir": { type: "string", default: "/game-data" },
    addon: { type: "string", default: path.join(__dirname, "../../build/dist/server/scam_native.node") },
  } });
  assert.ok(values.fixtures && values.out, "Expected --fixtures FILE --out FILE [--timing-index FILE]");
  const fixtureFile = path.resolve(values.fixtures), out = path.resolve(values.out);
  const dataDir = path.resolve(values["data-dir"]), addon = path.resolve(values.addon);
  const fixtures = read(fixtureFile);
  await verifyFixtures(fixtures, dataDir);
  const timingFile = values["timing-index"] && path.resolve(values["timing-index"]);
  const timing = timingFile && await loadSceneTimingIndex(timingFile, { dataDir, loadOrder: masters }, masters);
  const { ScampServer } = require(addon);
  const prior = process.cwd(), temp = fs.mkdtempSync(path.join(os.tmpdir(), "skymp-scene-replay-"));
  try {
    process.chdir(temp);
    fs.mkdirSync("scripts");
    const server = new ScampServer(JSON.stringify({ port: 0, maxPlayers: 1, listenHost: "127.0.0.1",
      dataDir: temp, loadOrder: masters.map(m => path.join(dataDir, m)),
      archives: [path.join(dataDir, "Skyrim - Misc.bsa")], npcEnabled: false, offlineMode: true, logLevel: "error" }));
    server._setSelf(server);
    assert.deepEqual(server.getEspmLoadOrder(), masters);
    const rows = [], outcome = {}, playback = {};
    let verifiedLines = 0, virtualCues = 0;
    for (const [i, row] of fixtures.scenes.entries()) {
      let result;
      try { result = await replay(server, 0xff800000 + i, row, timing); }
      catch (error) { throw Error(`Scene ${row.sceneId.toString(16)} on quest ${row.questId.toString(16)}: ${error.message}`, { cause: error }); }
      rows.push(result);
      count(outcome, result.blocker?.code ?? result.status);
      if (result.playback) count(playback, result.playback.status);
      verifiedLines += result.lines ?? 0;
      virtualCues += result.playback?.cues ?? 0;
    }
    assert.equal(rows.length, fixtures.scenes.length);
    assert.ok(verifiedLines > 0, "No original scene dialogue plans verified");
    if (timing) assert.ok(virtualCues > 0, "No complete measured single-frame scene was replayed");
    const summary = { adiaQuests: fixtures.adiaQuests, representativeAutoScenes: fixtures.autoScenes,
      uniqueSpeakerCandidates: rows.length, unavailable: fixtures.unavailable, outcome, verifiedLines, playback, virtualCues };
    fs.writeFileSync(out, JSON.stringify({ kind: "seeded-running-journal-scene-replay", schemaVersion: 1,
      masters: fixtures.masters, fixturesSha256: await sha256(fixtureFile), addonSha256: await sha256(addon),
      timingIndexSha256: timingFile ? await sha256(timingFile) : null, summary, rows }, null, 2) + "\n");
    console.log(JSON.stringify(summary));
  } finally {
    process.chdir(prior);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
