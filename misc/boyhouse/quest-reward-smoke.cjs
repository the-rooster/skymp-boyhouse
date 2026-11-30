'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ScampServer } = require(path.resolve('build/dist/server/scam_native.node'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skymp-quest-reward-'));
fs.mkdirSync(path.join(dir, 'data', 'scripts'), { recursive: true });
const masters = ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm'];
const key = '53306:Skyrim.esm';
const server = new ScampServer(JSON.stringify({
  port: 0, maxPlayers: 8, listenHost: '127.0.0.1', offlineMode: true, npcEnabled: false,
  dataDir: path.join(dir, 'data'), databaseDriver: 'sqlite', databaseName: path.join(dir, 'world.sqlite3'),
  loadOrder: masters.map(name => path.join('/game-data', name)),
  archives: ['/game-data/Skyrim - Misc.bsa'],
  boyhouseInstances: { experimental: true, newGameQuests: [key] },
}));
server._setSelf(server);
server.attachSaveStorage();
const actor = 0xff001cd1;
const quest = server.getIdFromDesc(key);
server.createActor(actor, [12, 15, 0], 0, 60, 71, true);
server.set(actor, 'private.boyhouse.questAdapters', [key]);
server.set(actor, 'worldInstance', 'campaign:' + actor + ':finish');
server.set(actor, 'campaignReferences', { references: [0x19dd3, 0x19e03], encounterLevel: 1 });
const progress = () => server.get(actor, 'questJournal').quests[key];
const execute = stage => server.set(actor, 'questExecuteStage', { quest, stage });
for (const stage of [20, 30]) execute(stage);
const beforeJournal = server.get(actor, 'private.boyhouse.questJournal');
const beforeInventory = server.get(actor, 'inventory');
try {
  execute(200);
} catch (error) {
  assert.match(error.message, /Nested quest lifecycle change/);
  assert.deepEqual(server.get(actor, 'private.boyhouse.questJournal'), beforeJournal);
  assert.deepEqual(server.get(actor, 'inventory'), beforeInventory);
  assert.equal(progress().stage, 30);
  console.log('Riften stage 200 reached the terminal Stop and rolled back the journal and inventory');
  process.exit(0);
}
assert.ok(progress().stages.includes(200));
const count = inventory => inventory.entries.filter(e => e.baseId === 0x3c514)
  .reduce((total, e) => total + e.count, 0);
assert.equal(count(server.get(actor, 'inventory')), count(beforeInventory) + 1);
console.log('Riften stage 200 granted the original chest key');
process.exit(0);
