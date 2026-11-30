'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { readSavedForms } = require('./inspect-saved-forms.cjs');

const rooms = [
  {
    id: 'old-mine',
    cell: 90614,
    outsideDoor: 90975,
    insideDoor: 91261,
    item: 967161,
    base: 77803,
    outside: [-148592.8125, 15307.7900390625, -5959.28369140625],
    itemPos: [-1158.7314453125, -204.09425354003906, 509.147216796875],
  },
  {
    id: 'old-ship',
    cell: 607010,
    outsideDoor: 607363,
    insideDoor: 609221,
    item: 611616,
    base: 331383,
    outside: [-3049.79931640625, 120412.953125, -13531.3896484375],
    itemPos: [1419.6990966796875, 2557.7451171875, 10618.685546875],
  },
];
const exterior = 0x3c;
const allocations = 'private.boyhouse.referenceAllocations';
const receipt = 'changed-interior-copies.json';
async function run(
  { server, sleep, login, acknowledge, prepared, finishCreation, command, scope },
  mode,
) {
  const roles = ['host', 'guest', 'outsider'];
  const players = [];
  // On cold recovery the former host is still offline when the visitor
  // reconnects. Previous party permission must not survive the restart.
  for (const i of mode === 'restore' ? [1, 2, 0] : [0, 1, 2]) {
    const p = await login(42400 + i, mode + '-' + roles[i]);
    await acknowledge(p);
    await finishCreation(p);
    players[i] = p;
  }
  const [host, guest, outsider] = players;
  const key = (room) => 'campaign:' + host.actor + ':' + room.id;
  const proof = (p, room) => server.getPersonalChangedInterior(p.actor, room.cell);
  const pos = (p, cell, point) =>
    server.set(p.actor, 'locationalData', {
      cellOrWorldDesc: server.getDescFromId(cell),
      pos: point,
      rot: [0, 0, 0],
    });
  const act = (p, target) =>
    p.bot.send({
      t: 34,
      epoch: p.replica.packetEpoch,
      message: { t: 6, data: { t: 6, caster: 0x14, target, isSecondActivation: false } },
    });
  const until = async (test, why) => {
    for (let i = 0; i < 160; i++) {
      if (test()) return;
      await sleep(30);
    }
    throw Error('Timed out: ' + why);
  };
  const arrived = async (p, cell, phase) =>
    until(
      () =>
        server.getUserActor(p.user) === p.actor &&
        server.getActorCellOrWorld(p.actor) === cell &&
        scope(p) === phase,
      'door ' + p.actor + ' ' + cell + ' ' + phase,
    );
  const release = async (p, phase, cell) => {
    const manifest = await prepared(p);
    assert.equal(manifest.instance, phase);
    assert.equal(p.replica.preparedBaseline().messages[1].transform.worldOrCell, cell);
    await acknowledge(p);
    return manifest;
  };
  const ref = (p, id) =>
    server.get(p.actor, 'campaignReferences').references.find((r) => r.original === id);
  const door = (p, id) => ref(p, id).copy;
  const durable = async (expected, copies) => {
    const keys = new Set(expected.map(([p]) => server.getDescFromId(p.actor)));
    for (const id of copies) keys.add(server.getDescFromId(id));
    await until(() => {
      const saved = readSavedForms('world.sqlite3', keys);
      return (
        expected.every(([p, phase, cell]) => {
          const row = saved.get(server.getDescFromId(p.actor));
          return (
            row &&
            (row.worldInstance ?? '') === phase &&
            row.worldOrCellDesc === server.getDescFromId(cell)
          );
        }) &&
        copies.every((id) => {
          const row = saved.get(server.getDescFromId(id));
          return row?.isDisabled && row?.isHarvested;
        })
      );
    }, 'durable owner, guest, and changed copies');
  };
  if (mode === 'seed') {
    const copies = {};
    for (const room of rooms) {
      // Model the existing campaign path: operator-prepared area, an actual
      // authenticated pickup, and the journal plus copy saved by the engine.
      pos(host, room.cell, room.itemPos);
      await command(host, { action: 'enter', area: room.id });
      await arrived(host, room.cell, key(room));
      await release(host, key(room), room.cell);
      const item = ref(host, room.item);
      assert.equal(item.baseId, room.base);
      assert.equal(proof(host, room), null, 'allocation alone altered the room');
      server.set(outsider.actor, 'campaignReferences', {
        instanceArea: room.id,
        references: [room.item],
        encounterLevel: 1,
      });
      assert.equal(proof(outsider, room), null);
      act(host, item.copy);
      await until(() => proof(host, room)?.copy === item.copy, 'durable owner pickup ' + room.id);
      await release(host, key(room), room.cell);
      copies[room.id] = item.copy;
      assert.equal(proof(host, room).witness, room.item);
      const moved = [...room.itemPos];
      moved[0] += 64;
      pos(host, room.cell, moved);
      await arrived(host, room.cell, '');
      await release(host, '', room.cell);
    }
    for (const p of players) pos(p, exterior, rooms[0].outside);
    await durable(
      players.map((p) => [p, '', exterior]),
      Object.values(copies),
    );
    fs.writeFileSync(receipt, JSON.stringify(copies));
  } else {
    const copies = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    for (const room of rooms) {
      assert.equal(proof(host, room).copy, copies[room.id]);
      assert.equal(proof(outsider, room), null);
    }
    if (mode === 'restore') {
      const room = rooms[1];
      await arrived(host, room.cell, key(room));
      await arrived(guest, room.cell, '');
      await arrived(outsider, room.cell, '');
      assert.equal(server.get(outsider.actor, 'actorNeighbors').includes(host.actor), false);
      assert.equal(server.get(guest.actor, 'actorNeighbors').includes(host.actor), false);
      act(host, door(host, room.insideDoor));
      await arrived(host, exterior, '');
      await release(host, '', exterior);
      // This distinct, original loose item is placed in Kolskeggr Mine. A
      // legacy phase containing copies in both rooms has ambiguous scope.
      const otherMineItem = 0xebad0;
      assert.throws(
        () => server.getPersonalChangedInterior(host.actor, room.cell, otherMineItem),
        /witness is missing/,
      );
      assert.throws(
        () => server.getPersonalChangedInterior(host.actor, room.item),
        /requires a CELL or WRLD/,
      );
      server.set(host.actor, 'campaignReferences', {
        instanceArea: room.id,
        references: [otherMineItem],
        encounterLevel: 1,
      });
      assert.throws(() => proof(host, room), /two interiors/);
      act(host, room.outsideDoor);
      await sleep(250);
      await arrived(host, exterior, '');
    } else {
      const saved = server.get(outsider.actor, allocations);
      const corrupt = structuredClone(saved);
      const first = rooms[0],
        original = server.getDescFromId(first.item);
      corrupt.copies[original] = server.getDescFromId(copies[first.id]);
      server.set(outsider.actor, allocations, corrupt);
      assert.throws(() => proof(outsider, first), /owner and original/);
      act(outsider, first.outsideDoor);
      await sleep(250);
      await arrived(outsider, exterior, '');
      assert.equal(server.getGameplayBlocked(outsider.user), false);
      server.set(outsider.actor, allocations, saved);
      assert.throws(
        () => server.getPersonalChangedInterior(host.actor, first.cell, rooms[1].item),
        /changed cell/,
      );
      await command(outsider, {
        action: 'enter',
        owner: host.actor,
        area: first.id,
        witness: first.item,
      });
      assert.equal(scope(outsider), '');
      await command(host, { action: 'invite', target: guest.actor });
      await command(guest, { action: 'accept', leader: host.actor });
      for (const room of rooms) {
        for (const p of players) pos(p, exterior, room.outside);
        act(outsider, room.outsideDoor);
        await arrived(outsider, room.cell, '');
        outsider.bot.watchActor(server.get(host.actor, 'idx'));
        guest.bot.watchActor(server.get(host.actor, 'idx'));
        act(host, room.outsideDoor);
        await arrived(host, room.cell, key(room));
        const hm = await release(host, key(room), room.cell);
        assert.equal(ref(host, room.item).copy, copies[room.id]);
        assert.ok(ref(host, room.item).disabled);
        assert.deepEqual(
          hm.references.find((r) => r.original === room.item),
          {
            original: room.item,
            copy: copies[room.id],
            baseId: room.base,
            kind: 'object',
            disabled: true,
            deleted: false,
          },
        );
        assert.deepEqual(guest.bot.pollActorTrace(), [false]);
        act(guest, room.outsideDoor);
        await arrived(guest, room.cell, key(room));
        const gm = await release(guest, key(room), room.cell);
        assert.equal(gm.actor, guest.actor);
        assert.equal(gm.campaignOwner, host.actor);
        assert.deepEqual(gm.references, hm.references);
        assert.deepEqual(outsider.replica.snapshot().references, []);
        assert.equal(server.get(outsider.actor, 'actorNeighbors').includes(host.actor), false);
        assert.equal(server.get(room.item, 'isDisabled'), false);
        assert.deepEqual(outsider.bot.pollActorTrace(), []);
        if (room === rooms[0]) {
          for (const p of [guest, host]) {
            act(p, door(p, room.insideDoor));
            await arrived(p, exterior, '');
            await release(p, '', exterior);
          }
          act(outsider, room.insideDoor);
          await arrived(outsider, exterior, '');
        } else
          await durable(
            [
              [host, key(room), room.cell],
              [guest, key(room), room.cell],
              [outsider, '', room.cell],
            ],
            Object.values(copies),
          );
      }
    }
  }
  fs.writeSync(
    1,
    JSON.stringify({
      kind: 'changed-interior-doors',
      mode,
      rooms: rooms.map((r) => r.cell),
      profiles: 3,
    }) + '\n',
  );
}
module.exports = { rooms, run };
