"use strict";
const {isDeepStrictEqual}=require("node:util");

const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
const finite=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
const object=o=>!!o&&typeof o==="object"&&!Array.isArray(o);
const text=(s,max)=>typeof s==="string"&&s.length<=max&&![...s].some(c=>c.charCodeAt(0)<32 || c.charCodeAt(0)===127);
function fail(reason) { throw Error("Cannot import native Helgen character: "+reason); }

function validateAppearance(a,records,limits) {
  const fields=["raceId","isFemale","name","weight","skinColor","hairColor","options","presets","headpartIds","headTextureSetId","tints"];
  if (!object(a)||Object.keys(a).some(k=>!fields.includes(k))||!integer(a.raceId,1,0xffffff)||!Object.hasOwn(limits.races,a.raceId)||records(a.raceId)!=="RACE"||typeof a.isFemale!=="boolean"||
      !text(a.name,64)||!a.name.trim()||!finite(a.weight,0,100)||
      ![a.skinColor,a.hairColor].every(n=>integer(n,-2147483648,0xffffffff))||
      !Array.isArray(a.options)||a.options.length!==19||!a.options.every(n=>finite(n,-2,2))||
      !Array.isArray(a.presets)||a.presets.length!==4||!a.presets.every(n=>integer(n,-1,255))||
      !Array.isArray(a.headpartIds)||a.headpartIds.length>64||!a.headpartIds.every(n=>records(n)==="HDPT")||
      (a.headTextureSetId!==0&&records(a.headTextureSetId)!=="TXST")||
      !Array.isArray(a.tints)||a.tints.length>128) fail("appearance is not a supported playable character");
  for (const tint of a.tints) {
    if (!object(tint)||Object.keys(tint).some(k=>!["argb","type","texturePath"].includes(k))||!integer(tint.argb,-2147483648,0xffffffff)||!integer(tint.type,0,32)||
        !text(tint.texturePath,256)||tint.texturePath.includes("..")||
        (tint.texturePath!=="" && !/^[a-z0-9_][-a-z0-9_ .\\/]*\.dds$/i.test(tint.texturePath))) fail("invalid tint");
  }
  return a;
}
function validateActorValues(values,raceId,limits) {
  const base=limits.actorValues?.[raceId];
  if (!object(values) || !base || !integer(values.level,1,65535)) fail("missing native level or actor values");
  const result={level:values.level};
  const increment=limits.levelUpPoints;
  if (!integer(increment,1,1000)) fail("missing stock level-up allocation");
  let assigned=0;
  for (const key of ["health","magicka","stamina"]) {
    const bonus=values[key]-base[key], ratio=values[key+"Percentage"];
    if (!integer(values[key],1,base[key]+(values.level-1)*increment) || bonus<0 || bonus%increment!==0 || !finite(ratio,0,1))
      fail("invalid native "+key+" base or percentage");
    result[key]=values[key];
    result[key+"Percentage"]=ratio;
    assigned+=bonus/increment;
  }
  // The installed game setting grants one allocation per level. Players can
  // leave increases unspent or train repeated legendary skills before escape.
  if (assigned>values.level-1) fail("attribute increases exceed the native opening level budget");
  for (const key of ["healRate","magickaRate","staminaRate","healRateMult","magickaRateMult","staminaRateMult"]) {
    if (!Number.isFinite(values[key]) || Math.abs(values[key]-base[key])>0.001)
      fail("unexpected native base regeneration "+key);
    result[key]=values[key];
  }
  return result;
}
function validateCharacter(c,records,limits) {
  if (!object(c)||Buffer.byteLength(JSON.stringify(c))>96000) fail("invalid character data");
  const appearance=validateAppearance(c.appearance,records,limits);
  const entries=c.inventory?.entries;
  // A player's equipment export is a second view of the same stack list.
  // Never allow a second inventory or a forged equipped-only grant.
  if (!Array.isArray(entries)||entries.length>512||!object(c.equipment)||
      !isDeepStrictEqual(c.equipment.inv?.entries,entries)) fail("inventory and equipment disagree");
  const totals=new Map(), allowed=new Set(["baseId","count","health","enchantmentId","maxCharge","removeEnchantmentOnUnequip","chargePercent","name","soul","poisonId","poisonCount","worn","wornLeft"]);
  const itemTypes=new Set(["ALCH","AMMO","ARMO","BOOK","INGR","KEYM","LIGH","MISC","SCRL","SLGM","WEAP"]);
  for(const e of entries) {
    if (!object(e)||!integer(e.baseId,1,0xfeffffff)||Object.keys(e).some(k=>!allowed.has(k))||
        !integer(e.count,1,65535)||!itemTypes.has(records(e.baseId))) fail("invalid inventory stack");
    const total=(totals.get(e.baseId)??0)+e.count;
    if (!Object.hasOwn(limits.items,e.baseId)||total>limits.items[e.baseId]) fail("unsupported item or count for 0x"+e.baseId.toString(16));
    totals.set(e.baseId,total);
    if ((e.health!==undefined && !finite(e.health,0,3)) || (e.chargePercent!==undefined && !finite(e.chargePercent,0,100))||
        (e.maxCharge!==undefined&&!integer(e.maxCharge,0,65535)) || (e.soul!==undefined&&!integer(e.soul,0,5))||
        (e.name!==undefined&&!text(e.name,128)) || ["worn","wornLeft","removeEnchantmentOnUnequip"].some(k=>e[k]!==undefined&&typeof e[k]!=="boolean")||
        (e.enchantmentId && !limits.enchantments?.includes(e.enchantmentId))||
        (e.poisonId && (!limits.items[e.poisonId]||records(e.poisonId)!=="ALCH"))||
        (e.poisonCount!==undefined&&!integer(e.poisonCount,0,15))) fail("unsupported extra data on 0x"+e.baseId.toString(16));
  }
  const validSpells=new Set([...limits.races[appearance.raceId],...limits.spells]);
  const slots=["leftSpell","rightSpell","voiceSpell","instantSpell"];
  const known=c.spells??[];
  if (!Array.isArray(known)||known.length>128) fail("invalid learned spells");
  const spells=[...new Set([...known,...slots.map(k=>c.equipment[k]).filter(Boolean)])];
  if (spells.some(id=>!validSpells.has(id)||records(id)!=="SPEL")) fail("unsupported spell");
  const equipment={inv:{entries},numChanges:0};
  for(const key of slots) if (c.equipment[key]) equipment[key]=c.equipment[key];
  return {appearance,inventory:{entries},equipment,spells,actorValues:validateActorValues(c.actorValues,appearance.raceId,limits)};
}
module.exports={validateAppearance,validateCharacter};
