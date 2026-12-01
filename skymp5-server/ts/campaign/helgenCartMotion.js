"use strict";

const { HELGEN_PROCESSION_VERSION } = require("./projectionFeed");
const { randomBytes } = require("node:crypto");
const {frameRows,landingAt} = require("./helgenProcession");
const carts = [
  {original:0xb9df3, baseId:0x75c16, kind:"object"},
  {original:0xbb970, baseId:0x75c16, kind:"object"},
];
// MQ101 stage 12 seats these three unnamed prisoners in the first cart. Alias
// 38 performs in the ride scene. Its seat and both drivers remain reserved.
const prisoners = [
  {original:0x654f0, baseId:0xcd6bd, marker:0xaa7b7, kind:"actor"}, // alias 42, seat B
  {original:0x654ef, baseId:0x1098a1, marker:0xaa7b6, kind:"actor"}, // alias 43, seat D
  {original:0x654ee, baseId:0xcd6bc, marker:0xaa7c0, kind:"actor"}, // alias 44, seat A
];
const seatReferences = Object.freeze([...carts, ...prisoners].map(ref => ref.original));
// The five-master MQ101 cast also includes two draught horses, two escorts,
// Ulfric, Ralof, Lokir, the execution-scene prisoner and both possible drivers.
// The two driver aliases draw from the same pool; only MQ101 assigns their roles.
const openingReferences = Object.freeze([
  ...seatReferences, 0xb9df2, 0xbb971, 0x654e1, 0xa9de7,
  0x1b131, 0x2bf9e, 0x654fb, 0x654ed, 0x654f5, 0x654f6,
]);
const dynamicId = id => Number.isInteger(id) && id >= 0xff000000 && id <= 0xffffffff;

function partyRiders(owner, state) {
  if (state.leader === null && state.members.length === 0) return [owner];
  return state.leader === owner ? state.members : [];
}

function seatsForParty(owner, state, convoy = false) {
  const members = partyRiders(owner,state);
  if (!members.includes(owner) || !members.every(dynamicId) || new Set(members).size !== members.length)
    throw Error("A carriage run requires the current party leader");
  if (members.length > (convoy ? 32 : prisoners.length + 1))
    throw Error(convoy ? "A rehearsal convoy seats at most 32 players" : "Helgen has seats for at most four players");
  const actors = [owner, ...members.filter(actor => actor !== owner)];
  if (convoy) return actors.map((actor,i) => ({
    actor, cart:i === 0 ? 1 : i < 4 ? 0 : 2+Math.floor((i-4)/4), slot:i%4,
  }));
  // Solo keeps PlayerRef's original seat. Put smaller groups in the same cart.
  // For four, reserve PlayerRef for the host and all three prisoner seats for guests.
  const first = actors.length === 1 || actors.length === prisoners.length + 1 ? 0 : 1;
  return actors.map((actor, index) => ({actor, slot:first + index}));
}

function privateBindings(manifest, required) {
  const copies = required.map(ref => {
    const matches = manifest.references.filter(entry => entry.original === ref.original);
    const mapped = matches[0];
    if (matches.length !== 1 || mapped.kind !== ref.kind || mapped.baseId !== ref.baseId ||
        Boolean(mapped.disabled) !== (ref.disabled === true) || mapped.deleted || !dynamicId(mapped.copy))
      throw Error("Missing enabled private carriage or prisoner");
    return mapped.copy;
  });
  if (new Set(copies).size !== copies.length) throw Error("Overlapping private wagon bindings");
  return copies;
}
const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const distance = (a,b) => Math.hypot(...a.map((n,i) => n - b[i]));
const channel = "boyhouse.helgenCart";

// A trusted disposable gamemode owns the run. Wire input can only report
// transient renderer poses; it never writes persistence, quest stages or transforms.
class HelgenCartMotion {
  constructor(projection, authority, api, now = () => performance.now()) {
    this.projection = projection;
    this.authority = authority;
    this.api = api;
    this.now = now;
    this.runs = new Map();
    this.participants = new Map();
  }

  active(owner) {
    return this.participants.get(owner)?.owner === owner;
  }

  hasSample(owner) {
    const run = this.participants.get(owner);
    return run?.owner === owner && (run.version === 4 ? run.viewers.every(v => v.seen > 0) : run.sequence > 0);
  }

  atDestination(owner) {
    const run = this.participants.get(owner);
    return run?.owner === owner && run.terminalSequence > 0 && run.viewers.every(v => v.seen >= run.terminalSequence);
  }

  begin(owner) {
    const boarding = this.api.onboarding?.(owner);
    if (boarding && boarding.phase !== "boarding") throw Error("The wagon arrival is not boarding");
    const state = boarding?.roster ?? this.authority.snapshot(owner);
    const rig = boarding?.rig;
    const convoy = state.members.length > 4 && (!!rig || this.api.parked?.(owner) === true);
    const seats = rig?.seats ?? seatsForParty(owner,state,convoy);
    if (!boarding && this.api.hasArrived(owner)) throw Error("The Helgen wagon has already arrived");
    const required = rig?.refs ?? [...carts, ...seats.filter(seat => seat.slot > 0 && (!convoy || seat.cart === 0))
      .map(seat => prisoners[seat.slot-1])];
    const area = this.api.area(owner);
    if (area !== "helgen_cart_test" && area !== "helgen") throw Error("Party is outside the Helgen carriage area");
    if (area === "helgen" && !boarding) {
      const stage = this.api.activeStage(owner);
      if (stage === null || stage < 12 || stage >= 39) throw Error("MQ101 is outside the wagon boarding stages");
    }
    const instance = "campaign:" + owner + ":" + area;
    const extras = convoy ? this.api.extraWagons(owner) : [];
    if (convoy && (area !== "helgen" || !Array.isArray(extras) || extras.length !== Math.ceil((seats.length-4)/4) ||
        !extras.every(dynamicId) || new Set(extras).size !== extras.length))
      throw Error("The parked rehearsal is missing its reserved overflow wagons");
    const run = {id:randomBytes(16).toString("hex"), version:rig ? 4 : convoy ? 3 : 2, rig, owner, seats, area, instance, boarding, required, extras:[...extras], viewers:[], bindings:[], halted:false,
      created:this.now(), lastTime:0, sequence:0, positions:[], stopped:false};
    for (const {actor} of seats) {
      if (this.participants.has(actor) || !this.authority.canObserveScene(actor,owner))
        throw Error("All riders must be in the same private Helgen instance");
      const user = this.api.user(actor);
      const view = this.projection.releasedProjection(user);
      const m = view?.manifest;
      if (!m || m.actor !== actor || m.campaignOwner !== owner || m.instance !== instance ||
          !/^[a-f0-9]{32}$/.test(m.identity) || view.release.helgenCartVersion !== 2 ||
          (rig ? view.release.helgenProcessionVersion !== HELGEN_PROCESSION_VERSION : convoy && view.release.helgenConvoyVersion !== 1))
        throw Error("Each rider needs a released, seat-compatible private projection");
      const bindings = privateBindings(m, required);
      if (rig && bindings.some((id,i) => id !== rig.bindings[i])) throw Error("Procession projection differs from its staged cast");
      if (convoy && extras.some(id => seats.some(s => s.actor === id) || m.references.some(r => r.copy === id)))
        throw Error("An overflow wagon cannot be a player or an original quest reference");
      if (bindings.some(copy => seats.some(seat => seat.actor === copy)) ||
          (run.viewers.length && (m.identity !== run.identity || bindings.some((copy,i) => copy !== run.bindings[i]))))
        throw Error("Party carriage or prisoner bindings differ");
      const memberCurrent = actor === owner ? () => true : this.authority.captureGuestPickup(actor,owner);
      if (!memberCurrent) throw Error("Guest party membership is not live");
      run.identity = m.identity;
      run.bindings = bindings;
      run.viewers.push({actor,user,release:view.release,memberCurrent,ready:false,seen:0});
    }
    const copies = [...run.bindings.slice(0,carts.length),...run.extras];
    run.origin = copies.map(copy => this.api.position(copy));
    if (!run.origin.every(vector)) throw Error("Missing carriage placement");
    if (convoy && !rig) {
      run.parkedPoses = copies.map((copy,i) => [run.origin[i],this.api.location(copy).rot]);
      if (!run.parkedPoses.every(pose => vector(pose[1]))) throw Error("Invalid parked carriage rotation");
    }
    run.positions = run.origin;
    this.runs.set(run.id,run);
    for (const v of run.viewers) this.participants.set(v.actor,run);
    try {
      if (!this.current(run)) throw Error("Cart party or bindings changed during admission");
      const plan = rig ? {teams:rig.teams,cast:rig.cast,...rig.route.frame(0)} : {};
      for (const v of run.viewers) this.send(run,v,"begin",{owner,copies,seats,...plan});
    } catch (error) { this.stop(run); throw error; }
    return {cancel:() => this.stop(run), arrive:() => this.arrive(run)};
  }

  current(run, refreshQuest = false) {
    const now = this.now();
    if (run.stopped || (run.area === "helgen_cart_test" && now-run.created > 5*60*1000)) return false;
    // The real quest can take as long as its actors need. Refresh its journal
    // on the server tick; incoming samples between ticks share this check.
    if (run.boarding && this.api.onboarding(run.owner) !== run.boarding) return false;
    if (run.area === "helgen" && !run.boarding && (refreshQuest || !run.nextQuestCheck || now >= run.nextQuestCheck)) {
      const stage = this.api.activeStage(run.owner);
      run.questCurrent = stage !== null && stage >= 12 && (stage <= 50 || this.api.hasArrived(run.owner));
      run.nextQuestCheck = now + 250;
    }
    if (run.area === "helgen" && !run.boarding && !run.questCurrent) return false;
    const currentSeats = run.rig?.seats ?? seatsForParty(run.owner, run.boarding?.roster ?? this.authority.snapshot(run.owner),run.version === 3);
    if (currentSeats.length !== run.seats.length ||
        currentSeats.some((seat,i) => seat.actor !== run.seats[i].actor || seat.slot !== run.seats[i].slot || seat.cart !== run.seats[i].cart))
      return false;
    if (run.extras.length && !this.api.currentExtraWagons(run.owner,run.extras)) return false;
    return run.viewers.every(v => v.memberCurrent() && this.projection.isReleased(v.user,v.release) &&
      this.authority.canObserveScene(v.actor,run.owner)) &&
      run.bindings.every((copy,i) => this.api.enabledPrivateReference(copy,run.owner,run.identity,run.required[i],run.instance));
  }

  send(run,v,op,extra = {}) {
    if (op !== "stop" && (run.stopped || !this.projection.isReleased(v.user,v.release) ||
        !v.memberCurrent() || !this.authority.canObserveScene(v.actor,run.owner))) throw Error("Cart viewer changed");
    this.api.send(v.user,{customPacketType:channel,version:run.version,op,run:run.id,epoch:v.release.token,...extra});
  }

  haltIfStopped(run) {
    if (run.area !== "helgen" || run.halted || !run.viewers.every(v => v.ready) ||
        !(run.boarding ? ["halted","dismount"].includes(run.boarding.phase) : this.api.hasHalted(run.owner))) return;
    run.halted = true;
    for (const viewer of run.viewers) this.send(run,viewer,"halt");
  }

  arrive(run) {
    if (!this.current(run,true) || !run.viewers.every(v => v.ready)) return false;
    if (run.area === "helgen") {
      // Stage 50 runs ExitCart on the original prisoner aliases. Return control
      // to that script; changing their authoritative positions would skip it.
      if (run.boarding ? run.boarding.phase !== "dismount" : !this.api.hasArrived(run.owner)) return false;
      this.haltIfStopped(run);
    } else {
      if (run.sequence === 0) return false;
      try { this.landTestPrisoners(run); }
      catch (error) { this.stop(run); throw error; }
    }
    if (run.rig && !this.atDestination(run.owner)) return false;
    this.stop(run,"arrived");
    return true;
  }

  landTestPrisoners(run) {
    // Only the trusted, disposable cart test simulates the end of the original
    // exit packages. Read every marker and check every copy before the first write.
    const moves = run.required.slice(carts.length).map((ref,i) => {
      const copy = run.bindings[carts.length+i];
      const before = this.api.location(copy);
      const after = this.api.markerLocation(ref.marker);
      if (![before,after].every(loc => loc?.cellOrWorldDesc === "3c:Skyrim.esm" && vector(loc.pos) && vector(loc.rot)))
        throw Error("Invalid private prisoner or Helgen arrival marker");
      return {ref,copy,before,after};
    });
    const edits = [];
    const isBound = move => this.api.enabledPrivateReference(move.copy,run.owner,run.identity,move.ref,run.instance);
    try {
      for (const move of moves) {
        if (!isBound(move)) throw Error("Private prisoner changed during arrival");
        edits.push(move);
        this.api.setLocation(move.copy,move.after);
      }
    } catch (failure) {
      const errors = [failure];
      for (const move of edits.reverse()) {
        try {
          if (!isBound(move)) throw Error("Private prisoner changed during arrival rollback");
          this.api.setLocation(move.copy,move.before);
        } catch (error) { errors.push(error); }
      }
      if (errors.length > 1) throw new AggregateError(errors,"Unable to restore disposable prisoner placement");
      throw failure;
    }
  }

  stop(run,reason = "cancelled") {
    if (run.stopped) return;
    run.stopped = true;
    this.runs.delete(run.id);
    for (const v of run.viewers) this.participants.delete(v.actor);
    const displaced = reason === "arrived" && run.rig ? run.rig.displaced.map(({actor,cart,slot}) => {
      const loc = landingAt(run.frame.poses[cart],slot);
      return {actor,pos:loc.pos,rot:loc.rot};
    }) : undefined;
    for (const v of run.viewers) {
      try {
        if (this.projection.isReleased(v.user,v.release)) this.send(run,v,"stop",{reason,...(displaced ? {displaced} : {})});
      } catch { /* The local watchdog also releases the run. */ }
    }
  }

  packet(user,p) {
    const run = this.runs.get(p?.run);
    const v = run?.viewers.find(viewer => viewer.user === user);
    if (!v || p.version !== run.version || p.epoch !== v.release.token) return;
    try {
      if (run.rig && p.op === "seen") {
        if (v.ready && Number.isSafeInteger(p.sequence) && p.sequence > v.seen && p.sequence <= run.sequence &&
            this.projection.isReleased(user,v.release) && v.memberCurrent()) {
          v.seen = p.sequence;
          v.lastSeenAt = this.now();
        }
        return;
      }
      if (!this.current(run)) { this.stop(run); return; }
      if (p.op === "failed") { this.stop(run); return; }
      if (p.op === "ready") {
        if (v.ready) return;
        v.ready = true;
        if (run.viewers.every(viewer => viewer.ready)) {
          if (run.area === "helgen" && !run.boarding && this.api.hasArrived(run.owner)) { this.stop(run); return; }
          run.lastTime = this.now();
          if (run.rig) {
            run.driving = true;
            run.startedAt = run.lastTime;
            for (const viewer of run.viewers) {
              viewer.lastSeenAt = run.lastTime;
              this.send(run,viewer,"drive",{moving:true});
            }
            this.advanceProcession(run);
            return;
          }
          this.send(run,run.viewers.find(viewer => viewer.actor === run.owner),"drive",
            this.api.parked?.(run.owner) ? {parked:true} : {});
          this.haltIfStopped(run);
        }
        return;
      }
      if (run.rig || v.actor !== run.owner || !run.viewers.every(viewer => viewer.ready) || p.op !== "sample" ||
          !Number.isSafeInteger(p.sequence) || p.sequence <= run.sequence || !Array.isArray(p.poses) ||
          p.poses.length !== run.origin.length) return;
      const now = this.now(), delta = now - run.lastTime;
      if (delta < 80 || delta > 3000) return;
      if (!p.poses.every((pose,i) => Array.isArray(pose) && pose.length === 2 &&
          vector(pose[0]) && vector(pose[1]) && pose[1].every(n => Math.abs(n) <= 360) &&
          distance(pose[0],run.origin[i]) <= (run.version === 3 ? 64 : 24000) &&
          distance(pose[0],run.positions[i]) <= Math.min(delta,1000)*2 + 96)) return;
      run.sequence = p.sequence;
      run.lastTime = now;
      // Parked convoy transforms come exclusively from the server placements.
      const poses = run.parkedPoses ?? p.poses;
      run.positions = poses.map(pose => pose[0].slice());
      this.send(run,v,"ack",{sequence:p.sequence});
      for (const guest of run.viewers) if (guest !== v)
        this.send(run,guest,"pose",{sequence:p.sequence,poses});
    } catch { this.stop(run); }
  }

  advanceProcession(run) {
    const now = this.now();
    if (!run.driving) {
      if (now-run.created > 60000) throw Error("Carriage team boarding timed out");
      return;
    }
    if (run.viewers.some(v => now-v.lastSeenAt > 10000))
      throw Error("A procession renderer stopped acknowledging frames");
    if (run.sequence && now-run.lastTime < 200) return;
    const elapsed = now-run.startedAt;
    const terminal = elapsed >= run.rig.route.durationMs;
    const frame = run.rig.route.frame(elapsed);
    this.api.move(run.owner,frameRows(run.rig,frame,terminal));
    run.frame = frame;
    run.lastTime = now;
    run.sequence++;
    if (terminal && !run.terminalSequence) run.terminalSequence = run.sequence;
    for (const viewer of run.viewers) this.send(run,viewer,"pose",{sequence:run.sequence,...frame});
    this.haltIfStopped(run);
  }

  poll() {
    for (const run of this.runs.values()) {
      try {
        if (!this.current(run,true)) this.stop(run);
        else if (run.rig) this.advanceProcession(run);
        else if (run.area === "helgen" && !run.boarding && this.api.hasArrived(run.owner)) {
          if (!this.arrive(run)) this.stop(run);
        } else if (run.lastTime ? this.now()-run.lastTime > 3000 : this.now()-run.created > 10000) this.stop(run);
        else this.haltIfStopped(run);
      } catch (error) {
        if (run.rig) console.error("Helgen procession interrupted",run.owner,error);
        this.stop(run);
      }
    }
  }
}
module.exports = {HelgenCartMotion, partyRiders, helgenSeatCapacity:prisoners.length + 1, helgenCartOriginals:seatReferences, helgenOpeningOriginals:openingReferences};
