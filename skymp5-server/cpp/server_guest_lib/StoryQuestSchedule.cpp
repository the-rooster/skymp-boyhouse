#include "StoryQuestSchedule.h"
#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <stdexcept>

namespace {
using Json = StoryQuestSchedule::Json;
using Index = StoryQuestSchedule::Index;
constexpr uint64_t maxRevision = 9007199254740991ull;
constexpr uint32_t doAllBeforeRepeating = 1u << 16;

void Require(bool ok, const char* message)
{
  if (!ok)
    throw std::invalid_argument(message);
}

bool ValidKey(const std::string& key)
{
  return !key.empty() && key.size() <= 512 &&
    key.find('\0') == std::string::npos;
}

uint64_t Integer(const Json& value, uint64_t maximum)
{
  Require(value.is_number_unsigned() ||
            (value.is_number_integer() && value.get<int64_t>() >= 0),
          "Invalid story schedule integer");
  auto n = value.get<uint64_t>();
  Require(n <= maximum, "Story schedule integer out of range");
  return n;
}

double Hour(const Json& value)
{
  Require(value.is_number(), "Missing story game hour");
  const auto n = value.get<double>();
  Require(std::isfinite(n) && n >= 0, "Invalid story game hour");
  return n;
}

Json Words(uint64_t x)
{
  return Json::array(
    { static_cast<uint32_t>(x >> 32), static_cast<uint32_t>(x) });
}

uint64_t ReadWords(const Json& value)
{
  Require(value.is_array() && value.size() == 2, "Invalid story random state");
  return Integer(value.at(0), UINT32_MAX) << 32 |
    Integer(value.at(1), UINT32_MAX);
}

// SplitMix64. Persist its state as two uint32 words so a JS journal round trip
// cannot round it. Bounded rejection sampling avoids modulo bias and does not
// depend on a standard library's uniform_int_distribution implementation.
uint64_t Draw(uint64_t& state)
{
  uint64_t z = (state += 0x9e3779b97f4a7c15ull);
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ull;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebull;
  return z ^ (z >> 31);
}

void Validate(const Json& history, const std::string& owner, double now)
{
  Require(history.is_object() && history.size() == 6 &&
            Integer(history.at("schemaVersion"), 1) == 1 && ValidKey(owner) &&
            history.at("owner") == owner,
          "Missing or incompatible campaign story schedule");
  const auto revision = Integer(history.at("revision"), maxRevision);
  const auto last = Hour(history.at("gameHours"));
  Require(std::isfinite(now) && now >= last,
          "Story game clock moved backwards");
  ReadWords(history.at("random"));
  const auto& nodes = history.at("nodes");
  Require(nodes.is_object() && nodes.empty() == (revision == 0),
          "Invalid story node history");
  uint64_t knownRuns = 0;
  double latestRun = 0;
  for (const auto& [nodeKey, node] : nodes.items()) {
    Require(ValidKey(nodeKey) && node.is_object() && node.size() == 2,
            "Invalid story node history");
    const auto cycle = Integer(node.at("cycle"), revision - 1);
    const auto& runs = node.at("runs");
    Require(runs.is_object() && !runs.empty() &&
              runs.size() <= revision - knownRuns,
            "Invalid story quest history");
    knownRuns += runs.size();
    bool hasCurrentCycle = false;
    for (const auto& [key, run] : runs.items()) {
      Require(ValidKey(key) && key != nodeKey && run.is_object() &&
                run.size() == 2,
              "Invalid story quest run");
      const auto when = Hour(run.at("hour"));
      latestRun = std::max(when, latestRun);
      const auto runCycle = Integer(run.at("cycle"), cycle);
      hasCurrentCycle |= runCycle == cycle;
    }
    Require(hasCurrentCycle, "Missing current story quest cycle");
  }
  Require(latestRun == last, "Incomplete story quest timestamps");
}
}

uint64_t StoryQuestSchedule::ClockAnchor(const Json& story)
{
  return Integer(story.at("clockUtcMs"), maxRevision);
}

double StoryQuestSchedule::GameHoursAt(const Json& story,
                                       uint64_t observedUtcMs)
{
  const auto anchor = ClockAnchor(story);
  Require(observedUtcMs <= maxRevision, "Invalid story UTC observation");
  const auto last = Hour(story.at("schedule").at("gameHours"));
  const auto elapsed = std::max(anchor, observedUtcMs) - anchor;
  const auto hours = last + static_cast<double>(elapsed) / 3600000.0;
  // Extremely large explicit legacy values cannot represent the millisecond
  // immediately before a cooldown boundary. Refuse to expire them early.
  Require(std::nextafter(hours, std::numeric_limits<double>::infinity()) -
              hours <
            1.0 / 3600000.0,
          "Story hour exceeds server clock precision");
  return hours;
}

StoryQuestSchedule::Json StoryQuestSchedule::Fresh(const std::string& owner,
                                                   uint64_t seed)
{
  Require(ValidKey(owner), "Invalid story schedule campaign identity");
  return { { "schemaVersion", 1 },    { "owner", owner },
           { "revision", 0 },         { "gameHours", 0 },
           { "random", Words(seed) }, { "nodes", Json::object() } };
}

StoryQuestSchedule StoryQuestSchedule::Inspect(
  const Json& history, const std::string& owner, const Index::Node& node,
  double gameHours, const FormKey& formKey, const Index::CheckQuest& eligible)
{
  StoryQuestSchedule plan;
  try {
    Validate(history, owner, gameHours);
    Require(Integer(history.at("revision"), maxRevision) < maxRevision,
            "Story schedule revision exhausted");
    Require(Index::IsScheduledSingleQuestNode(node),
            "Unsupported Story Manager scheduling flags or limits");
    plan.nodeKey = formKey(node.id);
    Require(node.id && ValidKey(plan.nodeKey), "Invalid story node identity");
    plan.hour = gameHours;
    const auto& nodes = history.at("nodes");
    const auto found = nodes.find(plan.nodeKey);
    const Json* runs = nullptr;
    if (found != nodes.end()) {
      plan.cycle = Integer(found->at("cycle"), maxRevision);
      runs = &found->at("runs");
    }

    std::vector<uint32_t> seen;
    std::set<std::string> unique;
    const bool ordered = (node.flags & 1) == 0;
    const bool noRepeats = (node.flags & doAllBeforeRepeating) != 0;
    for (size_t i = 0; i < node.quests.size(); ++i) {
      const auto& entry = node.quests[i];
      Require(entry.liveQuest && entry.questId && !entry.flags.value_or(0),
              "Missing quest or unsupported story entry flags");
      auto key = formKey(entry.questId);
      Require(ValidKey(key) && key != plan.nodeKey &&
                unique.insert(key).second,
              "Invalid or repeated story quest identity");
      plan.keys.push_back(key);
      // TES5Edit's SMQN.RNAM float has scale 1/24; Mutagen's Skyrim
      // StoryManagerQuest.HoursUntilReset likewise divides the disk value
      // by 24.
      const double cooldown = entry.resetHours.value_or(0) / 24.0;
      Require(std::isfinite(cooldown) && cooldown >= 0,
              "Invalid story quest reset interval");
      const Json* run = runs && runs->contains(key) ? &runs->at(key) : nullptr;
      if (run && gameHours - Hour(run->at("hour")) < cooldown)
        continue;
      const auto verdict = eligible(node, static_cast<uint32_t>(i));
      if (verdict.verdict == Index::Verdict::Unsupported) {
        plan.check = verdict;
        plan.indices.clear();
        return plan;
      }
      if (verdict.verdict == Index::Verdict::Reject)
        continue;
      if (noRepeats && run &&
          Integer(run->at("cycle"), maxRevision) == plan.cycle)
        seen.push_back(static_cast<uint32_t>(i));
      else {
        plan.indices.push_back(static_cast<uint32_t>(i));
        // Priority nodes try the first eligible entry in authored order.
        // A lower entry cannot supersede its choice or consume a random draw.
        if (ordered)
          break;
      }
    }
    // Try every currently eligible, unplayed quest before recycling the
    // eligible ones. Entries excluded by their prerequisites or cooldown never
    // consume a draw, mark a quest played or start a new cycle on their own.
    if (plan.indices.empty() && !seen.empty()) {
      if (ordered)
        seen.resize(1);
      ++plan.cycle;
      plan.indices = std::move(seen);
    }
    if (plan.indices.empty()) {
      plan.check = { Index::Verdict::Reject, "No eligible story quest" };
      return plan;
    }
    plan.saved = history;
    plan.check = { Index::Verdict::Pass, {} };
  } catch (const std::exception& e) {
    plan.indices.clear();
    plan.check = { Index::Verdict::Unsupported, e.what() };
  }
  return plan;
}

StoryQuestSchedule::Index::QuestChoice StoryQuestSchedule::Probe() const
{
  if (check.verdict != Index::Verdict::Pass)
    return { check, {} };
  if (indices.size() == 1)
    return { check, indices.front() };
  return {
    { Index::Verdict::Unsupported, "Story quest requires a random draw" }, {}
  };
}

StoryQuestSchedule::Proposal StoryQuestSchedule::Prepare() const
{
  Require(check.verdict == Index::Verdict::Pass && !indices.empty(),
          "No eligible story quest to prepare");
  Proposal choice;
  choice.expected = saved;
  choice.next = saved;
  auto state = ReadWords(saved.at("random"));
  uint64_t offset = 0;
  const uint64_t count = indices.size();
  if (count > 1) {
    const uint64_t threshold = (uint64_t{ 0 } - count) % count;
    uint64_t word;
    do {
      word = Draw(state);
    } while (word < threshold);
    offset = word % count;
  }
  choice.index = indices.at(static_cast<size_t>(offset));
  choice.next["revision"] = Integer(saved.at("revision"), maxRevision) + 1;
  choice.next["gameHours"] = hour;
  choice.next["random"] = Words(state);
  auto& node = choice.next["nodes"][nodeKey];
  node["cycle"] = cycle;
  node["runs"][keys.at(choice.index)] = { { "hour", hour },
                                          { "cycle", cycle } };
  return choice;
}

bool StoryQuestSchedule::Proposal::Stage(Json& current) const
{
  if (next.is_null() || current != expected)
    return false;
  current = next;
  return true;
}

void StoryQuestSchedule::ValidateSaved(const Json& history,
                                       const std::string& owner,
                                       double gameHours)
{
  Validate(history, owner, gameHours);
}

StoryQuestSchedule::Proposal StoryQuestSchedule::PrepareOrdered(
  const Json& history, const std::string& owner, const Index::Node& node,
  uint32_t index, double gameHours, const FormKey& formKey)
{
  Validate(history, owner, gameHours);
  Require(Integer(history.at("revision"), maxRevision) < maxRevision,
          "Story schedule revision exhausted");
  Require(node.kind == Index::Kind::Quest && !(node.flags & ~2u) &&
            !node.maxConcurrent && !node.questsToRun.value_or(0) &&
            !node.unknownFields && index < node.quests.size(),
          "Unsupported ordered Story Manager node");
  const auto& e = node.quests.at(index);
  Require(e.liveQuest && !e.flags.value_or(0) && !e.resetHours.value_or(0),
          "Unsupported ordered Story Manager entry");
  StoryQuestSchedule plan;
  plan.saved = history;
  plan.hour = gameHours;
  plan.nodeKey = formKey(node.id);
  plan.keys.resize(index + 1);
  plan.keys[index] = formKey(e.questId);
  Require(ValidKey(plan.nodeKey) && ValidKey(plan.keys[index]) &&
            plan.nodeKey != plan.keys[index],
          "Invalid story form identity");
  if (auto old = history.at("nodes").find(plan.nodeKey);
      old != history.at("nodes").end())
    plan.cycle = old->at("cycle").get<uint64_t>();
  plan.indices.push_back(index);
  plan.check = { Index::Verdict::Pass, {} };
  return plan.Prepare();
}
