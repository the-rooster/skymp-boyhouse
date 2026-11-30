#include "QuestNewGameStarts.h"
#include "FormDesc.h"
#include "QuestScriptRuntime.h"
#include "WorldState.h"
#include "libespm/QuestLifecycleData.h"
#include "libespm/QuestStartSceneIndex.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/Utils.h"
#ifndef NO_BSA
#  include <bsa/tes4.hpp>
#endif
#include <algorithm>
#include <cctype>
#include <set>
#include <string_view>

namespace {
const std::vector<std::string> masters = { "Skyrim.esm", "Update.esm",
                                           "Dawnguard.esm", "HearthFires.esm",
                                           "Dragonborn.esm" };

std::string Lower(std::string value)
{
  std::transform(
    value.begin(), value.end(), value.begin(),
    [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return value;
}

struct Registrations
{
  std::map<uint32_t, unsigned> counts;
  std::vector<std::vector<uint32_t>> byMaster;
};

Registrations ReadRegistrations(
  const std::filesystem::path& archive,
  const std::vector<std::filesystem::path>& looseRoots,
  const espm::CombineBrowser& browser)
{
#ifdef NO_BSA
  throw std::runtime_error("Original new-game quests require BSA support");
#else
  std::map<std::string, size_t> members;
  for (size_t i = 0; i < masters.size(); ++i)
    members.emplace(
      Lower(std::filesystem::path(masters[i]).stem().string()) + ".seq", i);
  std::set<std::filesystem::path> checked;
  for (const auto& dir : looseRoots) {
    if (!checked.insert(std::filesystem::absolute(dir).lexically_normal())
           .second)
      continue;
    if (!std::filesystem::exists(dir))
      continue;
    for (const auto& child : std::filesystem::directory_iterator(dir)) {
      if (!child.is_directory() ||
          Lower(child.path().filename().string()) != "seq")
        continue;
      for (const auto& file : std::filesystem::directory_iterator(child))
        if (members.count(Lower(file.path().filename().string())))
          throw std::runtime_error(
            "Original new-game SEQ is overridden by a loose file");
    }
  }
  bsa::tes4::archive bsa;
  const auto version = bsa.read(archive);
  auto folder = bsa["seq"];
  if (!folder)
    throw std::runtime_error("Original archive is missing its SEQ folder");
  auto files = *folder;
  Registrations result;
  result.byMaster.resize(masters.size());
  std::set<size_t> seen;
  for (auto& [name, file] : files) {
    const auto source = members.find(Lower(std::string(name.name())));
    if (source == members.end())
      continue;
    if (!seen.insert(source->second).second)
      throw std::runtime_error("Duplicate original SEQ member");
    if (file.compressed())
      file.decompress(version);
    if (file.size() % 4 || file.size() > 64 * 1024)
      throw std::runtime_error("Invalid original SEQ length");
    const auto* mapping = browser.GetCombMapping(source->second);
    if (!mapping)
      throw std::runtime_error("Missing SEQ source master mapping");
    const auto* bytes = reinterpret_cast<const uint8_t*>(file.data());
    for (size_t i = 0; i < file.size(); i += 4) {
      const uint32_t raw = uint32_t(bytes[i]) | (uint32_t(bytes[i + 1]) << 8) |
        (uint32_t(bytes[i + 2]) << 16) | (uint32_t(bytes[i + 3]) << 24);
      if (raw && (*mapping)[raw >> 24] != 0xff) {
        const auto id = espm::utils::GetMappedId(raw, *mapping);
        ++result.counts[id];
        result.byMaster[source->second].push_back(id);
      }
    }
  }
  if (seen.size() != masters.size())
    throw std::runtime_error("Incomplete original SEQ members");
  return result;
#endif
}

std::string Unsupported(WorldState& world, uint32_t id,
                        const espm::QuestStartSceneIndex& scenes, bool& staged)
{
  const auto record = world.GetEspm().GetBrowser().LookupById(id);
  if (!record.rec || record.rec->IsDeleted() ||
      record.rec->GetType() != "QUST")
    return "missing winning quest";
  // Compression is a storage detail. Other record-level flags can change
  // the behavior of an otherwise inert winning quest.
  if (record.rec->GetFlags() & ~uint32_t{ 0x40000 })
    return "unhandled quest record flags";
  using Life = espm::QuestLifecycleData;
  auto& cache = world.GetEspmCache();
  const auto life = Life::Read(record.rec, cache);
  constexpr auto required = Life::StartGameEnabled | Life::StartsEnabled;
  constexpr auto allowed = required | Life::RunOnce |
    Life::AllowRepeatedStages | Life::AddIdleTopicToHello |
    Life::ExcludeFromDialogueExport | Life::WarnOnAliasFillFailure |
    Life::HasDialogueData;
  if ((life.flags & required) != required || (life.flags & ~allowed) ||
      life.unknownData)
    return "unhandled new-game flags or data";
  if (life.event || !life.storyConditions.empty())
    return "requires an event or startup conditions";
  if (scenes.Find(id))
    return "begins a scene on startup";
  if (!life.stages.empty()) {
    const auto stageZero =
      std::count_if(life.stages.begin(), life.stages.end(),
                    [](const auto& entry) { return entry.index == 0; });
    const auto starts = std::count_if(
      life.stages.begin(), life.stages.end(),
      [](const auto& entry) { return entry.flags & Life::Stage::StartUp; });
    if (starts != 1 || stageZero != 1 ||
        std::none_of(
          life.stages.begin(), life.stages.end(), [](const auto& entry) {
            return entry.index == 0 && entry.flags == Life::Stage::StartUp;
          }))
      return "requires a different authored startup stage";
    const auto vmad = espm::QuestScriptData::Read(record.rec, cache);
    if (vmad.scripts.size() != 1 || vmad.scripts.front().status & 2 ||
        !vmad.aliases.empty() || vmad.fragments.empty())
      return "requires additional startup script or alias handling";
    const auto root = Lower(vmad.scripts.front().name);
    if (root.rfind("qf_", 0) != 0 ||
        std::any_of(vmad.fragments.begin(), vmad.fragments.end(),
                    [&](const auto& fragment) {
                      return fragment.stage == 0 ||
                        Lower(fragment.script) != root;
                    }))
      return "requires startup fragment execution or multiple script roots";
    staged = true;
  }
  // Only dialogue filters and inert metadata can accompany the initial
  // running flag. Any stage, objective, script, alias or new field needs its
  // own lifecycle handling. NEXT separates dialogue CTDAs from story CTDAs.
  static const std::set<std::string_view> metadata = {
    "EDID", "FULL", "DNAM", "FLTR", "CTDA", "CIS1", "CIS2", "NEXT", "ANAM"
  };
  static const std::set<std::string_view> laterStageFields = {
    "VMAD", "INDX", "QSDT", "CNAM", "QOBJ", "FNAM", "NNAM"
  };
  bool atZero = false, sawLog = false;
  std::string reason;
  espm::RecordHeaderAccess::IterateFields(
    record.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      const std::string_view field(tag, 4);
      if (!reason.empty())
        return;
      if (staged && field == "INDX")
        atZero = size == 4 && !data[0] && !data[1];
      else if (field == "QOBJ" || field == "ANAM")
        atZero = false;
      else if (atZero) {
        if (field != "QSDT" || size != 1 || data[0] || sawLog)
          reason = "startup stage has conditional or authored log effects";
        sawLog = true;
      }
      if (!metadata.count(field) && !(staged && laterStageFields.count(field)))
        reason = "requires startup field " + std::string(field);
    },
    cache);
  return reason;
}
}

QuestNewGameStarts QuestNewGameStarts::Prepare(
  WorldState& world, const std::vector<std::filesystem::path>& plugins,
  const std::filesystem::path& dataDir,
  const std::vector<std::string>& archives,
  std::optional<std::vector<std::string>> requested)
{
  if (world.espmFiles != masters || plugins.size() != masters.size())
    throw std::runtime_error(
      "Original new-game quests require the five original masters");
  if (requested && requested->size() > 1024)
    throw std::runtime_error("Too many opted-in new-game quests");
  std::vector<std::filesystem::path> roots{ dataDir };
  for (const auto& plugin : plugins)
    roots.push_back(std::filesystem::absolute(plugin).parent_path());
  std::set<std::filesystem::path> miscArchives;
  for (const auto& entry : archives) {
    const std::filesystem::path path(entry);
    if (path.filename() == "Skyrim - Misc.bsa")
      miscArchives.insert(
        std::filesystem::absolute(dataDir / path).lexically_normal());
  }
  if (miscArchives.size() > 1)
    throw std::runtime_error("Ambiguous original new-game SEQ archive");
  const auto archive = miscArchives.empty()
    ? std::filesystem::absolute(plugins.at(0)).parent_path() /
      "Skyrim - Misc.bsa"
    : *miscArchives.begin();
  roots.push_back(archive.parent_path());
  const auto& browser = world.GetEspm().GetBrowser();
  const auto registrations = ReadRegistrations(archive, roots, browser);
  if (!requested) {
    requested.emplace();
    // Preserve each original file's word order within the configured load order.
    for (const auto& file : registrations.byMaster)
      for (const auto id : file)
        requested->push_back(FormDesc::FromFormId(id, world.espmFiles).ToString());
  }
  const espm::QuestStartSceneIndex scenes(browser);
  QuestNewGameStarts result;
  std::set<std::string> seen;
  for (const auto& key : *requested) {
    if (!seen.insert(key).second)
      continue;
    try {
      const auto desc = FormDesc::FromString(key);
      const auto id = desc.ToFormId(world.espmFiles);
      const auto found = registrations.counts.find(id);
      if (key != FormDesc::FromFormId(id, world.espmFiles).ToString() ||
          found == registrations.counts.end() || found->second != 1) {
        result.skipped[key] = "missing unique original registration";
        continue;
      }
      bool staged = false;
      const auto reason = Unsupported(world, id, scenes, staged);
      if (!reason.empty()) {
        result.skipped[key] = reason;
        continue;
      }
      if (staged)
        result.staged.push_back(id);
      else
        result.started.push_back(key);
    } catch (const std::runtime_error& error) {
      result.skipped[key] = error.what();
    }
  }
  if (!result.staged.empty()) {
    try {
      result.scripts = QuestScriptRuntime::LoadScripts(world);
    } catch (const std::runtime_error& error) {
      for (const auto id : result.staged)
        result.skipped[FormDesc::FromFormId(id, world.espmFiles).ToString()] =
          error.what();
      result.staged.clear();
    }
  }
  return result;
}
