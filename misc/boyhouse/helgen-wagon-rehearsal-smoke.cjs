"use strict";
const assert = require("node:assert/strict");

// The fixture driver gets no callbacks from this acceptance case. Two clients
// submit exactly the normal appearance, projection acknowledgements and wagon
// reports. A third connection stays in the lobby throughout.
module.exports = async ({server,packet,sleep,finishCreation,party,bystander,until}) => {
  const [host,guest] = party;
  for (const p of party) p.actor = server.getUserActor(p.user);
  const phase = "campaign:"+host.actor+":helgen";
  const journal = () => server.get(host.actor,"questJournal").quests["3372b:Skyrim.esm"];
  await finishCreation(host);
  await sleep(400);
  assert.equal(server.get(host.actor,"worldInstance"),"");
  assert.ok(!journal()?.stages?.includes(12));
  await finishCreation(guest);
  await until("both private baselines and wagon reservations",() => {
    for (const p of party) {
      const manifest = p.replica.prepared();
      if (manifest) {
        assert.equal(manifest.instance,phase);
        assert.equal(manifest.campaignOwner,host.actor);
        p.privateManifest = manifest;
        const models = p.replica.preparedBaseline().messages.filter(m => m.type === "createActor" || m.refrId);
        for (const original of [0xb9df3,0xbb970,0x654f0,0x654ef]) {
          const ref = manifest.references.find(r => r.original === original);
          assert.ok(ref && !ref.disabled && !ref.deleted && ref.copy >= 0xff000000);
          assert.ok(models.some(m => m.refrId === ref.copy),"Missing visible wagon fixture copy in baseline: "+original);
        }
        packet(p.bot,p.replica.applied(p.replica.version));
      }
    }
    return party.every(p => p.carts.some(m => m.op === "begin"));
  },16000);
  const begin = host.carts.find(m => m.op === "begin");
  const frame = (p,op,fields = {}) => p.bot.send({t:34,epoch:p.replica.packetEpoch,message:{
    t:1,contentJsonDump:JSON.stringify({customPacketType:"boyhouse.helgenCart",version:2,
      epoch:p.replica.packetEpoch,run:begin.run,op,...fields})}});
  for (const p of party) {
    const reservation = p.carts.find(m => m.op === "begin");
    assert.equal(reservation.run,begin.run);
    assert.deepEqual(reservation.seats,[{actor:host.actor,slot:1},{actor:guest.actor,slot:2}]);
    assert.equal(server.get(p.actor,"worldInstance"),phase);
    frame(p,"ready");
  }
  assert.equal(journal().stage,12);
  const poses = begin.copies.map(copy => [server.get(copy,"pos"),server.get(copy,"angle")]);
  const prisoners = [0x654f0,0x654ef].map(original => host.privateManifest.references.find(ref => ref.original === original).copy);
  const locations = prisoners.map(copy => server.get(copy,"pos"));
  assert.notDeepEqual(locations[0],locations[1]);
  for (const pos of locations) assert.ok(Math.hypot(...pos.map((v,i) => v-poses[0][0][i])) < 300);
  await until("parked host drive",() => host.carts.some(m => m.op === "drive" && m.parked === true));
  const started = performance.now();
  let sequence = 0, nextSample = 0, halted = 0;
  await until("parked seat observation, halt, and dismount",() => {
    const now = performance.now();
    if (now >= nextSample && !host.carts.some(m => m.op === "stop")) {
      frame(host,"sample",{sequence:++sequence,poses});
      nextSample = now+200;
    }
    assert.ok(!party.some(p => p.carts.some(m => m.op === "stop" && m.reason !== "arrived")));
    if (!halted && party.every(p => p.carts.some(m => m.op === "halt"))) {
      assert.ok(now-started >= 39000);
      assert.equal(journal().stage,40);
      assert.ok(guest.carts.some(m => m.op === "pose"));
      halted = now;
    }
    return party.every(p => p.carts.some(m => m.op === "stop" && m.reason === "arrived"));
  },65000);
  assert.ok(halted && performance.now()-halted >= 7500);
  assert.equal(journal().stage,50);
  assert.deepEqual(prisoners.map(copy => server.get(copy,"pos")),locations);
  for (const copy of prisoners) {
    assert.equal(server.get(copy,"isDisabled"),false);
    assert.equal(server.get(copy,"worldInstance"),phase);
  }
  assert.deepEqual(bystander.carts,[]);
  assert.equal(server.getUserActor(bystander.user),0);
  require("node:fs").writeSync(1,"Lobby, appearance, private seat reservations, parked pose stream, timed halt and dismount passed with two native clients. Both displaced NPCs remain enabled beside the wagon.\n");
};
