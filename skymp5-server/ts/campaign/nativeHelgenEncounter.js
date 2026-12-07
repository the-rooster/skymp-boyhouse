"use strict";
const rows = require("./nativeHelgenEncounterRefs.json");
const catalog = new Map(rows.map(row => [row.ref,row]));
const fightAliases = new Map(require("./nativeHelgenEncounterAliases.json").map(row => [row.alias,row]));
const KEEP = 0x5de24;
function compatible(sample, branch, row) {
  return sample && sample.world === 0 && sample.cell === KEEP && sample.stage >= 210 && sample.stage < 900 &&
    (branch === 1 || branch === 2) && sample.branch === branch && (!row.branch || row.branch === branch);
}
function near(a,b,distance) {
  return Array.isArray(a) && a.length === 3 && Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]) <= distance;
}

class NativeHelgenEncounters {
  constructor(session) { this.session=session; }
  inFirstRoom(socket,branch) {
    const s=socket.sample;
    return this.session.api?.supportsAliasEncounters?.(socket.user) &&
      s?.branch===branch && s.world===0 && s.cell===KEEP && s.stage>=250 && s.stage<300 &&
      Number.isFinite(socket.sampleAt) && this.session.now()-socket.sampleAt<=1500 &&
      Math.hypot(s.pos[0]-16,s.pos[1]-4736)<=2200 && Math.abs(s.pos[2]-395)<=280;
  }
  inFirstFight(socket,branch) {
    return socket.barracksBranch===branch && this.inFirstRoom(socket,branch);
  }
  observeAliases(socket,member) {
    const {session}=this, s=socket.sample;
    if (!session.api?.supportsAliasEncounters?.(socket.user)) return;
    // MQ101EnemyScript can report 280 on its own death event; acquiring the
    // officer's key can publish 260 afterwards. Track the actual combat
    // witness separately from the current numeric stage.
    if (s.world!==0 || s.cell!==KEEP || s.branch!==member.branch || s.stage>=300) socket.barracksBranch=undefined;
    else if ([270,272,275,280].includes(s.stage)) socket.barracksBranch=member.branch;
    const deaths=session.store.data.runs[socket.run].barracksDeaths?.[member.branch];
    if (!deaths || member.witness!==3 || !this.inFirstFight(socket,member.branch)) return;
    socket.barracksSent ??= new Set();
    for (const alias of deaths) {
      if (fightAliases.get(alias)?.branch!==member.branch || socket.barracksSent.has(alias)) continue;
      session.send(socket,"encounterState",{kind:"death",branch:member.branch,alias});
      socket.barracksSent.add(alias);
    }
  }
  aliasPacket(socket,packet) {
    const {session}=this, row=fightAliases.get(packet.alias), member=session.record(socket);
    if (!row || Object.hasOwn(packet,"ref") || packet.kind!=="death" || !socket.ready || !session.current(socket) ||
        member?.witness!==3 || row.branch!==member.branch || packet.branch!==member.branch ||
        !this.inFirstFight(socket,member.branch)) return;
    const current=session.store.data.runs[socket.run];
    if (!current.barracksDeaths?.[member.branch]?.includes(row.alias)) {
      session.store.change(runs=>{
        const run=runs[socket.run];
        run.barracksDeaths ??= {};
        (run.barracksDeaths[member.branch] ??= []).push(row.alias);
      });
    }
    for (const peer of session.live(socket.run)) this.observe(peer);
  }
  observe(socket) {
    const session=this.session;
    const sample=socket.sample, member=session.record(socket);
    if (!member || member.witness<3 || !sample || !socket.ready || !session.current(socket)) return;
    this.observeAliases(socket,member);
    const states=session.store.data.runs[socket.run].encounters?.[member.branch];
    if (!states) return;
    socket.encountersSent ??= new Set();
    for (const [ref,kind] of Object.entries(states)) {
      const row=catalog.get(Number(ref));
      if (!row || row.kind!==kind || !compatible(sample,member.branch,row) || !near(sample.pos,row.pos,2800)) continue;
      const key=member.branch+"-"+ref;
      if (socket.encountersSent.has(key)) continue;
      session.send(socket,"encounterState",{ref:row.ref,kind,branch:member.branch});
      socket.encountersSent.add(key);
    }
  }
  packet(socket,packet) {
    if (Object.hasOwn(packet,"alias")) { this.aliasPacket(socket,packet); return; }
    const session=this.session;
    const row=catalog.get(packet.ref);
    if (!row || row.kind!==packet.kind || !socket.ready || !session.current(socket)) return;
    const member=session.record(socket), branch=member?.branch;
    if (member?.witness!==3 || !compatible(socket.sample,branch,row) || packet.branch!==branch ||
        !Number.isFinite(socket.sampleAt) || session.now()-socket.sampleAt>1500 ||
        !near(socket.sample.pos,row.pos,row.kind==="open"?360:1800)) return;
    const run=session.store.data.runs[socket.run];
    if (run.encounters?.[branch]?.[row.ref]!==row.kind) {
      // A branch may witness one monotonic change per installed reference.
      // The same native record in a different branch has a separate history.
      session.store.change(runs=>{
        const r=runs[socket.run];
        r.encounters ??= {};
        r.encounters[branch] ??= {};
        r.encounters[branch][row.ref]=row.kind;
      });
    }
    for (const peer of session.live(socket.run)) this.observe(peer);
  }
}
module.exports={NativeHelgenEncounters};
