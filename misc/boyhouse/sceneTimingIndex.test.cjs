"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { loadSceneTimingIndex } = require("../../skymp5-server/ts/campaign/sceneTimingIndex");

test("dialogue timing metadata must match the actual winning plugin load order and bytes", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-timing-"));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const names = ["First.esm", "Override.esp"];
  const hash = s => createHash("sha256").update(s).digest("hex");
  for (const name of names) fs.writeFileSync(path.join(dir, name), name);
  const index = { schemaVersion:1, language:"en", topics:{"1:First.esm":1200},
    sources:[...names.map(file => ({file, sha256:hash(file)})), {file:"Voices_en0.bsa", sha256:hash("voices")}] };
  const file = path.join(dir, "timing.json");
  fs.writeFileSync(file, JSON.stringify(index));
  const settings = { dataDir:dir, loadOrder:[names[0], path.join(dir, names[1])] };
  const loaded = await loadSceneTimingIndex(file, settings, names);
  assert.deepEqual(loaded, index);
  assert.throws(() => { loaded.topics["1:First.esm"] = 0; }, TypeError);
  assert.throws(() => { loaded.sources[0].file = "Other.esm"; }, TypeError);
  fs.writeFileSync(file, JSON.stringify({ ...index, topics: { ...index.topics, "bad": 9 } }));
  await assert.rejects(loadSceneTimingIndex(file, settings, names), /Invalid scene topic duration/);
  const report = { schemaVersion: 1, language: "en", sources: index.sources,
    kind: "english-encoded-response-sequences", sequences: {} };
  fs.writeFileSync(file, JSON.stringify(report));
  await assert.rejects(loadSceneTimingIndex(file, settings, names), /Invalid English scene timing index/);
  fs.writeFileSync(file, JSON.stringify(index));
  await assert.rejects(loadSceneTimingIndex(file, settings, [...names].reverse()), /load order/);
  fs.writeFileSync(path.join(dir, names[1]), "different winning data");
  await assert.rejects(loadSceneTimingIndex(file, settings, names), /source differs/);
});
