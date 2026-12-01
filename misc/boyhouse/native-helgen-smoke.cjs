"use strict";
// Real transport, addon and actor persistence. The quest observations here are
// fixtures; a Skyrim renderer is separately required to exercise the quest.
const assert=require("node:assert/strict");
const {writeSync}=require("node:fs");
module.exports=async function({server,packet,sleep}) {
  const users=[];
  const actorValues={level:3,health:110,stamina:110,magicka:100,healRate:0.7,magickaRate:3,staminaRate:5,
    healRateMult:100,magickaRateMult:100,staminaRateMult:100,healthPercentage:0.73,magickaPercentage:0.54,staminaPercentage:0.62};
  function checkValues(self) {
    const value=k=>self.props[k];
    for(const [key,n] of Object.entries(actorValues).filter(([k])=>k!=="level"))
      assert.ok(typeof value(key)==="number" && Math.abs(value(key)-n)<0.001,key+" expected "+n+" received "+value(key));
  }
  const overflow=process.env.BOYHOUSE_NATIVE_HELGEN==="overflow";
  const mixed=process.env.BOYHOUSE_NATIVE_HELGEN==="mixed";
  const returned=process.env.BOYHOUSE_NATIVE_HELGEN==="return";
  const savedPath=require("node:path").join(process.cwd(),"native-helgen-restart-proof.json");
  async function until(name,check) {
    const end=Date.now()+6000;
    while(Date.now()<end) {
      for(const p of users) {
        for(const raw of p.bot.pollCustomPackets(p.epoch)) {
          const m=JSON.parse(raw);
          if (m.customPacketType==="boyhouse.lobby" && m.op==="state") p.lobby=m;
          if (m.customPacketType==="boyhouse.instance") p.party=m.state;
          if (m.customPacketType==="boyhouse.nativeHelgen") {
            p.messages.push(m);
            if(m.op==="offer") p.offer=m;
          }
          if(m.customPacketType==="boyhouse.projection") {
            if (m.kind==="begin" && p.offer?.adoptionAck) assert.ok(p.messages.some(m=>m.op==="entered"));
            p.projection.push(m);
          }
        }
      }
      if(check()) return;
      await sleep(20);
    }
    throw Error("Missing "+name+"; packets: "+JSON.stringify(users.map(p=>[p.lobby?.error,p.messages.map(x=>[x.op,x.message]),p.projection.map(x=>x.kind)])));
  }
  const lobby=(p,action,data)=>packet(p.bot,{customPacketType:"boyhouse.lobby",version:1,action,...data});
  const send=(p,op,fields)=>packet(p.bot,{customPacketType:"boyhouse.nativeHelgen",version:1,token:p.offer.token,run:p.offer.run,op,...fields});
  const saw=(p,op)=>p.messages.some(m=>m.op===op);
  for(const profile of Array.from({length:overflow?32:3},(_,i)=>(mixed?87004:87001)+i)) {
    const bot=server.createBot(true);
    await sleep(75);
    const p={bot,user:bot.getUserId(),profile,messages:[],projection:[]};
    users.push(p);
    packet(bot,{customPacketType:"boyhouse.projection",protocolVersion:2,action:"hello",...(mixed&&profile===87004?{}:{nativeHelgenVersion:1,nativeHelgenRendezvousVersion:1,nativeHelgenNamingHeartbeatVersion:1,nativeHelgenAliasEncountersVersion:1}),...(overflow?{nativeHelgenOverflowVersion:1,nativeHelgenVisualOverflowVersion:1}:{}),sessionId:"real-mq101-"+profile});
    packet(bot,{customPacketType:"loginWithSkympIo",gameData:{profileId:profile}});
  }
  const [host,guest,outsider]=users;
  if (overflow) {
    await until("32-player lobby",()=>users.every(p=>p.lobby?.players.length===32));
    for(const guest of users.slice(1)) {
      lobby(host,"invite",{target:guest.lobby.self});
      await until("large party invite",()=>guest.lobby.inviteFrom===host.lobby.self);
      lobby(guest,"accept",{target:host.lobby.self});
      await until("large party membership",()=>host.lobby.players.find(p=>p.id===guest.lobby.self).leader===host.lobby.self);
      await sleep(160);
    }
    for(const p of users) lobby(p,"ready",{ready:true});
    await until("large lobby agreement",()=>host.lobby.players.every(p=>p.ready));
    lobby(host,"explore");
    await until("32 private opt-in offers",()=>users.every(p=>p.offer?.overflow && p.offer.visualOverflow));
    assert.equal(new Set(users.map(p=>p.offer.checkpointKey)).size,32);
    for(const p of users) {
      assert.equal(p.offer.run,host.offer.run);assert.equal(p.offer.party.length,32);
      send(p,"ready");
    }
    await until("32 native starts",()=>users.every(p=>saw(p,"start")));
    for (let seq=1;seq<=2;++seq) {
      for(const p of users) send(p,"observe",{stage:12,cell:50,world:60,pos:[22400,-93900,13905],rot:[0,0,0],sit:3,branch:0,completed:false,seq});
      await sleep(150);
    }
    await until("every rider observes 31 distinct authenticated peers",()=>users.every(p=>new Set(p.messages.filter(m=>m.op==="peer").map(m=>m.peer)).size===31));
    assert.ok(users.every(p=>!server.getUserActor(p.user)&&server.getGameplayBlocked(p.user)&&!p.projection.length));
    writeSync(1,"32 held native clients enrolled together and all 992 directed peer links were observed.\n");
    return;
  }
  if (returned) {
    const previous=JSON.parse(require("node:fs").readFileSync(savedPath,"utf8"));
    await until("returning survivor's normal lobby",()=>users.every(p=>p.lobby?.players?.length===3));
    for(const p of [host,guest]) {
      assert.equal(p.lobby.wagonOnboarding,false);
      assert.equal(p.offer,undefined);
      lobby(p,"ready",{ready:true});
      lobby(p,"explore");
      await until("saved survivor baseline",()=>p.projection.some(m=>m.kind==="baseline"));
      const baseline=JSON.parse(p.projection.filter(m=>m.kind==="baseline").map(m=>m.data).join(""));
      const actor=server.getUserActor(p.user);
      assert.equal(actor,previous[p.profile].actor);
      checkValues(baseline.messages[1]);
      assert.equal(server.get(actor,"appearance").name,"Cave survivor");
      assert.equal(server.get(actor,"inventory").entries[0].count,17);
      const keys=baseline.messages.flatMap(m=>(m.customPropsJsonDumps??[]).filter(d=>d.propName==="nativeHelgenCheckpointKey").map(d=>[m.isMe,JSON.parse(d.propValueJsonDump)]));
      assert.deepEqual(keys,[[true,previous[p.profile].key]]);
    }
    writeSync(1,"Both cave survivors restored exact actors, loot and self-only save keys after a server restart.\n");
    return;
  }
  await until("rosters",()=>users.every(p=>p.lobby?.players.length===3));
  assert.ok(users.every(p=>p.lobby.nativeHelgen));
  lobby(host,"invite",{target:guest.lobby.self});
  await until("invite",()=>guest.lobby.inviteFrom===host.lobby.self);
  lobby(guest,"accept",{target:host.lobby.self});
  await until("group",()=>host.lobby.players.find(p=>p.id===guest.lobby.self).leader===host.lobby.self);
  for(const rider of [host,guest]) lobby(rider,"ready",{ready:true});
  await until("ready",()=>host.lobby.players.filter(p=>p.ready).length===2);
  lobby(host,"explore");
  const riders=mixed?[guest]:[host,guest];
  await until("offers",()=>riders.every(p=>p.offer));
  if (mixed) {
    await until("preexisting veteran at saved location",()=>host.projection.some(m=>m.kind==="baseline"));
    const actor=server.getUserActor(host.user);
    assert.equal(host.offer,undefined);
    assert.equal(server.get(actor,"appearance").name,"Established before native Helgen");
    assert.deepEqual(server.get(actor,"pos"),[10101,-82222,8011]);
    assert.equal(server.get(actor,"inventory").entries[0].count,41);
    assert.ok(!server.get(actor,"private.boyhouse.nativeHelgenImport"));
  } else {
  assert.equal(host.offer.aliasEncounters,true);assert.equal(guest.offer.aliasEncounters,true);
  assert.equal(host.offer.namingHeartbeat,true);assert.equal(guest.offer.namingHeartbeat,true);
  assert.equal(host.offer.namingRendezvous,true);assert.equal(guest.offer.namingRendezvous,true);
  assert.equal(host.offer.run,guest.offer.run);
  assert.notEqual(host.offer.checkpointKey,guest.offer.checkpointKey);
  assert.notEqual(host.offer.token,guest.offer.token);
  }
  for(const rider of riders) send(rider,"ready");
  await until("native start",()=>riders.every(p=>saw(p,"start")));
  const route=[[12,60,1,[22400,-93900,13905]],[50,60,2,[15100,-81340,8212]],[210,0,0x5de24,[1900,3731,-126]],[900,60,3,[12772,-72186,6067]]];
  for(const [i,[stage,world,cell,pos]] of route.entries()) {
    for(const p of riders) send(p,"observe",{seq:(i+1)*10,stage,world,cell,pos,rot:[0,0,72],sit:0,completed:i===3,branch:i>=2?1:0});
    await until("checkpoint "+i,()=>riders.every(p=>p.messages.some(m=>m.op==="checkpoint"&&m.checkpoint===i+1)));
    if (i===1 && !mixed) {
      send(host,"named");
      await until("server heartbeat while waiting for the second name",()=>saw(host,"namedPending"));
      assert.ok(!saw(host,"namedRelease") && !saw(guest,"namedRelease"));
      send(guest,"named");
      await until("both names confirmed",()=>saw(host,"namedRelease") && saw(guest,"namedRelease"));
      assert.ok(!saw(outsider,"namedRelease"));
    }
    if (i===2 && !mixed) {
      send(host,"encounter",{kind:"death",ref:380653,branch:1});
      await until("two survivors share a Keep defeat",()=>[host,guest].every(p=>p.messages.some(m=>m.op==="encounterState"&&m.ref===380653&&m.branch===1)));
      assert.equal(saw(outsider,"encounterState"),false);
      await sleep(100);
      const room={stage:270,cell:0x5de24,world:0,pos:[0,4736,390],rot:[0,0,72],seq:31,sit:0,branch:1,completed:false};
      send(host,"observe",room);
      await until("host enters the authored first fight",()=>guest.messages.some(m=>m.op==="peer" && m.stage===270));
      send(host,"encounter",{kind:"death",alias:152,branch:1});
      const aliasState=p=>p.messages.some(m=>m.op==="encounterState" && m.kind==="death" && m.alias===152 && m.ref===undefined);
      await until("first fight death committed by alias",()=>aliasState(host));
      assert.ok(!aliasState(guest),"partner has not yet reached the fight");
      send(guest,"observe",room);
      await until("partner reaches their own original first fight",()=>aliasState(guest));
      assert.equal(saw(outsider,"encounterState"),false);
    }
    await sleep(100);
  }
  if (!mixed) assert.ok(saw(host,"peer")||saw(guest,"peer"));
  assert.ok([...riders,outsider].every(p=>!p.projection.length&&!server.getUserActor(p.user)&&server.getGameplayBlocked(p.user)));
  assert.equal(outsider.messages.length,0);
  const inventory={entries:[{baseId:15,count:17}]},appearance={name:"Cave survivor",raceId:0x13746,isFemale:false,weight:50,
    hairColor:0,skinColor:0,headpartIds:[],headTextureSetId:0,options:Array(19).fill(0),presets:Array(4).fill(0),tints:[]};
  const character={appearance,inventory,equipment:{inv:inventory,numChanges:0},spells:[77772],actorValues};
  send(riders[0],"escape",{character:{...character,spells:[0xffffffff]}});
  await until("rejected out-of-scope spell",()=>saw(riders[0],"error"));
  for(const rider of [...riders].reverse()) {
    send(rider,"escape",{character});
    await until("validated native escape",()=>saw(rider,"adopt"));
    if (rider===guest && !mixed) {
      const temp=server.createActor(0,[22400,-93900,13905],0,60,rider.profile,true);
      server.set(temp,"appearance",{...appearance,name:"Simulated existing character"});
      send(rider,"adopted");
      await until("native rejected an occupied import and kept session",()=>saw(rider,"adoptFailed"));
      assert.equal(server.getUserActor(rider.user),0);
      assert.equal(server.getGameplayBlocked(rider.user),true);
      assert.equal(server.get(temp,"appearance").name,"Simulated existing character");
      assert.ok(!saw(rider,"entered"));
      server.set(temp,"appearance",null);
      const oldOffer=rider.offer;
      rider.bot.destroy();
      await sleep(300);
      rider.bot=server.createBot(true);
      await sleep(100);
      rider.user=rider.bot.getUserId();rider.offer=undefined;rider.messages=[];
      packet(rider.bot,{customPacketType:"boyhouse.projection",protocolVersion:2,action:"hello",
        nativeHelgenVersion:1,sessionId:"retry-escape-after-failure"});
      packet(rider.bot,{customPacketType:"loginWithSkympIo",gameData:{profileId:rider.profile}});
      await until("same escape checkpoint across a failed import and reconnect",()=>rider.offer);
      assert.equal(rider.offer.checkpoint,4);assert.equal(rider.offer.run,oldOffer.run);
      assert.equal(rider.offer.checkpointKey,oldOffer.checkpointKey);assert.notEqual(rider.offer.token,oldOffer.token);
      send(rider,"ready");await until("resume escaped character",()=>saw(rider,"start"));
      send(rider,"escape",{character});await until("recover accepted character",()=>saw(rider,"adopt"));
    }
    send(rider,"adopted");
    await until("normal projection",()=>rider.projection.some(m=>m.kind==="begin"));
    const actor=server.getUserActor(rider.user);
    assert.ok(actor);
    assert.deepEqual(server.get(actor,"appearance"),appearance);
    assert.deepEqual(server.get(actor,"inventory"),inventory);
    assert.equal(server.get(actor,"private.boyhouse.nativeHelgenImport"),rider.offer.run);
    assert.deepEqual(server.get(actor,"pos"),route[3][3]);
    const chunks=rider.projection.filter(m=>m.kind==="baseline").map(m=>m.data??m.chunk??m);
    assert.ok(JSON.stringify(chunks).includes("nativeHelgenCheckpointKey"));
    checkValues(JSON.parse(chunks.join("")).messages[1]);
  }
  assert.equal(server.getUserActor(outsider.user),0);
  if (mixed) {
    for (const p of [host,guest]) {
      const begin=p.projection.find(m=>m.kind==="begin");
      p.epoch=begin.token;
      packet(p.bot,{customPacketType:"boyhouse.projection",protocolVersion:2,action:"ack",
        sessionId:begin.sessionId,sequence:begin.sequence,token:begin.token});
    }
    await until("mixed players released",()=>[host,guest].every(p=>!server.getGameplayBlocked(p.user)));
    for (const p of [host,guest]) p.bot.send({t:34,epoch:p.epoch,message:{t:1,contentJsonDump:JSON.stringify({customPacketType:"boyhouse.instance",action:"status"})}});
    await until("restored mixed world party",()=>[host,guest].every(p=>p.party?.members.length===2));
    assert.equal(guest.party.leader,server.getUserActor(host.user));
    writeSync(1,"Legacy veteran remained at saved location with old client; newcomer joined the original leader after native escape.\n");
    return;
  }
  const veteran=server.createActor(0,[10101,-82222,8011],0,60,87004,true);
  server.set(veteran,"appearance",{...appearance,name:"Established before native Helgen"});
  server.set(veteran,"inventory",{entries:[{baseId:15,count:41}]});
  server.setRaceMenuOpen(veteran,false);
  require("node:fs").writeFileSync(savedPath,JSON.stringify(Object.fromEntries([host,guest].map(p=>[p.profile,{actor:server.getUserActor(p.user),key:p.offer.checkpointKey}]))));
  await sleep(2200);
  writeSync(1,"Native MQ101 held three clients, relayed a private pair, validated and adopted both at the cave exit.\n");
};
