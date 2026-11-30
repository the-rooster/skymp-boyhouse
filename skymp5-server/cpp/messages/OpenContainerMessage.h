#pragma once
#include "MessageBase.h"
#include "TrailingField.h"
#include "../server_guest_lib/Inventory.h"
#include "MsgType.h"
#include <type_traits>

struct OpenContainerMessage : public MessageBase<OpenContainerMessage>
{
  static constexpr auto kMsgType =
    std::integral_constant<char, static_cast<char>(MsgType::OpenContainer)>{};

  template <class Archive>
  void Serialize(Archive& archive)
  {
    archive.Serialize("t", kMsgType).Serialize("target", target);
    SerializeTrailingField(archive, "corpseInventory", corpseInventory);
  }

  uint32_t target = 0;
  std::optional<Inventory> corpseInventory;
};
