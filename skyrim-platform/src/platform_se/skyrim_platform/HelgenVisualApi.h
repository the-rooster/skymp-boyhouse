#pragma once

#include "NapiHelper.h"
#include <array>
#include <deque>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace HelgenVisualApi {
using Transform=RE::NiTransform;
using Object=RE::NiAVObject;
using Node=RE::NiNode;
using Ptr=RE::NiPointer<Object>;
constexpr std::array<std::uint32_t,7> roles={0xbb970,0xbb971,0x654f6,0x654ed,0x654f0,0x654ef,0x654ee};
constexpr float spacing=900.f;
struct Part { Ptr source; int parent; };
struct Source { std::vector<Part> parts; };
struct Display { std::vector<Ptr> nodes; };
struct Team { std::array<Display,7> displays; };
struct Sample { float path; std::array<std::vector<Transform>,7> local; };
struct Seat { int index; RE::NiPoint3 pos; float x,y; bool visible; };
struct Snapshot { std::string status; std::vector<Seat> seats; std::vector<RE::NiPoint3> horses,carts; };
inline struct Scene {
  std::array<Source,7> sources;
  std::array<Team,7> teams;
  std::deque<Sample> history;
  RE::NiPointer<Node> container;
  bool failed=false;
} scene;
inline std::mutex resultLock;
inline Snapshot result;
inline std::uint32_t wanted=0;
inline bool queued=false;
inline std::uint64_t stopSerial=0, handledStop=0;

inline void Reset()
{
  if (scene.container && scene.container->parent) scene.container->parent->DetachChild(scene.container.get());
  scene=Scene();
}
inline void ReadParts(Source& src,Object* original,int parent)
{
  if (!original || (!original->AsNode() && !original->AsGeometry())) return;
  if (src.parts.size()>=1050) throw std::runtime_error("Native carriage render hierarchy is too large");
  int index=static_cast<int>(src.parts.size());
  src.parts.push_back({Ptr(original),parent});
  if (auto node=original->AsNode())
    for (const auto& child:node->GetChildren()) if (child) ReadParts(src,child.get(),index);
}
inline Transform Blend(const Transform& a,const Transform& b,float u)
{
  Transform t;
  t.translate=a.translate+(b.translate-a.translate)*u;
  t.scale=a.scale+(b.scale-a.scale)*u;
  // Interpolate nearby measured bases; orthonormalize before skinning.
  RE::NiPoint3 axis[2];
  for (int i=0;i<2;i++) {
    const auto& l=a.rotate.entry[i]; const auto& r=b.rotate.entry[i];
    axis[i]={l[0]+(r[0]-l[0])*u,l[1]+(r[1]-l[1])*u,l[2]+(r[2]-l[2])*u};
  }
  axis[0].Unitize();
  auto z=axis[0].UnitCross(axis[1]); auto y=z.UnitCross(axis[0]);
  const RE::NiPoint3 basis[]={axis[0],y,z};
  for (int i=0;i<3;i++) {
    t.rotate.entry[i][0]=basis[i].x; t.rotate.entry[i][1]=basis[i].y; t.rotate.entry[i][2]=basis[i].z;
  }
  return t;
}
inline void Build(const Source& s,Display& d)
{
  // Construct an ordinary NiNode for each skeleton joint. Never copy a
  // source actor's AI, animation graph, ragdoll or collision hierarchy.
  RE::NiCloningProcess cp{}; cp.unk68={1.f,1.f,1.f};
  std::unordered_map<Object*,Object*> copies;
  d.nodes.resize(s.parts.size());
  for (size_t i=0;i<s.parts.size();i++) {
    auto* orig=s.parts[i].source.get();
    if (orig->AsNode()) {
      auto* n=Node::Create(); if (!n) throw std::runtime_error("Cannot allocate display joint");
      d.nodes[i]=Ptr(n); n->name=orig->name;
      cp.cloneMap.emplace(orig,n); copies.emplace(orig,n);
    }
  }
  if (d.nodes.empty() || !d.nodes[0]) throw std::runtime_error("Missing display skeleton root");
  size_t meshes=0;
  for (size_t i=0;i<s.parts.size();i++) {
    auto* orig=s.parts[i].source.get();
    if (auto* g=orig->AsGeometry()) {
      // The leaf has no descendants. Source collision-bearing or controller
      // leaves are never passed into the engine clone routine.
      if (g->collisionObject || g->controllers) continue;
      auto* raw=g->CreateClone(cp);
      auto* mesh=raw?raw->AsGeometry():nullptr;
      if (!mesh || mesh==g) throw std::runtime_error("Display geometry could not be independently cloned");
      d.nodes[i]=Ptr(mesh);
      if (mesh->parent || mesh->collisionObject || mesh->controllers) throw std::runtime_error("Display geometry carries an engine controller");
      auto originalSkin=g->GetGeometryRuntimeData().skinInstance;
      if (originalSkin) {
        auto skin=mesh->GetGeometryRuntimeData().skinInstance;
        if (!skin || skin.get()==originalSkin.get() || !originalSkin->skinData ||
            !originalSkin->bones || !skin->bones || skin->bones==originalSkin->bones ||
            (skin->boneWorldTransforms && skin->boneWorldTransforms==originalSkin->boneWorldTransforms) ||
            (skin->boneMatrices && skin->boneMatrices==originalSkin->boneMatrices) ||
            (skin->prevBoneMatrices && skin->prevBoneMatrices==originalSkin->prevBoneMatrices))
          throw std::runtime_error("Display geometry shares mutable skin bindings");
        const auto count=originalSkin->skinData->bones;
        if (count>512 || count>originalSkin->numMatrices || count>skin->numMatrices) throw std::runtime_error("Display skin bone count exceeds its native skeleton");
        auto root=copies.find(originalSkin->rootParent);
        if (root==copies.end()) throw std::runtime_error("Display skin has an external root");
        skin->rootParent=root->second;
        for (unsigned j=0;j<count;j++) {
          auto b=copies.find(originalSkin->bones[j]);
          if (b==copies.end()) throw std::runtime_error("Display skin bone is external to its actor");
          skin->bones[j]=b->second;
          if (skin->boneWorldTransforms) skin->boneWorldTransforms[j]=&b->second->world;
        }
        skin->frameID=0;
      }
      ++meshes;
    }
    if (!d.nodes[i]) continue;
    d.nodes[i]->local=orig->local;
    if (i && s.parts[i].parent>=0) {
      auto parent=d.nodes[s.parts[i].parent];
      if (!parent || !parent->AsNode()) throw std::runtime_error("Broken display hierarchy");
      parent->AsNode()->AttachChild(d.nodes[i].get());
    }
  }
  if (!meshes) throw std::runtime_error("The original team has no renderable meshes");
}
inline void Unlink(Display& d) {
  if (!d.nodes.empty() && d.nodes[0] && d.nodes[0]->parent) d.nodes[0]->parent->DetachChild(d.nodes[0].get());
  d.nodes.clear();
}
inline bool Project(const RE::NiPoint3& p,float& x,float& y)
{
  auto pc=RE::PlayerCamera::GetSingleton();
  auto gfx=RE::BSGraphics::State::GetSingleton();
  if (!pc || !pc->cameraRoot || !gfx) return false;
  for (const auto& child:pc->cameraRoot->GetChildren()) {
    auto* camera=child?netimmerse_cast<RE::NiCamera*>(child.get()):nullptr; if (!camera) continue;
    float z=0;
    RE::NiCamera::WorldPtToScreenPt3(camera->worldToCam,camera->port,p,x,y,z,1.f);
    if (z<=0 || x<0 || x>1 || y<0 || y>1) return false;
    x*=gfx->screenWidth; y=(1-y)*gfx->screenHeight;return true;
  }
  return false;
}
inline Snapshot Frame(std::uint32_t mask)
{
  Snapshot output;
  if (!mask) { Reset(); return output; }
  if (scene.failed) { std::lock_guard lock(resultLock);return result; }
  auto quest=RE::TESForm::LookupByID<RE::TESQuest>(0x3372b);
  auto* tes=RE::TES::GetSingleton();
  if (!quest || quest->GetCurrentStageID()<15 || quest->GetCurrentStageID()>=50 || !tes || !tes->objRoot) {
    Reset(); return output;
  }
  auto front=RE::TESForm::LookupByID<RE::TESObjectREFR>(0xb9df3);
  auto* frontMesh=front?front->Get3D():nullptr;
  if (!frontMesh) return output;
  std::array<Object*,7> roots{};
  for (unsigned i=0;i<roles.size();i++) {
    auto* ref=RE::TESForm::LookupByID<RE::TESObjectREFR>(roles[i]);
    auto* mesh=ref?ref->Get3D():nullptr;
    if (!mesh) { Reset(); return output; }
    roots[i]=mesh;
    if (!scene.sources[i].parts.empty() && mesh!=scene.sources[i].parts[0].source.get()) Reset();
  }
  for (unsigned i=0;i<roles.size();i++) if (scene.sources[i].parts.empty()) ReadParts(scene.sources[i],roots[i],-1);
  if (scene.container && scene.container->parent!=tes->objRoot) { Reset(); return output; }
  const RE::NiPoint3 current=roots[0]->world.translate;
  auto& history=scene.history;
  const float delta=history.empty()?0.f:(current-history.back().local[0][0].translate).Length();
  if (delta>200.f) throw std::runtime_error("The original rear wagon changed position discontinuously");
  float path=(history.empty()?0.f:history.back().path)+delta;
  if (history.empty() || delta>=18.f) {
    Sample frame;frame.path=path;
    Transform frontToRear=roots[0]->world*frontMesh->world.Invert();
    for (unsigned i=0;i<roles.size();i++) {
      const auto& parts=scene.sources[i].parts;
      auto& ls=frame.local[i];ls.reserve(parts.size());
      for (const auto& part:parts) ls.push_back(part.source->local);
      ls[0]=i>=3 ? frontToRear*roots[i]->world : roots[i]->world;
    }
    history.push_back(std::move(frame));
    while (history.size()>2 && path-history[1].path>7*spacing+160) history.pop_front();
  }
  unsigned shown=0;
  for (unsigned t=0;t<7;t++) {
    auto& team=scene.teams[t];const auto riders=(mask>>(4*t))&15u;
    if (!riders) { for(auto& d:team.displays) Unlink(d);continue; }
    const float goal=path-(t+1)*spacing;
    auto next=std::upper_bound(history.begin(),history.end(),goal,[](float p,const Sample& f){return p<f.path;});
    if (next==history.begin() || next==history.end()) continue;
    const auto& a=*std::prev(next);const auto& b=*next;
    const float u=std::clamp((goal-a.path)/(b.path-a.path),0.f,1.f);
    if (!scene.container) { scene.container.reset(Node::Create());tes->objRoot->AttachChild(scene.container.get()); }
    for (unsigned i=0;i<roles.size();i++) {
      auto& d=team.displays[i];
      if (i>=3 && !(riders&(1u<<(i-3)))) { Unlink(d);continue; }
      if (d.nodes.empty()) Build(scene.sources[i],d);
      for (size_t k=0;k<d.nodes.size();k++) if(d.nodes[k]) {
        auto local=Blend(a.local[i][k],b.local[i][k],u);
        d.nodes[k]->local=k?local:scene.container->world.Invert()*local;
      }
      if (!d.nodes[0]->parent) scene.container->AttachChild(d.nodes[0].get());
      RE::NiUpdateData data{};data.flags.set(RE::NiUpdateData::Flag::kDirty,RE::NiUpdateData::Flag::kDisableCollision);
      d.nodes[0]->Update(data);
      if (i==0) output.carts.push_back(d.nodes[0]->world.translate);
      if (i==1) output.horses.push_back(d.nodes[0]->world.translate);
      if (i>=3) {
        auto* head=d.nodes[0]->GetObjectByName(RE::BSFixedString("NPC Head [Head]"));
        auto p=head?head->world.translate:d.nodes[0]->world.translate; p.z+=head?12.f:120.f;
        Seat seat{static_cast<int>(t*4+i-3),p,0,0,false};seat.visible=Project(p,seat.x,seat.y);output.seats.push_back(seat);
      }
    }
    ++shown;
  }
  output.status=shown?"visible":"sampling road";return output;
}
inline Napi::Value Update(const Napi::CallbackInfo& info)
{
  bool schedule=false;
  if (info.Length() && !info[0].IsUndefined()) {
    const auto mask=NapiHelper::ExtractUInt32(info[0],"guest mask");
    if(mask>0xfffffff) throw std::runtime_error("Invalid carriage guest mask");
    std::lock_guard lock(resultLock);
    if (wanted && !mask) ++stopSerial;
    wanted=mask;
    if (!queued && (mask || handledStop!=stopSerial)) { queued=true;schedule=true; }
  }
  if (schedule) {
    auto tasks=SKSE::GetTaskInterface();
    if (tasks) tasks->AddTask([]{
      for (;;) {
        std::uint32_t mask;
        bool clear;
        { std::lock_guard lock(resultLock); mask=wanted; clear=handledStop!=stopSerial; handledStop=stopSerial; }
        Snapshot state;
        try { if (clear) Reset(); state=Frame(mask); }
        catch (const std::exception& e) { Reset();scene.failed=true;state.status=e.what(); }
        std::lock_guard lock(resultLock);
        // A disconnect or save load can retire the convoy while this main
        // thread is cloning. Honor that change even if JS never ticks again.
        if (handledStop!=stopSerial) continue;
        result=std::move(state);queued=false;break;
      }
    });
    else { std::lock_guard lock(resultLock);queued=false; }
  }
  std::lock_guard lock(resultLock);
  auto o=Napi::Object::New(info.Env());o.Set("status",result.status);
  auto list=Napi::Array::New(info.Env(),result.seats.size());
  for (unsigned i=0;i<result.seats.size();i++){
    const auto& s=result.seats[i];auto a=Napi::Object::New(info.Env());
    a.Set("index",s.index);a.Set("x",s.x);a.Set("y",s.y);a.Set("visible",s.visible);list.Set(i,a);
  }
  o.Set("seats",list);
  auto positions=[&](const auto& points){
    auto v=Napi::Array::New(info.Env(),points.size());
    for(unsigned i=0;i<points.size();i++){auto p=Napi::Array::New(info.Env(),3);p.Set(uint32_t(0),points[i].x);p.Set(1u,points[i].y);p.Set(2u,points[i].z);v.Set(i,p);}return v;
  };
  o.Set("horses",positions(result.horses));o.Set("carts",positions(result.carts));return o;
}
}

