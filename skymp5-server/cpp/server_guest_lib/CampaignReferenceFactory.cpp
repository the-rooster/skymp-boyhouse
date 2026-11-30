#include "CampaignReferenceFactory.h"
#include "CampaignMovement.h"
#include "CampaignMarkerRead.h"
#include "CampaignReferenceBinding.h"
#include "EvaluateTemplate.h"
#include "FormCallbacks.h"
#include "GetBaseActorValues.h"
#include "InventoryDefaults.h"
#include "LeveledListUtils.h"
#include "LocationalDataUtils.h"
#include "MpActor.h"
#include "Primitive.h"
#include "QuestJournal.h"
#include "QuestVmState.h"
#include "WorldState.h"
#include "libespm/CELL.h"
#include "libespm/Convert.h"
#include "libespm/GroupUtils.h"
#include "libespm/LinkedReference.h"
#include "libespm/RecordFlags.h"
#include "libespm/RecordHeaderAccess.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <iomanip>
#include <random>
#include <set>
#include <sstream>
#include <string_view>

namespace {
using Json = nlohmann::json;
constexpr auto kIdentity = "private.boyhouse.campaignIdentity";

std::string Destination(MpActor& owner, const std::string& areaId)
{
  if (areaId.empty() || areaId.size() > 48 ||
      areaId.find_first_not_of(
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") !=
        std::string::npos)
    throw std::invalid_argument("Invalid campaign allocation area ID");
  return "campaign:" + std::to_string(owner.GetFormId()) + ":" + areaId;
}

// Linked actors and interactive objects have their own admission and load
// lifecycle. Only a passive marker can accompany a requested reference solely
// because a script may need its authored link.
bool IsPassiveMarker(const espm::LookupResult& target, WorldState& world,
                     bool allowEnableParent = true)
{
  if (!target.rec || target.rec->GetType() != "REFR" || target.rec->IsDeleted())
    return false;
  const auto& browser = world.GetEspm().GetBrowser();
  auto& cache = world.GetEspmCache();
  const auto data = espm::Convert<espm::REFR>(target.rec)->GetData(cache);
  if (!data.loc || !data.baseId)
    return false;
  const auto base = browser.LookupById(target.ToGlobalId(data.baseId));
  if (!base.rec || base.rec->IsDeleted() || base.rec->GetType() != "STAT" ||
      !(base.rec->GetFlags() & espm::RecordFlags::IsMarker))
    return false;

  bool passive = true;
  espm::RecordHeaderAccess::IterateFields(
    base.rec,
    [&](const char* tag, uint32_t, const char*) {
      if (!std::memcmp(tag, "VMAD", 4) || !std::memcmp(tag, "DEST", 4))
        passive = false;
    }, cache);
  espm::RecordHeaderAccess::IterateFields(
    target.rec,
    [&](const char* tag, uint32_t, const char*) {
      const std::string_view field(tag, 4);
      if (field != "EDID" && field != "NAME" && field != "DATA" &&
          field != "XLCN" && field != "XSCL" && field != "XLKR" &&
          (field != "XESP" || !allowEnableParent))
        passive = false;
    }, cache);
  return passive;
}

std::vector<uint32_t> WithLinkedMarkers(WorldState& world,
                                       const std::vector<uint32_t>& originals)
{
  const auto& browser = world.GetEspm().GetBrowser();
  std::set<uint32_t> seen;
  // Keep the original allocation order. Visit each reference once, including
  // when links form cycles or several NPCs share a marker.
  std::vector<uint32_t> expanded;
  for (const auto id : originals)
    if (seen.insert(id).second)
      expanded.push_back(id);
  for (size_t i = 0; i < expanded.size(); ++i) {
    const auto source = browser.LookupById(expanded[i]);
    const auto links = espm::GetLinkedReferenceIds(source, world.GetEspmCache());
    if (links.empty())
      continue;
    const auto frame = source.ToGlobalId(espm::GetWorldOrCell(browser, source.rec));
    for (const auto targetId : links) {
      if (seen.contains(targetId))
        continue;
      const auto target = browser.LookupById(targetId);
      if (!frame || !IsPassiveMarker(target, world) ||
          target.ToGlobalId(espm::GetWorldOrCell(browser, target.rec)) != frame)
        continue;
      if (expanded.size() >= 4096)
        throw std::runtime_error("Campaign linked markers exceed allocation batch limit");
      expanded.push_back(targetId);
      seen.insert(targetId);
    }
  }
  return expanded;
}

std::string Identity(const DynamicFields& fields)
{
  const auto& dump = fields.GetValueDump(kIdentity);
  if (dump == "null") {
    std::random_device random;
    std::ostringstream value;
    value << std::hex << std::setfill('0');
    for (int i = 0; i < 4; ++i)
      value << std::setw(8) << static_cast<uint32_t>(random());
    return value.str();
  }
  const auto value = Json::parse(dump).get<std::string>();
  if (value.size() != 32 ||
      value.find_first_not_of("0123456789abcdef") != std::string::npos)
    throw std::runtime_error("Invalid campaign allocation identity");
  return value;
}

struct Allocation
{
  MpActor& owner;
  WorldState& world;
  const espm::CombineBrowser& browser;
  std::string identity;
  std::string instance;
  Json ledger;
  std::map<uint32_t, bool> preparedDisabled;
  uint32_t level;
  QuestVmState vm;
  std::mt19937 random;
  LeveledListUtils::Options options;

  Allocation(MpActor& actor, const std::string& destination,
             uint32_t encounterLevel, bool readVm = true)
    : owner(actor)
    , world(*actor.GetParent())
    , browser(world.GetEspm().GetBrowser())
    , identity(Identity(actor.GetDynamicFields()))
    , instance(destination)
    , level(encounterLevel)
    , vm(readVm ? QuestJournal::PersonalScriptState(actor) : Json::object(),
         {}, {})
    , random(readVm ? std::random_device{}() : 0)
  {
    const auto& saved = owner.GetDynamicFields().GetValueDump(
      CampaignReferenceFactory::kAllocations);
    ledger = saved == "null"
      ? Json{ { "schemaVersion", 1 }, { "copies", Json::object() } }
      : Json::parse(saved);
    if (!ledger.is_object() || ledger.size() != 2 ||
        ledger.at("schemaVersion") != 1 || !ledger.at("copies").is_object() ||
        ledger.at("copies").size() > 100000)
      throw std::runtime_error("Invalid campaign allocation ledger");
    for (const auto& [original, copy] : ledger.at("copies").items()) {
      const auto source = FormDesc::FromString(original);
      if (source.file.empty() || source.ToString() != original ||
          !copy.is_string())
        throw std::runtime_error("Invalid campaign allocation entry");
      const auto target = FormDesc::FromString(copy.get<std::string>());
      if (!target.file.empty() ||
          target.ToFormId(world.espmFiles) < 0xff000000 ||
          target.ToString() != copy.get<std::string>())
        throw std::runtime_error("Invalid campaign allocation target");
    }
    options.random = &random;
    options.readGlobal = [&](uint32_t id) {
      const auto key = FormDesc::FromFormId(id, world.espmFiles).ToString();
      if (const auto value = vm.GetGlobal(key))
        return *value;
      const auto record = browser.LookupById(id);
      std::optional<float> value;
      espm::RecordHeaderAccess::IterateFields(
        record.rec,
        [&](const char* tag, uint32_t size, const char* data) {
          if (std::memcmp(tag, "FLTV", 4))
            return;
          if (size != 4 || value)
            throw std::runtime_error("Invalid allocation global");
          float decoded;
          std::memcpy(&decoded, data, 4);
          value = decoded;
        },
        world.GetEspmCache());
      if (!value || !std::isfinite(*value))
        throw std::runtime_error("Invalid allocation global");
      return *value;
    };
  }

  std::string OriginalKey(uint32_t original) const
  {
    return FormDesc::FromFormId(original, world.espmFiles).ToString();
  }
  std::string Binding(uint32_t original) const
  {
    return Json{
      { "identity", identity },
      { "owner",
        FormDesc::FromFormId(owner.GetFormId(), world.espmFiles).ToString() },
      { "original", OriginalKey(original) }
    }.dump();
  }
  MpObjectReference* Existing(uint32_t original,
                              bool requireCurrentArea = true)
  {
    const auto key = OriginalKey(original);
    const auto binding = Binding(original);
    const auto& indexed = world.GetActorsByPrivateIndexedProperty(
      world.MakePrivateIndexedPropertyMapKey(
        CampaignReferenceBinding::kProperty, binding));
    if (indexed.size() > 1)
      throw std::runtime_error("Duplicate allocated campaign references");
    std::optional<uint32_t> id;
    if (ledger.at("copies").contains(key))
      id = FormDesc::FromString(ledger["copies"][key].get<std::string>())
             .ToFormId(world.espmFiles);
    else if (!indexed.empty())
      id = *indexed.begin(); // Adopt a previously explicitly bound copy.
    if (!id)
      return nullptr;
    const auto form = world.LookupFormByIdNoLoad(*id);
    auto* reference = form ? form->AsObjectReference() : nullptr;
    if (!reference || indexed.size() != 1 || *indexed.begin() != *id ||
        reference->GetDynamicFields().GetValueDump(
          CampaignReferenceBinding::kProperty) != binding ||
        CampaignReferenceBinding::SavedOriginal(
          world, reference->GetChangeForm()) != original)
      throw std::runtime_error(
        "Allocated campaign reference is missing or inconsistent");
    // Do not reroll a deleted copy or a copy already assigned to another area.
    // Cross-area reference migration must be an explicit world transaction.
    if (requireCurrentArea && reference->GetWorldInstance() != instance)
      throw std::runtime_error(
        "Allocated reference belongs to another campaign area");
    return reference;
  }

  bool Disabled(uint32_t original, std::set<uint32_t>& path)
  {
    if (path.size() >= 128 || !path.insert(original).second)
      throw std::runtime_error("Cyclic or excessive enable-parent chain");
    if (const auto prepared = preparedDisabled.find(original);
        prepared != preparedDisabled.end()) {
      path.erase(original);
      return prepared->second;
    }
    if (auto* existing = Existing(original, false)) {
      path.erase(original);
      return existing->IsDisabled() || existing->IsDeleted();
    }
    const auto source = browser.LookupById(original);
    if (!source.rec || source.rec->IsDeleted() ||
        (source.rec->GetType() != "REFR" && source.rec->GetType() != "ACHR"))
      throw std::runtime_error("Invalid campaign enable parent");
    uint32_t parent = 0, flags = 0;
    bool found = false;
    espm::RecordHeaderAccess::IterateFields(
      source.rec,
      [&](const char* tag, uint32_t size, const char* data) {
        if (std::memcmp(tag, "XESP", 4))
          return;
        if (found || size != 8)
          throw std::runtime_error("Invalid enable-parent data");
        found = true;
        std::memcpy(&parent, data, 4);
        flags =
          static_cast<uint8_t>(data[4]); // Three trailing bytes are unused.
        if (flags & ~3u)
          throw std::runtime_error("Unsupported enable-parent flags");
      },
      world.GetEspmCache());
    const bool disabled = parent
      ? (Disabled(source.ToGlobalId(parent), path) != bool(flags & 1u))
      : bool(source.rec->GetFlags() & 0x800u);
    path.erase(original);
    return disabled;
  }

  MpChangeForm Defaults(uint32_t original)
  {
    const auto source = browser.LookupById(original);
    if (original == 0x14 || original >= 0xff000000 || !source.rec ||
        source.rec->IsDeleted() ||
        (source.rec->GetType() != "REFR" && source.rec->GetType() != "ACHR"))
      throw std::runtime_error("Expected a live placed campaign reference");
    const bool actor = source.rec->GetType() == "ACHR";
    const auto data = reinterpret_cast<const espm::REFR*>(source.rec)
                        ->GetData(world.GetEspmCache());
    if (!data.loc || !data.baseId)
      throw std::runtime_error("Campaign reference has no placement/base");
    const auto base = browser.LookupById(source.ToGlobalId(data.baseId));
    if (!base.rec || base.rec->IsDeleted() ||
        (actor && base.rec->GetType() != "NPC_"))
      throw std::runtime_error("Invalid campaign reference base");
    const auto cell =
      source.ToGlobalId(espm::GetWorldOrCell(browser, source.rec));
    const auto cellRecord = browser.LookupById(cell);
    if (!cell || !cellRecord.rec || cellRecord.rec->IsDeleted() ||
        (cellRecord.rec->GetType() != "CELL" &&
         cellRecord.rec->GetType() != "WRLD"))
      throw std::runtime_error("Invalid campaign reference location");
    MpChangeForm result;
    result.recType = actor ? MpChangeForm::ACHR : MpChangeForm::REFR;
    result.baseDesc =
      FormDesc::FromFormId(source.ToGlobalId(data.baseId), world.espmFiles);
    result.worldOrCellDesc = FormDesc::FromFormId(cell, world.espmFiles);
    result.worldInstance = instance;
    result.position = LocationalDataUtils::GetPos(data.loc);
    result.angle = LocationalDataUtils::GetRot(data.loc);
    for (const auto value :
         { result.position.x, result.position.y, result.position.z,
           result.angle.x, result.angle.y, result.angle.z })
      if (!std::isfinite(value))
        throw std::runtime_error("Non-finite campaign placement");
    if (std::abs(result.position.x) > 60000000 ||
        std::abs(result.position.y) > 60000000)
      throw std::runtime_error("Campaign placement exceeds grid bounds");
    std::set<uint32_t> path;
    result.isDisabled = Disabled(original, path);
    result.isDead =
      actor && reinterpret_cast<const espm::ACHR*>(source.rec)->StartsDead();
    result.count = data.count;
    result.baseContainerAdded = true;
    const auto baseId = result.baseDesc.ToFormId(world.espmFiles);
    if (actor) {
      for (const auto id : LeveledListUtils::EvaluateTemplateChain(
             browser, base, level, &options))
        result.templateChain.push_back(
          FormDesc::FromFormId(id, world.espmFiles));
      result.actorValues =
        GetBaseActorValues(&world, baseId, 0, result.templateChain);
      if (result.isDead)
        result.actorValues.healthPercentage = 0;
      result.factions = EvaluateTemplate<espm::NPC_::UseFactions>(
        &world, baseId, result.templateChain,
        [&](const auto& record, const auto& npc) {
          std::vector<Faction> factions;
          for (const auto& faction : npc.factions)
            factions.push_back(
              { FormDesc::FromFormId(record.ToGlobalId(faction.formId),
                                     world.espmFiles),
                faction.rank });
          return factions;
        });
      const auto spells = EvaluateTemplate<espm::NPC_::UseSpelllist>(
        &world, baseId, result.templateChain,
        [&](const auto& record, const auto& npc) {
          std::vector<uint32_t> ids;
          for (const auto id : npc.spells)
            ids.push_back(record.ToGlobalId(id));
          return ids;
        });
      for (const auto id : spells)
        for (const auto& [spell, count] :
             LeveledListUtils::EvaluateListRecurse(
               browser, browser.LookupById(id), 1, level, nullptr, &options))
          result.learnedSpells.LearnSpell(spell);
    }
    auto expand = [&](const espm::CONT::ContainerObject& entry) {
      return LeveledListUtils::EvaluateListRecurse(
        browser, browser.LookupById(entry.formId), entry.count, level, nullptr,
        &options);
    };
    for (const auto& entry :
         GetInventoryObjects(&world, result.templateChain, base))
      for (const auto& [id, count] : expand(entry))
        result.inv.AddItem(id, count);
    for (const auto& entry :
         GetOutfitObjects(&world, result.templateChain, base)) {
      for (const auto& [id, count] : expand(entry)) {
        result.inv.AddItem(id, count);
        Inventory::Entry worn(id, count);
        worn.SetWorn(Inventory::Worn::Right);
        result.equipment.inv.AddItems({ worn });
      }
    }
    if (actor && result.isDead) {
      const auto deathItem = EvaluateTemplate<espm::NPC_::UseTraits>(
        &world, baseId, result.templateChain,
        [](const auto& record, const auto& npc) {
          return record.ToGlobalId(npc.deathItem);
        });
      if (deathItem)
        for (const auto& [id, count] : expand({ deathItem, 1 }))
          result.inv.AddItem(id, count);
    }
    // Match the existing spawn policy for a best inventory weapon, using the
    // same selected inventory rather than rolling any list a second time.
    if (actor) {
      const Inventory::Entry* best = nullptr;
      int damage = -1;
      for (const auto& entry : result.inv.entries) {
        if (const auto* weapon = espm::Convert<espm::WEAP>(
              browser.LookupById(entry.baseId).rec)) {
          const auto data = weapon->GetData(world.GetEspmCache());
          if (!data.weapData)
            throw std::runtime_error("Missing campaign weapon data");
          const auto value = data.weapData->damage;
          if (value > damage) {
            best = &entry;
            damage = value;
          }
        }
      }
      std::erase_if(result.equipment.inv.entries, [&](const auto& entry) {
        return browser.LookupById(entry.baseId).rec->GetType() == "WEAP";
      });
      if (best) {
        auto worn = *best;
        worn.SetWorn(Inventory::Worn::Right);
        result.equipment.inv.AddItems({ worn });
      }
    }
    result.dynamicFields.SetValueDump(CampaignReferenceBinding::kProperty,
                                      Binding(original));
    return result;
  }
  std::vector<uint32_t> Prepare(const std::vector<uint32_t>& originals,
                                MpChangeForm& state,
                                std::vector<MpChangeForm>& copies,
                                const std::vector<uint32_t>& requested)
  {
    std::map<uint32_t, uint32_t> ids;

    for (const auto original : originals) {
      if (ids.contains(original))
        continue;
      uint32_t id;
      if (auto* existing = Existing(original)) {
        id = existing->GetFormId();
      } else {
        auto saved = Defaults(original);
        preparedDisabled.emplace(original, saved.isDisabled);
        id = world.GenerateFormId();
        if (id < 0xff000000)
          throw std::runtime_error("Campaign dynamic ID space exhausted");
        saved.formDesc = FormDesc::FromFormId(id, world.espmFiles);
        copies.push_back(std::move(saved));
      }
      ids.emplace(original, id);
      ledger["copies"][OriginalKey(original)] =
        FormDesc::FromFormId(id, world.espmFiles).ToString();
    }
    const auto dump = ledger.dump();
    if (dump.size() > 8 * 1024 * 1024 || ledger["copies"].size() > 100000)
      throw std::runtime_error("Campaign allocation ledger exceeds limit");

    state.dynamicFields.SetValueDump(kIdentity, Json(identity).dump());
    state.dynamicFields.SetValueDump(CampaignReferenceFactory::kAllocations,
                                     dump);
    // Prepare the return value too: no allocation is allowed to make a
    // successful commit appear to have failed to its caller.
    std::vector<uint32_t> result;
    for (const auto original : requested)
      result.push_back(ids.at(original));
    return result;
  }
};
}

std::optional<CampaignMarkerRead::Observation> CampaignMarkerRead::Inspect(
  MpActor& owner, uint32_t original)
{
  auto& world = *owner.GetParent();
  const auto& browser = world.GetEspm().GetBrowser();
  const auto target = browser.LookupById(original);
  if (!IsPassiveMarker(target, world, false))
    return std::nullopt;

  const auto frame = espm::GetWorldOrCell(browser, target.rec);
  const auto active = owner.GetCellOrWorld().ToFormId(world.espmFiles);
  const auto space = browser.LookupById(active);
  if (!frame || !space.rec || space.rec->IsDeleted() ||
      (space.rec->GetType() != "CELL" && space.rec->GetType() != "WRLD"))
    return std::nullopt;
  // An exterior CELL and its WRLD share one physical frame.
  const auto parent = space.rec->GetType() == "CELL"
    ? espm::GetWorldOrCell(browser, space.rec) : 0u;
  if (target.ToGlobalId(frame) == (parent ? space.ToGlobalId(parent) : active))
    return std::nullopt;
  const auto& instance = owner.GetWorldInstance();
  const auto prefix = "campaign:" + std::to_string(owner.GetFormId()) + ":";
  if (!instance.starts_with(prefix) || instance.size() == prefix.size())
    return std::nullopt;

  const auto identity = CampaignReferenceBinding::GetIdentity(owner);
  Allocation allocation(owner, instance, 1, false);
  if (auto* copy = allocation.Existing(original, false)) {
    if (copy->SharesWorldInstance(owner))
      return std::nullopt; // The transaction may have staged a local change.
    if (copy->IsDeleted())
      throw std::runtime_error("Deleted campaign marker has no visibility state");
    return Observation{ identity, world.LookupFormByIdNoLoad(copy->GetFormId()),
                        copy->GetWorldInstanceEpoch(), copy->IsDisabled() };
  }
  return Observation{ identity, {}, 0,
    bool(target.rec->GetFlags() & espm::RecordFlags::InitiallyDisabled) };
}

Json CampaignReferenceFactory::Snapshot(MpActor& actor)
{
  if (!actor.GetParent() || actor.IsDeleted() ||
      actor.GetParent()->LookupFormByIdNoLoad(actor.GetFormId()).get() !=
        &actor)
    throw std::runtime_error("Invalid campaign projection actor");
  auto& owner = QuestJournal::Owner(actor);
  const auto& instance = actor.GetWorldInstance();
  Json result{ { "schemaVersion", 1 },
               { "actor", actor.GetFormId() },
               { "campaignOwner", owner.GetFormId() },
               { "instance", instance },
               { "contextEpoch",
                 std::to_string(actor.GetWorldInstanceEpoch()) + ":" +
                   std::to_string(owner.GetWorldInstanceEpoch()) },
               { "identity", "" },
               { "references", Json::array() } };
  if (instance.empty())
    return result;
  const auto& fields = owner.GetDynamicFields();
  if (fields.GetValueDump(kAllocations) == "null") {
    if (fields.GetValueDump(kIdentity) != "null")
      result["identity"] = Identity(fields);
    return result;
  }
  // Never generate an identity in response to a read. A nonempty allocation
  // ledger without its original identity is corrupt, not a new campaign.
  if (fields.GetValueDump(kIdentity) == "null")
    throw std::runtime_error("Campaign allocation identity is missing");
  Allocation allocation(owner, instance, 1, false);
  result["identity"] = allocation.identity;
  for (const auto& [key, target] : allocation.ledger.at("copies").items()) {
    const auto original =
      FormDesc::FromString(key).ToFormId(allocation.world.espmFiles);
    auto* copy = allocation.Existing(original, false);
    if (!copy || copy->GetWorldInstance() != instance)
      continue;
    auto& references = result["references"];
    if (references.size() == 4096)
      throw std::runtime_error("Campaign projection exceeds area limit");
    references.push_back({ { "original", original },
                           { "copy", copy->GetFormId() },
                           { "baseId", copy->GetBaseId() },
                           { "kind", copy->AsActor() ? "actor" : "object" },
                           { "disabled", copy->IsDisabled() },
                           { "deleted", copy->IsDeleted() } });
    if (copy->IsCampaignFavorForbidden())
      references.back()["noFavorAllowed"] = true;
  }
  return result;
}

nlohmann::json CampaignReferenceFactory::ChangedInterior(MpActor& owner,
                                                         uint32_t cellId,
                                                         uint32_t witness)
{
  auto* world = owner.GetParent();
  if (!world ||
      world->LookupFormByIdNoLoad(owner.GetFormId()).get() != &owner ||
      !owner.IsCreatedAsPlayer() || owner.GetProfileId() < 0 ||
      owner.IsDeleted() || world->IsRestoring() ||
      !world->IsStorageRestoreReady() || QuestJournal::HasActiveTransaction())
    throw std::runtime_error("Personal interior history is not settled");
  const auto& browser = world->GetEspm().GetBrowser();
  const auto frame = browser.LookupById(cellId);
  if (!frame.rec || frame.rec->IsDeleted())
    throw std::runtime_error(
      "Interior history needs a live destination frame");
  if (frame.rec->GetType() != "CELL" && frame.rec->GetType() != "WRLD")
    throw std::runtime_error(
      "Personal interior history requires a CELL or WRLD");
  const auto* cell = espm::Convert<espm::CELL>(frame.rec);
  if (!cell ||
      !(cell->GetData(world->GetEspmCache()).flags & espm::CELL::Interior))
    return nullptr;
  const auto& fields = owner.GetDynamicFields();
  const auto& stored = fields.GetAsJson();
  if (!stored.contains(kAllocations)) {
    if (witness || stored.contains(kIdentity))
      throw std::runtime_error(
        "Personal interior history has no allocation ledger");
    return nullptr;
  }
  if (!stored.contains(kIdentity) || !stored.at(kIdentity).is_string())
    throw std::runtime_error(
      "Personal interior history has no campaign identity");
  const auto identity = Identity(fields);
  const auto& ledger = stored.at(kAllocations);
  if (!ledger.is_object() || ledger.size() != 2 ||
      ledger.at("schemaVersion") != 1 || !ledger.at("copies").is_object() ||
      ledger.at("copies").size() > 100000)
    throw std::runtime_error("Invalid personal interior allocation ledger");
  const auto& copies = ledger.at("copies");
  const auto ownerKey =
    FormDesc::FromFormId(owner.GetFormId(), world->espmFiles).ToString();
  const auto prefix = "campaign:" + std::to_string(owner.GetFormId()) + ":";
  Json result = nullptr;
  std::set<std::string> otherInteriors;
  bool waitingForStorage = false;
  const auto inspect = [&](const std::string& key, const Json& target) {
    const auto original = FormDesc::FromString(key);
    const auto id = original.ToFormId(world->espmFiles);
    const auto source = browser.LookupById(id);
    if (original.file.empty() || original.ToString() != key || !source.rec ||
        source.rec->IsDeleted() ||
        (source.rec->GetType() != "REFR" && source.rec->GetType() != "ACHR"))
      throw std::runtime_error(
        "Personal interior allocation has no winning placement");
    const auto sourceFrame =
      source.ToGlobalId(espm::GetWorldOrCell(browser, source.rec));
    const auto& targetKey = target.get_ref<const std::string&>();
    const auto desc = FormDesc::FromString(targetKey);
    const auto copyId = desc.ToFormId(world->espmFiles);
    const auto pin = world->LookupFormByIdNoLoad(copyId);
    auto* copy = pin ? pin->AsObjectReference() : nullptr;
    if (sourceFrame != cellId) {
      if (witness)
        throw std::runtime_error("Personal interior witness changed cell");
      // A release is indexed by phase, not by room. Do not route a phase
      // containing references placed in more than one original interior.
      if (!copy || !copy->GetWorldInstance().starts_with(prefix))
        throw std::runtime_error(
          "Personal interior history has a missing or foreign copy");
      const auto otherFrame = browser.LookupById(sourceFrame);
      if (!otherFrame.rec || otherFrame.rec->IsDeleted())
        throw std::runtime_error(
          "Personal interior history has a missing source frame");
      const auto* otherCell = espm::Convert<espm::CELL>(otherFrame.rec);
      if (otherCell &&
          (otherCell->GetData(world->GetEspmCache()).flags &
           espm::CELL::Interior))
        otherInteriors.insert(copy->GetWorldInstance());
      return;
    }
    const auto binding = Json{
      { "owner", ownerKey }, { "identity", identity }, { "original", key }
    }.dump();
    const auto& indexed = world->GetActorsByPrivateIndexedProperty(
      world->MakePrivateIndexedPropertyMapKey(
        CampaignReferenceBinding::kProperty, binding));
    if (!desc.file.empty() || copyId < 0xff000000 ||
        desc.ToString() != targetKey || !copy || indexed.size() != 1 ||
        *indexed.begin() != copyId ||
        copy->GetDynamicFields().GetValueDump(
          CampaignReferenceBinding::kProperty) != binding ||
        CampaignReferenceBinding::SavedOriginal(*world,
                                                copy->GetChangeForm()) != id)
      throw std::runtime_error(
        "Personal interior copy no longer matches its owner and original");
    // NPC state, inventory and quests have separate authority. A materialized
    // historical reference by itself is never proof the room has changed.
    if (source.rec->GetType() != "REFR")
      return;
    const bool baselineDisabled = (source.rec->GetFlags() & 0x800u) != 0;
    if (!copy->IsDeleted() && !copy->IsHarvested() &&
        copy->IsDisabled() == baselineDisabled)
      return;
    if (world->HasCampaignEnableLinks(id))
      throw std::runtime_error(
        "Conditional interior changes need enable-parent routing");
    const auto base = browser.LookupById(copy->GetBaseId());
    const auto* ref = espm::Convert<espm::REFR>(source.rec);
    const auto placed = ref->GetData(world->GetEspmCache());
    const bool pickup = base.rec && base.rec->GetType() == "MISC" &&
      copy->IsHarvested() && copy->IsDisabled() && !baselineDisabled;
    const bool visibility = base.rec &&
      (base.rec->GetType() == "STAT" || base.rec->GetType() == "ACTI" ||
       base.rec->GetType() == "MISC") &&
      !copy->IsHarvested() && copy->IsDisabled() != baselineDisabled;
    if (!base.rec || base.rec->IsDeleted() || copy->IsDeleted() ||
        (!pickup && !visibility) || !placed.loc ||
        copy->GetCellOrWorld().ToFormId(world->espmFiles) != cellId ||
        copy->GetPos() != LocationalDataUtils::GetPos(placed.loc))
      throw std::runtime_error(
        "Unsupported or moved private interior mutation");
    if (!IsSavedWitness(*copy))
      waitingForStorage = true;
    const auto& phase = copy->GetWorldInstance();
    if (!phase.starts_with(prefix))
      throw std::runtime_error("Interior mutation belongs to another owner");
    const auto area = phase.substr(prefix.size());
    if (Destination(owner, area) != phase ||
        (!result.is_null() && result.at("id") != area))
      throw std::runtime_error(
        "Interior mutations disagree about their private area");
    if (result.is_null() || id < result.at("witness").get<uint32_t>())
      result = { { "id", area },
                 { "worldOrCell", cellId },
                 { "witness", id },
                 { "copy", copyId } };
  };
  if (witness) {
    const auto key =
      FormDesc::FromFormId(witness, world->espmFiles).ToString();
    if (!copies.contains(key))
      throw std::runtime_error("Personal interior witness is missing");
    inspect(key, copies.at(key));
  } else {
    for (const auto& [key, target] : copies.items())
      inspect(key, target);
    if (!result.is_null() &&
        otherInteriors.contains(
          Destination(owner, result.at("id").get<std::string>())))
      throw std::runtime_error(
        "A saved phase contains placements in two interiors");
  }
  return waitingForStorage ? Json("pending") : result;
}

std::vector<uint32_t> CampaignReferenceFactory::Ensure(
  MpActor& owner, const std::vector<uint32_t>& originals,
  uint32_t encounterLevel)
{
  const auto prefix = "campaign:" + std::to_string(owner.GetFormId()) + ":";
  if (!owner.GetWorldInstance().starts_with(prefix) ||
      owner.GetWorldInstance().size() <= prefix.size())
    throw std::runtime_error(
      "Campaign allocation requires the owning private phase");
  return EnsureForInstance(owner, owner.GetWorldInstance(), originals,
                           encounterLevel);
}

std::vector<uint32_t> CampaignReferenceFactory::Prepare(
  MpActor& owner, const std::string& areaId,
  const std::vector<uint32_t>& originals, uint32_t encounterLevel)
{
  return EnsureForInstance(owner, Destination(owner, areaId), originals,
                           encounterLevel);
}

std::vector<uint32_t> CampaignReferenceFactory::EnsureForInstance(
  MpActor& owner, const std::string& instance,
  const std::vector<uint32_t>& originals, uint32_t encounterLevel)
{
  if (!owner.GetParent() || QuestJournal::HasActiveTransaction() ||
      owner.GetParent()->LookupFormByIdNoLoad(owner.GetFormId()).get() !=
        &owner ||
      owner.GetFormId() < 0xff000000 || owner.IsDeleted() || !encounterLevel ||
      encounterLevel > 65535 || originals.size() > 4096)
    throw std::runtime_error("Invalid campaign allocation request");
  QuestJournal::RequirePersonalJobAccess(owner);
  if (originals.empty())
    return {};
  Allocation allocation(owner, instance, encounterLevel);
  std::vector<MpChangeForm> copies;
  auto state = owner.GetChangeForm();
  const auto expanded = WithLinkedMarkers(allocation.world, originals);
  auto result = allocation.Prepare(expanded, state, copies, originals);
  if (!copies.empty() || state.dynamicFields != owner.GetDynamicFields())
    allocation.world.CommitCampaignReferences(owner, std::move(state), copies);
  return result;
}

std::vector<uint32_t> CampaignReferenceFactory::EnsureArea(
  MpActor& owner, uint32_t worldOrCell, const NiPoint3& center, float radius,
  uint32_t encounterLevel)
{
  const auto prefix = "campaign:" + std::to_string(owner.GetFormId()) + ":";
  if (!owner.GetWorldInstance().starts_with(prefix) ||
      owner.GetWorldInstance().size() <= prefix.size())
    throw std::runtime_error(
      "Campaign allocation requires the owning private phase");
  return EnsureAreaForInstance(owner, owner.GetWorldInstance(), worldOrCell,
                               center, radius, encounterLevel);
}

std::vector<uint32_t> CampaignReferenceFactory::PrepareArea(
  MpActor& owner, const std::string& areaId, uint32_t worldOrCell,
  const NiPoint3& center, float radius, uint32_t encounterLevel)
{
  return EnsureAreaForInstance(owner, Destination(owner, areaId), worldOrCell,
                               center, radius, encounterLevel);
}

namespace {
std::vector<uint32_t> AreaOriginals(MpActor& owner, uint32_t worldOrCell,
                                    const NiPoint3& center, float radius)
{
  if (!owner.GetParent() || !std::isfinite(radius) || radius <= 0 ||
      radius > 65536 || !std::isfinite(center.x) || !std::isfinite(center.y) ||
      !std::isfinite(center.z) || std::abs(center.x) + radius > 60000000 ||
      std::abs(center.y) + radius > 60000000)
    throw std::runtime_error("Invalid campaign allocation area");
  auto& world = *owner.GetParent();
  const auto& browser = world.GetEspm().GetBrowser();
  const auto cell = browser.LookupById(worldOrCell);
  if (!cell.rec || cell.rec->IsDeleted() ||
      (cell.rec->GetType() != "CELL" && cell.rec->GetType() != "WRLD"))
    throw std::runtime_error("Invalid campaign allocation world/cell");
  std::set<uint32_t> originals;
  for (size_t file = 0; file < world.espmFiles.size(); ++file) {
    const auto rawCell =
      espm::utils::GetMappedId(worldOrCell, *browser.GetRawMapping(file));
    for (int x = int((center.x - radius) / 4096);
         x <= int((center.x + radius) / 4096); ++x) {
      for (int y = int((center.y - radius) / 4096);
           y <= int((center.y + radius) / 4096); ++y) {
        const auto records =
          browser.GetRecordsAtPos(rawCell, int16_t(x), int16_t(y));
        for (const auto* candidate : *records[file]) {
          const auto id = espm::utils::GetMappedId(
            candidate->GetId(), *browser.GetCombMapping(file));
          if (id == 0x14)
            continue;
          const auto source = browser.LookupById(id);
          if (!source.rec || source.rec->IsDeleted() ||
              source.ToGlobalId(espm::GetWorldOrCell(browser, source.rec)) !=
                worldOrCell)
            continue;
          if (source.rec->GetType() != "REFR" &&
              source.rec->GetType() != "ACHR")
            throw std::runtime_error(
              "Campaign area reference changed record type");
          const auto data = reinterpret_cast<const espm::REFR*>(source.rec)
                              ->GetData(world.GetEspmCache());
          if (!data.loc)
            throw std::runtime_error(
              "Campaign area reference has no placement");
          const double dx = double(data.loc->pos[0]) - center.x;
          const double dy = double(data.loc->pos[1]) - center.y;
          const double dz = double(data.loc->pos[2]) - center.z;
          if (dx * dx + dy * dy + dz * dz <= double(radius) * radius)
            originals.insert(id);
          if (originals.size() > 4096)
            throw std::runtime_error(
              "Campaign area allocation exceeds batch limit");
        }
      }
    }
  }
  return { originals.begin(), originals.end() };
}
}

std::vector<uint32_t> CampaignReferenceFactory::EnsureAreaForInstance(
  MpActor& owner, const std::string& instance, uint32_t worldOrCell,
  const NiPoint3& center, float radius, uint32_t encounterLevel)
{
  return EnsureForInstance(owner, instance,
                           AreaOriginals(owner, worldOrCell, center, radius),
                           encounterLevel);
}

void CampaignReferenceFactory::ValidateExistingArea(MpActor& owner,
                                                    const std::string& areaId,
                                                    uint32_t worldOrCell,
                                                    const NiPoint3& center,
                                                    float radius)
{
  const auto instance = Destination(owner, areaId);
  if (!owner.GetParent() || owner.IsDeleted() ||
      owner.GetFormId() < 0xff000000 ||
      owner.GetParent()->LookupFormByIdNoLoad(owner.GetFormId()).get() !=
        &owner ||
      owner.GetWorldInstance() != instance)
    throw std::runtime_error("Invalid existing campaign allocation owner");
  const auto& fields = owner.GetDynamicFields();
  if (fields.GetValueDump(kIdentity) == "null" ||
      fields.GetValueDump(kAllocations) == "null")
    throw std::runtime_error("Existing campaign allocation is missing");
  Allocation allocation(owner, instance, 1, false);
  const auto roots = AreaOriginals(owner, worldOrCell, center, radius);
  for (const auto original : WithLinkedMarkers(allocation.world, roots)) {
    // Index-only bindings may be adopted by explicit preparation, never by
    // resume. Deleted/disabled copies still satisfy the saved allocation.
    if (!allocation.ledger.at("copies").contains(
          allocation.OriginalKey(original)) ||
        !allocation.Existing(original))
      throw std::runtime_error(
        "Existing campaign area allocation is incomplete");
  }
}

namespace {
NiPoint3 SavedPoint(const Json& values)
{
  if (!values.is_array() || values.size() != 3 ||
      !std::all_of(values.begin(), values.end(),
                   [](const Json& v) { return v.is_number(); }))
    throw std::runtime_error("Malformed visitor baseline point");
  NiPoint3 point{ values.at(0).get<float>(), values.at(1).get<float>(),
                  values.at(2).get<float>() };
  if (!std::isfinite(point.x) || !std::isfinite(point.y) ||
      !std::isfinite(point.z))
    throw std::runtime_error("Nonfinite visitor baseline point");
  return point;
}

Json VisitorBaseline(MpActor& visitor, uint32_t host, const std::string& phase)
{
  const auto& bytes =
    visitor.GetDynamicFields().GetValueDump(CampaignMovementPlan::kProperty);
  if (bytes.size() > 1024 * 1024)
    throw std::runtime_error("Visitor baseline exceeds limit");
  auto value = Json::parse(bytes);
  const auto& files = visitor.GetParent()->espmFiles;
  const auto& sequence = value.at("sequence");
  const auto& identity =
    value.at("campaignIdentity").get_ref<const std::string&>();
  const auto& primitives = value.at("primitives");
  if (value.size() != 10 || !value.at("schemaVersion").is_number_integer() ||
      value.at("schemaVersion") != 1 ||
      value.at("source") != visitor.GetChangeForm().formDesc.ToString() ||
      value.at("owner") != FormDesc::FromFormId(host, files).ToString() ||
      value.at("instance") != phase ||
      value.at("cell") != visitor.GetCellOrWorld().ToString() ||
      !sequence.is_number_unsigned() || sequence == 0 ||
      sequence.get<uint64_t>() >= 9007199254740991ULL ||
      identity.size() != 32 ||
      identity.find_first_not_of("0123456789abcdef") != std::string::npos ||
      !primitives.is_array() || primitives.size() > 64)
    throw std::runtime_error("Invalid saved visitor identity or sequence");
  const auto samePoint = [](const Json& values, const NiPoint3& actual) {
    return values == Json::array({ actual.x, actual.y, actual.z });
  };
  SavedPoint(value.at("position"));
  SavedPoint(value.at("angle"));
  if (!samePoint(value.at("position"), visitor.GetPos()) ||
      !samePoint(value.at("angle"), visitor.GetAngle()))
    throw std::runtime_error("Saved visitor pose changed");
  auto canonicalForm = [&](const Json& v, bool dynamic) {
    const auto& text = v.get_ref<const std::string&>();
    const auto desc = FormDesc::FromString(text);
    const auto id = desc.ToFormId(files);
    if ((id >= 0xff000000) != dynamic || !id ||
        FormDesc::FromFormId(id, files).ToString() != text)
      throw std::runtime_error("Malformed visitor reference identity");
    return id;
  };
  std::string previous;
  std::set<uint32_t> physical;
  for (const auto& target : primitives) {
    const auto& original = target.at("target").get_ref<const std::string&>();
    const auto id = canonicalForm(original, false);
    const auto copy = canonicalForm(target.at("reference"), true);
    const auto position = SavedPoint(target.at("position"));
    const auto angle = SavedPoint(target.at("angle"));
    const auto bounds = SavedPoint(target.at("bounds"));
    const auto& templates = target.at("templates");
    if (target.size() != 7 || id == 0x14 || original <= previous ||
        copy == host || copy == visitor.GetFormId() ||
        !physical.insert(copy).second || !templates.is_array() ||
        templates.size() > 128 || !target.at("inside").is_boolean() ||
        angle.x || angle.y || bounds.x <= 0 || bounds.y <= 0 || bounds.z <= 0)
      throw std::runtime_error("Invalid saved visitor primitive roster");
    for (const auto& entry : templates)
      canonicalForm(entry, false);
    const auto vertices = Primitive::GetVertices(position, angle, bounds);
    const bool inside = Primitive::IsInside(
      visitor.GetPos(), Primitive::CreateGeoPolygonProc(vertices));
    if (inside != target.at("inside").get<bool>())
      throw std::runtime_error("Inconsistent saved visitor occupancy");
    previous = original;
  }
  return value;
}
}

std::shared_ptr<const SaveReceipt> CampaignReferenceFactory::RecoverVisitor(
  MpActor& visitor, const std::string& expectedForeignPhase,
  const std::string& areaId, uint32_t worldOrCell, const NiPoint3& center,
  float radius, uint32_t encounterLevel,
  const std::function<bool()>& stillCurrent)
{
  auto* world = visitor.GetParent();
  if (!world || !world->IsStorageRestoreReady() || world->IsRestoring() ||
      world->IsClearing() || QuestJournal::HasActiveTransaction() ||
      !stillCurrent || !stillCurrent() || !encounterLevel ||
      encounterLevel > 65535)
    throw std::runtime_error("Cold visitor recovery is unavailable");
  const auto pin = world->LookupFormByIdNoLoad(visitor.GetFormId());
  if (pin.get() != &visitor)
    throw std::runtime_error("Unregistered visitor");
  // Restored forms already carry this server's network callbacks. Copy them
  // without invoking a user-defined factory while the resume lease is held.
  const auto callbacks = visitor.GetCallbacks();
  if (!stillCurrent() ||
      world->LookupFormByIdNoLoad(visitor.GetFormId()) != pin ||
      !world->IsStorageRestoreReady() || world->IsRestoring() ||
      world->IsClearing())
    throw std::runtime_error("Visitor recovery context changed");
  visitor.RequireIsolatedVisitor();
  for (const auto& [cell, space] : world->grids)
    if (space.grid && space.grid->Contains(&visitor))
      throw std::runtime_error(
        "Visitor still participates in a physical grid");
  for (const auto& [ref, host] : world->hosters)
    if (ref == visitor.GetFormId() || host == visitor.GetFormId())
      throw std::runtime_error("Visitor has outstanding hosting authority");
  const auto destination = Destination(visitor, areaId);
  const auto formerHost =
    QuestJournal::ParseCampaignOwnerId(expectedForeignPhase, true);
  if (formerHost < 0xff000000 || formerHost == visitor.GetFormId() ||
      expectedForeignPhase !=
        "campaign:" + std::to_string(formerHost) + ":" + areaId ||
      visitor.GetWorldInstance() != expectedForeignPhase ||
      visitor.GetCellOrWorld().ToFormId(world->espmFiles) != worldOrCell)
    throw std::runtime_error("Visitor belongs to another saved area");
  const auto position = visitor.GetPos();
  const float distance = (position - center).Length();
  if (!std::isfinite(distance) || distance > radius)
    throw std::runtime_error("Visitor is outside the configured area");

  auto baseline = VisitorBaseline(visitor, formerHost, expectedForeignPhase);
  const auto originals = AreaOriginals(visitor, worldOrCell, center, radius);
  if (visitor.GetDynamicFields().GetValueDump(kAllocations) != "null" &&
      visitor.GetDynamicFields().GetValueDump(kIdentity) == "null")
    throw std::runtime_error(
      "Visitor has lost its personal allocation identity");
  Allocation allocation(visitor, destination, encounterLevel);
  if (baseline.at("campaignIdentity") == allocation.identity)
    throw std::runtime_error(
      "Personal and visited campaign identities coincide");
  const auto expanded = WithLinkedMarkers(*world, originals);
  const std::set<uint32_t> roots(originals.begin(), originals.end());
  for (const auto id : expanded)
    if (!roots.contains(id) &&
        (!allocation.ledger.at("copies").contains(allocation.OriginalKey(id)) ||
         !allocation.Existing(id)))
      throw std::runtime_error("Linked marker requires personal area preparation");
  std::set<uint32_t> destinationRefs(expanded.begin(), expanded.end());
  for (const auto& [key, target] : allocation.ledger.at("copies").items()) {
    const auto id = FormDesc::FromString(key).ToFormId(world->espmFiles);
    auto* copy = allocation.Existing(id, false);
    if (!copy)
      throw std::runtime_error("Missing personal reference copy");
    if (copy->GetWorldInstance() == destination)
      destinationRefs.insert(id);
  }
  if (destinationRefs.size() > 4096)
    throw std::runtime_error(
      "Personal recovery projection exceeds its area limit");
  auto state = visitor.GetChangeForm();
  std::vector<MpChangeForm> copies;
  allocation.Prepare(originals, state, copies, originals);
  const auto x = static_cast<int>(position.x / 4096),
             y = static_cast<int>(position.y / 4096);
  // A first-time entry needs genuine load events. A reconnect may only
  // restore reference relationships whose initialization already ran.
  for (const auto& copy : copies)
    if (!copy.isDisabled && !copy.isDeleted &&
        copy.worldOrCellDesc == visitor.GetCellOrWorld() &&
        std::abs(static_cast<int>(copy.position.x / 4096) - x) <= 1 &&
        std::abs(static_cast<int>(copy.position.y / 4096) - y) <= 1)
      throw std::runtime_error(
        "Personal destination requires first-time reference initialization");

  const auto& journalDump =
    state.dynamicFields.GetValueDump(QuestJournal::kProperty);
  // Allocation validated this personal journal while reading its VM state.
  const Json journal =
    journalDump == "null" ? Json::object() : Json::parse(journalDump);
  std::map<std::string, Json> roster;
  if (const auto grid = world->grids.find(worldOrCell);
      grid != world->grids.end()) {
    auto snapshot = *grid->second.grid;
    for (auto* ref :
         snapshot.GetNeighboursByPosition(int16_t(x), int16_t(y))) {
      if (ref->IsDisabled() || ref->IsDeleted() ||
          ref->GetWorldInstance() != destination)
        continue;
      const auto saved = ref->GetChangeForm();
      const auto id = CampaignReferenceBinding::SavedOriginal(*world, saved);
      const auto key = allocation.OriginalKey(id);
      if (!allocation.ledger.at("copies").contains(key) ||
          allocation.Existing(id) != ref ||
          !journal.contains("referenceInit") ||
          !journal.at("referenceInit").contains(key) ||
          ref->HasPendingCampaignMovement())
        throw std::runtime_error(
          "Personal reference is not ready for visitor recovery");
      if (ref->HasPrimitive() &&
          (!roster.emplace(key, ref->PersonalRecoveryPrimitive(key, position))
              .second ||
           roster.size() > 64))
        throw std::runtime_error("Invalid personal recovery primitive roster");
    }
  }
  baseline["owner"] = state.formDesc.ToString();
  baseline["instance"] = destination;
  baseline["campaignIdentity"] = allocation.identity;
  baseline["primitives"] = Json::array();
  for (auto& [key, entry] : roster)
    baseline["primitives"].push_back(std::move(entry));
  const auto dump = baseline.dump();
  if (dump.size() > 1024 * 1024)
    throw std::runtime_error(
      "Personal recovery movement baseline exceeds limit");
  state.dynamicFields.SetValueDump(CampaignMovementPlan::kProperty, dump);
  state.worldInstance = destination;
  return world->CommitCampaignReferences(visitor, std::move(state), copies,
                                         &callbacks, stillCurrent);
}
