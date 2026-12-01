"use strict";

const {helgenCartOriginals} = require("./helgenCartMotion");
const {HelgenRehearsalCarts} = require("./helgenRehearsalCarts");
const {prepareProcession,place,refs:processionRefs} = require("./helgenProcession");
const {createProcessionRoute,landingAt} = require("./helgenProcessionRoute");
const {legacyStarter,legacyOutfit} = require("./nativeHelgenLoot.json");
const starterEquipment = new Set([...legacyOutfit,0x13790]); // Stock iron armor and IronWarAxe.
const terminal = createProcessionRoute(9).frame(Number.MAX_SAFE_INTEGER).poses;
const finalLanding = (cart,slot) => landingAt(terminal[cart],slot);

const arrival = "private.boyhouse.helgenWagonArrival";
const staging = "private.boyhouse.helgenWagonPlacements";
const road = {cellOrWorldDesc:"3c:Skyrim.esm",pos:[22400,-93900,13905],rot:[0,0,0]};
const dynamic = id => Number.isInteger(id) && id >= 0xff000000 && id <= 0xffffffff;
const phaseKey = owner => "campaign:"+owner+":helgen";

function cleanJournal(journal) {
  return !journal || (journal.revision===0 && journal.quests && !Object.keys(journal.quests).length &&
    Object.keys(journal).every(k=>["revision","quests","schemaVersion","story","rewardContext"].includes(k)) &&
    !(journal.rewardContext?.roll>0 || journal.story?.pending || journal.story?.schedule?.revision>0));
}

function stockPlaceholder(inventory,equipment) {
  const entries=inventory?.entries;
  if (!Array.isArray(entries)) return false;
  const seen=new Set();
  for (const e of entries) {
    if (!e || !Number.isInteger(e.baseId) || seen.has(e.baseId) || e.count!==legacyStarter[e.baseId] ||
        !Object.hasOwn(legacyStarter,e.baseId) || Object.keys(e).some(k=>k!=="baseId" && k!=="count")) return false;
    seen.add(e.baseId);
  }
  if (entries.length && entries.length!==Object.keys(legacyStarter).length) return false;
  if (!equipment) return true;
  if (["leftSpell","rightSpell","voiceSpell","instantSpell"].some(k=>equipment[k])) return false;
  const equipped=equipment.inv?.entries;
  return Array.isArray(equipped) && equipped.every(e=>starterEquipment.has(e.baseId) && seen.has(e.baseId) &&
    e.count===1 && e.worn===true && !e.wornLeft && Object.keys(e).every(k=>["baseId","count","worn","wornLeft"].includes(k)));
}

// The onboarding state is independent of MQ101. Its only durable writes are
// character arrival, physical placement, and a recovery record for the owner's
// temporarily staged private copies. No quest adapter or stage is changed.
class HelgenWagonOnboarding {
  constructor(server, authority, carts, now = () => performance.now(), startPoints = []) {
    this.server = server;
    this.authority = authority;
    this.carts = carts;
    this.now = now;
    this.startPoints = startPoints;
    this.groups = new Map();
    this.overflow = new HelgenRehearsalCarts(server,now);
  }

  pending(profile) {
    const actor = this.server.getActorsByProfileId(profile)[0];
    if (!actor) return true;
    const state = this.server.get(actor,arrival);
    return state ? state.status === "pending" : this.unfinishedLegacy(actor);
  }

  eligibleNative(profile) {
    const server=this.server,actor=server.getActorsByProfileId(profile)[0];
    if (!actor) return true;
    const state=server.get(actor,arrival);
    if ((state && state.status!=="pending") || server.get(actor,"private.boyhouse.nativeHelgenImport") ||
        server.get(actor,"isDead")) return false;
    if (server.get(actor,"appearance")!==null || server.get(actor,"worldInstance")!=="" ||
        server.get(actor,staging) || server.get(actor,"private.boyhouse.referenceAllocations") ||
        !cleanJournal(server.get(actor,"private.boyhouse.questJournal"))) return false;
    const loc=server.get(actor,"locationalData");
    const percentages=server.get(actor,"percentages");
    if (!percentages || ["health","stamina","magicka"].some(k=>percentages[k]!==1)) return false;
    const atStart=this.startPoints.some(p=>loc.cellOrWorldDesc===server.getDescFromId(Number(p.worldOrCell)) &&
      Math.hypot(...p.pos.map((v,i)=>v-loc.pos[i]))<=16);
    const atWagon=state?.status==="pending" && loc.cellOrWorldDesc===road.cellOrWorldDesc &&
      Math.hypot(...road.pos.map((v,i)=>v-loc.pos[i]))<=16;
    return (atStart || atWagon) && stockPlaceholder(server.get(actor,"inventory"),server.get(actor,"equipment"));
  }
  markGateCast(baseline) {
    const actor = baseline.actor, state = this.server.get(actor,arrival);
    if (!state) return;
    const phase = this.server.get(actor,"worldInstance");
    if (phase) {
      const group = this.groups.get(state.owner);
      if (!group?.rig || phase !== phaseKey(group.owner) ||
          !group.members.some(member => member.actor === actor)) return;
    } else {
      if (!["arrived","complete"].includes(state.status)) return;
      // Once the player's MQ101 has its own history its quest presentation
      // takes precedence over the onboarding-only gate cast.
      if (this.server.get(actor,"private.boyhouse.questJournal")?.quests?.["3372b:Skyrim.esm"]) return;
    }
    const self = baseline.messages[1];
    if (self?.t !== 33 || self.isMe !== true || self.refrId !== actor || !Array.isArray(self.customPropsJsonDumps))
      throw Error("Missing the Helgen arrival player's baseline");
    self.customPropsJsonDumps.push({propName:"helgenSharedGateCast",propValueJsonDump:"true"});
  }

  unfinishedLegacy(actor) {
    const server = this.server;
    // MpActor::ApplyChangeForm reopens character creation for a restored
    // character with no appearance. A few units of settling on spawn is normal.
    if (server.get(actor,"appearance") !== null || server.get(actor,"worldInstance") !== "" ||
        server.get(actor,"private.boyhouse.referenceAllocations") || !this.startPoints.length) return false;
    const journal = server.get(actor,"private.boyhouse.questJournal");
    if (!cleanJournal(journal)) return false;
    const loc = server.get(actor,"locationalData");
    return this.startPoints.some(start => loc.cellOrWorldDesc === server.getDescFromId(Number(start.worldOrCell)) &&
      Math.hypot(...start.pos.map((v,i) => v-loc.pos[i])) <= 16);
  }

  launch(actors) {
    if (!actors.length) return;
    const owner = actors[0];
    if (actors.length > 32 || new Set(actors).size !== actors.length || this.groups.has(owner))
      throw Error("Invalid wagon arrival party");
    const members = actors.map(actor => {
      const user = this.server.getUserByActor(actor);
      if (!this.server.isConnected(user) || this.server.getUserActor(user) !== actor ||
          this.server.get(actor,arrival)?.status !== "pending" || (actor !== owner && !this.authority.sameParty(actor,owner)))
        throw Error("The wagon arrival party changed");
      return {actor,user,guid:this.server.getUserGuid(user)};
    });
    this.groups.set(owner,{owner,members,roster:{leader:owner,members:[...actors]},
      phase:"creation",entered:0});
  }

  checkpoint(owner,copies,originals) {
    const server = this.server;
    if (server.get(owner,staging)) throw Error("The previous wagon staging still needs restoration");
    const refs = copies.map((copy,i) => ({copy,original:originals[i].original,
      disabled:server.get(copy,"isDisabled"),location:server.get(copy,"locationalData")}));
    server.set(owner,staging,{version:4,refs});
  }

  restore(owner) {
    const server = this.server, record = server.get(owner,staging);
    if (!record) return;
    // Legacy parked rides saved a variable prefix of two carts and up to three
    // prisoners. The new record also covers horses, drivers and remaining cast.
    const moving = [2,3,4].includes(record.version);
    const refs = moving ? record.refs : record;
    // Recover only the private references checkpointed by that release.
    const originals = moving ? processionRefs.filter(r => (r.since ?? 2) <= record.version).map(r => r.original) : helgenCartOriginals;
    if (!Array.isArray(refs) || refs.length < 2 || refs.length > originals.length ||
        (moving && refs.length !== originals.length)) throw Error("Invalid wagon placement recovery record");
    for (const [i,ref] of refs.entries()) {
      const binding = server.get(ref.copy,"private.indexed.boyhouse.campaignReference");
      if (!dynamic(ref.copy) || ref.original !== originals[i] ||
          server.get(ref.copy,"worldInstance") !== phaseKey(owner) ||
          binding?.owner !== server.getDescFromId(owner) || binding.original !== server.getDescFromId(ref.original))
        throw Error("The wagon recovery record no longer identifies its original private reference");
    }
    for (const [i,ref] of refs.entries()) {
      if (moving ? !processionRefs[i].disabled : i >= 2) place(server,ref.copy,ref.location,i < 2);
      server.set(ref.copy,"isDisabled",ref.disabled);
    }
    server.set(owner,staging,null);
  }

  recoverActor(actor) {
    const server = this.server;
    const state = server.get(actor,arrival);
    if (!dynamic(state?.owner) || !["pending","arrived"].includes(state.status)) return;
    const phase = server.get(actor,"worldInstance");
    if (phase && phase !== phaseKey(state.owner))
      throw Error("Wagon recovery cannot replace another campaign visit");
    const landed = state.status === "arrived" && Number.isInteger(state.cart) && state.cart >= 0 && state.cart <= 8 &&
      Number.isInteger(state.slot) && state.slot >= 0 && state.slot <= 3;
    server.set(actor,"locationalData",landed ? finalLanding(state.cart,state.slot) : road);
    if (phase) this.authority.transition(actor,null);
    server.set(actor,arrival,{status:state.status === "arrived" ? "complete" : "pending"});
  }

  beforeSpawn(actor,user) {
    const assigned = this.server.getUserByActor(actor);
    if (assigned !== user && this.server.isConnected(assigned)) return;
    if (!this.server.get(actor,arrival) && this.unfinishedLegacy(actor))
      this.server.set(actor,arrival,{status:"pending",owner:actor});
    this.restore(actor);
    this.recoverActor(actor);
  }

  finish(group) {
    group.handle?.cancel();
    // Move guests out before the host can invalidate their private visit.
    for (const {actor} of [...group.members].reverse()) this.recoverActor(actor);
    this.server.setHelgenProcessionRoster(group.owner,[]);
    this.overflow.retire(group.owner);
    this.restore(group.owner);
    this.groups.delete(group.owner);
  }

  disconnect(actor) {
    const group = [...this.groups.values()].find(g => g.members.some(m => m.actor === actor));
    if (group) {
      group.phase = "cleanup";
      this.finish(group);
    }
  }

  advance(group) {
    const {server,authority} = this, {owner,members} = group, now = this.now();
    if (group.phase === "cleanup") return this.finish(group);
    if (!members.every(m => server.isConnected(m.user) && server.getUserGuid(m.user) === m.guid &&
        server.getUserActor(m.user) === m.actor && (m.actor === owner || authority.sameParty(m.actor,owner))))
      throw Error("The wagon arrival party changed");
    if (group.phase === "creation") {
      if (this.overflow.live.has(owner) || members.some(m => server.getGameplayBlocked(m.user) || !server.get(m.actor,"appearance"))) return;
      for (const {actor} of members) server.set(actor,arrival,{status:"pending",owner});
      group.rig = prepareProcession(group,server,this.overflow,(copies,refs) => this.checkpoint(owner,copies,refs));
      group.phase = "entering";
      group.deadline = now+90000;
    }
    if (group.phase === "entering") {
      if (now >= group.deadline) throw Error("Wagon arrival projection timed out");
      if (members.some(m => server.getGameplayBlocked(m.user))) return;
      if (group.entered < members.length) {
        const end = group.entered === 0 ? 1 : members.length;
        while (group.entered < end) authority.enter(members[group.entered++].actor,owner,"helgen");
        return;
      }
      group.phase = "boarding";
      group.deadline = now+60000;
      group.handle = this.carts.begin(owner);
      return;
    }
    if (group.phase === "dismount") {
      if (now >= group.deadline) this.finish(group);
      return;
    }
    if (!this.carts.active(owner)) throw Error("The wagon arrival renderer stopped");
    if (group.phase === "boarding") {
      if (!this.carts.hasSample(owner)) {
        if (now >= group.deadline) throw Error("Wagon arrival boarding timed out");
        return;
      }
      group.phase = "seated";
      group.deadline = now+group.rig.route.durationMs+15000;
    }
    if (group.phase === "seated") {
      if (!this.carts.atDestination(owner)) {
        if (now >= group.deadline) throw Error("Carriage did not reach its destination");
        return;
      }
      group.phase = "halted";
      group.deadline = now+8000;
      return;
    }
    if (now < group.deadline) return;
    group.phase = "dismount";
    if (!group.handle.arrive()) throw Error("Wagon arrival did not dismount");
    for (const {actor,cart,slot} of group.rig.seats) server.set(actor,arrival,{status:"arrived",owner,cart,slot});
    group.deadline = now+7000;
  }

  poll() {
    this.overflow.collect();
    for (const group of this.groups.values()) {
      try { this.advance(group); }
      catch (error) {
        group.phase = "cleanup";
        console.error("Wagon arrival interrupted",group.owner,error);
        try { this.finish(group); }
        catch (cleanupError) { console.error("Wagon arrival recovery pending",group.owner,cleanupError); }
      }
    }
  }
}

module.exports = {HelgenWagonOnboarding,arrival,road};
