#include "QuestNewGameStarts.h"
#include "CampaignFactionApi.h"
#include "FormDesc.h"
#include "QuestScriptRuntime.h"
#include "WorldState.h"
#include "libespm/ACHR.h"
#include "libespm/NPC_.h"
#include "libespm/QuestAliasData.h"
#include "libespm/QuestLifecycleData.h"
#include "libespm/QuestStartSceneIndex.h"
#include "libespm/RecordFlags.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/Utils.h"
#ifndef NO_BSA
#  include <bsa/tes4.hpp>
#endif
#include <algorithm>
#include <cctype>
#include <iterator>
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

// At birth no owner/copy state, reservations or reference changes exist yet.
// Bind only unparented persistent originals with unconditional initial state.
uint32_t InitialOriginal(WorldState& world, const espm::LookupResult& quest,
                         const espm::QuestAliasDefinition& alias)
{
  // These fill flags only relax selection. Each accepted binding still has a
  // single authored target. Reserve Reference would acquire an exclusive claim.
  constexpr uint32_t optional = 0x2, allowReuse = 0x8, allowDead = 0x10,
                     allowDisabled = 0x80, allowReserved = 0x200;
  constexpr auto passiveFlags =
    optional | allowReuse | allowDead | allowDisabled | allowReserved;
  if (alias.kind != espm::QuestAliasDefinition::Kind::Reference ||
      (alias.flags & ~passiveFlags) ||
      (alias.Has("ALFC") && (alias.flags & ~optional)) ||
      alias.creation || !alias.conditions.empty() ||
      !alias.unknownFields.empty())
    return 0;
  for (const auto& [tag, entries] : alias.fields) {
    if (tag == "ALFC" || tag == "ALID" || tag == "FNAM" || tag == "ALUA" ||
        tag == "ALFR")
      continue;
    if ((tag == "VTCK" || tag == "KSIZ" || tag == "COCT") &&
        alias.Unsigned(tag) == 0)
      continue;
    return 0;
  }
  const auto unique = alias.Unsigned("ALUA"), forced = alias.Unsigned("ALFR");
  if (bool(unique) == bool(forced))
    return 0;
  // The logical player is supplied by the campaign when the alias is used.
  // Its saved binding must never be a network actor or a private NPC copy.
  if ((unique && quest.ToGlobalId(*unique) == 7) ||
      (forced && quest.ToGlobalId(*forced) == 0x14))
    return 0x14;
  auto& loader = world.GetEspm();
  const auto& browser = loader.GetBrowser();
  uint32_t original;
  if (unique) {
    const auto& placements =
      loader.GetPlacedActorsByBase(quest.ToGlobalId(*unique));
    if (placements.size() != 1)
      return 0;
    original = placements.front();
  } else
    original = quest.ToGlobalId(*forced);
  const auto placed = browser.LookupById(original);
  // ALUA identifies a unique actor by base. Its single winning ACHR has a
  // stable plugin ID even when the original placement is temporary. ALFR
  // still requires a persistent reference.
  if (!placed.rec || placed.rec->IsDeleted() ||
      (!unique && !(placed.rec->GetFlags() & espm::RecordFlags::PersistentReference)) ||
      (!(alias.flags & allowDisabled) &&
       (placed.rec->GetFlags() & espm::RecordFlags::InitiallyDisabled)))
    return 0;
  const bool actor = placed.rec->GetType() == "ACHR";
  if ((!actor && placed.rec->GetType() != "REFR") || (unique && !actor))
    return 0;
  auto& cache = world.GetEspmCache();
  const auto data =
    reinterpret_cast<const espm::REFR*>(placed.rec)->GetData(cache);
  if (!data.baseId || !data.loc)
    return 0;
  const auto base = browser.LookupById(placed.ToGlobalId(data.baseId));
  if (!base.rec || base.rec->IsDeleted())
    return 0;
  if (actor) {
    if (base.rec->GetType() != "NPC_" ||
        reinterpret_cast<const espm::ACHR*>(placed.rec)->StartsDead())
      return 0;
    const auto npc =
      reinterpret_cast<const espm::NPC_*>(base.rec)->GetData(cache);
    if (!npc.isUnique || npc.baseTemplate)
      return 0;
  } else if (base.rec->GetType() != "STAT" ||
             !(base.rec->GetFlags() & espm::RecordFlags::IsMarker))
    return 0;
  bool parent = false;
  espm::RecordHeaderAccess::IterateFields(
    placed.rec,
    [&](const char* tag, uint32_t, const char*) {
      if (std::string_view(tag, 4) == "XESP")
        parent = true;
    },
    cache);
  if (parent ||
      !CampaignFactionApi::RedundantAliasFactions(world, quest, alias,
                                                  original))
    return 0;
  return original;
}

std::string Unsupported(WorldState& world, uint32_t id,
                        const espm::QuestStartSceneIndex& scenes,
                        QuestBirthStage& stage)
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
  const auto vmad = espm::QuestScriptData::Read(record.rec, cache);
  const auto aliases = espm::QuestAliasData::Read(record.rec, cache);
  if (!life.stages.empty() || !vmad.scripts.empty() || !aliases.aliases.empty()) {
    const auto start = std::find_if(
      life.stages.begin(), life.stages.end(),
      [](const auto& entry) { return entry.flags & Life::Stage::StartUp; });
    if (start != life.stages.end()) {
      if (start->flags != Life::Stage::StartUp ||
          std::count_if(life.stages.begin(), life.stages.end(),
                        [&](const auto& entry) {
                          return (entry.flags & Life::Stage::StartUp) ||
                            entry.index == start->index;
                        }) != 1)
        return "requires a different authored startup stage";
      stage.index = start->index;
    }
    if (!life.stages.empty() && vmad.scripts.empty())
      return "requires additional startup script handling";
    for (const auto& script : vmad.scripts) {
      if (script.name.empty() || script.status & 2 ||
          !stage.roots.insert(Lower(script.name)).second)
        return "invalid startup quest script root";
    }
    if (stage.index && (stage.roots.size() != 1 ||
                        !stage.roots.begin()->starts_with("qf_") ||
                        vmad.fragments.empty()))
      return "requires additional startup script handling";
    for (const auto& fragment : vmad.fragments) {
      if (!stage.roots.count(Lower(fragment.script)))
        return "requires additional fragment script roots";
    }
    std::set<uint32_t> selected;
    for (const auto& def : aliases.aliases) {
      const auto original = InitialOriginal(world, record, def);
      if (!original || !selected.insert(original).second ||
          !stage.aliases.emplace(def.id, original).second)
        return "requires a private reference state, reservation, alias "
               "effect, or unsupported original";
    }
    // The original stage-zero class has no startup fragment. A bound-alias
    // stage can run an authored fragment only after VM bytecode verification.
    if (start != life.stages.end() && stage.aliases.empty() &&
        (start->index ||
         std::any_of(vmad.fragments.begin(), vmad.fragments.end(),
                     [&](const auto& f) { return f.stage == start->index; })))
      return "requires startup fragment execution";
    for (const auto& binding : vmad.aliases) {
      if (record.ToGlobalId(binding.object.formId) != id ||
          !stage.aliases.count(binding.object.alias))
        return "invalid startup alias script owner";
      for (const auto& script : binding.scripts) {
        if (script.status & 2 ||
            !stage.roots
               .insert("alias:" + std::to_string(binding.object.alias) + "/" +
                       Lower(script.name))
               .second)
          return "invalid startup alias script root";
      }
    }
    stage.quest = id;
  }
  // Only dialogue filters and inert metadata can accompany the initial
  // running flag. Later stage data never executes until a stage is set. NEXT separates dialogue CTDAs from story CTDAs.
  static const std::set<std::string_view> metadata = {
    "EDID", "FULL", "DNAM", "FLTR", "CTDA", "CIS1", "CIS2", "NEXT", "ANAM"
  };
  static const std::set<std::string_view> laterStageFields = {
    "VMAD", "INDX", "QSDT", "CNAM", "QOBJ", "FNAM", "NNAM"
  };
  static const std::set<std::string_view> aliasFields = {
    "ALST", "ALFC", "ALID", "ALUA", "ALFR",
    "ALED", "VTCK", "KSIZ", "COCT", "QSTA"
  };
  bool atStart = false, sawLog = false;
  std::string reason;
  espm::RecordHeaderAccess::IterateFields(
    record.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      const std::string_view field(tag, 4);
      if (!reason.empty())
        return;
      if (stage.index && field == "INDX")
        atStart = size == 4 &&
          (uint8_t(data[0]) | (uint16_t(uint8_t(data[1])) << 8)) ==
            *stage.index;
      else if (field == "QOBJ" || field == "ANAM")
        atStart = false;
      else if (atStart) {
        if (field != "QSDT" || size != 1 || data[0] || sawLog)
          reason = "startup stage has conditional or authored log effects";
        sawLog = true;
      }
      if (!metadata.count(field) &&
          !(stage.quest && laterStageFields.count(field)) &&
          !(!stage.aliases.empty() && aliasFields.count(field)))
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
    // Preserve each original file's word order within the configured load
    // order.
    for (const auto& file : registrations.byMaster)
      for (const auto id : file)
        requested->push_back(
          FormDesc::FromFormId(id, world.espmFiles).ToString());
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
      QuestBirthStage stage;
      const auto reason = Unsupported(world, id, scenes, stage);
      if (!reason.empty()) {
        result.skipped[key] = reason;
        continue;
      }
      if (stage.quest)
        result.staged.push_back(std::move(stage));
      else
        result.started.push_back(key);
    } catch (const std::runtime_error& error) {
      result.skipped[key] = error.what();
    }
  }
  if (!result.staged.empty()) {
    try {
      result.scripts = QuestScriptRuntime::LoadScripts(world);
      result.scriptIndex = std::make_shared<const VirtualMachine::ScriptIndex>(
        VirtualMachine::IndexScripts(result.scripts));
    } catch (const std::runtime_error& error) {
      for (const auto& stage : result.staged)
        result.skipped[FormDesc::FromFormId(stage.quest, world.espmFiles)
                         .ToString()] = error.what();
      result.staged.clear();
    }
  }
  return result;
}
