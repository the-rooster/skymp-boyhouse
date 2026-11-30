#include "CampaignInventoryApi.h"
#include "CampaignReferenceBinding.h"
#include "CampaignRewardContext.h"
#include "EvaluateTemplate.h"
#include "LeveledListUtils.h"
#include "MpActor.h"
#include "QuestJournal.h"
#include "WorldState.h"
#include "libespm/ARMO.h"
#include "libespm/LIGH.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/Utils.h"
#include <algorithm>
#include <climits>
#include <cstring>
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
uint32_t ArmorSlots(MpActor& actor, uint32_t item)
{
  auto* world = actor.GetParent();
  if (!world || !item || item >= 0xff000000)
    throw std::runtime_error("GetEquipped requires original wearable armor");
  const auto record = world->GetEspm().GetBrowser().LookupById(item);
  const auto* armor = espm::Convert<espm::ARMO>(record.rec);
  if (!armor || record.rec->IsDeleted())
    throw std::runtime_error("GetEquipped requires original wearable armor");
  const auto data = armor->GetData(world->GetEspmCache());
  const auto slots =
    data.bod2.present ? data.bod2.bodyPartFlags : data.bodt.bodyPartFlags;
  if (!slots)
    throw std::runtime_error("Cannot establish original armor slots");
  return slots;
}

struct WearableForms
{
  std::set<uint32_t> items;
  uint32_t slots = 0;
};

WearableForms WearableOperand(MpActor& actor, uint32_t item)
{
  auto* world = actor.GetParent();
  if (!world || !item || item >= 0xff000000)
    throw std::runtime_error(
      "GetEquipped needs an original armor or FormList");
  const auto operand = world->GetEspm().GetBrowser().LookupById(item);
  if (!operand.rec || operand.rec->IsDeleted())
    throw std::runtime_error("Missing original equipment operand");
  if (operand.rec->GetType() != "FLST")
    return { { item }, ArmorSlots(actor, item) };
  WearableForms result;
  espm::RecordHeaderAccess::IterateFields(
    operand.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (!std::memcmp(tag, "EDID", 4))
        return;
      if (std::memcmp(tag, "LNAM", 4) || size != sizeof(uint32_t) ||
          result.items.size() >= 256)
        throw std::runtime_error("Unsupported original equipment FormList");
      uint32_t raw;
      std::memcpy(&raw, data, sizeof(raw));
      const auto member = operand.ToGlobalId(raw);
      if (!raw || !result.items.insert(member).second)
        throw std::runtime_error("Invalid original equipment FormList member");
    },
    world->GetEspmCache());
  if (result.items.empty())
    throw std::runtime_error("Empty original equipment FormList");
  // Validate every member, even after a match. Nested and mixed lists need
  // their own semantics. The private VM has no mutable FormList operations.
  for (const auto member : result.items)
    result.slots |= ArmorSlots(actor, member);
  return result;
}
}

void CampaignInventoryApi::ValidateEquipmentOperand(MpActor& actor,
                                                    uint32_t item)
{
  WearableOperand(actor, item);
}

bool CampaignInventoryApi::IsEquipped(MpActor& actor, uint32_t original,
                                      uint32_t item)
{
  const auto operand = WearableOperand(actor, item);
  auto& target = CampaignReferenceBinding::Resolve(actor, original);
  if (!target.AsActor())
    throw std::runtime_error(
      "GetEquipped requires a private actor or PlayerRef");
  const auto& state = QuestJournal::ReadReference(actor, target);
  if (!state.baseContainerAdded || (original == 0x14 && state.isRaceMenuOpen))
    throw std::runtime_error(
      "GetEquipped requires initialized actor equipment");
  const auto& inventory = QuestJournal::ReadInventory(actor, target);
  // Old rows with null equipment decode as a default-constructed snapshot.
  // A player who owns this garment may still be waiting for the first
  // accepted client update. A completely empty, unversioned row cannot
  // distinguish that state from explicitly unequipping the item.
  if (state.equipment == Equipment{} &&
      std::any_of(operand.items.begin(), operand.items.end(),
                  [&](auto id) { return inventory.HasItem(id); }))
    throw std::runtime_error(
      "Equipped armor awaits a known equipment snapshot");
  const auto& browser = actor.GetParent()->GetEspm().GetBrowser();
  bool equipped = false;
  uint32_t occupied = 0;
  for (const auto& entry : state.equipment.inv.entries) {
    if (entry.GetWorn() == Inventory::Worn::None)
      continue;
    const auto base = browser.LookupById(entry.baseId);
    if (!base.rec || base.rec->IsDeleted())
      throw std::runtime_error("Unknown equipped item in campaign snapshot");
    if (base.rec->GetType() == "WEAP" || base.rec->GetType() == "AMMO" ||
        base.rec->GetType() == "LIGH")
      continue;
    const auto mask = ArmorSlots(actor, entry.baseId) & operand.slots;
    if (!mask)
      continue;
    if (entry.count != 1 || entry.GetWorn() != Inventory::Worn::Right ||
        (occupied & mask))
      throw std::runtime_error("Ambiguous worn armor in campaign snapshot");
    occupied |= mask;

    // The equipment packet checks base ownership. A quest also needs an
    // inventory entry backing the actual worn item, including its extras.
    auto worn = entry;
    worn.SetWorn(Inventory::Worn::None);
    if (!std::any_of(inventory.entries.begin(), inventory.entries.end(),
                     [&](auto owned) {
                       owned.SetWorn(Inventory::Worn::None);
                       return owned.count && owned.EqualExceptCount(worn);
                     }))
      throw std::runtime_error("Worn armor has no matching owned item");
    if (operand.items.contains(entry.baseId))
      equipped = true;
  }
  return equipped;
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

void CampaignInventoryApi::Register(VirtualMachine& vm, MpActor& actor,
                                    FormId formId,
                                    std::function<void(Event)> queueEvent,
                                    std::function<float(uint32_t)> readGlobal)
{
  vm.RegisterFunction(
    "Actor", "IsEquipped", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 1)
        throw std::invalid_argument("IsEquipped takes one armor form");
      return VarValue(IsEquipped(actor, formId(self), formId(args[0])));
    });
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
      const auto& browser = actor.GetParent()->GetEspm().GetBrowser();
      const auto record = browser.LookupById(requested);
      std::map<uint32_t, uint32_t> items;
      if (record.rec && !record.rec->IsDeleted() &&
          record.rec->GetType() == "LVLI") {
        if (!count)
          return VarValue::None();
        const auto roll = CampaignRewardContext::Start(actor);
        std::seed_seq seed{ 0x4c564c49u, roll.seedHigh, roll.seedLow,
                            roll.ordinal, requested };
        std::mt19937 random(seed);
        LeveledListUtils::Options options{ readGlobal, &random, true };
        items = LeveledListUtils::EvaluateListRecurse(
          browser, record, count, roll.level, nullptr, &options);
      } else {
        RequireBaseItem(actor, requested);
        if (count)
          items.emplace(requested, count);
      }
      if (!items.empty()) {
        QuestJournal::EditInventory(actor, target, [&](Inventory& inventory) {
          for (const auto& [item, amount] : items) {
            RequireBaseItem(actor, item);
            if (Total(inventory, item) + amount > INT_MAX)
              throw std::overflow_error("Papyrus inventory count overflow");
            inventory.AddItem(item, amount);
          }
        });
        for (const auto& [item, amount] : items)
          queueEvent({ targetId, item, amount, 0, true });
      }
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
