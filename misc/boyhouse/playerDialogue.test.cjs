'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PlayerDialogue } = require('../../skymp5-server/ts/campaign/playerDialogue');

function fixture(shared = {}) {
  const views = new Map(),
    packets = [],
    paths = [],
    members = [1, 2, 3, 4],
    allowed = new Set([1, 2, 3]);
  let time = 1000,
    ends = 0,
    open = true;
  for (const actor of members) {
    const release = { actor, token: 'epoch' + actor, playerDialogueVersion: 2, sharedDialogueVersion: 1 };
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
        open && path.length < 3 ? [{ info: 11 + path.length, topic: 111 + path.length, sharedResponse: !!shared.responseInfo }] : [],
      send: (u, m) => packets.push([u, m]),
      capture: (actor, speaker, path) => {
        paths.push(path);
        assert.equal(actor, 2);
        assert.equal(speaker, 8);
        if (path.join() !== [11, 12, 13].slice(0, path.length).join())
          throw Error('not an original path');
        return {
          topic: 100 + path.at(-1),
          ...shared,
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

test('trusted shared response content reaches initiator and party while only the owning choice can finish', () => {
  const f = fixture({ responseInfo: 900, responseCount: 2 });
  f.p.activate(2, 2, 8);
  f.send('begin', 1, 11, { responseInfo: 901, responseCount: 1 });
  const deliveries = f.packets.filter(([, m]) => ['read', 'observe'].includes(m.action));
  assert.deepEqual(deliveries.map(([u, m]) => [u, m.action, m.info, m.topic, m.responseInfo, m.responseCount]), [
    [2, 'read', 11, 111, 900, 2], [1, 'observe', 11, 111, 900, 2],
  ]);
  f.send('end', 1, 900);
  assert.equal(f.ends(), 0);
  f.send('end', 1, 11);
  assert.equal(f.ends(), 1);
  assert.deepEqual(f.paths, [[11]]);
});

test('legacy players keep direct choices and cannot render a shared response as spectators', () => {
  const f = fixture({responseInfo: 900, responseCount: 2});
  delete f.views.get(2).release.sharedDialogueVersion;
  f.p.activate(2, 2, 8);
  assert.deepEqual(f.packets, []);
  f.views.get(2).release.sharedDialogueVersion = 1;
  delete f.views.get(1).release.sharedDialogueVersion;
  f.advance(500);
  f.p.activate(2, 2, 8);
  f.send('begin', 1, 11);
  assert.ok(f.packets.some(([u,m]) => u === 2 && m.action === 'read'));
  assert.ok(!f.packets.some(([,m]) => m.action === 'observe'));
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

test('a shared response with a linked reply requires both capabilities for each reader', () => {
  const continuation = { topic: 220, info: 221 };
  for (const [sharedDialogueVersion, linkedDialogueVersion] of [[1, 1], [0, 1], [1, 0]]) {
    const f = fixture({ responseInfo: 900, responseCount: 2, continuation });
    f.p.adapter.choices = () => [{ info: 11, topic: 111, sharedResponse: true, linkedReply: true }];
    f.views.get(2).release.linkedDialogueVersion = 1;
    Object.assign(f.views.get(1).release, { sharedDialogueVersion, linkedDialogueVersion });
    f.p.activate(2, 2, 8);
    f.send('begin', 1, 11);
    const read = f.packets.find(([, m]) => m.action === 'read')[1];
    assert.deepEqual([read.responseInfo, read.responseCount, read.continuation], [900, 2, continuation]);
    const observer = f.packets.find(([, m]) => m.action === 'observe');
    if (sharedDialogueVersion && linkedDialogueVersion) {
      assert.equal(observer[0], 1);
      assert.deepEqual([observer[1].responseInfo, observer[1].responseCount, observer[1].continuation],
        [900, 2, continuation]);
    } else {
      assert.equal(observer, undefined);
    }
  }
});
