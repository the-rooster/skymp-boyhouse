#pragma once

#include "LoadGame.h"
#include "HelgenSurvivorApi.h"
#include "NapiHelper.h"
#include "savefile/SSECheckpoint.h"
#include <fstream>

namespace HelgenCheckpointApi {

inline bool IsCompleteSave(const std::filesystem::path& path)
{
  std::ifstream stream(path, std::ios::binary);
  return SaveFile_::IsCompleteSseSave(stream);
}

// Saving serializes the Papyrus VM. A synchronous Save inside its own JS
// update cannot finish until that update returns, leaving an empty .ess.tmp.
inline void QueueSave(std::string name)
{
  auto tasks = SKSE::GetTaskInterface();
  if (!tasks) throw std::runtime_error("Skyrim task queue unavailable");
  tasks->AddTask([name = std::move(name)] {
    if (auto manager = RE::BGSSaveLoadManager::GetSingleton())
      manager->Save(name.c_str());
  });
}

inline Napi::Value Checkpoint(const Napi::CallbackInfo& info)
{
  namespace fs = std::filesystem;
  const auto key = NapiHelper::ExtractString(info[0], "checkpointKey");
  const auto op = NapiHelper::ExtractString(info[1], "operation");
  if (key.size() != 32 || key.find_first_not_of("0123456789abcdef") != key.npos)
    throw std::runtime_error("Invalid Helgen checkpoint key");
  const bool escape = op == "saveEscape" || op == "loadEscape" || op == "escapeAvailable";
  if (!escape && op != "available" && op != "revision" && op != "load" && op != "save")
    throw std::runtime_error("Invalid Helgen checkpoint operation");
  const auto dir = LoadGame::GetActiveSaveDirectory();
  const auto prefix = "Boyhouse-Helgen-" + key;
  if (escape) {
    const auto name = prefix + "-escaped";
    const bool saved = IsCompleteSave(dir / (name + ".ess"));
    if (op == "escapeAvailable" || (op == "loadEscape" && !saved) ||
        (op == "saveEscape" && saved))
      return Napi::Boolean::New(info.Env(), saved);
    auto manager = RE::BGSSaveLoadManager::GetSingleton();
    if (!manager) throw std::runtime_error("Skyrim save manager unavailable");
    if (op == "loadEscape") manager->Load(name.c_str());
    else QueueSave(name);
    return Napi::Boolean::New(info.Env(), true);
  }
  const std::string slots[] = {prefix + "-a", prefix + "-b"};
  int newest = -1;
  fs::file_time_type timestamp{};
  for (int i = 0; i < 2; ++i) {
    const auto path = dir / (slots[i] + ".ess");
    if (!IsCompleteSave(path)) continue;
    const auto written = fs::last_write_time(path);
    if (newest < 0 || written > timestamp) { newest = i; timestamp = written; }
  }
  // A previous full save cannot confirm a newly requested milestone. The
  // alternating slot identity also distinguishes writes at identical times.
  if (op == "revision") {
    const auto generation = newest < 0 ? std::string() :
      std::to_string(newest) + "-" + std::to_string(timestamp.time_since_epoch().count());
    return Napi::String::New(info.Env(), generation);
  }
  if (op == "available" || (op == "load" && newest < 0))
    return Napi::Boolean::New(info.Env(), newest >= 0);
  auto manager = RE::BGSSaveLoadManager::GetSingleton();
  if (!manager) throw std::runtime_error("Skyrim save manager unavailable");
  if (op == "load") manager->Load(slots[newest].c_str());
  else QueueSave(slots[newest == 0 ? 1 : 0]);
  return Napi::Boolean::New(info.Env(), true);
}

inline void Register(Napi::Env env, Napi::Object& exports)
{
  exports.Set("nativeHelgenSurvivor", Napi::Function::New(
    env, NapiHelper::WrapCppExceptions(HelgenSurvivorApi::Survivor)));
  exports.Set("nativeHelgenCheckpoint", Napi::Function::New(
    env, NapiHelper::WrapCppExceptions(Checkpoint)));
}
}
