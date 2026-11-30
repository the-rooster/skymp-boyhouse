#pragma once
#include "papyrus-vm/VirtualMachine.h"
#include <filesystem>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

class WorldState;

struct QuestBirthStage
{
  uint32_t quest = 0;
  std::optional<uint16_t> index;
  std::map<uint32_t, uint32_t> aliases;
  std::set<std::string> roots;
};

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
  const std::vector<QuestBirthStage>& WithStartupStage() const
  {
    return staged;
  }
  const std::vector<PexScript::Lazy>& Scripts() const { return scripts; }
  auto ScriptIndex() const { return scriptIndex; }
  const std::map<std::string, std::string>& Skipped() const { return skipped; }

private:
  QuestNewGameStarts() = default;
  std::vector<std::string> started;
  std::vector<QuestBirthStage> staged;
  std::vector<PexScript::Lazy> scripts;
  std::shared_ptr<const VirtualMachine::ScriptIndex> scriptIndex;
  std::map<std::string, std::string> skipped;
};
