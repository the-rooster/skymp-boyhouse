#pragma once
#include <filesystem>
#include <map>
#include <optional>
#include <string>
#include <vector>

class WorldState;

// Prepared once from owned SEQ bytes and winning records before new profiles
// are accepted. Only this content check can construct the initial quest set.
class QuestNewGameStarts
{
public:
  static QuestNewGameStarts Prepare(
    WorldState& world, const std::vector<std::filesystem::path>& plugins,
    const std::filesystem::path& dataDir,
    const std::vector<std::string>& archives,
    std::optional<std::vector<std::string>> requested);
  const std::vector<std::string>& Started() const { return started; }
  const std::map<std::string, std::string>& Skipped() const { return skipped; }

private:
  QuestNewGameStarts() = default;
  std::vector<std::string> started;
  std::map<std::string, std::string> skipped;
};
