"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
const projection = process.argv.includes("--projection");
const doors = process.argv.includes("--automatic-doors");
if (doors && (!projection || process.argv.includes("--dialogue") || process.argv.includes("--community")))
  throw Error("--automatic-doors requires --projection and dedicated test players");
const inn = doors ? require("./automatic-door-smoke.cjs").inn : undefined;
const community = process.argv.includes("--community");
const playerDialogue = process.argv.includes("--player-dialogue");
const redbelly = process.argv.includes("--redbelly");
if (redbelly && (!projection || !playerDialogue || !process.argv.includes("--shors")))
  throw Error("--redbelly requires --projection --player-dialogue --shors");
const privateCombat = process.argv.includes("--private-combat");
if (privateCombat && (!projection || playerDialogue || community || doors))
  throw Error("--private-combat requires a dedicated projection scenario");
if (playerDialogue && !projection) throw Error("--player-dialogue requires --projection");
const playerRoute = playerDialogue ? require("./player-dialogue-smoke.cjs").routes[process.argv.includes("--shors") ? 1 : 0] : undefined;
const newGame = process.argv.includes("--new-game");
if (newGame && (!community || !projection || process.argv.includes("--dialogue")))
  throw Error("--new-game requires community projection login");
const storyPhases = process.argv.includes("--story-phases");
const bodyPhases = process.argv.includes("--body-phases");
const phases = bodyPhases || storyPhases || process.argv.includes("--scene-phases");
const dialogue = phases || process.argv.includes("--dialogue");
if (dialogue && !projection) throw Error("--dialogue requires --projection");
const timingFile = dialogue && process.env.BOYHOUSE_DIALOGUE_TIMINGS
  ? path.resolve(process.env.BOYHOUSE_DIALOGUE_TIMINGS) : undefined;
const group = process.env.BOYHOUSE_SCENE_GROUP && JSON.parse(fs.readFileSync(process.env.BOYHOUSE_SCENE_GROUP, "utf8"));
if (group && (!dialogue || community)) throw Error("Scene catalog replay requires a private three-client test");
if (phases && (group || community || !timingFile))
  throw Error("--scene-phases requires the English timing index and four dedicated test connections");
const phaseFixture = phases ? require("./sarethi-phase-smoke-gamemode.cjs").selectFixture(storyPhases, bodyPhases) : undefined;
const start = privateCombat ? [440, -815, -305] : playerRoute ? playerRoute.pos : inn ? inn.outsideStart : phaseFixture ? phaseFixture.roles[0].pos : group ? group.center : dialogue ? [0, 0, 0] : [133857, -61130, 14662];
const cell = privateCombat ? 0x1382e : playerRoute ? playerRoute.cell : inn ? inn.exterior : phaseFixture ? phaseFixture.cell : group ? group.worldOrCellId : dialogue ? 0x1605e : 60;
if (community && !projection) throw Error("--community requires --projection");
const storyParties = process.argv.includes("--story-parties");
const concurrentParties = storyParties || process.argv.includes("--parties");
if (concurrentParties && (!dialogue || !community || !projection || !timingFile || group))
  throw Error("--parties requires --projection --dialogue --community and an English timing index");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "boyhouse-protocol-"));
fs.mkdirSync(path.join(state, "data/scripts"), { recursive: true });
for (const file of ["scam_native.node", "dist_back"]) fs.symlinkSync(path.join(root, "build/dist/server", file), path.join(state, file));
fs.writeFileSync(path.join(state, "gamemode.js"), `require(${JSON.stringify(path.join(__dirname,
  projection ? "projection-smoke-gamemode.cjs" : "protocol-smoke-gamemode.cjs"))});`);
fs.writeFileSync(path.join(state, "server-settings.json"), JSON.stringify({
  name: "Boyhouse protocol smoke", port: phases ? 17799 : dialogue ? 17798 : community ? 17797 : projection ? 17785 : 17781,
  maxPlayers: community ? 32 : 4, listenHost: "127.0.0.1", uiListenHost: "127.0.0.1",
  offlineMode: true, master: "http://127.0.0.1", dataDir: "./data", npcEnabled: false, logLevel: privateCombat || redbelly ? "warn" : "error",
  databaseDriver: "sqlite", databaseName: path.join(state, "world.sqlite3"),
  loadOrder: ["Skyrim.esm", "Update.esm", "Dawnguard.esm", "HearthFires.esm", "Dragonborn.esm"].map(name => `/game-data/${name}`),
  ...(community || dialogue || doors || playerRoute || privateCombat ? { archives: ["/game-data/Skyrim - Misc.bsa"] } : {}),
  startPoints: [{ pos: start, worldOrCell: "0x" + cell.toString(16), angleZ: 72 }],
  boyhouseInstances: { experimental: true, projection, ...((playerRoute || newGame || privateCombat) ? {newGameQuests:"all-supported"} : {}), dialogueTimingFile: timingFile, areas: inn ? [inn.area] : [{ id: "fixture", worldOrCell: cell, center: start, radius: (playerRoute || privateCombat) ? 16 : phaseFixture || group ? 2 : dialogue ? 128 : 512, encounterLevel: 5 }, ...(redbelly ? require("./redbelly-death-smoke.cjs").areas : [])] }
}));
const result = spawnSync(process.execPath, ["--experimental-strip-types", path.join(state, "dist_back/skymp5-server.js")], {
  cwd: state, stdio: "inherit", timeout: redbelly ? 240000 : timingFile || group || doors || playerRoute || privateCombat ? 120000 : community ? 90000 : 25000,
  env: { ...process.env, BOYHOUSE_AUTOMATIC_DOORS: doors ? "1" : "0", BOYHOUSE_DIALOGUE_TIMINGS: timingFile ?? "",
    BOYHOUSE_BODY_PHASES: bodyPhases ? "1" : "0",
    BOYHOUSE_COMMUNITY_NEW_GAME: newGame ? "1" : "0",
    BOYHOUSE_REDBELLY: redbelly ? "1" : "",
    BOYHOUSE_PRIVATE_COMBAT: privateCombat ? "1" : "",
    BOYHOUSE_PLAYER_DIALOGUE: playerRoute?.key ?? "",
    BOYHOUSE_STORY_PHASES: storyPhases ? "1" : "0",
    BOYHOUSE_STORY_PARTIES: storyParties ? "1" : "0",
    BOYHOUSE_PROTOCOL_SCENE_PHASES: phases ? "1" : "0", BOYHOUSE_CONCURRENT_PARTIES: concurrentParties ? "1" : "0",
    BOYHOUSE_PROTOCOL_DIALOGUE: dialogue ? "1" : "0", BOYHOUSE_PROTOCOL_COMMUNITY: community ? "1" : "0" },
});
if (result.error) console.error(result.error);
if (!result.error && result.status === 0 && redbelly) {
  const restored = spawnSync(process.execPath, [path.join(__dirname, "redbelly-death-smoke.cjs"), state],
    {cwd:state, stdio:"inherit", timeout:30000});
  if (restored.error) console.error(restored.error);
  process.exit(restored.status === 0 ? 0 : 1);
}
process.exit(result.status === 0 ? 0 : 1);
