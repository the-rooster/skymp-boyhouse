"use strict";

const { randomBytes } = require("node:crypto");
const originals = Object.freeze([0xb9df3, 0xbb970]);
const cartBase = 0x75c16;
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

  begin(owner) {
    const state = this.authority.snapshot(owner);
    if (state.leader !== owner || state.members.length < 2 || state.members.length > 32)
      throw Error("Cart test requires a party leader and at least one party guest");
    const instance = "campaign:" + owner + ":helgen_cart_test";
    const run = {id:randomBytes(16).toString("hex"), owner, viewers:[], copies:[],
      created:this.now(), lastTime:0, sequence:0, positions:[], stopped:false};
    for (const actor of state.members) {
      if (this.participants.has(actor) || !this.authority.canObserveScene(actor,owner))
        throw Error("Cart test requires all members in the private test area");
      const user = this.api.user(actor);
      const view = this.projection.releasedProjection(user);
      const m = view?.manifest;
      if (!m || m.actor !== actor || m.campaignOwner !== owner || m.instance !== instance ||
          !/^[a-f0-9]{32}$/.test(m.identity) || view.release.helgenCartVersion !== 1)
        throw Error("Each rider needs a released, compatible private test projection");
      const copies = originals.map(original => {
        const mapped = m.references.find(r => r.original === original);
        if (!mapped || mapped.kind !== "object" || mapped.baseId !== cartBase || mapped.disabled ||
            mapped.deleted || !Number.isInteger(mapped.copy) || mapped.copy < 0xff000000 || mapped.copy > 0xffffffff)
          throw Error("Missing enabled private prisoner carriage");
        return mapped.copy;
      });
      if (copies[0] === copies[1] || (run.viewers.length && (m.identity !== run.identity ||
          copies.some((copy,i) => copy !== run.copies[i]))))
        throw Error("Party carriage bindings differ");
      const memberCurrent = actor === owner ? () => true : this.authority.captureGuestPickup(actor,owner);
      if (!memberCurrent) throw Error("Guest party membership is not live");
      run.identity = m.identity;
      run.copies = copies;
      run.viewers.push({actor,user,release:view.release,memberCurrent,ready:false});
    }
    if (!run.viewers.some(v => v.actor === owner)) throw Error("Cart party has no owner");
    run.origin = run.copies.map(copy => this.api.position(copy));
    if (!run.origin.every(vector)) throw Error("Missing carriage placement");
    run.positions = run.origin;
    this.runs.set(run.id,run);
    for (const v of run.viewers) this.participants.set(v.actor,run);
    try {
      if (!this.current(run)) throw Error("Cart party or bindings changed during admission");
      for (const v of run.viewers) this.send(run,v,"begin",{owner,copies:run.copies});
    } catch (error) { this.stop(run); throw error; }
    return {cancel:() => this.stop(run)};
  }

  current(run) {
    if (run.stopped || this.now()-run.created > 5*60*1000) return false;
    return run.viewers.every(v => v.memberCurrent() && this.projection.isReleased(v.user,v.release) &&
      this.authority.canObserveScene(v.actor,run.owner)) &&
      run.copies.every((copy,i) => this.api.enabledPrivateCart(copy,run.owner,run.identity,originals[i]));
  }

  send(run,v,op,extra = {}) {
    if (op !== "stop" && (run.stopped || !this.projection.isReleased(v.user,v.release) ||
        !v.memberCurrent() || !this.authority.canObserveScene(v.actor,run.owner))) throw Error("Cart viewer changed");
    this.api.send(v.user,{customPacketType:channel,version:1,op,run:run.id,epoch:v.release.token,...extra});
  }

  stop(run) {
    if (run.stopped) return;
    run.stopped = true;
    this.runs.delete(run.id);
    for (const v of run.viewers) {
      this.participants.delete(v.actor);
      if (this.projection.isReleased(v.user,v.release)) {
        try { this.send(run,v,"stop"); } catch { /* The local watchdog also releases the run. */ }
      }
    }
  }

  packet(user,p) {
    const run = this.runs.get(p?.run);
    const v = run?.viewers.find(viewer => viewer.user === user);
    if (!v || p.version !== 1 || p.epoch !== v.release.token) return;
    try {
      if (!this.current(run)) { this.stop(run); return; }
      if (p.op === "failed") { this.stop(run); return; }
      if (p.op === "ready") {
        if (v.ready) return;
        v.ready = true;
        if (run.viewers.every(viewer => viewer.ready)) {
          run.lastTime = this.now();
          this.send(run,run.viewers.find(viewer => viewer.actor === run.owner),"drive");
        }
        return;
      }
      if (v.actor !== run.owner || !run.viewers.every(viewer => viewer.ready) || p.op !== "sample" ||
          !Number.isSafeInteger(p.sequence) || p.sequence <= run.sequence || !Array.isArray(p.poses) ||
          p.poses.length !== 2) return;
      const now = this.now(), delta = now - run.lastTime;
      if (delta < 80 || delta > 3000) return;
      if (!p.poses.every((pose,i) => Array.isArray(pose) && pose.length === 2 &&
          vector(pose[0]) && vector(pose[1]) && pose[1].every(n => Math.abs(n) <= 360) &&
          distance(pose[0],run.origin[i]) <= 24000 &&
          distance(pose[0],run.positions[i]) <= Math.min(delta,1000)*2 + 96)) return;
      run.sequence = p.sequence;
      run.lastTime = now;
      run.positions = p.poses.map(pose => pose[0].slice());
      this.send(run,v,"ack",{sequence:p.sequence});
      for (const guest of run.viewers) if (guest !== v)
        this.send(run,guest,"pose",{sequence:p.sequence,poses:p.poses});
    } catch { this.stop(run); }
  }

  poll() {
    for (const run of this.runs.values()) {
      try {
        if (!this.current(run) || (run.lastTime ? this.now()-run.lastTime > 3000 : this.now()-run.created > 10000))
          this.stop(run);
      } catch { this.stop(run); }
    }
  }
}
module.exports = {HelgenCartMotion, helgenCartOriginals:originals};
