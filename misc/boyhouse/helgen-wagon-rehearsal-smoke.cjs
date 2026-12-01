"use strict";
const assert = require("node:assert/strict");

// Drive the rehearsal through lobby, appearance and wagon packets. Leave an
// outsider in the lobby whenever the party does not fill the server.
module.exports = async ({server,packet,sleep,finishCreation,party,bystander,until}, persistent = false) => {
  const host = party[0];
  const convoy = party.length > 4;
  for (const p of party) p.actor = server.getUserActor(p.user);
  const phase = "campaign:"+host.actor+":helgen";
  const journal = () => server.get(host.actor,"questJournal")?.quests?.["3372b:Skyrim.esm"];
  const initialQuest = journal();
  await finishCreation(host);
  if (party.length > 1) {
    await sleep(400);
    assert.equal(server.get(host.actor,"worldInstance"),"");
    assert.ok(!journal()?.stages?.includes(12));
  }
  await Promise.all(party.slice(1).map(finishCreation));
  await until("private baselines and wagon reservations",() => {
    for (const p of party) {
      const manifest = p.replica.prepared();
      if (manifest) {
        assert.equal(manifest.instance,phase);
        assert.equal(manifest.campaignOwner,host.actor);
        p.privateManifest = manifest;
        const models = p.replica.preparedBaseline().messages.filter(m => m.type === "createActor" || m.refrId);
        p.baselineModels = new Set(models.map(m => m.refrId));
        for (const original of (party.length === 1 ? [0xb9df3,0xbb970] : [0xb9df3,0xbb970,0x654f0,0x654ef])) {
          const ref = manifest.references.find(r => r.original === original);
          assert.ok(ref && !ref.disabled && !ref.deleted && ref.copy >= 0xff000000);
          assert.ok(models.some(m => m.refrId === ref.copy),"Missing visible wagon fixture copy in baseline: "+original);
        }
        packet(p.bot,p.replica.applied(p.replica.version));
      }
    }
    return party.every(p => p.carts.some(m => m.op === "begin"));
  },45000);
  const begin = host.carts.find(m => m.op === "begin");
  const cartCount = 2 + Math.max(0, Math.ceil((party.length-4)/4));
  assert.equal(begin.version,convoy ? 3 : 2);
  assert.equal(begin.copies.length,cartCount);
  assert.equal(new Set(begin.copies).size,cartCount);
  assert.deepEqual(new Set(begin.seats.map(s => s.actor)),new Set(party.map(p => p.actor)));
  for (const ref of begin.copies) {
    assert.equal(server.get(ref,"worldInstance"),phase);
    assert.equal(server.get(ref,"baseDesc"),server.getDescFromId(0x75c16));
  }
  if (convoy) {
    const positions = begin.copies.map(id => server.get(id,"pos"));
    for (const [i,pos] of positions.entries())
      for (const other of positions.slice(0,i)) assert.ok(Math.hypot(...pos.map((x,j) => x-other[j])) > 100);
    assert.equal(new Set(begin.seats.map(s => s.cart+":"+s.slot)).size,party.length);
    assert.equal(begin.seats.filter(s => s.cart < 2).length,4);
    for (let i=2; i<cartCount; i++) {
      const seats = begin.seats.filter(s => s.cart === i);
      assert.equal(seats.length,Math.min(4,party.length-4*(i-1)));
      assert.ok(seats.every(s => Number.isInteger(s.slot) && s.slot >= 0 && s.slot < 4));
    }
  }
  const frame = (p,op,fields = {}) => p.bot.send({t:34,epoch:p.replica.packetEpoch,message:{
    t:1,contentJsonDump:JSON.stringify({customPacketType:"boyhouse.helgenCart",version:begin.version,
      epoch:p.replica.packetEpoch,run:begin.run,op,...fields})}});
  for (const p of party) {
    const reservation = p.carts.find(m => m.op === "begin");
    assert.equal(reservation.run,begin.run);
    assert.deepEqual(reservation.seats,begin.seats);
    assert.deepEqual(reservation.copies,begin.copies);
    for (const ref of begin.copies.slice(2)) assert.ok(p.baselineModels.has(ref),"Missing extra wagon in private baseline");
    if (party.length === 2) assert.deepEqual(reservation.seats,[{actor:host.actor,slot:1},{actor:party[1].actor,slot:2}]);
    assert.equal(server.get(p.actor,"worldInstance"),phase);
    frame(p,"ready");
  }
  if (persistent) assert.deepEqual(journal(),initialQuest);
  else assert.equal(journal().stage,12);
  const poses = begin.copies.map(copy => [server.get(copy,"pos"),server.get(copy,"angle")]);
  if (party.length === 1) {
    assert.deepEqual(begin.seats,[{actor:host.actor,slot:0}]);
    const pos = server.get(host.actor,"pos");
    assert.ok(Math.hypot(...pos.map((v,i) => v-poses[1][0][i])) < 200);
    for (const original of [0x654f0,0x654ef,0x654ee]) {
      const copy = host.privateManifest.references.find(ref => ref.original === original).copy;
      const data = server.lookupEspmRecordById(original).record.fields.find(f => f.type === "DATA");
      const source = Buffer.from(data.data);
      const saved = server.get(copy,"pos");
      assert.ok(saved.every((v,i) => Math.abs(v-source.readFloatLE(i*4)) < 1));
    }
  }
  const prisoners = (party.length === 1 ? [] : [0x654f0,0x654ef]).map(original => host.privateManifest.references.find(ref => ref.original === original).copy);
  const locations = prisoners.map(copy => server.get(copy,"pos"));
  if (locations.length === 2) assert.notDeepEqual(locations[0],locations[1]);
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
      if (!persistent) assert.equal(journal().stage,40);
      assert.ok(party.slice(1).every(p => p.carts.some(m => m.op === "pose" && m.poses.length === cartCount)));
      halted = now;
    }
    return party.every(p => p.carts.some(m => m.op === "stop" && m.reason === "arrived"));
  },65000);
  assert.ok(halted && performance.now()-halted >= 7500);
  if (persistent) assert.deepEqual(journal(),initialQuest);
  else assert.equal(journal().stage,50);
  assert.deepEqual(prisoners.map(copy => server.get(copy,"pos")),locations);
  for (const copy of prisoners) {
    assert.equal(server.get(copy,"isDisabled"),false);
    assert.equal(server.get(copy,"worldInstance"),phase);
  }
  if (convoy) {
    const retained = () => server.findFormsByPropertyValue("private.indexed.boyhouse.parkedOverflowWagon",true);
    assert.ok(begin.copies.slice(2).every(ref => retained().includes(ref)),"Cart removed before riders could dismount");
    await until("retire extra carts after the exit animations", () => retained().length === 0,15000);
    for (const ref of begin.copies.slice(0,2)) assert.equal(server.get(ref,"isDisabled"),false);
  }
  if (bystander) {
    assert.deepEqual(bystander.carts,[]);
    assert.equal(server.getUserActor(bystander.user),0);
  }
  require("node:fs").writeSync(1,`Verified ${party.length} native riders, ${cartCount} private wagons, unique seats, pose stream, timed halt and dismount. Displaced NPCs remain enabled.\n`);
};
