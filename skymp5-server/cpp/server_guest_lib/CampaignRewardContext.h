#pragma once
#include <cstdint>

class MpActor;
namespace CampaignRewardContext {
struct Roll
{
  uint32_t level, seedHigh, seedLow, ordinal;
};

// Reserves one independent list evaluation in the owner's current transaction.
Roll Start(MpActor& actor);
}
