"use strict";

// Player graph inputs used by the original combat animations and SkyMP's
// AnimationSystem. Never replay arbitrary animation graph commands from a peer.
const actions = [
  "attackStart", "attackStartLeftHand", "attackStartRightHand", "AttackStartH2HRight", "AttackStartH2HLeft",
  "attackStartDualWield", "attackStartSprint", "attackPowerStart", "attackPowerStartInPlace",
  "attackPowerStartStanding", "attackPowerStartBackward", "attackPowerStartLeft", "attackPowerStartRight",
  "attackPowerStartDualWield", "attackPowerStartForward", "attackPowerStart_2HWSprint", "attackPowerStart_2HMSprint",
  "bowAttackStart", "crossbowAttackStart", "attackRelease", "bowRelease", "crossbowRelease", "bashStart", "blockStart", "blockStop",
];
for (const hand of ["MLh", "MRh"]) {
  for (const event of ["SpellAimedConcentrationStart", "SpellAimedStart", "SpellReady_Event", "SpellRelease_Event", "Equipped_Event"])
    actions.push(hand+"_"+event);
}
const combatActions = new Set(actions.map(name=>name.toLowerCase()));
const isPeerAction = name => typeof name === "string" && name.length <= 48 && combatActions.has(name.toLowerCase());
const itemTypes = new Set(["ARMO", "WEAP", "AMMO", "LIGH"]);
// The server's record lookup covers Skyrim.esm and its four stock masters.
const isPeerFormId = id => Number.isSafeInteger(id) && id > 0 && id <= 0x04ffffff;

function validPeerGear(gear, recordType) {
  if (!gear || ![gear.worn, gear.left].every(items => Array.isArray(items) && items.length <= 36 &&
      new Set(items).size === items.length && items.every(id => isPeerFormId(id) && (!recordType || itemTypes.has(recordType(id)))))) return false;
  return [gear.leftSpell, gear.rightSpell].every(id => id === 0 || (isPeerFormId(id) && (!recordType || recordType(id) === "SPEL")));
}

module.exports = { isPeerAction, isPeerFormId, validPeerGear };
