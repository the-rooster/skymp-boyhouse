#pragma once
#include "../server_guest_lib/Inventory.h"
#include "MessageBase.h"
#include "TrailingField.h"
#include "MsgType.h"
#include <type_traits>

struct TakeItemMessage
  : public MessageBase<TakeItemMessage>
  , public Inventory::ExtraData
{
  static constexpr auto kMsgType =
    std::integral_constant<char, static_cast<char>(MsgType::TakeItem)>{};

  template <class Archive>
  void Serialize(Archive& archive)
  {
    archive.Serialize("t", kMsgType)
      .Serialize("baseId", baseId)
      .Serialize("count", count)
      .Serialize("target", target);

    ExtraData::Serialize(archive);
    SerializeTrailingField(archive, "corpseCountBefore", corpseCountBefore);
  }

  uint32_t baseId = 0;
  uint32_t count = 0;
  uint32_t target = 0;
  std::optional<uint32_t> corpseCountBefore;
};
