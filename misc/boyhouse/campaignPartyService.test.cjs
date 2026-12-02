const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '../../skymp5-client');
const ts = require(require.resolve('typescript', { paths: [root, path.resolve(root, '../skymp5-server')] }));
const load = (name, dependencies = {}, globals = {}) => {
  const module = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(path.join(root, 'src', name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(source, { ...globals, module, exports: module.exports, require(name) {
    assert.ok(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name];
  } });
  return module.exports;
};

const F3 = 0x3d, ESC = 0x01;
function fixture() {
  let clock = 1000;
  const scripts = [], notices = [], packets = [], changes = [];
  const handlers = new Map();
  const browser = { overlay: true, canOpenOverlay() { return this.overlay; }, isGameMenu: name => name === 'Journal Menu' };
  class BrowserService {}
  const emitter = new EventEmitter();
  const controller = {
    emitter,
    on(event, callback) { handlers.set(event, [...(handlers.get(event) ?? []), callback]); },
    lookupListener(type) { assert.equal(type, BrowserService); return browser; },
  };
  emitter.on('sendMessage', m => packets.push(JSON.parse(m.message.contentJsonDump)));
  emitter.on('partyMenuChanged', open => changes.push(open));
  const sp = { browser: { executeJavaScript: src => scripts.push(src) }, Debug: { notification: text => notices.push(text) } };
  const { CampaignPartyService } = load('services/services/campaignPartyService.ts', {
    'skyrimPlatform': { DxScanCode: { F3, Escape: ESC } },
    '../../campaign/partyPanel': load('campaign/partyPanel.ts'),
    '../../campaign/partyMenuState': load('campaign/partyMenuState.ts'),
    '../../messages': { MsgType: { CustomPacket: 'custom' } },
    '../events/queryKeyCodeBindings': {},
    './browserService': { BrowserService },
    './clientListener': { ClientListener: class {} },
  }, { Date: { now: () => clock } });
  new CampaignPartyService(sp, controller);
  const fire = (event, ...args) => (handlers.get(event) ?? []).forEach(callback => callback(...args));
  // Each render names its generation in the injected script arguments.
  const generation = () => Number(/\}\)\((?:null|\{.*\}), (\d+), /s.exec(scripts.at(-1))[1]);
  return {
    scripts, notices, packets, changes, browser, fire, generation,
    advance(ms) { clock += ms; },
    press(...keys) { emitter.emit('queryKeyCodeBindings', { isDown: binding => binding.every(k => keys.includes(k)) }); },
    spawn() { emitter.emit('createActorMessage', { message: { isMe: true } }); },
    party(party, extra = {}) {
      emitter.emit('customPacketMessage', { message: { contentJsonDump: JSON.stringify({ customPacketType: 'boyhouse.instance', party, ...extra }) } });
    },
    click(action, value, token = generation()) { fire('browserMessage', { arguments: ['boyhouseParty', token, action, value] }); },
  };
}

const solo = (extra = {}) => ({ version: 1, self: 2, leader: null, visiting: null, invitation: null,
  players: [{ id: 1, name: 'Hero', leader: null }, { id: 2, name: 'Guest', leader: null }], ...extra });
const together = { version: 1, self: 2, leader: 1, visiting: null, invitation: null,
  players: [{ id: 1, name: 'Hero', leader: 1, visiting: null }, { id: 2, name: 'Guest', leader: 1, visiting: null }] };

test('the hotkey opens the menu only in the world and asks the server for the roster', () => {
  const f = fixture();
  f.press(F3);
  assert.equal(f.scripts.length, 0, 'not before the character exists');
  f.spawn(); f.browser.overlay = false; f.press(F3);
  assert.equal(f.scripts.length, 0, 'not over the lobby or a game menu');
  f.browser.overlay = true; f.press(F3);
  assert.deepEqual(f.changes, [true]);
  assert.match(f.scripts.at(-1), /Loading party/);
  f.fire('tick');
  assert.deepEqual(f.packets, [{ customPacketType: 'boyhouse.instance', action: 'status' }]);
  f.fire('tick');
  assert.equal(f.packets.length, 1, 'polling waits between requests');
  f.advance(2000); f.fire('tick');
  assert.equal(f.packets.length, 2);
  f.advance(2000); f.fire('tick');
  assert.match(f.scripts.at(-1), /Parties aren’t available/);
});

test('buttons send commands only from the current drawing and closing always works', () => {
  const f = fixture();
  f.spawn(); f.press(F3); f.fire('tick'); f.packets.length = 0;
  f.party(solo());
  const current = f.generation();
  f.click('invite', 1, current - 1);
  assert.equal(f.packets.length, 0, 'stale drawing');
  f.click('invite', 1);
  f.click('enter', 1);
  assert.deepEqual(f.packets, [{ customPacketType: 'boyhouse.instance', action: 'invite', target: 1 }]);
  f.party(solo(), { ok: false, error: 'Target already in a party' });
  assert.match(f.scripts.at(-1), /That player is already in a party\./);
  f.party(solo(), { ok: true });
  assert.match(f.scripts.at(-1), /That player is already in a party\./, 'a status poll keeps the error');
  f.click('invite', 1); f.party(solo(), { ok: true });
  assert.doesNotMatch(f.scripts.at(-1), /already in a party/, 'the next click clears it');
  f.packets.length = 1;
  f.click('close', 0, -5);
  assert.deepEqual(f.changes, [true, false]);
  assert.match(f.scripts.at(-1), /\(null, 0, null\)/);
  f.click('invite', 1);
  assert.equal(f.packets.length, 1, 'a closed menu sends nothing');
});

test('Escape, the hotkey and game menus close the menu once', () => {
  const f = fixture();
  f.spawn(); f.press(F3); f.advance(400);
  f.press(ESC);
  assert.deepEqual(f.changes, [true, false]);
  f.press(ESC); f.advance(400);
  f.press(F3); f.advance(100); f.click('close', 0);
  f.press(F3);
  assert.deepEqual(f.changes, [true, false, true, false], 'a page close and key poll of one press do not reopen');
  f.advance(400); f.press(F3);
  f.fire('menuOpen', { name: 'Cursor Menu' });
  assert.equal(f.changes.at(-1), true);
  f.fire('menuOpen', { name: 'Journal Menu' });
  assert.equal(f.changes.at(-1), false);
});

test('invitations and membership changes notify the player on the game thread', () => {
  const f = fixture();
  f.spawn();
  f.party(solo({ invitation: { leader: 1, remainingMs: 60000 } }));
  assert.deepEqual(f.notices, [], 'notifications wait for update');
  f.fire('update');
  assert.deepEqual(f.notices, ['Hero invited you to a party. Press F3 to answer.']);
  f.party(solo({ invitation: { leader: 1, remainingMs: 58000 } }));
  f.party(together);
  f.fire('update');
  assert.equal(f.notices.length, 1, 'the same invitation and accepting it are silent');
  const third = { id: 3, name: 'Newcomer', leader: 1, visiting: null };
  f.party({ ...together, players: [...together.players, third] });
  f.party(together);
  f.party(solo());
  f.fire('update');
  assert.deepEqual(f.notices.slice(1), ['Newcomer joined the party.', 'Newcomer left the party.', 'You’re no longer in a party.']);
  f.party(together);
  f.press(F3); f.fire('tick');
  f.click('leave', 0);
  f.party(together, { ok: false, error: 'Party actions are arriving too quickly' });
  f.party(solo());
  f.fire('update');
  assert.equal(f.notices.at(-1), 'You’re no longer in a party.', 'a failed leave does not hide a later removal');
  f.party(together);
  f.click('leave', 0);
  f.party(solo());
  f.fire('update');
  assert.equal(f.notices.length, 5, 'leaving yourself is silent');
});
