"use strict";
// Four protocol-only riders for manual, single-renderer overflow acceptance.
// Run as the gamemode of a dedicated, disposable sqlite realm.
const fs=require("node:fs"), path=require("node:path");
const settings=JSON.parse(fs.readFileSync("server-settings.json","utf8"));
if (process.env.BOYHOUSE_NATIVE_HELGEN_OVERFLOW_FIXTURE!=="1" ||
    settings.boyhouseInstances?.nativeHelgenOverflow!==true || settings.databaseDriver!=="sqlite" ||
    path.basename(settings.databaseName)!=="native-helgen-overflow-fixture.sqlite3")
  throw Error("The native Helgen fixture requires its own opted-in sqlite realm.");

const server=globalThis.mp;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const send=(rider,body)=>rider.bot.send({t:1,contentJsonDump:JSON.stringify(body)});
const lobby=(rider,action,extra={})=>send(rider,{customPacketType:"boyhouse.lobby",version:1,action,...extra});
const native=(rider,op,data={})=>send(rider,{customPacketType:"boyhouse.nativeHelgen",version:1,
  token:rider.offer.token,run:rider.offer.run,op,...data});

async function launch(slot) {
  const rider={bot:server.createBot(true),seq:0,at:0,name:"QA rider "+slot,
    pos:[22400,-93900,13905],rot:[0,0,0],cell:0x92e1,world:60,stage:12,sit:3};
  await sleep(100);
  // Native enrollment survives a reboot. Each fresh rehearsal needs unused
  // synthetic profiles while previous players keep their original campaigns.
  const journal=path.resolve(settings.databaseName+".native-helgen","native-helgen-runs.json");
  const runs=fs.existsSync(journal)?JSON.parse(fs.readFileSync(journal,"utf8")).runs:{};
  const enrolled=new Set(Object.values(runs).flatMap(run=>run.members.map(m=>m.profile)));
  let profile=1207100000+slot;
  while (enrolled.has(profile)) profile+=10;
  send(rider,{customPacketType:"boyhouse.projection",action:"hello",protocolVersion:2,
    sessionId:"native-overflow-fixture-"+slot,nativeHelgenVersion:1,nativeHelgenOverflowVersion:1,nativeHelgenVisualOverflowVersion:1});
  send(rider,{customPacketType:"loginWithSkympIo",gameData:{profileId:profile}});
  for (;;) {
    for (const dump of rider.bot.pollCustomPackets()) {
      const msg=JSON.parse(dump);
      if (msg.customPacketType==="boyhouse.lobby" && msg.op==="state") {
        const self=msg.players.find(p=>p.id===msg.self);
        if (self && self.name!==rider.name && !rider.named) { rider.named=true;lobby(rider,"name",{name:rider.name}); }
        if (msg.inviteFrom && rider.invite!==msg.inviteFrom) {rider.invite=msg.inviteFrom;lobby(rider,"accept",{target:msg.inviteFrom});}
        rider.needsReady=Boolean(self?.leader && !self.ready);
        if (!self?.leader && !msg.inviteFrom) rider.invite=undefined;
      }
      if (msg.customPacketType==="boyhouse.lobby" && msg.op==="departed") rider.needsReady=false;
      if (msg.customPacketType!=="boyhouse.nativeHelgen") continue;
      if (msg.op==="offer" && msg.overflow && msg.visualOverflow && msg.party.length>=5 && msg.leader!==msg.self) {
        rider.offer=msg;native(rider,"ready");
      }
      if (!rider.offer || msg.run!==rider.offer.run || msg.token!==rider.offer.token) continue;
      if (msg.op==="start") rider.playing=true;
      if (msg.op==="peer" && msg.peer===rider.offer.leader && msg.world===60 && msg.stage<50) {
        // Echo this rider's own observer stream near the rendering player.
        // Keep the original seated cart/clocks entirely under Skyrim.
        Object.assign(rider,{pos:msg.pos,rot:msg.rot,cell:msg.cell,stage:msg.stage,sit:3});
      }
    }
    // Accepting another invite invalidates the whole party's readiness.
    if (rider.needsReady && Date.now()>=(rider.nextReady??0)) {
      rider.nextReady=Date.now()+350;
      lobby(rider,"ready",{ready:true});
    }
    if (rider.playing && Date.now()>=rider.at) {
      rider.at=Date.now()+250;
      native(rider,"observe",{seq:++rider.seq,stage:rider.stage,world:rider.world,cell:rider.cell,
        pos:rider.pos,rot:rider.rot,sit:rider.sit,completed:false,branch:0});
    }
    await sleep(35);
  }
}
setTimeout(()=>{ for(let i=1;i<=4;++i) launch(i).catch(error=>{console.error("QA rider failed",i,error);}); },500);
