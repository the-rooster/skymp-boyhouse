#pragma once
#include "Faction.h"
#include "papyrus-vm/VirtualMachine.h"
#include <functional>
#include <optional>
#include <vector>

class MpActor;
class MpObjectReference;
class MpChangeFormREFR;
class WorldState;
namespace espm {
struct LookupResult;
struct QuestAliasDefinition;
}

// Instance-local faction membership/ranks for the isolated campaign VM.
// Raw SKSE GetFactions traverses base and override layers separately; it is
// intentionally not registered against this effective campaign snapshot.
class CampaignFactionApi
{
public:
  using FormId = std::function<uint32_t(const VarValue&)>;
  static void Register(VirtualMachine& vm, MpActor& actor, FormId formId);
  // A fixed original actor may already have every temporary alias membership
  // permanently, at rank zero. Other ranks and ambiguous sources require an
  // independent alias faction layer and are not admitted by this proof.
  static std::optional<std::vector<uint32_t>> RedundantAliasFactions(
    WorldState& world, const espm::LookupResult& quest,
    const espm::QuestAliasDefinition& alias, uint32_t original);
  static bool IsFixedPlayerAlias(const espm::LookupResult& quest,
                                 const espm::QuestAliasDefinition& alias);
  // Metadata-only validation is safe for structurally preflighted conditions.
  static void ValidateFaction(MpActor& actor, uint32_t factionId);
  static int GetRank(MpActor& actor, MpObjectReference& target,
                     uint32_t factionId);
  static bool IsMember(MpActor& actor, MpObjectReference& target,
                       uint32_t factionId);
  static bool IsMember(const std::vector<Faction>& effective,
                       const std::vector<Faction>& base,
                       const FormDesc& faction);
  static bool IsMember(std::optional<int8_t> effectiveRank, bool baseMember);
  static std::vector<Faction> ReadBaseFactions(MpActor& actor,
                                               MpObjectReference& target);
  static std::vector<Faction> ReadBaseFactions(const MpActor& target);
  static bool IsPlayerExpelled(MpActor& actor, uint32_t factionId);
  static bool NeedsPlayerStartupFactions(const MpActor& target,
                                         const MpChangeFormREFR& snapshot);
  static void MarkPlayerStartupFactions(const MpActor& target,
                                        MpChangeFormREFR& snapshot);
  static bool IsPlayerStartupFaction(const MpActor& target,
                                     const FormDesc& faction);
  // Build a complete effective snapshot from immutable metadata without
  // initializing the live actor or requesting a save.
  static std::vector<Faction> InitialFactions(const MpActor& target,
                                              bool isPlayer);
  static std::vector<Faction> InitialFactions(const MpActor& target,
                                              const MpChangeFormREFR& snapshot,
                                              bool isPlayer);
};
