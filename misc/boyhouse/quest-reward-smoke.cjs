'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ScampServer } = require(path.resolve('build/dist/server/scam_native.node'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skymp-quest-reward-'));
fs.mkdirSync(path.join(dir, 'data', 'scripts'), { recursive: true });
const masters = ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm'];
const rewards = [
  { key: '53306:Skyrim.esm', refs: [0x19dd3, 0x19e03], base: 0x3c514, count: 1, friend: "1337b:Skyrim.esm" },
  { key: 'e49e7:Skyrim.esm', refs: [0x19e09, 0xdb28d], base: 0xf, count: 500, friend: "136c3:Skyrim.esm" },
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
let nextActor = 0xff001cd1;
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
  assert.equal(final.vm.playerRelationships[friend], 2);
  assert.ok(Object.keys(final.vm.aliases).every(alias => !alias.startsWith(key + "/alias:")));
  const amount = inventory => inventory.entries.filter(e => e.baseId === base)
    .reduce((total, e) => total + e.count, 0);
  assert.equal(amount(server.get(actor, 'inventory')), amount(beforeInventory) + count);
  console.log(key, 'stage 200 granted', count, 'of original base', base.toString(16));
}
for (const reward of rewards) verify(reward);
verify(rewards[1], true);
process.exit(0);
