"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const {createProcessionRoute,landingAt} = require("../../skymp5-server/ts/campaign/helgenProcessionRoute");
const distance = (a,b) => Math.hypot(...a.map((value,i) => value-b[i]));

test("the road keeps two to nine teams apart, within loaded cells, and dismounts on distinct road positions", () => {
  for (let count=2;count<=9;count++) {
    const route = createProcessionRoute(count);
    const start = route.frame(0);
    const end = route.frame(route.durationMs);
    assert.deepEqual(route.frame(-100),start);
    assert.deepEqual(route.frame(route.durationMs+100),end);
    assert.throws(() => landingAt(start.poses[0],0),/dismount/);
    let previous = start;
    for (let t=500;t<=route.durationMs;t+=500) {
      const next = route.frame(t);
      const all = [...next.poses,...next.horsePoses];
      for (const axis of [0,1]) {
        const cells = all.map(([pos]) => Math.trunc(pos[axis]/4096));
        assert.ok(Math.max(...cells)-Math.min(...cells) <= 2);
      }
      for (let i=0;i<count;i++) {
        assert.ok(distance(previous.poses[i][0],next.poses[i][0]) < 95);
        assert.ok(distance(next.poses[i][0],next.horsePoses[i][0]) > 300);
        if (i) assert.ok(distance(next.horsePoses[i][0],next.poses[i-1][0]) > 395);
      }
      previous = next;
    }
    const spots = new Set();
    for (const [i,pose] of end.poses.entries()) {
      assert.ok(distance(start.poses[i][0],pose[0]) > 6000);
      for (let slot=0;slot<4;slot++) {
        const landing = landingAt(pose,slot);
        assert.equal(landing.cellOrWorldDesc,"3c:Skyrim.esm");
        assert.ok(distance(pose[0],landing.pos)<140);
        spots.add(landing.pos.join(","));
      }
    }
    assert.equal(spots.size,count*4);
  }
});
