"use strict";

const copyId = id => Number.isInteger(id) && id >= 0xff000000 && id <= 0xffffffff;
const degrees = value => ((value % 360) + 360) % 360;
const originalId = id => Number.isInteger(id) && id > 0 && id < 0xff000000;

class ScenePhaseDelivery {
  constructor(projection, adapter, sceneId, runId, plan) {
    if (!Number.isSafeInteger(runId) || runId < 1 || plan.version !== 2)
      throw Error("Invalid choreography run");
    this.projection = projection;
    this.adapter = adapter;
    this.sceneId = sceneId;
    this.runId = runId;
    this.recipients = new Map();
    this.current = new Map();
    this.stopped = new WeakSet();
    this.version = 2;
    // Reject an unpresentable action anywhere in the run before sending its first cue.
    for (const line of plan.lines) {
      if (!Array.isArray(line.looks) || line.looks.length > 64)
        throw Error("Invalid listener choreography");
      const sources = new Set();
      for (const look of line.looks) {
        if (typeof look.faceTarget !== "boolean" || !originalId(look.actorFormId) || !originalId(look.targetFormId) ||
            !copyId(look.actorCopyId) || !copyId(look.targetCopyId) || look.actorCopyId === look.targetCopyId ||
            sources.has(look.actorCopyId)) throw Error("Unsupported listener choreography");
        sources.add(look.actorCopyId);
        if (look.faceTarget) this.version = 3;
      }
    }
  }

  compatible(release) {
    return release.scenePhaseVersion === 2 && (this.version === 2 || release.sceneFacingVersion === 1);
  }

  sample(line) {
    return line.looks.filter(look => look.faceTarget).map(look => {
      const actor = look.actorCopyId, target = look.targetCopyId;
      const from = this.adapter.position(actor), to = this.adapter.position(target);
      const dx = to[0] - from[0], dy = to[1] - from[1];
      const ordinary = this.adapter.yaw(actor);
      if (![dx, dy, ordinary].every(Number.isFinite) || (dx === 0 && dy === 0))
        throw Error("Scene body direction is undefined");
      return { actor, target, yaw: degrees(Math.atan2(dx, dy) * 180 / Math.PI), ordinaryYaw: degrees(ordinary) };
    });
  }

  prepare(line) {
    this.line = line;
    this.pairs = [[line.speakerFormId, line.speakerCopyId]];
    for (const look of line.looks)
      this.pairs.push([look.actorFormId, look.actorCopyId], [look.targetFormId, look.targetCopyId]);
    this.participants = new Set(this.pairs.map(([, copy]) => copy));
    this.current.clear();
    this.headings = this.sample(line);
  }

  eligible(actor, view) {
    if (!this.compatible(view.release)) return false;
    const refs = new Map(view.manifest.references.map(ref => [ref.original, ref]));
    return this.pairs.every(([original, copy]) => {
      const ref = refs.get(original);
      return ref?.kind === "actor" && ref.copy === copy && !ref.disabled && !ref.deleted;
    }) && this.adapter.inSameSceneCell(actor, this.participants);
  }

  refresh(viewFor, owner, assertCurrent) {
    if (!this.headings?.length) return;
    const headings = this.sample(this.line);
    const changed = headings.some((h, i) => {
      const previous = this.headings[i];
      const delta = Math.abs(h.yaw - previous.yaw);
      return Math.min(delta, 360 - delta) >= 0.25 || h.ordinaryYaw !== previous.ordinaryYaw;
    });
    if (changed) assertCurrent();
    for (const [user, previous] of this.current) {
      const view = viewFor(previous.actor);
      if (view?.release !== previous.release || !this.eligible(previous.actor, view)) {
        if (previous.actor === owner) throw Error("Owner lost scene body participants");
        if (this.projection.isReleased(user, previous.release))
          this.projection.sendScenePhase(user, previous.release, this.stopPacket(), this.version);
        this.current.delete(user);
        this.recipients.delete(user);
        this.stopped.add(previous.release);
      } else if (changed) {
        this.projection.sendScenePhase(user, view.release, {op:"facing", sceneId:this.sceneId,
          runId:this.runId, phaseIndex:this.line.phase, headings}, this.version);
      }
    }
    if (changed) this.headings = headings;
  }

  stopPacket() {
    return {op:"stop", sceneId:this.sceneId, runId:this.runId};
  }

  send(user, actor, view, line, slotMs) {
    if (!Number.isSafeInteger(slotMs) || slotMs < 1 || slotMs > 0x7fffffff)
      throw Error("Invalid scene phase duration");
    if (this.stopped.has(view.release) || !this.eligible(actor, view)) return false;
    const headings = new Map(this.headings.map(h => [h.actor, h]));
    const looks = line.looks.map(look => look.faceTarget
      ? {...headings.get(look.actorCopyId), faceTarget:true}
      : {actor:look.actorCopyId, target:look.targetCopyId, faceTarget:false});
    this.current.set(user, {actor, release:view.release});
    this.recipients.set(user, view.release);
    this.projection.sendScenePhase(user, view.release, { op: "phase", sceneId: this.sceneId,
      runId: this.runId, phaseIndex: line.phase, actionIndex: line.index, speaker: line.speakerCopyId,
      topicId: line.topicId, slotMs, looks }, this.version);
    return true;
  }

  stop() {
    let error;
    for (const [user, release] of this.recipients) {
      try {
        if (this.projection.isReleased(user, release))
          this.projection.sendScenePhase(user, release, this.stopPacket(), this.version);
      } catch (failure) { error ??= failure; }
    }
    this.recipients.clear();
    this.current.clear();
    if (error) throw error;
  }
}

module.exports = { ScenePhaseDelivery };
