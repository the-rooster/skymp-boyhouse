"use strict";

const tag = "private.indexed.boyhouse.parkedOverflowWagon";
const cartBase = 0x75c16;
const horseBase = 0xb9e1d, driverBase = 0x47cba;
const crewTag = "private.indexed.boyhouse.processionCrew";
// Tamriel NAVM ground samples. Each site accommodates the original cart's
// 178-by-551-unit footprint clear of adjacent carts and authored horses.
const sites = [
  [22577.93,-94051.85,13899.83,351.18], [22804.63,-94608.48,13909.34,341.18],
  [22616.25,-93404.89,13895.80,26.18], [22114.99,-94103.99,13914.84,331.18],
  [23298.96,-94756.94,13911.13,71.18], [23111.12,-95507.68,13854.86,351.18],
  [23439.80,-95712.60,13802.71,341.18],
].map(([x,y,z,yaw]) => ({pos:[x,y,z],rot:[0,0,yaw]}));
const isDynamic = id => Number.isInteger(id) && id >= 0xff000000 && id <= 0xffffffff;
const near = (left,right) => left.length === 3 && right.length === 3 &&
  left.every((v,i) => Number.isFinite(v) && Math.abs(v-right[i]) <= 0.05);

function asForm(server, id) { return {type:"form",desc:server.getDescFromId(id)}; }
function invoke(server, id, method, args = []) {
  return server.callPapyrusFunction("method","ObjectReference",method,asForm(server,id),args);
}

// Only the disposable fixture constructs these objects. Native PlaceAtMe
// inherits the source's private world *before* the new object enters the grid.
class HelgenRehearsalCarts {
  constructor(server,now) {
    this.server = server;
    this.now = now;
    this.live = new Map();
    this.nextRecovery = 0;
  }

  belongs(copy,owner,base = cartBase) {
    const server = this.server;
    return isDynamic(copy) && server.get(copy,"worldInstance") === "campaign:"+owner+":helgen" &&
      server.get(copy,"worldOrCellDesc") === "3c:Skyrim.esm" &&
      server.get(copy,"baseDesc") === server.getDescFromId(base) &&
      !server.get(copy,"private.indexed.boyhouse.campaignReference") &&
      server.get(copy,base === cartBase ? tag : crewTag) === true;
  }

  create(group,source,placements,horsePlacements) {
    const {server} = this;
    if (!placements.length) return;
    if (this.live.has(group.owner) || server.get(source,"worldInstance") !== "campaign:"+group.owner+":helgen" ||
        server.get(source,"baseDesc") !== server.getDescFromId(cartBase))
      throw Error("Invalid private cart source for the parked rehearsal");
    const reserved = {owner:group.owner,wagons:[],crew:[],teams:[],mobile:!!horsePlacements,releaseAt:Infinity};
    this.live.set(group.owner,reserved);
    const place = (base,loc) => {
      const placed = invoke(server,source,"PlaceAtMe",[{type:"espm",desc:server.getDescFromId(base)},1,false,true]);
      if (placed?.type !== "form") throw Error("The server failed to place the private carriage team");
      const copy = server.getIdFromDesc(placed.desc);
      if (!isDynamic(copy) || server.get(copy,"worldInstance") !== "campaign:"+group.owner+":helgen" ||
          server.get(copy,"baseDesc") !== server.getDescFromId(base) || !server.get(copy,"isDisabled"))
        throw Error("New carriage team member did not inherit its private phase");
      const list = base === cartBase ? reserved.wagons : reserved.crew;
      list.push({copy,base,...loc});
      server.set(copy,base === cartBase ? tag : crewTag,true);
      invoke(server,copy,"SetPosition",loc.pos);
      invoke(server,copy,"SetAngle",loc.rot);
      server.set(copy,"isDisabled",false);
      return copy;
    };
    try {
      for (const [i,loc] of placements.entries()) {
        place(cartBase,loc);
        if (horsePlacements)
          reserved.teams.push({horse:place(horseBase,horsePlacements[i]),driver:place(driverBase,loc)});
      }
      if (!this.current(group.owner,reserved.wagons.map(w => w.copy))) throw Error("The parked placements did not settle");
    } catch (error) {
      reserved.releaseAt = this.now();
      this.collect();
      throw error;
    }
  }

  ids(owner) { return this.live.get(owner)?.wagons.map(w => w.copy) ?? []; }

  current(owner,ids) {
    const reserved = this.live.get(owner);
    if (!reserved || reserved.releaseAt !== Infinity || reserved.wagons.length !== ids.length) return false;
    if (!reserved.crew.every(({copy,base}) => this.belongs(copy,owner,base) && !this.server.get(copy,"isDisabled"))) return false;
    return reserved.wagons.every(({copy,pos,rot},i) => {
      if (copy !== ids[i] || !this.belongs(copy,owner) || this.server.get(copy,"isDisabled")) return false;
      if (reserved.mobile) return true;
      const location = this.server.get(copy,"locationalData");
      return near(location.pos,pos) && near(location.rot,rot);
    });
  }

  retire(owner) {
    const reserved = this.live.get(owner);
    // Both clients may still own their seats during the five-second vanilla
    // dismount animation. Allow its watchdog and a subsequent engine update.
    if (reserved && reserved.releaseAt === Infinity) reserved.releaseAt = this.now()+7000;
  }

  remove(owner,copy,base = cartBase) {
    if (!this.belongs(copy,owner,base)) return;
    this.server.set(copy,"isDisabled",true);
    invoke(this.server,copy,"Delete");
    this.server.set(copy,base === cartBase ? tag : crewTag,null);
  }

  collect() {
    const now = this.now();
    for (const [owner,reserved] of this.live) {
      if (reserved.releaseAt > now) continue;
      for (const {copy,base} of [...reserved.crew,...reserved.wagons]) this.remove(owner,copy,base);
      this.live.delete(owner);
    }
    if (now < this.nextRecovery) return;
    this.nextRecovery = now+30000;
    // Storage can rehydrate a fixture after a process crash. Only explicitly
    // tagged, standalone wagons lacking any live reservation may be retired.
    const retained = new Set([...this.live.values()].flatMap(r => [...r.wagons,...r.crew].map(w => w.copy)));
    for (const key of [tag,crewTag]) {
      for (const copy of this.server.findFormsByPropertyValue(key,true)) {
        if (retained.has(copy) || !isDynamic(copy)) continue;
        const phase = /^campaign:(\d+):helgen$/.exec(this.server.get(copy,"worldInstance"));
        const base = key === tag ? cartBase : [horseBase,driverBase].find(
          id => this.server.get(copy,"baseDesc") === this.server.getDescFromId(id));
        if (base && phase && isDynamic(Number(phase[1]))) this.remove(Number(phase[1]),copy,base);
      }
    }
  }
}

module.exports = {HelgenRehearsalCarts,sites,invoke};
