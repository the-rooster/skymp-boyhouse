#pragma once
#include "libespm/StoryEventRouteIndex.h"
#include <nlohmann/json.hpp>

// The caller supplies a stable campaign identity, canonical FormDesc keys, its
// game clock (hours) and read-only quest eligibility including running status.
// A fresh history may only be minted for a known new campaign. A missing save
// cannot establish that a quest has never run.
class StoryQuestSchedule
{
public:
  using Index = espm::StoryEventRouteIndex;
  using Json = nlohmann::json;
  using FormKey = std::function<std::string(uint32_t)>;

  class Proposal;
  // UTC belongs to the server. An absent anchor identifies an older schedule
  // whose last explicit game-hour value has no known relationship to UTC.
  static uint64_t ClockAnchor(const Json& story);
  static double GameHoursAt(const Json& story, uint64_t observedUtcMs);
  static Json Fresh(const std::string& owner, uint64_t randomSeed);
  static void ValidateSaved(const Json& history, const std::string& owner,
                            double gameHours);
  static Proposal PrepareOrdered(const Json& history, const std::string& owner,
                                 const Index::Node& node, uint32_t index,
                                 double gameHours, const FormKey& formKey);
  static StoryQuestSchedule Inspect(const Json& history,
                                    const std::string& owner,
                                    const Index::Node& node, double gameHours,
                                    const FormKey& formKey,
                                    const Index::CheckQuest& eligible);

  // A probe can identify a sole candidate. Ambiguous pools require an actual
  // startup attempt. Inspecting a pool never samples or publishes entropy.
  Index::QuestChoice Probe() const;
  const std::vector<uint32_t>& EligibleIndices() const { return indices; }

  class Proposal
  {
  public:
    uint32_t EntryIndex() const { return index; }
    // Call against the transaction's own journal snapshot after successful
    // startup, rechecking all participant/eligibility leases before publishing
    // that journal. Discard both on rollback. Returns false on stale work.
    bool Stage(Json& current) const;

  private:
    friend class StoryQuestSchedule;
    uint32_t index = 0;
    Json expected, next;
  };
  // Prepare uses a private copy of the saved PRNG. Discarding an attempt
  // consumes no campaign draw and a retry reproduces the same choice.
  Proposal Prepare() const;

private:
  Index::Check check{ Index::Verdict::Unsupported, {} };
  Json saved;
  std::vector<uint32_t> indices;
  std::vector<std::string> keys;
  std::string nodeKey;
  uint64_t cycle = 0;
  double hour = 0;
};
