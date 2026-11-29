#include "StorySceneQuestEnd.h"
#include "QuestVmState.h"
#include <catch2/catch_all.hpp>

TEST_CASE("A story scene only runs the simple authored shutdown",
          "[StorySceneQuestEnd]")
{
  using Scene = espm::SceneActionData;
  espm::QuestLifecycleData life;
  espm::QuestScriptData scripts;
  Scene scene;
  scene.questId = 37;
  scene.flags =
    Scene::BeginOnQuestStart | Scene::StopQuestOnEnd | Scene::ShowAllText;
  auto blocker = [&]() {
    const auto code = StorySceneQuestEnd::Blocker(scene, 37, life, scripts);
    return std::string(code ? code : "");
  };
  REQUIRE(blocker().empty());
  SECTION("Shutdown stages and unrecognized stage bits need an executor")
  {
    life.stages.emplace_back().flags =
      espm::QuestLifecycleData::Stage::ShutDown;
    REQUIRE(blocker() == "quest.shutdown-stage");
    life.stages.front().flags = 0x80;
    REQUIRE(blocker() == "quest.shutdown-stage");
  }
  SECTION("Quest and alias scripts and stage fragments need event delivery")
  {
    scripts.scripts.emplace_back();
    REQUIRE(blocker() == "quest.shutdown-scripts");
    scripts.scripts.clear();
    scripts.aliases.emplace_back();
    REQUIRE(blocker() == "quest.shutdown-scripts");
    scripts.aliases.clear();
    scripts.fragments.emplace_back();
    REQUIRE(blocker() == "quest.shutdown-scripts");
    scene.flags = Scene::BeginOnQuestStart;
    REQUIRE(blocker().empty());
  }
  SECTION(
    "Mismatched, scripted or repeating scenes cannot use simple completion")
  {
    scene.questId = 38;
    REQUIRE(blocker() == "scene.end-definition");
    scene.questId = 37;
    scene.hasScripts = true;
    REQUIRE(blocker() == "scene.end-definition");
    scene.hasScripts = false;
    scene.flags |= 8;
    REQUIRE(blocker() == "scene.end-definition");
  }
}

TEST_CASE("Story stop removes only the exact authored alias roster",
          "[StorySceneQuestEnd]")
{
  QuestVmState state(nlohmann::json::object(), {}, {});
  state.SetAliasBinding("d:Skyrim.esm/alias:1", "ab:Skyrim.esm");
  state.SetAliasBinding("d:Skyrim.esm/alias:4", nullptr);
  state.SetAliasBinding("de:Skyrim.esm/alias:1", "ab:Skyrim.esm");
  state.SetGlobal("39:Skyrim.esm", 11);
  const nlohmann::json script = { { "schemaVersion", 1 },
                                  { "values", nlohmann::json::object() } };
  state.SetScript("de:Skyrim.esm/Other", script);
  auto expected = state.Save();
  REQUIRE_THROWS(state.ReleaseStoryAliases("d:Skyrim.esm", { 1 }));
  REQUIRE_THROWS(state.ReleaseStoryAliases("d:Skyrim.esm", { 1, 4, 7 }));
  REQUIRE_THROWS(state.ReleaseStoryAliases("d:Skyrim.esm", { 1, 4, 4 }));
  REQUIRE(state.Save() == expected);
  auto withScript = state;
  withScript.SetScript("d:Skyrim.esm/Unexpected", script);
  const auto before = withScript.Save();
  REQUIRE_THROWS(withScript.ReleaseStoryAliases("d:Skyrim.esm", { 1, 4 }));
  REQUIRE(withScript.Save() == before);
  state.ReleaseStoryAliases("d:Skyrim.esm", { 4, 1 });
  expected["aliases"].erase("d:Skyrim.esm/alias:1");
  expected["aliases"].erase("d:Skyrim.esm/alias:4");
  REQUIRE(state.Save() == expected);
}
