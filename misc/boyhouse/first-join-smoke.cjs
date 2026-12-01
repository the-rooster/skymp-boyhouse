"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {readSavedForms} = require("./inspect-saved-forms.cjs");
const ride = require("./helgen-procession-smoke.cjs");

// Each mode boots a new server process on the same disposable world.sqlite3.
module.exports = async (fixture, mode) => {
  const {server,packet,party,bystander,until} = fixture;
  const leader = party[0];
  for (const member of party) member.actor = server.getUserActor(member.user);
  const evidence = "first-join-return.json";
  if (mode === "interrupt" || mode === "cancel") {
    await fixture.finishCreation(leader);
    await until("persisted character before boarding", () => {
      const manifest = leader.replica.prepared();
      if (manifest) packet(leader.bot,leader.replica.applied(leader.replica.version));
      if (!leader.carts.some(p => p.op === "begin")) return false;
      const key = server.getDescFromId(leader.actor);
      return !!readSavedForms("world.sqlite3",[key]).get(key)?.appearanceDump;
    },20000);
    if (mode === "cancel") {
      const begin = leader.carts.find(p => p.op === "begin");
      leader.bot.send({t:34,epoch:leader.replica.packetEpoch,message:{t:1,contentJsonDump:JSON.stringify({
        customPacketType:"boyhouse.helgenCart",version:begin.version,run:begin.run,epoch:begin.epoch,op:"failed",
      })}});
      await until("failed seating to return the player to the shared road", () => {
        const manifest = leader.replica.prepared();
        if (manifest) {
          assert.equal(manifest.instance,"");
          packet(leader.bot,leader.replica.applied(leader.replica.version));
        }
        return leader.replica.ready && !server.getGameplayBlocked(leader.user) &&
          server.get(leader.actor,"worldInstance") === "" &&
          server.get(leader.actor,"private.boyhouse.helgenWagonArrival")?.status === "pending";
      },15000);
      assert.ok(server.get(leader.actor,"appearance"));
      assert.equal(server.getUserActor(bystander.user),0);
      return;
    }
    // End this server process before any renderer accepts its seat. The next
    // process must recognize this named character as still needing the wagon.
    fs.writeFileSync("first-join-interrupted.json",JSON.stringify(leader.actor));
    return;
  }
  const saved = ["return","mixed"].includes(mode) ? JSON.parse(fs.readFileSync(evidence,"utf8")) : undefined;
  if (mode === "first") assert.equal(leader.actor,JSON.parse(fs.readFileSync("first-join-interrupted.json","utf8")));
  function savedJournal() {
    const journal = server.get(leader.actor,"questJournal");
    if (!journal) return journal;
    // The projection epoch belongs to the current connection and changes on restart.
    const {contextEpoch,...campaign} = journal;
    return campaign;
  }
  function checkReturningCharacter() {
    assert.equal(leader.actor,saved.actor);
    assert.deepEqual(server.get(leader.actor,"locationalData"),saved.location);
    assert.deepEqual(server.get(leader.actor,"appearance"),saved.appearance);
    assert.deepEqual(savedJournal(),saved.journal);
    assert.equal(server.get(leader.actor,"worldInstance"),"");
    assert.deepEqual(leader.carts,[]);
  }
  if (saved) checkReturningCharacter();
  if (mode === "return") return;

  const riders = mode === "mixed" ? party.slice(1) : party;
  const landings = await ride({...fixture,party:riders});
  await until("riders returned to the persistent shared world", () => {
    for (const rider of riders) {
      const incoming = rider.replica.prepared();
      if (incoming) {
        assert.equal(incoming.instance,"");
        const models=rider.replica.preparedBaseline().messages;
        assert.deepEqual(models.filter(m => m.customPropsJsonDumps?.some(prop =>
          prop.propName === "helgenSharedGateCast" && prop.propValueJsonDump === "true")).map(m=>m.refrId),[rider.actor]);
        assert.ok(!models.some(m =>
          m.customPropsJsonDumps?.some(prop => prop.propName === "helgenProcessionNpc")),
          "A temporary wagon combat restriction survived the return to the shared road");
        packet(rider.bot,rider.replica.applied(rider.replica.version));
      }
    }
    return riders.every(p => p.replica.ready && !server.getGameplayBlocked(p.user) &&
      server.get(p.actor,"worldInstance") === "");
  },25000);
  for (const p of riders) {
    const position = server.get(p.actor,"pos");
    assert.ok(Math.hypot(...position.map((v,i) => v-landings.get(p.actor)[i])) < 220,
      "A rider was not dismounted near their final wagon");
  }
  for (const member of party)
    member.bot.send({t:34,epoch:member.replica.packetEpoch,message:{t:1,
      contentJsonDump:JSON.stringify({customPacketType:"boyhouse.instance",action:"status"})}});
  const expectedParty = party.length > 1 ? party.map(p => p.actor) : [];
  await until("original party after dismount", () => party.every(p => p.party?.members?.length === expectedParty.length));
  for (const member of party) {
    assert.equal(member.party.leader,expectedParty.length ? leader.actor : null);
    assert.deepEqual(new Set(member.party.members),new Set(expectedParty));
  }
  if (bystander) assert.equal(server.getUserActor(bystander.user),0);
  if (mode === "convoy") return;
  if (saved) {
    checkReturningCharacter();
    return;
  }
  // Give the veteran an unmistakable location outside Helgen before restarting.
  const location = {...server.get(leader.actor,"locationalData"),pos:[133857,-61130,14662]};
  server.set(leader.actor,"locationalData",location);
  const key = server.getDescFromId(leader.actor);
  await until("saved position committed to SQLite", () => {
    const row = readSavedForms("world.sqlite3",[key]).get(key);
    return row && row.position?.every((v,i) => v === location.pos[i]);
  },20000);
  fs.writeFileSync(evidence,JSON.stringify({actor:leader.actor,location:server.get(leader.actor,"locationalData"),
    appearance:server.get(leader.actor,"appearance"),journal:savedJournal()}));
};
