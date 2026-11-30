"use strict";

const questKey = "3372b:Skyrim.esm";
const {partyRiders} = require("./helgenCartMotion");

// Only the host's own visit can start seating. A successful admission consumes
// this visit so losing a guest or rejecting a mount cannot reseat the party.
class HelgenWagonStages {
  constructor(authority, carts, readJournal, now = () => performance.now(), soloBoarding = (owner) => false) {
    this.authority = authority;
    this.carts = carts;
    this.readJournal = readJournal;
    this.now = now;
    this.soloBoarding = soloBoarding;
    this.admissions = new WeakMap();
  }

  poll() {
    const now = this.now();
    for (const [actor, visit] of this.authority.visits) {
      if (actor !== visit.owner || visit.area !== "helgen" || this.carts.active(actor)) continue;
      const admission = this.admissions.get(visit);
      if (admission && now < admission.retryAt) continue;
      const next = {retryAt: now + 1000, error: admission?.error};
      this.admissions.set(visit, next);
      try {
        const riders = partyRiders(actor,this.authority.snapshot(actor));
        if (riders.length < 2 && !(riders.length === 1 && riders[0] === actor && this.soloBoarding(actor))) continue;
        const quest = this.readJournal(actor)?.quests?.[questKey];
        // At 39/41 the original horses finish their last packages. Never
        // start a new moving seat sequence at the gate or after dismount.
        if (!quest?.running || quest.completed || !Array.isArray(quest.stages) ||
            !quest.stages.includes(12) || !Number.isInteger(quest.stage) ||
            quest.stage < 12 || quest.stage >= 39) continue;
        this.carts.begin(actor);
        next.retryAt = Infinity;
      } catch (error) {
        // Private actors and every party projection must be ready. Recheck
        // while the original quest is still on the approach.
        const message = error instanceof Error ? error.message : String(error);
        if (message !== next.error) console.debug("Helgen seating pending", actor, message);
        next.error = message;
      }
    }
  }
}

module.exports = {HelgenWagonStages};
