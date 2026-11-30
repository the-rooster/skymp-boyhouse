#include "CampaignInventoryApi.h"
#include "CampaignReferenceBinding.h"
#include "CampaignFactionApi.h"
#include "libespm/QuestAliasData.h"
#include "CampaignRewardContext.h"
#include "EvaluateTemplate.h"
#include "LeveledListUtils.h"
#include "MpActor.h"
#include "QuestJournal.h"
#include "WorldState.h"
#include "libespm/LIGH.h"
#include "libespm/Utils.h"
#include <algorithm>
#include <climits>
#include <set>

uint32_t CampaignInventoryApi::RequireBaseItem(MpActor& actor, uint32_t id)
{
  if (!actor.GetParent())
    throw std::runtime_error("Unregistered campaign inventory actor");
  auto& world = *actor.GetParent();
  const auto record = world.GetEspm().GetBrowser().LookupById(id);
  if (!record.rec || record.rec->IsDeleted() ||
      (!espm::utils::IsItem(record.rec->GetType()) &&
       record.rec->GetType() != "KEYM"))
    throw std::runtime_error(
      "Campaign inventory currently requires a concrete base item");
  if (record.rec->GetType() == "LIGH" &&
      !(espm::Convert<espm::LIGH>(record.rec)
          ->GetData(world.GetEspmCache())
          .data.flags &
        espm::LIGH::CanBeCarried))
    throw std::runtime_error("Campaign inventory requires a carryable light");
  return id;
}
namespace {
uint32_t Count(const VarValue& value)
{
  if (value.GetType() != VarValue::kType_Integer)
    throw std::invalid_argument("Inventory count must be an integer");
  const auto count = static_cast<int32_t>(value);
  if (count < 0)
    throw std::invalid_argument("Inventory count must not be negative");
  return count;
}
void Silent(const VarValue& value)
{
  if (value.GetType() != VarValue::kType_Bool)
    throw std::invalid_argument("Inventory silent argument must be a boolean");
}
uint64_t Total(const Inventory& inventory, uint32_t item)
{
  uint64_t count = 0;
  for (const auto& entry : inventory.entries)
    if (entry.baseId == item)
      count += entry.count;
  return count;
}
// A default already worn by this private NPC can be acknowledged without
// changing its base NPC, other copies, inventory, or equipment. Actual swaps
// require transactionally replacing and replicating the outfit.
void RequireWornDefault(MpActor& actor, uint32_t original, uint32_t outfitId)
{
  auto& target = CampaignReferenceBinding::Resolve(actor, original);
  if (original == 0x14 || !target.AsActor())
    throw std::runtime_error("SetOutfit requires a private NPC");
  const auto& state = QuestJournal::ReadReference(actor, target);
  if (state.profileId >= 0 || state.isDead || !state.baseContainerAdded)
    throw std::runtime_error(
      "SetOutfit requires initialized living NPC equipment");
  auto& world = *actor.GetParent();
  const auto& browser = world.GetEspm().GetBrowser();
  const auto expected = EvaluateTemplate<espm::NPC_::UseInventory>(
    &world, state.baseDesc.ToFormId(world.espmFiles), state.templateChain,
    [](const auto& record, const auto& npc) {
      return record.ToGlobalId(npc.defaultOutfitId);
    });
  const auto record = browser.LookupById(outfitId);
  const auto* outfit = espm::Convert<espm::OTFT>(record.rec);
  if (!outfitId || expected != outfitId || !outfit || record.rec->IsDeleted())
    throw std::runtime_error(
      "Changing the private NPC's default outfit is unsupported");
  const auto items = outfit->GetData(world.GetEspmCache());
  if (!items.count || items.count > 32)
    throw std::runtime_error("Unsupported default outfit contents");
  std::set<uint32_t> garments;
  uint32_t occupied = 0;
  for (uint32_t i = 0; i < items.count; ++i) {
    const auto id = record.ToGlobalId(items.formIds[i]);
    const auto part = browser.LookupById(id);
    const auto* armor = espm::Convert<espm::ARMO>(part.rec);
    if (!armor || part.rec->IsDeleted())
      throw std::runtime_error("SetOutfit requires concrete armor");
    const auto data = armor->GetData(world.GetEspmCache());
    const auto mask =
      data.bod2.present ? data.bod2.bodyPartFlags : data.bodt.bodyPartFlags;
    if (!mask || (occupied & mask) || !garments.insert(id).second)
      throw std::runtime_error(
        "Unsupported overlapping or unidentified outfit slots");
    occupied |= mask;
    const Inventory::Entry plain(id, 1);
    if (Total(state.inv, id) != 1 ||
        std::find(state.inv.entries.begin(), state.inv.entries.end(), plain) ==
          state.inv.entries.end())
      throw std::runtime_error(
        "SetOutfit requires unmodified original garments in inventory");
  }
  for (const auto& entry : state.equipment.inv.entries) {
    const auto part = browser.LookupById(entry.baseId);
    if (!part.rec || part.rec->IsDeleted())
      throw std::runtime_error("SetOutfit requires known equipped items");
    if (part.rec->GetType() == "WEAP" || part.rec->GetType() == "AMMO")
      continue;
    Inventory::Entry worn(entry.baseId, 1);
    worn.SetWorn(Inventory::Worn::Right);
    if (entry != worn || !garments.erase(entry.baseId))
      throw std::runtime_error("SetOutfit would change equipped clothing");
  }
  if (!garments.empty())
    throw std::runtime_error("SetOutfit would equip missing clothing");
}
}

namespace {
void AddOriginalItems(MpActor& actor, MpObjectReference& target, uint32_t targetId,
                      uint32_t requested, uint32_t count,
                      const std::function<void(CampaignInventoryApi::Event)>& queueEvent,
                      const std::function<float(uint32_t)>& readGlobal)
{
  const auto& browser = actor.GetParent()->GetEspm().GetBrowser();
  const auto record = browser.LookupById(requested);
  std::map<uint32_t, uint32_t> items;
  if (record.rec && !record.rec->IsDeleted() &&
      record.rec->GetType() == "LVLI") {
    if (!count)
      return;
    const auto roll = CampaignRewardContext::Start(actor);
    std::seed_seq seed{ 0x4c564c49u, roll.seedHigh, roll.seedLow,
                        roll.ordinal, requested };
    std::mt19937 random(seed);
    LeveledListUtils::Options options{ readGlobal, &random, true };
    items = LeveledListUtils::EvaluateListRecurse(
      browser, record, count, roll.level, nullptr, &options);
  } else {
    CampaignInventoryApi::RequireBaseItem(actor, requested);
    if (count)
      items.emplace(requested, count);
  }
  if (!items.empty()) {
    QuestJournal::EditInventory(actor, target, [&](Inventory& inventory) {
      for (const auto& [item, amount] : items) {
        CampaignInventoryApi::RequireBaseItem(actor, item);
        if (Total(inventory, item) + amount > INT_MAX)
          throw std::overflow_error("Papyrus inventory count overflow");
        inventory.AddItem(item, amount);
      }
    });
    for (const auto& [item, amount] : items)
      queueEvent({ targetId, item, amount, 0, true });
  }
}
}

void CampaignInventoryApi::AddPlayerAliasItems(
  MpActor& actor, const espm::LookupResult& quest,
  const espm::QuestAliasDefinition& alias,
  const std::function<void(Event)>& queueEvent,
  const std::function<float(uint32_t)>& readGlobal)
{
  const auto rows = alias.fields.find("CNTO");
  const auto total = alias.Unsigned("COCT");
  if (!CampaignFactionApi::IsFixedPlayerAlias(quest, alias) ||
      !total || !*total || *total > 4096 || rows == alias.fields.end() ||
      rows->second.size() != *total || alias.Has("COED"))
    throw std::runtime_error("Invalid player alias inventory");
  auto& player = QuestJournal::Owner(actor);
  for (const auto& entry : rows->second) {
    uint32_t item;
    int32_t count;
    if (entry.size() != sizeof(item) + sizeof(count))
      throw std::runtime_error("Invalid player alias inventory entry");
    std::memcpy(&item, entry.data(), sizeof(item));
    std::memcpy(&count, entry.data() + sizeof(item), sizeof(count));
    if (!item || count <= 0)
      throw std::runtime_error("Invalid player alias inventory quantity");
    AddOriginalItems(actor, player, 0x14, quest.ToGlobalId(item),
                     static_cast<uint32_t>(count), queueEvent, readGlobal);
  }
}

void CampaignInventoryApi::AddDeathItems(
  MpActor& actor, MpActor& corpse, uint32_t original,
  const std::function<void(Event)>& queueEvent,
  const std::function<float(uint32_t)>& readGlobal)
{
  auto& world = *corpse.GetParent();
  const auto item = EvaluateTemplate<espm::NPC_::UseTraits>(
    &world, corpse.GetBaseId(), corpse.GetTemplateChain(),
    [](const auto& record, const auto& npc) {
      return record.ToGlobalId(npc.deathItem);
    });
  if (item) {
    const auto record = world.GetEspm().GetBrowser().LookupById(item);
    if (!record.rec || record.rec->IsDeleted() || record.rec->GetType() != "LVLI")
      throw std::runtime_error("Private death item requires an original leveled item list");
    AddOriginalItems(actor, corpse, original, item, 1, queueEvent, readGlobal);
  }
}

void CampaignInventoryApi::Register(VirtualMachine& vm, MpActor& actor,
                                    FormId formId,
                                    std::function<void(Event)> queueEvent,
                                    std::function<float(uint32_t)> readGlobal)
{
  vm.RegisterFunction(
    "Actor", "SetOutfit", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 2 || args[1].GetType() != VarValue::kType_Bool ||
          static_cast<bool>(args[1]))
        throw std::invalid_argument(
          "SetOutfit requires a default outfit and false sleep flag");
      RequireWornDefault(actor, formId(self), formId(args[0]));
      return VarValue::None();
    });
  vm.RegisterFunction(
    "ObjectReference", "GetItemCount", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 1)
        throw std::invalid_argument("GetItemCount takes one item");
      auto& target = CampaignReferenceBinding::Resolve(actor, formId(self));
      const auto item = RequireBaseItem(actor, formId(args[0]));
      const auto total =
        Total(QuestJournal::ReadInventory(actor, target), item);
      if (total > INT_MAX)
        throw std::overflow_error("Papyrus inventory count overflow");
      return VarValue(static_cast<int32_t>(total));
    });
  vm.RegisterFunction(
    "ObjectReference", "AddItem", FunctionType::Method,
    [&, formId, queueEvent, readGlobal](VarValue self,
                                        std::vector<VarValue> args) {
      if (args.size() != 3)
        throw std::invalid_argument(
          "AddItem takes item, count and silent arguments");
      const auto targetId = formId(self), requested = formId(args[0]);
      const auto count = Count(args[1]);
      Silent(args[2]);
      auto& target = CampaignReferenceBinding::Resolve(actor, targetId);
      AddOriginalItems(actor, target, targetId, requested, count, queueEvent, readGlobal);
      return VarValue::None();
    });
  vm.RegisterFunction(
    "ObjectReference", "RemoveItem", FunctionType::Method,
    [&, formId, queueEvent](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 4)
        throw std::invalid_argument(
          "RemoveItem takes item, count, silent and destination arguments");
      const auto sourceId = formId(self), item = RequireBaseItem(actor, formId(args[0])),
                 requested = Count(args[1]);
      Silent(args[2]);
      if (args[3].GetType() != VarValue::kType_Object)
        throw std::invalid_argument(
          "Inventory destination must be a reference or None");
      const auto destinationId =
        static_cast<IGameObject*>(args[3]) ? formId(args[3]) : 0;
      auto& source = CampaignReferenceBinding::Resolve(actor, sourceId);
      auto* destination = destinationId
        ? &CampaignReferenceBinding::Resolve(actor, destinationId)
        : nullptr;
      if (&source == destination || !requested)
        return VarValue::None();
      if (const auto* actorSource = source.AsActor())
        for (const auto& equipped : actorSource->GetEquipment().inv.entries)
          if (equipped.baseId == item &&
              equipped.GetWorn() != Inventory::Worn::None)
            throw std::runtime_error(
              "Equipped item removal requires transactional unequip");
      std::vector<Inventory::Entry> removed;
      uint32_t remaining = requested;
      for (const auto& entry :
           QuestJournal::ReadInventory(actor, source).entries) {
        if (entry.baseId != item || !remaining)
          continue;
        if (entry.GetWorn() != Inventory::Worn::None)
          throw std::runtime_error(
            "Equipped item removal requires transactional unequip");
        auto copy = entry;
        copy.count = std::min(remaining, entry.count);
        remaining -= copy.count;
        removed.push_back(copy);
      }
      const auto count = requested - remaining;
      if (!count)
        return VarValue::None();
      if (destination &&
          Total(QuestJournal::ReadInventory(actor, *destination), item) +
              count >
            INT_MAX)
        throw std::overflow_error("Papyrus inventory count overflow");
      QuestJournal::EditInventory(actor, source, [&](Inventory& inventory) {
        inventory.RemoveItems(removed);
      });
      if (destination) {
        for (auto& entry : removed)
          entry.SetWorn(Inventory::Worn::None);
        QuestJournal::EditInventory(
          actor, *destination,
          [&](Inventory& inventory) { inventory.AddItems(removed); });
      }
      queueEvent({ sourceId, item, count, destinationId, false });
      if (destination)
        queueEvent({ destinationId, item, count, sourceId, true });
      return VarValue::None();
    });
}
