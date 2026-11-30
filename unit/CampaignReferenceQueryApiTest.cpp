#include "CampaignReferenceQueryApi.h"
#include "CampaignInventoryApi.h"
#include "CampaignCondition.h"
#include "CampaignReferenceBinding.h"
#include "LocationalDataUtils.h"
#include "QuestJournal.h"
#include "TestUtils.hpp"
#include "libespm/GroupUtils.h"
#include "libespm/LinkedReference.h"
#include "script_classes/PapyrusObjectReference.h"
#include "libespm/RecordHeaderAccess.h"
#include "script_objects/CampaignFormObject.h"
#include <catch2/catch_all.hpp>
#include <cstring>
#include <limits>

extern espm::Loader& GetEspmLoader();

namespace {
constexpr uint32_t kNpc = 0x1a677;
constexpr uint32_t kItem = 0x8a986;
constexpr uint32_t kQuest = 0x4e50d;

std::vector<std::shared_ptr<PexScript>> QueryBaseScripts()
{
  std::vector<std::shared_ptr<PexScript>> result;
  for (const auto& [name, parent] :
       std::vector<std::pair<std::string, std::string>>{
         { "Form", "" }, { "ObjectReference", "Form" },
         { "Actor", "ObjectReference" }, { "Cell", "Form" },
         { "WorldSpace", "Form" }, { "Location", "Form" } }) {
    auto script = std::make_shared<PexScript>();
    script->source = name;
    Object object;
    object.NameIndex = name;
    object.parentClassName = parent;
    script->objectTable.push_back(object);
    result.push_back(script);
  }
  return result;
}

struct QueryFixture
{
  PartOne server;
  VirtualMachine vm{ QueryBaseScripts() };
  MpActor *owner, *guest, *stranger, *npc;
  std::map<std::pair<uint32_t, uint32_t>,
           std::shared_ptr<CampaignFormObject>> objects;

  QueryFixture()
  {
    server.AttachEspm(&GetEspmLoader());
    owner = &AddPlayer(0xff004001);
    guest = &AddPlayer(0xff004002);
    stranger = &AddPlayer(0xff004003);
    owner->SetWorldInstance("campaign:" + std::to_string(owner->GetFormId()) +
                            ":queries");
    guest->SetWorldInstance(owner->GetWorldInstance());
    stranger->SetWorldInstance(
      "campaign:" + std::to_string(stranger->GetFormId()) + ":queries");
    guest->SetPosAndAngleSilent({ 1000, 2000, 3000 }, {});
    npc = &AddNpc(*owner, 0xff004010, { 4, 6, 15 });
    vm.SetStrictExecution(true);
    const auto formId = [&](const VarValue& value) {
      const auto* object = value.GetType() == VarValue::kType_Object
        ? dynamic_cast<CampaignFormObject*>(static_cast<IGameObject*>(value))
        : nullptr;
      if (!object ||
          object->OwnerId() != QuestJournal::Owner(*guest).GetFormId())
        throw std::runtime_error("Expected a form from the acting campaign");
      return object->FormId();
    };
    CampaignReferenceQueryApi::Register(
      vm, *guest, formId, [&](uint32_t id) { return Resolve(id); });
    CampaignInventoryApi::Register(
      vm, *guest, formId, [](auto) {},
      [](uint32_t) -> float {
        throw std::runtime_error("Unexpected reward global");
      });
  }

  MpActor& AddPlayer(uint32_t id)
  {
    server.CreateActor(id, { 1, 2, 3 }, 0, 0x3c);
    auto& actor = server.worldState.GetFormAt<MpActor>(id);
    actor.SetInventory(Inventory().AddItem(0xf, 10));
    actor.SetPropertyValueDump(QuestJournal::kEnabled,
                               "[\"4e50d:Skyrim.esm\"]", false, false);
    return actor;
  }

  MpActor& AddNpc(MpActor& campaign, uint32_t id, const NiPoint3& position,
                  uint32_t original = kNpc, uint32_t base = 0x13bbd)
  {
    server.worldState.AddForm(
      std::make_unique<MpActor>(
        LocationalData{ position, { 15, 25, 35 }, FormDesc::Tamriel() },
        FormCallbacks::DoNothing(), base),
      id);
    auto& actor = server.worldState.GetFormAt<MpActor>(id);
    actor.SetWorldInstance(campaign.GetWorldInstance());
    actor.SetInventory(Inventory());
    CampaignReferenceBinding::Bind(campaign, original, actor);
    return actor;
  }

  std::shared_ptr<CampaignFormObject> Resolve(uint32_t id)
  {
    const auto campaign = QuestJournal::Owner(*guest).GetFormId();
    const auto key = std::make_pair(campaign, id);
    if (!objects.count(key))
      objects[key] = std::make_shared<CampaignFormObject>(
        server.worldState.GetEspm().GetBrowser().LookupById(id), campaign, id);
    return objects.at(key);
  }

  VarValue Inside(uint32_t id, const char* name,
                  std::vector<VarValue> arguments = {})
  {
    return vm.CallMethod(Resolve(id).get(), name, arguments);
  }

  VarValue Query(uint32_t id, const char* name,
                 std::vector<VarValue> arguments = {})
  {
    VarValue result;
    QuestJournal::Atomic(*guest, [&] { result = Inside(id, name, arguments); });
    return result;
  }

  FormDesc Interior()
  {
    const auto& browser = server.worldState.GetEspm().GetBrowser();
    const auto id = LocationalDataUtils::GetWorldOrCell(
      browser, browser.LookupById(kNpc));
    REQUIRE(browser.LookupById(id).rec);
    REQUIRE(browser.LookupById(id).rec->GetType() == "CELL");
    return FormDesc::FromFormId(id, server.worldState.espmFiles);
  }

  FormDesc ExteriorCell()
  {
    const auto& browser = server.worldState.GetEspm().GetBrowser();
    for (const auto& cell : browser.GetDistinctRecordsByType("CELL")) {
      if (cell.rec->IsDeleted())
        continue;
      const auto* group = espm::GetExteriorWorldGroup(browser, cell.rec);
      uint32_t world = 0;
      if (!group || !group->GetParentWRLD(world) ||
          cell.ToGlobalId(world) != 0x3c)
        continue;
      bool coordinates = false, exterior = false;
      espm::RecordHeaderAccess::IterateFields(
        cell.rec,
        [&](const char* tag, uint32_t size, const char* bytes) {
          if (!std::memcmp(tag, "XCLC", 4) && (size == 8 || size == 12))
            coordinates = true;
          if (!std::memcmp(tag, "DATA", 4) && (size == 1 || size == 2))
            exterior = !(static_cast<uint8_t>(bytes[0]) & 1);
        },
        server.worldState.GetEspmCache());
      if (coordinates && exterior)
        return FormDesc::FromFormId(cell.ToGlobalId(cell.rec->GetId()),
                                    server.worldState.espmFiles);
    }
    throw std::runtime_error("Owned test data has no Tamriel exterior cell");
  }
};
}

TEST_CASE("Original INFO GetEquipped and Papyrus read the same private actor",
          "[CampaignEquipment][CampaignConditions][espm]")
{
  QueryFixture f;
  constexpr uint32_t amuletList = 0xf759c, amulet = 0xf6911;
  const auto& browser = f.server.worldState.GetEspm().GetBrowser();
  const auto info = browser.LookupById(0x5326d);
  REQUIRE(info.rec);
  std::vector<CampaignCondition> conditions, remapped;
  espm::RecordHeaderAccess::IterateFields(
    info.rec,
    [&](const char* tag, uint32_t size, const char* bytes) {
      if (std::memcmp(tag, "CTDA", 4))
        return;
      REQUIRE(size == sizeof(espm::CTDA));
      espm::CTDA c;
      std::memcpy(&c, bytes, size);
      if (c.functionIndex != 182)
        return;
      REQUIRE((c.operatorFlag & 1)); // Test the original arm on its own.
      REQUIRE(info.ToGlobalId(c.GetDefaultData().firstParameter) ==
              amuletList);
      REQUIRE(info.ToGlobalId(c.reference) == 0x14);
      conditions.push_back(CampaignCondition::Compile(
        c, [&](uint32_t raw) { return info.ToGlobalId(raw); }));
      // Model the same operands in an override with a different file
      // index. Both the receiver and the garment use the INFO's mapping.
      auto overrideClause = c;
      const uint32_t localItem = 0x010f759c;
      overrideClause.reference = 0x01000014;
      std::memcpy(overrideClause.functionData, &localItem, sizeof(localItem));
      remapped.push_back(
        CampaignCondition::Compile(overrideClause, [](uint32_t raw) {
          REQUIRE((raw >> 24) == 1);
          return raw & 0xffffff;
        }));
      c.runOnType = espm::CTDA::RunOnTypeFlags::Target;
      REQUIRE_THROWS(
        CampaignCondition::Compile(c, [](auto raw) { return raw; }));
    },
    f.server.worldState.GetEspmCache());
  REQUIRE(conditions.size() == 1);
  auto check = [&] {
    bool value = false;
    QuestJournal::Atomic(*f.guest, [&] {
      value = CampaignCondition::Evaluate(conditions,
                                          { *f.guest, kQuest, {}, {}, {} });
      REQUIRE(CampaignCondition::Evaluate(
                remapped, { *f.guest, kQuest, {}, {}, {} }) == value);
      REQUIRE(static_cast<bool>(f.Inside(
                0x14, "IsEquipped", { VarValue(f.Resolve(amuletList)) })) ==
              value);
    });
    return value;
  };
  Inventory owned;
  owned.AddItem(amulet, 1);
  Inventory::Entry worn(amulet, 1);
  worn.SetWorn(Inventory::Worn::Right);
  Equipment equipment;
  equipment.inv.AddItems({ worn });
  f.owner->SetInventory(owned);
  f.guest->SetInventory(owned);
  f.guest->SetEquipment(equipment);
  f.stranger->SetInventory(owned);
  f.stranger->SetEquipment(equipment);
  f.owner->SetEquipment({});
  CAPTURE(f.owner->GetEquipment().ToJson(), f.owner->GetInventory().ToJson(),
          QuestJournal::Owner(*f.guest).GetFormId());
  REQUIRE_THROWS(check()); // Owned but no equipment snapshot yet.
  Equipment empty;
  empty.numChanges = 1;
  f.owner->SetEquipment(empty);
  REQUIRE_FALSE(check()); // The guest wears their own copy.
  f.owner->SetEquipment(equipment);
  REQUIRE(check());
  // Each leveled reward is a distinct ARMO, while the INFO references one
  // original FLST. Observe all seven variants across the real condition.
  for (uint32_t member :
       { 0x9dff7, 0xf6904, 0xf690d, 0xf690e, 0xf690f, 0xf6910, 0xf6911 }) {
    f.owner->SetInventory(Inventory().AddItem(member, 1));
    Inventory::Entry variant(member, 1);
    variant.SetWorn(Inventory::Worn::Right);
    Equipment current;
    current.inv.AddItems({ variant });
    f.owner->SetEquipment(current);
    REQUIRE(check());
    REQUIRE(static_cast<bool>(
      f.Query(0x14, "IsEquipped", { VarValue(f.Resolve(member)) })));
  }
  auto npcWears = [&] {
    return static_cast<bool>(
      f.Query(kNpc, "IsEquipped", { VarValue(f.Resolve(amulet)) }));
  };
  REQUIRE_FALSE(npcWears());
  f.npc->SetInventory(owned);
  f.npc->SetEquipment(equipment);
  REQUIRE(npcWears());
  REQUIRE_THROWS(f.Query(0x14, "IsEquipped", { VarValue(f.Resolve(0xf)) }));
  REQUIRE_THROWS(f.Query(0x14, "IsEquipped", {}));
  REQUIRE_THROWS(
    f.Query(kItem, "IsEquipped", { VarValue(f.Resolve(amulet)) }));
  f.owner->SetInventory({});
  REQUIRE_THROWS(check()); // A stale equipment row cannot confer ownership.
  f.owner->SetInventory(owned);
  worn.name = "Other item";
  equipment.inv.entries = { worn };
  f.owner->SetEquipment(equipment);
  REQUIRE_THROWS(check());
  worn.name.reset();
  equipment.inv.entries = { worn, worn };
  f.owner->SetEquipment(equipment);
  REQUIRE_THROWS(check());
  equipment.inv.entries = { worn };
  f.owner->SetEquipment(equipment);
  REQUIRE_THROWS(QuestJournal::Atomic(*f.guest, [&] {
    REQUIRE(CampaignCondition::Evaluate(conditions,
                                        { *f.guest, kQuest, {}, {}, {} }));
    f.owner->SetEquipment(empty);
  }));
  REQUIRE_FALSE(check());
  f.guest->SetWorldInstance(f.stranger->GetWorldInstance());
  REQUIRE_THROWS(npcWears());
  REQUIRE(check()); // In the other campaign PlayerRef follows its owner.
}

TEST_CASE(
  "SetOutfit confirms the private NPC already wears its original default",
  "[CampaignInventory][SetOutfit][espm]")
{
  QueryFixture f;
  constexpr uint32_t delphine = 0x13485, outfit = 0x9d5df;
  auto& copy = f.AddNpc(*f.owner, 0xff004020, {}, delphine, 0x13478);
  Inventory contents;
  Equipment equipped;
  for (const auto id : { 0x3452e, 0x3452f }) {
    contents.AddItem(id, 1);
    Inventory::Entry item(id, 1);
    item.SetWorn(Inventory::Worn::Right);
    equipped.inv.AddItems({ item });
  }
  copy.SetInventory(contents);
  copy.SetEquipment(equipped);
  const auto call = [&](uint32_t original, uint32_t requested, bool sleep) {
    return f.Query(original, "SetOutfit",
                   { VarValue(f.Resolve(requested)), VarValue(sleep) });
  };
  const auto before = MpChangeForm::ToJson(copy.GetChangeForm());
  REQUIRE(call(delphine, outfit, false) == VarValue::None());
  REQUIRE(MpChangeForm::ToJson(copy.GetChangeForm()) == before);
  REQUIRE_THROWS(call(delphine, outfit, true));
  REQUIRE_THROWS(call(delphine, 0x1697c, false));
  REQUIRE_THROWS(call(0x14, outfit, false));
  copy.SetEquipment({});
  REQUIRE_THROWS(call(delphine, outfit, false));
  copy.SetEquipment(equipped);
  copy.SetInventory({});
  REQUIRE_THROWS(call(delphine, outfit, false));
  f.guest->SetWorldInstance(f.stranger->GetWorldInstance());
  REQUIRE_THROWS(call(delphine, outfit, false));
}

TEST_CASE("GetCurrentLocation follows the private receiver's occupied cell",
          "[CampaignReferenceQueryApi][GetCurrentLocation][espm]")
{
  QueryFixture f;
  const auto frame = [&](uint32_t id) {
    return FormDesc::FromFormId(id, f.server.worldState.espmFiles);
  };
  f.npc->SetCellOrWorldObsolete(frame(0x133c6)); // Sleeping Giant Inn
  REQUIRE(f.Query(kNpc, "GetCurrentLocation") == VarValue(f.Resolve(0x1cb8c)));
  REQUIRE(f.Query(kNpc, "GetEditorLocation") == VarValue(f.Resolve(0x1f871)));
  PapyrusObjectReference ordinary;
  const auto current = ordinary.GetCurrentLocation(f.npc->ToVarValue(), {});
  const auto& record = GetRecordPtr(current);
  REQUIRE(record.rec);
  REQUIRE(record.ToGlobalId(record.rec->GetId()) == 0x1cb8c);
  f.owner->SetCellOrWorldObsolete(frame(0x9174e)); // Unassigned interior
  REQUIRE(f.Query(0x14, "GetCurrentLocation") == VarValue::None());
  f.owner->SetCellOrWorldObsolete(frame(0x3c));
  // Salvius Farm exterior is (-41, 1). Truncation selects the wrong cell.
  f.owner->SetPosAndAngleSilent({ -40.5f * 4096, 1.5f * 4096, 0 }, {});
  REQUIRE(f.Query(0x14, "GetCurrentLocation") == VarValue(f.Resolve(0x18a59)));
  REQUIRE_THROWS(f.Query(kItem, "GetCurrentLocation")); // unbound original
  REQUIRE_THROWS(f.Query(kNpc, "GetCurrentLocation", { VarValue(0) }));
  f.npc->SetCellOrWorldObsolete(frame(0xf));
  REQUIRE_THROWS(f.Query(kNpc, "GetCurrentLocation"));
}

TEST_CASE("Strict Papyrus resolves Castle Dour location keywords through Form",
          "[CampaignReferenceQueryApi][LocationHasKeyword][espm]")
{
  QueryFixture f;
  constexpr uint32_t castleDour = 0x2008a;
  constexpr uint32_t castleKeyword = 0x1cd57;
  constexpr uint32_t unrelated = 0x5d5e6;
  const auto keyword = VarValue(f.Resolve(castleKeyword));
  REQUIRE(static_cast<bool>(f.Query(castleDour, "HasKeyword", { keyword })));
  REQUIRE_FALSE(static_cast<bool>(
    f.Query(castleDour, "HasKeyword", { VarValue(f.Resolve(unrelated)) })));
  REQUIRE_THROWS(f.Query(castleDour, "HasKeyword", {}));
  REQUIRE_THROWS(f.Query(castleDour, "HasKeyword", { VarValue::None() }));
  REQUIRE_THROWS(f.Query(castleDour, "HasKeyword", { VarValue(f.Resolve(kItem)) }));
  REQUIRE_THROWS(f.Query(kNpc, "HasKeyword", { keyword }));
}

TEST_CASE("Authored linked references distinguish keywords and master indices",
          "[Papyrus][LinkedReference][espm]")
{
  const auto& browser = GetEspmLoader().GetBrowser();
  const auto linked = [&](uint32_t id, uint32_t keyword) {
    return espm::GetLinkedReferenceId(browser.LookupById(id), keyword,
                                      browser.GetCache());
  };
  REQUIRE(linked(0xaad7d, 0) == 0xaad47);
  REQUIRE(linked(0xaad7d, 0x5d5e6) == 0xaad42);
  REQUIRE(linked(0xaad7d, 0x44026) == 0);
  REQUIRE(linked(0x199b3, 0x79ab9) == 0x661a2); // Actor placement.
  REQUIRE(linked(0x3eabb, 0) == 0x3eaba); // Four-byte unkeyworded XLKR.
  REQUIRE(linked(0x040177de, 0x0401debb) == 0x0401e086);
}

TEST_CASE("Both Papyrus VMs isolate linked reference lookups",
          "[Quest][Papyrus][LinkedReference][espm]")
{
  QueryFixture f;
  auto& world = f.server.worldState;
  const auto& browser = world.GetEspm().GetBrowser();
  constexpr uint32_t source = 0xaad7d, keyed = 0xaad42, unkeyed = 0xaad47;
  constexpr uint32_t keyword = 0x5d5e6, otherKeyword = 0x44026;
  PapyrusObjectReference ordinary;
  EspmGameObject key(browser.LookupById(keyword));
  auto& shared = world.GetFormAt<MpObjectReference>(source);
  auto& sharedTarget = world.GetFormAt<MpObjectReference>(keyed);
  REQUIRE(ordinary.GetLinkedRef(shared.ToVarValue(), { VarValue(&key) }) ==
          sharedTarget.ToVarValue());
  REQUIRE(ordinary.GetLinkedRef(shared.ToVarValue(), {}) ==
          world.GetFormAt<MpObjectReference>(unkeyed).ToVarValue());

  const auto bind = [&](uint32_t original, uint32_t id, uint32_t base) -> auto& {
    world.AddForm(std::make_unique<MpObjectReference>(
                    LocationalData{}, FormCallbacks::DoNothing(), base, "ACTI"),
                  id);
    auto& copy = world.GetFormAt<MpObjectReference>(id);
    copy.SetWorldInstance(f.owner->GetWorldInstance());
    copy.SetInventory(Inventory());
    CampaignReferenceBinding::Bind(*f.owner, original, copy);
    return copy;
  };
  auto& privateSource = bind(source, 0xff001010, 0xa3440);
  // Shared targets already exist. Missing private copies still block the call.
  REQUIRE_THROWS(f.Query(source, "GetLinkedRef", { VarValue(f.Resolve(keyword)) }));
  REQUIRE_THROWS(ordinary.GetLinkedRef(privateSource.ToVarValue(), { VarValue(&key) }));
  auto& privateKeyed = bind(keyed, 0xff001011, 0xa3440);
  bind(unkeyed, 0xff001012, 0xa3446);
  privateKeyed.Disable();
  REQUIRE(ordinary.GetLinkedRef(privateSource.ToVarValue(), { VarValue(&key) }) ==
          privateKeyed.ToVarValue());
  REQUIRE(f.Query(source, "GetLinkedRef", { VarValue(f.Resolve(keyword)) }) ==
          VarValue(f.Resolve(keyed)));
  REQUIRE(f.Query(source, "GetLinkedRef", { VarValue::None() }) ==
          VarValue(f.Resolve(unkeyed)));
  REQUIRE(f.Query(source, "GetLinkedRef", { VarValue(f.Resolve(otherKeyword)) }) ==
          VarValue::None());
  REQUIRE_THROWS(f.Query(source, "GetLinkedRef", { VarValue(f.Resolve(keyed)) }));
  privateKeyed.SetWorldInstance(f.stranger->GetWorldInstance());
  REQUIRE_THROWS(f.Query(source, "GetLinkedRef", { VarValue(f.Resolve(keyword)) }));
}

TEST_CASE("Campaign spatial queries read the owner and its private NPC",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  auto& otherNpc = f.AddNpc(*f.stranger, 0xff004011, { 9000, 8000, 7000 });
  REQUIRE(otherNpc.GetWorldInstance() != f.npc->GetWorldInstance());
  REQUIRE(static_cast<double>(f.Query(0x14, "GetPositionX")) == 1.0);
  REQUIRE(static_cast<double>(f.Query(0x14, "GetPositionY")) == 2.0);
  REQUIRE(static_cast<double>(f.Query(0x14, "GetPositionZ")) == 3.0);
  REQUIRE(static_cast<double>(f.Query(kNpc, "GetPositionX")) == 4.0);
  REQUIRE(static_cast<double>(f.Query(kNpc, "GetPositionY")) == 6.0);
  REQUIRE(static_cast<double>(f.Query(kNpc, "GetPositionZ")) == 15.0);
  REQUIRE(static_cast<double>(f.Query(kNpc, "GetAngleX")) == 15.0);
  REQUIRE(static_cast<double>(f.Query(kNpc, "GetAngleY")) == 25.0);
  REQUIRE(static_cast<double>(f.Query(kNpc, "GetAngleZ")) == 35.0);
  REQUIRE(static_cast<double>(f.Query(
            0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) })) == 13.0);
  REQUIRE(static_cast<double>(f.Query(
            kNpc, "GetDistance", { VarValue(f.Resolve(0x14)) })) == 13.0);
  REQUIRE(static_cast<double>(f.Query(
            kNpc, "GetDistance", { VarValue(f.Resolve(kNpc)) })) == 0.0);
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(kNpc));
}

TEST_CASE("Campaign death queries distinguish copies of the same NPC",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  auto& other = f.AddNpc(*f.stranger, 0xff004011, { 9, 8, 7 });
  other.SetIsDead(true);
  REQUIRE_FALSE(static_cast<bool>(f.Query(kNpc, "IsDead")));
  f.npc->SetIsDead(true);
  REQUIRE(static_cast<bool>(f.Query(kNpc, "IsDead")));
  REQUIRE_FALSE(static_cast<bool>(f.Query(0x14, "IsDead")));
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(kNpc));
}

TEST_CASE("Campaign cell queries return logical cells and worldspaces",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  const auto outside = f.Query(0x14, "GetWorldSpace");
  const auto* world =
    dynamic_cast<CampaignFormObject*>(static_cast<IGameObject*>(outside));
  REQUIRE(world);
  REQUIRE(world->FormId() == 0x3c);
  REQUIRE(world->OwnerId() == f.owner->GetFormId());
  REQUIRE_THROWS_WITH(f.Query(0x14, "GetParentCell"),
                      Catch::Matchers::ContainsSubstring("cell index"));
  const auto interior = f.Interior();
  f.owner->SetCellOrWorldObsolete(interior);
  f.npc->SetCellOrWorldObsolete(interior);
  const auto cellValue = f.Query(0x14, "GetParentCell");
  const auto* cell =
    dynamic_cast<CampaignFormObject*>(static_cast<IGameObject*>(cellValue));
  REQUIRE(cell);
  REQUIRE(cell->OwnerId() == f.owner->GetFormId());
  REQUIRE(cell->FormId() == interior.ToFormId(f.server.worldState.espmFiles));
  REQUIRE(cell->record.rec->GetType() == "CELL");
  REQUIRE_FALSE(static_cast<IGameObject*>(f.Query(0x14, "GetWorldSpace")));
  REQUIRE(static_cast<double>(f.Query(
            0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) })) == 13.0);
}

TEST_CASE("An authoritative exterior CELL shares its worldspace coordinates",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  const auto exterior = f.ExteriorCell();
  f.owner->SetCellOrWorldObsolete(exterior);
  const auto cellValue = f.Query(0x14, "GetParentCell");
  const auto* cell =
    dynamic_cast<CampaignFormObject*>(static_cast<IGameObject*>(cellValue));
  REQUIRE(cell);
  REQUIRE(cell->FormId() == exterior.ToFormId(f.server.worldState.espmFiles));
  const auto worldValue = f.Query(0x14, "GetWorldSpace");
  const auto* world =
    dynamic_cast<CampaignFormObject*>(static_cast<IGameObject*>(worldValue));
  REQUIRE(world);
  REQUIRE(world->FormId() == 0x3c);
  REQUIRE(static_cast<double>(f.Query(
            0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) })) == 13.0);
}

TEST_CASE("Campaign query ingress refuses other histories and unbound targets",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  REQUIRE_THROWS(f.Inside(0x14, "GetPositionX")); // No transaction.
  REQUIRE_THROWS(f.Query(kItem, "GetPositionX"));
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(kItem));
  REQUIRE_THROWS(f.Query(0x14, "GetPositionX", { VarValue(1) }));
  REQUIRE_THROWS(f.Query(0x14, "IsDead", { VarValue(false) }));
  REQUIRE_THROWS(f.Query(0x14, "GetDistance"));
  auto foreign = std::make_shared<CampaignFormObject>(
    f.server.worldState.GetEspm().GetBrowser().LookupById(kNpc),
    f.stranger->GetFormId(), kNpc);
  for (auto argument : { VarValue::None(), VarValue(0x14),
                         VarValue(foreign), f.guest->ToVarValue() }) {
    REQUIRE_THROWS(f.Query(0x14, "GetDistance", { argument }));
  }
  f.npc->SetWorldInstance(f.stranger->GetWorldInstance());
  REQUIRE_THROWS(f.Query(kNpc, "GetPositionX"));
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(kNpc));
}

TEST_CASE("Campaign distance rejects incomparable spaces and invalid numbers",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  SECTION("Different interiors or worldspaces are not one coordinate frame")
  {
    f.npc->SetCellOrWorldObsolete(f.Interior());
    REQUIRE_THROWS_WITH(
      f.Query(0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) }),
      Catch::Matchers::ContainsSubstring("same interior or worldspace"));
  }
  SECTION("An unrelated asset cannot masquerade as a cell")
  {
    f.owner->SetCellOrWorldObsolete(
      FormDesc::FromFormId(0xf, f.server.worldState.espmFiles));
    REQUIRE_THROWS(f.Query(0x14, "GetParentCell"));
    REQUIRE_THROWS(f.Query(0x14, "GetWorldSpace"));
    REQUIRE_THROWS(
      f.Query(0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) }));
  }
  SECTION("Positions and angles must be finite")
  {
    const auto bad = GENERATE(std::numeric_limits<float>::infinity(),
                              std::numeric_limits<float>::quiet_NaN());
    f.npc->SetPosAndAngleSilent({ bad, 6, 15 }, { 15, bad, 35 });
    REQUIRE_THROWS(f.Query(kNpc, "GetPositionX"));
    REQUIRE_THROWS(f.Query(kNpc, "GetAngleY"));
    REQUIRE_THROWS(
      f.Query(0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) }));
  }
  SECTION("Finite endpoints must not overflow a Papyrus float distance")
  {
    const auto largest = std::numeric_limits<float>::max();
    f.owner->SetPosAndAngleSilent({ largest, 0, 0 }, {});
    f.npc->SetPosAndAngleSilent({ -largest, 0, 0 }, {});
    REQUIRE_THROWS_WITH(
      f.Query(0x14, "GetDistance", { VarValue(f.Resolve(kNpc)) }),
      Catch::Matchers::ContainsSubstring("float range"));
  }
}

TEST_CASE("A campaign query read conflict rolls back journal and rewards",
          "[Quest][ReferenceQueries]")
{
  QueryFixture f;
  const bool death = GENERATE(false, true);
  bool externalChanged = false;
  const auto before =
    f.owner->GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS(QuestJournal::Atomic(*f.guest, [&] {
    if (death)
      REQUIRE_FALSE(static_cast<bool>(f.Inside(kNpc, "IsDead")));
    else
      REQUIRE(static_cast<double>(f.Inside(kNpc, "GetPositionX")) == 4.0);
    QuestJournal::Apply(*f.guest,
                         { { "quest", kQuest }, { "op", "setStage" },
                           { "index", 10 } });
    QuestJournal::EditInventory(*f.guest, *f.owner,
                                 [](Inventory& inventory) {
      inventory.AddItem(0xf, 100);
    });
    // Simulate an external/reentrant native change after the script's read.
    // Its side effect is not ours to undo, but the dependent quest write and
    // reward must not commit from the now-stale observation.
    if (death)
      f.npc->SetIsDead(true);
    else
      f.npc->SetPosAndAngleSilent({ 8, 6, 15 }, { 15, 25, 35 });
    externalChanged = true;
  }));
  REQUIRE(externalChanged);
  REQUIRE(f.owner->GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(f.owner->GetInventory().GetItemCount(0xf) == 10);
}

TEST_CASE(
  "Strict campaign GetEditorLocation reads the original of the bound copy",
  "[CampaignReferenceQueryApi][GetEditorLocation][espm]")
{
  QueryFixture f;
  REQUIRE(f.Query(kNpc, "GetEditorLocation") == VarValue(f.Resolve(0x1f871)));
  REQUIRE(f.Query(0x14, "GetEditorLocation") == VarValue::None());
  REQUIRE_THROWS(f.Query(kNpc, "GetEditorLocation", { VarValue(0) }));
  REQUIRE_THROWS(f.Query(kItem, "GetEditorLocation")); // no bound copy
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(kNpc));
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(kItem));
}
