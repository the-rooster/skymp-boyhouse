const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { EventEmitter } = require("node:events");

const serverRoot = path.resolve(__dirname, "../../skymp5-server");
const ts = require(require.resolve("typescript", { paths: [serverRoot, path.resolve(serverRoot, "../skymp5-client")] }));
const campaign = name => require(`../../skymp5-server/ts/campaign/${name}`);
const { isPartyMenuState } = require("../../skymp5-client/src/campaign/partyMenuState.ts");

function loadSystem(name, dependencies) {
  const code = ts.transpileModule(fs.readFileSync(path.join(serverRoot, "ts/systems", name), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const errors = [];
  // Share Error so authority errors keep their messages across the sandbox.
  vm.runInNewContext(code, { module, exports: module.exports, performance, setTimeout, Error,
    console: { log() {}, debug() {}, warn() {}, error: (...args) => errors.push(args) },
    require: id => { assert.ok(id in dependencies, `Unexpected import ${id}`); return dependencies[id]; },
  }, { filename: name });
  return { ...module.exports, errors };
}

// Two connected players, users 0 and 1, with characters A and B.
async function twoPlayers() {
  const A = 0xff000001, B = 0xff000002;
  const actors = new Map([[0, A], [1, B]]), names = new Map([[A, "Hero"], [B, "Guest"]]);
  const sent = [];
  const settings = { allSettings: { boyhouseInstances: { experimental: true,
    areas: [{ id: "town", worldOrCell: 60, center: [0, 0, 0], radius: 50, encounterLevel: 5 }] } } };
  const dependencies = { "../settings": { Settings: { get: async () => settings } } };
  for (const name of ["campaignLobby", "partyMenuState", "helgenWagonStages", "helgenWagonRehearsal", "nativeHelgen",
    "helgenWagonOnboarding", "helgenCartMotion", "sceneTimingIndex", "sceneDialogueClock", "playerDialogue",
    "sceneDialogue", "partyInstances", "projectionFeed"]) dependencies[`../campaign/${name}`] = campaign(name);
  const system = loadSystem("campaignInstances.ts", dependencies);
  const userOf = id => [...actors].find(([, actor]) => actor === id)?.[0] ?? 0xffffffff;
  const svr = {
    on() {},
    get: (id, key) => id === 0 && key === "onlinePlayers" ? [...actors.values()] :
      ({ type: "MpActor", worldInstance: "" })[key],
    set() {},
    getActorName: id => names.get(id),
    getUserActor: user => actors.get(user) ?? 0,
    getUserByActor: userOf,
    isConnected: user => actors.has(user),
    getActorPos: () => [0, 0, 0], getActorCellOrWorld: () => 60,
    sendCustomPacket: (user, json) => sent.push([user, JSON.parse(json)]),
  };
  const ctx = { svr, gm: new EventEmitter() };
  const instances = new system.CampaignInstances();
  await instances.initAsync(ctx);
  return { A, B, sent, instances, errors: system.errors,
    act(user, content) { sent.length = 0; instances.customPacket(user, "boyhouse.instance", content, ctx); },
    // The native server detaches the user after the systems' disconnect callbacks.
    leaveServer(user) { sent.length = 0; instances.disconnect(user, ctx); actors.delete(user); } };
}

test("party replies and pushes carry named menu state for both players", async () => {
  const f = await twoPlayers();
  f.act(0, { action: "invite", target: f.B });
  const [[toHost, reply], [toGuest, push]] = f.sent;
  assert.equal(toHost, 0); assert.equal(toGuest, 1);
  assert.equal(reply.ok, true);
  assert.ok(isPartyMenuState(reply.party) && isPartyMenuState(push.party));
  assert.deepEqual(reply.party.players.map(p => [p.name, p.leader, p.invited]), [["Hero", f.A, undefined], ["Guest", null, true]]);
  assert.deepEqual(push.party.invitation, { leader: f.A, remainingMs: push.party.invitation.remainingMs });
  assert.ok(push.party.invitation.remainingMs > 59000);
  // The console-era state field is unchanged.
  assert.deepEqual(Object.keys(push.state), ["character", "leader", "members", "visit", "invitation"]);
  f.act(1, { action: "accept", leader: f.A });
  assert.deepEqual(f.sent.map(([user, p]) => [user, p.party.leader, p.party.players.map(q => q.visiting)]),
    [[1, f.A, [null, null]], [0, f.A, [null, null]]]);
  f.act(1, { action: "kick", target: f.A });
  assert.equal(f.sent[0][1].ok, false);
  assert.equal(f.sent[0][1].error, "Only the leader can remove another party member");
  assert.equal(f.sent[0][1].party.leader, f.A, "a failed action still refreshes the menu");
  f.leaveServer(0);
  assert.deepEqual(f.sent.map(([user, p]) => [user, p.party.leader, p.party.players.map(q => q.name)]), [[1, null, ["Guest"]]]);
  assert.deepEqual(f.errors, []);
});
