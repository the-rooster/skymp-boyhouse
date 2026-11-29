#pragma once
#include "libespm/QuestLifecycleData.h"
#include "libespm/QuestScriptData.h"
#include "libespm/SceneActionData.h"

namespace StorySceneQuestEnd {
// Returns the missing lifecycle behavior, if any. Alias effects require a
// separate check against the owning quest's winning aliases and load order.
inline const char* Blocker(const espm::SceneActionData& scene, uint32_t quest,
                           const espm::QuestLifecycleData& life,
                           const espm::QuestScriptData& scripts)
{
  using Scene = espm::SceneActionData;
  if (scene.questId != quest || !(scene.flags & Scene::BeginOnQuestStart) ||
      scene.unknownFields || scene.hasScripts || scene.conditionCount ||
      (scene.flags &
       ~(Scene::BeginOnQuestStart | Scene::StopQuestOnEnd |
         Scene::ShowAllText)))
    return "scene.end-definition";
  if (!(scene.flags & Scene::StopQuestOnEnd))
    return nullptr;
  for (const auto& stage : life.stages) {
    using Stage = espm::QuestLifecycleData::Stage;
    if (stage.unknown || (stage.flags & ~Stage::StartUp))
      return "quest.shutdown-stage";
  }
  if (!scripts.scripts.empty() || !scripts.aliases.empty() ||
      !scripts.fragments.empty())
    return "quest.shutdown-scripts";
  return nullptr;
}
}
