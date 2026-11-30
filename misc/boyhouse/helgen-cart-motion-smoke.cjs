"use strict";

const assert = require("node:assert/strict");

module.exports = async function run({server,login,acknowledge,finishCreation,command,sleep}) {
  const area = "helgen_cart_test", originals = [0xb9df3,0xbb970];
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
  const copies = originals.map(original => server.getIdFromDesc(allocations[server.getDescFromId(original)]));
  for (const copy of copies) {
    assert.ok(copy >= 0xff000000);
    assert.equal(server.get(copy,"worldInstance"),"campaign:"+host.actor+":"+area);
    assert.equal(server.get(copy,"baseDesc"),"75c16:Skyrim.esm");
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
  const report = (p,op,fields = {},epoch = p.replica.packetEpoch) => p.bot.send({t:34,epoch,message:{
    t:1,contentJsonDump:JSON.stringify({customPacketType:"boyhouse.helgenCart",version:1,
      run:host.run,epoch:p.replica.packetEpoch,op,...fields}),
  }});
  const timer = server.beginHelgenCartMotion(host.actor);
  await sleep(120);
  for (const p of [host,guest]) {
    const [begin] = drain(p);
    assert.equal(begin.op,"begin");
    assert.deepEqual(begin.copies,copies);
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
  await command(host,{action:"kick",target:guest.actor});
  await acknowledge(guest);
  report(host,"sample",{sequence:2,poses});
  await sleep(450);
  assert.ok(drain(host).some(m => m.op === "stop"));
  assert.deepEqual(drain(guest),[]);
  timer.cancel();
  require("node:fs").writeSync(1,
    "Private cart transport: genuine copy bindings, two released party epochs, host-only poses, outsider exclusion and guest revocation passed. Renderer not exercised.\n");
};
