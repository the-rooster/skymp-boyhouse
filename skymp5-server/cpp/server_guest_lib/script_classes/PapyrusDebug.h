#pragma once
#include "IPapyrusClass.h"

namespace spdlog {
class logger;
}

class PapyrusDebug final : public IPapyrusClass<PapyrusDebug>
{
public:
  const char* GetName() override { return "Debug"; }

  VarValue Notification(VarValue self,
                        const std ::vector<VarValue>& arguments);
  VarValue MessageBox(VarValue self, const std ::vector<VarValue>& arguments);

  VarValue SendAnimationEvent(VarValue self,
                              const std::vector<VarValue>& arguments);

  VarValue Trace(VarValue self, const std::vector<VarValue>& arguments);

  static void RegisterCampaignUserLogs(VirtualMachine& vm, uint32_t owner,
                                       std::shared_ptr<spdlog::logger> logger);

  void Register(VirtualMachine& vm,
                std::shared_ptr<IPapyrusCompatibilityPolicy> policy) override;
};
