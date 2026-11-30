"use strict";

class PendingInteriorChange extends Error {}

// Experimental control plane. Native worldInstance enforces replication and
// interaction boundaries; vanilla reference overlays are a separate milestone.
class PartyInstances {
  constructor(adapter, areas, now = () => Date.now()) {
    if (typeof adapter.prepareInstance !== "function") {
      throw new Error("Instance preparation is required");
    }
    this.adapter = adapter;
    this.now = now;
    this.areas = new Map();
    this.automaticCells = new Map();
    this.changedAreas = new Map();
    this.parties = new Map();
    this.membership = new Map();
    this.invites = new Map();
    this.visits = new Map();
    for (const area of areas) {
      if (!area || !/^[a-zA-Z0-9_-]{1,48}$/.test(area.id) || this.areas.has(area.id)) {
        throw new Error("Invalid or duplicate instance area");
      }
      if (!Number.isInteger(area.worldOrCell) || area.worldOrCell <= 0 ||
          area.worldOrCell >= 0xff000000 || !Array.isArray(area.center) ||
          area.center.length !== 3 || !area.center.every(Number.isFinite) ||
          !Number.isFinite(area.radius) || area.radius <= 0 || area.radius > 65536 ||
          area.center.slice(0, 2).some(n => Math.abs(n) + area.radius > 60000000) ||
          !Number.isInteger(area.encounterLevel) || area.encounterLevel < 1 || area.encounterLevel > 65535) {
        throw new Error("Invalid instance area boundary");
      }
      if (area.automaticInterior !== undefined) {
        const rule = area.automaticInterior;
        if (!rule || !Number.isInteger(rule.quest) || rule.quest <= 0 || rule.quest >= 0xff000000 ||
            !Number.isInteger(rule.stage) || rule.stage < 0 || rule.stage > 65535 ||
            this.automaticCells.has(area.worldOrCell) || !this.adapter.isInterior?.(area.worldOrCell) ||
            !this.adapter.isAuthoredStage?.(rule.quest, rule.stage) ||
            typeof this.adapter.hasPersonalStage !== "function") {
          throw Error("Automatic routing requires one original interior and authored quest stage");
        }
        this.automaticCells.set(area.worldOrCell, area.id);
      }
      this.areas.set(area.id, { ...area, center: [...area.center] });
    }
    for (const area of this.areas.values()) {
      const automatic = this.automaticCells.get(area.worldOrCell);
      if (automatic && automatic !== area.id) throw Error("Ambiguous automatic interior configuration");
    }
  }

  actor(id) {
    if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff || !this.adapter.exists(id)) {
      throw new Error("Unknown character");
    }
    return id;
  }

  sameParty(a, b) {
    return this.membership.has(a) && this.membership.get(a) === this.membership.get(b);
  }

  key(owner, area) { return `campaign:${owner}:${area}`; }

  areaFor(owner, id) {
    return this.changedAreas.get(this.key(owner, id)) ?? this.areas.get(id);
  }

  changedArea(owner, cell, witness) {
    const found = this.adapter.changedInterior?.(owner, cell, witness);
    if (found === "pending") throw new PendingInteriorChange("Private interior change is waiting for storage");
    if (found === null || found === undefined) return null;
    if (typeof found.id !== "string" || !/^[a-zA-Z0-9_-]{1,48}$/.test(found.id) || found.worldOrCell !== cell ||
        !Number.isInteger(found.witness) || found.witness <= 0 || found.witness >= 0xff000000 ||
        !Number.isInteger(found.copy) || found.copy < 0xff000000 || found.copy > 0xffffffff ||
        (witness !== undefined && found.witness !== witness))
      throw Error("Invalid personal interior evidence");
    const previous = this.areaFor(owner, found.id);
    if (previous && previous.worldOrCell !== cell)
      throw Error("A personal area cannot represent two altered interiors");
    const area = {...found, changedInterior:true, encounterLevel:1};
    this.changedAreas.set(this.key(owner, found.id), area);
    return area;
  }

  quarantine(actor) {
    this.visits.delete(actor);
    this.removeMembership(actor);
    this.adapter.disable(actor);
  }

  hostAvailable(owner, areaId, requireReady = false) {
    const visit = this.visits.get(owner);
    return this.adapter.exists(owner) && visit?.owner === owner && visit.area === areaId &&
      this.adapter.getInstance(owner) === this.key(owner, areaId) &&
      this.adapter.isInside(owner, this.areaFor(owner, areaId)) &&
      (!requireReady || !this.adapter.isReady || this.adapter.isReady(owner));
  }

  canObserveScene(actor, owner) {
    const visit = this.visits.get(actor);
    return !!visit && visit.owner === owner && this.adapter.exists(actor) && this.hostAvailable(owner, visit.area, true) &&
      (actor === owner || this.sameParty(actor, owner)) &&
      this.adapter.getInstance(actor) === this.key(owner, visit.area) &&
      this.adapter.isInside(actor, this.areaFor(visit.owner, visit.area));
  }

  captureGuestPickup(guest, owner) {
    if (guest === owner || !this.canObserveScene(guest, owner) ||
        !this.adapter.isReady?.(guest)) return;
    const visit = this.visits.get(guest);
    const hostVisit = this.visits.get(owner);
    const party = this.parties.get(this.membership.get(guest));
    return () => this.visits.get(guest) === visit && this.visits.get(owner) === hostVisit &&
      this.parties.get(this.membership.get(guest)) === party && this.sameParty(guest, owner) &&
      this.hostAvailable(owner, visit.area) && this.adapter.exists(guest) &&
      this.adapter.getInstance(guest) === this.key(owner, visit.area) &&
      this.adapter.isInside(guest, this.areaFor(visit.owner, visit.area));
  }

  transition(actor, owner, areaId) {
    // Preparation is synchronous and never changes a player's current phase.
    // Do not publish a visit until every destination reference is available.
    if (owner !== null) this.adapter.prepareInstance(owner, this.areaFor(owner, areaId));
    try {
      this.adapter.setInstance(actor, owner === null ? "" : this.key(owner, areaId));
    } catch (error) {
      // Native subscription or script loading can throw after changing the
      // phase. Quarantine this character instead of claiming the old visit.
      this.quarantine(actor);
      throw error;
    }
    if (owner === null) this.visits.delete(actor);
    else this.visits.set(actor, { owner, area: areaId });
  }

  altered(actor, area) {
    if (area.changedInterior) {
      const proof = this.changedArea(actor, area.worldOrCell, area.witness) ??
        this.changedArea(actor, area.worldOrCell);
      return proof?.id === area.id;
    }
    return this.adapter.hasPersonalStage(actor, area.automaticInterior.quest, area.automaticInterior.stage);
  }

  crossDoor(actor, from, to, landing, commit, returnDoor) {
    const explicit = this.areas.get(this.automaticCells.get(to));
    const visit = this.visits.get(actor);
    const current = this.adapter.getInstance(actor);
    const source = visit && this.areaFor(visit.owner, visit.area);
    const leaving = source?.worldOrCell === from && (source.automaticInterior || source.changedInterior);
    const destination = owner => explicit
      ? (this.altered(owner, explicit) ? explicit : null)
      : this.changedArea(owner, to);
    if (!explicit && !this.adapter.changedInterior && !leaving) return false;

    let owner = null, next = null;
    const leader = this.membership.get(actor);
    const hosts = [...(this.parties.get(leader) ?? [])].filter(member => {
      const active = this.visits.get(member);
      return member !== actor && active?.owner === member &&
        this.areaFor(member, active.area)?.worldOrCell === to &&
        this.hostAvailable(member, active.area) && destination(member)?.id === active.area;
    });
    const host = hosts.includes(leader) ? leader : hosts.length === 1 ? hosts[0] : null;
    if (host !== null) {
      const id = this.visits.get(host).area;
      if (!this.hostAvailable(host, id, true)) throw Error("The party host is entering this interior");
      owner = host;
      next = this.areaFor(host, id);
    } else {
      next = destination(actor);
      if (next) owner = actor;
    }
    if (!next && !leaving) return false;
    if (current && (!leaving || current !== this.key(visit.owner, visit.area)))
      throw Error("Campaign door does not match the current visit");
    const phase = owner === null ? "" : this.key(owner, next.id);
    if (phase === current) return false;
    if (this.adapter.isReady && !this.adapter.isReady(actor))
      throw Error("The traveler has a pending campaign projection");
    if (owner !== null && !next.changedInterior && (!Array.isArray(landing) || landing.length !== 3 || !landing.every(Number.isFinite) ||
        landing.reduce((d, x, i) => d + (x - next.center[i]) ** 2, 0) > next.radius ** 2))
      throw Error("Campaign door lands outside the configured preparation area");
    commit(phase, "check");
    if (owner !== null) {
      this.adapter.prepareInstance(owner, next);
      this.adapter.prepareReturnDoor(owner, next, returnDoor);
      if (next.changedInterior && actor !== owner) {
        // Party revocation in this room can immediately return the traveler to
        // their own saved history. Prepare the same authenticated exit there.
        const personal = destination(actor);
        if (personal) this.adapter.prepareReturnDoor(actor, personal, returnDoor);
      }
      commit(phase, "check");
    }
    const currentAuthority = () => this.adapter.getInstance(actor) === current &&
      (owner === null ? !destination(actor) : (destination(owner)?.id === next.id && (owner === actor ||
        (this.sameParty(actor, owner) && this.hostAvailable(owner, next.id, true)))));
    if (!currentAuthority()) throw Error("Campaign door authority changed during preparation");
    try {
      this.adapter.pause(actor);
      if (!currentAuthority()) throw Error("Campaign door authority changed before crossing");
      commit(phase, "activateSource");
      if (!currentAuthority()) throw Error("Campaign authority changed during door activation");
      commit(phase, "cross");
      if (owner === null) this.visits.delete(actor);
      else this.visits.set(actor, { owner, area: next.id });
    } catch (error) {
      this.quarantine(actor);
      throw error;
    } finally { this.reconcile(); }
    return true;
  }

  invite(actor, target) {
    this.actor(actor);
    this.actor(target);
    if (actor === target || this.membership.has(target)) throw new Error("Target already in a party");
    let leader = this.membership.get(actor);
    if (leader === undefined) {
      leader = actor;
      this.membership.set(actor, actor);
      this.parties.set(actor, new Set([actor]));
    }
    if (leader !== actor) throw new Error("Only the party leader can invite");
    if (this.parties.get(leader).size >= 32) throw new Error("Party is full");
    this.invites.set(target, { leader, expires: this.now() + 60000 });
  }

  accept(actor, leader) {
    this.actor(actor);
    const invite = this.invites.get(actor);
    if (!invite || invite.leader !== leader || invite.expires <= this.now()) {
      throw new Error("Invitation missing or expired");
    }
    const party = this.parties.get(leader);
    if (!party || party.size >= 32 || this.membership.has(actor)) throw new Error("Cannot join party");
    party.add(actor);
    this.membership.set(actor, leader);
    this.invites.delete(actor);
  }

  leave(actor) {
    this.actor(actor);
    this.removeMembership(actor);
    this.reconcile();
  }

  removeMembership(actor) {
    this.invites.delete(actor);
    const leader = this.membership.get(actor);
    if (leader === undefined) return;
    if (leader === actor) {
      for (const member of this.parties.get(leader)) this.membership.delete(member);
      this.parties.delete(leader);
      for (const [target, invite] of this.invites) {
        if (invite.leader === leader) this.invites.delete(target);
      }
    } else {
      this.parties.get(leader).delete(actor);
      this.membership.delete(actor);
    }
  }

  kick(actor, target) {
    if (this.membership.get(actor) !== actor || !this.sameParty(actor, target) || actor === target) {
      throw new Error("Only the leader can remove another party member");
    }
    this.leave(target);
  }

  enter(actor, owner, areaId) {
    this.actor(actor);
    this.actor(owner);
    const area = this.areas.get(areaId);
    if (!area) throw new Error("Area is not enabled for instancing");
    if (actor !== owner && !this.sameParty(actor, owner)) throw new Error("Party membership required");
    if (area.automaticInterior && !this.altered(owner, area)) throw Error("This campaign has not altered the interior");
    if (!this.adapter.isInside(actor, area)) throw new Error("Character is outside the instance boundary");
    if (actor !== owner && !this.hostAvailable(owner, areaId, true)) {
      throw new Error("Campaign owner is not in that instance");
    }
    try { this.transition(actor, owner, areaId); }
    finally { this.reconcile(); }
  }

  exit(actor) {
    this.actor(actor);
    const visit = this.visits.get(actor);
    if (visit && this.adapter.isInside(actor, this.areaFor(visit.owner, visit.area))) {
      throw new Error("Leave the altered area before returning to shared space");
    }
    try { this.transition(actor, null); }
    finally { this.reconcile(); }
  }

  returnToPersonal(actor, area) {
    if (area.changedInterior) {
      const own = this.changedArea(actor, area.worldOrCell);
      this.transition(actor, own ? actor : null, own?.id);
    } else if (area.automaticInterior && !this.altered(actor, area)) {
      this.transition(actor, null);
    } else this.transition(actor, actor, area.id);
  }

  reconcile() {
    const changed = [];
    for (const [actor, visit] of this.visits) {
      if (!this.adapter.exists(actor)) {
        this.visits.delete(actor);
        changed.push(actor);
        continue;
      }
      try {
        if (this.adapter.getInstance(actor) !== this.key(visit.owner, visit.area)) {
          throw new Error("Instance visit disagrees with native phase");
        }
        if (!this.adapter.isInside(actor, this.areaFor(visit.owner, visit.area))) {
          this.transition(actor, null);
        } else if (actor === visit.owner && (this.areaFor(visit.owner, visit.area).automaticInterior ||
                    this.areaFor(visit.owner, visit.area).changedInterior) &&
                   !this.altered(actor, this.areaFor(visit.owner, visit.area))) {
          this.transition(actor, null);
        } else if (actor !== visit.owner &&
                   (!this.sameParty(actor, visit.owner) || !this.hostAvailable(visit.owner, visit.area))) {
          this.returnToPersonal(actor, this.areaFor(visit.owner, visit.area));
        } else continue;
      } catch (error) {
        // An already-admitted owner can keep their established phase while
        // an updated copy is being saved. New admissions still require proof.
        if (actor === visit.owner && error instanceof PendingInteriorChange) continue;
        // In contrast to voluntary entry, a failed revocation cannot retain
        // the old access even when preparation failed before switching.
        this.quarantine(actor);
      }
      changed.push(actor);
    }
    if (this.changedAreas.size) {
      const visiting = new Set([...this.visits.values()].map(v => this.key(v.owner, v.area)));
      for (const key of this.changedAreas.keys()) if (!visiting.has(key)) this.changedAreas.delete(key);
    }
    return changed;
  }

  recover(actor, request, current = () => true) {
    this.actor(actor);
    const saved = this.adapter.getInstance(actor);
    if (!saved) { this.visits.delete(actor); return; }
    const match = /^campaign:([0-9]+):([a-zA-Z0-9_-]{1,48})$/.exec(saved);
    const owner = match ? Number(match[1]) : 0;
    if (!match || !Number.isInteger(owner) ||
        owner <= 0 || owner > 0xffffffff || String(owner) !== match[1]) {
      if (current() && (!request || !this.adapter.assignedElsewhere?.(actor, request.userId))) {
        this.quarantine(actor);
        this.reconcile();
      }
      throw new Error("Saved instance needs administrator recovery");
    }
    const areaId = match[2];
    const authorizedOwner = owner === actor ||
      (this.sameParty(actor, owner) && this.hostAvailable(owner, areaId)) ? owner : actor;
    try {
      let savedArea = this.areas.get(areaId);
      if (!savedArea && this.adapter.changedInterior) {
        const room = this.changedArea(owner, this.adapter.frame(actor));
        if (room?.id === areaId) savedArea = room;
      }
      if (!savedArea) throw Error("Saved instance needs administrator recovery");
      if (request && typeof this.adapter.resumeOwner === "function") {
        if (!Number.isInteger(request.userId) || request.userId < 0 ||
            request.userId > 0xffffffff || request.handled !== false)
          throw new Error("Invalid campaign spawn request");
        // Only native admission can distinguish an unenrolled character from
        // an invalid enrolled context. The latter must never be rebound here.
        const resumed = this.adapter.resumeOwner(actor, savedArea, request.userId);
        if (!current()) throw new Error("Campaign spawn connection was replaced");
        if (resumed !== null) {
          const personal = this.key(actor, areaId);
          if (!resumed || resumed.actor !== actor || resumed.phase !== personal ||
              this.adapter.getInstance(actor) !== personal || typeof resumed.attempt !== "string" ||
              !resumed.attempt || !["Pending", "ProjectionReady"].includes(resumed.status))
            throw new Error("Campaign resume was not accepted");
          if (owner === actor) {
            this.visits.set(actor, { owner, area: areaId });
          } else {
            // Cold visitors return to their own campaign. Their visit becomes
            // visible to party commands after the native projection completes.
            this.visits.delete(actor);
            this.removeMembership(actor);
          }
          request.handled = true;
          return;
        }
      }
      if (!this.adapter.isInside(actor, savedArea)) this.transition(actor, null);
      else if (authorizedOwner === actor) this.returnToPersonal(actor, savedArea);
      else this.transition(actor, authorizedOwner, areaId);
    } catch (error) {
      // The requesting socket can lose a race to the character's existing
      // connection. Only the requester should be closed in that case.
      if (current() && (!request || !this.adapter.assignedElsewhere?.(actor, request.userId)))
        this.quarantine(actor);
      throw error;
    } finally { if (current()) this.reconcile(); }
  }

  confirmPersonalResume(actor, phase) {
    const area = phase.slice(phase.lastIndexOf(":") + 1);
    if (!this.areaFor(actor, area) || phase !== this.key(actor, area) ||
        this.adapter.getInstance(actor) !== phase)
      throw new Error("Completed recovery disagrees with the personal campaign");
    this.visits.set(actor, { owner: actor, area });
  }

  snapshot(actor) {
    const leader = this.membership.get(actor);
    return {
      character: actor,
      leader: leader ?? null,
      members: leader === undefined ? [] : [...this.parties.get(leader)],
      visit: this.visits.has(actor) ? { ...this.visits.get(actor) } : null,
      invitation: this.invites.has(actor) ? { ...this.invites.get(actor) } : null,
    };
  }
}

module.exports = { PartyInstances };
