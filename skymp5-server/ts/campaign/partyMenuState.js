"use strict";

// Read-only model for the in-game party menu. Names come from the server and
// only members of the viewer's own party disclose whose campaign they are in.
const NAME_LIMIT = 64;

function displayName(nameOf, id) {
  let raw = "";
  try { raw = nameOf(id); } catch { /* A departing actor has no name. */ }
  const name = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_LIMIT) : "";
  return name || `Player 0x${id.toString(16)}`;
}

function partyMenuState(authority, actor, online, nameOf) {
  const now = authority.now();
  const { leader, visit, invitation } = authority.snapshot(actor);
  // A solo player who invites someone becomes that party's leader.
  const inviter = leader ?? actor;
  const ids = new Set([actor]);
  for (const id of Array.isArray(online) ? online : []) {
    if (Number.isSafeInteger(id) && id > 0 && authority.adapter.exists(id)) ids.add(id);
  }
  const players = [...ids].map(id => {
    const entry = { id, name: displayName(nameOf, id), leader: authority.membership.get(id) ?? null };
    const invite = authority.invites.get(id);
    if (invite && invite.leader === inviter && invite.expires > now) entry.invited = true;
    if (leader !== null && entry.leader === leader) entry.visiting = authority.visits.get(id)?.owner ?? null;
    return entry;
  });
  const offer = invitation && invitation.expires > now && ids.has(invitation.leader) &&
    authority.membership.get(invitation.leader) === invitation.leader ? invitation : null;
  return {
    version: 1,
    self: actor,
    leader,
    visiting: visit ? visit.owner : null,
    invitation: offer ? { leader: offer.leader, remainingMs: offer.expires - now } : null,
    players,
  };
}

module.exports = { partyMenuState };
