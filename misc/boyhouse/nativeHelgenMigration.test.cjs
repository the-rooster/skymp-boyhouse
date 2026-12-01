"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {HelgenWagonOnboarding,arrival,road}=require("../../skymp5-server/ts/campaign/helgenWagonOnboarding");
const {legacyStarter,legacyOutfit}=require("../../skymp5-server/ts/campaign/nativeHelgenLoot.json");
const stock=()=>({entries:Object.entries(legacyStarter).map(([id,count])=>({baseId:Number(id),count}))});
function setup() {
  const start=[133857,-61130,14662],actor={appearance:null,worldInstance:"",locationalData:{...road,pos:start},
    inventory:stock(),percentages:{health:1,magicka:1,stamina:1},equipment:{inv:{entries:[...legacyOutfit,0x13790].map(baseId=>({baseId,count:1,worn:true}))}}};
  const api={get:(_,k)=>actor[k],getActorsByProfileId:p=>p===42?[]:[123],getDescFromId:()=>road.cellOrWorldDesc};
  const h=new HelgenWagonOnboarding(api,{},null,undefined,[{pos:start,worldOrCell:"0x3c"}]);
  return {actor,h,eligible:()=>h.eligibleNative(1)};
}
test("a fresh profile or uncreated stock spawn starts native MQ101; no decision mutates its identity or items",()=>{
  const {actor,h,eligible}=setup();
  assert.equal(Object.keys(legacyStarter).length,20);assert.equal(h.eligibleNative(42),true);
  const before=structuredClone(actor);assert.equal(eligible(),true);assert.deepEqual(actor,before);
  actor.locationalData=road;assert.equal(eligible(),false);actor[arrival]={status:"pending"};assert.equal(eligible(),true);
  actor.inventory={entries:[]};actor.equipment={inv:{entries:[]}};assert.equal(eligible(),true);
});
test("legacy appearance, campaign records, location, resources, altered inventory or equipment stay on the prior character",()=>{
  for (const mutate of [
    a=>a.appearance={name:"Old hero"},a=>a[arrival]={status:"complete"},a=>a["private.boyhouse.nativeHelgenImport"]="run",
    a=>a.worldInstance="foreign",a=>a.locationalData={...road,pos:[0,0,0]},a=>a["private.boyhouse.referenceAllocations"]={refs:[]},
    a=>a["private.boyhouse.questJournal"]={revision:1,quests:{}},a=>a["private.boyhouse.questJournal"]={revision:0,quests:{x:{}}},
    a=>a.isDead=true,a=>a.percentages.stamina=0.5,a=>a.inventory.entries.pop(),a=>a.inventory.entries[0].count++,
    a=>a.inventory.entries[0].name="Gift",a=>a.inventory.entries.push({...a.inventory.entries[0]}),a=>a.equipment.leftSpell=77772,
    a=>a.equipment.inv.entries[0].enchantmentId=99,a=>a.equipment.inv.entries[0].baseId=0x1397e,
  ]){const {actor,eligible}=setup();mutate(actor);const before=structuredClone(actor);assert.equal(eligible(),false);assert.deepEqual(actor,before);}
});
