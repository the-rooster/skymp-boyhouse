"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {randomBytes} = require("node:crypto");
const {isDeepStrictEqual}=require("node:util");

const {validateAppearance,validateCharacter}=require("./nativeHelgenCharacter");
const {NativeHelgenEncounters}=require("./nativeHelgenEncounter");
const {observeCombat}=require("./nativeHelgenCombat");
const {validPeerGear,isPeerAction}=require("./nativeHelgenPeerVisuals");
const limits=require("./nativeHelgenLoot.json");

const channel = "boyhouse.nativeHelgen";
const token = () => randomBytes(16).toString("hex");
const validToken = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const keep = 0x5de24, tamriel = 0x3c;
const exit = [12771.97,-72186.10,6067.12];
const stages = new Set([0,2,3,5,6,7,8,9,10,12,14,15,20,22,25,26,27,28,30,32,35,37,39,40,41,42,43,45,46,50,52,54,56,58,60,62,64,65,67,70,75,80,81,82,84,85,90,95,97,98,99,100,120,130,140,145,150,160,180,190,195,200,202,210,220,240,250,252,255,256,257,258,260,265,267,268,270,272,275,280,285,290,292,300,305,310,315,317,318,320,340,350,360,365,368,370,380,390,395,400,450,460,470,480,485,490,500,550,560,600,630,650,700,705,710,720,725,730,750,760,780,800,900,1000]);
const distance = (a,b) => Math.hypot(...a.map((v,i)=>v-b[i]));
const vector = (v,limit) => Array.isArray(v) && v.length===3 && v.every(n=>Number.isFinite(n) && Math.abs(n)<=limit);
const band = p => p.world===0 ? "keep" : p.stage<50 ? "ride" : p.stage<150 ? "execution" : p.stage<900 ? "escape" : "outside";

function together(a,b) {
  return a && b && a.world===b.world && (a.world===tamriel || a.cell===b.cell) &&
    (!a.branch || !b.branch || a.branch===b.branch) && band(a)===band(b) && distance(a.pos,b.pos)<8192;
}

function observations(packet) {
  const {stage,cell,world,pos,rot,sit,completed} = packet;
  if (!stages.has(stage) || !Number.isSafeInteger(cell) || cell<=0 || cell>0xffffff ||
      !(world===tamriel || (world===0 && cell===keep)) || typeof completed!=="boolean" ||
      !Number.isInteger(sit) || sit<0 || sit>4 || !vector(pos,250000) || !vector(rot,360)) return;
  if (world===tamriel && distance(pos,[20200,-80200,8500])>29000) return;
  const branch=packet.branch??0;
  if (![0,1,2].includes(branch)) return;
  return {stage,cell,world,pos,rot,sit,completed,branch,
    ...(typeof packet.drawn === "boolean" ? {drawn:packet.drawn} : {})};
}

// Identity and coarse quest witnesses survive a process restart. Each atomic
// snapshot covers the whole admission decision; socket credentials and high
// frequency actor poses are deliberately transient.
class NativeHelgenStore {
  constructor(directory) {
    this.file=path.join(directory,"native-helgen-runs.json");
    fs.mkdirSync(directory,{recursive:true});
    this.data={version:1,runs:{}};
    if (fs.existsSync(this.file)) {
      const saved=JSON.parse(fs.readFileSync(this.file,"utf8"));
      if (saved?.version!==1 || !saved.runs || Array.isArray(saved.runs)) throw Error("Invalid native Helgen run store");
      this.data=saved;
    }
  }
  change(edit) {
    const next=structuredClone(this.data);
    edit(next.runs);
    const tmp=this.file+"."+token()+".tmp";
    try {
      const fd=fs.openSync(tmp,"wx",0o600);
      try { fs.writeFileSync(fd,JSON.stringify(next)); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(tmp,this.file);
      this.data=next;
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
}

class NativeHelgen {
  constructor(api, store, now=()=>performance.now(), wallNow=Date.now) {
    this.api=api;
    this.store=store;
    this.now=now;
    this.wallNow=wallNow;
    this.namingAbsentSince=new Map();
    this.encounters=new NativeHelgenEncounters(this);
    this.sockets=new Map();
    this.byProfile=new Map();
    for (const [run,session] of Object.entries(store.data.runs)) {
      if (!validToken(run) || !Array.isArray(session.members)) throw Error("Invalid native Helgen run");
      for (const member of session.members) {
        if (!validToken(member.key) || this.byProfile.has(member.profile)) throw Error("Duplicate or invalid native Helgen enrollment");
        this.byProfile.set(member.profile,run);
      }
    }
  }
  enrolled(profile) { return this.byProfile.has(profile); }
  record(s) { return this.store.data.runs[s.run].members.find(m=>m.profile===s.profile); }
  current(s) { return this.sockets.get(s.user)===s && s.connected() && !this.api.actor(s.user); }
  send(s,op,fields={}) {
    if (this.current(s)) this.api.send(s.user,{customPacketType:channel,version:1,run:s.run,token:s.token,op,...fields});
  }
  live(run) { return [...this.sockets.values()].filter(s=>s.run===run && this.current(s)); }
  begin(members,partyProfiles=members.map(m=>m.profile)) {
    if (members.length>32) throw Error("The community server supports up to 32 players.");
    const overflow=members.length>4;
    if (overflow && !this.api.overflow) throw Error("The original Helgen wagons seat up to four players together. Start in separate groups and meet at the cave exit.");
    if (overflow && members.some(m=>!this.api.supportsOverflow(m.user)))
      throw Error("Every rider in a group of five or more needs the original Helgen convoy client.");
    if (!members.length || new Set(members.map(m=>m.profile)).size!==members.length ||
        members.some(m=>this.enrolled(m.profile) || !this.api.supports(m.user) || this.api.actor(m.user) || !this.api.connected(m.user)))
      throw Error("Every new rider needs the current original Helgen client and a live lobby connection.");
    const namingRendezvous=this.api.namingRendezvous && members.length>1 &&
      members.every(m=>this.api.supportsNamingRendezvous(m.user));
    const namingHeartbeat=namingRendezvous && members.every(m=>this.api.supportsNamingHeartbeat?.(m.user));
    const run=token();
    const rows=members.map((m,i)=>({id:i+1,profile:m.profile,name:m.name,key:token(),witness:0}));
    this.store.change(runs=>{runs[run]={started:false,members:rows,partyProfiles,...(namingHeartbeat?{namingHeartbeat:true}:{}),...(namingRendezvous?{namingRendezvous:true}:{}),...(overflow?{overflow:true}:{})};});
    for(const m of members) this.byProfile.set(m.profile,run);
    for(const m of members) this.attach(m);
  }
  attach(member) {
    const run=this.byProfile.get(member.profile);
    if (!run || this.api.imported(member.profile)===run) return false;

    const previous=[...this.sockets.values()].find(s=>s.profile===member.profile);
    if (previous && this.current(previous) && previous.user!==member.user) throw Error("This native Helgen participant is already connected.");
    if (previous) this.sockets.delete(previous.user);
    const s={run,user:member.user,profile:member.profile,spawn:member.spawn,connected:this.api.capture(member.user),
      token:token(),seq:0,ready:false,next:0};
    this.sockets.set(s.user,s);
    if (this.api.hasHello?.(s.user)) this.hello(s.user);
    else this.offer(s);
    return true;
  }
  offer(s) {
    if (s.offered || !this.api.supports(s.user) || (this.store.data.runs[s.run].overflow && !this.api.supportsOverflow(s.user))) return;
    s.offered=true;
    const session=this.store.data.runs[s.run], row=this.record(s);
    const rendezvous=session.namingRendezvous && this.api.supportsNamingRendezvous(s.user);
    this.send(s,"offer",{...(rendezvous && session.namingHeartbeat && this.api.supportsNamingHeartbeat?.(s.user)?{namingHeartbeat:true}:{}),...(rendezvous?{namingRendezvous:true,named:!!row.named,namingReleased:!!session.namingReleased}:{}),self:row.id,leader:session.members[0].id,party:session.members.map(({id,name})=>({id,name})),
      combatVersion:1,adoptionAck:true,...(this.api.supportsAliasEncounters?.(s.user)?{aliasEncounters:true}:{}),...(session.overflow ? {overflow:true,visualOverflow:true} : {}),checkpointKey:row.key,resume:session.started,checkpoint:row.witness});
    return true;
  }
  hello(user) {
    const s=this.sockets.get(user);
    if (!s || !this.current(s)) return;
    if (!this.api.supports(user) || (this.store.data.runs[s.run].overflow && !this.api.supportsOverflow(user))) {
      this.api.reject(user,"Update the multiplayer client to resume the original Helgen campaign.");
      return;
    }
    this.offer(s);
  }
  checkpointKey(profile,receipt) {
    const run=this.byProfile.get(profile);
    if (!run || run!==receipt) return;
    return this.store.data.runs[run].members.find(m=>m.profile===profile).key;
  }
  disconnect(user) {
    const s=this.sockets.get(user);
    if (!s) return;
    this.sockets.delete(user);
    for (const peer of this.live(s.run)) this.send(peer,"peerLeft",{peer:this.record(s).id});
  }
  sendLook(source,viewer) {
    if (!source.appearance || !together(source.sample,viewer.sample) || this.now()-viewer.sampleAt>1500) return;
    const id=this.record(source).id;
    this.send(viewer,"peerAppearance",{peer:id,appearance:source.appearance,armor:source.armor,
      ...(source.gear ? {gear:source.gear} : {})});
    if (source.gear) (viewer.gearSeen??=new Map()).set(id,source.gear);
    viewer.namedLooks?.add(id);
  }
  startWhenReady(run,allowAbsent=false) {
    const session=this.store.data.runs[run], connected=this.live(run);
    if (session.started || !connected.length || connected.some(s=>!s.ready)) return;
    if (connected.length!==session.members.length && (!allowAbsent ||
        connected.some(s=>this.now()-s.readyAt<30000))) return;
    this.store.change(runs=>{runs[run].started=true;});
    for (const peer of connected) this.send(peer,"start");
  }
  named(s) {
    const session=this.store.data.runs[s.run], member=this.record(s);
    if (!session.namingRendezvous || !this.api.supportsNamingRendezvous(s.user) || member.witness<2) return;
    if (session.namingReleased) { this.send(s,"namedRelease"); return; }
    if (!member.named) {
      this.store.change(runs=>{
        const run=runs[s.run];
        run.members.find(m=>m.profile===s.profile).named=true;
        run.firstNamedAt ??= this.wallNow();
      });
    }
    this.releaseNamingWhenReady(s.run);
    if (this.store.data.runs[s.run].namingHeartbeat && !this.store.data.runs[s.run].namingReleased &&
        this.api.supportsNamingHeartbeat?.(s.user) && (s.nextPending===undefined || this.now()>=s.nextPending)) {
      this.send(s,"namedPending");
      s.nextPending=this.now()+2500;
    }
  }
  releaseNamingWhenReady(run) {
    const session=this.store.data.runs[run];
    if (!session.namingRendezvous || session.namingReleased || session.firstNamedAt===undefined) return;
    const connected=this.live(run), pending=session.members.filter(m=>!m.named);
    // Give disconnected peers a short chance to rejoin. A participant who
    // reconnects with an older client continues the original native scene.
    const pendingHere=pending.filter(m=>connected.some(s=>s.profile===m.profile &&
      (!s.offered || this.api.supportsNamingRendezvous(s.user))));
    const now=this.wallNow();
    if (pendingHere.length) this.namingAbsentSince.delete(run);
    else if (pending.length && !this.namingAbsentSince.has(run)) this.namingAbsentSince.set(run,now);
    if (pending.length && (session.namingHeartbeat || now-session.firstNamedAt<120000) &&
        (pendingHere.length || now-this.namingAbsentSince.get(run)<10000)) return;
    this.store.change(runs=>{runs[run].namingReleased=true;});
    this.namingAbsentSince.delete(run);
    for (const s of connected) if (s.ready && this.api.supportsNamingRendezvous(s.user)) this.send(s,"namedRelease");
  }
  poll() {
    // Everyone committed at the lobby. If a connection disappears before
    // Skyrim's title menu is ready, allow present members to leave the menu
    // after a grace period. The missing member can rejoin the same run later.
    const runs=new Set([...this.sockets.values()].map(s=>s.run));
    for (const run of runs) {
      if (this.store.data.runs[run].started) this.releaseNamingWhenReady(run);
      else this.startWhenReady(run,true);
    }
  }
  packet(user,p) {
    const s=this.sockets.get(user);
    if (!s || !this.current(s) || p.version!==1 || p.run!==s.run || p.token!==s.token) return;
    const session=this.store.data.runs[s.run];
    if (p.op==="ready") {
      const wasReady=s.ready; s.ready=true;
      if (!wasReady) s.readyAt=this.now();
      if (!session.started) {
        this.startWhenReady(s.run);
      } else if (!wasReady) {
        this.send(s,"start");
        if (session.namingReleased && this.api.supportsNamingRendezvous(s.user)) this.send(s,"namedRelease");
      }
      return;
    }
    if (!s.ready || !session.started) return;
    const member=this.record(s);
    if (p.op==="gear") {
      const now=this.now();
      if (now<(s.nextGear??0)) return;
      s.nextGear=now+150;
      if (!validPeerGear(p.gear,this.api.recordType)) return;
      const {worn,left,leftSpell,rightSpell}=p.gear, gear={worn,left,leftSpell,rightSpell};
      if (!isDeepStrictEqual(s.gear,gear)) s.gear=gear;
      return;
    }
    if (p.op==="action") {
      const now=this.now();
      if (!isPeerAction(p.name) || !Number.isSafeInteger(p.id) || p.id<=(s.lastAction??0) ||
          !s.sample || s.sample.stage<50 || now-s.sampleAt>1500) return;
      // Preserve a quick press/release or dual swing, while bounding fanout.
      s.actionTimes=(s.actionTimes||[]).filter(t=>now-t<1000);
      if (s.actionTimes.length>=16) return;
      s.actionTimes.push(now); s.lastAction=p.id;
      for (const peer of this.live(s.run)) {
        if (peer===s || !peer.ready || !peer.visible?.has(member.id) ||
            now-peer.sampleAt>1500 || !together(s.sample,peer.sample)) continue;
        this.send(peer,"peerAction",{peer:member.id,id:p.id,name:p.name});
      }
      return;
    }
    if (p.op==="named") { this.named(s); return; }
    if (p.op==="encounter") { this.encounters.packet(s,p); return; }
    if (p.op==="appearance" || p.op==="escape" || p.op==="adopted") {
      try {
        if (p.op==="appearance") {
          if (s.appearance) return;
          const appearance=validateAppearance(p.appearance,this.api.recordType,limits);
          // Older clients consume only the starter armor subset. Unsupported
          // cosmetics must never prevent the named face reaching the party.
          s.armor=Array.isArray(p.armor) ? p.armor.slice(0,16).filter(id=>
            Number.isSafeInteger(id) && Object.hasOwn(limits.items,id) && this.api.recordType(id)==="ARMO") : [];
          s.appearance=appearance;
          for (const peer of this.live(s.run)) if (peer.visible?.has(member.id))
            this.sendLook(s,peer);
        } else if (p.op==="escape") {
          if (member.witness!==4 || !member.exit) throw Error("The native Helgen cave escape has not been observed.");
          if (!member.character?.actorValues) {
            const character=validateCharacter(p.character,this.api.recordType,limits);
            if (member.character) {
              // Upgrade an accepted but uncommitted escape from the initial
              // native pilot. Its committed appearance and items stay immutable.
              const {actorValues,...prior}=character;
              if (!isDeepStrictEqual(member.character,prior))
                throw Error("Resume the original escape checkpoint to recover the accepted character.");
            }
            this.store.change(runs=>{runs[s.run].members.find(m=>m.profile===s.profile).character=character;});
          }
          s.adopting=true;
          this.send(s,"adopt",{self:member.id});
        } else if (s.adopting && member.character) {
          const actor=this.api.adopt(s,member,session.partyProfiles);
          // The successful commit now has an actor, so ordinary held-packet
          // routing no longer applies. Deliver the signed acknowledgment
          // before the next projection poll can publish its first baseline.
          if (s.connected() && actor && this.api.actor(user)===actor && this.api.imported(s.profile)===s.run) {
            try { this.api.send(user,{customPacketType:channel,version:1,run:s.run,token:s.token,op:"entered",self:member.id}); }
            catch(error) { this.api.reject(user,"Reconnect to your saved Helgen survivor."); }
          }
          this.disconnect(user);
        }
      } catch(error) {
        const optional=p.op==="appearance";
        console.warn("Native Helgen "+p.op+" validation failed",s.user,error.message);
        this.send(s,optional?"appearanceRejected":p.op==="adopted"?"adoptFailed":"error",{self:member.id,message:error.message});
      }
      return;
    }
    if (p.op!=="observe" ||
        !Number.isSafeInteger(p.seq) || p.seq<=s.seq || this.now()<s.next) return;
    const sample=observations(p);
    if (!sample) return;
    s.seq=p.seq; s.sampleAt=this.now(); s.next=s.sampleAt+45; s.sample=sample;
    const row=this.record(s);
    // This is evidence of a local game, not a command to advance the
    // authoritative Papyrus journal. A return to the exterior alone is not an escape.
    let witness=row.witness;
    if (sample.world===tamriel && sample.stage>=10 && sample.stage<50) witness=Math.max(witness,1);
    if (witness>=1 && sample.world===tamriel && sample.stage>=50 && sample.stage<200) witness=Math.max(witness,2);
    if (witness>=2 && sample.cell===keep && sample.world===0 && sample.stage>=200) witness=Math.max(witness,3);
    if (witness>=3 && sample.world===tamriel && sample.completed && sample.stage>=900 && distance(sample.pos,exit)<4096) witness=4;
    if (witness>row.witness || (sample.branch && !row.branch)) {
      this.store.change(runs=>{
        const member=runs[s.run].members.find(m=>m.profile===s.profile);
        member.witness=witness;
        if (!member.branch && sample.branch) member.branch=sample.branch;
        if (witness===4) member.exit={pos:sample.pos,rot:sample.rot,branch:sample.branch || member.branch || 0};
      });
      this.send(s,"checkpoint",{checkpoint:witness,stage:sample.stage});
    }
    this.encounters.observe(s);
    observeCombat(this,s,p.combat);
    if (session.namingReleased && row.named && !s.namedLooks) s.namedLooks=new Set();
    for (const peer of this.live(s.run)) {
      if (peer===s || !peer.ready || !peer.sample) continue;
      const nearby=together(sample,peer.sample);
      if (nearby) {
        this.send(peer,"peer",{peer:row.id,seq:s.seq,...sample});
        if (!peer.visible?.has(row.id) || (peer.namedLooks && !peer.namedLooks.has(row.id))) this.sendLook(s,peer);
        if (s.gear && peer.gearSeen?.get(row.id)!==s.gear && this.now()-peer.sampleAt<=1500) {
          this.send(peer,"peerGear",{peer:row.id,gear:s.gear});
          (peer.gearSeen??=new Map()).set(row.id,s.gear);
        }
        // A named player can resume a genuinely paused local game with an
        // existing visibility entry whose first appearance arrived mid-menu.
        const peerId=this.record(peer).id;
        if (s.namedLooks && !s.namedLooks.has(peerId) && peer.appearance && this.now()-peer.sampleAt<=1500) {
          this.send(s,"peer",{peer:peerId,seq:peer.seq,...peer.sample});
          (s.visible ??= new Set()).add(peerId);
          this.sendLook(peer,s);
        }
      }
      else if (peer.visible?.has(row.id)) this.send(peer,"peerLeft",{peer:row.id});
      if (!peer.visible) peer.visible=new Set();
      if (nearby) peer.visible.add(row.id); else peer.visible.delete(row.id);
    }
  }
}
module.exports={NativeHelgen,NativeHelgenStore};
