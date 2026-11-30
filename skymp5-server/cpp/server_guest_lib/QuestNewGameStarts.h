#pragma once
#include "papyrus-vm/PexScript.h"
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
  const std::vector<uint32_t>& WithStartupStage() const { return staged; }
  const std::vector<PexScript::Lazy>& Scripts() const { return scripts; }
  const std::map<std::string, std::string>& Skipped() const { return skipped; }

private:
  QuestNewGameStarts() = default;
  std::vector<std::string> started;
  std::vector<uint32_t> staged;
  std::vector<PexScript::Lazy> scripts;
  std::map<std::string, std::string> skipped;
};
