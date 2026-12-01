#include "TestUtils.hpp"
#include <catch2/catch_all.hpp>
#include <chrono>
#include <thread>

#include "GetBaseActorValues.h"
#include "HitMessage.h"
#include "HelgenProcessionInterest.h"
#include "HostMessage.h"
#include "ChangeValuesMessage.h"
#include "PacketParser.h"
#include "libespm/Loader.h"

PartOne& GetPartOne();
extern espm::Loader l;
using namespace std::chrono_literals;

namespace {
const auto kExtraWornTrue = [] {
  Inventory::ExtraData extra;
  extra.worn_ = true;
  return extra;
}();
}

TEST_CASE("OnHit damages target actor based on damage formula", "[Hit]")
{
  PartOne& p = GetPartOne();
  DoConnect(p, 0);
  p.CreateActor(0xff000000, { 0, 0, 0 }, 0, 0x3c);
  p.SetUserActor(0, 0xff000000);
  auto& ac = p.worldState.GetFormAt<MpActor>(0xff000000);

  RawMessageData rawMsgData;
  rawMsgData.userId = 0;
  HitMessage hitMsg;
  hitMsg.data.target = 0x14;
  hitMsg.data.aggressor = 0x14;
  hitMsg.data.source = 0x0001397E; // iron dagger 4 damage, id = 80254
  ac.AddItem(hitMsg.data.source, 1);

  Equipment eq;
  eq.inv.entries.push_back(Inventory::Entry(80254, 1, kExtraWornTrue));
  ac.SetEquipment(eq);

  auto past = std::chrono::steady_clock::now() - 10s;
  ac.SetLastHitTime(0xff000000, past);
  p.Messages().clear();
  p.GetActionListener().OnHit(rawMsgData, hitMsg);

  REQUIRE(p.Messages().size() == 1);
  auto changeForm = ac.GetChangeForm();
  REQUIRE(changeForm.actorValues.healthPercentage == 0.75f);
  REQUIRE(changeForm.actorValues.magickaPercentage == 1.f);
  REQUIRE(changeForm.actorValues.staminaPercentage == 1.f);

  p.DestroyActor(0xff000000);
  DoDisconnect(p, 0);
}

TEST_CASE("OnHit function sends ChangeValues message with coorect percentages",
          "[TES5DamageFormula]")
{
  PartOne& p = GetPartOne();
  DoConnect(p, 0);
  p.CreateActor(0xff000000, { 0, 0, 0 }, 0, 0x3c);
  p.SetUserActor(0, 0xff000000);
  auto& ac = p.worldState.GetFormAt<MpActor>(0xff000000);
  ac.SetEquipment(Equipment());

  RawMessageData rawMsgData;
  rawMsgData.userId = 0;
  HitMessage hitMsg;
  hitMsg.data.target = 0x14;
  hitMsg.data.aggressor = 0x14;
  hitMsg.data.source = 0x0001397E; // iron dagger 4 damage
  ac.AddItem(hitMsg.data.source, 1);

  Equipment eq;
  eq.inv.entries.push_back(Inventory::Entry(80254, 1, kExtraWornTrue));
  ac.SetEquipment(eq);

  p.Messages().clear();
  auto past = std::chrono::steady_clock::now() - 4s;
  ac.SetLastHitTime(0xff000000, past);
  p.GetActionListener().OnHit(rawMsgData, hitMsg);

  REQUIRE(p.Messages().size() == 1);
  nlohmann::json message = p.Messages()[0].j;

  REQUIRE(message["data"]["health"] == 0.75f);
  REQUIRE(message["data"]["magicka"] == nlohmann::json{});
  REQUIRE(message["data"]["stamina"] == nlohmann::json{});

  p.DestroyActor(0xff000000);
  DoDisconnect(p, 0);
}

TEST_CASE("OnHit doesn't damage character if it is out of range", "[Hit]")
{
  PartOne& p = GetPartOne();
  DoConnect(p, 0);
  RawMessageData rawMsgData;
  rawMsgData.userId = 0;

  const uint32_t aggressor = 0xff000000;
  const uint32_t target = 0xff000001;

  p.CreateActor(aggressor, { 0, 0, 0 }, 0, 0x3c);
  p.SetUserActor(0, aggressor);
  auto& acAggressor = p.worldState.GetFormAt<MpActor>(aggressor);

  p.CreateActor(target, { 0, 0, 0 }, 0, 0x3c);
  auto& acTarget = p.worldState.GetFormAt<MpActor>(target);

  HitMessage hitMsg;
  hitMsg.data.target = target;
  hitMsg.data.aggressor = 0x14;
  hitMsg.data.source = 0x0001397E;

  int16_t face =
    espm::GetData<espm::NPC_>(acAggressor.GetBaseId(), &p.worldState)
      .objectBounds.pos2[1];
  int16_t targetSide =
    espm::GetData<espm::NPC_>(acTarget.GetBaseId(), &p.worldState)
      .objectBounds.pos2[1];

  // fCombatDistance global value * reach
  const float awaitedRange = 141.f * 0.7f + face + targetSide;
  acTarget.SetPos({ awaitedRange * 1.001f, 0, 0 });
  acTarget.SetAngle({ 0.f, 0.f, 180.f });
  ActorValues actorValues;
  actorValues.healthPercentage = 0.1f;
  actorValues.magickaPercentage = 1.f;
  actorValues.staminaPercentage = 1.f;
  acTarget.SetPercentages(actorValues);

  auto past = std::chrono::steady_clock::now() - 2s;
  acTarget.SetLastHitTime(target, past);
  acAggressor.SetLastHitTime(target, past);
  p.GetActionListener().OnHit(rawMsgData, hitMsg);

  auto changeForm = acTarget.GetChangeForm();
  REQUIRE(changeForm.actorValues.healthPercentage == 0.1f);

  p.DestroyActor(aggressor);
  p.DestroyActor(target);
  DoDisconnect(p, 0);
}

TEST_CASE("Dead actors can't attack", "[Hit]")
{
  PartOne& p = GetPartOne();
  RawMessageData rawMsgData;

  const uint32_t aggressor = 0xff000000;
  const uint32_t target = 0xff000001;

  p.CreateActor(aggressor, { 0, 0, 0 }, 0, 0x3c);
  p.CreateActor(target, { 0, 0, 0 }, 0, 0x3c);

  DoConnect(p, 0);
  p.SetUserActor(0, aggressor);
  rawMsgData.userId = 0;

  HitMessage hitMsg;
  hitMsg.data.target = target;
  hitMsg.data.aggressor = 0x14;
  hitMsg.data.source = 0x0001397E;

  auto& acTarget = p.worldState.GetFormAt<MpActor>(target);
  ActorValues actorValues;
  actorValues.healthPercentage = 0.2f;
  actorValues.magickaPercentage = 1.f;
  actorValues.staminaPercentage = 1.f;
  acTarget.SetPercentages(actorValues);

  auto& acAggressor = p.worldState.GetFormAt<MpActor>(aggressor);
  acAggressor.Kill();
  REQUIRE(acAggressor.IsDead() == true);

  p.GetActionListener().OnHit(rawMsgData, hitMsg);

  REQUIRE(acTarget.GetChangeForm().actorValues.healthPercentage == 0.2f);

  p.DestroyActor(aggressor);
  p.DestroyActor(target);
  DoDisconnect(p, 0);
}

TEST_CASE("checking weapon cooldown", "[Hit]")
{
  PartOne& p = GetPartOne();
  DoConnect(p, 0);
  p.CreateActor(0xff000000, { 0, 0, 0 }, 0, 0x3c);
  p.SetUserActor(0, 0xff000000);

  auto& ac = p.worldState.GetFormAt<MpActor>(0xff000000);

  ActorValues actorValues;
  actorValues.healthPercentage = 1.f;
  actorValues.magickaPercentage = 1.f;
  actorValues.staminaPercentage = 1.f;
  ac.SetPercentages(actorValues);

  RawMessageData msgData;
  msgData.userId = 0;
  HitMessage hitMsg;
  hitMsg.data.target = 0x14;
  hitMsg.data.aggressor = 0x14;
  hitMsg.data.source = 0x0001397E;
  ac.AddItem(hitMsg.data.source, 1);

  Equipment eq;
  eq.inv.entries.push_back(Inventory::Entry(80254, 1, kExtraWornTrue));
  ac.SetEquipment(eq);

  auto past = std::chrono::steady_clock::now() - 300ms;

  ac.SetLastHitTime(0xff000000, past);
  p.Messages().clear();
  p.GetActionListener().OnHit(msgData, hitMsg);

  auto current = ac.GetLastHitTime(0xff000000);
  std::chrono::duration<float> duration = current - past;
  float passedTime = duration.count();
  float daggerSpeed = 1.3f;

  REQUIRE(passedTime <= 1.1 * (1 / daggerSpeed));
  REQUIRE(p.Messages().size() == 0);

  past = std::chrono::steady_clock::now() - 3s;
  ac.SetLastHitTime(0xff000000, past);
  p.Messages().clear();
  p.GetActionListener().OnHit(msgData, hitMsg);
  current = ac.GetLastHitTime(0xff000000);
  duration = current - past;
  passedTime = duration.count();

  REQUIRE(passedTime >= 1.1 * (1 / daggerSpeed));
  REQUIRE(p.Messages().size() == 1);
  nlohmann::json message = p.Messages()[0].j;
  uint64_t msgType = 16; // OnHit sends ChangeValues message type
  REQUIRE(message["t"] == msgType);
  REQUIRE(message["data"]["health"] == 0.75f);
  REQUIRE(message["data"]["magicka"] == nlohmann::json{});
  REQUIRE(message["data"]["stamina"] == nlohmann::json{});

  p.DestroyActor(0xff000000);
  DoDisconnect(p, 0);
}

TEST_CASE("The private wagon roster suppresses hosting and combat only during its ride",
          "[Hit][HelgenProcession][HelgenTruce]")
{
  auto& p = GetPartOne();
  constexpr uint32_t riderId = 0xff000000, npcId = 0xff000001;
  DoConnect(p,0);
  p.CreateActor(riderId,{},0,0x3c);
  p.SetUserActor(0,riderId);
  p.worldState.AddForm(std::make_unique<MpActor>(
    LocationalData{{},{},FormDesc::Tamriel()},p.CreateFormCallbacks(),0x1414d),npcId);
  auto& rider = p.worldState.GetFormAt<MpActor>(riderId);
  auto& npc = p.worldState.GetFormAt<MpActor>(npcId);
  auto group = std::make_shared<HelgenProcessionInterest::Group>();
  group->owner = p.worldState.LookupFormByIdNoLoad(riderId);
  group->phase = "campaign:"+std::to_string(riderId)+":helgen";
  for (auto* member : {&rider,&npc}) {
    group->members.push_back(p.worldState.LookupFormByIdNoLoad(member->GetFormId()));
    HelgenProcessionInterest::Groups()[member] = group;
  }
  const auto marked = [](MpActor& actor) {
    CreateActorMessage m;
    actor.VisitProperties(m,VisitPropertiesMode::All);
    return std::any_of(m.customPropsJsonDumps.begin(),m.customPropsJsonDumps.end(),[](const auto& prop){
      return prop.propName == "helgenProcessionNpc" && prop.propValueJsonDump == "true";
    });
  };
  REQUIRE_FALSE(marked(npc));
  npc.SetWorldInstance(group->phase);
  REQUIRE(marked(npc));
  REQUIRE_FALSE(HelgenProcessionInterest::Active(rider));
  rider.SetWorldInstance(group->phase);
  REQUIRE(HelgenProcessionInterest::Active(rider));
  REQUIRE_FALSE(marked(rider));
  RawMessageData raw{};
  raw.userId=0;
  HostMessage host;
  host.remoteId=npcId;
  p.GetActionListener().OnHostAttempt(raw,host);
  REQUIRE_FALSE(p.worldState.hosters.contains(npcId));
  HitMessage hit;
  hit.data.aggressor=0x14;
  hit.data.target=npcId;
  hit.data.source=0x0001397e;
  rider.AddItem(hit.data.source,1);
  Equipment eq;
  eq.inv.entries.push_back(Inventory::Entry(hit.data.source,1,kExtraWornTrue));
  rider.SetEquipment(eq);
  p.Messages().clear();
  p.GetActionListener().OnHit(raw,hit);
  REQUIRE(p.Messages().empty());
  REQUIRE(npc.GetActorValues().healthPercentage==1.f);
  ChangeValuesMessage values;
  values.data.health=0.25f;
  p.GetActionListener().OnChangeValues(raw,values);
  REQUIRE(rider.GetActorValues().healthPercentage==1.f);
  for (auto* member : {&rider,&npc}) HelgenProcessionInterest::Groups().erase(member);
  REQUIRE_FALSE(marked(npc));
  rider.SetWorldInstance("");
  npc.SetWorldInstance("");
  REQUIRE_FALSE(HelgenProcessionInterest::Active(npc));
  REQUIRE(p.worldState.lastMovUpdateByIdx.size() <= npc.GetIdx());
  p.GetActionListener().OnHostAttempt(raw, host);
  REQUIRE(p.worldState.hosters.at(npcId) == riderId);
  REQUIRE(p.worldState.lastMovUpdateByIdx.size() > npc.GetIdx());
  hit.data.target=0x14;
  rider.SetLastHitTime(riderId,std::chrono::steady_clock::now()-10s);
  p.GetActionListener().OnHit(raw,hit);
  REQUIRE(rider.GetActorValues().healthPercentage < 1.f);
  p.DestroyActor(npcId);
  p.DestroyActor(riderId);
  DoDisconnect(p,0);
}


TEST_CASE("Deferred host values only reach the live actor's hosting session",
          "[HostAttempt][HelgenTruce]")
{
  auto& server = GetPartOne();
  constexpr uint32_t player = 0xff000000, target = 0xff000001;
  DoConnect(server, 0);
  server.CreateActor(player, {}, 0, 0x3c);
  server.SetUserActor(0, player);
  auto& world = server.worldState;
  RawMessageData incoming{};
  incoming.userId = 0;
  HostMessage host;
  host.remoteId = target;
  const auto addNpc = [&] {
    world.AddForm(std::make_unique<MpActor>(
                    LocationalData{ {}, {}, FormDesc::Tamriel() },
                    server.CreateFormCallbacks(), 0x1414d), target);
  };
  bool expectValues = false;
  SECTION("a newly granted actor receives current values") {
    addNpc();
    server.GetActionListener().OnHostAttempt(incoming, host);
    expectValues = true;
  }
  SECTION("a nonactor can be hosted without sending actor values") {
    world.AddForm(std::make_unique<MpObjectReference>(
                    LocationalData{ {}, {}, FormDesc::Tamriel() },
                    server.CreateFormCallbacks(), 0x75c16, "FURN"), target);
    server.GetActionListener().OnHostAttempt(incoming, host);
  }
  SECTION("a reused form ID cannot inherit an old grant") {
    addNpc();
    server.GetActionListener().OnHostAttempt(incoming, host);
    server.DestroyActor(target);
    addNpc();
  }
  SECTION("a new phase cannot inherit an old grant") {
    addNpc();
    server.GetActionListener().OnHostAttempt(incoming, host);
    world.GetFormAt<MpActor>(target).SetWorldInstance("test:private");
  }
  server.Messages().clear();
  std::this_thread::sleep_for(1010ms);
  REQUIRE_NOTHROW(server.Tick());
  const auto& messages = server.Messages();
  const auto valueCount = std::count_if(messages.begin(), messages.end(),
    [](const auto& message) {
      return message.j.value("t", -1) == static_cast<int>(MsgType::ChangeValues);
    });
  REQUIRE(valueCount == (expectValues ? 1 : 0));
  world.DestroyForm(target);
  server.DestroyActor(player);
  DoDisconnect(server, 0);
}
