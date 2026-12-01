"use strict";
// Install only as the gamemode in a disposable copy. Read the expected
// classifications from the test invocation so real identities stay private.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const server=globalThis.mp,settings=JSON.parse(fs.readFileSync("server-settings.json"));
if (path.basename(settings.databaseName)!=="migration-fixture.sqlite3" || !process.env.BOYHOUSE_MIGRATION_CASES ||
    settings.listenHost!=="127.0.0.1") throw Error("Use an isolated native migration fixture database.");
const cases=JSON.parse(process.env.BOYHOUSE_MIGRATION_CASES);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function check(profile,kind){
  const actor=server.getActorsByProfileId(profile)[0];assert.ok(actor);
  const appearance=server.get(actor,"appearance"),inventory=server.get(actor,"inventory");
  const bot=server.createBot(true);await sleep(100);
  const send=body=>bot.send({t:1,contentJsonDump:JSON.stringify(body)});
  const messages=[];
  async function until(label,condition) {
    const end=Date.now()+6000;
    while(Date.now()<end){
      messages.push(...bot.pollCustomPackets().map(raw=>JSON.parse(raw)));
      if(condition())return;
      await sleep(35);
    }
    throw Error("Missing "+label+" for "+kind+"; "+JSON.stringify(messages.map(p=>[p.op,p.kind,p.error])));
  }
  send({customPacketType:"boyhouse.projection",protocolVersion:2,action:"hello",sessionId:"migration-"+profile,
    helgenCartVersion:2,helgenConvoyVersion:1,helgenProcessionVersion:2,...(kind==="native"?{nativeHelgenVersion:1}:{})});
  send({customPacketType:"loginWithSkympIo",gameData:{profileId:profile}});
  let lobby;
  await until("lobby",()=>lobby=messages.find(p=>p.customPacketType==="boyhouse.lobby" && p.op==="state"));
  assert.equal(lobby.wagonOnboarding,kind!=="return");assert.equal(server.getUserActor(bot.getUserId()),0);
  const action=(a,fields={})=>send({customPacketType:"boyhouse.lobby",version:1,action:a,...fields});
  action("ready",{ready:true});
  await until("ready",()=>messages.some(p=>p.op==="state"&&p.players?.some(row=>row.id===p.self&&row.ready)));
  action("explore");
  if(kind==="native"){
    await until("native admission",()=>messages.some(p=>p.op==="offer" && p.adoptionAck===true));
    assert.equal(server.getUserActor(bot.getUserId()),0);
  }else{
    await until("old character",()=>server.getUserActor(bot.getUserId())===actor);
    assert.ok(!messages.some(p=>p.op==="offer"));
  }
  assert.deepEqual(server.get(actor,"appearance"),appearance);assert.deepEqual(server.get(actor,"inventory"),inventory);
  assert.ok(!server.get(actor,"private.boyhouse.nativeHelgenImport"));
  fs.writeSync(1,"Preserved original actor, appearance and inventory for "+kind+" migration case.\n");
  bot.destroy();await sleep(120);
}
(async()=>{await sleep(500);for(const [profile,kind] of cases) await check(profile,kind);process.exit(0);})()
  .catch(error=>{fs.writeSync(2,error.stack+"\n");process.exit(1);});
