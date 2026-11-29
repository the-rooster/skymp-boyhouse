"use strict";

const assert = require("node:assert/strict");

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

module.exports = { verifyDirectedPlan };
