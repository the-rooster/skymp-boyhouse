"use strict";

const { PartyInstances } = require("./partyInstances");

const envelope = { customPacketType: "boyhouse.lobby", version: 1 };

// Until launch, members identify connections, not world actors. Each admission
// gets a fresh public id so a delayed invite can never target a reused socket.
class CampaignLobby {
  constructor(adapter, now = () => Date.now()) {
    this.adapter = adapter;
    this.now = now;
    this.byUser = new Map();
    this.byId = new Map();
    this.nextId = 1;
    this.parties = new PartyInstances({
      exists: id => this.byId.has(id), prepareInstance() {},
    }, [], now);
  }

  join(user, profile, name, spawn) {
    if (!Number.isSafeInteger(profile) || profile < 0 || profile > 0x7fffffff)
      throw Error("Invalid multiplayer profile");
    const previous = this.byUser.get(user);
    if (previous) {
      if (previous.profile !== profile) throw Error("This connection already joined the lobby");
      this.command(user, {version:1, action:"status"});
      return;
    }
    if ([...this.byId.values()].some(member => member.profile === profile))
      throw Error("This profile is already in the lobby");
    if (this.nextId > 0xffffffff) throw Error("Lobby admission IDs exhausted");
    const id = this.nextId++;
    const member = { id, user, profile, name: name?.trim().slice(0, 64) || `Player ${id}`,
      spawn, ready:false, next:0, lastNotice:0 };
    this.adapter.hold(user, true);
    if (this.adapter.resumeNative?.(member)) return;
    this.byUser.set(user, member);
    this.byId.set(id, member);
    this.broadcast();
  }

  openingReason(partySize) {
    if (!this.adapter.openingAvailable()) return "The Helgen wagon opening is still in development.";
    if (this.adapter.openingCapacity && partySize > this.adapter.openingCapacity)
      return `The Helgen wagons seat up to ${this.adapter.openingCapacity} players. Everyone can enter the shared world together.`;
    return "";
  }

  send(member, error) {
    if (!this.adapter.connected(member.user)) return;
    const invitation = this.parties.invites.get(member.id);
    const party = this.parties.snapshot(member.id).members;
    const own = new Set(party.length ? party : [member.id]);
    const onboarding = this.adapter.onboards
      ? new Map([...own].map(id => [id,this.adapter.onboards(this.byId.get(id).profile)])) : undefined;
    const openingReason = this.openingReason(own.size);
    this.adapter.send(member.user, { ...envelope, op:"state", self:member.id,
      players:[...this.byId.values()].map(m => ({
        id:m.id, name:m.name, ready:m.ready, leader:this.parties.membership.get(m.id) ?? null,
        ...(onboarding?.has(m.id) ? {wagonOnboarding:onboarding.get(m.id)} : {}),
      })),
      inviteFrom:invitation && invitation.expires > this.now() ? invitation.leader : null,
      openingAvailable:!openingReason, openingReason,
      ...(this.adapter.nativeHelgen ? {nativeHelgen:true} : {}),
      ...(this.adapter.wagonRehearsal ? {wagonRehearsal:true} : {}),
      ...(onboarding ? {wagonOnboarding:[...onboarding.values()].some(Boolean)} : {}),
      ...(error ? {error} : {}),
    });
  }

  broadcast() {
    for (const member of this.byId.values()) {
      try { this.send(member); }
      catch (error) { this.adapter.deliveryFailed(member.user, error); }
    }
  }

  resetParty(id) {
    for (const member of this.parties.snapshot(id).members) this.byId.get(member).ready = false;
    this.byId.get(id).ready = false;
  }

  remove(member) {
    this.resetParty(member.id);
    this.parties.leave(member.id);
    this.byUser.delete(member.user);
    this.byId.delete(member.id);
  }

  disconnect(user) {
    const member = this.byUser.get(user);
    if (!member) return;
    this.remove(member);
    this.broadcast();
  }

  poll() {
    let changed = false;
    for (const [target, invitation] of this.parties.invites) {
      if (invitation.expires <= this.now()) {
        this.parties.invites.delete(target);
        changed = true;
      }
    }
    if (changed) this.broadcast();
  }

  command(user, packet) {
    const member = this.byUser.get(user);
    if (!member || packet.version !== 1) return;
    const now = this.now();
    if (member.next - now > 800) {
      if (now >= member.lastNotice + 250) {
        member.lastNotice = now;
        this.send(member, "Party actions are arriving too quickly.");
      }
      return;
    }
    member.next = Math.max(member.next, now) + 160;
    const id = member.id, target = packet.target;
    try {
      switch (packet.action) {
        case "status": this.send(member); return;
        case "name": {
          if (typeof packet.name !== "string" || !packet.name.trim() || packet.name.trim().length > 40 ||
              /[\u0000-\u001f\u007f]/.test(packet.name)) throw Error("Enter a name of 1 to 40 characters.");
          member.name = packet.name.trim();
          break;
        }
        case "invite":
          this.parties.invite(id, target);
          break;
        case "accept":
          this.parties.accept(id, target);
          this.resetParty(id);
          break;
        case "leave":
          if (!this.parties.membership.has(id) && !this.parties.invites.has(id)) return;
          this.resetParty(id);
          this.parties.leave(id);
          break;
        case "kick": {
          const previous = this.parties.snapshot(id).members;
          this.parties.kick(id, target);
          for (const key of previous) this.byId.get(key).ready = false;
          break;
        }
        case "ready":
          if (typeof packet.ready !== "boolean") throw Error("Invalid ready state");
          member.ready = packet.ready;
          break;
        case "explore":
        case "start": {
          const {leader, members} = this.parties.snapshot(id);
          if (leader !== null && leader !== id) throw Error("Only the leader can start the party.");
          const group = (leader === null ? [id] : members).map(key => this.byId.get(key));
          if (!group.every(m => m && m.ready && this.adapter.connected(m.user)))
            throw Error("Every party member must be connected and ready.");
          if (packet.action === "start") {
            const reason = this.openingReason(group.length);
            if (reason) throw Error(reason);
          }
          const held = this.adapter.launch(group, packet.action === "start");
          for (const m of group) this.remove(m);
          for (const m of group) {
            try {
              this.adapter.send(m.user, {...envelope, op:"departed"});
              if (!(held instanceof Set && held.has(m.user))) this.adapter.hold(m.user, false);
            } catch (error) {
              this.adapter.deliveryFailed(m.user, error);
            }
          }
          break;
        }
        default: throw Error("Unknown lobby action.");
      }
      this.broadcast();
    } catch (error) {
      if (this.byId.has(id)) this.send(member, error.message || "Lobby action failed.");
    }
  }
}

// Execute within one server turn, while the projection gate is closed on
// every party member. If a later spawn or handoff fails, release only actors
// attached by this attempt, including a spawn that threw after assignment.
function launchLobbyParty(group, authority, server, opening) {
  const attempts = [], actors = [];
  try {
    for (const member of group) {
      if (!server.isConnected(member.user) || server.getUserActor(member.user))
        throw Error("The party connection changed before entry.");
      attempts.push({user:member.user, guid:server.getUserGuid(member.user)});
      const actor = member.spawn();
      if (!actor || server.getUserActor(member.user) !== actor)
        throw Error("The party could not enter the world together.");
      actors.push(actor);
    }
    for (const actor of actors.slice(1)) {
      authority.invite(actors[0], actor);
      authority.accept(actor, actors[0]);
    }
    if (opening) opening(actors[0], actors);
  } catch (error) {
    for (const {user, guid} of attempts) {
      if (!server.isConnected(user) || server.getUserGuid(user) !== guid) continue;
      const actor = server.getUserActor(user);
      if (!actor) continue;
      try {
        authority.leave(actor);
        if (!server.detachCampaignActor(user)) {
          server.setUserActor(user, 0);
          server.setEnabled(actor, false);
        }
      } catch (cleanupError) {
        console.error("Party entry cleanup failed", user, cleanupError);
        server.kick(user);
      }
    }
    throw error;
  }
}

module.exports = { CampaignLobby, launchLobbyParty };
