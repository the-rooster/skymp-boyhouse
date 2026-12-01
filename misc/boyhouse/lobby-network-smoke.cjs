"use strict";

const assert = require("node:assert/strict");
const { WorldProjectionReplica } = require("../../skymp5-client/src/campaign/worldProjection.ts");

// The same login, custom packets and gameplay gate used by the Windows client.
async function run({ server, packet, sleep, finishCreation, rehearsal = false }) {
  const onboarding = process.env.BOYHOUSE_FIRST_JOIN_TEST;
  const size = rehearsal || onboarding === "convoy" ? Number(process.env.BOYHOUSE_WAGON_PARTY || 2) : ["return","interrupt","cancel"].includes(onboarding) ? 1 : 2;
  const players = [];
  async function join(profile, processionVersion = 2) {
    const bot = server.createBot(true);
    await sleep(50);
    const session = "lobby-smoke-" + profile;
    const p = { bot, user: bot.getUserId(), replica: new WorldProjectionReplica(), errors: [], carts:[] };
    p.replica.begin(session);
    players.push(p);
    packet(bot, { customPacketType: "boyhouse.projection", protocolVersion: 2, action: "hello", sessionId: session,
      ...(rehearsal || onboarding ? {helgenCartVersion:2, ...(size > 4 ? {helgenConvoyVersion:1} : {})} : {}),
      ...(onboarding ? {helgenProcessionVersion:processionVersion} : {}) });
    packet(bot, { customPacketType: "loginWithSkympIo", gameData: { profileId: profile } });
    return p;
  }
  async function until(description, condition, timeLimit = 6000) {
    const deadline = performance.now()+timeLimit;
    while (performance.now() < deadline) {
      for (const p of players) {
        assert.ok(server.isConnected(p.user),"Lobby test client disconnected: "+p.user+" while awaiting "+description);
        for (const raw of p.bot.pollCustomPackets(p.replica.ready && !server.getGameplayBlocked(p.user) ? p.replica.packetEpoch : undefined)) {
          const msg = JSON.parse(raw);
          if (msg.customPacketType === "boyhouse.lobby") {
            if (msg.op === "state") {
              p.state = msg;
              if (msg.error) p.errors.push(msg.error);
            }
            if (msg.op === "departed") p.departed = true;
          } else if (msg.customPacketType === "boyhouse.projection") {
            // The client must hear departure before being asked to apply a world.
            if (msg.kind === "begin" || msg.kind === "baseline") assert.ok(p.departed);
            assert.ok(p.replica.accept(msg));
          } else if (msg.customPacketType === "boyhouse.instance") {
            p.party = msg.state;
          } else if (msg.customPacketType === "boyhouse.helgenCart") {
            p.carts.push(msg);
          }
        }
      }
      if (condition()) return;
      await sleep(25);
    }
    throw Error("Timed out waiting for " + description + ": " + JSON.stringify(players.map(p => ({
      state:p.state, departed:p.departed, errors:p.errors, party:p.party, cart:p.carts.at(-1)?.op,
    }))));
  }
  function act(p, action, fields = {}) {
    packet(p.bot, { customPacketType: "boyhouse.lobby", version: 1, action, ...fields });
  }
  const party = [];
  const firstProfile = onboarding === "cancel" ? 52040 : 52001;
  for (let i=0; i<size; i++) {
    const veteran = i === 0 && ["return","mixed"].includes(onboarding);
    party.push(await join(onboarding === "mixed" && i === 1 ? 52003 : firstProfile+i, veteran ? 1 : 2));
  }
  const leader = party[0], guest = party[1];
  const bystander = size < 32 ? await join(52999,1) : undefined;
  await until("complete lobby rosters", () => players.every(p => p.state?.players.length === players.length));
  const held = p => !server.getUserActor(p.user) && server.getGameplayBlocked(p.user);
  assert.ok(players.every(held));
  if (onboarding === "first" && bystander) {
    act(bystander,"ready",{ready:true});
    await until("previous client ready in lobby",() => bystander.state.players.some(p => p.id===bystander.state.self && p.ready));
    act(bystander,"explore");
    await until("previous client told to update before first ride",() => bystander.errors.includes("Each new rider needs the current Boyhouse wagon client."));
    assert.ok(held(bystander));
    assert.equal(bystander.departed,undefined);
    act(bystander,"ready",{ready:false});
    await until("previous rider stays in the lobby",() => bystander.state.players.every(p => !p.ready));
  }
  if (!onboarding) assert.equal(leader.state.openingAvailable, false);
  assert.equal(leader.state.wagonRehearsal === true, rehearsal);
  const newLeader = ["first","interrupt","convoy","cancel"].includes(onboarding);
  if (onboarding) assert.equal(leader.state.wagonOnboarding, newLeader);
  for (const member of party.slice(1)) {
    act(leader, "invite", {target:member.state.self});
    await until("party invitation", () => member.state.inviteFrom === leader.state.self);
    act(member, "accept", {target:leader.state.self});
    await until("party membership", () => leader.state.players.find(row => row.id === member.state.self)?.leader === leader.state.self);
    if (size > 2) await sleep(160);
  }
  if (size > 1) act(leader, "ready", {ready:true});
  act(leader, "explore");
  await until("unready rejection", () => leader.errors.some(e => /ready/i.test(e)));
  assert.ok(players.every(held));
  if (size === 1) act(leader, "ready", {ready:true});
  for (const member of party.slice(1)) act(member, "ready", {ready:true});
  await until("all members ready", () => leader.state.players.filter(row => row.ready).length === size);
  if (!onboarding) {
    act(leader, "start");
    await until("unsupported opening rejection", () => leader.errors.some(e => /Helgen/i.test(e)));
    assert.ok(players.every(held));
  } else {
    assert.equal(leader.state.wagonOnboarding, onboarding !== "return");
    for (const [i,p] of party.entries())
      assert.equal(leader.state.players.find(row => row.id === p.state.self).wagonOnboarding, newLeader || i > 0);
  }
  await sleep(350);
  act(leader, "explore");
  await until("complete starting worlds", () => party.every(p => p.replica.preparedBaseline()), 35000);
  for (const p of party) {
    const baseline = p.replica.preparedBaseline();
    assert.equal(baseline.actor, server.getUserActor(p.user));
    assert.ok(baseline.messages.some(msg => msg.isMe && msg.refrId === baseline.actor));
    const gateOwners=baseline.messages.filter(m => m.customPropsJsonDumps?.some(prop =>
      prop.propName === "helgenSharedGateCast" && prop.propValueJsonDump === "true"));
    assert.deepEqual(gateOwners.map(m=>m.refrId),
      (onboarding === "return" || onboarding === "mixed") && p === leader ? [baseline.actor] : []);
    packet(p.bot, p.replica.applied(p.replica.version));
  }
  await until("released world gates", () => party.every(p => p.replica.ready && !server.getGameplayBlocked(p.user)));
  if (bystander) assert.ok(held(bystander));
  if (onboarding) {
    await require("./first-join-smoke.cjs")({server,packet,sleep,finishCreation,party,bystander,until},onboarding);
    return;
  }
  if (rehearsal) {
    await require("./helgen-wagon-rehearsal-smoke.cjs")({server,packet,sleep,finishCreation,party,bystander,until});
    if (size !== 2) return; // The two-player case also exercises saved-profile reentry.
    const previous = leader.carts.find(m => m.op === "begin").run;
    // The mock transport deletes its socket immediately, while the server gets
    // the disconnect on its next tick. Let each connection finish departing.
    for (const p of [guest,leader]) {
      p.bot.destroy();
      players.splice(players.indexOf(p),1);
      await until("native disconnect before reconnect",() => !server.isConnected(p.user));
    }
    const returning = [await join(52001),await join(52002)];
    const [h,g] = returning;
    await until("same profiles back in lobby",() => returning.every(p => p.state?.players.length === 3));
    act(h,"invite",{target:g.state.self});
    await until("new invitation",() => g.state.inviteFrom === h.state.self);
    act(g,"accept",{target:h.state.self});
    await until("same players regrouped",() => h.state.players.find(r => r.id === g.state.self)?.leader === h.state.self);
    for (const p of returning) act(p,"ready",{ready:true});
    await until("returning group ready",() => h.state.players.filter(r => r.ready).length === 2);
    act(h,"explore");
    await until("same characters seated in a fresh run",() => {
      for (const [index,p] of returning.entries()) {
        const manifest = p.replica.prepared();
        if (manifest) {
          assert.equal(manifest.actor,party[index].actor);
          if (!manifest.instance) p.shared = true;
          packet(p.bot,p.replica.applied(p.replica.version));
        }
      }
      return returning.every(p => p.shared && p.carts.some(m => m.op === "begin" && m.run !== previous));
    },16000);
    g.bot.destroy();
    players.splice(players.indexOf(g),1);
    await until("returning group disconnect cancellation",() => h.carts.some(m => m.op === "stop" && m.reason === "cancelled"));
    const owner = party[0].actor;
    assert.equal(server.get(owner,"questJournal").quests["3372b:Skyrim.esm"].running,false);
    assert.deepEqual(server.get(owner,"private.boyhouse.questAdapters"),[]);
    require("node:fs").writeSync(1,"Same profiles and actors rejoined the lobby, acquired a new parked run and cancelled it on disconnect.\n");
    return;
  }
  for (const p of party) {
    p.actor = server.getUserActor(p.user);
    await finishCreation(p);
    p.bot.pollCustomPackets(p.replica.packetEpoch);
  }
  for (const p of party) p.bot.send({ t:34, epoch:p.replica.packetEpoch, message:{
    t:1, contentJsonDump:JSON.stringify({customPacketType:"boyhouse.instance",action:"status"}),
  }});
  const actors = party.map(p => server.getUserActor(p.user));
  await until("in-world party membership", () => party.every(p => p.party?.members.length === 2));
  for (const p of party) {
    assert.equal(p.party.leader, actors[0]);
    assert.deepEqual([...p.party.members].sort(), [...actors].sort());
  }
  if (bystander) assert.ok(held(bystander));
  require("node:fs").writeSync(1, "Three clients verified the pre-spawn lobby, readiness, unavailable Helgen response, two world baselines and post-spawn party membership.\n");
}

module.exports = { run };
