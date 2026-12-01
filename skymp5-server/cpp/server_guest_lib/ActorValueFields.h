#pragma once
#include "ActorValues.h"
#include <utility>

// Percentages keep their existing top-level fields for older saves/readers.
inline constexpr std::pair<const char*, float ActorValues::*> kActorValueFields[] = {
  { "health", &ActorValues::health },
  { "magicka", &ActorValues::magicka },
  { "stamina", &ActorValues::stamina },
  { "healRate", &ActorValues::healRate },
  { "magickaRate", &ActorValues::magickaRate },
  { "staminaRate", &ActorValues::staminaRate },
  { "healRateMult", &ActorValues::healRateMult },
  { "magickaRateMult", &ActorValues::magickaRateMult },
  { "staminaRateMult", &ActorValues::staminaRateMult }
};
