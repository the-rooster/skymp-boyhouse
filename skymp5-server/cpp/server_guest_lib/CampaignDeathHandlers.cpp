#include "CampaignDeathHandlers.h"
#include "CampaignReferenceScripts.h"
#include "MpActor.h"
#include "QuestJournal.h"
#include "WorldState.h"
#include "papyrus-vm/VirtualMachine.h"
#include <algorithm>

namespace {
std::string Lower(std::string value)
{
  for (auto& c : value)
    if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
  return value;
}

std::string Symbol(const VarValue& value)
{
  if (value.GetType() != VarValue::kType_Identifier &&
      value.GetType() != VarValue::kType_String)
    throw std::runtime_error("Expected an authored death handler member");
  return Lower(static_cast<const char*>(value));
}

const espm::QuestScript& Binding(const std::vector<espm::QuestScript>& scripts,
                                const std::string& name)
{
  const espm::QuestScript* result = nullptr;
  for (const auto& script : scripts) {
    if ((script.status & 2) || Lower(script.name) != Lower(name)) continue;
    if (result) throw std::runtime_error("Ambiguous original death script binding");
    result = &script;
  }
  if (!result) throw std::runtime_error("Missing original death script binding");
  return *result;
}

struct Property {
  uint32_t id;
  std::string type;
};
Property ReadProperty(VirtualMachine& vm, ActivePexInstance& instance,
                      const espm::QuestScript& binding, const std::string& symbol,
                      const std::function<uint32_t(uint32_t)>& mapId,
                      const std::function<uint32_t(const VarValue&)>& formId)
{
  const auto lazy = vm.GetPexByName(instance.GetSourcePexName());
  const auto pex = lazy.fn ? lazy.fn() : nullptr;
  if (!pex || pex->objectTable.size() != 1)
    throw std::runtime_error("Ambiguous death handler property metadata");
  const Object::PropInfo* declared = nullptr;
  for (const auto& def : pex->objectTable.front().properties) {
    if (!(def.flags & Object::PropInfo::kFlags_AutoVar) ||
        Lower(def.autoVarName) != symbol) continue;
    if (declared) throw std::runtime_error("Ambiguous death handler property");
    declared = &def;
  }
  if (!declared) throw std::runtime_error("Death handler requires an original auto property");
  uint32_t original = 0;
  for (const auto& prop : binding.properties) {
    if ((prop.status & 2) || Lower(prop.name) != Lower(declared->name)) continue;
    if (original || prop.value.type != 1 || !prop.value.formId ||
        prop.value.alias != 0xffff)
      throw std::runtime_error("Unsupported death handler property binding");
    original = mapId(prop.value.formId);
  }
  auto& value = instance.GetVariableValueByName(nullptr, declared->autoVarName);
  if (!original || formId(value) != original)
    throw std::runtime_error("The original death handler receiver changed");
  return {original, Lower(declared->type)};
}

using Stages = std::set<std::pair<uint32_t, uint16_t>>;
void InspectManager(MpActor& actor, VirtualMachine& vm, const Property& manager,
                    const std::string& function,
                    const std::function<uint32_t(const VarValue&)>& formId,
                    const std::shared_ptr<IGameObject>& object, Stages& stages)
{
  auto& world = *actor.GetParent();
  const auto record = world.GetEspm().GetBrowser().LookupById(manager.id);
  if (!record.rec || record.rec->IsDeleted() || record.rec->GetType() != "QUST" ||
      !QuestJournal::OriginallyStarted(actor, manager.id) ||
      QuestJournal::Get(actor, manager.id).at("running") != true)
    throw std::runtime_error("Death delegate requires its originally started manager quest");
  const auto metadata = espm::QuestScriptData::Read(record.rec, world.GetEspmCache());
  const auto& binding = Binding(metadata.scripts, manager.type);
  std::shared_ptr<ActivePexInstance> selected;
  for (const auto& root : vm.GetEventAttachments(object)) {
    if (Lower(root->GetSourcePexName()) != manager.type) continue;
    if (selected) throw std::runtime_error("Ambiguous death delegate");
    selected = root;
  }
  if (!selected || !selected->GetActiveStateName().empty())
    throw std::runtime_error("Death delegate requires its active original script");
  const auto body = selected->GetFunctionByName(function.c_str(), "");
  if (!body.valid || body.IsGlobal() || body.IsNative() || !body.params.empty() ||
      Lower(body.returnType) != "none")
    throw std::runtime_error("Death delegate requires an original zero-argument method");
  std::set<std::string> written;
  std::set<std::string> references;
  const auto mapId = [&](uint32_t raw) { return record.ToGlobalId(raw); };
  for (const auto& op : body.code.instructions) {
    if (op.op == FunctionCode::kOp_Nop ||
        (op.op >= FunctionCode::kOp_Jump && op.op <= FunctionCode::kOp_JumpF))
      continue;
    if (op.op >= FunctionCode::kOp_IAdd && op.op <= FunctionCode::kOp_CompareGTE &&
        !op.args.empty()) {
      written.insert(Symbol(op.args.front()));
      continue;
    }
    if (op.op == FunctionCode::kOp_CallMethod && op.args.size() == 5 &&
        op.args[3].GetType() == VarValue::kType_Integer && static_cast<int>(op.args[3]) == 1 &&
        op.args[4].GetType() == VarValue::kType_Integer) {
      const auto name = Symbol(op.args[0]);
      const auto key = Symbol(op.args[1]);
      const auto prop = ReadProperty(vm, *selected, binding, key, mapId, formId);
      const int stage = static_cast<int>(op.args[4]);
      if ((name != "getstagedone" && name != "setstage") ||
          prop.type != "quest" || stage < 0 || stage > UINT16_MAX)
        throw std::runtime_error("Unsupported death delegate quest call");
      references.insert(key);
      written.insert(Symbol(op.args[2]));
      if (name == "setstage") stages.emplace(prop.id, stage);
      continue;
    }
    if (op.op == FunctionCode::kOp_PropSet && op.args.size() == 3 &&
        Symbol(op.args[0]) == "value") {
      const auto key = Symbol(op.args[1]);
      const auto prop = ReadProperty(vm, *selected, binding, key, mapId, formId);
      if (prop.type != "globalvariable")
        throw std::runtime_error("Unsupported death delegate property setter");
      references.insert(key);
      continue;
    }
    throw std::runtime_error("Death delegate requires additional authored behavior");
  }
  for (const auto& name : references)
    if (written.contains(name))
      throw std::runtime_error("Death delegate rewrites an original receiver");
}
}

std::set<std::pair<uint32_t, uint16_t>> CampaignDeathHandlers::Inspect(
  MpActor& player, MpActor& target, uint32_t original, VirtualMachine& vm,
  const std::shared_ptr<IGameObject>& receiver,
  const std::function<uint32_t(const VarValue&)>& formId,
  const std::function<std::shared_ptr<IGameObject>(uint32_t)>& resolve)
{
  auto& world = *player.GetParent();
  const auto record = world.GetEspm().GetBrowser().LookupById(original);
  const auto scripts = CampaignReferenceScripts::Read(world, record, [&] {
    return target.GetTemplateChain();
  });
  Stages stages;
  for (const auto& root : vm.GetEventAttachments(receiver)) {
    for (const auto* event : {"OnDying", "OnItemAdded"}) {
      const auto before = vm.SelectEventHandler(root, event);
      if (before && (before->body.IsNative() || !before->body.code.instructions.empty()))
        throw std::runtime_error("Private death requires additional actor event ordering");
    }
    const auto handler = vm.SelectEventHandler(root, "OnDeath");
    if (!handler) continue;
    if (handler->body.IsNative())
      throw std::runtime_error("Unsupported native death event");
    const auto& ops = handler->body.code.instructions;
    if (ops.empty()) continue;
    if (handler->implementation != root || ops.size() != 1 ||
        ops.front().op != FunctionCode::kOp_CallMethod)
      throw std::runtime_error("Private death requires a direct original delegate");
    const auto& args = ops.front().args;
    if (args.size() != 4 || args[3].GetType() != VarValue::kType_Integer ||
        static_cast<int>(args[3]) != 0 || handler->body.params.size() != 1 ||
        Lower(handler->body.params.front().type) != "actor" ||
        !std::any_of(handler->body.locals.begin(), handler->body.locals.end(), [&](const auto& local) {
          return Lower(local.name) == Symbol(args[2]) && Lower(local.type) == "none";
        }))
      throw std::runtime_error("Private death requires a delegate independent of killer identity");
    const auto& binding = Binding(scripts, root->GetSourcePexName());
    const auto manager = ReadProperty(vm, *root, binding, Symbol(args[1]),
                                      [](uint32_t id) { return id; }, formId);
    InspectManager(player, vm, manager, Symbol(args[0]), formId, resolve(manager.id), stages);
  }
  return stages;
}
