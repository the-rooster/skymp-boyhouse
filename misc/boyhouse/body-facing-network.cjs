"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const degrees = value => ((value % 360) + 360) % 360;

function heading(server, actor, target) {
  const from = server.getActorPos(actor), to = server.getActorPos(target);
  assert.ok(from[0] !== to[0] || from[1] !== to[1], "No authored horizontal direction");
  return {actor, target, yaw:degrees(Math.atan2(to[0]-from[0], to[1]-from[1]) * 180 / Math.PI),
    ordinaryYaw:degrees(server.get(actor, "angle")[2])};
}

async function exercise({server, sleep, players, shared, phases, scene, durations, play}) {
  const epochs = players.map(player => player.replica.packetEpoch);
  const received = [[], []];
  const drain = () => {
    for (const [i, player] of players.entries()) {
      assert.equal(server.getUserActor(player.user), player.actor);
      assert.equal(server.getPacketEpoch(player.user), epochs[i]);
      const messages = player.bot.pollCustomPackets(epochs[i]).map(JSON.parse)
        .filter(m => ["boyhouse.scenePhase", "boyhouse.sceneDialogue"].includes(m.customPacketType));
      if (i < 2) received[i].push(...messages);
      else assert.deepEqual(messages, [], i === 2 ? "Body packet leaked to outsider" : "Body packet leaked to v2 peer");
    }
  };
  let sequence = 0, runId = 0, error;
  async function expect(body, newRun = false) {
    const deadline = performance.now() + Math.max(...durations) + 5000;
    while (received.some(queue => !queue.length)) {
      if (error) throw error;
      assert.ok(performance.now() < deadline, "Missing " + body.op);
      await sleep(20);
      drain();
    }
    if (newRun) {
      const next = received[0][0].runId;
      assert.ok(Number.isSafeInteger(next) && next > runId);
      runId = next;
    }
    ++sequence;
    for (const [i, queue] of received.entries())
      assert.deepEqual(queue.shift(), {...body, customPacketType:"boyhouse.scenePhase",
        protocolVersion:3, packetEpoch:epochs[i], sequence, runId, sceneId:scene});
  }
  const headings = () => phases[0].looks.map(([, src, dst]) => heading(server, shared.get(src), shared.get(dst)));
  const phase = index => {
    const action = phases[index];
    return {op:"phase", phaseIndex:index, actionIndex:action.action, topicId:action.topic,
      speaker:shared.get(action.speaker), slotMs:durations[index],
      looks:action.looks.map(([, src, dst, faceTarget]) => ({...heading(server, shared.get(src), shared.get(dst)), faceTarget}))};
  };
  const mover = shared.get(3);
  const original = server.get(mover, "locationalData");
  const [x, y, z] = server.getActorPos(shared.get(2));
  const otherCampaign = server.get(players[2].actor, "campaignReferences").references;
  const elsewhere = otherCampaign.find(r => r.original === 0x19e12).copy;
  const untouched = server.get(elsewhere, "locationalData");
  let playback;
  function start() {
    playback = play();
    playback.finished.catch(cause => { error = cause; });
  }
  try {
    drain();
    start();
    await expect(phase(0), true);
    server.set(mover, "locationalData", {...original, pos:[x, y+128, z], rot:[0,0,90]});
    const changed = headings();
    assert.deepEqual(changed.map(h => h.yaw), [0,180]);
    assert.equal(changed[1].ordinaryYaw, 90);
    await expect({op:"facing", phaseIndex:0, headings:changed});
    playback.cancel();
    assert.equal(await playback.finished, "cancelled");
    await expect({op:"stop"});
    server.set(mover, "locationalData", original);
    await sleep(350);
    drain();
    assert.deepEqual(received, [[],[]], "Facing updates continued after cancel");

    start();
    for (let i = 0; i < phases.length; ++i) await expect(phase(i), i === 0);
    await expect({op:"stop"});
    assert.equal(await playback.finished, "completed");
    await sleep(350);
    drain();
    assert.deepEqual(received, [[],[]]);
    assert.deepEqual(server.get(mover, "locationalData"), original);
    assert.deepEqual(server.get(elsewhere, "locationalData"), untouched);
    fs.writeSync(1, JSON.stringify({kind:"body-facing-network", scene, connections:players.length,
      completedPhases:phases.length, ownerPackets:sequence, guestPackets:sequence, facingUpdatesPerMember:1,
      stopsPerMember:2, outsiderPackets:0, oldClientPackets:0}) + "\n");
  } finally { playback?.cancel(); }
}

module.exports = { exercise, heading };
