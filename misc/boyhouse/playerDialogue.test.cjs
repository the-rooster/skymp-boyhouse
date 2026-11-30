'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PlayerDialogue } = require('../../skymp5-server/ts/campaign/playerDialogue');

function fixture() {
  const views = new Map(),
    packets = [],
    paths = [],
    members = [1, 2, 3, 4],
    allowed = new Set([1, 2, 3]);
  let time = 1000,
    ends = 0,
    open = true;
  for (const actor of members) {
    const release = { actor, token: 'epoch' + actor, playerDialogueVersion: 2 };
    views.set(actor, {
      release,
      manifest: {
        actor,
        campaignOwner: actor === 4 ? 4 : 1,
        identity: actor === 4 ? 'outside' : 'campaign',
        references: [{ copy: 8, kind: 'actor', original: 99 }],
      },
    });
  }
  const p = new PlayerDialogue(
    {
      releasedProjection: (user) => views.get(user),
      isReleased: (user, v) => views.get(user)?.release === v,
    },
    { canObserveScene: (a, o) => allowed.has(a) && o === 1, snapshot: () => ({ members }) },
    {
      user: (a) => a,
      sameCell: (a) => a !== 3,
      choices: (_a, _s, path) =>
        open && path.length < 3 ? [{ info: 11 + path.length, topic: 111 + path.length }] : [],
      send: (u, m) => packets.push([u, m]),
      capture: (actor, speaker, path) => {
        paths.push(path);
        assert.equal(actor, 2);
        assert.equal(speaker, 8);
        if (path.join() !== [11, 12, 13].slice(0, path.length).join())
          throw Error('not an original path');
        return {
          topic: 100 + path.at(-1),
          finish: () => {
            ends++;
            return path.length === 3;
          },
        };
      },
    },
    () => time,
  );
  const send = (action, index, info, overrides = {}) =>
    p.packet(2, {
      action,
      index,
      info,
      packetEpoch: 'epoch2',
      conversation: packets.find((x) => x[1].action === 'open')?.[1].conversation,
      ...overrides,
    });
  return {
    p,
    views,
    packets,
    paths,
    allowed,
    send,
    advance: (n) => (time += n),
    ends: () => ends,
    open: (v) => (open = v),
  };
}

test('only an accepted activation and a released owner/party view can report a selected response', () => {
  const f = fixture();
  f.send('begin', 1, 11);
  assert.equal(f.paths.length, 0);
  f.p.activate(4, 4, 8);
  f.p.activate(3, 3, 8);
  assert.equal(f.packets.length, 0);
  f.p.activate(2, 2, 8);
  f.send('end', 1, 11);
  f.send('begin', 1, 11, { packetEpoch: 'old' });
  f.send('begin', 1, 11, { conversation: 'other' });
  assert.equal(f.paths.length, 0);
  for (let i = 0; i < 3; i++) {
    f.send('begin', i + 1, 11 + i);
    f.send('begin', i + 1, 11 + i);
    f.send('end', i + 1, 44);
    f.send('end', i + 1, 11 + i);
    f.send('end', i + 1, 11 + i);
  }
  assert.deepEqual(f.paths, [[11], [11, 12], [11, 12, 13]]);
  assert.equal(f.ends(), 3);
  assert.deepEqual(
    f.packets.filter((x) => x[1].action === 'observe').map(([u, m]) => [u, m.topic]),
    [
      [1, 111],
      [1, 112],
      [1, 113],
    ],
  );
  f.send('begin', 4, 11);
  assert.equal(f.paths.length, 3);
});

test('a rejected branch, cancelled menu, epoch reset, lost membership or expiry invalidates a turn', () => {
  for (const kind of ['path', 'cancel', 'epoch', 'membership', 'expiry', 'disconnect']) {
    const f = fixture();
    f.p.activate(2, 2, 8);
    if (kind === 'path') f.send('begin', 1, 13);
    else {
      f.send('begin', 1, 11);
      if (kind === 'cancel') f.send('cancel', 1, 11);
      if (kind === 'membership') f.allowed.delete(2);
      if (kind === 'epoch')
        f.views.get(2).release = { actor: 2, token: 'new', playerDialogueVersion: 2 };
      if (kind === 'expiry') {
        f.advance(120001);
        f.p.poll();
      }
      if (kind === 'disconnect') f.p.disconnect(2);
    }
    f.send('end', 1, 11);
    assert.equal(f.ends(), 0, kind);
  }
  const f = fixture();
  f.views.get(2).release.playerDialogueVersion = 0;
  f.p.activate(2, 2, 8);
  f.advance(500);
  f.views.get(2).release.playerDialogueVersion = 2;
  f.open(false);
  f.p.activate(2, 2, 8);
  assert.deepEqual(f.packets, []);
});

test('only capable participants receive a composite original dialogue turn', () => {
  const f = fixture();
  const continuation = {topic: 110, info: 111};
  f.p.adapter.choices = () => [{info: 11, topic: 22, linkedReply: true}];
  f.p.adapter.capture = () => ({topic: 22, continuation, finish: () => true});
  f.p.activate(2, 2, 8);
  assert.equal(f.packets.length, 0);
  f.advance(350);
  f.views.get(2).release.linkedDialogueVersion = 1;
  f.p.activate(2, 2, 8);
  f.send('begin', 1, 11);
  assert.deepEqual(f.packets.find(([,m]) => m.action === 'read')[1].continuation, continuation);
  assert.equal(f.packets.some(([,m]) => m.action === 'observe'), false);
});
