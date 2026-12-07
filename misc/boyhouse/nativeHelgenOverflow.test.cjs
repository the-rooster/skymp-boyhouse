const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../../skymp5-client'),ts=require(require.resolve('typescript',{paths:[root]}));
function load(file,deps={}){
  const module={exports:{}},source=ts.transpileModule(fs.readFileSync(path.join(root,'src/campaign',file),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(source,{module,exports:module.exports,require:k=>deps[k],Date});
  return module.exports;
}
const overflow=load('nativeHelgenOverflow.ts');
function fixture(){
 const requests=[],log=[],state={status:'sampling road',seats:[],horses:[],carts:[]};
 const sp={writeLogs:(a,b,s)=>log.push(s),updateNativeHelgenVisuals:mask=>(requests.push(mask),state)};
 return {render:new overflow.NativeHelgenOverflow(sp),sp,requests,state,log};
}
test('the first three peers use the original wagon and only actual remaining party members select display seats',()=>{
 const f=fixture();f.render.update(12,new Set([0]));f.render.frame();assert.deepEqual(f.requests,[]);
 f.render.update(15,new Set([0,2,-1,28,1.25]));
 f.state.seats=[{index:0,x:100,y:200,visible:true},{index:1,x:0,y:0,visible:true},
   {index:2,x:100,y:0,visible:false},{index:28,x:0,y:0,visible:true}];
 assert.deepEqual(Array.from(f.render.frame(),s=>s.index),[0]);assert.deepEqual(f.requests,[5]);
 f.render.frame();assert.equal(f.log.length,1);
 f.render.update(50,new Set([0]));f.render.retire();assert.deepEqual(f.requests,[5,5,0]);
});
test('32 members select exactly 28 rendering slots, cleanup cancels queued work across an original game load',()=>{
 const f=fixture(),guests=new Set(Array.from({length:28},(_,i)=>i));
 f.render.update(15,guests);f.render.frame();assert.equal(f.requests[0],0xfffffff);
 f.render.forgetWorld();f.render.frame();assert.deepEqual(f.requests,[0xfffffff,0]);assert.equal(f.render.active,false);
});
test('fifth peer label follows its actual projected display head without any gameplay reference or NPC spawn',()=>{
 const f=fixture(),positions=[],labels=[],removed=[];
 Object.assign(f.sp,{
   Actor:{from:()=>null},Game:{getFormEx:()=>null},getTextsVisibility:()=> 'inheritBrowser',setTextsVisibility(){},
   createText:(x,y,name)=>{labels.push([x,y,name]);return 0;},setTextPos:(id,x,y)=>positions.push([id,x,y]),destroyText:id=>removed.push(id)
 });
 const {NativeHelgenPeers}=load('nativeHelgenPeers.ts',{'./nativeHelgenOverflow':overflow,'../sync/appearance':{},'../sync/movementApply':{},
   '../../../skymp5-server/ts/campaign/nativeHelgenPeerVisuals':require('../../skymp5-server/ts/campaign/nativeHelgenPeerVisuals')});
 const party=Array.from({length:5},(_,i)=>({id:i+1,name:'Friend '+(i+1)}));
 const peers=new NativeHelgenPeers(f.sp,party,1,true);
 const s={stage:15,sit:3,world:60,cell:12,branch:0,completed:false,pos:[0,0,0],rot:[0,0,0]};
 peers.receive(5,1,s);peers.update({},s);
 f.state.status='visible';f.state.seats=[{index:0,x:300,y:150,visible:true}];peers.frame();
 assert.deepEqual(labels,[[300,150,'Friend 5']]);f.state.seats[0].x=400;peers.frame();
 assert.deepEqual(positions,[[0,400,150]]);f.state.seats[0].visible=false;peers.frame();
 assert.deepEqual(removed,[0]);peers.clear();assert.equal(f.requests.at(-1),0);
});
test('native overflow display never constructs TES forms, attaches scripts, manipulates collision or advances a game actor',()=>{
 const native=fs.readFileSync(path.resolve(root,'../skyrim-platform/src/platform_se/skyrim_platform/HelgenVisualApi.h'),'utf8');
 for(const mutator of ['PlaceAtMe','SetMotionType','TetherToHorse','SetPosition','SetCollision(','KeepOffsetFromActor','MoveRefrToPosition','SetCurrentStageID','CreateForm<'])
   assert.equal(native.includes(mutator),false,mutator);
 assert.ok(native.includes('mesh->parent || mesh->collisionObject || mesh->controllers'));
 assert.ok(native.includes('skin->bones==originalSkin->bones'));assert.ok(native.includes('tes->objRoot->AttachChild(scene.container.get())'));
});

