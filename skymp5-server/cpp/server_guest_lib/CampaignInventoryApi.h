#pragma once
#include "papyrus-vm/VirtualMachine.h"
#include <functional>

class MpActor;
namespace espm { struct LookupResult; struct QuestAliasDefinition; }
class CampaignInventoryApi
{
public:
  struct Event
  {
    uint32_t target, item, count, container;
    bool added;
    // Only a physical, persistent placed item supplies Papyrus akItemReference.
    uint32_t itemReference = 0;
  };
  // Accept only winning carryable inventory bases, including keys.
  static uint32_t RequireBaseItem(MpActor& actor, uint32_t id);
  static void AddPlayerAliasItems(
    MpActor& actor, const espm::LookupResult& quest,
    const espm::QuestAliasDefinition& alias,
    const std::function<void(Event)>& queueEvent,
    const std::function<float(uint32_t)>& readGlobal);
  static void AddDeathItems(MpActor& actor, MpActor& corpse, uint32_t original,
                            const std::function<void(Event)>& queueEvent,
                            const std::function<float(uint32_t)>& readGlobal);
  using FormId = std::function<uint32_t(const VarValue&)>;
  static void Register(VirtualMachine& vm, MpActor& actor, FormId formId,
                       std::function<void(Event)> queueEvent,
                       std::function<float(uint32_t)> readGlobal);
};
