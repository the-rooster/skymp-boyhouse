"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { sceneCellKey } = require("./scene-replay-location.cjs");

test("indoor placements use their original CELL regardless of coordinates", () => {
  assert.equal(sceneCellKey({ cellId: 30, worldOrCellId: 30, pos: [-4500, 5000, 0] }), "i:30");
});

test("exterior placements use the worldspace and signed XY grid, even in a persistent CELL", () => {
  const role = { cellId: 30, worldOrCellId: 60, pos: [-0.125, 4096, -50] };
  assert.equal(sceneCellKey(role), "e:60:-1:1");
  assert.equal(sceneCellKey({ ...role, cellId: 31 }), "e:60:-1:1");
  assert.equal(sceneCellKey({ ...role, pos: [-4096, 4095.9, 999] }), "e:60:-1:0");
  assert.equal(sceneCellKey({ ...role, pos: [-4096.1, 4096, 0] }), "e:60:-2:1");
  assert.equal(sceneCellKey({ ...role, worldOrCellId: 61 }), "e:61:-1:1");
});

test("missing, dynamic and malformed placements fail", () => {
  const role = { cellId: 30, worldOrCellId: 60, pos: [0, 0, 0] };
  for (const invalid of [{ cellId: 0 }, { worldOrCellId: 0xff000001 }, { pos: [0, NaN, 3] }, { pos: [] }])
    assert.throws(() => sceneCellKey({ ...role, ...invalid }), /Expected/);
});
