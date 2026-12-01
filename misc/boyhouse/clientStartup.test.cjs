const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '../../skymp5-client');
const ts = require(require.resolve('typescript', { paths: [root, path.resolve(root, '../skymp5-server')] }));

function load(file, dependencies) {
  const source = fs.readFileSync(path.join(root, 'src/services/services', file), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: id => {
    if (!(id in dependencies)) throw Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  } }, { filename: file });
  return module.exports;
}

function equipmentHarness() {
  const events = new EventEmitter(), emitter = new EventEmitter();
  const player = { getFormID: () => 0x14 };
  let count = -1;
  let blocked = false, menuOpen = false, pending;
  const dependencies = {
    './clientListener': { ClientListener: class {} },
    './singlePlayerService': {}, './playerLoadoutService': {},
    './ownedReferenceService': {}, '../../campaign/ownedReferenceLifetime': require('../../skymp5-client/src/campaign/ownedReferenceLifetime.ts'),
    '../../messages': { MsgType: { UpdateEquipment: 5, UpdateAppearance: 4, OnEquip: 29 } },
    '../../sync/movementGet': {}, '../../view/worldViewMisc': {}, '../../sync/animation': {},
    skyrimPlatform: { FormType: { Book: 27, Potion: 46, Ingredient: 30 } },
    '../../sync/appearance': { getAppearance: () => ({ name: 'Finished character' }) }, '../../sync/actorvalues': {},
    '../../sync/equipment': { getEquipment: (actor, numChanges) => {
      assert.equal(actor, player);
      return { inv: { entries: [{ baseId: 0x12e46, count }] }, numChanges };
    } },
    '../../view/hostAttempts': {}, './remoteServer': {}, './deathService': {},
    '../../logging': { logTrace() {} },
  };
  const { SendInputsService } = load('sendInputsService.ts', dependencies);
  const service = new SendInputsService({
    Game: { getPlayer: () => player }, Ui: { isMenuOpen: () => menuOpen }, printConsole() {},
  }, {
    on: (...args) => events.on(...args), emitter,
    lookupListener: () => ({ blocksEquipmentInput: blocked, pendingAppearance: pending }),
  });
  const changed = () => events.emit('equip', { actor: player, baseObj: { getType: () => 26, getFormID: () => 0x12e46 } });
  return { service, dependencies, emitter, changed, setCount(value) { count = value; },
    setBlocked(value) { blocked = value; }, setMenuOpen(value) { menuOpen = value; },
    setPending(value) { pending = value; },
    send: () => service.sendEquipment(), appearance: () => service.sendAppearance() };
}

test('character preview suppresses equipment and item scripts but still submits the final appearance', () => {
  const h = equipmentHarness(), sent = [], itemEvents = [];
  h.emitter.on('sendMessageWithRefrId', e => sent.push(e.message));
  h.emitter.on('sendMessage', e => itemEvents.push(e.message));
  h.setCount(1); h.setBlocked(true); h.setMenuOpen(true);
  h.appearance(); h.changed(); h.send();
  assert.equal(sent.length, 0);
  assert.equal(itemEvents.length, 0);
  h.setMenuOpen(false); h.setPending({ generation: 1, actorIdx: 1, data: { name: 'Finished character' } });
  h.appearance(); h.send();
  assert.deepEqual(sent.map(m => m.t), [4]);
  h.setBlocked(false); h.send(); h.send();
  assert.deepEqual(sent.map(m => m.t), [4, 5]);
  h.changed();
  assert.deepEqual(itemEvents.map(m => m.t), [29]);
});

test('equipment waits for a valid inventory and retries without another equip event', () => {
  const h = equipmentHarness(), sent = [];
  h.emitter.on('sendMessageWithRefrId', e => sent.push(e.message));
  h.changed();
  for (const invalid of [-1, 0, 0x100000000, 1.5, NaN]) { h.setCount(invalid); h.send(); }
  assert.equal(sent.length, 0);
  h.setCount(1); h.send(); h.send();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].data.numChanges, 1);
  assert.equal(sent[0].data.inv.entries[0].count, 1);
});

test('the final appearance is retried until loadout confirmation and never re-read from the preview', () => {
  const h = equipmentHarness(), sent = [];
  const pending = { generation: 1, actorIdx: 1, data: { name: 'Finished character' } };
  h.setPending(pending);
  h.emitter.on('sendMessageWithRefrId', e => sent.push(e.message));
  h.appearance(); h.appearance(); assert.equal(sent.length, 1);
  h.service.lastAppearanceAttempt -= 1000; h.appearance();
  assert.equal(sent.length, 2); assert.equal(sent[1].data, pending.data);
  h.setPending(undefined); h.appearance(); assert.equal(sent.length, 2);
  h.setPending({ ...pending, generation: 2 }); h.appearance(); assert.equal(sent.length, 3);
});

test('an appearance send exception does not consume the pending submission', () => {
  const h = equipmentHarness(), sent = [];
  h.setPending({ generation: 1, actorIdx: 1, data: { name: 'Finished character' } });
  h.emitter.once('sendMessageWithRefrId', () => { throw Error('send failed'); });
  assert.throws(h.appearance, /send failed/);
  h.emitter.on('sendMessageWithRefrId', e => sent.push(e.message));
  h.appearance(); assert.equal(sent.length, 1);
});

test('native send failure retains the equipment change and sequence for retry', () => {
  const h = equipmentHarness(), sent = [];
  h.changed(); h.setCount(1);
  h.emitter.once('sendMessageWithRefrId', () => { throw Error('native serialization failed'); });
  assert.throws(h.send, /native serialization failed/);
  h.emitter.on('sendMessageWithRefrId', e => sent.push(e.message));
  h.send();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].data.numChanges, 1);
});

test('an equip event raised during send remains pending', () => {
  const h = equipmentHarness(), sent = [];
  h.changed(); h.setCount(1);
  h.emitter.once('sendMessageWithRefrId', h.changed);
  h.emitter.on('sendMessageWithRefrId', e => sent.push(e.message));
  h.send(); h.send(); h.send();
  assert.deepEqual(sent.map(m => m.data.numChanges), [1, 2]);
});

for (const direct of [true, false]) test(`manifest uses ${direct ? 'explicit server HTTP URL' : 'existing master API'}`, async () => {
  const requests = [], mods = [{ filename: 'Skyrim.esm', size: 123, crc32: 45 }];
  class HttpClient {
    constructor(base) { this.base = base; }
    async get(route) {
      requests.push({ base: this.base, route });
      return { status: 200, body: JSON.stringify({ versionMajor: 1, mods }) };
    }
  }
  const { SettingsService } = load('settingsService.ts', {
    skyrimPlatform: { HttpClient, printConsole() {}, Utility: { wait: async () => {} } },
    './clientListener': { ClientListener: class {} }, './authService': {},
    './timersService': {}, '../../logging': { logTrace() {} },
  });
  const config = { master: 'http://master.test/', 'server-master-key': 'test-realm' };
  if (direct) config['server-http-url'] = 'http://127.0.0.1:17778/';
  const service = new SettingsService({ settings: { 'skymp5-client': config } }, {});
  assert.equal(JSON.stringify(await service.getServerMods()), JSON.stringify(mods));
  assert.deepEqual(requests, [{
    base: direct ? 'http://127.0.0.1:17778' : 'http://master.test',
    route: direct ? '/manifest.json' : '/api/servers/test-realm/manifest.json',
  }]);
});

test('hosted movement sends ordinary yaw and refuses a stale private actor or model', () => {
  const {service, dependencies, emitter} = equipmentHarness();
  const copy=0xff001000, local=0xff002000, model={refrId:copy};
  const ref={id:local,handle:7,sceneFacing:{copy,model,ordinaryYaw:25,yaw:90}};
  const owned={state:{references:new Map([[local,ref]])},isCurrent: r=>!r.retired};
  service.controller.lookupListener=()=>({references:owned});
  service.sp.getReferenceHandle=()=>7;
  service.getInputOwner=()=>({getFormID:()=>local});
  dependencies['../../sync/movementGet'].getMovement=()=>({
    rot:[1,2,90],direction:15,runMode:'Walking',pos:[16,25,45]
  });
  const sent=[];
  emitter.on('sendMessageWithRefrId', e=>sent.push(e.message.data));
  const send=(id,form)=>{ service.lastSendMovementMoment.clear(); service.sendMovement(id,form); };
  send(copy,model);
  assert.deepEqual(sent,[{rot:[1,2,25],direction:80,runMode:'Walking',pos:[16,25,45]}]);
  send(copy+1,model); send(copy,undefined); send(copy,{...model});
  service.sp.getReferenceHandle=()=>8; send(copy,model);
  service.sp.getReferenceHandle=()=>7; ref.retired=true; send(copy,model);
  assert.equal(sent.length,1);
});

test("campaign journal HUD uses local objective text and drops a stale party update", () => {
  const { CampaignQuestService } = load('campaignQuestService.ts', {
    '../../campaign/questJournalReplica': require('../../skymp5-client/src/campaign/questJournalReplica.ts'),
    '../../messages': {MsgType:{CustomPacket:1}}, './networkingService': {},
    './clientListener': {ClientListener:class {}},
  });
  const emitter = new EventEmitter(), frame = new EventEmitter(), notices = [];
  const sp = {
    Game:{getFormFromFile:(id, plugin) => {
      assert.equal(id, 0x53306); assert.equal(plugin, 'Skyrim.esm');
      return {getFormID:()=>id, getName:()=>'Test quest'};
    }},
    getQuestObjectiveText:(_, index)=>index === 10 ? 'Speak to the witness' : 'Return to <Alias=Contact>',
    Debug:{notification:text=>notices.push(text)},
  };
  new CampaignQuestService(sp, {emitter, once:frame.once.bind(frame)});
  let subscriptionId;
  emitter.on('sendMessage', e=>{subscriptionId=JSON.parse(e.message.contentJsonDump).subscriptionId;});
  emitter.emit('campaignProjectionReady');
  function deliver(revision, objectives) {
    const journal = {schemaVersion:1, revision, actor:2, campaignOwner:1, instance:'campaign:1:inn',
      contextEpoch:'4:2', quests:{'53306:Skyrim.esm':{
        stage:10, stages:[10], running:true, started:true, completed:false, active:true, objectives,
      }}};
    emitter.emit('customPacketMessage', {message:{contentJsonDump:JSON.stringify({
      customPacketType:'boyhouse.questJournal', subscriptionId, sequence:revision, ok:true, journal,
    })}});
  }
  const visible = {displayed:true, completed:false, failed:false};
  deliver(1, {}); frame.emit('update');
  assert.deepEqual(notices, []);
  deliver(2, {10:visible}); frame.emit('update');
  deliver(3, {10:{...visible, completed:true},20:visible}); frame.emit('update');
  assert.deepEqual(notices, ['New objective \u2014 Speak to the witness',
    'Completed \u2014 Speak to the witness', 'New objective \u2014 Test quest (objective 20)']);
  deliver(4, {20:{...visible,failed:true}}); emitter.emit('campaignProjectionPending'); frame.emit('update');
  assert.equal(notices.length, 3);
});

test('resuming Helgen directly cancels the login watchdog before the first shared actor', () => {
  const { AuthService } = load('authService.ts', {
    crypto: require('node:crypto'), fs: {}, '../../features/authModel': {},
    '../../lib/functionInfo': {}, './clientListener': { ClientListener: class {} },
    skyrimPlatform: {}, './timersService': {}, '../../logging': { logTrace() {} },
    './networkingService': {}, '../../messages': {}, './settingsService': {},
  });
  const emitter = new EventEmitter(), frames = new EventEmitter();
  let reconnects = 0;
  const auth = new AuthService({ browser: {} }, {
    emitter, on: frames.on.bind(frames), once: frames.once.bind(frames),
    lookupListener: () => ({ reconnect() { ++reconnects; } }),
  });
  frames.emit('update');
  auth.loggingStartMoment = Date.now() - 16000;
  emitter.emit('nativeHelgenChanged', true);
  frames.emit('tick');
  assert.equal(reconnects, 0);
  assert.equal(auth.loggingStartMoment, 0);

  auth.loggingStartMoment = Date.now() - 16000;
  emitter.emit('nativeHelgenChanged', false);
  frames.emit('tick');
  assert.equal(reconnects, 1);
});
