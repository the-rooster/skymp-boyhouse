"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {NativeHelgen,NativeHelgenStore}=require("../../skymp5-server/ts/campaign/nativeHelgen");
function setup(t,enabled=true,legacy=-1,count=2) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bh-native-naming-"));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  let now=100000,optionalUser=legacy;
  const messages=[],members=Array.from({length:count},(_,user)=>({user,profile:700+user,name:"Prisoner "+user}));
  const api={namingRendezvous:enabled,supportsNamingRendezvous:u=>u!==optionalUser,supports:()=>true,
    connected:()=>true,capture:()=>()=>true,actor:()=>0,imported:()=>undefined,send:(user,p)=>messages.push({user,...p})};
  const create=()=>new NativeHelgen(api,new NativeHelgenStore(dir),()=>now,()=>now);
  let server=create();server.begin(members);
  const packets=(user,op)=>messages.filter(m=>m.user===user&&m.op===op);
  const offer=user=>packets(user,"offer").at(-1);
  const send=(user,op,extra={})=>server.packet(user,{...offer(user),op,...extra});
  members.forEach(m=>send(m.user,"ready"));
  function observe(user,seq,stage) {
    now+=100;
    send(user,"observe",{seq,stage,cell:111,world:60,sit:0,completed:false,pos:[20000,-80000,8500],rot:[0,0,0]});
  }
  return {packets,offer,send,observe,members,get server(){return server;},
    restart(){server=create();},connect(user){server.attach(members[user]);send(user,"ready");},
    older(user){optionalUser=user;},tick(ms){now+=ms;server.poll();}};
}
test("only newly enrolled groups with unanimous support and the setting opt into meeting after naming",t=>{
  for(const c of [setup(t,false),setup(t,true,1),setup(t,true,-1,1)]) {
    assert.equal(c.offer(0).namingRendezvous,undefined);c.send(0,"named");c.tick(150000);
    assert.equal(c.packets(0,"namedRelease").length,0);
    c.server.api.namingRendezvous=true;c.older(-1);c.restart();c.connect(0);assert.equal(c.offer(0).namingRendezvous,undefined);
  }
});
test("each authenticated rider confirms after native arrival; both release and reconnect replays",t=>{
  const c=setup(t);assert.equal(c.offer(0).namingRendezvous,true);
  c.send(0,"named");c.observe(1,1,15);c.observe(1,2,75);c.send(1,"named");
  c.send(0,"named",{token:c.offer(1).token});c.tick(3000);
  assert.equal(c.packets(1,"namedRelease").length,0);
  c.observe(0,1,15);c.observe(0,2,75);c.send(0,"named");
  assert.equal(c.packets(0,"namedRelease").length,1);assert.equal(c.packets(1,"namedRelease").length,1);
  c.tick(5000);assert.equal(c.packets(0,"namedRelease").length,1);
  c.send(0,"named");assert.equal(c.packets(0,"namedRelease").length,2);
  c.restart();c.connect(1);assert.equal(c.offer(1).namingReleased,true);
  assert.equal(c.offer(1).named,true);assert.equal(c.packets(1,"namedRelease").length,2);
});
test("a disconnected peer can rejoin during grace; a stalled peer cannot indefinitely hold the scene",t=>{
  const c=setup(t);
  c.observe(0,1,15);c.observe(0,2,75);c.send(0,"named");c.server.disconnect(1);
  c.tick(1);c.tick(9500);assert.equal(c.packets(0,"namedRelease").length,0);
  c.connect(1);c.tick(15000);assert.equal(c.packets(0,"namedRelease").length,0);
  c.restart();c.connect(0);c.connect(1);c.tick(95500);
  assert.equal(c.packets(0,"namedRelease").length,1);assert.equal(c.packets(1,"namedRelease").length,1);
});
test("an absent or downlevel returning peer releases the remaining named party after grace",t=>{
  for(const legacy of [false,true]) {
    const c=setup(t);c.observe(0,1,12);c.observe(0,2,75);c.send(0,"named");c.server.disconnect(1);
    if(legacy){c.older(1);c.connect(1);assert.equal(c.offer(1).namingRendezvous,undefined);}
    c.tick(500);c.tick(10000);assert.equal(c.packets(0,"namedRelease").length,1);
    assert.equal(c.packets(1,"namedRelease").length,0);
  }
});
