#include "ActivateMessage.h"
#include "OpenContainerMessage.h"
#include "TakeItemMessage.h"
#include <catch2/catch_test_macros.hpp>

namespace {
template <class Message, class LegacyWriter, class Extend, class Check>
void CheckPackets(const Message& plain, LegacyWriter legacy, Extend extend, Check check)
{
  SLNet::BitStream old, current;
  BitStreamOutputArchive writer(old);
  legacy(writer);
  plain.WriteBinary(current);
  REQUIRE(old.GetNumberOfBitsUsed() == current.GetNumberOfBitsUsed());
  REQUIRE(std::equal(old.GetData(), old.GetData() + old.GetNumberOfBytesUsed(), current.GetData()));
  SLNet::BitStream padded(old.GetData(), old.GetNumberOfBytesUsed(), false);
  Message restored;
  restored.ReadBinary(padded);
  check(restored, false);
  auto withExtension = plain;
  extend(withExtension);
  SLNet::BitStream encoded;
  withExtension.WriteBinary(encoded);
  SLNet::BitStream wire(encoded.GetData(), encoded.GetNumberOfBytesUsed(), false);
  Message roundTrip;
  roundTrip.ReadBinary(wire);
  check(roundTrip, true);
}
}

TEST_CASE("Corpse loot preserves the three legacy packet encodings and round-trips extended data", "[Serialization][Corpse]")
{
  ActivateMessage activate;
  activate.data.caster = 0x14;
  activate.data.target = 0xff001234;
  CheckPackets(activate, [&](auto& a) {
    a.Serialize("t", activate.kMsgType).Serialize("t", activate.kMsgType)
      .Serialize("caster", activate.data.caster).Serialize("target", activate.data.target)
      .Serialize("isSecondActivation", activate.data.isSecondActivation);
  }, [](auto& m) { m.data.corpseLootVersion = 1; }, [&](const auto& m, bool added) {
    REQUIRE(m.data.target == activate.data.target);
    REQUIRE(m.data.corpseLootVersion.value_or(0) == (added ? 1 : 0));
  });
  OpenContainerMessage open;
  open.target = activate.data.target;
  CheckPackets(open, [&](auto& a) {
    a.Serialize("t", open.kMsgType).Serialize("target", open.target);
  }, [](auto& m) { m.corpseInventory.emplace().AddItem(0x1100, 3); },
  [&](const auto& m, bool added) {
    REQUIRE(m.target == open.target);
    REQUIRE(m.corpseInventory.has_value() == added);
    if (added) REQUIRE(m.corpseInventory->GetItemCount(0x1100) == 3);
  });
  TakeItemMessage take;
  take.target = open.target;
  take.baseId = 0x1100;
  take.count = 1;
  take.poisonCount = 7;
  CheckPackets(take, [&](auto& a) {
    a.Serialize("t", take.kMsgType).Serialize("baseId", take.baseId)
      .Serialize("count", take.count).Serialize("target", take.target);
    take.ExtraData::Serialize(a);
  }, [](auto& m) { m.corpseCountBefore = 3; }, [&](const auto& m, bool added) {
    REQUIRE(m.count == 1);
    REQUIRE(m.poisonCount == 7);
    REQUIRE(m.corpseCountBefore.value_or(0) == (added ? 3 : 0));
  });
}
