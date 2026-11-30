#pragma once
#include <cstdint>

class MpActor;
namespace CampaignDialogueHistory {
bool Completed(MpActor& actor, uint32_t info);
void Complete(MpActor& actor, uint32_t info);
}
