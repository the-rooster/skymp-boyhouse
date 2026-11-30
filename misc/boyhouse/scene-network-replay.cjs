"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { sceneCellKey } = require("./scene-replay-location.cjs");

// Keep a regression visible when the planner returns fewer scenes. Additional
// verified scenes and other versions of the masters can still run normally.
const baselineMasters = require("./content-baseline.json").sources;
const baselineScenes = [
  0x17f33, 0x1895c, 0x19fda, 0x26e46, 0x367ca, 0x37edb, 0x37edd, 0x3a9af, 0x3a9b1,
  0x3a9b3, 0x3a9b5, 0x46b44, 0x5a0c9, 0x5a0ca, 0x5a0cb, 0x5a267, 0x5a268,
  0x5a269, 0x5a26a, 0x5a26e, 0x5d32b, 0x5d32d, 0x5d32f, 0x717ca, 0x77f9a,
  0x78f4d, 0x8cdbc, 0x9b054, 0xd055a, 0xd055c, 0xd2c60, 0xd2c62, 0xd2c6d,
  0xdd5f0, 0xea2d4, 0xea2d6, 0x2004e19, 0x2004e1b, 0x2004e1d, 0x2004e1f, 0x2004e21,
  0x2004e23, 0x401a540, 0x401a542, 0x401a544, 0x40251f4, 0x40251f6, 0x40251f8, 0x40251fd,
  0x4025201, 0x4025203, 0x4025205, 0x402520b,
];

const baselineHeadtracking = [
  0x5a10a, 0x3dad0, 0x5fb29, 0x63eed, 0x63ef1, 0x649a3, 0xe4d76, 0x4019932,
  0x4019936, 0x401993a, 0x401993c, 0x401993e, 0x4019940, 0x4019942, 0x4019950,
  0x40214d3, 0x40214d5, 0x40214db, 0x402b995, 0x402b996,
];

const baselineMissingTiming = [0xa9576, 0x4019928, 0x401992c, 0x401992e, 0x4019930, 0x4019934, 0x401bd45, 0x402b998];
const baselineEnglishTiming = "f4435a262b43b0d49a901cf75fddcff86ed7ab6533f99cb3ad41d4370904169e";

const { values } = parseArgs({ options:{ fixtures:{type:"string"}, plans:{type:"string"}, out:{type:"string"},
  directed:{type:"boolean", default:false}, "body-facing":{type:"boolean", default:false}, "timing-index":{type:"string"} } });
assert.ok(values.fixtures && values.plans && values.out, "Expected --fixtures FILE --plans FILE --out FILE");
const fixturesBytes = fs.readFileSync(values.fixtures);
const fixtures = JSON.parse(fixturesBytes);
const plans = JSON.parse(fs.readFileSync(values.plans, "utf8"));
const directed = values.directed, bodyFacing = values["body-facing"];
assert.ok(!bodyFacing || directed, "--body-facing requires --directed");
const mode = bodyFacing ? "body-facing" : "headtrack-only";
const timingFile = values["timing-index"] && path.resolve(values["timing-index"]);
if (directed) {
  assert.ok(timingFile, "Directed network replay requires --timing-index FILE");
  assert.equal(plans.timingIndexSha256, createHash("sha256").update(fs.readFileSync(timingFile)).digest("hex"));
}
assert.equal(fixtures.schemaVersion, directed ? 2 : 1);
assert.equal(plans.kind, directed ? "seeded-running-journal-directed-scene-plan" : "seeded-running-journal-scene-replay");
assert.equal(plans.fixturesSha256, createHash("sha256").update(fixturesBytes).digest("hex"));
const binary = fs.readFileSync(path.resolve(__dirname, "../../build/dist/server/scam_native.node"));
assert.equal(plans.addonSha256, createHash("sha256").update(binary).digest("hex"));
const originals = new Map(fixtures.scenes.map(row => [row.sceneId, row]));
const groups = new Map();
let crossCellScenes = 0;
const missingTiming = [];
for (const result of plans.rows.filter(r => r.status === "plan-verified")) {
  if (directed && result.directionMode !== mode) continue;
  const row = originals.get(result.sceneId);
  assert.equal(result.questId, row.questId);
  const voiceCount = directed ? row.lines.filter(action => action.topicId > 0).length : row.lines.length;
  assert.equal(result.lines, voiceCount);
  const first = row.actors[0];
  const key = sceneCellKey(first);
  if (row.actors.some(r => sceneCellKey(r) !== key)) {
    ++crossCellScenes;
    continue;
  }
  if (directed && !result.completeTiming) {
    missingTiming.push(row.sceneId);
    continue;
  }
  assert.ok(Array.isArray(first.pos) && first.pos.length === 3 && first.pos.every(Number.isFinite));
  if (!groups.has(key)) groups.set(key, {
    cellKey:key, cellId:first.cellId, worldOrCellId:first.worldOrCellId, center:first.pos, scenes:[], directed, bodyFacing,
  });
  const looks = directed ? row.lines.filter(action => action.headtrackAliasId >= 0).length : 0;
  const turns = directed ? row.lines.filter(action => action.flags === 0x8000).length : 0;
  if (directed) {
    assert.ok(looks > 0 && row.lines.every(action => action.flags === 0 || action.flags === 0x8000));
    assert.equal(turns > 0, bodyFacing);
    assert.equal(result.looks, looks);
  }
  groups.get(key).scenes.push({ ...row, voiceCount, looks, turns });
}
assert.ok(groups.size, "No verified scenes have all original speakers in one cell");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "scene-network-groups-"));
try {
  const receipts = [];
  const failures = [];
  for (const group of groups.values()) {
    const filename = path.join(temp, group.cellKey.replace(/:/g, "_") + ".json");
    fs.writeFileSync(filename, JSON.stringify(group));
    const run = spawnSync(process.execPath, [path.join(__dirname, "protocol-smoke.cjs"), "--projection", "--dialogue"], {
      encoding:"utf8", timeout:130000, env:{ ...process.env, BOYHOUSE_SCENE_GROUP:filename, BOYHOUSE_DIALOGUE_TIMINGS:directed ? timingFile : "" },
    });
    if (run.error || run.status !== 0) {
      const detail = run.error?.message ?? (run.stdout + run.stderr);
      failures.push({cellKey:group.cellKey, cellId:group.cellId, sceneIds:group.scenes.map(row => row.sceneId), detail});
      console.error("Scene network group failed", group.cellId, detail);
      continue;
    }
    const line = run.stdout.split(/\r?\n/).find(s => s.startsWith('{"kind":"scene-network-group"'));
    assert.ok(line, "Missing network receipt for cell " + group.cellId);
    const packet = JSON.parse(line);
    const expected = group.scenes.map(row => ({sceneId:row.sceneId, questId:row.questId, lines:row.voiceCount,
      ...(directed ? {looks:row.looks} : {}), ...(bodyFacing ? {turns:row.turns} : {})}));
    assert.deepEqual(packet.scenes, expected);
    const cues = expected.reduce((n, row) => n + row.lines, 0);
    assert.equal(packet.hostCues, cues);
    assert.equal(packet.guestCues, cues);
    assert.equal(packet.outsideCues, 0);
    if (directed) {
      assert.equal(packet.hostStops, expected.length);
      assert.equal(packet.guestStops, expected.length);
      assert.equal(packet.hostLooks, expected.reduce((n, row) => n + row.looks, 0));
      assert.equal(packet.guestLooks, packet.hostLooks);
    }
    if (bodyFacing) {
      assert.equal(packet.v2GuestCues, 0);
      assert.equal(packet.hostTurns, expected.reduce((n, row) => n + row.turns, 0));
      assert.equal(packet.guestTurns, packet.hostTurns);
    }
    receipts.push({cellKey:group.cellKey, cellId:group.cellId, ...packet});
    console.log(JSON.stringify({cell:group.cellId, scenes:expected.length, cues}));
  }
  const total = (key) => receipts.reduce((n, row) => n + row[key], 0);
  const summary = { originalCells:groups.size, completedCells:receipts.length, scenes:receipts.reduce((n, row) => n + row.scenes.length, 0),
    hostCues:total("hostCues"), guestCues:total("guestCues"), outsideCues:total("outsideCues"), crossCellScenes,
    ...(directed ? { hostLooks:total("hostLooks"), guestLooks:total("guestLooks"),
      hostStops:total("hostStops"), guestStops:total("guestStops"), missingTiming } : {}) };
  if (bodyFacing) Object.assign(summary, {
    eligibleScenes: [...groups.values()].reduce((n, group) => n + group.scenes.length, 0),
    hostTurns: total("hostTurns"), guestTurns: total("guestTurns"), v2GuestCues: total("v2GuestCues"),
  });
  const report = { kind:bodyFacing ? "scene-body-facing-network-replay" : directed ? "scene-phase-network-replay" : "scene-network-replay", schemaVersion:directed ? 2 : 1,
    ...(directed ? {timingIndexSha256:plans.timingIndexSha256} : {}), fixturesSha256:plans.fixturesSha256,
    addonSha256:plans.addonSha256, summary, groups:receipts, failures };
  fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(summary));
  assert.equal(failures.length, 0, "One or more original cells failed network replay");
  const knownMasters = fixtures.masters.length === baselineMasters.length &&
    fixtures.masters.every((master, i) => master.name === baselineMasters[i].file &&
      master.sha256 === baselineMasters[i].sha256);
  if (knownMasters) {
    const passed = new Set(receipts.flatMap(group => group.scenes.map(scene => scene.sceneId)));
    if (bodyFacing && plans.timingIndexSha256 === baselineEnglishTiming)
      assert.ok(summary.scenes >= 153, "Lost same-cell, timing-complete original body-facing scenes");
    const required = bodyFacing ? [0x303f5, 0x1728a] : directed ? [...baselineHeadtracking, ...baselineMissingTiming] : baselineScenes;
    for (const sceneId of required) {
      // Other verified English indexes can cover a different subset. A planner
      // regression must still be visible even when its topic timings are absent.
      const mayLackTiming = directed && (plans.timingIndexSha256 !== baselineEnglishTiming ||
        baselineMissingTiming.includes(sceneId));
      assert.ok(passed.has(sceneId) || (mayLackTiming && missingTiming.includes(sceneId)),
        "Lost original scene network coverage for 0x" + sceneId.toString(16));
    }
  }
} finally {
  fs.rmSync(temp, {recursive:true, force:true});
}
