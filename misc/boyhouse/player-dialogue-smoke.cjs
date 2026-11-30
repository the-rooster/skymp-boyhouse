'use strict';

// Original five-master branches with the real private copy, new-game startup,
// INFO end script and quest stage fragment. Skyrim menu/audio are not simulated.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const masters = ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm'];
const routes = [
  {
    key: '53306:Skyrim.esm',
    speaker: 0x19dd3,
    global: '3c50c:Skyrim.esm',
    cell: 690979,
    pos: [426, 657, 256],
    infos: [0x5326b, 0x5326a, 0x3c4c9],
    unlocked: [0x3c494, 0x3c4bf],
    otherSpeaker: [],
  },
  {
    key: 'e49e7:Skyrim.esm',
    speaker: 0x19e09,
    global: 'e49f6:Skyrim.esm',
    cell: 79958,
    pos: [1190, -59, 240],
    infos: [0xe49a9, 0xe49e2, 0xe49e6],
    unlocked: [0x6a701],
    otherSpeaker: [0x6a702],
    manager: "2e11b:Skyrim.esm",
  },
];
const journal = 'private.boyhouse.questJournal',
  enabled = 'private.boyhouse.questAdapters';
const owner = 0xff009601,
  visitor = owner + 1,
  outsider = owner + 2;

const itemCountRoutes = [
  { key: 'e3308:Skyrim.esm', speaker: 0x19e11, cell: 90604, pos: [1026, -138, 46],
    info: 0xe3e6c, continuation: { topic: 0xe3dfd, info: 0xe3e61 }, item: 0x6ac4a, required: 20 },
  { key: 'e3e9b:Skyrim.esm', speaker: 0x19e15, cell: 90611, pos: [-268, -202, 64],
    info: 0x6b998, continuation: { topic: 0xe3df2, info: 0xe3e6e }, item: 0x6b9ad, required: 1 },
];

function createServer(dir, r) {
  const { ScampServer } = require(path.resolve(__dirname, '../../build/dist/server/scam_native.node'));
  const data = process.env.BOYHOUSE_GAME_DATA_IN_CONTAINER || '/game-data';
  const svr = new ScampServer(
    JSON.stringify({
      port: 0,
      maxPlayers: 4,
      listenHost: '127.0.0.1',
      offlineMode: true,
      npcEnabled: false,
      logLevel: 'error',
      dataDir: path.join(dir, 'data'),
      databaseDriver: 'sqlite',
      databaseName: path.join(dir, 'world.sqlite3'),
      loadOrder: masters.map((m) => path.join(data, m)),
      archives: [path.join(data, 'Skyrim - Misc.bsa')],
      boyhouseInstances: { experimental: true, newGameQuests: r.manager ? [r.key, r.manager] : [r.key] },
    }),
  );
  svr._setSelf(svr);
  svr.attachSaveStorage();
  return svr;
}

function checkItemCount(dir, r) {
  const svr = createServer(dir, r);
  for (const [i, id] of [owner, visitor].entries()) {
    svr.createActor(id, r.pos, 0, r.cell, 7000 + i, true);
    svr.set(id, 'worldInstance', 'campaign:' + owner + ':fixture');
  }
  svr.set(owner, 'campaignReferences', { references: [r.speaker], encounterLevel: 1 });
  const speaker = svr.get(owner, 'campaignReferences').references.find(ref => ref.original === r.speaker).copy;
  const quest = svr.getIdFromDesc(r.key);
  // This fixture supplies the pre-turn-in stage. The choices, capture and
  // receipt still consult both original INFO records and the real inventories.
  svr.set(owner, enabled, [r.key]);
  if (!svr.get(owner, journal)?.quests?.[r.key]?.running)
    svr.set(owner, 'questCommand', { quest, op: 'start' });
  svr.set(owner, 'questCommand', { quest, op: 'setStage', index: 30 });
  assert.equal(svr.get(owner, journal).quests[r.key].stage, 30);
  const setCount = (id, count) => {
    const inventory = svr.get(id, 'inventory');
    const entries = inventory.entries.filter(entry => entry.baseId !== r.item);
    if (count) entries.push({ baseId: r.item, count });
    svr.set(id, 'inventory', { entries });
  };
  const offered = () => svr.playerDialogueChoices(visitor, speaker, []).some(choice =>
    choice.info === r.info && choice.linkedReply);
  const capture = () => svr.capturePlayerDialogue(visitor, speaker, [r.info]);
  const snapshot = id => ({ inventory: svr.get(id, 'inventory'), journal: svr.get(id, journal) });
  setCount(owner, r.required - 1);
  setCount(visitor, r.required + 1);
  assert.equal(offered(), false);
  assert.throws(capture, /ineligible/);
  setCount(owner, r.required);
  setCount(visitor, 0);
  assert.equal(offered(), true);
  const stale = capture();
  assert.deepEqual(stale.continuation, r.continuation);
  setCount(owner, r.required - 1);
  const before = [owner, visitor].map(snapshot);
  assert.equal(offered(), false);
  assert.throws(() => stale.finish(), /ineligible|changed/);
  assert.deepEqual([owner, visitor].map(snapshot), before);
  setCount(owner, r.required + 1);
  assert.equal(offered(), true);
  assert.deepEqual(capture().continuation, r.continuation);
  assert.throws(() => stale.finish(), /consumed/);
  assert.equal(svr.get(owner, journal).quests[r.key].stage, 30);
}

async function run(mode, dir, index) {
  if (mode === 'farm') return checkItemCount(dir, itemCountRoutes[index]);
  const r = routes[index];
  const svr = createServer(dir, r);
  const ledger = (id) => svr.get(id, journal);
  function checkMineManager(id) {
    if (!r.manager) return;
    const saved = ledger(id);
    assert.ok(Object.hasOwn(saved.originalStarts, r.manager));
    assert.equal(saved.originalStarts[r.manager], null);
    assert.equal(saved.quests[r.manager].running, true);
    assert.deepEqual(saved.quests[r.manager].stages, []);
    assert.equal(saved.vm.aliases[r.manager + "/alias:2"], "19e09:Skyrim.esm");
  }
  if (mode === 'conditional') {
    // This separate process restores the naturally acquired 20. Only the
    // original speech-success global is seeded to test the later INFO/PEX
    // contract independently of the unresolved persuasion/intimidation event.
    assert.equal(r.key, '53306:Skyrim.esm');
    for (const [i,id] of [owner, visitor, outsider].entries()) assert.deepEqual(svr.getActorsByProfileId(7000 + i), [id]);
    assert.equal(ledger(owner).quests[r.key].stage, 20);
    const cell = 0x13a5c, originalLynly = 0x19e03, solved = 0x53260;
    const pos = [1548, 193, 0];
    for (const id of [owner, visitor]) {
      svr.set(id, 'worldInstance', '');
      svr.set(id, 'isDisabled', false); // Reconnect the restored diagnostic actors before entering the inn.
      svr.set(id, 'locationalData', { cellOrWorldDesc: svr.getDescFromId(cell), pos, rot: [0, 0, 0] });
      svr.set(id, 'worldInstance', 'campaign:' + owner + ':lynly');
    }
    svr.set(owner, 'campaignReferences', { references: [originalLynly], encounterLevel: 1 });
    const lynly = svr.get(owner, 'campaignReferences').references.find((x) => x.original === originalLynly).copy;
    const choices = () => svr.playerDialogueChoices(visitor, lynly, []).map((c) => c.info);
    assert.ok(choices().includes(0x5325f), "Lynly's original introduction is available after meeting Sibbi");
    assert.ok(!choices().includes(solved));
    const seeded = ledger(owner);
    seeded.vm.globals = { ...seeded.vm.globals, '85fbe:Skyrim.esm': 1 };
    svr.set(owner, journal, seeded);
    assert.ok(!choices().includes(0x5325f));
    assert.ok(choices().includes(solved));
    assert.equal(svr.capturePlayerDialogue(visitor, lynly, [solved]).finish(), true);
    const result = ledger(owner).quests[r.key];
    assert.deepEqual(result.stages, [10, 20, 30]);
    assert.equal(result.objectives['10'].completed, true);
    for (const objective of [20, 30]) assert.equal(result.objectives[objective].displayed, true);
    assert.equal(ledger(visitor).quests[r.key].stage, 10);
    assert.equal(ledger(outsider).quests[r.key].stage, 10);
    const deadline = Date.now() + 20000;
    while (svr.getCampaignStoryHandoff(owner).status === 'saving') {
      assert.ok(Date.now() < deadline);
      svr.tick();
      await delay(10);
    }
    return;
  }
  if (mode === 'restore') {
    for (const [i, id] of [owner, visitor, outsider].entries()) {
      assert.deepEqual(svr.getActorsByProfileId(7000 + i), [id]);
      assert.equal(ledger(id).quests[r.key].stage, i === 0 ? 20 : 10);
      assert.equal(svr.get(id, enabled) ?? null, null);
      checkMineManager(id);
    }
    return;
  }
  for (const [i, id] of [owner, visitor, outsider].entries()) {
    svr.createActor(id, r.pos, 0, r.cell, 7000 + i, true);
    assert.equal(ledger(id).quests[r.key].stage, 10);
    assert.equal(ledger(id).originalStarts[r.key], 10);
    checkMineManager(id);
    const own = id === visitor ? owner : id;
    svr.set(id, 'worldInstance', 'campaign:' + own + ':fixture');
    if (id !== visitor)
      svr.set(id, 'campaignReferences', { references: [r.speaker], encounterLevel: 1 });
  }
  const copyFor = (id) =>
    svr.get(id, 'campaignReferences').references.find((x) => x.original === r.speaker).copy;
  const speaker = copyFor(owner),
    other = copyFor(outsider);
  assert.notEqual(speaker, other);
  if (r.manager) {
    const filnjar = { type: 'form', desc: svr.getDescFromId(speaker) };
    const readRankZero = () => svr.callPapyrusFunction('method', 'Actor', 'GetFactions', filnjar, [0, 0]).map((faction) => faction.desc);
    const otherBaseFaction = '19809:Skyrim.esm';
    assert.ok(readRankZero().includes(otherBaseFaction));
    svr.callPapyrusFunction('method', 'Actor', 'RemoveFromFaction', filnjar, [{type:'espm', desc:otherBaseFaction}]);
    assert.ok(!readRankZero().includes(otherBaseFaction));
    for (const desc of ['51596:Skyrim.esm', '5091d:Skyrim.esm']) {
      assert.ok(readRankZero().includes(desc));
      // The ordinary Papyrus bridge logs a rejected native and returns None.
      svr.callPapyrusFunction('method', 'Actor', 'RemoveFromFaction', filnjar, [{ type: 'espm', desc }]);
      assert.ok(readRankZero().includes(desc));
    }
  }
  const roots = () => svr.playerDialogueChoices(visitor, speaker, []).map((choice) => choice.info);
  for (const info of r.unlocked) assert.ok(!roots().includes(info));
  assert.ok(svr.playerDialogueChoices(visitor, speaker, []).some((c) => c.info === r.infos[0]));
  assert.ok(svr.playerDialogueChoices(owner, speaker, []).some((c) => c.info === r.infos[0]));
  assert.throws(() => svr.capturePlayerDialogue(visitor, other, [r.infos[0]]));
  assert.throws(() => svr.capturePlayerDialogue(visitor, speaker, [r.infos[2]]), /choice path/);
  assert.throws(
    () => svr.capturePlayerDialogue(visitor, speaker, [r.infos[0], r.infos[2]]),
    /choice path/,
  );
  assert.throws(
    () => svr.set(owner, 'questCommand', { op: 'setStage', quest: parseInt(r.key, 16), index: 20 }),
    /adapter/,
  );
  const original = ledger(owner);
  const legacy = structuredClone(original);
  delete legacy.originalStarts;
  svr.set(owner, journal, legacy);
  assert.ok(!svr.playerDialogueChoices(visitor, speaker, []).some((choice) => choice.info === r.infos[0]));
  assert.throws(() => svr.capturePlayerDialogue(visitor, speaker, [r.infos[0]]), /adapter/);
  assert.deepEqual(ledger(owner), legacy);
  svr.set(owner, journal, original);
  // The terminal response adds an original GetGlobalValue == 0 condition.
  // A saved value in the owner's personal VM must override the original default.
  const changedGlobal = structuredClone(original);
  changedGlobal.vm.globals = { ...changedGlobal.vm.globals, [r.global]: 1 };
  svr.set(owner, journal, changedGlobal);
  const beforeTerminal = r.infos.slice(0, -1);
  assert.ok(
    !svr
      .playerDialogueChoices(visitor, speaker, beforeTerminal)
      .some((choice) => choice.info === r.infos.at(-1)),
  );
  assert.throws(() => svr.capturePlayerDialogue(visitor, speaker, r.infos), /ineligible/);
  svr.set(owner, journal, original);
  for (let i = 0; i < r.infos.length - 1; i++) {
    const turn = svr.capturePlayerDialogue(visitor, speaker, r.infos.slice(0, i + 1));
    assert.equal(turn.finish(), false);
    assert.throws(() => turn.finish(), /consumed/);
    assert.deepEqual(ledger(owner), original);
  }
  const stale = svr.capturePlayerDialogue(visitor, speaker, r.infos);
  svr.set(visitor, 'worldInstance', 'campaign:' + visitor + ':fixture');
  assert.throws(() => stale.finish());
  svr.set(visitor, 'worldInstance', 'campaign:' + owner + ':fixture');
  const end = svr.capturePlayerDialogue(visitor, speaker, r.infos);
  const competing = svr.capturePlayerDialogue(owner, speaker, r.infos);
  assert.equal(end.finish(), true);
  assert.equal(ledger(owner).quests[r.key].stage, 20);
  assert.deepEqual(ledger(owner).quests[r.key].stages, [10, 20]);
  assert.ok(ledger(owner).quests[r.key].objectives['10']?.displayed);
  assert.equal(ledger(visitor).quests[r.key].stage, 10);
  assert.equal(ledger(outsider).quests[r.key].stage, 10);
  const deadline = Date.now() + 20000;
  while (svr.getCampaignStoryHandoff(owner).status === 'saving') {
    assert.ok(Date.now() < deadline);
    svr.tick();
    await delay(10);
  }
  assert.throws(() => competing.finish(), /changed/);
  const acquired = ledger(owner);
  for (const info of r.unlocked) {
    assert.ok(roots().includes(info), 'Missing newly unlocked original INFO ' + info.toString(16));
    assert.equal(svr.capturePlayerDialogue(visitor, speaker, [info]).finish(), false);
    assert.deepEqual(ledger(owner), acquired);
  }
  for (const info of r.otherSpeaker) {
    assert.ok(!roots().includes(info));
    assert.throws(() => svr.capturePlayerDialogue(visitor, speaker, [info]));
  }
  assert.throws(() => svr.capturePlayerDialogue(owner, speaker, r.infos), /ineligible/);
  assert.equal(svr.get(owner, enabled) ?? null, null);
  // Give the other fresh characters their normal first save as well.
  for (let i = 0; i < 40; i++) {
    svr.tick();
    await delay(25);
  }
}
const sharedRoute = {
  key: 'd7939:Skyrim.esm', quest: 0xd7939, speaker: 0x3a19f, cell: 0x13a73,
  pos: [1588, 132, 240], infos: [0x10f592], topic: 0xd7931, provider: 0x730f4,
};
module.exports = { routes, sharedRoute };
if (require.main === module && process.argv[2] === '--item-count') {
  for (const [i, r] of itemCountRoutes.entries()) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-turn-in-'));
    try {
      fs.mkdirSync(path.join(dir, 'data', 'scripts'), { recursive: true });
      const child = spawnSync(process.execPath, [__filename, 'farm', dir, String(i)], {
        encoding: 'utf8', timeout: 90000,
      });
      assert.equal(child.status, 0, r.key + '\n' + (child.error ?? '') + child.stdout + child.stderr);
      console.log(JSON.stringify({ quest: r.key, preparedStage: 30, threshold: r.required,
        ownerInventoryChecked: true, staleTurnRejected: true, linkedRewardInfo: r.continuation.info }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
} else if (require.main === module && process.argv[2]) {
  run(process.argv[2], process.argv[3], Number(process.argv[4])).then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
} else if (require.main === module) {
  for (const [i, r] of routes.entries()) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-dialogue-'));
    fs.mkdirSync(path.join(dir, 'data', 'scripts'), { recursive: true });
    for (const mode of i === 0 ? ['write', 'restore', 'conditional'] : ['write', 'restore']) {
      const child = spawnSync(process.execPath, [__filename, mode, dir, String(i)], {
        encoding: 'utf8',
        timeout: 90000,
      });
      assert.equal(
        child.status,
        0,
        mode +
          ' ' +
          r.key +
          ' ' +
          dir +
          ' ' +
          (child.error ?? '') +
          '\n' +
          child.stdout +
          '\n' +
          child.stderr,
      );
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(
    JSON.stringify({ originalResponses: 9, endFragments: 2, stages: [20, 20], sqliteRestarts: 2, conditionedRiftenStage: 30, seededCondition: "FFRiften02Solved=1" }),
  );
}
