"use strict";

const aliases = require("./nativeHelgenEncounterAliases.json");
const placed = require("./nativeHelgenEncounterRefs.json").filter(row => row.kind === "death");
const swing = /^(?:attack(?:Power)?Start(?:LeftHand|RightHand|Left|Right|Forward|Backward|InPlace|Standing|DualWield)?|bashStart)$/i;
const guides = [0, 0x2bfa2, 0x2bf9e];
const near = (a, b, radius) => Math.hypot(...a.map((n, i) => n - b[i])) <= radius;

// Positive keys are original placed references, negative keys are quest aliases.
// Party slots occupy 1..32 and can only be targets.
function allowedActor(session, socket, key) {
  const { branch, pos } = socket.sample;
  if (key < 0)
    return aliases.some(row => -row.alias === key && row.branch === branch) &&
      session.encounters.inFirstFight(socket, branch);
  return placed.some(row => row.ref === key && (!row.branch || row.branch === branch) && near(row.pos, pos, 3200));
}

function observeCombat(session, socket, packet) {
  const sample = socket.sample, member = session.record(socket);
  socket.combatRows = undefined;
  if (!Array.isArray(packet) || packet.length > 24 || member.witness !== 3 || !member.branch ||
      sample.branch !== member.branch || sample.world !== 0 || sample.cell !== 0x5de24 ||
      sample.stage < 210 || sample.stage >= 900) return;
  const rows = new Map();
  for (const row of packet) {
    if (!row || !Number.isInteger(row.actor) || !allowedActor(session, socket, row.actor) ||
        !Number.isInteger(row.target) || !Number.isFinite(row.health) || row.health <= 0 || row.health > 1 ||
        rows.has(row.actor)) continue;
    if (row.target !== guides[member.branch] && !(row.target >= 0 && row.target <= 32)) continue;
    const attacks = Array.isArray(row.attacks) && row.attacks.length <= 6 ? row.attacks.filter(a =>
      a && Number.isSafeInteger(a.id) && a.id > 0 && typeof a.name === "string" && a.name.length <= 48 && swing.test(a.name))
      .map(({id,name}) => ({id,name})) : [];
    rows.set(row.actor, {target: row.target, health: row.health, attacks});
  }
  socket.combatRows = rows;
  if (!rows.size) return;
  const peers = session.live(socket.run).filter(s => s.ready && s.combatRows &&
    s.sample?.branch === member.branch && s.sample.cell === sample.cell &&
    session.now() - s.sampleAt <= 1250)
    .sort((a,b) => session.record(a).id - session.record(b).id);
  const states = [];
  for (const [actor] of rows) {
    const owner = peers.find(s => s.combatRows.has(actor));
    if (!owner || !near(owner.sample.pos, sample.pos, 3000)) continue;
    const observers = peers.filter(s => s.combatRows.has(actor) && near(owner.sample.pos, s.sample.pos, 3000));
    if (observers.length < 2) continue;
    const target = owner.combatRows.get(actor).target;
    // Only a nearby, connected member of this actual encounter can be targeted.
    if (target !== 0 && target !== guides[member.branch] && !observers.some(s => session.record(s).id === target)) continue;
    states.push({actor, owner:session.record(owner).id, target,
      ...(socket===owner ? {members:observers.filter(s=>s!==owner).map(s=>session.record(s).id)} : {}),
      ...(owner.combatRows.get(actor).attacks.length ? {attacks:owner.combatRows.get(actor).attacks} : {}),
      health:Math.min(...observers.map(s => s.combatRows.get(actor).health))});
  }
  if (states.length) session.send(socket, "combatState", { branch:member.branch, seq:socket.seq, states });
}
module.exports = { observeCombat };
