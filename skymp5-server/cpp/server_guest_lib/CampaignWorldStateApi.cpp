#include "CampaignWorldStateApi.h"
#include "CampaignMarkerRead.h"
#include "CampaignReferenceBinding.h"
#include "MpActor.h"
#include "QuestJournal.h"
#include "WorldState.h"

void CampaignWorldStateApi::Register(VirtualMachine& vm, MpActor& actor,
                                     FormId formId)
{
  vm.RegisterFunction(
    "ObjectReference", "IsDisabled", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (!args.empty())
        throw std::invalid_argument("IsDisabled takes no arguments");
      return VarValue(CampaignMarkerRead::ReadDisabled(actor, formId(self)));
    });
  vm.RegisterFunction(
    "ObjectReference", "SetNoFavorAllowed", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 1 || args.front().GetType() != VarValue::kType_Bool)
        throw std::invalid_argument("SetNoFavorAllowed requires one boolean");
      auto& target = CampaignReferenceBinding::Resolve(actor, formId(self));
      QuestJournal::SetNoFavorAllowed(actor, target, static_cast<bool>(args.front()));
      return VarValue::None();
    });
  vm.RegisterFunction(
    "ObjectReference", "BlockActivation", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 1 || args.front().GetType() != VarValue::kType_Bool)
        throw std::invalid_argument("BlockActivation requires one boolean");
      auto& target = CampaignReferenceBinding::Resolve(actor, formId(self));
      QuestJournal::BlockActivation(actor, target, static_cast<bool>(args.front()));
      return VarValue::None();
    });
  vm.RegisterFunction(
    "ObjectReference", "IsActivationBlocked", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (!args.empty())
        throw std::invalid_argument("IsActivationBlocked takes no arguments");
      auto& target = CampaignReferenceBinding::Resolve(actor, formId(self));
      return VarValue(QuestJournal::ReadReference(actor, target).campaignActivationBlocked);
    });
  vm.RegisterFunction(
    "ObjectReference", "IsFurnitureInUse", FunctionType::Method,
    [&, formId](VarValue self, std::vector<VarValue> args) {
      if (args.size() != 1 || args.front().GetType() != VarValue::kType_Bool)
        throw std::invalid_argument("IsFurnitureInUse requires one ignore-reserved boolean");
      auto& target = CampaignReferenceBinding::Resolve(actor, formId(self));
      return VarValue(QuestJournal::IsFurnitureInUse(actor, target, static_cast<bool>(args.front())));
    });
  for (const auto& [name, disabled] :
       { std::pair{ "Enable", false }, std::pair{ "Disable", true },
         std::pair{ "EnableNoWait", false },
         std::pair{ "DisableNoWait", true } }) {
    vm.RegisterFunction(
      "ObjectReference", name, FunctionType::Method,
      [&, formId, disabled](VarValue self, std::vector<VarValue> args) {
        if (args.size() != 1 || args[0].GetType() != VarValue::kType_Bool)
          throw std::invalid_argument(
            "Visibility change requires one fade boolean");
        if (static_cast<bool>(args[0]))
          throw std::runtime_error(
            "Campaign visibility fade requires durable engine effects");
        const auto original = formId(self);
        auto& reference = CampaignReferenceBinding::Resolve(actor, original);
        QuestJournal::SetReferenceDisabled(actor, reference, disabled);
        return VarValue::None();
      });
  }
}
