#pragma once

#include "LoadGame.h"
#include "NapiHelper.h"
#include "savefile/SSECheckpoint.h"
#include <atomic>
#include <fstream>
#include <memory>

// The immutable escape is the trust anchor. Survivor A/B is a later, local
// VM checkpoint. A slot is usable only after the game AND the server-bound
// client confirm a complete save made without a projected world or actors.
namespace HelgenSurvivorApi {
namespace fs=std::filesystem;
struct Job {
  std::string key, name, ticket, previousEss, previousSkse;
  std::atomic<bool> cancelled{false}, finished{false};
};
inline std::shared_ptr<Job> current;
inline std::uint64_t nextTicket=0;

inline std::string Revision(const fs::path& file)
{
  return fs::exists(file) ? std::to_string(fs::file_size(file))+" "+
    std::to_string(fs::last_write_time(file).time_since_epoch().count()) : std::string{};
}
inline std::string Fingerprint(const fs::path& dir,const std::string& name)
{
  const auto save=dir/(name+".ess"), extender=dir/(name+".skse");
  std::ifstream ess(save,std::ios::binary), skse(extender,std::ios::binary);
  if (!ess || !SaveFile_::IsCompleteSseSave(ess) || !skse || !SaveFile_::IsCompleteSkseCoSave(skse)) return {};
  return Revision(save)+" "+Revision(extender);
}
inline bool Committed(const fs::path& dir,const std::string& name)
{
  std::ifstream marker(dir/(name+".ready"));
  std::string expected;
  return marker && std::getline(marker,expected) && !expected.empty() && Fingerprint(dir,name)==expected;
}
inline Napi::Value Survivor(const Napi::CallbackInfo& info)
{
  const auto key=NapiHelper::ExtractString(info[0],"checkpointKey"), op=NapiHelper::ExtractString(info[1],"operation");
  if(key.size()!=32 || key.find_first_not_of("0123456789abcdef")!=key.npos) throw std::runtime_error("Invalid survivor identity");
  const auto yes=[&](bool value){return Napi::Boolean::New(info.Env(),value);};
  const auto dir=LoadGame::GetActiveSaveDirectory();
  const auto stem="Boyhouse-Helgen-"+key;
  if (op=="commit" || op=="discard") {
    const auto ticket=NapiHelper::ExtractString(info[2],"ticket");
    auto job=current;
    if (!job || job->key!=key || job->ticket!=ticket || job->cancelled) return yes(false);
    if (op=="discard") { job->cancelled=true; return yes(true); }
    if (!job->finished) return yes(false);
    const auto actual=Fingerprint(dir,job->name);
    if (actual.empty() || Revision(dir/(job->name+".ess"))==job->previousEss ||
        Revision(dir/(job->name+".skse"))==job->previousSkse) return yes(false);
    std::ofstream marker(dir/(job->name+".ready"),std::ios::out|std::ios::trunc);
    marker<<actual<<'\n';marker.close();
    if (!marker) throw std::runtime_error("Could not confirm the safe survivor checkpoint");
    current.reset();return yes(true);
  }
  if (op!="load" && op!="save") throw std::runtime_error("Invalid survivor checkpoint operation");
  std::ifstream escaped(dir/(stem+"-escaped.ess"),std::ios::binary);
  if (!escaped || !SaveFile_::IsCompleteSseSave(escaped)) return yes(false);
  const std::string slots[]={stem+"-survivor-a",stem+"-survivor-b"};
  int latest=-1;
  for (int i=0;i<2;i++)
    if (Committed(dir,slots[i]) && (latest<0 || fs::last_write_time(dir/(slots[i]+".ess"))>fs::last_write_time(dir/(slots[latest]+".ess")))) latest=i;
  auto manager=RE::BGSSaveLoadManager::GetSingleton();
  if (!manager) return yes(false);
  if (op=="load") {
    if (latest<0) return yes(false);
    manager->Load(slots[latest].c_str());return yes(true);
  }
  if (current && !current->finished) return yes(false);
  auto tasks=SKSE::GetTaskInterface();
  if (!tasks) return yes(false);
  auto job=std::make_shared<Job>();
  job->key=key;job->name=slots[latest==0?1:0];job->ticket=std::to_string(++nextTicket);
  job->previousEss=Revision(dir/(job->name+".ess"));
  job->previousSkse=Revision(dir/(job->name+".skse"));
  fs::remove(dir/(job->name+".ready"));
  current=job;
  tasks->AddTask([job]{
    try {
      if (!job->cancelled)
        if (auto m=RE::BGSSaveLoadManager::GetSingleton()) m->Save(job->name.c_str());
    } catch (...) { job->cancelled=true; }
    job->finished=true;
  });
  return Napi::String::New(info.Env(),job->ticket);
}
}

