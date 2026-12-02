"use strict";
const {test}=require("node:test"), assert=require("node:assert/strict");
const {observeCombat}=require("../../skymp5-server/ts/campaign/nativeHelgenCombat");
test("each original enemy gets one target and nonlethal health within the witnessed party fight",()=>{
  const sent=[], sockets=[];let now=5000;
  const session={current:()=>true,record:s=>s.member,live:r=>sockets.filter(s=>s.run===r),now:()=>now,
    encounters:{inFirstFight:(s,b)=>s.sample.stage===270 && b===2},send:(s,op,data)=>sent.push({to:s.member.id,op,...data})};
  function add(id,branch=2,run=1){
    const socket={ready:true,seq:0,run,member:{id,branch,witness:3},sample:{world:0,cell:0x5de24,
      pos:[0,4736,393],branch,stage:270}};sockets.push(socket);return socket;
  }
  function observe(s,target,health=1,actor=-173){
    s.seq++;s.sampleAt=now;observeCombat(session,s,[{actor,target,health}]);
  }
  const owner=add(1),guest=add(2),opposite=add(3,1),outsider=add(4,2,2);
  observe(opposite,3);observe(outsider,4);observe(guest,2,0.85);assert.equal(sent.length,0);
  observe(owner,0x2bf9e);observe(guest,2,0.75);
  assert.deepEqual(sent.at(-1).states,[{actor:-173,owner:1,target:0x2bf9e,health:0.75}]);
  observe(owner,1);observe(guest,2);
  assert.equal(sent.at(-1).states[0].target,1);
  const n=sent.length;
  observe(owner,4);observe(guest,2);assert.equal(sent.length,n);
  now+=1500;observe(guest,2);assert.equal(sent.length,n);
  owner.sample.stage=320;observe(owner,1);assert.equal(sent.length,n);
  for(const s of [owner,guest]) {s.sample.pos=[-6991,-13060,-2140];s.sample.stage=400;}
  observe(owner,1,0.8,189178);observe(guest,2,0.7,189178);
  assert.deepEqual(sent.at(-1).states,[{actor:189178,owner:1,target:1,health:0.7}]);
  const m=sent.length;
  for(const id of [0xff000dd1,12345,-174.5,0]) {observe(owner,1,0.5,id);observe(guest,2,1,id);}
  assert.equal(sent.length,m);
});
