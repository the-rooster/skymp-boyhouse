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

async function verifyFixtures(data, dataDir, directed) {
  assert.equal(data.schemaVersion, directed ? 2 : 1);
  assert.equal(data.kind, directed ? "adia-directed-scene-fixtures" : "adia-unique-speaker-replay-fixtures");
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

// Read the actual winning SCEN subrecord stream independently of the fixture
// reader. INAM/HTID/ALID/flags are local numbers, never load-order FormIDs.
function verifyDirectionFields(server, row) {
  let action = null;
  const actions = [];
  const fields = server.lookupEspmRecordById(row.sceneId).record.fields;
  for (const field of fields) {
    const data = Buffer.from(field.data);
    if (field.type === "ANAM") {
      if (data.length) {
        assert.equal(action, null);
        action = { flags: 0, headtrackAliasId: -1 };
      } else {
        assert.ok(action);
        actions.push(action);
        action = null;
      }
    } else if (action) {
      if (field.type === "INAM") action.index = data.readUInt32LE();
      if (field.type === "ALID") action.aliasId = data.readInt32LE();
      if (field.type === "FNAM") action.flags = data.readUInt32LE();
      if (field.type === "HTID") action.headtrackAliasId = data.readInt32LE();
    }
  }
  assert.equal(action, null);
  assert.deepEqual(actions, row.lines.map(({index, aliasId, flags, headtrackAliasId}) =>
    ({index, aliasId, flags, headtrackAliasId})));
}

function competingVoices(row) {
  const voiced = row.lines.filter(a => a.type === 0 && a.topicId && a.hasResponse);
  return voiced.some((a, i) => voiced.slice(i + 1).some(b =>
    a.phase <= b.endPhase && b.phase <= a.endPhase));
}

function verifyDirectedPlan(server, owner, row, copies, plan) {
  const roleById = new Map(row.actors.map(r => [r.aliasId, r]));
  function actor(id) {
    const role = roleById.get(id);
    assert.ok(role, "Unknown authored actor role");
    const ref = copies.get(role.originalId);
    assert.ok(ref?.kind === "actor" && !ref.disabled && !ref.deleted && ref.copy >= 0xff000000);
    assert.equal(server.get(ref.copy, "worldInstance"), server.get(owner, "worldInstance"));
    return {alias: id, form: role.originalId, copy: ref.copy};
  }
  const phases = new Map();
  for (const action of row.lines) {
    assert.equal(action.type, 0);
    assert.equal(action.endPhase, action.phase);
    assert.ok(action.flags === 0 || action.flags === 0x8000);
    if (!phases.has(action.phase)) phases.set(action.phase, []);
    phases.get(action.phase).push(action);
  }
  const expected = [...phases.entries()].sort(([a], [b]) => a - b).map(([phase, actions]) => {
    const topics = actions.filter(a => a.topicId);
    assert.equal(topics.length, 1, "A verified phase must contain exactly one voiced topic");
    const voice = topics[0];
    assert.ok(voice.hasResponse, "The topic has no live winning INFO");
    const speaker = actor(voice.aliasId);
    const looks = [];
    const sources = new Set();
    for (const a of [...actions].sort((a, b) => a.index - b.index)) {
      if (a.headtrackAliasId < 0) {
        assert.ok(a.topicId && a.flags === 0);
        continue;
      }
      const from = actor(a.aliasId), to = actor(a.headtrackAliasId);
      assert.notEqual(from.copy, to.copy);
      assert.ok(!sources.has(from.copy));
      sources.add(from.copy);
      looks.push({index: a.index, actorAliasId: from.alias, actorFormId: from.form,
        actorCopyId: from.copy, targetAliasId: to.alias, targetFormId: to.form,
        targetCopyId: to.copy, faceTarget: a.flags === 0x8000});
    }
    return {index: voice.index, phase, speakerAliasId: speaker.alias, speakerFormId: speaker.form,
      speakerCopyId: speaker.copy, topicId: voice.topicId, looks};
  });
  assert.ok(expected.length);
  assert.deepEqual(plan, {version: 2, sceneId: row.sceneId, questId: row.questId, lines: expected});
  return expected;
}

async function replay(server, owner, row, timing, directed) {
  validateRecords(server, row);
  if (directed) verifyDirectionFields(server, row);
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
    const query = () => directed ? server.getCampaignSceneDialoguePlanV2(owner, row.questId, row.sceneId)
      : server.getCampaignSceneDialoguePlan(owner, row.questId, row.sceneId);
    const result = query();
    const { scenePlan, blocker } = result;
    if (blocker) {
      assert.equal(scenePlan, null);
      assert.match(blocker.code, /^scene\./);
      assert.equal(typeof blocker.detail, "string");
      assert.deepEqual(server.get(owner, journal), saved);
      return { ...base, status: "planner-blocked", blocker };
    }
    assert.equal(blocker, null);
    if (directed) {
      const phases = verifyDirectedPlan(server, owner, row, copies, scenePlan);
      const looks = phases.flatMap(p => p.looks);
      const directionMode = looks.some(l => l.faceTarget) ? "body-facing"
        : looks.length ? "headtrack-only" : "voice-only";
      assert.deepEqual(query(), result);
      assert.deepEqual(server.get(owner, journal), saved);
      assert.deepEqual(server.get(owner, "campaignReferences"), manifest);
      return { ...base, status: "plan-verified", lines: phases.length, directionMode,
        looks: looks.length, phases, completeTiming: timing ? phases.every(p =>
          timing.topics[server.getDescFromId(p.topicId)] !== undefined) : null };
    }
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
    directed: { type: "boolean", default: false },
    fixtures: { type: "string" }, out: { type: "string" }, "timing-index": { type: "string" },
    "data-dir": { type: "string", default: "/game-data" },
    addon: { type: "string", default: path.join(__dirname, "../../build/dist/server/scam_native.node") },
  } });
  assert.ok(values.fixtures && values.out, "Expected --fixtures FILE --out FILE [--timing-index FILE]");
  const fixtureFile = path.resolve(values.fixtures), out = path.resolve(values.out);
  const dataDir = path.resolve(values["data-dir"]), addon = path.resolve(values.addon);
  const fixtures = read(fixtureFile);
  await verifyFixtures(fixtures, dataDir, values.directed);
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
    if (values.directed)
      for (const row of fixtures.skipped) verifyDirectionFields(server, row);
    const rows = [], outcome = {}, playback = {};
    let verifiedLines = 0, virtualCues = 0;
    for (const [i, row] of fixtures.scenes.entries()) {
      let result;
      try { result = await replay(server, 0xff800000 + i, row, timing, values.directed); }
      catch (error) { throw Error(`Scene ${row.sceneId.toString(16)} on quest ${row.questId.toString(16)}: ${error.message}`, { cause: error }); }
      rows.push(result);
      count(outcome, result.blocker?.code ?? result.status);
      if (result.playback) count(playback, result.playback.status);
      verifiedLines += result.lines ?? 0;
      virtualCues += result.playback?.cues ?? 0;
    }
    assert.equal(rows.length, fixtures.scenes.length);
    assert.ok(verifiedLines > 0, "No original scene dialogue plans verified");
    if (timing && !values.directed) assert.ok(virtualCues > 0, "No complete measured single-frame scene was replayed");
    const summary = { adiaQuests: fixtures.adiaQuests, representativeAutoScenes: fixtures.autoScenes,
      uniqueSpeakerCandidates: rows.length, unavailable: fixtures.unavailable, outcome, verifiedLines, playback, virtualCues };
    if (values.directed) {
      const verified = rows.filter(r => r.status === "plan-verified");
      const competing = [...fixtures.scenes, ...fixtures.skipped].filter(competingVoices);
      const verifiedIds = new Set(verified.map(r => r.sceneId));
      assert.ok(competing.every(r => !verifiedIds.has(r.sceneId)));
      const modes = { "voice-only": 0, "headtrack-only": 0, "body-facing": 0 };
      for (const row of verified) ++modes[row.directionMode];
      const baseline = require("./content-baseline.json").sources;
      if (baseline.length === fixtures.masters.length &&
          fixtures.masters.every((m, i) => m.name === baseline[i].file && m.sha256 === baseline[i].sha256)) {
        assert.equal(rows.find(r => r.sceneId === 0xe4d76)?.directionMode, "headtrack-only");
        assert.equal(rows.find(r => r.sceneId === 0x1728a)?.directionMode, "body-facing");
        assert.ok(competing.some(r => r.sceneId === 0x26245));
      }
      summary.directions = { modes, verifiedLooks: verified.reduce((n, r) => n + r.looks, 0),
        authoredConcurrentVoiceScenes: competing.length, scenesWithUnfilledFixtureRoles: fixtures.skipped.length,
        bindingBlockers: rows.filter(r => ["scene.speaker-binding", "scene.speaker-copy",
          "scene.speaker-role", "scene.look-target"].includes(r.blocker?.code)).length };
    }
    const kind = values.directed ? "seeded-running-journal-directed-scene-plan" : "seeded-running-journal-scene-replay";
    fs.writeFileSync(out, JSON.stringify({ kind, schemaVersion: values.directed ? 2 : 1,
      masters: fixtures.masters, fixturesSha256: await sha256(fixtureFile), addonSha256: await sha256(addon),
      timingIndexSha256: timingFile ? await sha256(timingFile) : null, summary, rows }, null, 2) + "\n");
    console.log(JSON.stringify(summary));
  } finally {
    process.chdir(prior);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
