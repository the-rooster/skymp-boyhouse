#include "ActorDialogueConditions.h"
#include "QuestJournal.h"
#include "TestUtils.hpp"
#include <cstring>

extern espm::Loader& GetEspmLoader();

TEST_CASE("Actor dialogue predicates use the named participant and winning "
          "location hierarchy",
          "[ActorDialogueConditions]")
{
  constexpr uint32_t location = 0x1f86d; // The Bannered Mare
  const uint32_t cell = 0x1605e;
  const uint32_t hulda = 0x13ba3, mikael = 0x1a670;
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  auto& world = server.worldState;
  auto add = [&](uint32_t base, uint32_t id) -> MpActor& {
    world.AddForm(
      std::make_unique<MpActor>(
        LocationalData{ {}, {}, FormDesc::FromFormId(cell, world.espmFiles) },
        FormCallbacks::DoNothing(), base),
      id);
    return world.GetFormAt<MpActor>(id);
  };
  auto& actor1 = add(hulda, 0xff006001);
  auto& actor2 = add(mikael, 0xff006002);
  const auto record = world.GetEspm().GetBrowser().LookupById(cell);
  auto clause = [](uint16_t index, uint32_t raw, int32_t member = 0x3152,
                   uint8_t flags = 0) {
    espm::QuestLifecycleData::Condition c{};
    c.data.functionIndex = index;
    c.data.comparisonValue = 1;
    c.data.operatorFlag = flags;
    c.data.unknown2 = member;
    c.data.runOnType = espm::CTDA::RunOnTypeFlags::EventData;
    std::memcpy(c.data.functionData, &raw, sizeof(raw));
    return c;
  };
  using State = ActorDialogueConditionResult::State;
  auto check = [&](std::vector<espm::QuestLifecycleData::Condition> clauses) {
    return EvaluateActorDialogueConditions(actor1, actor2, location, record,
                                           clauses)
      .state;
  };
  REQUIRE(check({ clause(359, location), clause(359, 0x18a56),
                  clause(359, 0x16772) }) == State::Passed);
  REQUIRE(check({ clause(359, 0x18a57) }) == State::Failed);
  REQUIRE(check({ clause(72, hulda), clause(72, mikael, 0x3252),
                  clause(300, 0) }) == State::Passed);
  REQUIRE(check({ clause(72, hulda, 0x3252) }) == State::Failed);
  // The two NPCs have distinct authored factions even in the same cell.
  REQUIRE(check({ clause(71, 0xbf210), clause(71, 0xcf8f9, 0x3252) }) ==
          State::Passed);
  REQUIRE(check({ clause(71, 0xbf210, 0x3252) }) == State::Failed);
  REQUIRE(check({ clause(72, mikael, 0x3152, 1), clause(359, location),
                  clause(359, 0x18a57) }) == State::Failed);
  REQUIRE(check({ clause(72, hulda, 0x3152, 1), clause(565, location) }) ==
          State::Unsupported);
  REQUIRE(check({ clause(359, hulda) }) == State::Unsupported);
  REQUIRE(check({ clause(72, hulda, -1) }) == State::Unsupported);
  REQUIRE(check({ clause(72, hulda, 0x3152, 4) }) == State::Unsupported);
  SECTION("GetInWorldspace reads the named NPC's actual frame")
  {
    constexpr uint32_t tamriel = 0x3c, whiterun = 0x1a26f;
    auto first = clause(310, tamriel);
    auto second = clause(310, tamriel, 0x3252);
    REQUIRE(check({ first, second }) == State::Failed);
    actor2.SetCellOrWorldObsolete(FormDesc::Tamriel());
    REQUIRE(check({ first }) == State::Failed);
    REQUIRE(check({ second }) == State::Passed);
    REQUIRE(check({ clause(310, whiterun, 0x3252) }) == State::Failed);
    REQUIRE(check({ clause(310, cell) }) == State::Unsupported);
    second.data.reference = 0x14;
    REQUIRE(check({ second }) == State::Unsupported);
  }
  SECTION(
    "Only explicit winning NPC voices and direct VTYP operands can decide")
  {
    const auto femaleNord = clause(426, 0x13ae7);
    const auto youngEager = clause(426, 0x13ad1, 0x3252);
    REQUIRE(check({ femaleNord, youngEager }) == State::Passed);
    REQUIRE(check({ clause(426, 0x13ae7, 0x3252) }) == State::Failed);
    REQUIRE(check({ clause(426, 0x13ade, 0x3152, 1),
                    clause(426, 0x13ad3, 0x3152, 1) }) == State::Failed);
    REQUIRE(check({ clause(426, 0x13ade, 0x3152, 1), femaleNord }) ==
            State::Passed);
    REQUIRE(check({ clause(426, 0x13ade, 0x3152, 1), clause(426, 0x3b4a5) }) ==
            State::Unsupported); // FLST
    auto opposite = femaleNord;
    opposite.data.comparisonValue = 0;
    REQUIRE(check({ opposite }) == State::Failed);
    opposite.data.operatorFlag = 0x20;
    REQUIRE(check({ opposite }) == State::Passed);
    REQUIRE(check({ clause(426, hulda) }) == State::Unsupported);
    REQUIRE(check({ clause(426, 0) }) == State::Unsupported);
    auto invalid = femaleNord;
    invalid.data.functionData[4] = 1;
    REQUIRE(check({ invalid }) == State::Unsupported);

    const auto dogQuest = world.GetEspm().GetBrowser().LookupById(0x5b1b9);
    const auto authored =
      espm::QuestLifecycleData::Read(dogQuest.rec, world.GetEspmCache())
        .storyConditions;
    REQUIRE(authored.size() == 2);
    auto voices = [&](MpActor& first, MpActor& second) {
      return EvaluateActorDialogueConditions(first, second, location, dogQuest,
                                             authored)
        .state;
    };
    auto& dog = add(0x23a92, 0xff00600a);
    REQUIRE(voices(actor1, actor2) == State::Failed);
    REQUIRE(voices(dog, actor2) == State::Passed);
    REQUIRE(voices(actor2, dog) == State::Passed);
    // The hare's own VTCK cannot decide the inherited traits of its template.
    auto& inherited = add(0xeb3, 0xff00600b);
    auto& unspecified = add(0x10d3cf, 0xff00600c);
    REQUIRE(voices(inherited, actor1) == State::Unsupported);
    REQUIRE(voices(unspecified, actor1) == State::Unsupported);
  }
  SECTION("A fully false AND term excludes a branch with unknown predicates")
  {
    const auto unknown = clause(58, 0);
    const auto pass = clause(72, hulda);
    const auto fail = clause(72, mikael);
    const auto unknownOr = clause(58, 0, 0x3152, 1);
    const auto failOr = clause(72, mikael, 0x3152, 1);
    REQUIRE(check({ unknown, fail }) == State::Failed);
    REQUIRE(check({ fail, unknown }) == State::Failed);
    REQUIRE(check({ unknown, pass }) == State::Unsupported);
    REQUIRE(check({ unknownOr, fail }) == State::Unsupported);
    REQUIRE(check({ unknownOr, pass }) == State::Unsupported);
    REQUIRE(check({ failOr, fail, unknown }) == State::Failed);
    REQUIRE(check({ unknownOr, fail, fail }) == State::Failed);
  }
  SECTION("An original Story Manager stage check reads the campaign journal")
  {
    constexpr uint32_t ownerId = 0xff006003;
    constexpr uint32_t quest = 0x35d5f; // MQ201, MainQuestPartyScenes
    server.CreateActor(ownerId, {}, 0, cell);
    auto& owner = world.GetFormAt<MpActor>(ownerId);
    const auto phase = "campaign:" + std::to_string(ownerId) + ":startup";
    for (auto* actor : { &owner, &actor1, &actor2 })
      actor->SetWorldInstance(phase);
    const auto node = world.GetEspm().GetBrowser().LookupById(0xbc3ee);
    auto stage = clause(58, quest, -1, 0x60); // >= 100
    stage.data.runOnType = espm::CTDA::RunOnTypeFlags::Subject;
    stage.data.comparisonValue = 100;
    auto evaluate = [&](const auto& condition, MpActor* campaign) {
      return EvaluateActorDialogueConditions(actor1, actor2, location, node,
                                             { condition }, campaign).state;
    };
    REQUIRE(evaluate(stage, nullptr) == State::Unsupported);
    REQUIRE(evaluate(stage, &owner) == State::Failed);
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
      nlohmann::json::array({FormDesc::FromFormId(quest, world.espmFiles).ToString()}).dump(),
      false, false);
    QuestJournal::Apply(owner, {{"quest", quest}, {"op", "setStage"}, {"index", 100}});
    REQUIRE(evaluate(stage, &owner) == State::Passed);
    stage.data.comparisonValue = 101;
    REQUIRE(evaluate(stage, &owner) == State::Failed);
    actor2.SetWorldInstance("");
    REQUIRE(evaluate(stage, &owner) == State::Unsupported);
  }
  SECTION("An explicit PlayerRef tests the owner of this private campaign")
  {
    constexpr uint32_t ownerId = 0xff006003, hall = 0x165aa;
    server.CreateActor(ownerId, { 0, 0, 0 }, 0, hall);
    auto& owner = world.GetFormAt<MpActor>(ownerId);
    const auto phase = "campaign:" + std::to_string(ownerId) + ":startup";
    for (auto* actor : { &owner, &actor1, &actor2 })
      actor->SetWorldInstance(phase);
    auto playerRef = clause(67, hall, -1);
    playerRef.data.runOnType = espm::CTDA::RunOnTypeFlags::Reference;
    playerRef.data.reference = 0x14;
    auto explicitRef = [&] {
      return EvaluateActorDialogueConditions(actor1, actor2, location, record,
                                             { playerRef }, &owner)
        .state;
    };
    REQUIRE(explicitRef() == State::Passed);
    REQUIRE(check({ playerRef }) == State::Unsupported);
    std::memcpy(playerRef.data.functionData, &cell, sizeof(cell));
    REQUIRE(explicitRef() == State::Failed);
    playerRef.data.reference = 0x1a66e;
    REQUIRE(explicitRef() == State::Unsupported);
    playerRef.data.reference = 0x14;
    playerRef.data.functionIndex = 72;
    REQUIRE(explicitRef() == State::Unsupported);
    playerRef.data.functionIndex = 67;
    actor2.SetWorldInstance("campaign:333:startup");
    REQUIRE(explicitRef() == State::Unsupported);
    actor2.SetWorldInstance(phase);
    owner.SetWorldInstance("");
    REQUIRE(explicitRef() == State::Unsupported);
  }
  SECTION(
    "GetInCell uses the selected actor's current cell and exact identity")
  {
    // The catacombs EDID starts with WhiterunHalloftheDead. These are
    // distinct Skyrim interior CELL records.
    constexpr uint32_t hall = 0x165aa, catacombs = 0x94bab;
    actor2.SetCellOrWorldObsolete(
      FormDesc::FromFormId(catacombs, world.espmFiles));
    REQUIRE(check({ clause(67, cell), clause(67, catacombs, 0x3252) }) ==
            State::Passed);
    REQUIRE(check({ clause(67, hall, 0x3252) }) == State::Failed);
    REQUIRE(check({ clause(67, cell, 0x3252, 0x20) }) == State::Passed);
    REQUIRE(check({ clause(67, location) }) == State::Unsupported);
    actor2.SetCellOrWorldObsolete(FormDesc::Tamriel());
    actor2.SetPos({ -32 * 4096 - 1, 4096, 0 });
    REQUIRE(check({ clause(67, cell, 0x3252) }) == State::Failed);
    REQUIRE(check({ clause(67, 0x7171, 0x3252) }) == State::Passed);
    REQUIRE(check({ clause(300, 0, 0x3252) }) == State::Failed);
    actor2.SetPos({ -32 * 4096, 4096, 0 });
    REQUIRE(check({ clause(67, 0x7171, 0x3252) }) == State::Failed);
    REQUIRE(check({ clause(67, 0x95a2, 0x3252) }) == State::Passed);
    actor2.SetPos({ 250 * 4096, 250 * 4096, 0 });
    REQUIRE(check({ clause(67, cell, 0x3252) }) == State::Unsupported);
    REQUIRE(check({ clause(300, 0, 0x3252) }) == State::Unsupported);
  }
}
