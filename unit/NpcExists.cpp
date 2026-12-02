#include "TestUtils.hpp"
#include <catch2/catch_all.hpp>
#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_string.hpp>

PartOne& GetPartOne();

static constexpr uint32_t cowId = 0x10ebaf;
static constexpr uint64_t cowRefrId = 0x10010ebaf;

TEST_CASE("Whiterun cow 0x10ebaf exists", "[NpcExists][espm]")
{
  auto& partOne = GetPartOne();
  partOne.worldState.npcEnabled = true;
  auto& cow = partOne.worldState.GetFormAt<MpActor>(cowId);
}

TEST_CASE("Whiterun cow 0x10ebaf is visible to players", "[NpcExists][espm]")
{
  uint32_t cell = ToUnderlying(Constants::kWhiterunCell);
  auto& partOne = GetPartOne();
  partOne.worldState.npcEnabled = true;
  auto& messages = partOne.Messages();

  auto& cow = partOne.worldState.GetFormAt<MpActor>(cowId);

  DoConnect(partOne, 0);
  partOne.CreateActor(0xff000000, cow.GetPos(), 0, cell);
  partOne.SetUserActor(0, 0xff000000);

  {
    auto it = std::find_if(
      messages.begin(), messages.end(),
      [&](PartOne::Message& msg) { return msg.j["refrId"] == cowRefrId; });

    REQUIRE(it != messages.end());
  }

  {
    auto it = std::find_if(messages.begin(), messages.end(),
                           [&](PartOne::Message& msg) {
                             return msg.j["refrId"] == cowRefrId &&
                               (msg.j["isHostedByOther"] == nullptr ||
                                msg.j["isHostedByOther"] == false);
                           });
    REQUIRE(it != messages.end());
  }

  partOne.DestroyActor(0xff000000);
  partOne.DestroyActor(cowId);
  DoDisconnect(partOne, 0);
}

TEST_CASE("Whiterun cow is disallowed to be loaded because of overriden npc "
          "settings, provided enabled npcs",
          "[NpcExists][espm]")
{
  PartOne& partOne = GetPartOne();
  partOne.worldState.npcEnabled = true;
  std::unordered_map<std::string, WorldState::NpcSettingsEntry> settings = {
    { "DragonBorn.esm", { true, true } }
  };
  partOne.worldState.SetNpcSettings(std::move(settings));

  REQUIRE_THROWS_WITH(partOne.worldState.GetFormAt<MpActor>(cowId),
                      Catch::Matchers::ContainsSubstring("Form with id"));
}

TEST_CASE(
  "Whiterun cow is not loaded because only npcs within interior are allowed",
  "[NpcExists][espm]")
{
  PartOne& partOne = GetPartOne();
  partOne.worldState.npcEnabled = true;
  bool spawnInInterior = true, spawnInExterior = false;
  std::unordered_map<std::string, WorldState::NpcSettingsEntry> settings = {
    { "Skyrim.esm", { spawnInInterior, spawnInExterior } }
  };
  partOne.worldState.SetNpcSettings(std::move(settings));

  REQUIRE_THROWS_WITH(partOne.worldState.GetFormAt<MpActor>(cowId),
                      Catch::Matchers::ContainsSubstring("Form with id"));
}

TEST_CASE("Whiterun cow is successfully loaded, because only exterior npc "
          "from Skyrim.esm are allowed",
          "[NpcExists][espm]")
{
  PartOne& partOne = GetPartOne();
  partOne.worldState.npcEnabled = true;
  bool spawnInInterior = false, spawnInExterior = true;
  std::unordered_map<std::string, WorldState::NpcSettingsEntry> settings = {
    { "Skyrim.esm", { spawnInInterior, spawnInExterior } }
  };
  partOne.worldState.SetNpcSettings(std::move(settings));

  REQUIRE_NOTHROW(partOne.worldState.GetFormAt<MpActor>(cowId));
}

TEST_CASE(
  "Whiterun cow is loaded because all npc are allowed by default setting",
  "[NpcExists][espm]")
{
  PartOne& partOne = GetPartOne();
  partOne.worldState.npcEnabled = true;
  partOne.worldState.defaultSetting.spawnInInterior = true;
  partOne.worldState.defaultSetting.spawnInExterior = true;
  partOne.worldState.defaultSetting.overriden = true;
  REQUIRE_NOTHROW(partOne.worldState.GetFormAt<MpActor>(cowId));
}

TEST_CASE("Shared population loads every winning placed actor in the game masters",
          "[NpcExists][SharedPopulation][espm]")
{
  auto& world = GetPartOne().worldState;
  world.npcEnabled = true;
  // Exercise the normal loader without also loading nine neighboring chunks per
  // lookup. The visibility test below uses real subscriptions.
  WorldState::RestorationScope restore(world);
  const auto& browser = world.GetEspm().GetBrowser();
  size_t count = 0;
  for (const auto& placement : browser.GetDistinctRecordsByType("REFR")) {
    if (placement.rec->GetType() != "ACHR" || placement.rec->IsDeleted())
      continue;
    const auto id = placement.ToGlobalId(placement.rec->GetId());
    if (browser.LookupById(id).rec != placement.rec)
      continue;
    const auto actor = espm::Convert<espm::ACHR>(placement.rec);
    const auto data = actor->GetData(world.GetEspmCache());
    if (!data.loc)
      continue;
    CAPTURE(id);
    auto& loaded = world.GetFormAt<MpActor>(id);
    REQUIRE(loaded.GetBaseId() == placement.ToGlobalId(data.baseId));
    REQUIRE(loaded.IsDead() == actor->StartsDead());
    ++count;
  }
  REQUIRE(count > 10000);
}

TEST_CASE("Named residents, authored corpses and quest-gated actors retain their starting states",
          "[NpcExists][SharedPopulation][espm]")
{
  auto& part = GetPartOne();
  auto& world = part.worldState;
  world.npcEnabled = true;
  auto& resident = world.GetFormAt<MpActor>(0x1a6a4); // Nazeem
  REQUIRE_FALSE(resident.IsDisabled());
  auto& corpse = world.GetFormAt<MpActor>(0x2fb40);
  REQUIRE(corpse.IsDead());
  REQUIRE(corpse.GetActorValues().healthPercentage == 0.f);
  corpse.RespawnWithDelay();
  REQUIRE_FALSE(corpse.IsRespawning());
  REQUIRE(world.GetFormAt<MpActor>(0xd2b17).IsDisabled()); // Tova's quest corpse
  REQUIRE_FALSE(world.GetFormAt<MpActor>(0x3e4c0).IsDisabled()); // enabled parent

  const uint32_t player = 0xff000000;
  DoConnect(part, 0);
  part.CreateActor(player, resident.GetPos(), 0,
                   resident.GetCellOrWorld().ToFormId(world.espmFiles));
  part.SetUserActor(0, player);
  auto& me = world.GetFormAt<MpActor>(player);
  const uint64_t wireId = 0x100000000ull + resident.GetFormId();
  REQUIRE(std::any_of(part.Messages().begin(), part.Messages().end(), [&](auto& msg) {
    return msg.j.value("refrId", uint64_t{0}) == wireId;
  }));
  auto& essential = world.GetFormAt<MpActor>(0x1a69a); // Ysolda
  essential.Kill(&me);
  REQUIRE_FALSE(essential.IsDead());
  auto& protectedNpc = world.GetFormAt<MpActor>(0x19e19); // Atub
  protectedNpc.Kill(&resident);
  REQUIRE_FALSE(protectedNpc.IsDead());
  protectedNpc.Kill(&me);
  REQUIRE(protectedNpc.IsDead());
}
