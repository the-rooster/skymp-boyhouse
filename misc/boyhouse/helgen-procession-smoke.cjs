"use strict";
const assert = require("node:assert/strict");
const distance = (a,b) => Math.hypot(...a.map((n,i) => n-b[i]));

// Each peer observes server-owned movement in its native world and acknowledges
// the sequence it saw. No client can advance the convoy by sending a transform.
module.exports = async ({server,packet,finishCreation,party,bystander,until}) => {
  const host = party[0];
  const instance = "campaign:"+host.actor+":helgen";
  const journal = () => server.get(host.actor,"questJournal")?.quests?.["3372b:Skyrim.esm"];
  const before = journal();
  await Promise.all(party.map(finishCreation));
  await until("moving wagons and party-private baselines", () => {
    for (const p of party) {
      const manifest = p.replica.prepared();
      if (manifest) {
        assert.equal(manifest.instance,instance);
        const models = p.replica.preparedBaseline().messages;
        const gateOwners = models.filter(m => m.customPropsJsonDumps?.some(prop =>
          prop.propName === "helgenSharedGateCast" && prop.propValueJsonDump === "true"));
        assert.deepEqual(gateOwners.map(m => m.refrId),[p.actor],"Gate presentation is personal to its rider");
        p.visible = new Set(models.map(m => m.refrId));
        p.protectedNpcs = new Set();
        for (const m of models) {
          const marker = m.customPropsJsonDumps?.find(prop => prop.propName === "helgenProcessionNpc");
          if (marker) {
            assert.equal(JSON.parse(marker.propValueJsonDump),true);
            p.protectedNpcs.add(m.refrId);
          }
        }
        const prisonerSeats = [0x654f0,0x654ef,0x654ee];
        p.genericPrisoners = manifest.references.filter(ref => prisonerSeats.includes(ref.original)).map(ref => ref.copy);
        assert.equal(p.genericPrisoners.length,prisonerSeats.length);
        for (const [original,base] of [[0x2bfa2,0x2bf9f],[0x198ba,0x1327e]]) {
          const officer=manifest.references.find(ref => ref.original === original);
          assert.ok(officer?.disabled && !officer.deleted && officer.baseId === base && officer.kind === "actor",
            "The party should hide road officer "+original.toString(16));
          assert.equal(p.visible.has(officer.copy),false);
        }
        const ulfric = manifest.references.find(ref => ref.original === 0x1b131);
        const model = models.find(m => m.refrId === ulfric?.copy && m.customPropsJsonDumps);
        const factions = model?.customPropsJsonDumps.find(prop => prop.propName === "campaignFactions");
        assert.ok(factions,"Ulfric's private baseline must include his factions");
        const rows = JSON.parse(factions.propValueJsonDump);
        for (const id of [0xff0ab,0x50920,0x10e8ac])
          assert.ok(rows.some(f => f.factionId === id && f.rank === 0 && f.isMember),
            "The opening baseline must agree with Skyrim's DialogueWindhelm Jarl alias for "+id.toString(16));
        packet(p.bot,p.replica.applied(p.replica.version));
      }
    }
    return party.every(p => p.carts.some(m => m.op === "begin"));
  },45000);
  const begin = host.carts.find(m => m.op === "begin");
  const {copies,teams,seats,cast} = begin;
  const cartCount = 2+Math.ceil(Math.max(0,party.length-4)/4);
  assert.equal(begin.version,4);
  assert.equal(copies.length,cartCount);
  assert.equal(teams.length,cartCount);
  assert.deepEqual(new Set(seats.map(s => s.actor)),new Set(party.map(p => p.actor)));
  const actors = [...teams.flatMap(t => [t.horse,t.driver]),...cast.map(s => s.actor)];
  const all = [...copies,...actors,...seats.map(s => s.actor)];
  assert.equal(new Set(all).size,all.length);
  for (const id of all) assert.equal(server.get(id,"worldInstance"),instance);
  for (const id of actors) assert.equal(server.get(id,"isDisabled"),false);
  for (const t of teams) assert.equal(server.get(t.horse,"baseDesc"),server.getDescFromId(0xb9e1d));
  function send(p,op,fields={}) {
    p.bot.send({t:34,epoch:p.replica.packetEpoch,message:{t:1,contentJsonDump:JSON.stringify({
      customPacketType:"boyhouse.helgenCart",version:4,epoch:p.replica.packetEpoch,run:begin.run,op,...fields
    })}});
  }
  for (const p of party) {
    const reservation = p.carts.find(m => m.op === "begin");
    for (const key of ["copies","teams","seats","cast","poses","horsePoses"])
      assert.deepEqual(reservation[key],begin[key]);
    for (const id of [...copies,...actors]) assert.ok(p.visible.has(id),"Missing visible convoy model "+id);
    // Includes displaced prisoners and overflow teams. Players, wagons and
    // unrelated world actors must never inherit the procession's truce.
    assert.deepEqual(p.protectedNpcs,new Set([...p.genericPrisoners,...actors]));
    p.cursor = p.carts.length;
    p.lastSequence = 0;
    send(p,"ready");
  }
  const frames = new Map();
  const cells = new Set();
  await until("synchronized procession to Helgen and dismount", () => {
    for (const p of party) {
      while (p.cursor < p.carts.length) {
        const m = p.carts[p.cursor++];
        if (m.op === "drive") assert.equal(m.moving,true);
        if (m.op === "pose") {
          assert.ok(m.sequence > p.lastSequence);
          p.lastSequence = m.sequence;
          assert.equal(m.poses.length,cartCount);
          assert.equal(m.horsePoses.length,cartCount);
          const seen = frames.get(m.sequence);
          if (seen) {
            assert.deepEqual(m.poses,seen.poses);
            assert.deepEqual(m.horsePoses,seen.horsePoses);
          } else frames.set(m.sequence,m);
          p.lastFrame = m;
          const xy = m.poses[0][0];
          const cell = xy.slice(0,2).map(x => Math.floor(x/4096)).join(",");
          if (!cells.has(cell)) {
            for (const [i,id] of copies.entries()) {
              assert.ok(distance(server.get(id,"pos"),m.poses[i][0]) < 90,"Native wagon did not follow its route");
              assert.ok(distance(server.get(teams[i].horse,"pos"),m.horsePoses[i][0]) < 90,"Native horse fell behind");
              assert.ok(distance(server.get(teams[i].driver,"pos"),m.poses[i][0]) < 90,"Native driver fell behind");
            }
            cells.add(cell);
          }
          send(p,"seen",{sequence:m.sequence});
        }
        if (m.op === "halt") p.halted = true;
        if (m.op === "stop") {
          assert.equal(m.reason,"arrived");
          assert.ok(p.halted && p.lastSequence > 5);
          p.stopped = true;
        }
      }
    }
    if (bystander) assert.deepEqual(bystander.carts,[]);
    return party.every(p => p.stopped);
  },220000);
  assert.ok(cells.size >= 3,"Expected travel across multiple Tamriel cells");
  const final = host.lastFrame;
  assert.ok(distance(final.horsePoses[0][0],[20853,-79361,8599]) < 100,"Lead horse missed the Helgen gate approach");
  for (let i=0;i<cartCount;i++) {
    assert.ok(distance(begin.poses[i][0],final.poses[i][0]) > 6000);
    assert.ok(distance(begin.horsePoses[i][0],final.horsePoses[i][0]) > 6000);
    assert.ok(distance(final.horsePoses[i][0],final.poses[i][0]) > 275);
  }
  assert.deepEqual(journal(),before);
  require("node:fs").writeSync(1,`Verified ${party.length} riders, ${cartCount} horse-drawn wagons and drivers, ${cells.size} Tamriel cells, and dismount outside Helgen.\n`);
  return new Map(seats.map(s => [s.actor,final.poses[s.cart][0]]));
};
