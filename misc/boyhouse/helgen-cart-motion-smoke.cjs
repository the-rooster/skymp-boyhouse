"use strict";

const assert = require("node:assert/strict");

module.exports = async function run({server,login,acknowledge,finishCreation,command,sleep}) {
  const staged = process.env.BOYHOUSE_HELGEN_SEAT_STAGES === "1";
  const area = staged ? "helgen" : "helgen_cart_test";
  const plan = JSON.parse(require("node:fs").readFileSync(process.env.BOYHOUSE_HELGEN_CART_MOTION, "utf8"));
  const carts = plan.wagons.map(wagon => wagon.cart.original);
  const prisoners = plan.rideSubstitutions;
  assert.deepEqual(prisoners.map(slot => slot.alias), [42,43,44]);
  const originals = [...carts, ...prisoners.map(slot => slot.original)];
  const people = [];
  for (let i = 0; i < 3; ++i) {
    const p = await login(63001+i,"cart-motion-"+i);
    await acknowledge(p);
    await finishCreation(p);
    people.push(p);
  }
  const [host,guest,outsider] = people;
  server.set(host.actor,"campaignReferences",{instanceArea:area,references:originals,encounterLevel:1});
  const allocations = server.get(host.actor,"private.boyhouse.referenceAllocations").copies;
  const privateId = original => server.getIdFromDesc(allocations[server.getDescFromId(original)]);
  const copies = carts.map(privateId);
  for (const original of originals) {
    const copy = privateId(original);
    assert.ok(copy >= 0xff000000);
    assert.equal(server.get(copy,"worldInstance"),"campaign:"+host.actor+":"+area);
    const base = prisoners.find(slot => slot.original === original)?.base ?? plan.wagons[0].cart.base;
    assert.equal(server.get(copy,"baseDesc"),server.getDescFromId(base));
    server.set(copy,"isDisabled",false); // Only copies in this fresh test database.
  }
  await command(host,{action:"enter",area});
  await acknowledge(host);
  await command(host,{action:"invite",target:guest.actor});
  await command(guest,{action:"accept",leader:host.actor});
  await command(guest,{action:"enter",area,owner:host.actor});
  await acknowledge(guest);
  const origin = copies.map(copy => server.get(copy,"pos"));
  const drain = p => p.bot.pollCustomPackets(p.replica.packetEpoch).map(JSON.parse)
    .filter(m => m.customPacketType === "boyhouse.helgenCart");
  async function take(p, op) {
    for (let i = 0; i < 50; ++i) {
      const packet = drain(p).find(candidate => candidate.op === op);
      if (packet) return packet;
      await sleep(80);
    }
    throw Error("Timed out waiting for wagon " + op);
  }
  const prisonerState = () => prisoners.map(slot => {
    const copy = privateId(slot.original);
    return {copy, position:server.get(copy,"pos"), disabled:server.get(copy,"isDisabled")};
  });
  const beforeRide = prisonerState();
  const report = (p,op,fields = {},epoch = p.replica.packetEpoch) => p.bot.send({t:34,epoch,message:{
    t:1,contentJsonDump:JSON.stringify({customPacketType:"boyhouse.helgenCart",version:2,
      run:host.run,epoch:p.replica.packetEpoch,op,...fields}),
  }});
  let timer;
  const stage = index => server.set(host.actor,"questCommand",{quest:plan.quest,op:"setStage",index});
  if (staged) {
    // Exercise the normal stage observer using a disposable native journal.
    // Original MQ101 fragments and renderer behavior are covered separately.
    server.set(host.actor,"private.boyhouse.questAdapters",[server.getDescFromId(plan.quest)]);
    stage(10);
    await sleep(350);
    assert.deepEqual(drain(host),[]);
    stage(12);
  } else {
    timer = server.beginHelgenCartMotion(host.actor);
  }
  for (const p of [host,guest]) {
    const begin = await take(p,"begin");
    assert.equal(begin.op,"begin");
    assert.deepEqual(begin.copies,copies);
    assert.equal(begin.version,2);
    assert.deepEqual(begin.seats,[{actor:host.actor,slot:1},{actor:guest.actor,slot:2}]);
    assert.deepEqual(prisonerState(),beforeRide);
    assert.equal(begin.epoch,p.replica.packetEpoch);
    p.run = begin.run;
    assert.equal(p.run,host.run);
    report(p,"ready");
  }
  await sleep(170);
  assert.equal(drain(host).filter(m => m.op === "drive").length,1);
  const poses = origin.map(pos => [[pos[0]+2,pos[1],pos[2]],[0,0,20]]);
  report(guest,"sample",{sequence:1,poses});
  report(outsider,"sample",{sequence:1,poses});
  report(host,"sample",{sequence:1,poses},"a".repeat(32));
  await sleep(100);
  assert.deepEqual(drain(guest),[]);
  report(host,"sample",{sequence:1,poses});
  await sleep(140);
  const [broadcast] = drain(guest);
  assert.equal(broadcast.op,"pose");
  assert.equal(broadcast.epoch,guest.replica.packetEpoch);
  assert.deepEqual(broadcast.poses,poses);
  assert.equal(drain(host).some(m => m.op === "ack" && m.sequence === 1),true);
  assert.deepEqual(drain(outsider),[]);
  assert.deepEqual(copies.map(copy => server.get(copy,"pos")),origin);
  if (staged) {
    report(guest,"arrive");
    await sleep(160);
    assert.deepEqual(drain(host),[]);
    stage(40);
    for (const p of [host,guest]) await take(p,"halt");
    assert.deepEqual(drain(outsider),[]);
    stage(50);
    for (const p of [host,guest]) assert.equal((await take(p,"stop")).reason,"arrived");
    assert.deepEqual(prisonerState(),beforeRide);
    assert.deepEqual(drain(outsider),[]);
    assert.throws(() => server.beginHelgenCartMotion(host.actor));
    require("node:fs").writeSync(1,"Original MQ101 journal stages 12, 40 and 50 seated, stopped and released both assigned riders; all three private NPCs retained their identities and positions.\n");
    return;
  }
  // Only the isolated gamemode can take this shortcut. The actual MQ101 lane
  // above leaves repositioning and ExitCart events to the original aliases.
  assert.equal(timer.arrive(),true);
  for (const p of [host,guest]) assert.equal((await take(p,"stop")).reason,"arrived");
  const afterArrival = prisonerState();
  for (let i = 0; i < 2; ++i) {
    assert.equal(afterArrival[i].copy,beforeRide[i].copy);
    assert.equal(afterArrival[i].disabled,false);
    assert.deepEqual(afterArrival[i].position,prisoners[i].arrivalMarker.position);
  }
  assert.deepEqual(afterArrival[2],beforeRide[2]);
  timer = server.beginHelgenCartMotion(host.actor);
  for (const p of [host,guest]) {
    p.run = (await take(p,"begin")).run;
    assert.equal(p.run,host.run);
    report(p,"ready");
  }
  await take(host,"drive");
  await command(host,{action:"kick",target:guest.actor});
  await acknowledge(guest);
  report(host,"sample",{sequence:2,poses});
  await sleep(450);
  assert.ok(drain(host).some(m => m.op === "stop"));
  assert.deepEqual(drain(guest),[]);
  assert.deepEqual(prisonerState(),afterArrival);
  timer.cancel();
  require("node:fs").writeSync(1,
    "Private cart transport passed seat assignment, displaced prisoner landing, outsider exclusion and guest revocation. Renderer not exercised.\n");
};
