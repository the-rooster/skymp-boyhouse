'use strict';
const assert = require('node:assert/strict');
const { routes, sharedRoute } = require('./player-dialogue-smoke.cjs');

module.exports = async ({ server, sleep, login, acknowledge, command, finishCreation }) => {
  const sharedLod = process.env.BOYHOUSE_SHARED_LOD === '1';
  const route = sharedLod ? sharedRoute : routes.find((r) => r.key === process.env.BOYHOUSE_PLAYER_DIALOGUE);
  const type = 'boyhouse.playerDialogue',
    journal = 'private.boyhouse.questJournal';
  const players = [];
  for (const [i, label] of ['owner', 'visitor', 'other'].entries()) {
    const p = await login(8100 + i, label);
    await acknowledge(p);
    await finishCreation(p);
    players.push(p);
  }
  const [host, guest, other] = players;
  for (const p of [host, other]) {
    await command(p, { action: 'enter', area: 'fixture' });
    await acknowledge(p);
  }
  const personalMotion = server.get(guest.actor, journal).modelKeyframes ?? {};
  await command(host, { action: 'invite', target: guest.actor });
  await command(guest, { action: 'accept', leader: host.actor });
  await command(guest, { action: 'enter', owner: host.actor, area: 'fixture' });
  await acknowledge(guest);

  const widerJail = process.env.BOYHOUSE_WIDE_RIFTEN === '1';
  if (widerJail) {
    const bindings = player => new Map(server.get(player.actor, 'campaignReferences').references
      .map(row => [row.original, row]));
    const hostBindings = bindings(host), guestBindings = bindings(guest), otherBindings = bindings(other);
    const hostMotion = server.get(host.actor, journal).modelKeyframes;
    const otherMotion = server.get(other.actor, journal).modelKeyframes;
    for (const original of [0xe8326, 0xe8311, 0xe830c, 0xe834b, 0xe81cd, 0xe8180]) {
      const key = original.toString(16) + ':Skyrim.esm';
      const row = hostBindings.get(original);
      assert.equal(row.kind, 'object');
      assert.equal(row.copy, hostMotion[key]);
      assert.equal(guestBindings.get(original).copy, row.copy);
      assert.equal(otherBindings.get(original).copy, otherMotion[key]);
      assert.notEqual(otherMotion[key], row.copy);
    }
    assert.deepEqual(server.get(guest.actor, journal).modelKeyframes ?? {}, personalMotion);
  }

  const speaker = server
    .get(host.actor, 'campaignReferences')
    .references.find((x) => x.original === route.speaker).copy;
  const phase = (p, message) => p.bot.send({ t: 34, epoch: p.replica.packetEpoch, message });
  const send = (p, body) =>
    phase(p, {
      t: 1,
      contentJsonDump: JSON.stringify({
        customPacketType: type,
        packetEpoch: p.replica.packetEpoch,
        ...body,
      }),
    });
  const drain = (p) =>
    p.bot
      .pollCustomPackets(p.replica.packetEpoch)
      .map(JSON.parse)
      .filter((x) => x.customPacketType === type);
  const activate = (p) =>
    phase(p, { t: 6, data: { caster: 0x14, target: speaker, isSecondActivation: false } });
  send(guest, { action: 'begin', index: 1, info: route.infos[2], conversation: 'unissued' });
  activate(other);
  await sleep(100);
  for (const p of players) assert.deepEqual(drain(p), []);
  const inbox = new Map(players.map((player) => [player, []]));
  async function expectPacket(player, action, index) {
    const queued = inbox.get(player);
    for (let poll = 0; poll < 200; ++poll) {
      queued.push(...drain(player));
      const found = queued.findIndex(
        (packet) => packet.action === action && (index === undefined || packet.index === index),
      );
      if (found >= 0) return queued.splice(found, 1)[0];
      await sleep(25);
    }
    assert.fail('Missing ' + action + ' for turn ' + index + '; received ' + JSON.stringify(queued));
  }
  if (sharedLod) {
    // The route is gated on DA03Start stage 15. Run the original stage
    // fragment as a fixture precondition, then exercise the real socket path.
    const before = p => server.get(p.actor, journal).quests[route.key];
    const others = [before(guest), before(other)];
    if (!before(host)?.running) {
      server.set(host.actor, 'private.boyhouse.questAdapters', [route.key]);
      server.set(host.actor, 'questCommand', { quest: route.quest, op: 'start' });
    }
    server.set(host.actor, 'questExecuteStage', { quest: route.quest, stage: 15 });
    assert.equal(before(host).stage, 15);
    activate(guest);
    const open = await expectPacket(guest, 'open', 1);
    const info = route.infos[0];
    assert.ok(open.choices.some(c => c.topic === route.topic && c.info === info));
    const turn = {conversation: open.conversation, index: 1, info};
    send(guest, { action: 'begin', ...turn });
    const deliveries = [await expectPacket(guest, 'read', 1), await expectPacket(host, 'observe', 1)];
    for (const packet of deliveries) {
      assert.equal(packet.info, info);
      assert.equal(packet.topic, route.topic);
      assert.equal(packet.responseInfo, route.provider);
      assert.ok(packet.responseCount >= 1);
    }
    assert.equal(deliveries[0].responseCount, deliveries[1].responseCount);
    send(guest, {action: 'end', ...turn});
    await expectPacket(host, 'observeEnd', 1);
    assert.deepEqual(drain(other), []);
    assert.deepEqual([before(guest), before(other)], others);
    require('node:fs').writeSync(1, JSON.stringify({ speaker: route.speaker, fixtureStage: 15,
      owningInfo: info, provider: route.provider, lines: deliveries[0].responseCount,
      visitorSelected: true, ownerObserved: true, outsiderPackets: 0 }) + '\n');
    return;
  }
  activate(guest);
  let offer = await expectPacket(guest, 'open', 1);
  assert.equal(offer.speaker, speaker);
  const conversation = offer.conversation;
  for (const info of [...route.unlocked, ...route.otherSpeaker]) {
    assert.ok(!offer.choices.some((choice) => choice.info === info));
  }
  for (const [i, info] of route.infos.entries()) {
    const index = i + 1;
    assert.equal(offer.conversation, conversation);
    const choice = offer.choices.find((choice) => choice.info === info);
    assert.ok(choice, 'Original response is missing from the issued choice list');
    send(guest, { action: 'begin', conversation, index, info });
    const reply = await expectPacket(guest, 'read', index);
    assert.equal(reply.topic, choice.topic);
    assert.equal(reply.info, info);
    const seen = await expectPacket(host, 'observe', index);
    assert.equal(seen.speaker, speaker);
    assert.equal(seen.info, info);
    assert.equal(seen.topic, choice.topic);
    assert.deepEqual(drain(other), []);
    send(guest, { action: 'end', conversation, index, info });
    await expectPacket(host, 'observeEnd', index);
    if (index < route.infos.length) offer = await expectPacket(guest, 'options', index + 1);
    else await expectPacket(guest, 'close');
  }
  const deadline = Date.now() + 20000;
  while (server.getCampaignStoryHandoff(host.actor).status === 'saving') {
    assert.ok(Date.now() < deadline);
    await sleep(25);
  }
  for (const info of route.unlocked) {
    await sleep(350);
    activate(guest);
    const next = await expectPacket(guest, 'open', 1);
    assert.notEqual(next.conversation, conversation);
    const choice = next.choices.find((c) => c.info === info);
    assert.ok(choice, 'Missing unlocked original INFO ' + info.toString(16));
    for (const wrong of route.otherSpeaker) {
      assert.ok(!next.choices.some((c) => c.info === wrong));
    }
    const turn = { conversation: next.conversation, index: 1, info };
    send(guest, { action: 'begin', ...turn });
    assert.equal((await expectPacket(guest, 'read', 1)).info, info);
    assert.equal((await expectPacket(host, 'observe', 1)).topic, choice.topic);
    send(guest, { action: 'end', ...turn });
    await expectPacket(host, 'observeEnd', 1);
    await expectPacket(guest, 'close');
    assert.deepEqual(drain(other), []);
  }
  assert.equal(server.get(host.actor, journal).quests[route.key].stage, 20);
  assert.equal(server.get(guest.actor, journal).quests[route.key].stage, 10);
  assert.equal(server.get(other.actor, journal).quests[route.key].stage, 10);
  assert.equal(server.get(host.actor, 'private.boyhouse.questAdapters') ?? null, null);
  require('node:fs').writeSync(
    1,
    JSON.stringify({
      quest: route.key,
      activatedByVisitor: true,
      selectedInfos: route.infos,
      ownerStage: 20,
      visitorStage: 10,
      outsiderStage: 10,
      unlockedInfosRead: route.unlocked,
      observedTurns: route.infos.length + route.unlocked.length,
      engineEvents: 'headless reports',
      ...(widerJail ? { radius: 512, ownerScopedPropMotions: 6 } : {}),
    }) + '\n',
  );
  async function turnIn() {
    activate(guest);
    const first = await expectPacket(guest, 'open', 1);
    const info = 0x6a6fa;
    assert.ok(first.choices.some(choice => choice.info === info && choice.linkedReply),
      "Missing original linked choice in " + JSON.stringify(first.choices));
    assert.ok(!first.choices.some(choice => choice.info === 0xe4905));
    const turn = {conversation: first.conversation, index: 1, info};
    send(guest, {action: 'begin', ...turn});
    for (const packet of [await expectPacket(guest, 'read', 1), await expectPacket(host, 'observe', 1)]) {
      assert.equal(packet.info, info);
      assert.deepEqual(packet.continuation, {topic: 0xe48f0, info: 0xe4905});
    }
    send(guest, {action: 'end', ...turn});
    await expectPacket(guest, 'close');
    await expectPacket(host, 'observeEnd', 1);
    send(guest, {action: 'end', ...turn});
    await sleep(150);
    assert.deepEqual(drain(other), []);
  }
  return {players, turnIn};
};
