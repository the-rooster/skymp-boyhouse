#pragma once
#include <cstdint>

class MpActor;
namespace CampaignPlayerPackages {
// Admit a fixed player alias only while all its packages are ineligible.
// The campaign journal repeats that proof before publishing a new quest stage.
void RegisterInactive(MpActor& actor, uint32_t questId, uint32_t aliasId);
}
