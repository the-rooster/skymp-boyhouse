const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../../skymp5-client'),ts=require(require.resolve('typescript',{paths:[root]}));
const code=ts.transpileModule(fs.readFileSync(path.join(root,'src/sync/appearance.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const maxFloat=Math.fround(3.4028234663852886e38);
function fixture(){
  const morphs=Array.from({length:19},(_,i)=>(i-9)/10);
  morphs[18]=maxFloat;
  const npc={getHairColor:()=>null,getSex:()=>0,getRace:()=>({getFormID:()=>0x13746}),getWeight:()=>75,
    getFaceTextureSet:()=>null,getNumHeadParts:()=>0,getName:()=>'Prisoner',getFaceMorph:i=>morphs[i],
    getFacePreset:i=>[1,-1,1,19][i]};
  const writes=[];
  const target={getFaceMorph:i=>morphs[i],setFaceMorph:(value,i)=>writes.push([i,value]),
    setWeight(){},setFaceTextureSet(){},setVoiceType(){},setFacePreset(){},setName(){}};
  const cast={from:x=>x},a={getBaseObject:()=>npc,getFormID:()=>0x14};
  const sp={ActorBase:cast,Race:cast,HeadPart:cast,TextureSet:cast,VoiceType:cast,
    Game:{getPlayer:()=>a,getNumTintMasks:()=>0,getFormEx:()=>null},
    TESModPlatform:{getSkinColor:()=>null,createNpc:()=>target,setNpcSex(){},setNpcSkinColor(){},
      setNpcHairColor(){},resizeHeadpartsArray(){}}};
  const mod={exports:{}};vm.runInNewContext(code,{exports:mod.exports,module:mod,require:()=>sp});
  return {a,npc,sp,morphs,writes,...mod.exports};
}
test('real vanilla FLT_MAX in NAM9 reserved slot becomes wire zero and is never written over the stock field',()=>{
  const f=fixture(),data=f.getAppearance(f.a);
  assert.equal(data.options.length,19);assert.equal(data.options[18],0);
  assert.deepEqual(Array.from(data.options.slice(0,18)),f.morphs.slice(0,18));
  f.applyAppearance(data);assert.equal(f.writes.length,18);assert.equal(f.writes.at(-1)[0],17);
  data.options[18]=maxFloat;f.writes.length=0;f.applyAppearance(data);assert.equal(f.writes.length,18);
});
test('legitimate reserved values and invalid true slider values are retained for normal validation',()=>{
  const f=fixture();f.morphs[18]=0.25;f.morphs[4]=maxFloat;
  const data=f.getAppearance(f.a);
  assert.equal(data.options[4],maxFloat);assert.equal(data.options[18],0.25);
  f.applyAppearance(data);assert.equal(f.writes.at(-1)[1],0.25);
});

test('conflicting war paints preserve the remote skin tint, rebuild only a generated base and leave the player alone',()=>{
  const f=fixture(),visible=0xff907860,pushed=[],ids=[],cleared=[];
  f.npc.getFormID=()=>7;
  Object.assign(f.sp.TESModPlatform,{
    clearTintMasks:actor=>cleared.push(actor),pushTintMask:(_actor,type,color,path)=>pushed.push([type,color,path]),
    setFormIdUnsafe:(base,id)=>ids.push([base,id])
  });
  const base={getFormID:()=>0xff000001};
  const actor={getFormID:()=>0xff000002,getBaseObject:()=>base};
  const tint=(texturePath,argb,type)=>({texturePath,argb,type});
  const data={tints:[tint('MaleHeadNordWarPaint.dds',visible,1),tint('MaleHeadWarPaint.dds',visible,1),
    tint('MaleHeadSkin.dds',visible,6),tint('Invisible.dds',0,4)]};
  f.applyTints(actor,data);
  assert.deepEqual(pushed,[[1,visible,'MaleHeadNordWarPaint.dds'],[6,visible,'MaleHeadSkin.dds']]);
  assert.deepEqual(ids,[[base,7]]);assert.deepEqual(cleared,[actor]);
  f.applyTints(f.a,data);assert.deepEqual(cleared,[actor]);
  f.applyTints({...actor,getBaseObject:()=>f.npc},data);assert.equal(ids.length,1);
});

