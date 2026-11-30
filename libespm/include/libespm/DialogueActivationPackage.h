#pragma once
#include <cstdint>
#include <vector>

namespace espm {
class Loader;

// Static wiring of one authored DialogueActivate procedure. An executor still
// needs a running quest/filled alias, the current package after its conditions
// and stack priorities, and an actual transfer to this procedure.
struct DialogueActivationPackage
{
  uint32_t aliasId, packageIndex, packageId, templateId;
  uint32_t actorReference, targetReference;
  uint32_t talkFromSelfRadius, conditionCount;
  bool lookAtTarget, hasPackageVmad;
};

std::vector<DialogueActivationPackage> ReadQuestDialogueActivationPackages(
  const Loader& loader, uint32_t questId);
}
