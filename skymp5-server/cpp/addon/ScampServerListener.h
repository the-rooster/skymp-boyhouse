#pragma once
#include "PartOne.h"

class ScampServer;

class ScampServerListener : public PartOne::Listener
{
public:
  explicit ScampServerListener(ScampServer& server_);

  void OnConnect(Networking::UserId userId) override;

  void OnDisconnect(Networking::UserId userId) override;

  void OnCustomPacket(Networking::UserId userId,
                      const simdjson::dom::element& content) override;

  void OnPlayerDialogueActivate(Networking::UserId user, uint32_t actor,
                                uint32_t speaker) override;
  bool OnMpApiEvent(const GameModeEvent& event) override;

private:
  ScampServer& server;
};
