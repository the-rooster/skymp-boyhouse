"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {NativeHelgenEncounters}=require("../../skymp5-server/ts/campaign/nativeHelgenEncounter");
const rows=require("../../skymp5-server/ts/campaign/nativeHelgenEncounterAliases.json");

function fixture() {
  const sockets=new Map(),runs={a:{},b:{}},sent=[];
  let now=1000,writes=0;
  const api={supportsAliasEncounters:user=>sockets.get(user)?.supports};
  const host={api,store:{data:{runs},change:edit=>{writes++;edit(runs);}},record:s=>s.member,
    now:()=>now,current:s=>sockets.get(s.user)===s,live:run=>Array.from(sockets.values()).filter(s=>s.run===run),
    send:(s,op,packet)=>sent.push({to:s.user,op,...packet})};
  const encounters=new NativeHelgenEncounters(host);
  function add(user,branch,run="a",supports=true) {
    const s={user,run,supports,member:{branch,witness:3},ready:true};
    sockets.set(user,s);return s;
  }
  function observe(s,stage,extra={}) {
    s.sample={world:0,cell:0x5de24,branch:s.member.branch,pos:[0,4736,394],stage,...extra};s.sampleAt=now;
    encounters.observe(s);
  }
  return {add,observe,encounters,runs,sent,advance:n=>now+=n,writes:()=>writes};
}
test("the four authored first fight aliases only reach nearby armed players on their personal branch and in their party",()=>{
  assert.deepEqual(rows.map(r=>[r.branch,r.alias,r.base]),[[1,152,0x467bb],[1,170,0x5b205],[2,173,0xaafac],[2,174,0x6e21c]]);
  for (const row of rows) {
    const f=fixture(),source=f.add(0,row.branch),peer=f.add(1,row.branch);
    const opposite=f.add(2,3-row.branch),other=f.add(3,row.branch,"b"),old=f.add(4,row.branch,"a",false);
    const later=f.add(5,row.branch),lower=f.add(6,row.branch),far=f.add(7,row.branch);
    for (const s of [source,opposite,other,old]) f.observe(s,270);
    f.observe(peer,257);f.observe(later,305);f.observe(lower,270,{pos:[0,4736,-128]});f.observe(far,270,{pos:[5000,4736,384]});
    const event={alias:row.alias,branch:row.branch,kind:"death"};
    f.encounters.packet(source,event);f.encounters.packet(source,event);
    assert.equal(f.writes(),1);assert.deepEqual(f.runs.a.barracksDeaths[row.branch],[row.alias]);
    assert.deepEqual(f.sent,[{to:0,op:"encounterState",...event}]);
    f.observe(peer,280);assert.equal(f.sent.at(-1).to,1);f.observe(peer,280);assert.equal(f.sent.length,2);
    const resumed=f.add(8,row.branch);f.observe(resumed,272);assert.equal(f.sent.at(-1).to,8);
  }
});
test("roster, phase, locality, freshness and identity all apply to original quest alias deaths",()=>{
  const f=fixture(),s=f.add(0,2),e={kind:"death",alias:173,branch:2};
  const hit=(fields={})=>f.encounters.packet(s,{...e,...fields});
  f.observe(s,258);hit();f.observe(s,280,{world:60});hit();f.observe(s,270,{cell:42});hit();
  f.observe(s,270,{pos:[0,4736,-128]});hit();f.observe(s,270,{pos:[2500,4736,384]});hit();
  f.observe(s,270);hit({ref:0xff000020});hit({alias:12});hit({alias:152,branch:1});hit({kind:"open"});
  f.advance(1501);hit();f.observe(s,305);hit();f.observe(s,260);hit();assert.equal(f.writes(),0);
  f.observe(s,270);s.supports=false;hit();s.supports=true;s.member.witness=4;hit();assert.equal(f.writes(),0);
  s.member.witness=3;f.observe(s,260);hit();assert.equal(f.writes(),1,"the key pickup can report 260 after combat begins");
});
