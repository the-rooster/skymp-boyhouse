#include "PapyrusDebug.h"

#include "MpActor.h"
#include "SpSnippetFunctionGen.h"
#include "script_objects/MpFormGameObject.h"
#include <algorithm>
#include <set>
#include <spdlog/sinks/sink.h>
#include <string_view>

VarValue PapyrusDebug::Notification(VarValue self,
                                    const std::vector<VarValue>& arguments)
{
  return ExecuteSpSnippetAndGetPromise(GetName(), "Notification",
                                       compatibilityPolicy, self, arguments);
}

VarValue PapyrusDebug::MessageBox(VarValue self,
                                  const std::vector<VarValue>& arguments)
{
  return ExecuteSpSnippetAndGetPromise(GetName(), "MessageBox",
                                       compatibilityPolicy, self, arguments);
}

VarValue PapyrusDebug::SendAnimationEvent(
  VarValue, const std::vector<VarValue>& arguments)
{
  auto targetActor = GetFormPtr<MpActor>(arguments[0]);
  if (targetActor) {
    auto funcName = "SendAnimationEvent";
    auto s = SpSnippetFunctionGen::SerializeArguments(
      arguments, targetActor->GetParent(), targetActor);
    SpSnippet(GetName(), funcName, s)
      .Execute(targetActor, SpSnippetMode::kNoReturnResult);
  }
  return VarValue::None();
}

VarValue PapyrusDebug::Trace(VarValue, const std::vector<VarValue>& arguments)
{
  const char* asTextToPrint = static_cast<const char*>(arguments[0]);
  int aiSeverity = static_cast<int>(arguments[1]);

  std::ignore = aiSeverity;

  spdlog::info("{}", asTextToPrint);

  return VarValue::None();
}

void PapyrusDebug::Register(
  VirtualMachine& vm, std::shared_ptr<IPapyrusCompatibilityPolicy> policy)
{
  compatibilityPolicy = policy;

  AddStatic(vm, "Notification", &PapyrusDebug::Notification);
  AddStatic(vm, "MessageBox", &PapyrusDebug::MessageBox);
  AddStatic(vm, "SendAnimationEvent", &PapyrusDebug::SendAnimationEvent);
  AddStatic(vm, "Trace", &PapyrusDebug::Trace);
}


namespace {
// Each isolated VM gets its own open handles and total output budget. Names
// label records in the configured server sink; scripts never choose a path.
struct CampaignUserLogs
{
  uint32_t owner;
  std::shared_ptr<spdlog::logger> logger;
  std::set<std::string> open;
  size_t records = 0, bytes = 0;

  bool Available(spdlog::level::level_enum level) const
  {
    return logger && logger->should_log(level) &&
      std::any_of(logger->sinks().begin(), logger->sinks().end(),
                  [level](const auto& sink) {
                    return sink && sink->should_log(level);
                  });
  }

  static std::string_view String(const VarValue& arg)
  {
    if (arg.promise || arg.GetType() != VarValue::kType_String)
      throw std::invalid_argument("Expected a Papyrus diagnostic string");
    const char* value = static_cast<const char*>(arg);
    return value ? value : "";
  }

  static std::string Name(const VarValue& arg)
  {
    const auto name = String(arg);
    if (name.empty() || name.size() > 128)
      return {};
    std::string key(name);
    for (char& c : key) {
      if (static_cast<unsigned char>(c) < 32 || c == 127)
        return {};
      if (c >= 'A' && c <= 'Z')
        c += 'a' - 'A';
    }
    return key;
  }
};
}

void PapyrusDebug::RegisterCampaignUserLogs(
  VirtualMachine& vm, uint32_t owner, std::shared_ptr<spdlog::logger> logger)
{
  auto state = std::make_shared<CampaignUserLogs>(
    CampaignUserLogs{ owner, std::move(logger), {} });
  vm.RegisterFunction(
    "Debug", "OpenUserLog", FunctionType::GlobalFunction,
    [state](VarValue, std::vector<VarValue> args) {
      if (args.size() != 1)
        throw std::invalid_argument("OpenUserLog takes a log name");
      const auto key = state->Name(args[0]);
      return VarValue(!key.empty() && state->open.size() < 16 &&
                      state->Available(spdlog::level::err) &&
                      state->open.insert(key).second);
    });
  vm.RegisterFunction(
    "Debug", "CloseUserLog", FunctionType::GlobalFunction,
    [state](VarValue, std::vector<VarValue> args) {
      if (args.size() != 1)
        throw std::invalid_argument("CloseUserLog takes a log name");
      state->open.erase(state->Name(args[0]));
      return VarValue::None();
    });
  vm.RegisterFunction(
    "Debug", "TraceUser", FunctionType::GlobalFunction,
    [state](VarValue, std::vector<VarValue> args) {
      if (args.size() < 2 || args.size() > 3 ||
          (args.size() == 3 &&
           (args[2].promise || args[2].GetType() != VarValue::kType_Integer)))
        throw std::invalid_argument("TraceUser takes a name, text and severity");
      const auto key = state->Name(args[0]);
      const auto text = state->String(args[1]);
      const int severity = args.size() == 3 ? static_cast<int>(args[2]) : 0;
      const auto level = severity == 0 ? spdlog::level::info
        : severity == 1 ? spdlog::level::warn : spdlog::level::err;
      if (severity < 0 || severity > 2 || !state->open.count(key) ||
          state->records >= 128 || text.size() > 65536 - state->bytes ||
          !state->Available(level))
        return VarValue(false);
      std::string line(text);
      for (char& c : line)
        if (static_cast<unsigned char>(c) < 32 || c == 127)
          c = ' ';
      const auto output = fmt::format("[campaign {}] [{}] {}", state->owner,
                                      key, line);
      const spdlog::details::log_msg record(state->logger->name(), level,
                                            output);
      ++state->records;
      state->bytes += text.size();
      // logger::log reports sink exceptions to an error handler and returns
      // void. Papyrus needs a receipt when at least one sink accepted the line.
      bool written = false;
      for (const auto& sink : state->logger->sinks()) {
        if (sink && sink->should_log(level)) {
          try {
            sink->log(record);
            written = true;
          } catch (const std::exception&) {
            // Another configured sink may still be writable.
          }
        }
      }
      return VarValue(written);
    });
}
