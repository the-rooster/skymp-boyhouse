"use strict";

const {invoke} = require("./helgenRehearsalCarts");
const {createProcessionRoute,landingAt} = require("./helgenProcessionRoute");

const cartBase = 0x75c16, horseBase = 0xb9e1d, driverBase = 0x47cba;
const carts = [0xb9df3,0xbb970];
const horses = [0xb9df2,0xbb971];
const drivers = [0x654f5,0x654f6];
// Stage 12 places the named prisoners in A/B/D of the rear cart and the
// speaking Stormcloak in C of the first. Slot numbers are C/B/D/A.
const passengers = [
  {original:0x654ed,baseId:0xf778f,cart:0,slot:0},
  {original:0x654f0,baseId:0xcd6bd,cart:0,slot:1},
  {original:0x654ef,baseId:0x1098a1,cart:0,slot:2},
  {original:0x654ee,baseId:0xcd6bc,cart:0,slot:3},
  {original:0x654fb,baseId:0x4679a,cart:1,slot:1},
  {original:0x2bf9e,baseId:0x2bf9d,cart:1,slot:2},
  {original:0x1b131,baseId:0x1414d,cart:1,slot:3,homeCell:"1677c:Skyrim.esm"},
];
const refs = [
  ...carts.map(original => ({original,baseId:cartBase,kind:"object"})),
  ...horses.map(original => ({original,baseId:horseBase,kind:"actor"})),
  ...drivers.map(original => ({original,baseId:driverBase,kind:"actor"})),
  ...passengers.map(ref => ({...ref,kind:"actor"})),
  // The local game moves the two original officers onto the road. Their
  // private suppression leases retain the copies' pre-ride visibility and location.
  {original:0x2bfa2,baseId:0x2bf9f,kind:"actor",disabled:true,since:3},
  {original:0x198ba,baseId:0x1327e,kind:"actor",disabled:true,since:4,homeCell:"213a0:Skyrim.esm"},
];
const tamriel = "3c:Skyrim.esm";
const location = pose => ({cellOrWorldDesc:tamriel,pos:pose[0],rot:pose[1]});

function alongside(pose,slot) {
  const angle = pose[1][2]*Math.PI/180;
  const along = (slot-1.5)*55;
  return {cellOrWorldDesc:tamriel,pos:[pose[0][0]+135*Math.cos(angle)+along*Math.sin(angle),
    pose[0][1]-135*Math.sin(angle)+along*Math.cos(angle),pose[0][2]+5],rot:[0,0,pose[1][2]]};
}

function place(server,id,loc,object) {
  if (object) {
    invoke(server,id,"SetPosition",loc.pos);
    invoke(server,id,"SetAngle",loc.rot);
  } else server.set(id,"locationalData",loc);
}

function prepareProcession(group,server,overflow,checkpoint) {
  const {owner,members} = group;
  const route = createProcessionRoute(2+Math.ceil(Math.max(0,members.length-4)/4));
  const first = route.frame(0);
  const phase = "campaign:"+owner+":helgen";
  server.set(owner,"campaignReferences",{instanceArea:"helgen",references:refs.map(r => r.original),encounterLevel:1});
  const allocated = server.get(owner,"private.boyhouse.referenceAllocations").copies;
  const copies = refs.map(ref => {
    const original = server.getDescFromId(ref.original);
    const id = server.getIdFromDesc(allocated[original]);
    const binding = server.get(id,"private.indexed.boyhouse.campaignReference");
    const world = server.get(id,"worldOrCellDesc");
    if (!(id >= 0xff000000) || server.get(id,"worldInstance") !== phase ||
        binding?.owner !== server.getDescFromId(owner) || binding?.original !== original ||
        server.get(id,"baseDesc") !== server.getDescFromId(ref.baseId) ||
        (world !== tamriel && (!ref.homeCell || world !== ref.homeCell)))
      throw Error("Invalid private Helgen procession reference "+original+" copy="+id.toString(16)+
        " base="+server.get(id,"baseDesc")+" phase="+server.get(id,"worldInstance")+" world="+server.get(id,"worldOrCellDesc"));
    return id;
  });
  if (new Set(copies).size !== copies.length) throw Error("Overlapping original procession references");
  checkpoint(copies,refs);
  const copyOf = original => copies[refs.findIndex(r => r.original === original)];
  const wagons = carts.map(copyOf);
  const teams = horses.map((original,i) => ({horse:copyOf(original),driver:copyOf(drivers[i])}));
  const seats = members.map(({actor},i) => {
    if (members.length === 1) return {actor,cart:1,slot:0};
    if (members.length <= 3) return {actor,cart:0,slot:i+1};
    return {actor,cart:i === 0 ? 1 : i < 4 ? 0 : 2+Math.floor((i-4)/4),slot:i%4};
  });
  const cast = [], displaced = [];
  for (const {original,cart,slot} of passengers) {
    const taken = seats.some(s => s.cart === cart && s.slot === slot);
    (taken ? displaced : cast).push({actor:copyOf(original),cart,slot});
  }
  for (let i = 0; i < 2; ++i) {
    place(server,wagons[i],location(first.poses[i]),true);
    place(server,teams[i].horse,location(first.horsePoses[i]),false);
    place(server,teams[i].driver,location(first.poses[i]),false);
  }
  for (const {actor,cart,slot} of [...cast,...displaced])
    place(server,actor,alongside(first.poses[cart],slot),false);
  for (const [i,copy] of copies.entries()) server.set(copy,"isDisabled",refs[i].disabled === true);
  overflow.create(group,wagons[0],first.poses.slice(2).map(location),first.horsePoses.slice(2).map(location));
  wagons.push(...overflow.ids(owner));
  teams.push(...(overflow.live.get(owner)?.teams ?? []));
  for (const {actor,cart,slot} of seats)
    place(server,actor,alongside(first.poses[cart],slot),false);
  const rig = {route,seats,wagons,teams,cast,displaced,bindings:copies,refs};
  server.setHelgenProcessionRoster(owner,frameRows(rig,first).map(row => row.id));
  return rig;
}

function frameRows(rig,frame,terminal = false) {
  const rows = [];
  const add = (id,pose) => rows.push({id,pos:pose[0],rot:pose[1]});
  for (const [i,cart] of rig.wagons.entries()) {
    add(cart,frame.poses[i]);
    add(rig.teams[i].horse,frame.horsePoses[i]);
    add(rig.teams[i].driver,frame.poses[i]);
  }
  for (const {actor,cart} of [...rig.cast,...rig.seats]) add(actor,frame.poses[cart]);
  for (const {actor,cart,slot} of rig.displaced) {
    const loc = (terminal ? landingAt : alongside)(frame.poses[cart],slot);
    rows.push({id:actor,pos:loc.pos,rot:loc.rot});
  }
  return rows;
}

module.exports = {refs,place,prepareProcession,frameRows,landingAt};
