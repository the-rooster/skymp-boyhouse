const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { ProjectionFeed } = require('../../skymp5-server/ts/campaign/projectionFeed.js');
const { WorldProjectionReplica } = require('../../skymp5-client/src/campaign/worldProjection.ts');
const { CampaignPacketChannel } = require('../../skymp5-client/src/campaign/campaignPacketChannel.ts');
const { NativeReferenceOperations } = require('../../skymp5-client/src/campaign/nativeReferenceOperations.ts');
const { OwnedReferenceLifetime, ordinarySceneYaw, maskHostedSceneYaw } = require('../../skymp5-client/src/campaign/ownedReferenceLifetime.ts');
const { ReferenceSuppression } = require('../../skymp5-client/src/campaign/referenceSuppression.ts');

test('the party gate releases its three authored guard leases on travel or another quest projection', () => {
  const { HelgenGateCast } = load('campaign/helgenGateCast.ts',{});
  const driver = 0x654f5, soldier = 0x654f9, otherDriver = 0x654f6, calls = [];
  const ref = (base, x = 20350) => ({getWorldSpace:() => ({getFormID:() => 0x3c}),
    getPositionX:() => x, getPositionY:() => -79500, getPositionZ:() => 8480,
    getBaseObject:() => ({getFormID:() => base}), isDeleted:() => false});
  const originals = new Map([[driver,ref(0x47cba)], [otherDriver,ref(0x47cba)], [soldier,ref(0x46794)]]);
  const entries = new Map();
  const leases = {state:{entries}, acquire(owner,id) {
    assert.ok(originals.has(id)); entries.set(id,{owners:new Set([owner])}); calls.push(id);
  }, release(owner,id) { entries.get(id)?.owners.delete(owner); },isSettled:() => true,error:() => undefined};
  let player = ref(7), managed;
  const gate = new HelgenGateCast({Game:{getPlayer:() => player,getFormEx:id => originals.get(id)},
    ObjectReference:{from:value => value}}, () => leases, id => managed === id);
  const select = (instance, isMe = true) => gate.select({actor:10,campaignOwner:10,instance},{
    messages:[{t:33,refrId:10,isMe,customPropsJsonDumps:[{propName:'helgenSharedGateCast',propValueJsonDump:'true'}]}]});
  select('',false); gate.update(1); assert.deepEqual(calls,[]);
  select('campaign:10:helgen'); gate.update(2); assert.deepEqual(calls,[driver,otherDriver,soldier]);
  select(''); gate.update(3); assert.equal(calls.length,3,'no release and reacquire during dismount');
  player=ref(7,30000); gate.update(400); assert.ok([...entries.values()].every(e => !e.owners.size));
  player=ref(7); originals.set(otherDriver,ref(0x47cba,100)); gate.update(700);
  assert.deepEqual(calls.slice(3),[driver,soldier],'another location owns a guard who has moved');
  managed = soldier; gate.update(1000);
  assert.equal(entries.get(soldier).owners.size,0,'a live authoritative original supersedes the gate lease');
  select('campaign:10:keep'); gate.update(1100); assert.ok([...entries.values()].every(e => !e.owners.size));
});
const { QuestJournalReplica } = require('../../skymp5-client/src/campaign/questJournalReplica.ts');
const root = path.resolve(__dirname, '../../skymp5-client');
const ts = require(require.resolve('typescript', { paths: [root, path.resolve(root, '../skymp5-server')] }));
function load(file, dependencies, globals = {}) {
  const source = ts.transpileModule(fs.readFileSync(path.join(root, 'src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(source, { ...globals, module, exports: module.exports, require: id => {
    assert.ok(id in dependencies, `Unexpected import ${id}`); return dependencies[id];
  } }, { filename: file });
  return module.exports;
}
const { WorldProjectionCoordinator } = load('campaign/worldProjectionCoordinator.ts', {
  './worldProjection': { WorldProjectionReplica },
});
const actor = 0xff000001;
const manifest = () => ({ schemaVersion: 1, actor, campaignOwner: actor, instance: '', contextEpoch: '1:1', identity: '', references: [] });
const baseline = epoch => ({ schemaVersion: 1, actor, packetEpoch: epoch, messages: [
  { t: 32, eventSources: [], updateOwnerFunctions: [], updateNeighborFunctions: [] },
  { t: 33, idx: 1, refrId: actor, isMe: true, transform: { pos: [0, 0, 0], rot: [0, 0, 0], worldOrCell: 60 },
    props: { inventory: { entries: [] }, isRaceMenuOpen: false }, customPropsJsonDumps: [] },
] });

function bindingFixture(enabled = true, initiallyConnected = false) {
  const emitter = new EventEmitter(), events = new EventEmitter(), channel = new CampaignPacketChannel();
  const packets = [], sent = [], calls = [], diagnostics = [], notices = [], storage = {};
  let now = Date.now();
  let blocked = false;
  let connected = initiallyConnected, nonce = 0, epoch = '', data = manifest(), engineError;
  const feed = new ProjectionFeed({ connected: () => connected, actor: () => actor,
    instance: () => data.instance, read: () => structuredClone(data), block: (_user, value) => { blocked = value; }, blocked: () => blocked,
    beginEpoch: () => (epoch = (++nonce).toString(16).padStart(32, '0')), epoch: () => epoch,
    baseline: (_user, token) => baseline(token), send: (_user, packet) => packets.push(packet),
    close() { assert.fail('Unexpected server close'); },
  });
  class NetworkingService {}
  const network = {
    get packetEpochRequired() { return channel.enabled; },
    requirePacketEpoch: () => channel.requireEpoch(), selectPacketEpoch: value => channel.select(value),
    drainPacketEpoch: value => channel.drain(value, () => {}), releasePacketEpoch: value => channel.release(value, () => {}),
    isConnected: () => connected,
    close() { calls.push('close'); connected = false; emitter.emit('connectionDisconnect', {}); },
    reconnect() { calls.push('reconnect'); },
  };
  const controller = { emitter, on: (...args) => events.on(...args), once: (...args) => events.once(...args),
    lookupListener: type => { assert.equal(type, NetworkingService); return network; } };
  const engine = { cancel() {}, disconnect() {}, apply() { calls.push('apply'); }, release() { calls.push('release'); },
    presentSceneDialogue(cue) { calls.push(['say', cue.sequence]); return 'submitted'; },
    drained: () => ({ ready: true }), observe: () => ({ ready: !engineError, error: engineError }) };
  emitter.on('sendMessage', e => {
    const packet = channel.outgoing(e.message);
    if (!packet) return;
    const content = JSON.parse((packet.t === 34 ? packet.message : packet).contentJsonDump);
    sent.push(content);
    if (content.customPacketType === 'boyhouse.projection') feed.packet(0, content);
  });
  const dependencies = {
    '../../campaign/worldProjectionCoordinator': { WorldProjectionCoordinator },
    '../../campaign/questJournalReplica': { QuestJournalReplica },
    '../../campaign/helgenCartRenderer': load('campaign/helgenCartRenderer.ts',{}),
    '../../campaign/playerDialoguePanel': require('../../skymp5-client/src/campaign/playerDialoguePanel.ts'),
    '../../messages': { MsgType: { CustomPacket: 1 } }, '../../logging': { logError() {} },
    './clientListener': { ClientListener: class {} }, './networkingService': { NetworkingService },
  };
  const { CampaignProjectionService } = load('services/services/campaignProjectionService.ts', dependencies, { Date: { now: () => now } });
  const { CampaignQuestService } = load('services/services/campaignQuestService.ts', dependencies);
  const sp = { storage, settings: { 'skymp5-client': { 'campaign-projection': enabled } },
    writeLogs: (...args)=>diagnostics.push(args),
    browser:{executeJavaScript(script){notices.push(script);},setVisible(){}} };
  const projection = new CampaignProjectionService(sp, controller, engine);
  const journal = new CampaignQuestService(sp, controller);
  function deliver() {
    while (packets.length) emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(packets.shift()) } });
  }
  return { emitter, events, sent, calls, diagnostics, notices, channel, projection, journal, storage, engine, sp, feed, packets, elapse(ms) { now += ms; },
    connect() { connected = true; feed.connect(0); emitter.emit('connectionAccepted', {}); },
    deliver, error(value) { engineError = value; },
    release() { deliver(); events.emit('tick'); events.emit('update'); deliver(); events.emit('update'); },
    replace() { feed.pauseActor(actor); data = { ...data, contextEpoch: '1:2' }; feed.poll(); deliver(); },
  };
}

test('only a client with private seats and native carriage pacification advertises moving wagons', () => {
  for (const [seats,procession] of [[true,true],[true,false],[false,true]]) {
    const f = bindingFixture();
    f.engine.supportsHelgenCart = seats;
    f.engine.supportsHelgenProcession = procession;
    f.events.emit('tick');
    f.connect();
    const hello = f.sent.find(packet => packet.action === 'hello');
    assert.equal(hello.helgenProcessionVersion, seats && procession ? 2 : undefined);
    assert.equal(f.feed.supportsHelgenProcession(0), seats && procession);
    assert.equal(hello.helgenCartVersion, seats ? 2 : undefined);
    assert.equal(hello.helgenConvoyVersion, seats ? 1 : undefined);
  }
});

test('service bindings subscribe the journal only after real coordinator release and replace its subscription per phase', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect();
  assert.equal(f.sent.filter(p => p.customPacketType === 'boyhouse.questJournal').length, 0);
  f.deliver(); f.events.emit('tick'); f.events.emit('update');
  assert.equal(f.projection.coordinator.status.phase, 'awaiting-ready');
  assert.equal(f.sent.filter(p => p.customPacketType === 'boyhouse.questJournal').length, 0);
  f.deliver(); f.events.emit('update');
  const first = f.sent.at(-1); assert.equal(first.action, 'subscribe');
  const packet = { customPacketType: 'boyhouse.questJournal', subscriptionId: first.subscriptionId,
    sequence: 1, ok: true, journal: { schemaVersion: 1, revision: 1, actor, campaignOwner: actor,
      instance: '', contextEpoch: '1:1', quests: {} } };
  f.emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(packet) } });
  assert.ok(f.journal.replica.snapshot());
  f.replace(); assert.equal(f.journal.replica.snapshot(), undefined);
  f.emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(packet) } });
  assert.equal(f.journal.replica.snapshot(), undefined);
  f.release(); const second = f.sent.at(-1);
  assert.equal(second.action, 'subscribe'); assert.notEqual(second.subscriptionId, first.subscriptionId);
  assert.equal(f.storage.boyhouseProjectionCoordinator, f.projection.coordinator);
  assert.equal(f.calls.filter(c => c === 'release').length, 2);
});

test('pre-campaign lobby can wait at the main menu and resumes the ordinary projection timeout on departure', () => {
  const f = bindingFixture();
  f.events.emit('tick');
  f.connect();
  f.emitter.emit('campaignLobbyChanged', true);
  f.elapse(120000);
  f.events.emit('tick');
  assert.equal(f.projection.coordinator.status.phase, 'lobby');
  assert.equal(f.channel.outgoing({t:2}), undefined);
  assert.ok(!f.calls.includes('apply'));
  f.emitter.emit('campaignLobbyChanged', false);
  f.release();
  assert.equal(f.projection.coordinator.status.phase, 'ready');

  const stalled = fixture();
  stalled.coordinator.setLobbyOpen(true);
  stalled.advance(120000);
  stalled.coordinator.advance(false);
  assert.equal(stalled.coordinator.status.phase, 'lobby');
  stalled.coordinator.setLobbyOpen(false);
  stalled.advance(30001);
  stalled.coordinator.advance(false);
  assert.equal(stalled.coordinator.status.phase, 'failed');
});

test('a blocked native step and the disconnect reason reach the log and notice',()=>{
  const f=bindingFixture();
  f.events.emit('tick'); f.connect(); f.deliver();
  f.engine.drained=()=>({ready:false,waiting:'releasing the previous wagon seat'});
  for(let i=0;i<40;++i) f.events.emit('tick');
  const matched=f.diagnostics.filter(entry=>entry[2].includes('previous wagon seat'));
  assert.equal(matched.length,1); assert.match(matched[0][2],/draining/);
  f.emitter.emit('connectionDisconnect',{reason:'Player loadout failed: fixture error'});
  const issue = 'Campaign connection closed during draining, releasing the previous wagon seat. Player loadout failed: fixture error';
  assert.ok(f.notices.some(script => script.includes(issue)));
  assert.ok(f.diagnostics.some(entry => entry[2].includes(issue)));
  assert.equal(f.projection.coordinator.status.phase,'disconnected');
});

test('a character creation failure after world release reaches the log and player notice', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.release();
  assert.equal(f.projection.coordinator.status.phase, 'ready');
  f.emitter.emit('connectionDisconnect', {reason:'Player loadout failed: appearance could not be read'});
  const issue = 'Campaign connection closed. Player loadout failed: appearance could not be read';
  assert.ok(f.notices.some(script => script.includes(issue)));
  assert.ok(f.diagnostics.some(entry => entry[2] === issue));
});

test('party UI starts at authenticated lobby state and ignores old clicks after disconnect or departure', () => {
  class NetworkingService {}
  let now = 1000;
  const emitter = new EventEmitter(), events = new EventEmitter(), renders = [], open = [], messages = [];
  const { CampaignLobbyService } = load('services/services/campaignLobbyService.ts', {
    '../../campaign/lobbyPanel': {lobbyPanelScript: (state, token) => ({state, token})},
    '../../campaign/lobbyState': require('../../skymp5-client/src/campaign/lobbyState.ts'),
    '../../messages': {MsgType:{CustomPacket:1}}, './clientListener': {ClientListener:class{}},
    './networkingService': {NetworkingService},
  }, {Date:{now:() => now}});
  new CampaignLobbyService({ browser:{executeJavaScript: value => renders.push(value)} }, {
    emitter, on:(...args) => events.on(...args),
    lookupListener: () => ({close:() => emitter.emit('connectionDisconnect', {})}),
  });
  emitter.on('campaignLobbyChanged', v => open.push(v));
  emitter.on('sendMessage', e => messages.push(JSON.parse(e.message.contentJsonDump)));
  const send = body => emitter.emit('customPacketMessage', {message:{contentJsonDump:JSON.stringify({
    version:1, customPacketType:'boyhouse.lobby', ...body
  })}});
  const state = {op:'state', self:1, inviteFrom:null, openingAvailable:false,
    players:[{id:1,name:'A',ready:false,leader:null},{id:2,name:'B',ready:false,leader:null}]};
  const click = (token, action, value) => events.emit('browserMessage', {arguments:['boyhouseCampaignLobby',token,action,value]});
  send(state);
  assert.deepEqual(renders, []);
  emitter.emit('connectionAccepted', {});
  send(state);
  const first = renders.at(-1).token;
  // An early CEF front-loaded notification can precede its native OnLoadEnd.
  emitter.emit('browserWindowLoaded', {});
  const dropped = renders.length;
  now += 1001;
  events.emit('tick');
  assert.equal(renders.length, dropped + 1);
  click(first, 'rendered', 0);
  now += 1001;
  events.emit('tick');
  assert.equal(renders.length, dropped + 1);
  click(first, 'invite', 2);
  assert.equal(messages.at(-1).target, 2);
  send({...state, inviteFrom:2});
  click(first, 'start', 0);
  click(renders.at(-1).token, 'accept', 2);
  assert.deepEqual(messages.map(p => p.action), ['invite','accept']);
  send({op:'departed'});
  send(state);
  assert.equal(renders.at(-1).state, undefined);
  assert.deepEqual(open, [true,false]);
  emitter.emit('connectionAccepted', {});
  send(state);
  click(renders.at(-1).token, 'disconnect', 0);
  send(state);
  assert.deepEqual(open, [true,false,true,false]);

  // A legacy server can spawn immediately. Neither delayed lobby traffic nor
  // the retry timer from the previous connection may reopen the overlay.
  emitter.emit('connectionAccepted', {});
  emitter.emit('createActorMessage', {message:{isMe:true}});
  send(state);
  now += 2000;
  events.emit('tick');
  assert.equal(renders.at(-1).state, undefined);
});

const sceneCue = (epoch, sequence) => ({ customPacketType: 'boyhouse.sceneDialogue', protocolVersion: 1,
  packetEpoch: epoch, sequence, sceneId: 0x900, actionIndex: 0, speaker: 0xff001000, topicId: 0x901 });

test('scene dialogue waits for engine release, ignores duplicates, and discards pending lines on replacement', () => {
  const f = bindingFixture(), send = p => f.emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(p) } });
  const say = () => f.calls.filter(Array.isArray).map(c => c[1]);
  f.events.emit('tick'); f.connect(); f.deliver(); f.events.emit('tick'); f.events.emit('update');
  const epoch = f.projection.coordinator.replica.packetEpoch;
  send(sceneCue(epoch, 1)); // no server ready yet
  f.deliver(); assert.equal(f.projection.coordinator.status.phase, 'releasing');
  send(sceneCue(epoch, 2)); send(sceneCue(epoch, 2)); send(sceneCue(epoch, 1));
  send({ ...sceneCue(epoch, 3), speaker: 0x100 });
  send({ ...sceneCue(epoch, 3), sceneId: -1 }); send({ ...sceneCue(epoch, 3), protocolVersion: 5 });
  send({ ...sceneCue(epoch, 3), actionIndex: 0.5 }); send(sceneCue(epoch, Number.MAX_SAFE_INTEGER + 1));
  send({ ...sceneCue(epoch, 3), topicId: null }); send(sceneCue('f'.repeat(32), 3));
  f.events.emit('tick'); assert.deepEqual(say(), []);
  f.events.emit('update'); f.events.emit('update'); assert.deepEqual(say(), [2]);
  send(sceneCue(epoch, 3)); f.replace(); f.release();
  const replacement = f.projection.coordinator.replica.packetEpoch; assert.notEqual(replacement, epoch);
  send(sceneCue(epoch, 4)); send(sceneCue(replacement, 1)); f.events.emit('update');
  assert.deepEqual(say(), [2, 1]);
  for (let n = 2; n <= 40; ++n) send(sceneCue(replacement, n));
  for (let n = 0; n < 42; ++n) f.events.emit('update');
  assert.deepEqual(say().slice(2), Array.from({ length: 32 }, (_, i) => i + 9));
  send(sceneCue(replacement, 41)); f.emitter.emit('connectionDisconnect', {}); f.events.emit('update');
  assert.equal(say().at(-1), 40);
});

test('a reply waits for the preceding speaker to load and dialogue is submitted in authored order', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.release();
  const epoch = f.projection.coordinator.replica.packetEpoch, attempts = [], submitted = [];
  let readiness = 'missing';
  f.engine.presentSceneDialogue = cue => {
    attempts.push(cue.sequence);
    if (cue.sequence === 1 && readiness !== 'loaded') return readiness;
    submitted.push(cue.sequence); return 'submitted';
  };
  const send = (n, speaker) => f.emitter.emit('customPacketMessage', { message: { contentJsonDump:
    JSON.stringify({ ...sceneCue(epoch, n), speaker }) } });
  send(1, 0xff001000); send(2, 0xff001001);
  f.events.emit('update'); readiness = 'unloaded'; f.events.emit('update');
  assert.deepEqual(attempts, [1, 1]); assert.deepEqual(submitted, []);
  readiness = 'loaded'; f.events.emit('update'); assert.deepEqual(submitted, [1]);
  f.events.emit('update'); assert.deepEqual(submitted, [1, 2]);
  assert.deepEqual(attempts, [1, 1, 1, 2]);
});

test('an expired first speaker is skipped and cannot speak over the later reply', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.release();
  const epoch = f.projection.coordinator.replica.packetEpoch, submitted = [], attempts = [];
  let loaded = false;
  f.engine.presentSceneDialogue = cue => {
    attempts.push(cue.sequence);
    if (cue.sequence === 1 && !loaded) return 'missing';
    submitted.push(cue.sequence); return 'submitted';
  };
  const send = (n, speaker) => f.emitter.emit('customPacketMessage', { message: { contentJsonDump:
    JSON.stringify({ ...sceneCue(epoch, n), speaker }) } });
  send(1, 0xff001000); f.events.emit('update'); f.elapse(4000); send(2, 0xff001001);
  f.events.emit('update'); assert.deepEqual(submitted, []);
  f.elapse(1001); loaded = true; f.events.emit('update'); assert.deepEqual(submitted, [2]);
  send(1, 0xff001000); f.events.emit('update'); assert.deepEqual(submitted, [2]);
  assert.deepEqual(attempts, [1, 1, 2]);
});

test('a newer timed slot replaces a waiting line before the next update and preserves manual FIFO', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.release();
  const epoch = f.projection.coordinator.replica.packetEpoch, attempts = [], submitted = [];
  let loaded = false;
  f.engine.presentSceneDialogue = cue => {
    attempts.push(cue.sequence);
    if (!loaded) return 'missing';
    submitted.push(cue.sequence); return 'submitted';
  };
  const send = (n, slotMs) => f.emitter.emit('customPacketMessage', { message: { contentJsonDump:
    JSON.stringify({ ...sceneCue(epoch, n), slotMs }) } });
  send(1, 1000); f.events.emit('update');
  send(2); send(3); send(4, 1000);
  send(4, 1); // A duplicate must not shorten the active slot.
  for (const slot of [null, 0, -1, 0.5, '1000', Number.MAX_SAFE_INTEGER + 1]) send(5, slot);
  f.elapse(100); loaded = true;
  for (let i = 0; i < 4; ++i) f.events.emit('update');
  assert.deepEqual(attempts, [1, 2, 3, 4]); assert.deepEqual(submitted, [2, 3, 4]);
  send(5, 250); f.events.emit('update'); assert.deepEqual(submitted, [2, 3, 4, 5]);
});

test('an unpresented timed cue expires at its slot boundary or five seconds, whichever arrives first', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.release();
  const epoch = f.projection.coordinator.replica.packetEpoch;
  const send = (n, slotMs) => f.emitter.emit('customPacketMessage', { message: { contentJsonDump:
    JSON.stringify({ ...sceneCue(epoch, n), slotMs }) } });
  send(1, 250); f.elapse(250); f.events.emit('update');
  send(2, 6000); f.elapse(5000); f.events.emit('update');
  send(3, 250); f.elapse(249); f.events.emit('update');
  assert.deepEqual(f.calls.filter(Array.isArray), [['say', 3]]);
});

test('a deferred projection failure cannot close a newer connection', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.deliver(); f.events.emit('tick');
  f.error('Native application failed'); f.events.emit('update');
  assert.equal(f.projection.coordinator.status.phase, 'failed');
  assert.equal(f.calls.includes('close'), false, 'Do not destroy native client from a packet callback');
  f.emitter.emit('connectionDisconnect', {}); f.error(undefined); f.connect();
  f.events.emit('tick'); assert.equal(f.calls.includes('close'), false);
  f.release(); assert.equal(f.projection.coordinator.status.phase, 'ready');
});

test('disabled projection preserves legacy login and hot reload reconnects an enabled existing connection', () => {
  const disabled = bindingFixture(false); disabled.events.emit('tick'); disabled.connect();
  assert.equal(disabled.sent.length, 1); assert.equal(disabled.sent[0].action, 'subscribe');
  assert.equal(disabled.channel.enabled, false); assert.equal(disabled.calls.length, 0);
  const reload = bindingFixture(true, true); reload.events.emit('tick');
  assert.deepEqual(reload.calls, ['close', 'reconnect']);
});

test('confirmed character creation establishes a fresh journal subscription after its input gate', () => {
  const f = bindingFixture(); f.events.emit('tick'); f.connect(); f.release();
  const first = f.sent.at(-1);
  f.emitter.emit('playerCreationComplete');
  const second = f.sent.at(-1);
  assert.equal(second.action, 'subscribe'); assert.notEqual(first.subscriptionId, second.subscriptionId);
});

function fixture() {
  const channel = new CampaignPacketChannel(), packets = [], sent = [], calls = [], closed = [], delivered = [];
  let now = 0, nonce = 0, epoch = '', blocked = true, connected = true, data = manifest();
  let drained = false, ready = false, error, onApply = () => {}, onObserve = () => {}, onDeliver = () => {};
  const feed = new ProjectionFeed({ connected: () => connected, actor: () => actor, instance: () => data.instance,
    read: () => structuredClone(data), block: (_user, value) => { blocked = value; },
    beginEpoch: () => { epoch = (++nonce).toString(16).padStart(32, '0'); return epoch; }, epoch: () => epoch,
    baseline: (_user, token) => baseline(token), send: (_user, packet) => packets.push(structuredClone(packet)),
    close: (_user, reason) => { connected = false; closed.push(String(reason)); },
  }, () => now);
  const deliver = message => { delivered.push(message); onDeliver(message); };
  const engine = {
    cancel() { calls.push('cancel'); ready = false; },
    drained: () => ({ ready: drained, error }),
    apply(projection, world) { calls.push(['apply', projection, world]); onApply(); },
    observe() { onObserve(); return { ready, error }; },
    release() { calls.push('release'); }, disconnect() { calls.push('disconnect'); },
  };
  const coordinator = new WorldProjectionCoordinator(engine, {
    block: token => token ? channel.select(token) : channel.requireEpoch(),
    send: message => { sent.push(message); feed.packet(0, message); },
    drain: token => channel.drain(token, deliver), release: token => channel.release(token, deliver),
    close: reason => closed.push(reason),
  }, () => now);
  feed.connect(0); coordinator.connect('one');
  return { coordinator, feed, channel, packets, sent, calls, closed, delivered, engine,
    get blocked() { return blocked; }, get epoch() { return epoch; },
    deliver() { while (packets.length) coordinator.receive(packets.shift()); },
    drained(value = true) { drained = value; }, ready(value = true) { ready = value; }, error(value) { error = value; },
    advance(ms) { now += ms; }, onApply(fn) { onApply = fn; }, onObserve(fn) { onObserve = fn; }, onDeliver(fn) { onDeliver = fn; },
    replace() { feed.pauseActor(actor); data = { ...data, contextEpoch: '1:2' }; feed.poll(); this.deliver(); },
    bootstrap() { this.deliver(); this.drained(); coordinator.advance(false); },
  };
}

test('a baseline waits for old work, then engine observation, then server release before input opens', () => {
  const f = fixture(); f.deliver(); f.coordinator.advance(false);
  assert.equal(f.coordinator.status.phase, 'draining'); assert.equal(f.calls.some(c => Array.isArray(c)), false);
  f.drained(); f.coordinator.advance(false); assert.equal(f.coordinator.status.phase, 'applying');
  assert.equal(f.calls.filter(c => Array.isArray(c)).length, 1);
  f.ready(); f.coordinator.advance(false); assert.equal(f.sent.length, 1, 'Tick cannot certify engine work');
  f.coordinator.advance(true); assert.equal(f.coordinator.status.phase, 'awaiting-ready');
  assert.equal(f.channel.ready, false); assert.equal(f.calls.includes('release'), false);
  f.deliver(); f.coordinator.advance(true);
  assert.equal(f.coordinator.status.phase, 'ready'); assert.equal(f.channel.ready, true);
  assert.equal(f.calls.filter(c => c === 'release').length, 1); assert.equal(f.blocked, false);
});

test('replication received during loading is applied and observed before gameplay release', () => {
  const f = fixture(); f.bootstrap();
  f.channel.incoming({ t: 34, epoch: f.epoch, message: { t: 33, idx: 5 } }, () => assert.fail());
  f.ready(); f.coordinator.advance(true); f.deliver();
  f.onDeliver(() => f.ready(false)); f.coordinator.advance(true);
  assert.equal(f.delivered.length, 1); assert.equal(f.coordinator.status.phase, 'releasing');
  assert.equal(f.channel.outgoing({ t: 2 }), undefined); assert.equal(f.calls.includes('release'), false);
  f.ready(); f.coordinator.advance(true); assert.equal(f.channel.ready, true);
});

test('superseding a locally applied transition discards its old acknowledgement and pending input', () => {
  const f = fixture(); f.bootstrap(); f.ready(); f.coordinator.advance(true);
  const old = f.sent.at(-1), oldReady = f.packets.shift();
  f.replace(); assert.equal(f.coordinator.receive(oldReady), false);
  f.coordinator.advance(false); f.ready(); f.coordinator.advance(true);
  assert.notEqual(f.sent.at(-1).token, old.token); assert.equal(f.calls.includes('release'), false);
  f.deliver(); f.coordinator.advance(true); assert.equal(f.coordinator.status.phase, 'ready');
});

test('an engine observation that triggers another transition cannot acknowledge its old result', () => {
  const f = fixture(); f.bootstrap(); f.ready();
  f.onObserve(() => { f.onObserve(() => {}); f.replace(); f.ready(); });
  f.coordinator.advance(true);
  assert.equal(f.sent.filter(packet => packet.action === 'ack').length, 0);
  assert.equal(f.channel.ready, false); assert.equal(f.coordinator.status.phase, 'draining');
});

test('a reentrant epoch replacement while draining replication cannot reopen the old world', () => {
  const f = fixture(); f.bootstrap();
  f.channel.incoming({ t: 34, epoch: f.epoch, message: { t: 2 } }, () => assert.fail());
  f.ready(); f.coordinator.advance(true); f.deliver(); f.onDeliver(() => f.replace());
  f.coordinator.advance(true);
  assert.equal(f.channel.ready, false); assert.equal(f.calls.includes('release'), false);
  assert.equal(f.coordinator.status.phase, 'draining');
});

for (const where of ['drain', 'apply', 'observe']) test(`${where} failure keeps input blocked and reports failure once`, () => {
  const f = fixture(); f.deliver();
  if (where === 'drain') f.error('old native call failed');
  else {
    f.drained();
    if (where === 'apply') f.onApply(() => { throw Error('baseline dispatch failed'); });
    f.coordinator.advance(false);
    if (where === 'observe') f.error('new native call failed');
  }
  f.coordinator.advance(true); f.coordinator.advance(true);
  assert.equal(f.coordinator.status.phase, 'failed'); assert.equal(f.channel.ready, false);
  assert.equal(f.sent.filter(packet => packet.action === 'failed').length, 1);
  assert.equal(f.calls.includes('release'), false); assert.ok(f.closed.length > 0);
});

test('partial transfers and repeated replacement manifests cannot extend the transition deadline', () => {
  const f = fixture(); f.coordinator.receive(f.packets.shift()); f.advance(29000); f.replace();
  f.advance(1001); f.coordinator.advance(false);
  assert.equal(f.coordinator.status.phase, 'failed'); assert.match(f.coordinator.status.error, /timed out/);
  assert.equal(f.channel.ready, false);
});

test('disconnect and a new session reject all previous control packets', () => {
  const f = fixture(), old = [...f.packets]; f.coordinator.disconnect();
  old.forEach(packet => assert.equal(f.coordinator.receive(packet), false));
  f.feed.connect(0); f.coordinator.connect('two');
  old.forEach(packet => assert.equal(f.coordinator.receive(packet), false));
  assert.equal(f.coordinator.status.phase, 'receiving'); assert.equal(f.channel.ready, false);
});

function engineFixture(options = {}) {
  const events = new EventEmitter(), emitter = new EventEmitter(), pending = [], errors = [], calls = [];
  const forms = new Map([[0x100, { handle: 10, base: 123, actor: true, disabled: false, blocked: false }],
    [0x14, { handle: 20, base: 7, actor: true, disabled: false, blocked: false }]]);
  const flags = options.flags || [true, true, true, true, false, true, true, false];
  let frame = 0, native, owned, suppression, engine, playerReady = false, spawn, viewsReady = false, nativeNoOp = false;
  let world = { forms: [], playerCharacterFormIdx: -1 }, originalReady = true, actorValueProgress = { ready: true };
  const reference = id => {
    const state = forms.get(id); if (!state) return null;
    const captured = frame, valid = () => assert.equal(frame, captured, 'Wrapper escaped native callback');
    const job = (name, effect) => { valid(); calls.push(name); return new Promise(resolve => pending.push({ name,
      finish() { effect(); resolve(); } })); };
    return { getFormID() { valid(); return id; }, getBaseObject() { valid(); return { getFormID: () => state.base }; },
      isDeleted() { valid(); return !!state.deleted; }, isDisabled() { valid(); return state.disabled; },
      isActivationBlocked() { valid(); return state.blocked; }, blockActivation(value) { valid(); state.blocked = value; },
      isInDialogueWithPlayer: () => false, getDialogueTarget: () => null, actor: state.actor, kind: state.kind,
      isDead() { valid(); return !!state.dead; }, is3DLoaded() { valid(); return !!state.loaded; },
      getParentCell() { valid(); return { getFormID: () => state.cell ?? 81 }; },
      getName() { valid(); return state.name; }, getDisplayName() { valid(); return state.name; },
      getDistance(other) { valid(); return Math.abs((state.x || 0) - other.getPositionX()); },
      getWorldSpace() { valid(); return state.world ? { getFormID: () => state.world } : null; },
      getAngleX() { valid(); return state.pitch ?? 0; }, getAngleY() { valid(); return state.roll ?? 0; },
      getAngleZ() { valid(); return state.yaw ?? 0; }, getPositionZ() { valid(); return state.z ?? 0; },
      stopTranslation() { valid(); calls.push(['stop-translation',id]); },
      setMotionType: motion => job('motion',() => { state.motion = motion; }),
      setAngle: (pitch,roll,yaw) => job('angles',() => Object.assign(state,{pitch,roll,yaw})),
      setPosition: (x,y,z) => job('position',() => Object.assign(state,{x,y,z})),
      getPositionX() { valid(); return state.x || 0; }, getPositionY() { valid(); return state.y || 0; },
      clearLookAt() { valid(); calls.push(['clear-look', id]); },
      getCombatTarget() { valid(); return null; },
      isInCombat() { valid(); return !!state.combat; }, isWeaponDrawn() { valid(); return !!state.drawn; },
      enableAI(enabled) { valid(); state.aiEnabled=enabled; }, isAIEnabled() { valid(); return !!state.aiEnabled; },
    stopCombat() { valid(); state.combat=false; }, sheatheWeapon() { valid(); state.drawn=false; },
      tetherToHorse(horse) { valid(); state.horse = horse?.getFormID() ?? 0; },
      translateTo(x,y,z,pitch,roll,yaw,speed) { valid(); assert.ok(speed>0);
        if (!state.frozen) Object.assign(state,{x,y,z,pitch,roll,yaw}); },
      setAnimationVariableFloat(name,value) { valid(); state[name]=value; },
      getSitState() {
      valid();
      return state.vehicle && !state.standing && (!state.needsAliasPackage || state.restrained) ? 3 : 0;
    }, isOnMount() { valid(); return false; },
      getFurnitureReference() { valid(); return null; },
    keepOffsetFromActor(other,...offset) { valid(); state.walkOffset=[other.getFormID(),...offset]; },
    clearKeepOffsetFromActor() { valid(); delete state.walkOffset; },
      setRestrained(active) { valid(); calls.push(['restraint',id,active]); if (!state.refuseRestraint) state.restrained=active; },
    setVehicle(vehicle) { valid(); state.vehicle = vehicle?.getFormID() ?? 0; },
      playIdle(idle) { valid(); if (state.refuseIdle) return false; state.idle=idle.getFormID(); return true; },
      waitForAnimationEvent(name) { valid(); assert.equal(name,'ExitCartEnd'); return Promise.resolve(true); },
      setHeadTracking(on) { valid(); calls.push(['track', id, on]); },
      setLookAt(other, pathing) { valid(); calls.push(['look', id, other.getFormID(), pathing]); },
      say(topic, speakAs, inHead) { valid(); calls.push(['say', id, topic.getFormID(), speakAs, inHead]); },
      disable: () => job('disable', () => { state.disabled = true; }),
      enable: () => job('enable', () => { state.disabled = false; }),
      delete: () => job('delete', () => { state.deleted = true; }),
    };
  };
  const sp = { settings: {'skymp5-client':{}}, storage: options.storage || {}, ObjectReference: { from: value => value },
    Actor: { from: value => value?.actor ? value : null },
    Idle: { from: value => value?.kind === 'IDLE' ? value : null },
    Debug: { sendAnimationEvent: (actor,name) => calls.push(['animation', actor.getFormID(), name]) },
    NetImmerse: {hasNode: () => true,
      getNodeScale: npc => forms.get(npc.getFormID()).scale ?? 1,
      setNodeScale: (npc,_node,scale) => {forms.get(npc.getFormID()).scale=scale;} },
    Scene: { from: value => value?.kind === 'SCEN' ? value : null }, Topic: { from: value => value?.kind === 'DIAL' ? value : null },
    getReferenceHandle: id => forms.get(id)?.deleted ? 0 : forms.get(id)?.handle || 0,
    setCarriageIgnoreCombat(id,handle,active) {
      const form=forms.get(id); if (form?.handle!==handle) return undefined;
      const old=!!form.ignoringCombat; form.ignoringCombat=active; return old;
    },
    writeLogs(){},
    TESModPlatform: { setWeaponDrawnMode() {} }, Game: { getPlayer: () => reference(0x14), getFormEx: reference,
      disablePlayerControls(...mask) { if (!nativeNoOp) mask.slice(0, 8).forEach((change, i) => { if (change) flags[i] = false; }); },
      enablePlayerControls(...mask) { if (!nativeNoOp) mask.slice(0, 8).forEach((change, i) => { if (change) flags[i] = true; }); },
    } };
  ['Movement', 'Fighting', 'CamSwitch', 'Looking', 'Sneaking', 'Menu', 'Activate', 'Journal'].forEach((name, i) => {
    sp.Game[`is${name}ControlsEnabled`] = () => flags[i];
  });
  class OwnedToken {} class WorldCleanerService {} class WorldView {} class RemoteServer {} class PlayerSpawnService {} class NetworkingService {} class PlayerLoadoutService {} class ActorFactionsService {}
  const loadout = { blocksGameplayInput: false, creationMenuActive: false, projectionReadiness: { ready: true },
    failCreation(error) { this.projectionReadiness = { ready: false, error }; } };
  const factions = { blocksGameplayInput: false, readiness: { ready: true }, drained: { ready: true }, prepareDisposal: () => true };
  const dependencies = {
    './clientListener': { ClientListener: class {} }, '../../logging': { logError: (...args) => errors.push(args) },
    '../../campaign/helgenCartRenderer': load('campaign/helgenCartRenderer.ts',{}),
    '../../campaign/helgenProcession': load('campaign/helgenProcession.ts',{}),
    '../../campaign/helgenSeats': load('campaign/helgenSeats.ts',{}),
    '../../campaign/helgenGateCast': load('campaign/helgenGateCast.ts',{}),
    '../../sync/animation': {allowPrisonerCartIdles(id,letter) {calls.push(['allow-idles',id,letter]);}},
    skyrimPlatform: {MotionType:{Dynamic:1,Keyframed:4}},
    '../../campaign/nativeReferenceOperations': { NativeReferenceOperations },
    '../../campaign/ownedReferenceLifetime': { OwnedReferenceLifetime, ordinarySceneYaw },
    '../../campaign/referenceSuppression': { ReferenceSuppression }, './ownedReferenceService': { OwnedReferenceService: OwnedToken },
    './worldCleanerService': { WorldCleanerService }, '../../view/worldView': { WorldView },
    './remoteServer': { RemoteServer }, './playerSpawnService': { PlayerSpawnService }, './networkingService': { NetworkingService },
    './playerLoadoutService': { PlayerLoadoutService },
    './actorFactionsService': { ActorFactionsService },
  };
  const { NativeReferenceOperationService } = load('services/services/nativeReferenceOperationService.ts', dependencies);
  dependencies['./nativeReferenceOperationService'] = { NativeReferenceOperationService };
  const { OwnedReferenceService } = load('services/services/ownedReferenceService.ts', dependencies);
  const { ReferenceSuppressionService } = load('services/services/referenceSuppressionService.ts', dependencies);
  dependencies['./referenceSuppressionService'] = { ReferenceSuppressionService };
  const { NativeWorldProjectionService } = load('services/services/nativeWorldProjectionService.ts', dependencies);
  const view = { allowed: true, aliases: [], setFormViewUpdateAllowed(value) { this.allowed = value; },
    setProjectionReferences(refs) { this.aliases = structuredClone(refs); },
    getSpawnReadiness: () => ({ ready: viewsReady, failed: [] }) };
  const remote = { resetWorldModel() { world = { forms: [], playerCharacterFormIdx: -1 }; view.aliases = []; emitter.emit('worldModelReset'); },
    getWorldModel: () => world, getOriginalApplicationProgress: () => ({ ready: originalReady }),
    getActorValueApplicationProgress: () => actorValueProgress };
  const network = { applyCampaignBaseline(value) {
    calls.push('baseline'); world = { forms: value.messages.filter(message => message.t === 33), playerCharacterFormIdx: 0 };
    spawn = { generation: (spawn?.generation || 0) + 1, phase: 'pending' }; return true;
  } };
  const controller = { emitter, on: (...args) => events.on(...args), once: (...args) => events.once(...args), lookupListener(type) {
    if (type === NativeReferenceOperationService) return native;
    if (type === OwnedToken) return owned;
    if (type === ReferenceSuppressionService) return suppression;
    if (type === WorldView) return view;
    if (type === RemoteServer) return remote;
    if (type === NetworkingService) return network;
    if (type === PlayerLoadoutService) return loadout;
    if (type === ActorFactionsService) return factions;
    if (type === PlayerSpawnService) return { get status() { return spawn; }, isReady: generation => playerReady && spawn?.generation === generation };
    if (type === WorldCleanerService) return { modWcProtection() {}, setProjectionMode(value) { calls.push(['cleaner', value]); } };
    throw Error('Unexpected service');
  } };
  // Match production ordering: engine adapter's native update precedes queues.
  engine = new NativeWorldProjectionService(sp, controller);
  native = new NativeReferenceOperationService(sp, controller); owned = new OwnedReferenceService(sp, controller);
  suppression = new ReferenceSuppressionService(sp, controller);
  const projection = { ...manifest(), instance: `campaign:${actor}:room`, identity: 'a'.repeat(32),
    references: [{ original: 0x100, copy: 0xff001000, baseId: 123, kind: 'actor', disabled: false, deleted: false }] };
  return { engine, native, owned, suppression, view, projection, pending, forms, remote, flags, errors, calls, sp, loadout, factions, events, emitter,
    update() { ++frame; events.emit('update'); },
    async drain(limit = 24) { for (let i = 0; i < limit; ++i) {
      if (pending.length) pending.shift().finish(); await Promise.resolve(); await Promise.resolve(); this.update();
    } },
    begin() { engine.cancel(); engine.apply(projection, baseline('a'.repeat(32))); },
    playerReady(value = true) { playerReady = value; }, viewsReady(value = true) { viewsReady = value; },
    originalsReady(value) { originalReady = value; }, noOpControls(value) { nativeNoOp = value; },
    actorValues(value) { actorValueProgress = value; },
  };
}

test('a fresh native Skyrim Platform storage proxy drains, applies its baseline and releases player controls', async()=>{
  const setup=vm.runInNewContext(fs.readFileSync(path.join(root,'../skyrim-platform/src/platform_se/skyrim_platform/assets/storageProxy.js'),'utf8'));
  const native={}; setup(native);
  assert.equal(typeof native.storage.boyhouseMountedPlayer,'function');
  const f=engineFixture({storage:native.storage});
  f.begin(); f.playerReady(); f.viewsReady(); await f.drain(); f.engine.release();
  assert.equal(f.engine.observe().ready,true);
  assert.equal(f.flags[0],true); assert.equal('boyhouseMountedPlayer' in native.storage,false);
  native.storage.boyhouseMountedPlayer=f.sp.getReferenceHandle(0x14);
  f.engine.cancel(); assert.equal(f.engine.drained().ready,false);
  await f.drain(); assert.equal(f.engine.drained().ready,true);
  assert.equal('boyhouseMountedPlayer' in native.storage,false);
});

async function helgenSeatFixture(isHost, production = false, partySize = 2) {
  const originalIds = [0xb9df3,0xbb970], epoch = 'a'.repeat(32);
  const f = engineFixture(), copies = [0xff000120,0xff000121], locals = [0xff006070,0xff006071];
  const owner = isHost ? actor : actor+1;
  Object.assign(f.projection,{campaignOwner:owner,instance:'campaign:'+owner+(production ? ':helgen' : ':helgen_cart_test'),
    references:originalIds.map((original,i) => ({original,copy:copies[i],kind:'object',
      baseId:0x75c16,disabled:false,deleted:false}))});
  for (const [i,id] of originalIds.entries()) f.forms.set(id,{handle:50+i,base:0x75c16,loaded:true,world:60});
  const other=actor+1, otherLocal=0xff006072, prisoner=0xff006073, prisonerCopy=0xff002019;
  const seats=[{actor:owner,slot:1},{actor:isHost?other:actor,slot:2}];
  const peers = new Map([[other,otherLocal],[prisonerCopy,prisoner],...copies.map((c,i) => [c,locals[i]])]);
  f.projection.references.push({original:0x654f0,baseId:0xcd6bd,kind:'actor',copy:prisonerCopy,disabled:false,deleted:false},
    {original:0x654ef,baseId:0x1098a1,kind:'actor',copy:prisonerCopy+1,disabled:true,deleted:false});
  if (partySize > 4) f.projection.references.push({original:0x654ee,baseId:0xcd6bc,kind:'actor',
    copy:prisonerCopy+2,disabled:true,deleted:false});
  for (const [id,base] of [[0x654f0,0xcd6bd],[0x654ef,0x1098a1],[0x654ee,0xcd6bc]])
    f.forms.set(id,{handle:id,base,actor:true,loaded:true,world:60});
  for (const id of [0x106ae4,0x106ae6,0x106ae3,0x7592c,0x7592e,0x1c0bf,0xb8c51,0xb8c52,0xb8c50,0xb8c4f,0x7592d]) f.forms.set(id,{handle:id,kind:'IDLE'});
  f.sp.settings['skymp5-client'][production ? 'campaign-helgen-wagon-seats' : 'campaign-helgen-cart-test'] = true;
  f.view.getProjectedLocalRefrId = original => original===0x654f0 ? prisoner : locals[originalIds.indexOf(original)];
  f.view.getRemoteRefrId = local => [...peers].find(entry=>entry[1]===local)?.[0];
  f.view.getLocalRefrId = remote => peers.get(remote);
  f.begin(); f.playerReady(); f.viewsReady(); await f.drain(); f.engine.release();
  for (const [i,id] of locals.entries()) {
    f.forms.set(id,{handle:100+i,loaded:true,base:0x75c16,world:60,motion:4,x:i,y:20,z:30});
    f.owned.references.claim(id);
    f.remote.getWorldModel().forms.push({refrId:copies[i],movement:{worldOrCell:60}});
  }
  f.forms.set(otherLocal,{handle:115,base:7,actor:true,world:60,loaded:true});
  f.forms.set(prisoner,{handle:119,base:0xcd6bd,actor:true,world:60,loaded:true,scale:1.12});
  Object.assign(f.forms.get(0x14),{world:60,loaded:true});
  f.owned.references.claim(otherLocal); f.owned.references.claim(prisoner);
  const world=f.remote.getWorldModel();
  world.forms[0].movement={worldOrCell:60}; world.playerCharacterRefrId=actor;
  world.forms.push({refrId:other,movement:{worldOrCell:60}});
  if (partySize > 4) {
    for (let i=4; i<partySize; i+=4) {
      const copy=0xff004070+i, local=0xff008070+i;
      copies.push(copy); locals.push(local); peers.set(copy,local);
      f.forms.set(local,{handle:200+i,loaded:true,base:0x75c16,world:60,motion:4,x:i*100,y:20,z:30});
      f.owned.references.claim(local); world.forms.push({refrId:copy,baseId:0x75c16,movement:{worldOrCell:60}});
    }
    const ids=[owner];
    for (let i=2; i<partySize; ++i) {
      const id=actor+i, local=0xff007000+i;
      ids.push(id); peers.set(id,local);
      f.forms.set(local,{handle:300+i,base:7,actor:true,world:60,loaded:true});
      f.owned.references.claim(local); world.forms.push({refrId:id,movement:{worldOrCell:60}});
    }
    ids.push(isHost?other:actor);
    seats.splice(0,seats.length,...ids.map((id,i)=>({actor:id,slot:i%4,
      cart:i===0?1:i<4?0:2+Math.floor((i-4)/4)})));
  }
  const {HelgenCartRenderer} = load('campaign/helgenCartRenderer.ts',{});
  const clock = {now:1000}, issues=[];
  const sent = [], renderer = new HelgenCartRenderer((...args) => f.engine.acquireHelgenCarts(...args),
    p => sent.push(p),() => clock.now,(...args)=>issues.push(args));
  const packet = (op,fields={}) => renderer.packet({customPacketType:'boyhouse.helgenCart',version:2,
    epoch,run:'b'.repeat(32),op,...fields},epoch);
  return {f,owner,world,seats,copies,locals,prisoner,otherLocal,epoch,renderer,clock,packet,sent,peers,issues};
}

test('private cart host and guest leases scope native work to real handles and restore keyframed poses', async () => {
  for (const isHost of [true,false]) {
    const {f,owner,world,seats,copies,locals,prisoner,otherLocal,epoch,renderer,clock,packet,sent} =
      await helgenSeatFixture(isHost);
    assert.equal(f.engine.acquireHelgenCarts(owner,copies,'c'.repeat(32)),undefined);
    assert.equal(f.engine.acquireHelgenCarts(owner,[copies[1],copies[0]],epoch),undefined);
    packet('begin',{owner,copies,seats:[seats[0],seats[0]]}); assert.equal(sent.at(-1).op,'failed');
    packet('begin',{owner,copies,seats}); await f.drain(); renderer.tick(epoch); renderer.tick(epoch);
    assert.equal(f.forms.get(prisoner).scale,0);
    assert.equal(f.forms.get(0x14).vehicle,locals[0]); assert.equal(f.forms.get(otherLocal).vehicle,locals[0]);
    assert.equal(f.forms.get(0x14).idle,isHost ? 0x106ae4 : 0x106ae6);
    assert.ok(world.forms[0].helgenSeat); assert.equal(f.flags[0],false);
    assert.equal(sent.at(-1).op,'ready');
    if (isHost) {
      packet('drive'); await f.drain(); clock.now += 150; renderer.tick(epoch);
      assert.equal(sent.at(-1).op,'sample');
      assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1).poses[0])),[[0,20,30],[0,0,0]]);
      assert.deepEqual(locals.map(id => f.forms.get(id).motion),[1,1]);
    } else {
      const poses = [[[100,21,34],[3,4,5]], [[150,45,200],[10,20,30]]];
      packet('pose',{sequence:1,poses}); renderer.tick(epoch); await f.drain();
      assert.deepEqual(locals.map(id => f.forms.get(id).x),[100,150]);
      assert.deepEqual(locals.map(id => f.forms.get(id).yaw),[5,30]);
      assert.equal(sent.some(p => p.op === 'sample'),false);
      packet('pose',{sequence:1,poses:[[[999,21,34],[3,4,5]],poses[1]]});
      renderer.tick(epoch); await f.drain();
      assert.equal(f.forms.get(locals[0]).x,100);
    }
    if(isHost) {
      packet('halt'); renderer.tick(epoch);
      assert.equal(f.forms.get(0x14).idle,0xb8c51); assert.equal(f.forms.get(otherLocal).idle,0xb8c52);
      assert.equal(f.forms.get(0x14).vehicle,locals[0]);
      packet('halt'); renderer.tick(epoch);
    }
    if (isHost) packet('stop',{reason:'arrived'}); else { clock.now += 5000; renderer.tick(epoch); }
    await f.drain();
    assert.deepEqual(locals.map(id => f.forms.get(id).motion),[4,4]);
    assert.deepEqual(locals.map(id => f.forms.get(id).x),[0,1]);
    assert.deepEqual(locals.map(id => f.forms.get(id).yaw ?? 0),[0,0]);
    assert.ok(locals.every(id => !f.owned.references.state.references.get(id).cartMotion));
    assert.equal(f.forms.get(0x14).vehicle,0); assert.equal(f.forms.get(otherLocal).vehicle,0);
    assert.equal(f.sp.storage.boyhouseMountedPlayer,undefined); assert.equal(f.forms.get(prisoner).scale,1.12);
    assert.equal(world.forms[0].helgenSeat,undefined); assert.equal(f.flags[0],true);
    if (isHost) assert.equal(f.forms.get(0x14).idle,0x7592c);
    assert.equal(f.errors.length,0);
  }
});

async function movingHelgenFixture(host) {
  const h=await helgenSeatFixture(host,true);
  const {f,world,copies,locals,peers}=h;
  f.sp.getCarriageRestrained=(id,handle)=>{
    if (handle !== f.sp.getReferenceHandle(id)) return undefined;
    const form=f.forms.get(id);
    assert.ok([0x2bf9d,0x1414d].includes(form.base));
    return form.dead ? undefined : !!form.restrained;
  };
  f.sp.setSceneActorYaw=(id,handle,yaw)=>{
    if (f.sp.getReferenceHandle(id)!==handle) return false;
    f.forms.get(id).yaw=yaw; return true;
  };
  for (const id of [0x106ae5,0x106ae9,0xb8c4e,0x7592f]) f.forms.set(id,{handle:id,kind:'IDLE'});
  const placed=new Map(), projected=f.view.getProjectedLocalRefrId;
  f.view.getProjectedLocalRefrId=original=>placed.get(original) ?? projected(original);
  function add(original,base,cart) {
    const i=placed.size, copy=0xff010100+i, local=0xff020100+i;
    f.projection.references.push({original,baseId:base,kind:'actor',copy,disabled:false,deleted:false});
    f.forms.set(local,{handle:700+i,base,actor:true,aiEnabled:false,loaded:true,world:60,x:cart,y:40,z:30,
      needsAliasPackage:base===0x2bf9d || base===0x1414d});
    peers.set(copy,local); placed.set(original,local); f.owned.references.claim(local).carriageSpawnAI=true;
    world.forms.push({refrId:copy,baseId:base,movement:{worldOrCell:60},helgenProcessionNpc:true});
    return copy;
  }
  const teams=[{horse:add(0xb9df2,0xb9e1d,0),driver:add(0x654f5,0x47cba,0)},
    {horse:add(0xbb971,0xb9e1d,1),driver:add(0x654f6,0x47cba,1)}];
  const cast=[[0,0,0x654ed,0xf778f],[0,3,0x654ee,0xcd6bc],[1,1,0x654fb,0x4679a],
    [1,2,0x2bf9e,0x2bf9d],[1,3,0x1b131,0x1414d]]
    .map(([cart,slot,original,base])=>({actor:add(original,base,cart),cart,slot}));
  const poses=[[ [0,20,30],[0,0,0] ],[ [1,20,30],[0,0,0] ]];
  const horsePoses=[[ [0,40,30],[0,0,0] ],[ [1,40,30],[0,0,0] ]];
  const data={version:4,owner:h.owner,copies,seats:h.seats.map(s=>({...s,cart:0})),teams,cast,poses,horsePoses};
  const tick=()=>h.renderer.tick(h.epoch);
  const begin=async()=>{ h.packet('begin',data); await f.drain(); tick(); tick(); tick(); };
  const drive=()=>h.packet('drive',{version:4,moving:true});
  return {...h,placed,data,tick,begin,drive};
}

test('moving Helgen uses both draft horses, driver and passenger idles on every viewer, and acknowledges observed travel only',async()=>{
  for (const host of [true,false]) {
    const h=await movingHelgenFixture(host);
    const {f,placed,locals,world,data,sent,packet,tick}=h;
    await h.begin();
    assert.equal(sent.at(-1).op,'ready');
    assert.deepEqual(locals.map(id=>f.forms.get(id).horse),[placed.get(0xb9df2),placed.get(0xbb971)]);
    for(const [i,original] of [0x654f5,0x654f6].entries()) {
      const driver=f.forms.get(placed.get(original));
      assert.equal(driver.vehicle,locals[i]); assert.equal(driver.idle,0x106ae9);
    }
    for(const local of placed.values()) assert.equal(f.forms.get(local).aiEnabled,true);
    assert.equal(f.forms.get(placed.get(0x654ed)).idle,0x106ae5);
    assert.equal(f.forms.get(placed.get(0x2bf9e)).idle,0x106ae6);
    assert.equal(world.forms[0].helgenProcession,true);
    const poses=data.poses.map(([,rot],i)=>[[100+i,80,31],rot]);
    const horsePoses=data.horsePoses.map(([,rot],i)=>[[100+i,110,32],rot]);
    const horse=f.forms.get(placed.get(0xbb971)); horse.frozen=true;
    h.drive(); packet('pose',{version:4,sequence:1,poses,horsePoses}); tick(); tick();
    assert.equal(sent.at(-1).op,'ready');
    assert.ok(horse.Speed>0);
    for(const original of [0xb9df2,0xbb971]) {
      const id=placed.get(original);
      assert.deepEqual(f.forms.get(id).walkOffset,[id,0,3,-512,0,0,0,2048,1]);
    }
    assert.ok(f.calls.some(c=>Array.isArray(c)&&c[0]==='animation'&&c[1]===placed.get(0xbb971)&&c[2]==='moveForward'));
    Object.assign(horse,{x:101,y:110,z:32,frozen:false}); tick();
    assert.equal(sent.at(-1).op,'seen'); assert.equal(sent.at(-1).sequence,1);
    assert.equal(sent.some(p=>p.op==='sample'),false);
    assert.deepEqual(locals.map(id=>f.forms.get(id).x),[100,101]);
    packet('halt',{version:4}); tick();
    assert.equal(horse.Speed,0);
    for(const original of [0xb9df2,0xbb971]) assert.equal(f.forms.get(placed.get(original)).walkOffset,undefined);
    assert.equal(f.forms.get(placed.get(0x654f5)).idle,0xb8c4e);
    const displacedCopy=f.view.getRemoteRefrId(h.prisoner);
    packet('stop',{version:4,reason:'arrived',displaced:[
      {actor:displacedCopy,pos:[121,75,31],rot:[0,0,9]},
      {actor:data.teams[0].driver,pos:[-30,80,31],rot:[0,0,0]}]}); await f.drain();
    assert.equal(f.forms.get(h.prisoner).x,121); assert.equal(f.forms.get(h.prisoner).scale,1.12);
    assert.notEqual(f.forms.get(placed.get(0x654f5)).x,-30);
    assert.deepEqual(locals.map(id=>f.forms.get(id).horse),[0,0]);
    assert.equal(f.forms.get(placed.get(0x654f6)).vehicle,0);
    assert.equal(f.forms.get(placed.get(0x654f6)).idle,0x7592f);
    assert.ok(world.forms.filter(Boolean).every(form=>!form.helgenProcession));
    for(const original of [0x2bf9e,0x1b131]) assert.equal(f.forms.get(placed.get(original)).restrained,false);
  }
});

test('retiring private cast remain peaceful until their asynchronous native deletion completes',async()=>{
  const f=engineFixture(), id=0xff000041;
  const form={actor:true,handle:101,base:0x2bf9d,loaded:true,aiEnabled:true};
  f.forms.set(id,form);
  const lease=f.owned.references.claim(id);
  f.owned.references.setProcessionPeace(lease,f.sp.Game.getFormEx(id),true);
  assert.equal(form.ignoringCombat,true);
  let factionsPending=true;
  f.factions.prepareDisposal=()=>{
    assert.equal(form.aiEnabled,false,'Faction restoration may evaluate the native actor');
    return !factionsPending;
  };
  f.engine.cancel();
  assert.equal(form.aiEnabled,true,'No native AI work in the network callback');
  f.update();
  assert.equal(f.pending.length,0);
  factionsPending=false; f.update();
  assert.equal(f.pending[0].name,'delete');
  assert.equal(form.deleted,undefined);
  assert.equal(form.aiEnabled,false);
  assert.equal(form.ignoringCombat,true);
  await f.drain();
  assert.equal(form.deleted,true);
  assert.equal(f.owned.references.state.references.has(id),false);
});

test('private named passengers wait for restrained readback and restore only their own handles',async()=>{
  const h=await movingHelgenFixture(true), ralof=h.placed.get(0x2bf9e), ulfric=h.placed.get(0x1b131);
  const u=h.f.forms.get(ulfric);
  u.refuseRestraint=true;
  await h.begin();
  assert.equal(h.sent.some(p=>p.op==='ready'),false);
  assert.equal(u.vehicle,undefined);
  assert.equal(h.f.forms.get(ralof).restrained,true);
  u.refuseRestraint=false;
  h.f.owned.references.state.references.get(ulfric).carriageRestraint.nextWrite=0;
  h.tick(); h.tick();
  assert.equal(h.sent.at(-1).op,'ready');
  ++h.f.forms.get(ralof).handle;
  h.packet('stop',{version:4,reason:'cancelled'});
  await h.f.drain();
  assert.equal(u.restrained,false);
  assert.deepEqual(h.f.calls.filter(c=>Array.isArray(c)&&c[0]==='restraint'),
    [['restraint',ralof,true],['restraint',ulfric,true],['restraint',ulfric,true],['restraint',ulfric,false]]);
});

test('a private passenger already restrained before boarding keeps that state after dismount',async()=>{
  const h=await movingHelgenFixture(true), ralof=h.placed.get(0x2bf9e);
  h.f.forms.get(ralof).restrained=true;
  await h.begin();
  h.packet('stop',{version:4,reason:'cancelled'});
  await h.f.drain();
  assert.equal(h.f.forms.get(ralof).restrained,true);
  assert.equal(h.f.calls.some(c=>Array.isArray(c)&&c[0]==='restraint'&&c[1]===ralof),false);
});

test('a fighting carriage passenger must put their weapon away and visibly sit before the party departs',async()=>{
  const h=await movingHelgenFixture(true), ulfric=h.f.forms.get(h.placed.get(0x1b131));
  Object.assign(ulfric,{combat:true,drawn:true,standing:true});
  await h.begin();
  assert.equal(ulfric.combat,false); assert.equal(ulfric.drawn,false);
  assert.equal(h.sent.some(p=>p.op==='ready'),false);
  // The first boarding update cleared combat; subject is still standing after native PlayIdle.
  const ride=h.f.engine.seats.ride, rider=ride.riders.find(r=>r.role==='Ulfric');
  rider.nextAttempt=0; h.tick();
  assert.equal(ulfric.idle,0x106ae3); assert.equal(h.sent.some(p=>p.op==='ready'),false);
  ulfric.vehicle=0; ulfric.standing=false; rider.nextAttempt=0;
  h.tick(); h.tick();
  assert.equal(ulfric.vehicle,h.locals[1]); assert.equal(h.sent.at(-1).op,'ready');
  ulfric.standing=true; h.tick(); h.clock.now+=9000; h.tick();
  assert.equal(h.sent.at(-1).op,'failed');
  assert.match(h.issues.at(-1)[0],/Ulfric was still standing in wagon 2/);
  assert.doesNotMatch(h.issues.at(-1)[0],/0x/); assert.match(h.issues.at(-1)[1],/actor=0x.*state=0/);
});

test('a turned or drifting draft horse is realigned while party members continue boarding',async()=>{
  const h=await movingHelgenFixture(true), horse=h.f.forms.get(h.placed.get(0xb9df2));
  h.packet('begin',h.data); await h.f.drain();
  horse.yaw=90; horse.x=400; horse.frozen=true;
  h.tick(); h.tick(); h.tick();
  assert.equal(horse.yaw,0); assert.equal(h.f.forms.get(h.placed.get(0x1b131)).vehicle,h.locals[1]);
  assert.equal(h.sent.some(p=>p.op==='ready'),false);
  horse.x=0; h.tick(); assert.equal(h.sent.at(-1).op,'ready');
  h.drive(); h.packet('pose',{version:4,sequence:1,poses:h.data.poses,horsePoses:h.data.horsePoses});
  h.tick(); horse.yaw=90; h.tick();
  assert.equal(horse.yaw,0); assert.equal(h.sent.at(-1).op,'seen');
});

test('all moving party sizes fill the two original carriages and unique overflow teams with no phantom passengers',()=>{
  const {validCartRoster,validProcession}=load('campaign/helgenCartRenderer.ts',{});
  for(let size=1;size<=32;size++) {
    let id=0xff002000;
    const count=2+Math.ceil(Math.max(0,size-4)/4);
    const copies=Array.from({length:count},()=>id++);
    const seats=Array.from({length:size},(_,i)=>{
      const slot=(i+(size===2||size===3?1:0))%4;
      return {actor:id++,cart:i>=4?2+Math.floor((i-4)/4):slot===0?1:0,slot};
    });
    const cast=[];
    for(const cart of [0,1]) for(let slot=0;slot<4;slot++) {
      if ((cart!==1||slot!==0) && !seats.some(s=>s.cart===cart&&s.slot===slot))
        cast.push({actor:id++,cart,slot});
    }
    const data={teams:copies.map(()=>({horse:id++,driver:id++})),cast,
      poses:copies.map(()=>[[1,2,3],[0,0,0]]),horsePoses:copies.map(()=>[[1,8,3],[0,0,0]])};
    assert.ok(validCartRoster(seats,seats[0].actor,copies,4));
    assert.ok(validProcession(data,seats,copies));
    data.teams.at(-1).driver=data.teams[0].horse;
    assert.equal(validProcession(data,seats,copies),false);
  }
});

test('moving admission rejects stale or aliased cast, occupied NPC seats and private copies with a different base',async()=>{
  for (const mutate of [d=>{d.teams[0].horse=d.seats[0].actor;},d=>{d.cast[0].slot=1;},
    d=>{d.cast.pop();},d=>{[d.teams[0].horse,d.teams[0].driver]=[d.teams[0].driver,d.teams[0].horse];}]) {
    const h=await movingHelgenFixture(true);
    mutate(h.data); await h.begin();
    assert.equal(h.sent.at(-1).op,'failed');
    assert.equal(h.f.forms.get(0x14).vehicle,undefined);
    assert.ok(h.locals.every(id=>!h.f.forms.get(id).horse));
  }
  const h=await movingHelgenFixture(true);
  await h.begin(); h.drive();
  const id=h.placed.get(0x654f6), replacement={...h.f.forms.get(id),handle:90000,vehicle:999};
  h.f.forms.set(id,replacement); h.tick();
  assert.equal(h.sent.at(-1).op,'failed');
  await h.f.drain(); assert.equal(replacement.vehicle,999);
});

test('parked rehearsal keeps both carts keyframed and reports their poses through dismount', async()=>{
  const {f,owner,seats,copies,locals,epoch,renderer,clock,packet,sent}=await helgenSeatFixture(true,true);
  packet('begin',{owner,copies,seats}); await f.drain(); renderer.tick(epoch); renderer.tick(epoch);
  packet('drive',{parked:'true'}); renderer.tick(epoch);
  assert.equal(sent.at(-1).op,'ready');
  packet('drive',{parked:true}); renderer.tick(epoch); await f.drain();
  const first=sent.at(-1);
  assert.equal(first.op,'sample'); assert.equal(first.sequence,1);
  assert.deepEqual(locals.map(id=>f.forms.get(id).motion),[4,4]);
  packet('drive',{parked:false}); packet('ack',{sequence:first.sequence});
  clock.now+=150; renderer.tick(epoch); await f.drain();
  assert.equal(sent.at(-1).sequence,2); assert.deepEqual(sent.at(-1).poses, first.poses);
  assert.deepEqual(locals.map(id=>f.forms.get(id).motion),[4,4]);
  packet('halt'); renderer.tick(epoch); packet('stop',{reason:'arrived'}); await f.drain();
  assert.equal(f.forms.get(0x14).vehicle,0); assert.equal(f.forms.get(0x14).idle,0x7592c);
});

test('private convoy seats 5 and 32 players, pins each extra wagon, and uses all four native exit idles', async()=>{
  for(const [isHost,partySize] of [[true,5],[true,32],[false,32]]) {
    const {f,owner,world,seats,copies,locals,peers,epoch,renderer,packet,sent}=await helgenSeatFixture(isHost,true,partySize);
    const event=(op,fields={})=>packet(op,{version:3,...fields});
    const native=seat=>f.forms.get(seat.actor===actor?0x14:peers.get(seat.actor));
    event('begin',{owner,copies,seats}); await f.drain(65); renderer.tick(epoch); renderer.tick(epoch);
    assert.equal(sent.at(-1).op,'ready'); assert.equal(sent.at(-1).version,3);
    const stops=[0xb8c4f,0xb8c51,0xb8c52,0xb8c50], exits=[0x7592d,0x7592c,0x7592e,0x1c0bf];
    for(const seat of seats) {
      assert.equal(native(seat).vehicle,locals[seat.cart]);
      if(seat.cart>=2) assert.equal(native(seat).idle,stops[seat.slot]);
    }
    const xBefore=locals.map(id=>f.forms.get(id).x);
    packet('stop',{reason:'arrived'}); renderer.tick(epoch);
    assert.equal(native(seats.at(-1)).vehicle,locals.at(-1));
    if(isHost) {
      event('drive',{}); renderer.tick(epoch); assert.equal(sent.at(-1).op,'ready');
      event('drive',{parked:true}); renderer.tick(epoch);
      assert.equal(sent.at(-1).op,'sample'); assert.equal(sent.at(-1).poses.length,copies.length);
      assert.deepEqual(locals.map(id=>f.forms.get(id).motion),locals.map(()=>4));
    } else {
      const poses=locals.map((_,i)=>[[100+i,0,0],[0,0,90]]);
      event('pose',{sequence:1,poses:poses.slice(0,2)}); renderer.tick(epoch); await f.drain();
      assert.deepEqual(locals.map(id=>f.forms.get(id).x),xBefore);
      event('pose',{sequence:1,poses}); renderer.tick(epoch); await f.drain(80);
      assert.deepEqual(locals.map(id=>f.forms.get(id).x),poses.map(p=>p[0][0]));
      event('pose',{sequence:2,poses}); renderer.tick(epoch);
      assert.ok(locals.every(id=>f.owned.references.state.references.get(id).work.length===0));
    }
    event('halt'); renderer.tick(epoch);
    for(const seat of seats) assert.equal(native(seat).idle,stops[seat.slot]);
    event('stop',{reason:'arrived'}); await f.drain(80);
    for(const seat of seats) {
      assert.equal(native(seat).idle,exits[seat.slot]); assert.equal(native(seat).vehicle,0);
      assert.equal(world.forms.find(model=>model?.refrId===seat.actor).helgenSeat,undefined);
    }
    assert.ok(locals.every(id=>!f.owned.references.state.references.get(id).cartMotion));
  }
});

test('convoy rejects a duplicate or unexpected cart binding and a stale lease detaches its riders',async()=>{
  const {f,owner,world,seats,copies,locals,epoch,renderer,packet,sent}=await helgenSeatFixture(true,true,6);
  const begin=(ids,roster)=>packet('begin',{version:3,owner,copies:ids,seats:roster});
  begin(copies,[...seats.slice(0,5),{...seats[5],cart:1}]);
  begin([...copies.slice(0,2),copies[0]],seats);
  begin(copies,[...seats.slice(0,5),{...seats[5],actor:copies[2]}]);
  const extra = world.forms.find(m=>m?.refrId===copies[2]);
  extra.baseId=7; begin(copies,seats); assert.deepEqual(sent.map(p=>p.op),Array(4).fill('failed'));
  assert.equal(f.forms.get(0x14).vehicle,undefined);
  extra.baseId=0x75c16; begin(copies,seats); await f.drain(); renderer.tick(epoch); renderer.tick(epoch);
  assert.equal(sent.at(-1).op,'ready');
  f.forms.get(locals[2]).handle++; f.forms.get(locals[2]).motion=7;
  renderer.tick(epoch); await f.drain(60);
  assert.equal(sent.at(-1).op,'failed'); assert.equal(f.forms.get(0x14).vehicle,0);
  assert.equal(f.forms.get(locals[2]).motion,7); assert.equal(f.flags[0],true);
});

test('authorized boarding waits for late guest 3D and discards pending work on revocation, new epoch or expiry', async()=>{
  for(const outcome of ['load','stop','epoch','timeout']) {
    const {f,owner,seats,copies,locals,otherLocal,epoch,renderer,clock,packet,sent}=await helgenSeatFixture(true,true);
    f.forms.get(otherLocal).loaded=false;
    packet('begin',{owner,copies,seats}); renderer.tick(epoch);
    assert.equal(sent.length,0); assert.equal(f.forms.get(0x14).vehicle,undefined);
    if(outcome==='stop') packet('stop',{reason:'cancelled'});
    if(outcome==='epoch') renderer.tick('f'.repeat(32));
    f.forms.get(otherLocal).loaded=true; clock.now+=outcome==='timeout'?9000:120;
    renderer.tick(epoch); await f.drain(); renderer.tick(epoch); renderer.tick(epoch);
    if(outcome==='load') {
      assert.equal(sent.at(-1).op,'ready');
      assert.equal(f.forms.get(otherLocal).vehicle,locals[0]);
    } else {
      assert.equal(f.forms.get(0x14).vehicle,undefined);
      assert.deepEqual(sent.map(p=>p.op),outcome==='timeout'?['failed']:[]);
    }
  }
});

test('solo stays in the original second cart and overflow or an unexpected seat is refused before mounting',async()=>{
  const {f,owner,copies,locals,epoch,renderer,sent,packet}=await helgenSeatFixture(true,true);
  packet('begin',{owner,copies,seats:[0,1,2,3,4].map((slot,i)=>({actor:owner+i,slot}))});
  assert.equal(sent.at(-1).op,'failed');
  packet('begin',{owner,copies,seats:[{actor:owner,slot:1}]});
  assert.equal(sent.at(-1).op,'failed'); assert.equal(f.forms.get(0x14).vehicle,undefined);
  packet('begin',{owner,copies,seats:[{actor:owner,slot:0}]}); await f.drain(); renderer.tick(epoch);
  assert.equal(sent.at(-1).op,'ready'); assert.equal(f.forms.get(0x14).vehicle,locals[1]);
  assert.equal(f.forms.get(0x14).idle,0xb8c4f);
  packet('stop',{reason:'arrived'}); await f.drain();
  assert.equal(f.forms.get(0x14).vehicle,0); assert.equal(f.forms.get(0x14).idle,0x7592d);
});

test('refused peer idle rolls back mounted self and restores the exact previously visible prisoner', async () => {
  const {f,owner,world,seats,copies,prisoner,otherLocal,epoch,renderer,packet,sent} = await helgenSeatFixture(true,true);
  f.forms.get(otherLocal).refuseIdle=true;
  packet('begin',{owner,copies,seats});
  await f.drain(); renderer.tick(epoch); renderer.tick(epoch);
  assert.equal(sent.at(-1).op,'failed');
  await f.drain();
  assert.equal(f.forms.get(prisoner).scale,1.12);
  assert.deepEqual([f.forms.get(0x14).vehicle,f.forms.get(otherLocal).vehicle],[0,0]);
  assert.equal(f.flags[0],true); assert.equal(world.forms[0].helgenSeat,undefined);
});

test('a previously unloaded prisoner is hidden when it streams in and a recycled native handle is never restored', async () => {
  const {f,owner,seats,copies,prisoner,epoch,renderer,packet,sent} = await helgenSeatFixture(false,true);
  const project=f.view.getProjectedLocalRefrId;
  let streamed=false;
  f.view.getProjectedLocalRefrId=id=>id===0x654f0 && !streamed ? undefined : project(id);
  packet('begin',{owner,copies,seats});
  await f.drain(); renderer.tick(epoch); assert.equal(sent.at(-1).op,'ready');
  assert.equal(f.forms.get(prisoner).scale,1.12);
  streamed=true; renderer.tick(epoch); assert.equal(f.forms.get(prisoner).scale,0);
  f.forms.get(prisoner).handle++; f.forms.get(prisoner).scale=0.37;
  renderer.tick(epoch); await f.drain();
  assert.equal(sent.at(-1).op,'failed');
  assert.equal(f.forms.get(prisoner).scale,0.37);
  assert.equal(f.forms.get(0x14).vehicle,0);
});

test('a failed load detaches the same PlayerRef; a loaded replacement never receives the old seat cleanup',async()=>{
  for(const replaced of [false,true]) {
    const {f,owner,seats,copies,epoch,renderer,packet}=await helgenSeatFixture(true,true);
    packet('begin',{owner,copies,seats}); await f.drain(); renderer.tick(epoch); renderer.tick(epoch);
    assert.ok(f.forms.get(0x14).vehicle);
    f.events.emit('preLoadGame'); renderer.reset(); f.update();
    assert.ok(f.forms.get(0x14).vehicle);
    if(replaced) {
      f.forms.get(0x14).handle++; f.forms.get(0x14).vehicle=123;
      f.emitter.emit('gameLoad');
    } else f.events.emit('postLoadGame',{success:false});
    await f.drain();
    assert.equal(f.forms.get(0x14).vehicle,replaced?123:0);
    assert.equal(f.sp.storage.boyhouseMountedPlayer,undefined);
  }
});

test('failed load resumes projection cleanup and restores its control lease after native work drains', async () => {
  const f = engineFixture(), before = [...f.flags]; f.begin(); f.playerReady(); await f.drain();
  f.events.emit('preLoadGame'); f.engine.disconnect();
  await f.drain();
  assert.equal(f.forms.get(0x100).disabled, true, 'Restoration is suspended during the load attempt');
  assert.equal(f.engine.drained().ready, false);
  f.events.emit('postLoadGame', { success: false }); await f.drain();
  assert.equal(f.forms.get(0x100).disabled, false); assert.equal(f.forms.get(0x100).blocked, false);
  assert.equal(f.engine.drained().ready, true); assert.deepEqual(f.flags, before);
});

test('native engine waits for self, suppression, original work, and copies while preserving existing control restrictions', async () => {
  const f = engineFixture(), before = [...f.flags]; f.begin(); f.update();
  assert.equal(f.engine.observe().ready, false); assert.equal(f.forms.get(0x100).disabled, false);
  assert.deepEqual(f.flags, [false, false, true, true, false, false, false, false]);
  f.playerReady(); await f.drain();
  assert.equal(f.forms.get(0x100).disabled, true); assert.equal(f.forms.get(0x100).blocked, true);
  assert.equal(f.view.aliases[0].copy, 0xff001000); assert.equal(f.view.allowed, true);
  assert.equal(f.engine.observe().ready, false); f.viewsReady(); f.originalsReady(false);
  assert.equal(f.engine.observe().ready, false); f.originalsReady(true); assert.equal(f.engine.observe().ready, true);
  f.engine.release(); assert.deepEqual(f.flags, before); assert.equal(f.errors.length, 0);
});

test('native scene dialogue speaks the installed topic on the current loaded campaign copy only', async () => {
  const f = engineFixture(), mapping = f.projection.references[0], cue = sceneCue('a'.repeat(32), 1);
  const local = 0xff009999, speak = (change = {}) => f.engine.presentSceneDialogue({ ...cue, ...change });
  f.view.getProjectedLocalRefrId = original => original === mapping.original ? local : 0;
  f.view.getRemoteRefrId = id => id === local ? mapping.copy : 0;
  f.forms.set(cue.sceneId, { kind: 'SCEN' }); f.forms.set(cue.topicId, { kind: 'DIAL' });
  f.begin(); f.playerReady(); f.viewsReady(); await f.drain();
  assert.equal(speak(), 'ineligible'); f.engine.release();
  assert.equal(speak(), 'missing');
  const copy = { actor: true, loaded: false }; f.forms.set(local, copy);
  assert.equal(speak(), 'unloaded'); copy.loaded = true;
  assert.equal(speak({ topicId: cue.sceneId }), 'ineligible'); assert.equal(speak({ sceneId: cue.topicId }), 'ineligible');
  assert.equal(speak({ speaker: mapping.original }), 'ineligible'); assert.equal(speak({ packetEpoch: 'b'.repeat(32) }), 'ineligible');
  copy.disabled = true; assert.equal(speak(), 'ineligible'); copy.disabled = false;
  copy.dead = true; assert.equal(speak(), 'ineligible'); copy.dead = false;
  assert.equal(speak(), 'submitted');
  f.view.getRemoteRefrId = () => 0xff001999; assert.equal(speak(), 'missing');
  f.engine.disconnect(); assert.equal(speak(), 'ineligible');
  assert.deepEqual(f.calls.filter(c => c[0] === 'say'), [['say', local, cue.topicId, null, false]]);
});

test('native projection controls stay held for deferred or failed actor-value catch-up', async () => {
  const f = engineFixture(), before = [...f.flags]; f.begin(); f.playerReady(); f.viewsReady(); await f.drain();
  f.actorValues({ ready: false });
  assert.equal(f.engine.observe().ready, false); assert.throws(() => f.engine.release(), /no longer ready/);
  assert.equal(f.flags[0], false); assert.equal(f.flags[6], false);
  f.actorValues({ ready: false, error: 'native value failed' });
  assert.equal(f.engine.observe().error, 'native value failed'); assert.throws(() => f.engine.release(), /no longer ready/);
  f.actorValues({ ready: true }); f.engine.release(); assert.deepEqual(f.flags, before);
});

test('cancelling while native suppression is pending drains disable and restoration before another baseline', async () => {
  const f = engineFixture(); f.begin(); f.playerReady(); f.update(); f.update();
  assert.equal(f.pending[0].name, 'disable'); f.engine.cancel();
  assert.equal(f.engine.drained().ready, false); assert.throws(() => f.engine.apply(f.projection, baseline('b'.repeat(32))), /not drained/);
  await f.drain(); assert.equal(f.forms.get(0x100).disabled, false); assert.equal(f.forms.get(0x100).blocked, false);
  assert.equal(f.engine.drained().ready, true); assert.deepEqual(f.view.aliases, []);
});

test('projection content mismatch and control no-ops fail instead of acknowledging engine application', async () => {
  const f = engineFixture(); f.begin(); f.forms.get(0x100).base = 999; f.playerReady(); f.update();
  assert.match(f.engine.observe().error, /installed content/); assert.equal(f.view.allowed, false);
  f.engine.disconnect(); await f.drain(); assert.equal(f.flags[0], true);
  const g = engineFixture(); g.begin(); g.noOpControls(true); g.update();
  assert.match(g.engine.observe().error, /controls did not become blocked/);
});

test('disabled/deleted copies cannot appear in the visible baseline', () => {
  const f = engineFixture(); f.engine.cancel(); f.projection.references[0].deleted = true;
  const world = baseline('a'.repeat(32)); world.messages.push({ t: 33, isMe: false, refrId: 0xff001000, baseId: 123 });
  assert.throws(() => f.engine.apply(f.projection, world), /conflicts/);
  assert.equal(f.calls.includes('baseline'), false);
});

test('ordinary authored NPC copies also hide and remap their originals', async () => {
  const f = engineFixture(); f.engine.cancel(); const world = baseline('a'.repeat(32));
  world.messages.push({ t: 33, isMe: false, refrId: 0x100000100, baseId: 123 });
  f.engine.apply(manifest(), world); f.playerReady(); await f.drain();
  assert.equal(f.forms.get(0x100).disabled, true); assert.equal(f.view.aliases[0].copy, 0x100000100);
  f.engine.disconnect(); await f.drain(); assert.equal(f.forms.get(0x100).disabled, false);
});

test('a reloaded engine adapter restores its retained control lease before doing other work', () => {
  const f = engineFixture({ flags: [false, false, true, true, false, false, false, false], storage: {
    boyhouseProjectionControls: { version: 1, enabled: [true, true, false, false, false, true, true, false] },
  } });
  f.update(); assert.deepEqual(f.flags, [true, true, true, true, false, true, true, false]);
});

test('projection hands its control lease to character creation without opening movement or activation', async () => {
  const f = engineFixture(), before = [...f.flags];
  f.loadout.blocksGameplayInput = true;
  f.begin(); f.playerReady(); f.viewsReady(); await f.drain();
  assert.equal(f.engine.observe().ready, true);
  f.engine.release();
  assert.equal(f.flags[0], false); assert.equal(f.flags[6], false);
  f.loadout.creationMenuActive = true; f.update();
  assert.equal(f.flags[5], true); assert.equal(f.flags[0], false); assert.equal(f.flags[6], false);
  f.engine.cancel(); await f.drain();
  assert.equal(f.flags[5], true, 'Reprojection does not disable the active creator menu');
  assert.equal(f.flags[0], false);
  f.engine.apply(f.projection, baseline('b'.repeat(32))); await f.drain(); f.engine.release();
  f.loadout.creationMenuActive = false; f.update();
  assert.equal(f.flags[5], false, 'Confirmation keeps ordinary menus closed');
  f.loadout.blocksGameplayInput = false; f.update();
  assert.deepEqual(f.flags, before);
});

test('a spawn still awaiting factions reports native failures before the disconnect tick',()=>{
  const f=engineFixture(); f.begin();
  f.factions.readiness={ready:false,error:'native actor identity lost'};
  assert.match(f.engine.observe().error,/Actor factions: native actor identity lost/);
  f.factions.readiness={ready:true}; f.loadout.projectionReadiness={ready:false,error:'native inventory changed'};
  assert.match(f.engine.observe().error,/Player inventory: native inventory changed/);
});

test('projection waits for loadout application and creation control failures remain closed', async () => {
  const f = engineFixture(); f.begin(); f.playerReady(); f.viewsReady(); await f.drain();
  f.loadout.projectionReadiness = { ready: false };
  assert.equal(f.engine.observe().ready, false);
  f.loadout.projectionReadiness = { ready: true }; f.engine.release();
  f.loadout.blocksGameplayInput = true; f.noOpControls(true); f.update();
  assert.match(f.loadout.projectionReadiness.error, /controls did not become blocked/);
});

test('projection waits for faction settlement and keeps controls until faction cleanup finishes', async () => {
  const f = engineFixture(); f.begin(); f.playerReady(); f.viewsReady(); await f.drain();
  f.factions.readiness = { ready: false };
  assert.equal(f.engine.observe().ready, false);
  assert.throws(() => f.engine.release(), /no longer ready/);
  f.factions.readiness = { ready: true }; f.engine.release();
  f.factions.blocksGameplayInput = true; f.update();
  assert.equal(f.flags[0], false); assert.equal(f.flags[6], false);
  f.engine.disconnect(); f.factions.drained = { ready: false };
  await f.drain(); assert.equal(f.engine.drained().ready, false);
  assert.equal(f.flags[0], false);
  f.factions.drained = { ready: true }; f.factions.blocksGameplayInput = false; f.update();
  assert.equal(f.engine.drained().ready, true); assert.equal(f.flags[0], true);
});

const phaseCue = (packetEpoch, sequence, values = {}) => ({
  customPacketType: 'boyhouse.scenePhase', protocolVersion: 2, op: 'phase', packetEpoch, sequence,
  runId: 7, sceneId: 0x10023, phaseIndex: 0, actionIndex: 14, topicId: 0x10028,
  speaker: 0xff001000, slotMs: 8000,
  looks: [{ actor: 0xff001001, target: 0xff001000, faceTarget: false }], ...values,
});

test('client advertises headtracking and accepts each authorized phase once across both protocol versions', () => {
  const f = bindingFixture(), events = [];
  f.events.emit('tick'); f.connect(); f.release();
  assert.equal(f.sent.find(p => p.action === 'hello').scenePhaseVersion, 2);
  const epoch = f.projection.coordinator.replica.packetEpoch;
  const emit = p => f.emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(p) } });
  let available = false, live = true;
  f.engine.presentScenePhase = cue => {
    events.push(['phase', cue.sequence]);
    return available ? 'submitted' : 'unloaded';
  };
  f.engine.clearSceneLooks = () => events.push('clear');
  f.engine.sceneActorsCurrent = () => live;
  const update = () => f.events.emit('update');
  const first = phaseCue(epoch, 2);
  for (const change of [{ speaker: actor - 0xff000000 }, { slotMs: 0 }, { packetEpoch: 'a'.repeat(32) },
    { looks: [{ ...first.looks[0], faceTarget: true }] }, { looks: [first.looks[0], first.looks[0]] },
    { looks: [{ ...first.looks[0], target: first.looks[0].actor }] }]) emit({ ...first, ...change });
  update(); assert.deepEqual(events, []);
  emit(first); update(); available = true; update(); emit(first); emit(sceneCue(epoch, 1)); update();
  assert.deepEqual(events, [['phase', 2], ['phase', 2]]);
  emit({ ...first, op: 'stop', sequence: 3, runId: 6 }); update();
  assert.equal(events.length, 2);
  emit({ ...first, phaseIndex: 1, sequence: 4 }); update();
  assert.deepEqual(events.slice(-2), ['clear', ['phase', 4]]);
  live = false; update(); update(); assert.equal(events.at(-1), 'clear'); live = true;
  emit({ ...first, phaseIndex: 2, sequence: 5 }); update();
  emit({ ...first, op: 'stop', sequence: 6 }); update();
  emit({ ...first, phaseIndex: 3, sequence: 7 }); update();
  assert.deepEqual(events.slice(-2), [['phase', 5], 'clear']);
  emit({ ...first, runId: 8, sequence: 8, slotMs: 10 }); update(); f.elapse(11); update();
  assert.deepEqual(events.slice(-2), [['phase', 8], 'clear']);
  emit({ ...first, runId: 7, phaseIndex: 4, sequence: 9 }); update();
  assert.equal(events.at(-1), 'clear');
  emit(sceneCue(epoch, 10)); update(); assert.ok(f.calls.some(c => c[0] === 'say' && c[1] === 10));
  emit({ ...first, runId: 9, sequence: 11 }); f.replace(); f.release(); update();
  assert.equal(events.at(-1), 'clear');
});

test('a new phase before loading ends supersedes all older subjects and slot timeout never plays a late topic', () => {
  const f = bindingFixture(), calls = [];
  f.events.emit('tick'); f.connect(); f.release();
  const epoch = f.projection.coordinator.replica.packetEpoch;
  const emit = p => f.emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(p) } });
  f.engine.presentScenePhase = cue => { calls.push(cue.sequence); return 'missing'; };
  f.engine.sceneActorsCurrent = () => true; f.engine.clearSceneLooks = () => {};
  emit(phaseCue(epoch, 1)); f.events.emit('update'); f.elapse(4500);
  emit(phaseCue(epoch, 2, {phaseIndex:1})); f.events.emit('update'); f.elapse(5001);
  f.events.emit('update'); assert.deepEqual(calls, [1, 2]);
});

test('a voiced phase waits for every exact private copy and releases only its pinned native look', async () => {
  const f = engineFixture(), epoch = 'a'.repeat(32), cue = phaseCue(epoch, 1);
  const speaker = 0xff009001, listener = 0xff009002;
  f.projection.references.push({original: 0x101, copy: 0xff001001, baseId: 124, kind: 'actor', disabled: false, deleted: false});
  f.forms.set(0x101, {handle:11, base:124, actor:true, disabled:false, blocked:false});
  f.forms.set(cue.sceneId, {kind:'SCEN'}); f.forms.set(cue.topicId, {kind:'DIAL'});
  f.view.getProjectedLocalRefrId = original => original === 0x100 ? speaker : original === 0x101 ? listener : 0;
  f.view.getRemoteRefrId = local => local === speaker ? cue.speaker : local === listener ? cue.looks[0].actor : 0;
  f.begin(); f.playerReady(); f.viewsReady(); await f.drain(); f.engine.release();
  for (const [id, handle] of [[speaker,31],[listener,32]]) {
    f.forms.set(id, {actor:true, loaded:true, handle});
    f.owned.references.claim(id);
  }
  const say = () => f.engine.presentScenePhase(cue);
  const gestures = () => f.calls.filter(v => Array.isArray(v) && ['track', 'look', 'say', 'clear-look'].includes(v[0]));
  f.forms.get(listener).loaded = false; assert.equal(say(), 'unloaded'); f.forms.get(listener).loaded = true;
  f.forms.get(listener).cell = 82; assert.equal(say(), 'ineligible'); f.forms.get(listener).cell = 81;
  for (const id of [0x14, speaker, listener]) Object.assign(f.forms.get(id), {world:60, x:-1});
  f.forms.get(listener).x = 1; assert.equal(say(), 'ineligible'); f.forms.get(listener).x = -2;
  f.forms.get(listener).handle = 33; assert.equal(say(), 'missing'); f.forms.get(listener).handle = 32;
  assert.deepEqual(gestures(), []);
  assert.equal(say(), 'submitted'); assert.equal(f.engine.sceneActorsCurrent(), true);
  assert.deepEqual(gestures(), [['track',listener,true],['look',listener,speaker,false],['say',speaker,cue.topicId,null,false]]);
  // A later movement packet still records its ordinary target; no movement
  // update may cancel authored look-at before its scene lease ends.
  const retained = f.owned.references.state.references.get(listener);
  const normalTarget = 0xff009003;
  f.forms.set(normalTarget, {actor:true, loaded:true, handle:34});
  f.sp.Game.findClosestActor = () => f.sp.Game.getFormEx(normalTarget);
  const { applyMovementLook } = load('sync/movementApply.ts', {
    skyrimPlatform: f.sp, '../lib/errors': {}, './movement': {}, '../extensions/objectReferenceEx': {},
    '../services/spApiInteractor': {},
  });
  applyMovementLook(f.sp.Game.getFormEx(listener), [0,0,0], retained);
  assert.equal(gestures().length, 3);
  f.engine.clearSceneLooks();
  assert.deepEqual(gestures().slice(-3), [['clear-look',listener],['track',listener,true],['look',listener,normalTarget,false]]);
  assert.equal(say(), 'submitted'); const before = gestures().length;
  f.forms.get(listener).handle = 78; f.engine.clearSceneLooks();
  assert.equal(gestures().length, before, 'replacement handle must receive zero cleanup writes');
  f.forms.get(listener).handle = 32;
  assert.equal(say(), 'submitted'); f.owned.references.retire(retained); assert.equal(f.engine.sceneActorsCurrent(), false);
  const after = gestures().length; f.engine.cancel(); f.engine.clearSceneLooks(); assert.equal(gestures().length, after);
});

test('facing refresh updates one pending or presented phase without replaying its topic', () => {
  const f = bindingFixture(), calls = [];
  f.engine.supportsSceneFacing = true;
  f.events.emit('tick'); f.connect(); f.release();
  assert.equal(f.sent.find(p=>p.action === 'hello').sceneFacingVersion,1);
  const epoch = f.projection.coordinator.replica.packetEpoch;
  const emit = packet => f.emitter.emit('customPacketMessage', {message:{contentJsonDump:JSON.stringify(packet)}});
  const look = {actor:0xff001001,target:0xff001000,faceTarget:true,yaw:45,ordinaryYaw:33};
  const phase = phaseCue(epoch, 1, {protocolVersion:3,looks:[look]});
  f.engine.presentScenePhase = cue => {calls.push(['say',cue.looks[0].yaw]); return 'submitted';};
  f.engine.sceneActorsCurrent = () => true;
  f.engine.updateSceneFacing = (cue, changed) => {if(changed) calls.push(['turn',cue.looks[0].yaw]); return true;};
  f.engine.clearSceneLooks = () => calls.push(['clear']);
  const update = (sequence, yaw, changes={}) => ({...phase,op:'facing',sequence,headings:[{...look,yaw}],...changes});
  emit(phase); emit(update(2, 70)); f.events.emit('update');
  emit(update(3, 120, {phaseIndex:5})); emit(update(4, 120, {headings:[{...look,target:0xff002222}]}));
  emit(update(5, 360)); f.events.emit('update');
  emit(update(6, 145)); f.events.emit('update');
  emit({...phase,sequence:7,op:'stop'}); f.events.emit('update');
  emit(update(8, 80)); f.events.emit('update');
  assert.deepEqual(calls,[['say',70],['turn',145],['clear']]);
});

test('native body yaw follows the pinned actor, masks hosted echoes and restores the most recent ordinary motion', async () => {
  const f=engineFixture(), epoch='a'.repeat(32), copy=0xff001000, remoteTarget=0xff001001;
  const local=0xff009001, target=0xff009002;
  const look={actor:copy,target:remoteTarget,faceTarget:true,yaw:90,ordinaryYaw:25};
  const cue=phaseCue(epoch,1,{protocolVersion:3,looks:[look]});
  f.sp.settings['skymp5-client']['campaign-scene-body-facing']=true;
  assert.equal(f.engine.supportsSceneFacing,false);
  f.sp.setSceneActorYaw=(id,handle,degrees)=>{
    const state=f.forms.get(id);
    if (state?.handle !== handle || !state.loaded) return false;
    state.yaw=degrees; return true;
  };
  assert.equal(f.engine.supportsSceneFacing,true);
  f.projection.references.push({original:0x101,copy:remoteTarget,baseId:124,kind:'actor',disabled:false,deleted:false});
  f.forms.set(0x101,{handle:11,base:124,actor:true,disabled:false,blocked:false});
  f.forms.set(cue.sceneId,{kind:'SCEN'}); f.forms.set(cue.topicId,{kind:'DIAL'});
  f.view.getProjectedLocalRefrId=id=>id===0x100?local:id===0x101?target:0;
  f.view.getRemoteRefrId=id=>id===local?copy:id===target?remoteTarget:0;
  f.begin(); f.playerReady(); f.viewsReady(); await f.drain(); f.engine.release();
  for (const [id,handle] of [[local,31],[target,32]]) {
    f.forms.set(id,{actor:true,loaded:true,handle,yaw:25,x:16,y:50}); f.owned.references.claim(id);
  }
  const model={refrId:copy,movement:{rot:[0,0,10]},isHostedByOther:true};
  f.remote.getWorldModel().forms.push(model);
  const state=f.forms.get(local), ref=f.owned.references.state.references.get(local);
  assert.equal(f.engine.presentScenePhase(cue),'submitted');
  assert.equal(state.yaw,90);
  state.x=123; state.y=456;
  const move={pos:[123,456,789],rot:[3,4,90],runMode:'Walking',direction:15,speed:35};
  maskHostedSceneYaw(move,ref.sceneFacing);
  assert.deepEqual(move,{pos:[123,456,789],rot:[3,4,25],runMode:'Walking',direction:80,speed:35});
  look.yaw=135; look.ordinaryYaw=30; assert.equal(f.engine.updateSceneFacing(cue,true),true);
  assert.equal(state.yaw,135);
  model.movement={rot:[1,2,200]};
  const restores=[]; ref.sceneFacing.restoreOffset=(_actor,motion,active)=>restores.push([motion.rot[2],active]);
  state.loaded=false; f.engine.clearSceneLooks(); assert.ok(ref.sceneFacing);
  state.loaded=true; f.update();
  assert.deepEqual([state.x,state.y,state.yaw],[123,456,200]);
  assert.deepEqual(restores,[[200,false]]);
  assert.equal(ref.sceneFacing,undefined);
  assert.equal(f.engine.presentScenePhase(cue),'submitted');
  state.handle=200; state.yaw=321; f.engine.clearSceneLooks();
  assert.equal(state.yaw,321);
});

test('projection release negotiates body capability exactly and keeps headtracking packets at v2', () => {
  for (const supported of [true,false]) {
    const f=bindingFixture(); f.engine.supportsSceneFacing=supported;
    f.events.emit('tick'); f.connect(); f.release();
    const release=f.feed.releasedProjection(0).release;
    assert.equal(release.sceneFacingVersion,supported?1:0);
    const packet={op:'stop',runId:1,sceneId:2};
    f.feed.sendScenePhase(0,release,packet);
    assert.equal(f.packets.at(-1).protocolVersion,2);
    if (supported) {
      f.feed.sendScenePhase(0,release,packet,3);
      assert.equal(f.packets.at(-1).protocolVersion,3);
    } else assert.throws(()=>f.feed.sendScenePhase(0,release,packet,3),/compatible/);
    assert.throws(()=>f.feed.sendScenePhase(0,release,packet,4),/compatible/);
  }
});

test('private dialogue choices present original response text and never activate or Say on a local NPC', () => {
  const f = bindingFixture();
  f.events.emit('tick');
  f.connect();
  f.release();
  const epoch = f.projection.coordinator.replica.packetEpoch,
    local = 0xff003001,
    speaker = 0xff001754;
  let handle = 52,
    focused = false,
    visible = true;
  const scripts = [];
  f.sp.getReferenceHandle = (id) => (id === local ? handle : 0);
  f.sp.browser = {
    isVisible: () => visible,
    isFocused: () => focused,
    setFocused: (v) => {
      focused = v;
    },
    setVisible: (v) => {
      visible = v;
    },
    executeJavaScript: (source) => scripts.push(source),
  };
  f.engine.playerDialogueCopy = (id, h, e) =>
    id === local && h === handle && e === epoch ? speaker : undefined;
  const nativeQueries = [];
  f.engine.playerDialogueText = (_s, _e, x, read) => {
    nativeQueries.push(x);
    return {
    name: 'Speaker',
    prompt: 'Ask ' + x.topic,
    lines: read ? ['First original line', 'Second original line'] : [],
    };
  };
  const conversation = 'a'.repeat(32),
    base = { customPacketType: 'boyhouse.playerDialogue', speaker, packetEpoch: epoch, conversation };
  const offer = { ...base, action: 'open', index: 1, choices: [{ info: 11, topic: 91 }] };
  const emit = (body) => {
    f.emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify(body) } });
    f.elapse(251);
    f.events.emit('update');
  };
  const activate = () =>
    f.events.emit('activate', { caster: { getFormID: () => 0x14 }, target: { getFormID: () => local } });
  const click = (action, info) => {
    f.events.emit('browserMessage', { arguments: ['boyhousePrivateDialogue', conversation, 1, action, info] });
    f.events.emit('update');
  };
  const reports = () =>
    f.sent
      .filter((x) => x.customPacketType === 'boyhouse.playerDialogue')
      .map((x) => [x.action, x.info, x.index]);
  emit(offer);
  assert.equal(focused, false);
  activate();
  emit({ ...offer, packetEpoch: 'old' });
  emit(offer);
  assert.equal(focused, true);
  assert.match(scripts.at(-1), /Ask 91/);
  assert.doesNotMatch(scripts.at(-1), /First original line/);
  click('choose', 88);
  click('finish', 11);
  assert.deepEqual(reports(), []);
  click('choose', 11);
  click('choose', 11);
  assert.deepEqual(reports(), [['begin', 11, 1]]);
  const shared = { responseInfo: 21, responseCount: 2 };
  const reply = { ...base, action: 'read', index: 1, info: 11, topic: 91 };
  const queryCount = nativeQueries.length;
  for (const bad of [{ responseInfo: 21 }, { ...shared, responseInfo: 11 },
                     { ...shared, responseCount: 0 }, { ...shared, responseCount: 65 }]) {
    emit({ ...reply, ...bad });
  }
  assert.equal(nativeQueries.length, queryCount);
  emit({ ...reply, ...shared });
  assert.deepEqual({ ...nativeQueries.at(-1) }, { topic: 91, info: 11, ...shared });
  assert.match(scripts.at(-1), /First original line/);
  assert.match(scripts.at(-1), /Second original line/);
  click('finish', 11);
  click('finish', 11);
  assert.deepEqual(reports(), [
    ['begin', 11, 1],
    ['end', 11, 1],
  ]);
  emit({ ...base, action: 'close' });
  assert.equal(focused, false);
  assert.equal(visible, true);
  activate();
  emit(offer);
  ++handle;
  f.elapse(251);
  f.events.emit('update');
  assert.equal(focused, false);
  assert.deepEqual(reports().at(-1), ['cancel', undefined, 1]);
  activate();
  f.elapse(10001);
  emit(offer);
  assert.equal(focused, false);

  let observerInCell = true;
  f.engine.observesPlayerDialogue = () => observerInCell;
  const observed = { ...base, action:'observe', index:2, topic:91, info:11, ...shared };
  emit(observed);
  assert.deepEqual({ ...nativeQueries.at(-1) }, { topic: 91, info: 11, ...shared });
  assert.match(scripts.at(-1), /Second original line/);
  assert.equal(focused, false);
  const displayed = scripts.length;
  emit({...observed, action:'observeEnd', index:1});
  assert.equal(scripts.length, displayed);
  emit({...observed, action:'observeEnd'});
  assert.equal(scripts.length, displayed + 1);
  assert.match(scripts.at(-1), /\(null\)/);
  emit(observed);
  observerInCell = false;
  f.elapse(251);
  f.events.emit('update');
  assert.match(scripts.at(-1), /\(null\)/);
});

test('original player dialogue reads only the released blocked actor and revalidates its owned handle, cell and reach', async () => {
  const f = engineFixture(),
    epoch = 'a'.repeat(32),
    local = 0xff009001;
  const copy = f.projection.references[0].copy,
    id = f.projection.references[0].original;
  const choice = { topic: 0x53251, info: 0x5326b };
  f.forms.set(choice.topic, { kind: 'DIAL', name: 'Original choice' });
  f.view.getProjectedLocalRefrId = (original) => (original === id ? local : 0);
  f.view.getRemoteRefrId = (actor) => (actor === local ? copy : 0);
  f.begin();
  f.playerReady();
  f.viewsReady();
  await f.drain();
  f.engine.release();
  const speaker = { actor: true, loaded: true, handle: 31, blocked: true, name: 'Speaker', x: 256 };
  f.forms.set(local, speaker);
  const read = () => f.engine.playerDialogueText(copy, epoch, choice, true);
  const reachable = () => f.engine.playerDialogueCopy(local, 31, epoch);
  let calls = 0;
  f.sp.getPlayerDialogueResponse = (...args) => {
    assert.deepEqual(args, [local, 31, choice.topic, choice.info]);
    ++calls;
    return ['Original line'];
  };
  assert.equal(read(), undefined);
  f.owned.references.claim(local);
  assert.equal(reachable(), copy);
  assert.equal(f.engine.playerDialogueText(copy, epoch, choice, false).prompt, 'Original choice');
  assert.equal(calls, 0);
  assert.deepEqual(Array.from(read().lines), ['Original line']);
  assert.equal(f.engine.supportsSharedDialogue, false);
  f.sp.getSharedPlayerDialogueResponse = (...args) => {
    assert.deepEqual(args, [local, 31, choice.topic, choice.info, 0x3c4d0, 2]);
    return ['Borrowed first line', 'Borrowed second line'];
  };
  assert.equal(f.engine.supportsSharedDialogue, true);
  const borrowed = { ...choice, responseInfo: 0x3c4d0, responseCount: 2 };
  assert.deepEqual(Array.from(f.engine.playerDialogueText(copy, epoch, borrowed, true).lines),
    ['Borrowed first line', 'Borrowed second line']);
  const direct = f.sp.getPlayerDialogueResponse;
  const continuation = {topic: 0xe48f0, info: 0xe4905};
  f.sp.getPlayerDialogueResponse = (...args) => {
    if (args[2] === choice.topic) return direct(...args);
    assert.deepEqual(args, [local, 31, continuation.topic, continuation.info]);
    return ['Linked line'];
  };
  assert.deepEqual(Array.from(f.engine.playerDialogueText(copy, epoch,
    {...choice, continuation}, true).lines), ['Original line', 'Linked line']);
  f.sp.getPlayerDialogueResponse = direct;
  speaker.x = 257;
  assert.equal(reachable(), undefined);
  assert.equal(read().name, 'Speaker', 'Same-cell observer can read from outside interaction range');
  speaker.blocked = false;
  assert.equal(read(), undefined);
  speaker.blocked = true;
  speaker.cell = 0;
  assert.equal(read(), undefined);
  speaker.cell = 81;
  speaker.world = 60;
  assert.equal(read(), undefined);
  delete speaker.world;
  speaker.handle = 32;
  assert.equal(read(), undefined);
  assert.equal(calls, 3);
});
