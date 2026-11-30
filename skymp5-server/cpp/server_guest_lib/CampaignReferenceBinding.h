#pragma once
#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>

class MpActor;
class MpObjectReference;
class WorldState;
class MpChangeFormREFR;

// Stable original-form identities resolve only to an explicitly bound private
// world copy. This never loads or falls back to the shared vanilla reference.
class CampaignReferenceBinding
{
public:
  struct Missing : std::runtime_error
  {
    Missing(uint32_t id, const char* message)
      : std::runtime_error(message)
      , original(id)
    {
    }
    uint32_t original;
  };

  static constexpr auto kProperty =
    "private.indexed.boyhouse.campaignReference";
  static void Bind(MpActor& owner, uint32_t original, MpObjectReference& copy);
  // Read the existing persistent binding family without creating it. Native
  // ingress identities must not become valid for a replacement character.
  static std::string GetIdentity(MpActor& owner);
  static MpObjectReference& Resolve(MpActor& actor, uint32_t original);
  static std::pair<MpActor*, uint32_t> Context(MpObjectReference& copy);
  // Validate before restoring a saved copy. Its owner may load later.
  static uint32_t SavedOriginal(WorldState& world,
                                const MpChangeFormREFR& saved);
};
