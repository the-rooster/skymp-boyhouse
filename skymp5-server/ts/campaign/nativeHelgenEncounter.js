"use strict";
const rows = require("./nativeHelgenEncounterRefs.json");
const catalog = new Map(rows.map(row => [row.ref,row]));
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
  observe(socket) {
    const session=this.session;
    const sample=socket.sample, member=session.record(socket);
    if (!member || member.witness<3 || !sample || !socket.ready || !session.current(socket)) return;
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
