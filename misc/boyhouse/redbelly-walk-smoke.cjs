"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");

const interval = 140; // The normal SkyMP sender samples movement at most every 130 ms.
const runSpeed = 180;
const distance = (a, b) => Math.hypot(...a.map((v,i) => v - b[i]));

function createWalker(server, sleep, routeFile, acknowledge) {
  const routes = JSON.parse(fs.readFileSync(routeFile, "utf8"));
  let accepted = 0;
  async function follow(player, world, route) {
    let last = server.getActorPos(player.actor);
    const idx = server.get(player.actor, "idx");
    assert.ok(distance(last, route[0]) <= 96, "Traveler is outside the starting navigation triangle");
    for (const destination of route) {
      const length = distance(last, destination);
      if (length < 0.1) continue;
      const from = last;
      const steps = Math.ceil(length / (runSpeed * interval / 1000));
      const speed = length / steps / (interval / 1000);
      const yaw = (360 + Math.atan2(destination[0] - from[0], destination[1] - from[1]) * 180 / Math.PI) % 360;
      for (let i = 1; i <= steps; ++i) {
        await sleep(interval);
        assert.equal(server.getActorCellOrWorld(player.actor), world);
        if (server.getGameplayBlocked(player.user)) await acknowledge(player);
        const pos = from.map((v,k) => v + (destination[k]-v)*i/steps);
        const sample = () => player.bot.send({t:34, epoch:player.replica.packetEpoch, message:{t:2, idx, data:{
          worldOrCell:world, pos, rot:[0,0,yaw], direction:0, healthPercentage:server.get(player.actor,"percentages").health,
          speed, runMode:speed >= 150 ? "Running" : "Walking", isInJumpState:false, isSneaking:false,
          isBlocking:false, isWeapDrawn:false, isDead:false,
        }}});
        const deadline = Date.now() + 6000;
        sample();
        let nextSample = Date.now() + interval;
        while (distance(server.getActorPos(player.actor), pos) > 0.05) {
          assert.equal(server.getActorCellOrWorld(player.actor), world);
          assert.ok(Date.now() < deadline, "Server declined a same-cell movement waypoint " +
            JSON.stringify({world, pos, actual: server.getActorPos(player.actor), phase: server.get(player.actor, "worldInstance")}));
          // The first movement sample after a server teleport may receive a correction.
          if (Date.now() >= nextSample) {
            if (server.getGameplayBlocked(player.user)) await acknowledge(player);
            sample();
            nextSample = Date.now() + interval;
          }
          await sleep(15);
        }
        ++accepted;
        last = pos;
      }
    }
  }
  return {
    async walk(players, world, name, leg = 0) {
      assert.ok(routes[name]?.[leg]?.length, "Missing navigation path");
      await Promise.all(players.map(p => follow(p, world, routes[name][leg])));
    },
    count: () => accepted,
  };
}
module.exports = {createWalker};
