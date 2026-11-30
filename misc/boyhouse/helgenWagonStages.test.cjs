const {test} = require("node:test");
const assert = require("node:assert/strict");
const {HelgenWagonStages} = require("../../skymp5-server/ts/campaign/helgenWagonStages");

function fixture() {
  const owner = 100, guest = 101, outsider = 102;
  const visits = new Map([
    [owner,{owner,area:"helgen"}], [guest,{owner,area:"helgen"}],
    [outsider,{owner:outsider,area:"helgen_cart_test"}],
  ]);
  const state = {time:0, ready:false, calls:[], stage:12, stages:[12], running:true, completed:false};
  const watcher = new HelgenWagonStages({visits, snapshot:() => ({leader:owner,members:[owner,guest]})}, {
    active:() => false,
    begin:actor => {state.calls.push(actor); if (!state.ready) throw Error("waiting for guest projection");},
  },actor => {assert.equal(actor,owner); return {quests:{"3372b:Skyrim.esm":state}};}, () => state.time);
  return {state,owner,watcher,visits};
}

test("original MQ101 seats start once after the owner's party is ready",() => {
  const {state,owner,watcher} = fixture();
  watcher.poll(); watcher.poll();
  assert.deepEqual(state.calls,[owner]);
  state.time += 1000; state.ready = true; watcher.poll();
  state.time += 6000; watcher.poll();
  assert.deepEqual(state.calls,[owner,owner]);
});

test("private seating requires the original recorded wagon stage before arrival",() => {
  for (const patch of [{running:false},{completed:true},{stage:0},{stage:39},{stage:50},{stages:[10]}]) {
    const {state,watcher} = fixture();
    Object.assign(state,{ready:true},patch);
    watcher.poll();
    assert.deepEqual(state.calls,[]);
  }
});

test("the solo stage observer only admits a specifically armed private rehearsal owner",() => {
  const owner = 200, guest = 201, visit = {owner,area:"helgen"};
  const authority = {visits:new Map([[owner,visit]]),snapshot:() => ({leader:null,members:[]})};
  const calls = [], carts = {active:() => false,begin:actor => calls.push(actor)};
  const journal = () => ({quests:{"3372b:Skyrim.esm":{running:true,stages:[12],stage:12}}});
  let clock = 0, armed = false;
  new HelgenWagonStages(authority,carts,journal).poll();
  const watcher = new HelgenWagonStages(authority,carts,journal,() => clock,actor => armed && actor === owner);
  watcher.poll();
  assert.deepEqual(calls,[]);
  armed=true; clock+=1000;
  authority.snapshot = () => ({leader:guest,members:[guest,owner]});
  watcher.poll();
  assert.deepEqual(calls,[]);
  authority.snapshot = () => ({leader:null,members:[]});
  clock+=1000; watcher.poll(); clock+=1000; watcher.poll();
  assert.deepEqual(calls,[owner]);
});
