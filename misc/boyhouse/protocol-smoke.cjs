"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
const projection = process.argv.includes("--projection");
const nativeOverflow=process.argv.includes("--native-helgen-overflow");
const nativeHelgen = nativeOverflow || process.argv.includes("--native-helgen");
if (nativeHelgen && (!projection || process.argv.slice(2).length!==2)) throw Error("--native-helgen requires a dedicated projection server");
const rehearsal = process.argv.includes("--helgen-wagon-rehearsal");
const onboarding = process.argv.includes("--first-join");
if (onboarding && (!projection || process.argv.slice(2).some(arg => !["--projection","--first-join"].includes(arg) && !arg.startsWith("--wagon-party="))))
  throw Error("--first-join requires a dedicated projection server");
const wagonGroup = process.argv.slice(2).find(arg => arg.startsWith("--wagon-party="));
const wagonCount = wagonGroup ? Number(wagonGroup.slice("--wagon-party=".length)) : 2;
if (wagonGroup && ((!rehearsal && !onboarding) || !Number.isInteger(wagonCount) || wagonCount < 1 || wagonCount > 32))
  throw Error("--wagon-party=1..32 requires a wagon smoke test");
if (rehearsal && (!projection || process.argv.slice(2).some(arg => !["--projection","--helgen-wagon-rehearsal",wagonGroup].includes(arg))))
  throw Error("--helgen-wagon-rehearsal requires its own disposable projection server");
const seatStages = process.argv.includes("--helgen-seat-stages");
const cartMotion = process.argv.includes("--helgen-cart-motion") || seatStages;
if (cartMotion && (!projection || process.argv.slice(2).some(arg => !["--projection",seatStages ? "--helgen-seat-stages" : "--helgen-cart-motion"].includes(arg))))
  throw Error("--helgen-cart-motion requires a dedicated disposable projection server");
const helgenWagon = process.argv.includes("--helgen-wagon");
if (helgenWagon && (!projection || process.argv.slice(2).some(arg => !["--projection", "--helgen-wagon"].includes(arg))))
  throw Error("--helgen-wagon requires a dedicated projection server");
const campaignLobby = process.argv.includes("--campaign-lobby");
if (campaignLobby && (!projection || process.argv.slice(2).some(arg => !["--projection", "--campaign-lobby"].includes(arg))))
  throw Error("--campaign-lobby requires a dedicated projection server");
const changed = process.argv.includes("--changed-interiors");
if (changed && (!projection || process.argv.slice(2).some(arg => !["--projection", "--changed-interiors"].includes(arg))))
  throw Error("--changed-interiors requires a separate projection server");
const rooms = changed ? require("./changed-interior-smoke.cjs").rooms : [];
const doors = process.argv.includes("--automatic-doors");
if (doors && (!projection || process.argv.includes("--dialogue") || process.argv.includes("--community")))
  throw Error("--automatic-doors requires --projection and dedicated test players");
const inn = doors ? require("./automatic-door-smoke.cjs").inn : undefined;
const community = process.argv.includes("--community");
const playerDialogue = process.argv.includes("--player-dialogue");
const redbellyWalk = process.argv.includes("--redbelly-walk");
const redbellyDoor = redbellyWalk || process.argv.includes("--redbelly-door");
const redbelly = redbellyDoor || process.argv.includes("--redbelly");
if (redbelly && (!projection || !playerDialogue || !process.argv.includes("--shors")))
  throw Error("Redbelly requires --projection --player-dialogue --shors");
const mineAreas = redbellyDoor ? [require("./redbelly-door-smoke.cjs").mine] :
  redbelly ? require("./redbelly-death-smoke.cjs").areas : [];
const partyArg = process.argv.slice(2).find(arg => arg.startsWith("--redbelly-parties"));
const combatParties = partyArg === undefined ? 0 : Number(partyArg.split("=")[1]);
if (partyArg && (!projection || !["--redbelly-parties=8", "--redbelly-parties=16"].includes(partyArg) ||
    process.argv.slice(2).some(arg => arg !== "--projection" && arg !== partyArg)))
  throw Error("Use --projection --redbelly-parties=8 or --redbelly-parties=16");
const privateCombat = Boolean(combatParties) || process.argv.includes("--private-combat");
if (privateCombat && (!projection || playerDialogue || community || doors || changed))
  throw Error("--private-combat requires a dedicated projection scenario");
if (playerDialogue && !projection) throw Error("--player-dialogue requires --projection");
const sharedLod = process.argv.includes("--shared-lod");
if (sharedLod && (!playerDialogue || process.argv.includes("--shors")))
  throw Error("--shared-lod requires --projection --player-dialogue");
const dialogueFixtures = require("./player-dialogue-smoke.cjs");
const playerRoute = sharedLod ? dialogueFixtures.sharedRoute : playerDialogue ? dialogueFixtures.routes[process.argv.includes("--shors") ? 1 : 0] : undefined;
const widerJail = process.argv.includes("--wide-riften");
if (widerJail && (!playerDialogue || sharedLod || process.argv.includes("--shors")))
  throw Error("--wide-riften requires the Riften player dialogue fixture");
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
const start = privateCombat ? [440, -815, -305] : changed ? rooms[0].outside : playerRoute ? playerRoute.pos : inn ? inn.outsideStart : phaseFixture ? phaseFixture.roles[0].pos : group ? group.center : dialogue ? [0, 0, 0] : [133857, -61130, 14662];
const cell = privateCombat ? 0x1382e : playerRoute ? playerRoute.cell : inn ? inn.exterior : phaseFixture ? phaseFixture.cell : group ? group.worldOrCellId : dialogue ? 0x1605e : 60;
if (community && !projection) throw Error("--community requires --projection");
const storyParties = process.argv.includes("--story-parties");
const concurrentParties = storyParties || process.argv.includes("--parties");
if (concurrentParties && (!dialogue || !community || !projection || !timingFile || group))
  throw Error("--parties requires --projection --dialogue --community and an English timing index");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "boyhouse-protocol-"));
fs.mkdirSync(path.join(state, "data/scripts"), { recursive: true });
const walkingRoutes = path.join(state, "redbelly-navmesh.json");
if (redbellyWalk) {
  const generated = spawnSync("python3", [path.join(__dirname, "redbelly_navmesh.py"), "/game-data", walkingRoutes],
    {stdio: "inherit", timeout: 90000});
  if (generated.error) throw generated.error;
  if (generated.status !== 0) throw Error("Unable to generate connected Redbelly navigation paths");
}
for (const file of ["scam_native.node", "dist_back"]) fs.symlinkSync(path.join(root, "build/dist/server", file), path.join(state, file));
fs.writeFileSync(path.join(state, "gamemode.js"), `require(${JSON.stringify(path.join(__dirname,
  projection ? "projection-smoke-gamemode.cjs" : "protocol-smoke-gamemode.cjs"))});`);
const settings = {
  name: "Boyhouse protocol smoke", port: phases ? 17799 : dialogue ? 17798 : community ? 17797 : projection ? 17785 : 17781,
  maxPlayers: combatParties ? combatParties * 2 : community ? 32 : 4, listenHost: "127.0.0.1", uiListenHost: "127.0.0.1",
  offlineMode: true, master: "http://127.0.0.1", dataDir: "./data", npcEnabled: false, logLevel: privateCombat || redbelly ? "warn" : "error",
  databaseDriver: "sqlite", databaseName: path.join(state, "world.sqlite3"),
  loadOrder: ["Skyrim.esm", "Update.esm", "Dawnguard.esm", "HearthFires.esm", "Dragonborn.esm"].map(name => `/game-data/${name}`),
  ...(community || dialogue || doors || changed || privateCombat || playerRoute ? { archives: ["/game-data/Skyrim - Misc.bsa"] } : {}),
  startPoints: [{ pos: start, worldOrCell: "0x" + cell.toString(16), angleZ: 72 }],
  boyhouseInstances: { experimental: true, projection, ...(campaignLobby ? {campaignLobby:true} : {}), ...((playerRoute || newGame || privateCombat) ? {newGameQuests: combatParties ? ["e49e7:Skyrim.esm","2e11b:Skyrim.esm"] : "all-supported"} : {}), dialogueTimingFile: timingFile, areas: inn ? [inn.area] : [{ id: "fixture", worldOrCell: cell, center: start, radius: widerJail ? 512 : (playerRoute || privateCombat) ? 16 : phaseFixture || group ? 2 : dialogue ? 128 : 512, encounterLevel: 5 }, ...mineAreas] }
};
if (cartMotion) {
  const position = [22400,-93900,13905];
  settings.startPoints = [{pos:position,worldOrCell:"0x3c",angleZ:0}];
  settings.boyhouseInstances[seatStages ? "helgenWagonSeats" : "helgenCartMotionTest"] = true;
  settings.boyhouseInstances.areas = [{id:seatStages ? "helgen" : "helgen_cart_test",worldOrCell:60,center:position,radius:24000,encounterLevel:1}];
}
if (rehearsal || onboarding || nativeHelgen) {
  const position = [22400,-93900,13905];
  settings.maxPlayers = nativeOverflow ? 32 : Math.min(32,wagonCount+1);
  if (rehearsal) settings.databaseName = path.join(state,"helgen-wagon-rehearsal.sqlite3");
  settings.startPoints = [{pos:position,worldOrCell:"0x3c",angleZ:0}];
  Object.assign(settings.boyhouseInstances,{campaignLobby:true,helgenWagonSeats:true,
    ...(rehearsal ? {helgenWagonRehearsal:true} : {helgenWagonOnboarding:true,helgenWagonRoutePlaytest:!nativeHelgen,...(nativeHelgen&&!nativeOverflow?{nativeHelgenNamingRendezvous:true}:{}),...(nativeOverflow?{nativeHelgenOverflow:true}:{})}),
    areas:[{id:"helgen",worldOrCell:60,center:position,radius:24000,encounterLevel:1}]});
}
const wagonFile = path.join(state, "helgen-wagon.json");
if (helgenWagon || cartMotion) {
  const generated = spawnSync("python3", [path.join(__dirname, "helgen_wagon.py"), "/game-data", "--output", wagonFile],
    {stdio:"inherit", timeout:90000});
  if (generated.error) throw generated.error;
  if (generated.status !== 0) throw Error("Unable to verify the original Helgen wagon route");
}
if (helgenWagon) {
  const fixture = spawnSync("python3", [path.join(__dirname, "helgen_visibility_fixture.py"), path.join(state, "data")], {stdio:"inherit"});
  if (fixture.error) throw fixture.error;
  if (fixture.status !== 0) throw Error("Unable to generate the isolated wagon visibility probe");
  settings.loadOrder.push("BoyhouseWagonVisibilityProbe.esp");
  settings.archives = ["/game-data/Skyrim - Misc.bsa"];
  const start = JSON.parse(fs.readFileSync(wagonFile, "utf8")).wagons[0].horse;
  settings.startPoints = [{pos:start.position, worldOrCell:"0x" + start.world.toString(16), angleZ:0}];
  settings.boyhouseInstances.areas = [{id:"fixture", worldOrCell:start.world, center:start.position, radius:1, encounterLevel:1}];
}
function run(mode) {
  if (changed) {
    settings.boyhouseInstances.areas = mode === "seed" ? rooms.map(room => ({
      id: room.id, worldOrCell: room.cell, center: room.itemPos, radius: 2, encounterLevel: 1
    })) : [];
    settings.boyhouseInstances.changedInteriors = mode !== "seed";
  }
  fs.writeFileSync(path.join(state, "server-settings.json"), JSON.stringify(settings));
  const result = spawnSync(process.execPath, ["--experimental-strip-types", path.join(state, "dist_back/skymp5-server.js")], {
    cwd: state, stdio: "inherit", timeout: nativeOverflow ? 120000 : onboarding ? 270000 : redbellyWalk ? 900000 : redbelly || combatParties ? 240000 : timingFile || group || doors || changed || privateCombat || playerRoute || rehearsal ? 120000 : community ? 90000 : 25000,
    env: { ...process.env, BOYHOUSE_NATIVE_HELGEN:nativeHelgen?mode:"", BOYHOUSE_HELGEN_CART_MOTION: cartMotion ? wagonFile : "", BOYHOUSE_HELGEN_SEAT_STAGES: seatStages ? "1" : "", BOYHOUSE_HELGEN_WAGON: helgenWagon ? wagonFile : "", BOYHOUSE_CAMPAIGN_LOBBY: campaignLobby || onboarding ? "1" : "", BOYHOUSE_CHANGED_INTERIORS: changed ? mode : "", BOYHOUSE_AUTOMATIC_DOORS: doors ? "1" : "0", BOYHOUSE_DIALOGUE_TIMINGS: timingFile ?? "",
      BOYHOUSE_FIRST_JOIN_TEST: onboarding ? mode : "",
      BOYHOUSE_BODY_PHASES: bodyPhases ? "1" : "0",
      BOYHOUSE_WAGON_REHEARSAL_SMOKE: rehearsal ? "1" : "", BOYHOUSE_WAGON_PARTY: String(wagonCount),
      BOYHOUSE_COMMUNITY_NEW_GAME: newGame ? "1" : "0",
      BOYHOUSE_REDBELLY_WALK: redbellyWalk ? walkingRoutes : "",
      BOYHOUSE_REDBELLY_DOOR: redbellyDoor ? "1" : "",
      BOYHOUSE_REDBELLY: redbelly ? "1" : "",
      BOYHOUSE_REDBELLY_PARTIES: String(combatParties),
      BOYHOUSE_PRIVATE_COMBAT: privateCombat ? "1" : "",
      BOYHOUSE_PLAYER_DIALOGUE: playerRoute?.key ?? "",
      BOYHOUSE_WIDE_RIFTEN: widerJail ? "1" : "0",
      BOYHOUSE_SHARED_LOD: sharedLod ? "1" : "0",
      BOYHOUSE_STORY_PHASES: storyPhases ? "1" : "0",
      BOYHOUSE_STORY_PARTIES: storyParties ? "1" : "0",
      BOYHOUSE_PROTOCOL_SCENE_PHASES: phases ? "1" : "0", BOYHOUSE_CONCURRENT_PARTIES: concurrentParties ? "1" : "0",
      BOYHOUSE_PROTOCOL_DIALOGUE: dialogue ? "1" : "0", BOYHOUSE_PROTOCOL_COMMUNITY: community ? "1" : "0" },
  });
  if (result.error) console.error(result.error);
  if (result.status !== 0) process.exit(1);
  if (redbelly) {
    const restored = spawnSync(process.execPath, [path.join(__dirname, "redbelly-death-smoke.cjs"), state],
      {cwd: state, stdio: "inherit", timeout: 30000});
    if (restored.error) console.error(restored.error);
    if (restored.status !== 0) process.exit(1);
  }
}
for (const mode of nativeOverflow ? ["overflow"] : nativeHelgen ? ["escape","return","mixed"] : changed ? ["seed", "doors", "restore"] : onboarding && wagonGroup ? ["convoy"] : onboarding ? ["cancel","interrupt","first","return","mixed"] : [""]) run(mode);
