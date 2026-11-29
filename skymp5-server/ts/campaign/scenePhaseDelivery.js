"use strict";

const copyId = id => Number.isInteger(id) && id >= 0xff000000 && id <= 0xffffffff;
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
    // Reject an unpresentable action anywhere in the run before sending its first cue.
    for (const line of plan.lines) {
      if (!Array.isArray(line.looks) || line.looks.length > 64)
        throw Error("Invalid listener choreography");
      const sources = new Set();
      for (const look of line.looks) {
        if (look.faceTarget !== false || !originalId(look.actorFormId) || !originalId(look.targetFormId) ||
            !copyId(look.actorCopyId) || !copyId(look.targetCopyId) || look.actorCopyId === look.targetCopyId ||
            sources.has(look.actorCopyId)) throw Error("Unsupported listener choreography");
        sources.add(look.actorCopyId);
      }
    }
  }

  send(user, actor, view, line, slotMs) {
    if (!Number.isSafeInteger(slotMs) || slotMs < 1 || slotMs > 0x7fffffff)
      throw Error("Invalid scene phase duration");
    if (view.release.scenePhaseVersion !== 2) return false;
    const refs = new Map(view.manifest.references.map(ref => [ref.original, ref]));
    const participants = new Set([line.speakerCopyId]);
    const looks = [];
    for (const look of line.looks) {
      for (const [original, copy] of [[look.actorFormId, look.actorCopyId], [look.targetFormId, look.targetCopyId]]) {
        const ref = refs.get(original);
        if (ref?.kind !== "actor" || ref.copy !== copy || ref.disabled || ref.deleted) return false;
        participants.add(copy);
      }
      looks.push({actor: look.actorCopyId, target: look.targetCopyId, faceTarget: false});
    }
    if (!this.adapter.inSameSceneCell(actor, participants)) return false;
    this.recipients.set(user, view.release);
    this.projection.sendScenePhase(user, view.release, { op: "phase", sceneId: this.sceneId,
      runId: this.runId, phaseIndex: line.phase, actionIndex: line.index, speaker: line.speakerCopyId,
      topicId: line.topicId, slotMs, looks });
    return true;
  }

  stop() {
    let error;
    for (const [user, release] of this.recipients) {
      try {
        if (this.projection.isReleased(user, release))
          this.projection.sendScenePhase(user, release, { op: "stop", sceneId: this.sceneId, runId: this.runId });
      } catch (failure) { error ??= failure; }
    }
    this.recipients.clear();
    if (error) throw error;
  }
}

module.exports = { ScenePhaseDelivery };
