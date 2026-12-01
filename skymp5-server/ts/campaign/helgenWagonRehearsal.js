"use strict";

const path = require("node:path");
const {lstatSync} = require("node:fs");
const {helgenCartOriginals, helgenOpeningOriginals, partyRiders} = require("./helgenCartMotion");
const {HelgenRehearsalCarts,sites} = require("./helgenRehearsalCarts");
const quest = 0x3372b;
const rideMs = 40000, haltMs = 8000;

function prepareParkedWagons(group, server, overflow, checkpoint) {
  const {owner, members} = group;
  const instance = "campaign:" + owner + ":helgen";
  server.set(owner,"campaignReferences",{instanceArea:"helgen",references:helgenOpeningOriginals,encounterLevel:1});
  const allocations = server.get(owner,"private.boyhouse.referenceAllocations").copies;
  // Put the occupied private stand-ins in view at the near cart. Their
  // released presentation resumes at these same positions after dismount.
  const occupied = members.length === 1 ? 0 : Math.min(3,members.length);
  const copies = helgenCartOriginals.slice(0,2+occupied).map(original => {
    const copy = server.getIdFromDesc(allocations[server.getDescFromId(original)]);
    const binding = server.get(copy,"private.indexed.boyhouse.campaignReference");
    if (!Number.isInteger(copy) || copy < 0xff000000 || server.get(copy,"worldInstance") !== instance ||
        binding?.owner !== server.getDescFromId(owner) || binding.original !== server.getDescFromId(original) ||
        server.get(copy,"worldOrCellDesc") !== "3c:Skyrim.esm")
      throw Error("Expected a bound private wagon or prisoner in Tamriel");
    return copy;
  });
  checkpoint?.(copies);
  const cart = server.get(copies[0],"locationalData");
  const alongside = (wagon,side,along) => {
    const yaw = wagon.rot[2]*Math.PI/180;
    return [wagon.pos[0]+side*Math.cos(yaw)+along*Math.sin(yaw),
      wagon.pos[1]-side*Math.sin(yaw)+along*Math.cos(yaw),wagon.pos[2]+8];
  };
  for (const [i,copy] of copies.slice(2).entries()) {
    server.set(copy,"locationalData",{...cart,pos:alongside(cart,162,(i-1)*90),rot:[0,0,(cart.rot[2]+270)%360]});
  }
  for (const copy of copies) server.set(copy,"isDisabled",false);
  const extras = sites.slice(0,Math.max(0,Math.ceil((members.length-4)/4)));
  overflow.create(group,copies[0],extras);
  const rear = server.get(copies[1],"locationalData");
  for (const [i,member] of members.entries()) {
    const playerSeat = i === 0 && (members.length === 1 || members.length >= 4);
    const wagon = i >= 4 ? extras[Math.floor((i-4)/4)] : playerSeat ? rear : cart;
    server.set(member.actor,"locationalData",{...cart,pos:alongside(wagon,-135,(i%4-1)*65),rot:[0,0,(wagon.rot[2]+90)%360]});
  }
}


function validateRehearsalSettings(settings) {
  const config = settings.boyhouseInstances;
  const database = path.resolve("helgen-wagon-rehearsal.sqlite3");
  if (settings.databaseDriver !== "sqlite" || typeof settings.databaseName !== "string" ||
      path.resolve(settings.databaseName) !== database || config.campaignLobby !== true ||
      config.projection !== true || config.helgenWagonSeats !== true || config.experimental !== true ||
      !config.areas?.some(area => area.id === "helgen" && area.worldOrCell === 60))
    throw Error("The parked wagon rehearsal requires its dedicated SQLite file, private Helgen, lobby and projection");
  // An alias to an existing save must never be used as the fixture journal.
  const file = lstatSync(database, {throwIfNoEntry:false});
  if (file && (!file.isFile() || file.nlink !== 1)) throw Error("The rehearsal database must be its own regular file");
}

// This driver belongs exclusively to the disposable SQLite realm. Walking
// into Helgen, calling a wire action or entering someone else's phase cannot
// enroll a character: only a successful lobby party departure calls launch.
class HelgenWagonRehearsal {
  constructor(server, authority, carts, now = () => performance.now()) {
    this.server = server;
    this.authority = authority;
    this.carts = carts;
    this.now = now;
    this.groups = new Map();
    this.overflow = new HelgenRehearsalCarts(server,now);
  }

  validateSize(count) {
    if (!Number.isInteger(count) || count < 1 || count > 32)
      throw Error("The parked wagon rehearsal seats one to 32 players.");
  }

  launch(owner, actors) {
    this.validateSize(actors.length);
    const members = actors.map(actor => {
      const user = this.server.getUserByActor(actor);
      return {actor, user, guid:this.server.getUserGuid(user)};
    });
    this.groups.set(owner,{owner, members, phase:"creation", entered:0});
  }

  isArmed(owner) { return this.groups.get(owner)?.phase === "boarding"; }

  isSoloBoarding(owner) { return this.isArmed(owner) && this.groups.get(owner).members.length === 1; }

  closeJournal(owner) {
    const server = this.server;
    const phase = server.get(owner,"worldInstance");
    if (phase && phase !== "campaign:"+owner+":helgen") return;
    const enabled = server.get(owner,"private.boyhouse.questAdapters");
    if (!Array.isArray(enabled) || !enabled.includes(server.getDescFromId(quest))) return;
    try {
      if (server.get(owner,"questJournal")?.quests?.["3372b:Skyrim.esm"]?.running)
        server.set(owner,"questCommand",{quest,op:"stop"});
    } finally { server.set(owner,"private.boyhouse.questAdapters",[]); }
  }

  beforeSpawn(actor,user) {
    // A process can end between scene stages. Stop the disposable owner's
    // journal before native recovery publishes reference load events.
    const assigned = this.server.getUserByActor(actor);
    if (assigned !== user && this.server.isConnected(assigned)) return;
    this.closeJournal(actor);
    if (/^campaign:[0-9]+:helgen$/.test(this.server.get(actor,"worldInstance")))
      this.authority.transition(actor,null);
  }

  disconnect(actor) {
    for (const [owner,group] of this.groups) {
      if (!group.members.some(member => member.actor === actor)) continue;
      this.groups.delete(owner);
      this.overflow.retire(owner);
      this.closeJournal(owner);
    }
  }

  setStage(owner, index) {
    this.server.set(owner,"questCommand",{quest,op:"setStage",index});
    if (!this.server.hasPersonalCampaignStage(owner,quest,index))
      throw Error("The isolated MQ101 journal did not retain rehearsal stage " + index);
  }

  advance(group) {
    const {owner, members} = group, server = this.server;
    const riders = partyRiders(owner,this.authority.snapshot(owner));
    if (riders.length !== members.length ||
        !members.every(m => riders.includes(m.actor) && server.isConnected(m.user) &&
          server.getUserGuid(m.user) === m.guid && server.getUserActor(m.user) === m.actor))
      throw Error("The original party or its connection changed");
    if (group.phase === "creation") {
      if (this.overflow.live.has(owner)) return; // Previous dismount animation still owns its carts.
      if (!members.every(m => !server.getGameplayBlocked(m.user) && server.get(m.actor,"appearance"))) return;
      prepareParkedWagons(group,this.server,this.overflow);
      group.phase = "entering";
    }
    if (group.phase === "entering") {
      // Guests require their host's acknowledged private baseline first.
      if (members.some(m => server.getGameplayBlocked(m.user))) return;
      if (group.entered < members.length) {
        const end = group.entered === 0 ? 1 : members.length;
        while (group.entered < end) {
          this.authority.enter(members[group.entered].actor,owner,"helgen");
          ++group.entered;
        }
        return;
      }
      if (!members.every(m => this.authority.canObserveScene(m.actor,owner)))
        throw Error("The party lost its private wagon phase");
      server.set(owner,"private.boyhouse.questAdapters",[server.getDescFromId(quest)]);
      if (server.get(owner,"questJournal")?.quests?.["3372b:Skyrim.esm"])
        server.set(owner,"questCommand",{quest,op:"reset"});
      this.setStage(owner,10);
      this.setStage(owner,12);
      group.phase = "boarding";
      group.deadline = this.now()+60000;
      return;
    }
    const now = this.now();
    if (group.phase === "dismount") {
      if (!this.carts.active(owner)) {
        this.overflow.retire(owner);
        this.closeJournal(owner);
        this.groups.delete(owner);
        console.info("Parked wagon rehearsal finished for party", owner);
      }
      return;
    }
    if (group.phase === "boarding") {
      if (!this.carts.hasSample(owner)) {
        if (now >= group.deadline) throw Error("A renderer did not confirm boarding and sample the parked wagons");
        return;
      }
      group.deadline = now+rideMs;
      group.phase = "seated";
    }
    if (!this.carts.active(owner)) throw Error("The wagon renderer stopped before the rehearsal finished");
    if (now < group.deadline) return;
    if (group.phase === "seated") {
      this.setStage(owner,40);
      group.phase = "halted";
      group.deadline = now+haltMs;
      return;
    }
    this.setStage(owner,50);
    group.phase = "dismount";
  }

  poll() {
    this.overflow.collect();
    for (const [owner,group] of this.groups) {
      try { this.advance(group); }
      catch (error) {
        this.groups.delete(owner);
        this.overflow.retire(owner);
        if (group.phase !== "creation") {
          try { this.closeJournal(owner); }
          catch (stopError) { console.error("Unable to stop the rehearsal journal",owner,stopError); }
        }
        console.error("Parked wagon rehearsal ended", owner, group.phase, group.entered, error);
      }
    }
  }
}

module.exports = {HelgenWagonRehearsal,validateRehearsalSettings,prepareParkedWagons};
