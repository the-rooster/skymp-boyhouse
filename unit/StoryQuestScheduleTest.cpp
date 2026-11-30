#include "StoryQuestSchedule.h"
#include <catch2/catch_all.hpp>
#include <limits>
#include <set>

namespace {
using Schedule = StoryQuestSchedule;
using Index = Schedule::Index;
using Verdict = Index::Verdict;

const std::string owner = "campaign-a";
std::string Key(uint32_t id)
{
  return std::to_string(id) + ":Skyrim.esm";
}
Index::Node RandomNode()
{
  Index::Node n;
  n.id = 22;
  n.kind = Index::Kind::Quest;
  n.flags = 0x10001;
  n.quests = { { 105, {}, {}, true },
               { 106, {}, {}, true },
               { 107, {}, {}, true } };
  return n;
}

Schedule Inspect(const Schedule::Json& history, const Index::Node& node,
                 double hour = 0,
                 std::vector<Verdict> votes = { Verdict::Pass, Verdict::Pass,
                                                Verdict::Pass })
{
  return Schedule::Inspect(
    history, owner, node, hour, Key, [&](const Index::Node&, uint32_t i) {
      return Index::Check{ votes.at(i), "quest eligibility" };
    });
}
}

TEST_CASE("Random Story Manager exhausts eligible quests before recycling",
          "[StoryQuestSchedule]")
{
  const auto n = RandomNode();
  auto journal = Schedule::Fresh(owner, UINT64_MAX);
  auto initial = journal;
  std::set<uint32_t> chosen;
  for (unsigned i = 0; i < 3; ++i) {
    // Reload from serialized save state for every encounter.
    const auto saved = Schedule::Json::parse(journal.dump());
    const auto plan = Inspect(saved, n);
    REQUIRE(plan.EligibleIndices().size() == 3 - i);
    REQUIRE(plan.Probe().check.verdict ==
            (i == 2 ? Verdict::Pass : Verdict::Unsupported));
    auto attempt = plan.Prepare();
    REQUIRE(chosen.insert(attempt.EntryIndex()).second);
    // A failed startup discards the provisional RNG advance and history.
    REQUIRE(journal == saved);
    auto retry = Inspect(journal, n).Prepare();
    REQUIRE(retry.EntryIndex() == attempt.EntryIndex());
    auto staged = saved;
    REQUIRE(retry.Stage(staged));
    REQUIRE(attempt.Stage(journal));
    REQUIRE(journal == staged);
    REQUIRE_FALSE(attempt.Stage(journal));
  }
  REQUIRE(chosen.size() == 3);
  REQUIRE(journal.at("revision") == 3);
  const auto& stored = journal.at("nodes").at(Key(n.id));
  REQUIRE(stored.at("runs").size() == 3);
  REQUIRE(stored.at("cycle") == 0);
  auto reset = Inspect(journal, n, 1);
  REQUIRE(reset.EligibleIndices().size() == 3);
  auto next = reset.Prepare();
  REQUIRE(next.Stage(journal));
  REQUIRE(journal.at("nodes").at(Key(n.id)).at("cycle") == 1);
  REQUIRE(Inspect(journal, n, 1).EligibleIndices().size() == 2);
  REQUIRE(initial.at("nodes").empty());
}

TEST_CASE("An original Bannered Mare reset interval is measured in game hours",
          "[StoryQuestSchedule]")
{
  auto n = RandomNode();
  n.quests[0].resetHours = 576.f; // SMQN 0x18955 raw RNAM = 24 game hours.
  auto saved = Schedule::Fresh(owner, 0x123456789abcdef0ull);
  const std::vector<Verdict> onlyFirst{ Verdict::Pass, Verdict::Reject,
                                        Verdict::Reject };
  const auto initial = Inspect(saved, n, 100, onlyFirst);
  REQUIRE(initial.Probe().entryIndex == 0);
  auto choice = initial.Prepare();
  auto other = Schedule::Fresh("campaign-b", 0x123456789abcdef0ull);
  REQUIRE_FALSE(choice.Stage(other));
  REQUIRE(choice.Stage(saved));
  REQUIRE(saved.at("random") == other.at("random")); // no draw for one option
  auto cooldown = Inspect(saved, n, 123.9999, onlyFirst);
  REQUIRE(cooldown.Probe().check.verdict == Verdict::Reject);
  REQUIRE_THROWS(cooldown.Prepare());
  REQUIRE(Inspect(saved, n, 124, onlyFirst).Probe().entryIndex == 0);
  REQUIRE(
    Inspect(saved, n, 123, { Verdict::Pass, Verdict::Pass, Verdict::Reject })
      .Probe()
      .entryIndex == 1);
  REQUIRE(Inspect(saved, n, 99).Probe().check.verdict == Verdict::Unsupported);
  // Selection is tied to a particular complete observed history.
  auto beforeChange = Inspect(saved, n, 124, onlyFirst).Prepare();
  saved["nodes"][Key(n.id)]["runs"][Key(105)]["hour"] = 99;
  REQUIRE_FALSE(beforeChange.Stage(saved));
}

TEST_CASE("Unsafe or ambiguous Story Manager metadata cannot grant a choice",
          "[StoryQuestSchedule]")
{
  auto journal = Schedule::Fresh(owner, 0);
  auto n = RandomNode();
  auto blocked = [&](const auto& state, const auto& node) {
    auto plan = Inspect(state, node);
    REQUIRE(plan.Probe().check.verdict == Verdict::Unsupported);
    REQUIRE(plan.EligibleIndices().empty());
    REQUIRE_THROWS(plan.Prepare());
  };
  blocked(nullptr, n); // legacy save with unknown history
  blocked(Schedule::Fresh("campaign-b", 0), n);
  auto malformed = journal;
  malformed["random"] = { 0, -1 };
  blocked(malformed, n);
  malformed = journal;
  malformed["revision"] = 1; // a non-empty revision cannot lose every run
  blocked(malformed, n);
  malformed = journal;
  malformed["gameHours"] = 5;
  blocked(malformed, n);
  malformed = journal;
  malformed["revision"] = 9007199254740991ull;
  blocked(malformed, n);
  auto unknown = Inspect(
    journal, n, 0, { Verdict::Pass, Verdict::Unsupported, Verdict::Reject });
  REQUIRE(unknown.Probe().check.detail == "quest eligibility");
  REQUIRE_THROWS(unknown.Prepare());
  for (auto flags : { 0u, 0x20001u, 0x40001u, 0x80001u }) {
    auto bad = n;
    bad.flags = flags;
    blocked(journal, bad);
  }
  auto bad = n;
  bad.maxConcurrent = 1;
  blocked(journal, bad);
  bad = n;
  bad.quests[1].flags = 2;
  blocked(journal, bad);
  bad = n;
  bad.quests[1].questId = bad.quests.front().questId;
  blocked(journal, bad);
  bad = n;
  bad.quests[0].resetHours = -1.f;
  blocked(journal, bad);
  bad.quests[0].resetHours = std::numeric_limits<float>::quiet_NaN();
  blocked(journal, bad);
  REQUIRE(journal == Schedule::Fresh(owner, 0));
}

TEST_CASE("Random quest draws are per campaign and only successful startups "
          "advance them",
          "[StoryQuestSchedule]")
{
  auto n = RandomNode();
  n.flags = 1; // Random, with no nonrepeat restriction.
  std::set<uint32_t> firstDraws;
  for (uint64_t seed = 0; seed < 16; ++seed) {
    auto history = Schedule::Fresh(owner, seed);
    const auto initial = history;
    auto other = Schedule::Fresh("other-owner", seed);
    auto plan = Inspect(history, n, 2);
    REQUIRE(plan.EligibleIndices().size() == 3);
    const auto submitted = plan.Prepare();
    firstDraws.insert(submitted.EntryIndex());
    REQUIRE(submitted.EntryIndex() == plan.Prepare().EntryIndex());
    REQUIRE(history == initial);
    REQUIRE_FALSE(submitted.Stage(other));
    REQUIRE(submitted.Stage(history));
    REQUIRE(other == Schedule::Fresh("other-owner", seed));
    REQUIRE(history.at("random") != initial.at("random"));
    REQUIRE(Inspect(history, n, 3).EligibleIndices().size() == 3);
  }
  REQUIRE(firstDraws == std::set<uint32_t>{ 0, 1, 2 });
}

TEST_CASE("Priority story entries keep their order through cooldown and cycle resets",
          "[StoryQuestSchedule]")
{
  auto node = RandomNode();
  node.flags = 0;
  node.quests[0].resetHours = 576; // 24 game hours in an original SMQN
  auto history = Schedule::Fresh(owner, 123);
  const auto random = history.at("random");
  const auto first = Inspect(history, node, 100,
    { Verdict::Pass, Verdict::Unsupported, Verdict::Pass }).Prepare();
  REQUIRE(first.EntryIndex() == 0);
  REQUIRE(first.Stage(history));
  REQUIRE(Inspect(history, node, 123).Prepare().EntryIndex() == 1);
  REQUIRE(Inspect(history, node, 124).Prepare().EntryIndex() == 0);
  REQUIRE(history.at("random") == random);

  node.flags = 1u << 16;
  node.quests[0].resetHours.reset();
  history = Schedule::Fresh(owner, 123);
  for (uint32_t expected : { 0, 1, 2, 0 }) {
    auto proposal = Inspect(history, node, 0).Prepare();
    REQUIRE(proposal.EntryIndex() == expected);
    REQUIRE(proposal.Stage(history));
    REQUIRE(history.at("random") == random);
  }
  REQUIRE(history.at("nodes").at(Key(node.id)).at("cycle") == 1);
}

TEST_CASE(
  "Server story hours preserve the captured 24-hour boundary on recovery",
  "[StoryQuestSchedule][StoryClock]")
{
  const uint64_t anchor = 1800000000000, day = 24 * 3600000;
  auto node = RandomNode();
  node.quests.resize(1);
  node.quests[0].resetHours = 576; // Bannered Mare authored 24 game hours
  auto schedule = Schedule::Fresh(owner, 7);
  REQUIRE(Inspect(schedule, node, 100).Prepare().Stage(schedule));
  Schedule::Json story = { { "schedule", schedule },
                           { "clockUtcMs", anchor } };
  const auto restored = Schedule::Json::parse(story.dump());
  const auto due = [&](uint64_t observed) {
    return Inspect(restored.at("schedule"), node,
                   Schedule::GameHoursAt(restored, observed))
      .Probe()
      .check.verdict;
  };
  REQUIRE(Schedule::GameHoursAt(restored, anchor - day) == 100);
  REQUIRE(due(anchor - day) == Verdict::Reject);
  REQUIRE(due(anchor + day - 1) == Verdict::Reject);
  REQUIRE(due(anchor + day) == Verdict::Pass);
  REQUIRE(Schedule::GameHoursAt(restored, anchor + 3 * day) == 172);
  REQUIRE(story == restored);
  story.erase("clockUtcMs");
  REQUIRE_THROWS(Schedule::GameHoursAt(story, anchor));
  for (auto invalid : { Schedule::Json(-1), Schedule::Json(1.25),
                        Schedule::Json(9007199254740992ull) }) {
    story["clockUtcMs"] = invalid;
    REQUIRE_THROWS(Schedule::GameHoursAt(story, anchor));
  }
  story["clockUtcMs"] = anchor;
  story["schedule"]["gameHours"] = 1e30;
  REQUIRE_THROWS(Schedule::GameHoursAt(story, anchor + day - 1));
}
