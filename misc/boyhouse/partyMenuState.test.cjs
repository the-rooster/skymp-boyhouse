const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PartyInstances } = require("../../skymp5-server/ts/campaign/partyInstances.js");
const { partyMenuState } = require("../../skymp5-server/ts/campaign/partyMenuState.js");
const { isPartyMenuState, partyMenuCommand, partyErrorText } = require("../../skymp5-client/src/campaign/partyMenuState.ts");

function fixture() {
  const scopes = new Map([[1, ""], [2, ""], [3, ""], [4, ""]]);
  let time = 0;
  const adapter = {
    exists: id => scopes.has(id),
    getInstance: id => scopes.get(id),
    prepareInstance() {},
    setInstance: (id, key) => scopes.set(id, key),
    disable() {},
    isInside: () => true,
  };
  const areas = [{ id: "town", worldOrCell: 60, center: [0, 0, 0], radius: 50, encounterLevel: 5 }];
  const authority = new PartyInstances(adapter, areas, () => time);
  const names = new Map([[1, "Hero"], [2, "Guest"], [3, "Stranger"], [4, "Loner"]]);
  const menu = (actor, online = [1, 2, 3, 4]) => partyMenuState(authority, actor, online, id => names.get(id));
  return { authority, scopes, names, menu, advance: ms => time += ms };
}

test("the menu names online players and marks parties, invitations and campaigns", () => {
  const f = fixture(), a = f.authority;
  a.invite(1, 2); a.accept(2, 1); a.invite(1, 4);
  a.enter(1, 1, "town"); a.enter(2, 1, "town"); a.enter(3, 3, "town");
  const host = f.menu(1);
  assert.ok(isPartyMenuState(host));
  assert.deepEqual(host.players.map(p => [p.id, p.name, p.leader]), [[1, "Hero", 1], [2, "Guest", 1], [3, "Stranger", null], [4, "Loner", null]]);
  assert.equal(host.players.find(p => p.id === 2).visiting, 1);
  assert.equal(host.players.find(p => p.id === 4).invited, true);
  // Outsiders' campaigns stay private, even when they are in one.
  assert.equal("visiting" in host.players.find(p => p.id === 3), false);
  assert.equal(host.visiting, 1);
  const invited = f.menu(4);
  assert.deepEqual(invited.invitation, { leader: 1, remainingMs: 60000 });
  assert.equal(invited.players.some(p => "visiting" in p || p.invited), false);
  assert.equal(f.menu(2).visiting, 1);
  assert.equal(f.menu(3).visiting, 3);
});

test("expired or orphaned invitations and offline players are omitted", () => {
  const f = fixture(), a = f.authority;
  a.invite(1, 2);
  f.advance(60000);
  assert.equal(f.menu(2).invitation, null);
  assert.equal(f.menu(1).players.find(p => p.id === 2).invited, undefined);
  a.invite(3, 4);
  assert.equal(f.menu(4, [4]).invitation, null, "the inviter is offline");
  f.scopes.delete(2);
  assert.deepEqual(f.menu(1, [1, 2, 2, -1, 1.5, "3"]).players.map(p => p.id), [1]);
  // The viewer is always included, even before onlinePlayers lists them.
  assert.deepEqual(f.menu(3, []).players.map(p => p.id), [3]);
});

test("server names are cleaned and never empty", () => {
  const f = fixture();
  f.names.set(1, "  Ha\u0000ro\u001f  "); f.names.set(2, ""); f.names.set(3, "x".repeat(90));
  f.names.delete(4);
  const players = f.menu(1).players;
  assert.equal(players[0].name, "Haro");
  assert.equal(players[1].name, "Player 0x2");
  assert.equal(players[2].name.length, 64);
  assert.equal(players[3].name, "Player 0x4");
  const throwing = partyMenuState(f.authority, 1, [1], () => { throw Error("gone"); });
  assert.equal(throwing.players[0].name, "Player 0x1");
  assert.ok(isPartyMenuState(f.menu(1)));
});

test("the client accepts only consistent menu states", () => {
  const f = fixture();
  f.authority.invite(1, 2);
  const valid = f.menu(2);
  assert.ok(isPartyMenuState(valid));
  const broken = [
    null, {}, { ...valid, version: 2 }, { ...valid, self: 9 }, { ...valid, leader: 1 },
    { ...valid, invitation: { leader: 0, remainingMs: 1 } }, { ...valid, invitation: { leader: 1, remainingMs: NaN } },
    { ...valid, players: [...valid.players, valid.players[0]] },
    { ...valid, players: valid.players.map(p => ({ ...p, name: "" })) },
    { ...valid, players: valid.players.map(p => ({ ...p, invited: "yes" })) },
    { ...valid, players: valid.players.map(p => ({ ...p, visiting: -1 })) },
    { ...valid, players: valid.players.map(p => ({ ...p, id: 0x100000000 })) },
  ];
  for (const state of broken) assert.equal(isPartyMenuState(state), false, JSON.stringify(state));
});

test("menu buttons encode only the existing party commands", () => {
  assert.deepEqual(partyMenuCommand("invite", 2), { customPacketType: "boyhouse.instance", action: "invite", target: 2 });
  assert.deepEqual(partyMenuCommand("kick", 2), { customPacketType: "boyhouse.instance", action: "kick", target: 2 });
  assert.deepEqual(partyMenuCommand("accept", 1), { customPacketType: "boyhouse.instance", action: "accept", leader: 1 });
  assert.deepEqual(partyMenuCommand("leave", 0), { customPacketType: "boyhouse.instance", action: "leave" });
  for (const [action, value] of [["invite", 0], ["invite", "2"], ["accept", -1], ["enter", 1], ["exit", 0], ["setOwner", 1]])
    assert.equal(partyMenuCommand(action, value), undefined);
  assert.equal(partyErrorText("Target already in a party"), "That player is already in a party.");
  assert.equal(partyErrorText("Campaign owner is not in that instance"), "Campaign owner is not in that instance");
  assert.equal(partyErrorText(undefined), "That didn’t work. Try again.");
});

test("declining through leave removes only the invitation", () => {
  const f = fixture(), a = f.authority;
  a.invite(1, 2);
  a.leave(2);
  assert.equal(f.menu(2).invitation, null);
  assert.equal(f.menu(1).leader, 1, "the inviter keeps their party");
  assert.throws(() => a.accept(2, 1), /Invitation missing/);
});
