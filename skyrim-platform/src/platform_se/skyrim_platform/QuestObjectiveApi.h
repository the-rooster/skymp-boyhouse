#pragma once
#include "NapiHelper.h"

namespace QuestObjectiveApi {
// Reading the installed quest supplies the player's localized NNAM text.
// Objective state stays in the server journal.
inline Napi::Value GetText(const Napi::CallbackInfo& info)
{
  const auto id = NapiHelper::ExtractUInt32(info[0], "questFormId");
  const auto index = NapiHelper::ExtractUInt32(info[1], "objectiveIndex");
  const auto* quest = RE::TESForm::LookupByID<RE::TESQuest>(id);
  if (!quest || index > 0xffff)
    return info.Env().Undefined();
  for (auto* objective : quest->objectives) {
    if (objective && objective->ownerQuest == quest &&
        objective->index == index && !objective->displayText.empty())
      return Napi::String::New(info.Env(), objective->displayText.c_str());
  }
  return info.Env().Undefined();
}

inline void Register(Napi::Env env, Napi::Object& exports)
{
  exports.Set("getQuestObjectiveText",
              Napi::Function::New(env, NapiHelper::WrapCppExceptions(GetText)));
}
}
