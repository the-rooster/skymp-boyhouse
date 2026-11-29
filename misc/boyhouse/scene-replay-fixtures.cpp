// Offline fixture discovery. The runtime planner decides which scene actions
// it supports. No rules for scene scheduling or rendering live here.
#include "libespm/GroupUtils.h"
#include "libespm/Loader.h"
#include "libespm/NPC_.h"
#include "libespm/QuestAliasData.h"
#include "libespm/QuestStartSceneIndex.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/SceneActionData.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <iostream>
#include <map>
#include <nlohmann/json.hpp>
#include <optional>
#include <set>
#include <stdexcept>
#include <string_view>
#include <vector>

namespace {
using Json = nlohmann::json;

std::optional<uint32_t> Field(const espm::LookupResult& record,
                              const char* tag,
                              espm::CompressedFieldsCache& cache)
{
  std::optional<uint32_t> value;
  espm::RecordHeaderAccess::IterateFields(
    record.rec,
    [&](const char* field, uint32_t size, const char* bytes) {
      if (std::memcmp(field, tag, 4))
        return;
      if (value || size != sizeof(uint32_t))
        throw std::runtime_error(
          "Invalid singleton field in scene replay fixture");
      uint32_t raw;
      std::memcpy(&raw, bytes, sizeof(raw));
      value = raw;
    },
    cache);
  return value;
}

std::optional<std::array<float, 3>> PlacementPosition(
  const espm::LookupResult& record, espm::CompressedFieldsCache& cache)
{
  std::array<float, 3> position{};
  unsigned count = 0;
  bool valid = false;
  espm::RecordHeaderAccess::IterateFields(
    record.rec,
    [&](const char* field, uint32_t size, const char* bytes) {
      if (std::memcmp(field, "DATA", 4))
        return;
      ++count;
      // ACHR DATA contains three position floats followed by three rotations.
      if (size == 6 * sizeof(float)) {
        std::memcpy(position.data(), bytes, 3 * sizeof(float));
        valid = std::all_of(position.begin(), position.end(),
                            [](float coordinate) { return std::isfinite(coordinate); });
      }
    },
    cache);
  if (count != 1 || !valid)
    return std::nullopt;
  return position;
}

// Browser indexes ACHR and REFR together. Count winning nondeleted ACHRs,
// including disabled placements, so ambiguity never disappears by filtering.
std::map<uint32_t, std::vector<uint32_t>> PlacedActors(
  const espm::CombineBrowser& browser)
{
  std::map<uint32_t, std::vector<uint32_t>> byBase;
  for (const auto& record : browser.GetDistinctRecordsByType("REFR")) {
    if (record.rec->GetType() != "ACHR" || record.rec->IsDeleted())
      continue;
    const auto id = record.ToGlobalId(record.rec->GetId());
    if (browser.LookupById(id).rec != record.rec)
      continue;
    const auto raw = Field(record, "NAME", browser.GetCache());
    if (!raw || !*raw)
      throw std::runtime_error("Missing base for a live actor placement");
    byBase[record.ToGlobalId(*raw)].push_back(id);
  }
  return byBase;
}

std::string AddActors(const espm::SceneActionData& scene,
                      const espm::LookupResult& quest,
                      const espm::CombineBrowser& browser,
                      const std::map<uint32_t, std::vector<uint32_t>>& byBase,
                      Json& actors)
{
  if (scene.actors.empty())
    return "scene.no-roles";
  const auto aliases =
    espm::QuestAliasData::Read(quest.rec, browser.GetCache());
  for (const auto& actor : scene.actors) {
    const auto* definition = aliases.Find(actor.aliasId);
    if (!definition ||
        definition->kind != espm::QuestAliasDefinition::Kind::Reference)
      return "alias.no-reference-definition";
    const auto raw = definition->Unsigned("ALUA");
    if (!raw || !*raw)
      return "alias.no-unique-actor";
    const auto baseId = quest.ToGlobalId(*raw);
    const auto base = browser.LookupById(baseId);
    if (!base.rec || base.rec->GetType() != "NPC_" || base.rec->IsDeleted() ||
        !espm::Convert<espm::NPC_>(base.rec)
           ->GetData(browser.GetCache())
           .isUnique)
      return "alias.base-not-unique-npc";
    const auto found = byBase.find(baseId);
    if (found == byBase.end())
      return "actor.no-placement";
    if (found->second.size() != 1)
      return "actor.multiple-placements";
    const auto originalId = found->second.front();
    if (originalId == 0x14)
      return "actor.player-reference";
    const auto forced = definition->Unsigned("ALFR");
    if (forced && quest.ToGlobalId(*forced) != originalId)
      return "alias.conflicting-reference";
    const auto ref = browser.LookupById(originalId);
    const auto position = PlacementPosition(ref, browser.GetCache());
    if (!position)
      return "actor.no-finite-placement-position";
    const auto* cell = espm::GetCellGroup(browser, ref.rec);
    uint32_t rawCell;
    const auto rawWorldOrCell = espm::GetWorldOrCell(browser, ref.rec);
    if (!cell || !cell->GetParentCELL(rawCell) || !rawCell || !rawWorldOrCell)
      return "actor.no-placement-cell";
    const auto cellId = ref.ToGlobalId(rawCell);
    const auto worldOrCellId = ref.ToGlobalId(rawWorldOrCell);
    const auto cellRecord = browser.LookupById(cellId);
    const auto frame = browser.LookupById(worldOrCellId);
    if (!cellRecord.rec || cellRecord.rec->IsDeleted() ||
        cellRecord.rec->GetType() != "CELL" || !frame.rec ||
        frame.rec->IsDeleted() ||
        !(frame.rec->GetType() == "CELL" || frame.rec->GetType() == "WRLD"))
      return "actor.no-placement-cell";
    actors.push_back(
      { { "aliasId", actor.aliasId },
        { "baseId", baseId },
        { "originalId", originalId },
        { "cellId", cellId },
        { "worldOrCellId", worldOrCellId },
        { "pos", *position },
        { "initiallyDisabled", bool(ref.rec->GetFlags() & 0x800u) } });
  }
  return {};
}

std::set<uint32_t> TopicsWithResponses(const espm::CombineBrowser& browser)
{
  std::set<uint32_t> topics;
  for (const auto& info : browser.GetDistinctRecordsByType("INFO")) {
    const auto winner = browser.LookupById(info.ToGlobalId(info.rec->GetId()));
    if (info.rec->IsDeleted() || winner.rec != info.rec)
      continue;
    for (const auto* group : browser.GetParentGroupsEnsured(info.rec)) {
      uint32_t raw;
      if (group->GetParentDIAL(raw))
        topics.insert(info.ToGlobalId(raw));
    }
  }
  return topics;
}

Json Discover(const char* dataDir, bool directed)
{
  espm::Loader loader(dataDir,
                      { "Skyrim.esm", "Update.esm", "Dawnguard.esm",
                        "HearthFires.esm", "Dragonborn.esm" });
  const auto& browser = loader.GetBrowser();
  const auto placed = PlacedActors(browser);
  const auto voiced = directed ? TopicsWithResponses(browser) : std::set<uint32_t>{};
  espm::QuestStartSceneIndex starts(browser);
  std::vector<uint32_t> quests;
  for (const auto& quest : browser.GetDistinctRecordsByType("QUST")) {
    if (quest.rec->IsDeleted())
      continue;
    const auto questId = quest.ToGlobalId(quest.rec->GetId());
    if (browser.LookupById(questId).rec == quest.rec &&
        Field(quest, "ENAM", browser.GetCache()) == 0x41494441)
      quests.push_back(questId);
  }
  std::sort(quests.begin(), quests.end());
  Json scenes = Json::array();
  Json skipped = Json::array();
  std::map<std::string, unsigned> unavailable;
  for (const auto questId : quests) {
    const auto sceneId = starts.Find(questId);
    if (!sceneId)
      continue;
    const auto scene = espm::SceneActionData::Read(browser, sceneId);
    Json actors = Json::array();
    const auto reason =
      AddActors(scene, browser.LookupById(questId), browser, placed, actors);
    if (!reason.empty()) {
      ++unavailable[reason];
      skipped.push_back({ { "questId", questId },
                          { "sceneId", sceneId },
                          { "reason", reason } });
      if (!directed)
        continue;
    }
    Json lines = Json::array();
    for (const auto& a : scene.actions) {
      lines.push_back({ { "index", a.index },
                        { "phase", a.startPhase },
                        { "endPhase", a.endPhase },
                        { "type", a.type },
                        { "aliasId", a.actorAlias },
                        { "topicId", a.topicId } });
      if (directed) {
        auto& line = lines.back();
        line["flags"] = a.flags;
        line["headtrackAliasId"] = a.headtrackActorAlias;
        line["hasResponse"] = voiced.count(a.topicId) != 0;
      }
    }
    if (!reason.empty()) {
      skipped.back()["lines"] = std::move(lines);
      continue;
    }
    scenes.push_back({ { "questId", questId },
                       { "sceneId", sceneId },
                       { "actors", std::move(actors) },
                       { "lines", std::move(lines) } });
  }
  Json masters = Json::array();
  for (const auto& master : loader.GetContentHashes())
    masters.push_back({ { "name", master.fileName },
                        { "bytes", master.size },
                        { "sha256", master.sha256 } });
  return { { "schemaVersion", directed ? 2 : 1 },
           { "kind", directed ? "adia-directed-scene-fixtures" : "adia-unique-speaker-replay-fixtures" },
           { "masters", masters },
           { "adiaQuests", quests.size() },
           { "autoScenes", scenes.size() + skipped.size() },
           { "unavailable", unavailable },
           { "scenes", std::move(scenes) },
           { "skipped", std::move(skipped) } };
}
}

int main(int argc, char** argv)
{
  try {
    const bool directed = argc == 3 && std::string_view(argv[2]) == "--directed";
    if (argc != 2 && !directed)
      throw std::invalid_argument(
        "Expected the directory containing the five masters");
    std::cout << Discover(argv[1], directed).dump() << '\n';
    return 0;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
