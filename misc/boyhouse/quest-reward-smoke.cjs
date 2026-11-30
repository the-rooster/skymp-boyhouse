'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { readSavedForms } = require('./inspect-saved-forms.cjs');
const [mode, dir] = process.argv.slice(2);
if (!mode) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'skymp-quest-reward-'));
  try {
    fs.mkdirSync(path.join(temp, 'data', 'scripts'), { recursive: true });
    for (const action of ['write', 'restore'])
      execFileSync(process.execPath, [__filename, action, temp], { stdio:'inherit', timeout:90000 });
  } finally {
    fs.rmSync(temp, { recursive:true, force:true });
  }
  process.exit(0);
}
assert.ok(['write', 'restore'].includes(mode));
const { ScampServer } = require(path.resolve('build/dist/server/scam_native.node'));
const masters = ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm'];
const rewards = [
  { key: '53306:Skyrim.esm', refs: [0x19dd3, 0x19e03], base: 0x3c514, count: 1, friend: '1337b:Skyrim.esm' },
  { key: 'e49e7:Skyrim.esm', refs: [0x19e09, 0xdb28d], base: 0xf, count: 500, friend: '136c3:Skyrim.esm' },
];
const server = new ScampServer(JSON.stringify({
  port: 0, maxPlayers: 8, listenHost: '127.0.0.1', offlineMode: true, npcEnabled: false,
  dataDir: path.join(dir, 'data'), databaseDriver: 'sqlite', databaseName: path.join(dir, 'world.sqlite3'),
  loadOrder: masters.map(name => path.join('/game-data', name)),
  archives: ['/game-data/Skyrim - Misc.bsa'],
  boyhouseInstances: { experimental: true, newGameQuests: rewards.map(reward => reward.key) },
}));
server._setSelf(server);
server.attachSaveStorage();
const first = 0xff001cd1;
let nextActor = first;
const journal = 'private.boyhouse.questJournal';
function verify(reward, legacy = false) {
  const { key, refs, base, count, friend } = reward;
  const actor = nextActor++;
  const quest = server.getIdFromDesc(key);
  server.createActor(actor, [12, 15, 0], 0, 60, actor - 0xff000000, true);
  const born = server.get(actor, journal);
  assert.equal(born.rewardContext.level, 1);
  assert.equal(born.rewardContext.creationBase, '7:Skyrim.esm');
  if (legacy) {
    delete born.rewardContext;
    server.set(actor, journal, born);
  }
  server.set(actor, 'private.boyhouse.questAdapters', [key]);
  server.set(actor, 'worldInstance', 'campaign:' + actor + ':finish');
  server.set(actor, 'campaignReferences', { references: refs, encounterLevel: 1 });
  const progress = () => server.get(actor, 'questJournal').quests[key];
  const execute = stage => server.set(actor, 'questExecuteStage', { quest, stage });
  for (const stage of [20, 30]) execute(stage);
  const beforeJournal = server.get(actor, journal);
  const beforeInventory = server.get(actor, 'inventory');
  if (legacy) {
    assert.throws(() => execute(200), /saved campaign player level/);
    assert.deepEqual(server.get(actor, journal), beforeJournal);
    assert.deepEqual(server.get(actor, 'inventory'), beforeInventory);
    assert.equal(progress().stage, 30);
    return;
  }
  execute(200);
  const final = server.get(actor, journal);
  assert.equal(progress().running, false);
  assert.equal(progress().completed, true);
  assert.ok(progress().stages.includes(200));
  assert.equal(final.vm.playerRelationships[friend], 1);
  assert.ok(Object.keys(final.vm.aliases).every(alias => !alias.startsWith(key + "/alias:")));
  const amount = inventory => inventory.entries.filter(e => e.baseId === base)
    .reduce((total, e) => total + e.count, 0);
  assert.equal(amount(server.get(actor, 'inventory')), amount(beforeInventory) + count);
  console.log(key, 'stage 200 granted', count, 'of original base', base.toString(16));
}
const ids = [first, first + 1, first + 2];
const receipt = path.join(dir, 'expected.json');
const snapshot = actor => ({ journal:server.get(actor, journal), inventory:server.get(actor, 'inventory') });
async function run() {
  if (mode === 'restore') {
    const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    for (const [index, actor] of ids.entries()) {
      assert.deepEqual(server.getActorsByProfileId(actor - 0xff000000), [actor]);
      assert.deepEqual(snapshot(actor), saved[index]);
    }
    console.log(JSON.stringify({ originalRewardStages:2, restoredProfiles:ids.length, sqliteRestarts:1 }));
    return;
  }
  for (const reward of rewards) verify(reward);
  verify(rewards[1], true);
  const saved = ids.map(snapshot);
  for (const [index, reward] of rewards.entries()) {
    const other = rewards[1 - index];
    assert.equal(saved[index].journal.quests[other.key].stage, 10);
    assert.equal(saved[index].journal.vm.playerRelationships[other.friend], undefined);
  }
  const keys = ids.map(actor => server.getDescFromId(actor));
  const deadline = Date.now() + 20000;
  for (;;) {
    server.tick();
    const rows = readSavedForms(path.join(dir, 'world.sqlite3'), keys);
    if (keys.every((key, i) => isDeepStrictEqual(rows.get(key)?.dynamicFields?.[journal], saved[i].journal)))
      break;
    if (Date.now() >= deadline) throw Error('Original reward journals did not reach SQLite');
    await delay(20);
  }
  fs.writeFileSync(receipt, JSON.stringify(saved));
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
