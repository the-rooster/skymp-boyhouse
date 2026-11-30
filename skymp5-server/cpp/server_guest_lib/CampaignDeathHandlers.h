#pragma once
#include <cstdint>
#include <functional>
#include <memory>
#include <set>
#include <utility>

class VirtualMachine;
class IGameObject;
struct VarValue;
class MpActor;

namespace CampaignDeathHandlers {
// Verify the exact member calls reachable from the original placed OnDeath.
// Returns the original running quest and literal stage pairs usable by this
// occurrence. The strict VM performs all actual writes and branching.
std::set<std::pair<uint32_t, uint16_t>> Inspect(
  MpActor& player, MpActor& target, uint32_t original, VirtualMachine& vm,
  const std::shared_ptr<IGameObject>& receiver,
  const std::function<uint32_t(const VarValue&)>& formId,
  const std::function<std::shared_ptr<IGameObject>(uint32_t)>& resolve);
}
