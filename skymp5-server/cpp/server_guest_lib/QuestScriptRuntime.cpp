#include "QuestScriptRuntime.h"
#include "ActorDialogueConditions.h"
#include "CampaignCondition.h"
#include "CampaignDeathHandlers.h"
#include "EvaluateTemplate.h"
#include "CampaignFactionApi.h"
#include "CampaignInventoryApi.h"
#include "CampaignPlayerPackages.h"
#include "CampaignReferenceBinding.h"
#include "CampaignReferenceQueryApi.h"
#include "CampaignReferenceScripts.h"
#include "CampaignWorldStateApi.h"
#include "LocationalDataUtils.h"
#include "MpActor.h"
#include "QuestJobContent.h"
#include "QuestJobRunner.h"
#include "QuestJournal.h"
#include "CampaignDialogueHistory.h"
#include "QuestNewGameStarts.h"
#include "QuestVmState.h"
#include "StoryQuestSchedule.h"
#include "StorySceneQuestEnd.h"
#include "WorldState.h"
#include "libespm/CTDA.h"
#include "libespm/Convert.h"
#include "libespm/GroupHeader.h"
#include "libespm/NPC_.h"
#include "libespm/QuestAliasData.h"
#include "libespm/QuestLifecycleData.h"
#include "libespm/QuestStartSceneIndex.h"
#include "libespm/RecordFlags.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/SceneActionData.h"
#include "libespm/SharedDialogueResponse.h"
#include "libespm/StoryEventRouteIndex.h"
#include "libespm/Utils.h"
#include "papyrus-vm/Reader.h"
#include "script_classes/PapyrusDebug.h"
#include "script_classes/PapyrusQuest.h"
#include "script_compatibility_policies/HeuristicPolicy.h"
#include "script_objects/CampaignAliasObject.h"
#include "script_objects/CampaignFormObject.h"
#include "script_objects/CampaignQuestObject.h"
#include "script_objects/MpFormGameObject.h"
#include "script_storages/IScriptStorage.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>

namespace {
using Json = nlohmann::json;
std::string Lower(std::string value)
{
  for (auto& c : value)
    if (c >= 'A' && c <= 'Z')
      c += 'a' - 'A';
  return value;
}

class CampaignGlobalObject final : public EspmGameObject
{
public:
  CampaignGlobalObject(const espm::LookupResult& record, uint32_t owner)
    : EspmGameObject(record)
    , ownerId(owner)
  {
    if (!record.rec || record.rec->GetType() != "GLOB" || !owner)
      throw std::invalid_argument("Expected a campaign global");
    scripts.reserve(1);
    identity = "campaign:" + std::to_string(owner) +
      ":global:" + std::to_string(record.ToGlobalId(record.rec->GetId()));
  }
  uint32_t OwnerId() const { return ownerId; }
  const char* GetStringID() override { return identity.c_str(); }
  bool EqualsByValue(const IGameObject& value) const override
  {
    const auto* other = dynamic_cast<const CampaignGlobalObject*>(&value);
    return other && other->ownerId == ownerId &&
      other->record.rec == record.rec;
  }

protected:
  const std::vector<std::shared_ptr<ActivePexInstance>>&
  ListActivePexInstances() const override { return scripts; }
  void AddScript(std::shared_ptr<ActivePexInstance> script) noexcept override
  {
    scripts.push_back(std::move(script));
  }

private:
  std::vector<std::shared_ptr<ActivePexInstance>> scripts;
  uint32_t ownerId;
  std::string identity;
};

float GlobalDefault(const espm::LookupResult& record, WorldState& world)
{
  std::optional<float> value;
  espm::RecordHeaderAccess::IterateFields(
    record.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "FLTV", 4))
        return;
      if (value || size != sizeof(float))
        throw std::runtime_error("Malformed global value");
      float number;
      std::memcpy(&number, data, sizeof(number));
      if (!std::isfinite(number))
        throw std::runtime_error("Nonfinite global default");
      value = number;
    },
    world.GetEspmCache());
  if (!value)
    throw std::runtime_error("Missing global default");
  return *value;
}

bool Conditional(const PexScript& pex, uint32_t flags)
{
  std::optional<uint8_t> index;
  for (const auto& flag : pex.userFlagTable) {
    if (Lower(flag.name) != "conditional")
      continue;
    if (index || flag.idx >= 32)
      throw std::runtime_error("Invalid conditional user flag");
    index = flag.idx;
  }
  return index && (flags & (uint32_t(1) << *index));
}

// INFO ownership is inherited from its DIAL group. SCEN reuses PNAM for
// package actions, so only a QUST target is the scene's owning quest.
uint32_t RecordOwningQuest(espm::LookupResult record, WorldState& world)
{
  auto& browser = world.GetEspm().GetBrowser();
  const bool scene = record.rec->GetType() == "SCEN";
  std::optional<espm::LookupResult> parentTopic;
  if (!scene) {
    if (record.rec->GetType() != "INFO")
      throw std::invalid_argument("Expected scene or topic info");
    std::optional<uint32_t> topic;
    for (const auto* group : browser.GetParentGroupsEnsured(record.rec)) {
      uint32_t raw;
      if (group->GetParentDIAL(raw)) {
        if (topic)
          throw std::runtime_error("Ambiguous topic info parent");
        topic = record.ToGlobalId(raw);
      }
    }
    if (!topic || !*topic)
      throw std::runtime_error("Topic info has no parent topic");
    parentTopic.emplace(browser.LookupById(*topic));
    if (!parentTopic->rec || parentTopic->rec->IsDeleted() ||
        parentTopic->rec->GetType() != "DIAL")
      throw std::runtime_error("Invalid topic info parent");
  }
  const auto& source = parentTopic ? *parentTopic : record;
  std::optional<uint32_t> quest;
  espm::RecordHeaderAccess::IterateFields(
    source.rec,
    [&](const char* tag, uint32_t size, const char* bytes) {
      if (std::memcmp(tag, scene ? "PNAM" : "QNAM", 4))
        return;
      if (size != 4)
        throw std::runtime_error("Malformed owning quest field");
      uint32_t raw;
      std::memcpy(&raw, bytes, 4);
      if (!raw)
        return;
      const auto id = source.ToGlobalId(raw);
      const auto target = browser.LookupById(id);
      if (scene && target.rec && target.rec->GetType() == "PACK")
        return;
      if (!target.rec || target.rec->IsDeleted() ||
          target.rec->GetType() != "QUST")
        throw std::runtime_error("Invalid owning quest target");
      if (quest)
        throw std::runtime_error("Ambiguous owning quest target");
      quest = id;
    },
    world.GetEspmCache());
  return quest.value_or(0);
}

class Variables : public IVariablesHolder
{
public:
  using Resolve = std::function<std::shared_ptr<IGameObject>(uint32_t)>;
  using ResolveAlias =
    std::function<std::shared_ptr<IGameObject>(uint32_t, uint32_t)>;
  Variables(espm::QuestScript script_, espm::LookupResult record_, Json saved_,
            Resolve resolve_, ResolveAlias resolveAlias_, QuestVmState& heap_,
            bool globalPropertyIds_ = false)
    : script(std::move(script_))
    , record(record_)
    , saved(std::move(saved_))
    , resolve(std::move(resolve_))
    , resolveAlias(std::move(resolveAlias_))
    , heap(heap_)
    , globalPropertyIds(globalPropertyIds_)
  {
    if (!saved.is_object())
      throw std::runtime_error("Invalid saved script variables");
    if (!saved.empty()) {
      if (saved.at("schemaVersion") != 1 || !saved.at("values").is_object())
        throw std::runtime_error("Unsupported saved script schema");
      saved = saved.at("values").get<Json>();
    }
  }

  VarValue* GetVariableByName(const char* name, const PexScript& pex) override
  {
    const auto key = Lower(name);
    const auto qualified = Lower(pex.objectTable.at(0).NameIndex) + "/" + key;
    auto it = values.find(qualified);
    if (it != values.end())
      return &it->second;
    VarValue initial;
    bool found = false;
    if (key == "::state") {
      initial = VarValue(pex.objectTable.at(0).autoStateName);
      found = true;
    } else {
      for (const auto& object : pex.objectTable) {
        for (const auto& variable : object.variables) {
          if (Lower(variable.name) != key)
            continue;
          initial = Clone(variable.value);
          if (initial.GetType() == VarValue::kType_Object &&
              !static_cast<IGameObject*>(initial))
            initial =
              VarValue(ActivePexInstance::GetTypeByName(variable.typeName));
          found = true;
        }
      }
      for (const auto& property : script.properties) {
        if ("::" + Lower(property.name) + "_var" != key ||
            property.status == 3)
          continue;
        if (!saved.contains(qualified)) {
          try {
            initial = Convert(property.value);
          } catch (const std::exception& error) {
            throw std::runtime_error(script.name + "." + property.name + ": " +
                                     error.what());
          }
        }
        found = true;
      }
    }
    if (!found)
      return nullptr;
    if (saved.contains(qualified))
      initial = heap.Decode(saved.at(qualified));
    for (const auto& variable : pex.objectTable.at(0).variables)
      if (Lower(variable.name) == key)
        initial.objectType = variable.typeName;
    return &values.emplace(qualified, std::move(initial)).first->second;
  }

  Json Save() const
  {
    auto result = saved;
    for (const auto& [name, value] : values)
      result[name] = heap.Encode(value);
    return { { "schemaVersion", 1 }, { "values", result } };
  }

private:
  static VarValue Clone(const VarValue& value)
  {
    VarValue result = value;
    if (value.pArray) {
      result.pArray = std::make_shared<std::vector<VarValue>>();
      for (const auto& entry : *value.pArray)
        result.pArray->push_back(Clone(entry));
    }
    return result;
  }
  VarValue Convert(const espm::QuestScriptValue& value)
  {
    switch (value.type) {
      case 1:
        if (!value.formId)
          return VarValue::None();
        if (value.alias != 0xffff)
          return VarValue(
            resolveAlias(PropertyId(value.formId), value.alias).get());
        return VarValue(resolve(PropertyId(value.formId)).get());
      case 2:
        return VarValue(value.text);
      case 3:
        return VarValue(value.integer);
      case 4:
        return VarValue(double(value.real));
      case 5:
        return VarValue(value.boolean);
      default:
        if (value.type < 11 || value.type > 15)
          throw std::runtime_error("Unsupported VMAD value");
        VarValue array(value.type);
        array.pArray = std::make_shared<std::vector<VarValue>>();
        for (const auto& element : value.elements)
          array.pArray->push_back(Convert(element));
        return array;
    }
  }
  uint32_t PropertyId(uint32_t raw) const
  {
    return globalPropertyIds ? raw : record.ToGlobalId(raw);
  }
  espm::QuestScript script;
  espm::LookupResult record;
  Json saved;
  Resolve resolve;
  ResolveAlias resolveAlias;
  QuestVmState& heap;
  bool globalPropertyIds;
  std::map<std::string, VarValue> values;
};

// A registered birth alias may receive a normal load or activation even when
// its general adapter is disabled. Run the original handler in a VM with only
// Game.GetPlayer, scalar storage and detached objects. A handler that needs a
// write or another native must use its normal explicitly enrolled adapter.
class ReadOnlyAliasVariables : public Variables
{
public:
  using Variables::Variables;
  VarValue* GetVariableByName(const char* name, const PexScript& pex) override
  {
    auto* value = Variables::GetVariableByName(name, pex);
    if (value && !initial.count(value)) {
      if (value->promise || value->GetType() < VarValue::kType_String ||
          value->GetType() > VarValue::kType_Bool)
        throw std::runtime_error(
          "Passive alias handler requires scalar storage");
      initial.emplace(value, *value);
    }
    return value;
  }
  void CheckUnchanged() const
  {
    for (const auto& [value, before] : initial)
      if (value->promise || value->GetType() != before.GetType() ||
          !(*value == before))
        throw std::runtime_error(
          "Original alias handler requires a writable adapter");
  }

private:
  std::map<const VarValue*, VarValue> initial;
};

void RequireEmptyHitHandlers(VirtualMachine& vm,
                             const std::shared_ptr<IGameObject>& recipient)
{
  for (const auto& root : vm.GetEventAttachments(recipient)) {
    const auto handler = vm.SelectEventHandler(root, "OnHit");
    if (handler &&
        (handler->body.IsNative() || !handler->body.code.instructions.empty()))
      throw std::runtime_error(
        "Private hit has an original OnHit handler requiring execution");
  }
}

void ObserveBornAlias(MpActor& actor, uint32_t quest,
                      const espm::QuestAliasDefinition& def,
                      const espm::QuestScriptData::Alias& binding,
                      const char* event,
                      const std::vector<PexScript::Lazy>& scripts,
                      QuestVmState& source, VirtualMachine& runtime)
{
  auto& world = *actor.GetParent();
  const auto rec = world.GetEspm().GetBrowser().LookupById(quest);
  const auto owner = QuestJournal::Owner(actor).GetFormId();
  const auto key = FormDesc::FromFormId(quest, world.espmFiles).ToString() +
    "/alias:" + std::to_string(def.id) + "/";
  if (rec.ToGlobalId(binding.object.formId) != quest)
    throw std::runtime_error("Invalid original alias attachment");
  VirtualMachine observer(scripts);
  observer.SetStrictExecution(true);
  observer.RestoreExecutionBudget(runtime.GetExecutedInstructions());
  auto player = std::make_shared<CampaignFormObject>(
    world.GetEspm().GetBrowser().LookupById(0x14), owner, 0x14);
  observer.RegisterFunction("Game", "GetPlayer", FunctionType::GlobalFunction,
                            [player](VarValue, std::vector<VarValue> args) {
                              if (!args.empty())
                                throw std::runtime_error(
                                  "GetPlayer takes no arguments");
                              return VarValue(player.get());
                            });
  const auto receiver =
    std::make_shared<CampaignAliasObject>(owner, quest, def);
  QuestVmState heap(Json::object(), {}, {});
  std::vector<std::shared_ptr<ReadOnlyAliasVariables>> vars;
  std::vector<VirtualMachine::ScriptInfo> attachments;
  for (const auto& script : binding.scripts) {
    if (script.status & 2)
      continue;
    const auto pex = observer.GetPexByName(script.name);
    if (!pex.fn || !pex.fn())
      throw std::runtime_error("Missing original alias handler");
    auto holder = std::make_shared<ReadOnlyAliasVariables>(
      script, rec, source.GetScript(key + Lower(script.name)),
      Variables::Resolve{}, Variables::ResolveAlias{}, heap);
    vars.push_back(holder);
    attachments.push_back({ script.name, holder });
  }
  observer.AddObject(receiver, attachments);
  if (std::string_view(event) == "OnHit") {
    RequireEmptyHitHandlers(observer, receiver);
    runtime.RestoreExecutionBudget(observer.GetExecutedInstructions());
    return;
  }
  auto stack =
    std::shared_ptr<StackData>(new StackData{ StackIdHolder(observer) });
  std::vector<VarValue> args;
  if (std::string_view(event) == "OnActivate")
    args.emplace_back(player.get());
  observer.SendEventSynchronous(receiver, event, args, stack);
  for (auto& holder : vars)
    holder->CheckUnchanged();
  runtime.RestoreExecutionBudget(observer.GetExecutedInstructions());
}

struct LogEntry
{
  uint8_t flags = 0;
  std::vector<CampaignCondition> conditions;
};
std::vector<LogEntry> ReadLogs(const espm::LookupResult& record,
                               uint16_t stage, WorldState& world)
{
  bool selected = false;
  bool hasLog = false;
  bool canReadString = false;
  std::vector<LogEntry> logs;
  espm::RecordHeaderAccess::IterateFields(
    record.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (!std::memcmp(tag, "INDX", 4)) {
        if (size < 2)
          throw std::runtime_error("Malformed stage index");
        uint16_t id;
        std::memcpy(&id, data, sizeof(id));
        selected = id == stage;
        hasLog = canReadString = false;
      } else if (!std::memcmp(tag, "QOBJ", 4) || !std::memcmp(tag, "ANAM", 4))
        selected = false;
      else if (selected && !std::memcmp(tag, "QSDT", 4)) {
        if (size != 1 || (uint8_t(data[0]) & ~1))
          throw std::runtime_error("Unsupported quest log flags");
        logs.push_back({ uint8_t(data[0]), {} });
        hasLog = true;
        canReadString = false;
      } else if (selected && !std::memcmp(tag, "CTDA", 4)) {
        if (!hasLog || size != sizeof(espm::CTDA))
          throw std::runtime_error("Malformed quest log condition");
        espm::CTDA ctda;
        std::memcpy(&ctda, data, sizeof(ctda));
        logs.back().conditions.push_back(CampaignCondition::Compile(
          ctda, [&](uint32_t raw) { return record.ToGlobalId(raw); }));
        canReadString = true;
      } else if (selected &&
                 (!std::memcmp(tag, "CIS1", 4) ||
                  !std::memcmp(tag, "CIS2", 4))) {
        if (!hasLog || !canReadString || logs.back().conditions.empty() ||
            std::memcmp(tag, "CIS2", 4) || size < 2 || size > 65536 ||
            data[size - 1] != 0 || std::memchr(data, 0, size - 1))
          throw std::runtime_error("Invalid quest condition string");
        auto& condition = logs.back().conditions.back();
        condition.SetVariableName(std::string(data, size - 1));
        canReadString = false;
      } else {
        canReadString = false;
      }
    },
    world.GetEspmCache());
  for (const auto& log : logs)
    for (const auto& condition : log.conditions)
      condition.Validate();
  return logs;
}

}

namespace {
struct ReferenceEventContext
{
  MpActor* actor;
  uint32_t target;
  uint32_t source;
};

void RequireInteractionName(const std::string& name)
{
  if (name != "OnActivate" && name != "OnTriggerEnter" &&
      name != "OnTriggerLeave" && name != "OnTrigger" &&
      name != "SkympOnActivateClose")
    throw std::runtime_error("Unsupported event in campaign event dispatcher");
}

ReferenceEventContext ReadInteraction(MpActor* requestedActor,
                                      MpObjectReference& target,
                                      const std::string& name,
                                      MpObjectReference& source)
{
  RequireInteractionName(name);
  auto* world = target.GetParent();
  if (!world || target.IsDeleted() || source.GetParent() != world ||
      world->LookupFormByIdNoLoad(target.GetFormId()).get() != &target ||
      world->LookupFormByIdNoLoad(source.GetFormId()).get() != &source ||
      source.IsDeleted() || !target.SharesWorldInstance(source))
    throw std::runtime_error("Campaign interaction reference is unavailable");
  const auto [owner, original] = CampaignReferenceBinding::Context(target);
  auto* player = source.AsActor();
  const bool playerSource =
    player && (player->GetBaseId() == 7 || player->GetProfileId() >= 0);
  auto* actor = playerSource ? player : owner;
  if (!actor || (requestedActor && requestedActor != actor) ||
      actor->GetParent() != world || actor->IsDeleted() ||
      world->LookupFormByIdNoLoad(actor->GetFormId()).get() != actor ||
      !target.SharesWorldInstance(*actor) ||
      &QuestJournal::Owner(*actor) != owner)
    throw std::runtime_error("Interaction belongs to another campaign actor");
  if (playerSource)
    return { actor, original, 0x14 };
  const auto [sourceOwner, sourceOriginal] =
    CampaignReferenceBinding::Context(source);
  if (sourceOwner != owner)
    throw std::runtime_error("Interaction belongs to another campaign");
  return { actor, original, sourceOriginal };
}

// The original QUST and the campaign's saved runtime binding must name the
// same winning placement. Looking only at saved aliases avoids decoding every
// running quest for each attempted guest pickup.
uint32_t RequireGuestPickupQuest(MpActor& guest, uint32_t original,
                                 const QuestVmState& state)
{
  auto& world = *guest.GetParent();
  const auto item = FormDesc::FromFormId(original, world.espmFiles).ToString();
  const auto journal = QuestJournal::Snapshot(guest);
  const auto& quests = journal.at("quests");
  uint32_t matchingQuest = 0;
  for (const auto& [aliasKey, value] : state.AliasBindings().items()) {
    if (value != item)
      continue;
    const auto split = aliasKey.rfind("/alias:");
    if (split == std::string::npos)
      continue;
    const auto key = aliasKey.substr(0, split);
    if (!quests.contains(key) || quests.at(key).at("running") != true)
      continue;
    const auto id = FormDesc::FromString(key).ToFormId(world.espmFiles);
    const auto record = world.GetEspm().GetBrowser().LookupById(id);
    if (!record.rec || record.rec->IsDeleted() ||
        record.rec->GetType() != "QUST")
      throw std::runtime_error("Invalid running quest for guest pickup");
    for (const auto& alias :
         espm::QuestAliasData::Read(record.rec, world.GetEspmCache())
           .aliases) {
      const auto forced = alias.Unsigned("ALFR");
      constexpr uint32_t questObject = 0x4;
      if (alias.kind != espm::QuestAliasDefinition::Kind::Reference ||
          !(alias.flags & questObject) || !forced ||
          record.ToGlobalId(*forced) != original ||
          key + "/alias:" + std::to_string(alias.id) != aliasKey)
        continue;
      if (alias.flags != questObject || !alias.unknownFields.empty() ||
          !alias.conditions.empty() ||
          std::any_of(
            alias.fields.begin(), alias.fields.end(), [&](const auto& field) {
              const auto& tag = field.first;
              return tag != "ALFR" && tag != "FNAM" && tag != "ALID" &&
                !(tag == "VTCK" && alias.Unsigned(tag) == 0);
            }))
        throw std::runtime_error(
          "Unsupported guest quest object alias layout");
      if (matchingQuest)
        throw std::runtime_error("Ambiguous active quest object");
      QuestJournal::RequireAdapter(guest, id);
      matchingQuest = id;
    }
  }
  if (!matchingQuest)
    throw std::runtime_error("No running bound quest object for guest pickup");
  return matchingQuest;
}

std::vector<std::string> ReferenceTemplates(const MpObjectReference& reference)
{
  const auto* actor = reference.AsActor();
  const auto chain = actor ? actor->GetTemplateChain()
                           : reference.GetChangeForm().templateChain;
  if (chain.size() > 128)
    throw std::runtime_error("Campaign reference template limit exceeded");
  std::vector<std::string> result;
  result.reserve(chain.size());
  for (const auto& entry : chain)
    result.push_back(entry.ToString());
  return result;
}

QuestJobState::Interaction InteractionPayload(
  MpActor& actor, MpObjectReference& target, const std::string& name,
  MpObjectReference& source, const ReferenceEventContext& context)
{
  auto& world = *actor.GetParent();
  const auto physical = [&](const MpObjectReference& reference) {
    return world.espmFiles.empty()
      ? FormDesc(reference.GetFormId(), "").ToString()
      : FormDesc::FromFormId(reference.GetFormId(), world.espmFiles)
          .ToString();
  };
  return { name,
           FormDesc::FromFormId(context.target, world.espmFiles).ToString(),
           FormDesc::FromFormId(context.source, world.espmFiles).ToString(),
           physical(target),
           physical(source),
           ReferenceTemplates(target),
           ReferenceTemplates(source) };
}

ReferenceEventContext ReadReferenceEvent(MpObjectReference& target,
                                         const char* eventName,
                                         const VarValue* arguments,
                                         size_t count)
{
  if (!eventName)
    throw std::runtime_error("Unsupported event in campaign event dispatcher");
  RequireInteractionName(eventName);
  if (count != 1 || !arguments || arguments[0].promise)
    throw std::invalid_argument("Campaign interaction needs one reference");
  const auto* object = arguments[0].GetType() == VarValue::kType_Object
    ? dynamic_cast<MpFormGameObject*>(static_cast<IGameObject*>(arguments[0]))
    : nullptr;
  auto* native = object ? object->GetFormPtrNoLoad() : nullptr;
  auto* source = native ? native->AsObjectReference() : nullptr;
  if (!source)
    throw std::runtime_error("Campaign interaction source is unavailable");
  return ReadInteraction(nullptr, target, eventName, *source);
}

std::shared_ptr<PexScript> ReadCampaignPex(IScriptStorage& storage,
                                           const std::string& scriptName)
{
  const auto bytes = storage.GetScriptPex(scriptName.c_str());
  if (bytes.empty())
    throw std::runtime_error("Missing PEX: " + scriptName);
  const auto parsed =
    Reader(std::vector<std::vector<uint8_t>>{ bytes }).GetSourceStructures();
  if (parsed.size() != 1)
    throw std::runtime_error("Invalid PEX: " + scriptName);
  const auto& candidate = parsed.front();
  if (candidate->objectTable.size() != 1 ||
      Lower(candidate->objectTable.front().NameIndex) != Lower(scriptName))
    throw std::runtime_error("PEX script binding mismatch: " + scriptName);
  candidate->source = scriptName;
  return candidate;
}

std::vector<PexScript::Lazy> LoadCampaignScripts(WorldState& world)
{
  auto* storage = world.GetScriptStorage();
  if (!storage)
    throw std::runtime_error("Quest execution requires owned PEX storage");
  std::vector<PexScript::Lazy> scripts;
  for (const auto& name : storage->ListScripts(false)) {
    auto cached = std::make_shared<std::shared_ptr<PexScript>>();
    const std::string scriptName(name.begin(), name.end());
    scripts.push_back({ scriptName, [cached, storage, scriptName] {
                         if (!*cached) {
                           *cached = ReadCampaignPex(*storage, scriptName);
                         }
                         return *cached;
                       } });
  }
  return scripts;
}
}

namespace {
struct StartupBlocked
{
  std::string code, detail;
  uint32_t requiredReference = 0;
  Json Describe() const
  {
    Json result = { { "code", code }, { "detail", detail } };
    if (requiredReference)
      result["requiredReference"] = requiredReference;
    return result;
  }
};
struct StartupExercised
{
};

// An engine form can have no script instance for its native base class. A
// miss there is a shared capability only when the actual owned PEX declares
// the requested operation on the receiver type visible at this call site.
void DiagnoseUnboundMember(VirtualMachine& vm, IGameObject& receiver,
                           const char* receiverType, const char* member,
                           VirtualMachine::UnboundMember kind, size_t arity)
{
  using Kind = VirtualMachine::UnboundMember;
  const std::string actual = receiver.GetParentNativeScript();
  const auto declared = Lower(receiverType ? receiverType : "");
  const auto name = Lower(member);
  bool visible = declared.empty();
  std::set<std::string> visited;
  for (std::string cls = Lower(actual); !cls.empty();) {
    if (!visited.insert(cls).second || visited.size() > 128)
      throw std::runtime_error("Invalid startup diagnostic PEX inheritance");
    const auto source = vm.GetPexByName(cls);
    if (!source.fn)
      return;
    const auto pex = source.fn();
    if (!pex || pex->objectTable.size() != 1 ||
        Lower(pex->objectTable.front().NameIndex) != cls)
      throw std::runtime_error("Invalid startup diagnostic PEX class");
    const auto& def = pex->objectTable.front();
    visible |= cls == declared;
    if (visible && kind == Kind::Method) {
      for (const auto& state : def.states) {
        if (!state.name.empty())
          continue;
        for (const auto& candidate : state.functions) {
          if (Lower(candidate.name) != name)
            continue;
          if (!candidate.function.IsNative() ||
              candidate.function.IsGlobal() ||
              candidate.function.params.size() != arity)
            return;
          throw StartupBlocked{ "native." + cls + "." + name,
                                def.NameIndex + "." + candidate.name +
                                  " is declared native on receiver " +
                                  actual };
        }
      }
    } else if (visible) {
      for (const auto& property : def.properties) {
        if (Lower(property.name) != name)
          continue;
        const bool write = kind == Kind::PropertyWrite;
        const auto access = write ? Object::PropInfo::kFlags_Write
                                  : Object::PropInfo::kFlags_Read;
        if (!(property.flags & access))
          return;
        const auto operation = write ? "write" : "read";
        throw StartupBlocked{
          std::string("property.") + operation + "." + cls + "." + name,
          std::string(operation) + " " + def.NameIndex + "." + property.name +
            " lacks an engine-class property binding on receiver " + actual
        };
      }
    }
    cls = Lower(def.parentClassName);
  }
}

constexpr uint32_t kActorDialogueEvent = 0x41494441; // ENAM "ADIA"

uint32_t BindActorDialogue(MpActor& owner,
                           const QuestScriptRuntime::ActorDialogue& event,
                           bool live = false)
{
  auto& world = *owner.GetParent();
  auto& browser = world.GetEspm().GetBrowser();
  if (&owner == &event.actor1 || &owner == &event.actor2 ||
      &event.actor1 == &event.actor2 || (!live && owner.GetProfileId() >= 0) ||
      owner.IsDead() || owner.IsDisabled())
    throw std::invalid_argument(
      "Actor dialogue requires a fresh owner and two distinct NPCs");

  for (auto* npc : { &event.actor1, &event.actor2 }) {
    if (npc->GetParent() != &world ||
        world.LookupFormByIdNoLoad(npc->GetFormId()).get() != npc ||
        npc->GetWorldInstance() != owner.GetWorldInstance() ||
        npc->IsDeleted() ||
        npc->IsDisabled() || npc->IsDead() || npc->GetProfileId() >= 0 ||
        npc->IsCreatedAsPlayer() ||
        npc->GetDynamicFields().GetValueDump(QuestJournal::kProperty) != "null")
      throw std::invalid_argument(
        "Actor dialogue requires live NPCs in the owner's startup cell and phase");
    if (live) {
      if (CampaignReferenceBinding::Context(*npc).first != &owner)
        throw std::invalid_argument(
          "Story participant belongs to another campaign");
    }
    const auto base = browser.LookupById(npc->GetBaseId());
    if (!base.rec || base.rec->IsDeleted() || base.rec->GetType() != "NPC_")
      throw std::invalid_argument("Actor dialogue NPC has no live base");
  }

  const auto current = owner.GetCurrentCell();
  const auto& cell = current.cell;
  for (auto* npc : { &event.actor1, &event.actor2 }) {
    if (npc->GetCurrentCell().cell.rec != cell.rec)
      throw std::invalid_argument(
        "Actor dialogue participants require the same interior or exterior grid CELL");
  }
  const auto location = LocationalDataUtils::GetCurrentLocation(
    browser, owner.GetCellOrWorld().ToFormId(world.espmFiles), owner.GetPos(),
    world.GetEspmCache());
  if (!location.rec)
    throw std::invalid_argument(
      current.interior ? "Actor dialogue cell has no interior Location"
                       : "Actor dialogue exterior grid cell has no assigned Location");
  return location.ToGlobalId(location.rec->GetId());
}

using StoryIndex = espm::StoryEventRouteIndex;

StoryIndex::Check CheckStoryConditions(
  MpActor& owner, const QuestScriptRuntime::ActorDialogue& dialogue,
  uint32_t location, const espm::LookupResult& record,
  const std::vector<espm::QuestLifecycleData::Condition>& conditions)
{
  const auto result = EvaluateActorDialogueConditions(
    dialogue.actor1, dialogue.actor2, location, record, conditions, &owner);
  using State = ActorDialogueConditionResult::State;
  if (result.state == State::Passed)
    return { StoryIndex::Verdict::Pass, {} };
  const auto& files = dialogue.actor1.GetParent()->espmFiles;
  const auto key =
    FormDesc::FromFormId(record.ToGlobalId(record.rec->GetId()), files);
  return { result.state == State::Failed ? StoryIndex::Verdict::Reject
                                         : StoryIndex::Verdict::Unsupported,
           key.ToString() + ": " + result.detail };
}

StoryIndex::Check CheckStoryNode(
  MpActor& owner, const QuestScriptRuntime::ActorDialogue& dialogue,
  uint32_t location, const StoryIndex::Node& node)
{
  auto& browser = dialogue.actor1.GetParent()->GetEspm().GetBrowser();
  const auto record = browser.LookupById(node.id);
  if (!record.rec || record.rec->IsDeleted() ||
      record.fileIdx != node.fileIndex)
    throw std::logic_error("Story route no longer matches its record");
  return CheckStoryConditions(owner, dialogue, location, record,
                              node.conditions);
}

Json ActorDialogueEventJson(const QuestScriptRuntime::ActorDialogue& dialogue,
                            uint32_t location)
{
  return { { "type", "ADIA" },
           { "location", location },
           { "actor1", dialogue.actor1.GetFormId() },
           { "actor2", dialogue.actor2.GetFormId() } };
}

Json StorySelectionJson(const StoryIndex::Selection& selection)
{
  const char* outcome = "blocked";
  if (selection.verdict == StoryIndex::Verdict::Pass)
    outcome = "attempt";
  else if (selection.verdict == StoryIndex::Verdict::Reject)
    outcome = "none";
  return { { "outcome", outcome },
           { "nodeIds", selection.nodeIds },
           { "nodeId", selection.nodeId },
           { "questId", selection.questId },
           { "questIndex", selection.questIndex },
           { "detail", selection.detail } };
}

void CheckFreshStartupCampaign(MpActor& actor)
{
  auto* world = actor.GetParent();
  if (!world || actor.IsDeleted() ||
      world->LookupFormByIdNoLoad(actor.GetFormId()).get() != &actor ||
      actor.GetWorldInstance() !=
        "campaign:" + std::to_string(actor.GetFormId()) + ":startup" ||
      actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) !=
        "null" ||
      QuestJournal::HasActiveTransaction())
    throw std::invalid_argument(
      "Startup probe requires a fresh personal campaign");
}

enum class DialogueMember : uint32_t
{
  Actor1 = 0x3152,  // "R1" in ALFD
  Actor2 = 0x3252,  // "R2"
  Location = 0x314c // "L1"
};

bool IsAuthoredUniqueNpc(WorldState& world, uint32_t base)
{
  const auto record = world.GetEspm().GetBrowser().LookupById(base);
  if (!record.rec || record.rec->IsDeleted() || record.rec->GetType() != "NPC_")
    return false;
  const auto data =
    espm::Convert<espm::NPC_>(record.rec)->GetData(world.GetEspmCache());
  return data.isUnique && !data.baseTemplate;
}

std::optional<uint32_t> DialogueUniqueBase(
  const espm::QuestAliasDefinition& alias, const espm::LookupResult& quest,
  bool actorDialogue)
{
  if (actorDialogue) {
    if (const auto unique = alias.Unsigned("ALUA")) {
      const auto base = quest.ToGlobalId(*unique);
      if (base != 7)
        return base;
    }
  }
  return std::nullopt;
}

std::optional<DialogueMember> CheckStartupAlias(
  const espm::QuestAliasDefinition& alias, const espm::LookupResult& quest,
  bool actorDialogue, bool registeredStart = false,
  bool verifyBaseFactions = false)
{
  using Kind = espm::QuestAliasDefinition::Kind;
  const bool fixed = registeredStart && (alias.Has("ALUA") || alias.Has("ALFR"));
  std::optional<DialogueMember> member;
  const auto block = [&](const char* code) {
    throw StartupBlocked{
      code, "Alias " + std::to_string(alias.id) + " (" + alias.name + ")"
    };
  };
  if (!alias.unknownFields.empty())
    block("alias.unknown-fields");
  if (fixed && (alias.kind != Kind::Reference || alias.Has("ALFL") ||
                alias.Has("ALFD") || (alias.Has("ALUA") && alias.Has("ALFR"))))
    block("alias.fill.conflicting-selectors");
  if (alias.Has("ALFE")) {
    if (!actorDialogue)
      block("alias.fill.event");
    if (alias.Unsigned("ALFE") != kActorDialogueEvent || !alias.Has("ALFD"))
      block("alias.fill.event-member");
    member = static_cast<DialogueMember>(*alias.Unsigned("ALFD"));
    if ((alias.kind == Kind::Reference && member != DialogueMember::Actor1 &&
         member != DialogueMember::Actor2) ||
        (alias.kind == Kind::Location && member != DialogueMember::Location))
      block("alias.fill.event-member");
    if (alias.Has("ALFR") || alias.Has("ALUA") || alias.Has("ALFL"))
      block("alias.fill.conflicting-selectors");
  }
  if (alias.Has("ALCO") || alias.creation)
    block("alias.fill.created-reference");
  if (alias.Has("ALEQ"))
    block("alias.fill.external-alias");
  if (alias.Has("ALFA") || alias.Has("ALFI") || alias.Has("ALNA") ||
      (!alias.conditions.empty() && !member))
    block("alias.fill.world-query");
  const auto unique = DialogueUniqueBase(alias, quest, actorDialogue);
  if (unique &&
      (alias.kind != espm::QuestAliasDefinition::Kind::Reference ||
       alias.Has("ALFR") || alias.Has("ALFL") || alias.Has("ALFD")))
    block("alias.fill.conflicting-selectors");
  if (alias.Has("ALUA")) {
    if (!fixed && !unique && quest.ToGlobalId(*alias.Unsigned("ALUA")) != 7)
      block("alias.fill.unique-actor");
  } else if (alias.Has("ALFR")) {
    if (!fixed && quest.ToGlobalId(*alias.Unsigned("ALFR")) != 0x14)
      block("alias.fill.forced-reference");
  } else if (!alias.Has("ALFL") && !member)
    block("alias.fill.matching-or-script");
  const bool fixedLocation = alias.kind == Kind::Location && alias.Has("ALFL");
  if ((alias.flags & 1) && !fixedLocation)
    block("alias.reserve");
  // Allow Reserved does not acquire a reservation. This fresh campaign has
  // no existing quests and these event members are explicitly supplied.
  uint32_t allowedFlags = 2;
  if (fixedLocation)
    allowedFlags |= 1 | 0x200; // Reserve and Allow Reserved are independent.
  if (member || unique)
    allowedFlags |= 0x200;
  if (unique)
    allowedFlags |= 8; // Allow Reuse in Quest.
  if (fixed)
    allowedFlags |= 8 | 0x10 | 0x80 | 0x200; // Allow reuse, dead, disabled, reserved.
  if (alias.flags & ~allowedFlags)
    block("alias.flags");
  for (const auto& [tag, values] : alias.fields) {
    if (tag == "ALID" || tag == "FNAM" || tag == "ALUA" || tag == "ALFR" ||
        tag == "ALFL" || (member && (tag == "ALFE" || tag == "ALFD")))
      continue;
    if ((tag == "CNTO" || tag == "COCT") &&
        CampaignFactionApi::IsFixedPlayerAlias(quest, alias) &&
        alias.Unsigned("COCT").value_or(0) > 0 && alias.Has("CNTO"))
      continue;
    if (tag == "ALFC" && (CampaignFactionApi::IsFixedPlayerAlias(quest, alias) ||
                          (fixed && verifyBaseFactions)))
      continue;
    if (tag == "ALPC" && CampaignFactionApi::IsFixedPlayerAlias(quest, alias))
      continue; // The original package must pass the durable stage guard on fill.
    if (member && tag == "CTDA")
      continue;
    if (tag == "VTCK" && alias.Unsigned(tag) == 0 &&
        (member || unique || fixed || fixedLocation ||
         CampaignFactionApi::IsFixedPlayerAlias(quest, alias)))
      continue; // No voice-type restriction on the candidate.
    if ((tag == "COCT" || tag == "KSIZ") && alias.Unsigned(tag) == 0)
      continue;
    throw StartupBlocked{ "alias.effect." + tag,
                          "Alias " + std::to_string(alias.id) + " (" +
                            alias.name + ") contains " + tag };
  }
  return member;
}

bool DialogueAliasMatches(MpActor& owner,
                          const QuestScriptRuntime::ActorDialogue& dialogue,
                          uint32_t location, const espm::LookupResult& quest,
                          const espm::QuestAliasDefinition& alias,
                          DialogueMember member)
{
  if (alias.conditions.empty())
    return true;
  if (member == DialogueMember::Location)
    throw StartupBlocked{
      "alias.event-condition-unsupported",
      "Location alias conditions require a location subject"
    };
  std::vector<espm::QuestLifecycleData::Condition> conditions;
  conditions.reserve(alias.conditions.size());
  for (auto data : alias.conditions) {
    // On a matching reference alias, Subject is this candidate reference.
    // Express it through the authenticated event member for the shared
    // evaluator.
    using RunOn = espm::CTDA::RunOnTypeFlags;
    if (data.runOnType != RunOn::Subject)
      throw StartupBlocked{
        "alias.event-condition-unsupported",
        "Event alias predicate requires another run-on context"
      };
    data.runOnType = RunOn::EventData;
    data.unknown2 = static_cast<int32_t>(member);
    conditions.push_back({ data, {}, {} });
  }
  const auto result =
    CheckStoryConditions(owner, dialogue, location, quest, conditions);
  if (result.verdict == StoryIndex::Verdict::Unsupported)
    throw StartupBlocked{ "alias.event-condition-unsupported", result.detail };
  if (result.verdict == StoryIndex::Verdict::Reject) {
    if (!(alias.flags & 2))
      throw StartupBlocked{ "alias.event-condition-false", result.detail };
    return false;
  }
  return true;
}

uint32_t DialogueActorOriginal(MpActor& owner, MpActor& participant)
{
  if (participant.GetDynamicFields().GetValueDump(
        CampaignReferenceBinding::kProperty) == "null")
    throw StartupBlocked{ "alias.fill.event-reference",
                          "Event NPC has no campaign original" };
  const auto [boundOwner, original] =
    CampaignReferenceBinding::Context(participant);
  if (boundOwner != &owner)
    throw StartupBlocked{ "alias.fill.event-reference",
                          "Event NPC belongs to a different campaign" };
  return original;
}

void RequireStoryDialogueSignature(const FunctionInfo& body)
{
  if (body.IsNative() || body.IsGlobal() || Lower(body.returnType) != "none" ||
      body.params.size() != 3 || Lower(body.params[0].type) != "location" ||
      Lower(body.params[1].type) != "objectreference" ||
      Lower(body.params[2].type) != "objectreference")
    throw StartupBlocked{
      "story.on-dialogue-signature",
      "Expected OnStoryDialogue(Location, ObjectReference, ObjectReference)"
    };
}

void RequireOrderIndependentStoryDialogue(
  VirtualMachine& vm, const std::shared_ptr<ActivePexInstance>& root)
{
  // A competing initializer, stage, scene, or attachment could change the
  // active state. Only a declaration with no executable body in every state
  // and across the inheritance chain is independent of dispatch order.
  size_t depth = 0;
  for (auto instance = root; instance && instance->IsValid();
       instance = instance->GetParentInstance()) {
    if (++depth > 128)
      throw std::runtime_error("Story dialogue inheritance depth exceeded");
    const auto& name = instance->GetSourcePexName();
    const auto loader = vm.GetPexByName(name);
    const auto pex = loader.fn ? loader.fn() : nullptr;
    if (!pex || pex->objectTable.size() != 1 ||
        Lower(pex->objectTable.front().NameIndex) != Lower(name))
      throw StartupBlocked{
        "story.on-dialogue-order",
        "Cannot verify the story dialogue handler across its inheritance chain"
      };
    for (const auto& object : pex->objectTable)
      for (const auto& state : object.states)
        for (const auto& method : state.functions)
          if (Lower(method.name) == "onstorydialogue") {
            RequireStoryDialogueSignature(method.function);
            if (!method.function.code.instructions.empty())
              throw StartupBlocked{ "story.on-dialogue-order",
                                    "A nonempty story dialogue handler "
                                    "competes with another startup action" };
          }
  }
}

std::optional<uint32_t> ResolveDialogueAliasMember(
  MpActor& owner, const QuestScriptRuntime::ActorDialogue& event,
  uint32_t location, const espm::LookupResult& record,
  const espm::QuestAliasDefinition& alias, DialogueMember member)
{
  const auto target = member == DialogueMember::Location
    ? location
    : DialogueActorOriginal(
        owner, member == DialogueMember::Actor1 ? event.actor1 : event.actor2);
  if (DialogueAliasMatches(owner, event, location, record, alias, member))
    return target;
  return std::nullopt; // Proven empty optional binding.
}

std::optional<std::string> RequiredEventAliasFailure(
  MpActor& owner, const QuestScriptRuntime::ActorDialogue& dialogue,
  uint32_t location, const espm::LookupResult& record,
  const espm::QuestAliasData& aliases)
{
  std::set<uint32_t> filled;
  try {
    for (const auto& alias : aliases.aliases) {
      const auto member = CheckStartupAlias(alias, record, true);
      if (!member)
        break; // Other fill modes must run through the full startup
               // transaction.
      const auto target = ResolveDialogueAliasMember(owner, dialogue, location,
                                                     record, alias, *member);
      if (target && !filled.insert(*target).second)
        break; // Reuse would block before any later alias.
    }
  } catch (const StartupBlocked& e) {
    if (e.code == "alias.event-condition-false")
      return e.detail;
    // An unsupported fill has not been shown to fail in Skyrim.
  }
  return std::nullopt;
}

using QuestLife = espm::QuestLifecycleData;
constexpr uint16_t kStartupFlags = QuestLife::RunOnce |
  QuestLife::AllowRepeatedStages | QuestLife::AddIdleTopicToHello |
  QuestLife::ExcludeFromDialogueExport | QuestLife::WarnOnAliasFillFailure |
  QuestLife::HasDialogueData;

StoryIndex::Selection SelectActorDialogue(
  MpActor& owner, const QuestScriptRuntime::ActorDialogue& dialogue,
  uint32_t location, const StoryIndex::ChooseQuest& choose = {})
{
  auto& world = *dialogue.actor1.GetParent();
  auto checkNode = [&](const StoryIndex::Node& node) {
    return CheckStoryNode(owner, dialogue, location, node);
  };
  auto checkQuest = [&](const StoryIndex::Node& node,
                        uint32_t entryIndex) -> StoryIndex::Check {
    const auto id = node.quests.at(entryIndex).questId;
    const auto record = world.GetEspm().GetBrowser().LookupById(id);
    if (!record.rec || record.rec->IsDeleted() ||
        record.rec->GetType() != "QUST")
      return { StoryIndex::Verdict::Unsupported,
               "Story entry has no winning live quest" };
    const auto life =
      espm::QuestLifecycleData::Read(record.rec, world.GetEspmCache());
    if (life.event != kActorDialogueEvent)
      return { StoryIndex::Verdict::Unsupported,
               "Quest has a different event definition" };
    if (choose) {
      const auto state = QuestJournal::Get(owner, id);
      if (state.at("running") == true ||
          ((life.flags & QuestLife::RunOnce) && state.at("started") == true))
        return { StoryIndex::Verdict::Reject,
                 "Story quest is unavailable in this campaign" };
    }
    const auto conditions = CheckStoryConditions(owner, dialogue, location,
                                                 record, life.storyConditions);
    if (conditions.verdict != StoryIndex::Verdict::Pass ||
        !life.unknownFields.empty() || (life.flags & ~kStartupFlags))
      return conditions;
    const auto aliases =
      espm::QuestAliasData::Read(record.rec, world.GetEspmCache());
    // A proven false required member prevents startup. An unresolved fill
    // still owns the next attempt and must never admit a lower-priority quest.
    if (auto failure = RequiredEventAliasFailure(owner, dialogue, location,
                                                 record, aliases))
      return { StoryIndex::Verdict::Reject, *failure };
    return conditions;
  };
  return dialogue.routes.Select(kActorDialogueEvent, checkNode, checkQuest,
                                choose);
}
// A dialogue action references a topic, not a selected INFO or voice file.
// Validate that the winning topic still belongs to this quest.
bool IsSceneTopic(WorldState& world, uint32_t id, uint32_t questId,
                  bool requireResponses = false)
{
  const auto topic = world.GetEspm().GetBrowser().LookupById(id);
  if (!topic.rec || topic.rec->GetType() != "DIAL" || topic.rec->IsDeleted())
    return false;
  std::optional<uint32_t> quest, responses;
  espm::RecordHeaderAccess::IterateFields(
    topic.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (requireResponses && !std::memcmp(tag, "TIFC", 4)) {
        if (responses || size != sizeof(uint32_t))
          throw std::runtime_error("Malformed dialogue response count");
        uint32_t count;
        std::memcpy(&count, data, sizeof(count));
        responses = count;
      }
      if (std::memcmp(tag, "QNAM", 4))
        return;
      if (quest || size != 4)
        throw std::runtime_error("Malformed dialogue topic quest");
      uint32_t raw;
      std::memcpy(&raw, data, sizeof(raw));
      quest = raw ? topic.ToGlobalId(raw) : 0;
    },
    world.GetEspmCache());
  return quest == questId && (!requireResponses || responses.value_or(0));
}

using SceneActors = std::map<uint32_t, std::pair<uint32_t, uint32_t>>;
void CheckScenePhaseConditions(const espm::SceneActionData& scene)
{
  for (size_t i = 0; i < scene.phases.size(); ++i) {
    const auto& phase = scene.phases[i];
    if (phase.unknownFields || phase.startConditionCount ||
        phase.completionConditionCount)
      throw StartupBlocked{ "scene.phase-conditions",
                            "Phase " + std::to_string(i) +
                              " has unsupported conditions or fields" };
  }
}

SceneActors ResolveSceneActors(MpActor& owner, uint32_t questId,
                               const espm::LookupResult& quest,
                               const espm::SceneActionData& scene)
{
  auto* world = owner.GetParent();
  const auto aliases =
    espm::QuestAliasData::Read(quest.rec, world->GetEspmCache());
  const auto questKey =
    FormDesc::FromFormId(questId, world->espmFiles).ToString();
  const QuestVmState state(QuestJournal::ScriptState(owner), {}, {});
  SceneActors speakers;
  for (const auto& role : scene.actors) {
    const auto label = "Scene actor alias " + std::to_string(role.aliasId);
    if (role.flags || (role.behaviorFlags & ~uint32_t{ 0x1a }))
      throw StartupBlocked{ "scene.actor-flags",
                            label + " has unsupported actor flags" };
    const auto* definition = aliases.Find(role.aliasId);
    if (!definition ||
        definition->kind != espm::QuestAliasDefinition::Kind::Reference)
      throw StartupBlocked{ "scene.speaker-role",
                            label + " lacks a reference alias" };
    const auto bound = state.GetAliasBinding(
      questKey + "/alias:" + std::to_string(role.aliasId));
    if (!bound || !bound->is_string())
      throw StartupBlocked{ "scene.speaker-binding",
                            label + " has no saved reference binding" };
    const auto saved = bound->get<std::string>();
    const auto original =
      FormDesc::FromString(saved).ToFormId(world->espmFiles);
    if (!original || original >= 0xff000000 || original == 0x14 ||
        FormDesc::FromFormId(original, world->espmFiles).ToString() != saved)
      throw StartupBlocked{ "scene.speaker-binding",
                            label + " is not a canonical NPC original" };
    MpActor* copy;
    try {
      copy = CampaignReferenceBinding::Resolve(owner, original).AsActor();
    } catch (const std::runtime_error& e) {
      throw StartupBlocked{ "scene.speaker-copy", label + ": " + e.what() };
    }
    if (!copy || copy->IsDisabled() || copy->IsDead() ||
        copy->IsCreatedAsPlayer())
      throw StartupBlocked{ "scene.speaker-copy",
                            label + " has no active private NPC" };
    const auto unique = definition->Unsigned("ALUA");
    const auto forced = definition->Unsigned("ALFR");
    if ((unique && copy->GetBaseId() != quest.ToGlobalId(*unique)) ||
        (forced && original != quest.ToGlobalId(*forced)))
      throw StartupBlocked{ "scene.speaker-binding",
                            label + " conflicts with its authored actor" };
    if (!speakers
           .emplace(role.aliasId, std::make_pair(original, copy->GetFormId()))
           .second)
      throw StartupBlocked{ "scene.speaker-role", label + " is duplicated" };
  }
  return speakers;
}

Json DirectedScenePlan(WorldState& world, const espm::SceneActionData& scene,
                       const SceneActors& actors)
{
  using Action = espm::SceneActionData::Action;
  struct Phase
  {
    const Action* voice = nullptr;
    std::vector<const Action*> looks;
  };
  std::vector<Phase> phases(scene.phases.size());
  constexpr uint32_t faceTarget = 1u << 15;
  for (const auto& action : scene.actions) {
    if (action.type != 0 || action.startPhase != action.endPhase ||
        action.startPhase >= phases.size())
      throw StartupBlocked{
        "scene.phase-layout",
        "Directed playback requires single-phase dialogue actions"
      };
    if (action.unknownFields || (action.flags & ~faceTarget) ||
        !action.packageIds.empty() || action.timerSeconds ||
        action.emotionType.value_or(0) || action.emotionValue.value_or(0) ||
        !std::isfinite(action.loopMin.value_or(0)) ||
        !std::isfinite(action.loopMax.value_or(0)))
      throw StartupBlocked{ "scene.action-fields",
                            "Unsupported directed dialogue action settings" };
    if (action.actorAlias < 0 || !actors.count(action.actorAlias))
      throw StartupBlocked{ "scene.speaker-role", "Unbound dialogue actor" };
    auto& phase = phases[action.startPhase];
    if (action.topicId) {
      if (phase.voice)
        throw StartupBlocked{ "scene.concurrent-dialogue",
                              "Phase contains multiple dialogue topics" };
      if (!IsSceneTopic(world, action.topicId, scene.questId, true))
        throw StartupBlocked{
          "scene.dialogue-topic",
          "Directed dialogue needs an owned topic with responses"
        };
      phase.voice = &action;
    }
    if (action.headtrackActorAlias == -1 && action.topicId && !action.flags)
      continue;
    if (action.headtrackActorAlias < 0 ||
        !actors.count(action.headtrackActorAlias))
      throw StartupBlocked{ "scene.look-target",
                            "Action needs an explicit bound look target" };
    if (phase.looks.size() >= 64)
      throw StartupBlocked{ "scene.look-limit",
                            "Phase exceeds the look target limit" };
    phase.looks.push_back(&action);
  }

  Json lines = Json::array();
  for (auto& phase : phases) {
    if (!phase.voice) {
      if (phase.looks.empty())
        continue; // Unconditional empty phase.
      throw StartupBlocked{ "scene.silent-phase",
                            "Silent direction has no voiced phase duration" };
    }
    // INAM orders the serialized directions, not their execution. Every
    // direction in this array starts in the same authored phase.
    std::sort(
      phase.looks.begin(), phase.looks.end(),
      [](const auto* a, const auto* b) { return a->index < b->index; });
    Json looks = Json::array();
    std::set<uint32_t> directedCopies;
    for (const auto* look : phase.looks) {
      const auto [source, sourceCopy] = actors.at(look->actorAlias);
      const auto [target, targetCopy] = actors.at(look->headtrackActorAlias);
      if (sourceCopy == targetCopy ||
          !directedCopies.insert(sourceCopy).second)
        throw StartupBlocked{
          "scene.look-conflict",
          "A private actor has conflicting phase directions"
        };
      looks.push_back({ { "index", look->index },
                        { "actorAliasId", look->actorAlias },
                        { "actorFormId", source },
                        { "actorCopyId", sourceCopy },
                        { "targetAliasId", look->headtrackActorAlias },
                        { "targetFormId", target },
                        { "targetCopyId", targetCopy },
                        { "faceTarget", bool(look->flags & faceTarget) } });
    }
    const auto& voice = *phase.voice;
    const auto [speaker, speakerCopy] = actors.at(voice.actorAlias);
    lines.push_back({ { "index", voice.index },
                      { "phase", voice.startPhase },
                      { "speakerAliasId", voice.actorAlias },
                      { "speakerFormId", speaker },
                      { "speakerCopyId", speakerCopy },
                      { "topicId", voice.topicId },
                      { "looks", std::move(looks) } });
  }
  if (lines.empty())
    throw StartupBlocked{ "scene.phase-layout", "Scene has no voiced phases" };
  return { { "version", 2 },
           { "sceneId", scene.sceneId },
           { "questId", scene.questId },
           { "lines", std::move(lines) } };
}

Json BuildSceneDialoguePlan(MpActor& owner, uint32_t questId, uint32_t sceneId,
                            bool directed = false)
{
  auto* world = owner.GetParent();
  const auto prefix = "campaign:" + std::to_string(owner.GetFormId()) + ":";
  if (!world ||
      world->LookupFormByIdNoLoad(owner.GetFormId()).get() != &owner ||
      owner.IsDeleted() || !owner.GetWorldInstance().starts_with(prefix) ||
      &QuestJournal::Owner(owner) != &owner)
    throw std::invalid_argument(
      "Scene planning requires a registered private campaign owner");
  const auto& browser = world->GetEspm().GetBrowser();
  const auto quest = browser.LookupById(questId);
  const auto record = browser.LookupById(sceneId);
  if (!quest.rec || quest.rec->IsDeleted() || quest.rec->GetType() != "QUST" ||
      !record.rec || record.rec->IsDeleted() ||
      record.rec->GetType() != "SCEN")
    throw std::invalid_argument(
      "Scene planning requires a live quest and scene");
  const auto scene = espm::SceneActionData::Read(browser, sceneId);
  if (scene.questId != questId)
    throw StartupBlocked{ "scene.quest-owner",
                          "Scene belongs to a different quest" };
  if (QuestJournal::Get(owner, questId).at("running") != true)
    throw StartupBlocked{ "scene.quest-not-running",
                          "The owning quest is not running" };
  try {
    QuestJournal::RequireAdapter(owner, questId);
  } catch (const std::runtime_error& error) {
    throw StartupBlocked{ "scene.quest-adapter", error.what() };
  }
  if (scene.unknownFields || (scene.flags & ~uint32_t{ 7 }))
    throw StartupBlocked{ "scene.fields",
                          "Unsupported scene metadata or flags" };
  if (scene.hasScripts || scene.conditionCount)
    throw StartupBlocked{ "scene.conditions-or-scripts",
                          "Scene has scripts or conditions" };
  if (scene.duplicateActionIndices)
    throw StartupBlocked{ "scene.action-index",
                          "Scene action indices are not unique" };
  if (directed) {
    CheckScenePhaseConditions(scene);
    return DirectedScenePlan(*world, scene,
                             ResolveSceneActors(owner, questId, quest, scene));
  }
  if (scene.actions.empty())
    throw StartupBlocked{ "scene.phase-layout", "Scene has no actions" };
  // The action table may be grouped by actor. SNAM and ENAM determine when
  // each action runs; INAM remains its identity for the network cursor.
  std::vector<const espm::SceneActionData::Action*> byPhase(scene.phases.size());
  for (const auto& action : scene.actions) {
    if (action.startPhase != action.endPhase ||
        action.startPhase >= byPhase.size() || byPhase[action.startPhase])
      throw StartupBlocked{ "scene.phase-layout",
                            "Scene needs simultaneous or multi-phase actions" };
    byPhase[action.startPhase] = &action;
  }
  CheckScenePhaseConditions(scene);
  const auto speakers = ResolveSceneActors(owner, questId, quest, scene);

  Json lines = Json::array();
  for (const auto* slot : byPhase) {
    // A phase with no action, condition or script has nothing to wait for.
    if (!slot)
      continue;
    const auto& action = *slot;
    const auto label = "Scene action " + std::to_string(action.index);
    if (action.type != 0)
      throw StartupBlocked{
        "scene.action-type", label + " has type " + std::to_string(action.type)
      };
    if (action.unknownFields || action.flags || !action.packageIds.empty() ||
        action.timerSeconds || action.headtrackActorAlias != -1 ||
        action.emotionType.value_or(0) || action.emotionValue.value_or(0))
      throw StartupBlocked{ "scene.action-fields",
                            label + " has unrepresented dialogue behavior" };
    const auto speaker =
      speakers.find(static_cast<uint32_t>(action.actorAlias));
    if (action.actorAlias < 0 || speaker == speakers.end())
      throw StartupBlocked{ "scene.speaker-role",
                            label + " refers to an unbound scene role" };
    if (!IsSceneTopic(*world, action.topicId, questId))
      throw StartupBlocked{ "scene.dialogue-topic",
                            label + " lacks a live topic owned by the quest" };
    lines.push_back({ { "index", action.index },
                      { "phase", action.startPhase },
                      { "speakerAliasId", action.actorAlias },
                      { "speakerFormId", speaker->second.first },
                      { "speakerCopyId", speaker->second.second },
                      { "topicId", action.topicId } });
  }
  return { { "sceneId", sceneId },
           { "questId", questId },
           { "lines", std::move(lines) } };
}
// Preserve the original dialogue packet for scenes it can represent. Only a
// rejected layout or action can need listener choreography. Resolve every
// required role again when rebuilding a pending handoff after a restart.
Json BuildStoryScenePlan(MpActor& owner, uint32_t questId, uint32_t sceneId,
                         bool canFace)
{
  try {
    return BuildSceneDialoguePlan(owner, questId, sceneId, false);
  } catch (const StartupBlocked& block) {
    if (block.code != "scene.phase-layout" && block.code != "scene.action-fields")
      throw;
  }
  auto plan = BuildSceneDialoguePlan(owner, questId, sceneId, true);
  if (canFace)
    return plan;
  for (const auto& line : plan.at("lines"))
    for (const auto& look : line.at("looks"))
      if (look.at("faceTarget").get<bool>())
        throw StartupBlocked{ "scene.body-facing",
                              "Scene requires authoritative actor body turns" };
  return plan;
}
Json ScenePlanResult(MpActor& owner, uint32_t questId, uint32_t sceneId,
                     bool directed)
{
  try {
    return { { "scenePlan",
               BuildSceneDialoguePlan(owner, questId, sceneId, directed) },
             { "blocker", nullptr } };
  } catch (const StartupBlocked& block) {
    return { { "scenePlan", nullptr },
             { "blocker",
               { { "code", block.code }, { "detail", block.detail } } } };
  }
}
}

Json QuestScriptRuntime::GetCampaignSceneDialoguePlan(MpActor& owner,
                                                      uint32_t questId,
                                                      uint32_t sceneId)
{
  return ScenePlanResult(owner, questId, sceneId, false);
}

Json QuestScriptRuntime::GetCampaignSceneDialoguePlanV2(MpActor& owner,
                                                        uint32_t questId,
                                                        uint32_t sceneId)
{
  return ScenePlanResult(owner, questId, sceneId, true);
}

std::optional<uint32_t> QuestScriptRuntime::ActorDialogue::UniqueActorOriginal(
  MpActor& owner, uint32_t base, const std::vector<uint32_t>& placements) const
{
  if (placements.size() != 1 || !owner.GetParent())
    return std::nullopt;
  auto& world = *owner.GetParent();
  if (!IsAuthoredUniqueNpc(world, base))
    return std::nullopt;
  const bool first = actor1.GetBaseId() == base;
  const bool second = actor2.GetBaseId() == base;
  if (first == second)
    return std::nullopt;
  auto& participant = first ? actor1 : actor2;
  if (participant.GetDynamicFields().GetValueDump(
        CampaignReferenceBinding::kProperty) == "null")
    return std::nullopt;
  const auto [boundOwner, original] =
    CampaignReferenceBinding::Context(participant);
  if (boundOwner != &owner || original != placements.front())
    return std::nullopt;
  return original;
}

struct QuestScriptRuntime::StartupProbe
{
  espm::QuestLifecycleData life;
  espm::QuestAliasData aliases;
  uint32_t scene = 0;
  const ActorDialogue* dialogue = nullptr;
  uint32_t dialogueLocation = 0;
  const QuestScriptRuntime::SequenceRegistration* sequenceRegistration = nullptr;
  Json storyEvent, storyDialogueDelivery, storyRoute, storySelection,
    storyAliasBindings, storyUniqueActorBindings, scenePlan;
  std::vector<uint16_t> selected, stages;
  std::vector<std::string> steps;
  std::string step = "record";

  void Next(const char* next)
  {
    steps.push_back(step);
    step = next;
  }

  bool live = false, canFace = false;
  const QuestBirthStage* birth = nullptr;
  std::shared_ptr<const VirtualMachine::ScriptIndex> birthScripts;
  void ValidateStartFlags(bool fromSequence = false)
  {
    if (!life.unknownFields.empty())
      throw StartupBlocked{ "quest.unknown-field",
                            life.unknownFields.front().tag };
    using Life = espm::QuestLifecycleData;
    if (fromSequence && !(life.flags & Life::StartGameEnabled))
      throw std::invalid_argument("SEQ entry requires a start-game-enabled quest");
    if (!fromSequence && (life.flags & Life::StartGameEnabled))
      throw StartupBlocked{ "quest.start-game-enabled",
                            "Requires new-game startup registration" };
    const auto supported = kStartupFlags |
      (fromSequence ? Life::StartGameEnabled | Life::StartsEnabled : 0);
    if (const auto flags = life.flags & ~supported)
      throw StartupBlocked{
        "quest.start-flags", "Unhandled startup flags " + std::to_string(flags)
      };
    for (const auto& stage : life.stages)
      if (stage.flags & Life::Stage::StartUp)
        selected.push_back(stage.index);
  }

  Json Result(const StartupBlocked* blocked) const
  {
    Json result = { { "status", blocked ? "blocked" : "startup-exercised" },
             { "step", step },
             { "steps", steps },
             { "stages", stages },
             { "blocker",
               blocked ? blocked->Describe() : Json(nullptr) } };
    if (sequenceRegistration)
      result["sequenceRegistration"] = { { "plugin", sequenceRegistration->plugin },
                                         { "rawId", sequenceRegistration->rawId },
                                         { "questFlags", life.flags } };
    if (!scenePlan.is_null())
      result["scenePlan"] = scenePlan;
    if (!storyEvent.is_null())
      result["storyEvent"] = storyEvent;
    if (!storyDialogueDelivery.is_null())
      result["storyDialogueDelivery"] = storyDialogueDelivery;
    if (!storyRoute.is_null())
      result["storyRoute"] = storyRoute;
    if (!storySelection.is_null())
      result["storySelection"] = storySelection;
    if (!storyAliasBindings.empty())
      result["storyAliasBindings"] = storyAliasBindings;
    if (!storyUniqueActorBindings.empty())
      result["storyUniqueActorBindings"] = storyUniqueActorBindings;
    return result;
  }
};

Json QuestScriptRuntime::ProbeActorDialogueSelection(
  MpActor& owner, const ActorDialogue& dialogue)
{
  CheckFreshStartupCampaign(owner);
  const auto location = BindActorDialogue(owner, dialogue);
  return { { "storyEvent", ActorDialogueEventJson(dialogue, location) },
           { "storySelection",
             StorySelectionJson(
               SelectActorDialogue(owner, dialogue, location)) } };
}

namespace {
bool EndsWithSelfStop(const FunctionInfo& function)
{
  if (function.code.instructions.empty() ||
      Lower(function.returnType) != "none")
    return false;
  const auto& call = function.code.instructions.back();
  const auto identifier = [](const VarValue& arg, const char* name) {
    return arg.GetType() == VarValue::kType_Identifier &&
      Lower(static_cast<const char*>(arg)) == name;
  };
  return call.op == FunctionCode::kOp_CallMethod && call.args.size() == 4 &&
    identifier(call.args[0], "stop") && identifier(call.args[1], "self") &&
    call.args[3].GetType() == VarValue::kType_Integer &&
    static_cast<int>(call.args[3]) == 0;
}

void StopActiveQuest(MpActor& actor, uint32_t targetId, uint16_t targetStage,
                     const espm::QuestScriptData& data,
                     const QuestLife& lifecycleData,
                     const espm::QuestAliasData& aliases, QuestVmState& state,
                     const QuestJobState::Job* job)
{
  auto& world = *actor.GetParent();
  const auto target = world.GetEspm().GetBrowser().LookupById(targetId);
  const auto allowed = (kStartupFlags & ~QuestLife::AllowRepeatedStages) |
    QuestLife::StartGameEnabled | QuestLife::StartsEnabled;
  if (lifecycleData.event || !lifecycleData.unknownFields.empty() ||
      (lifecycleData.flags & ~allowed))
    throw std::runtime_error(
      "Quest shutdown requires unsupported lifecycle metadata");
  for (const auto& [id, pending] : QuestJournal::JobState(actor).live)
    if (!job || id != job->id || pending.dispatch || pending.handler ||
        !pending.children.empty())
      throw std::runtime_error(
        "Quest shutdown has pending durable event or stage work");
  if (espm::QuestStartSceneIndex(world.GetEspm().GetBrowser())
        .HasAuthoredScene(targetId))
    throw std::runtime_error(
      "Quest shutdown requires authored scene termination");
  std::optional<uint16_t> shutdown;
  for (const auto& stage : lifecycleData.stages) {
    if (stage.flags & QuestLife::Stage::KeepInstanceData) {
      const auto visited = QuestJournal::Get(actor, targetId).at("stages");
      if (std::find(visited.begin(), visited.end(), stage.index) != visited.end())
        throw std::runtime_error("Quest shutdown requires retained instance data");
    }
    if (!(stage.flags & QuestLife::Stage::ShutDown))
      continue;
    if (shutdown || stage.flags != QuestLife::Stage::ShutDown)
      throw std::runtime_error(
        "Quest shutdown requires authored stage ordering");
    shutdown = stage.index;
  }
  if (shutdown && *shutdown != targetStage) {
    const auto entries = ReadLogs(target, *shutdown, world);
    if (std::count_if(
          lifecycleData.stages.begin(), lifecycleData.stages.end(),
          [&](const auto& entry) { return entry.index == *shutdown; }) != 1 ||
        std::any_of(entries.begin(), entries.end(),
                    [](const auto& entry) {
                      return !entry.conditions.empty() || entry.flags != 0;
                    }) ||
        std::any_of(
          data.fragments.begin(), data.fragments.end(),
          [&](const auto& fragment) { return fragment.stage == *shutdown; }))
      throw std::runtime_error(
        "Quest shutdown requires an executable shutdown stage");
    QuestJournal::Apply(
      actor,
      { { "quest", targetId }, { "op", "setStage" }, { "index", *shutdown } });
  }
  std::vector<uint32_t> aliasIds;
  for (const auto& alias : aliases.aliases) {
    // New startup support can attach packages, factions or other physical
    // effects. Releasing just the saved identity cannot withdraw those.
    for (const auto& [tag, fields] : alias.fields)
      if (tag != "ALID" && tag != "FNAM" && tag != "ALFR" &&
          tag != "ALUA" && tag != "ALFL" && tag != "VTCK" &&
          tag != "COCT" && tag != "KSIZ" &&
          !((tag == "ALFC" || tag == "CNTO" || tag == "ALPC") &&
            CampaignFactionApi::IsFixedPlayerAlias(target, alias)))
        throw std::runtime_error("Quest shutdown requires alias effect withdrawal: " + tag);
    try {
      CheckStartupAlias(alias, target, false, true);
    } catch (const StartupBlocked& block) {
      throw std::runtime_error("Quest shutdown requires " + block.code);
    }
    aliasIds.push_back(alias.id);
  }
  state.ReleaseQuestAliases(
    FormDesc::FromFormId(targetId, world.espmFiles).ToString(), aliasIds);
  QuestJournal::Apply(actor, { { "quest", targetId }, { "op", "stop" } });
}

bool ValidateStorySceneEnd(const espm::CombineBrowser& browser,
                           uint32_t sceneId, uint32_t questId,
                           const espm::LookupResult& record,
                           const espm::QuestLifecycleData& life,
                           const espm::QuestScriptData& scripts,
                           const espm::QuestAliasData& aliases)
{
  const auto scene = espm::SceneActionData::Read(browser, sceneId);
  if (const auto* blocker =
        StorySceneQuestEnd::Blocker(scene, questId, life, scripts))
    throw StartupBlocked{ blocker, "Cannot finish the authored story scene" };
  if (!(scene.flags & espm::SceneActionData::StopQuestOnEnd))
    return false;
  if (life.event != kActorDialogueEvent || !life.unknownFields.empty() ||
      (life.flags & ~kStartupFlags))
    throw StartupBlocked{ "quest.shutdown-flags",
                          "Unsupported quest lifecycle metadata" };
  for (const auto& alias : aliases.aliases)
    CheckStartupAlias(alias, record, true);
  return true;
}

Json PrepareStoryAliasRelease(MpActor& owner, const std::string& quest,
                              const espm::QuestAliasData& aliases)
{
  QuestVmState state(QuestJournal::ScriptState(owner), {}, {});
  std::vector<uint32_t> ids;
  for (const auto& alias : aliases.aliases)
    ids.push_back(alias.id);
  state.ReleaseStoryAliases(quest, ids);
  return state.Save();
}

void RequireStoryOwner(MpActor& owner)
{
  auto* world = owner.GetParent();
  if (!world ||
      world->LookupFormByIdNoLoad(owner.GetFormId()).get() != &owner ||
      owner.IsDeleted() || owner.IsDisabled() || owner.IsDead() ||
      owner.GetProfileId() < 0 ||
      QuestJournal::ParseCampaignOwnerId(owner.GetWorldInstance(), true) !=
        owner.GetFormId())
    throw std::invalid_argument(
      "Story event requires the active personal campaign owner");
}
}

CampaignStoryObservation QuestScriptRuntime::CaptureActorDialogue(
  MpActor& owner, const ActorDialogue& dialogue)
{
  RequireStoryOwner(owner);
  CampaignStoryObservation observation{
    owner.GetParent()->GetQuestJobs().StoryUtcMilliseconds(), 0
  };
  BindActorDialogue(owner, dialogue, true);
  const auto story = QuestJournal::Story(owner, &observation.journalRevision);
  if (!story.at("pending").is_null())
    throw std::runtime_error(
      "Cannot capture an event during a pending scene handoff");
  return observation;
}

QuestScriptRuntime::StoryStart QuestScriptRuntime::StartActorDialogue(
  MpActor& owner, const ActorDialogue& dialogue,
  const espm::QuestStartSceneIndex& scenes,
  const std::vector<PexScript::Lazy>& scripts,
  std::optional<double> explicitHours,
  std::optional<uint64_t> expectedRevision,
  const CampaignStoryObservation* observation, bool canFace)
{
  RequireStoryOwner(owner);
  auto& world = *owner.GetParent();
  const auto formKey = [&](uint32_t id) {
    return FormDesc::FromFormId(id, world.espmFiles).ToString();
  };
  const auto ownerKey = formKey(owner.GetFormId());
  const auto utc = observation ? observation->utcMs
                               : world.GetQuestJobs().StoryUtcMilliseconds();
  Json result;
  try {
    auto receipt = QuestJournal::AtomicDurable(owner, [&] {
      RequireStoryOwner(owner);
      uint64_t journalRevision;
      auto story = QuestJournal::Story(owner, &journalRevision);
      if ((observation && observation->journalRevision != journalRevision) ||
          (expectedRevision &&
           story.at("schedule").at("revision") != *expectedRevision))
        throw StartupBlocked{
          "story.stale-event",
          "Campaign advanced after this event was captured"
        };
      if (!story.at("pending").is_null())
        throw StartupBlocked{ "scene.pending",
                              "This campaign has a pending scene handoff" };
      auto& history = story.at("schedule");
      const auto location = BindActorDialogue(owner, dialogue, true);
      // The read-only capture checks the live bindings. Hold the individual
      // reference leases here, in the durable transaction that can use them.
      QuestJournal::ReadReference(owner, dialogue.actor1);
      QuestJournal::ReadReference(owner, dialogue.actor2);
      if (!explicitHours && !story.contains("clockUtcMs")) {
        // The last run of a legacy explicit-hour schedule could have been
        // just now. Persist its first UTC anchor even when it is on cooldown.
        story["clockUtcMs"] = utc;
        QuestJournal::StageStory(owner, story);
        result["status"] = "clock-initialized";
        return;
      }
      const auto gameHours = explicitHours
        ? *explicitHours
        : StoryQuestSchedule::GameHoursAt(story, utc);
      StoryQuestSchedule::ValidateSaved(history, ownerKey, gameHours);
      std::optional<StoryQuestSchedule::Proposal> chosen;
      const auto select = [&](const StoryIndex::Node& node,
                              const StoryIndex::CheckQuest& check) {
        const auto pool = StoryQuestSchedule::Inspect(
          history, ownerKey, node, gameHours, formKey, check);
        if (pool.EligibleIndices().empty())
          return pool.Probe();
        chosen = pool.Prepare();
        return StoryIndex::QuestChoice{ { StoryIndex::Verdict::Pass, {} },
                                        chosen->EntryIndex() };
      };
      const auto picked =
        SelectActorDialogue(owner, dialogue, location, select);
      result["storySelection"] = StorySelectionJson(picked);
      if (picked.verdict != StoryIndex::Verdict::Pass)
        throw StartupBlocked{ picked.verdict == StoryIndex::Verdict::Reject
                                ? "story.no-candidate"
                                : "story.route-selection",
                              picked.detail };
      const auto questId = picked.questId;
      if (!chosen)
        chosen = StoryQuestSchedule::PrepareOrdered(
          history, ownerKey, *dialogue.routes.GetNode(picked.nodeId),
          picked.questIndex, gameHours, formKey);
      // The selected candidate owns this attempt. Unsupported startup and
      // missing enrollment cannot silently grant another quest its event.
      QuestJournal::RequireAdapter(owner, questId);
      if (scenes.HasMultiple(questId))
        throw StartupBlocked{ "scene.concurrent-start",
                              "Multiple scenes begin with this quest" };
      const auto record = world.GetEspm().GetBrowser().LookupById(questId);
      auto& cache = world.GetEspmCache();
      StartupProbe startup;
      startup.live = true;
      startup.canFace = canFace;
      startup.dialogue = &dialogue;
      startup.dialogueLocation = location;
      startup.storyEvent = ActorDialogueEventJson(dialogue, location);
      startup.scene = scenes.Find(questId);
      startup.life = espm::QuestLifecycleData::Read(record.rec, cache);
      startup.ValidateStartFlags();
      startup.aliases = espm::QuestAliasData::Read(record.rec, cache);
      const auto meta = espm::QuestScriptData::Read(record.rec, cache);
      const bool stopOnEnd = startup.scene &&
        ValidateStorySceneEnd(world.GetEspm().GetBrowser(), startup.scene,
                              questId, record, startup.life, meta,
                              startup.aliases);
      if (QuestJournal::Get(owner, questId).at("started") == true) {
        if (!startup.life.stages.empty() || !meta.scripts.empty() ||
            !meta.aliases.empty())
          throw StartupBlocked{
            "quest.restart-lifecycle",
            "Quest restart has persisted stages or script state"
          };
        QuestJournal::Apply(owner,
                            { { "quest", questId }, { "op", "reset" } });
      }
      Execute(owner, questId, 0, meta, scripts, 0, nullptr, 0, nullptr, {},
              false, {}, {}, {}, nullptr, &startup);
      if (stopOnEnd)
        PrepareStoryAliasRelease(owner, formKey(questId), startup.aliases);
      if (!chosen->Stage(history))
        throw std::runtime_error("Story schedule changed before handoff");
      if (startup.scene)
        story["pending"] = { { "sequence", history.at("revision") },
                             { "quest", formKey(questId) },
                             { "scene", formKey(startup.scene) },
                             { "stopQuestOnEnd", stopOnEnd },
                             { "instance", owner.GetWorldInstance() } };
      // Never move the UTC checkpoint backwards. An automatic run during a
      // clock correction cannot count the same interval after it recovers.
      story["clockUtcMs"] = story.contains("clockUtcMs")
        ? std::max(StoryQuestSchedule::ClockAnchor(story), utc)
        : utc;
      QuestJournal::StageStory(owner, story);
      if (!startup.storyDialogueDelivery.is_null())
        result["storyDialogueDelivery"] = startup.storyDialogueDelivery;
      result["status"] = "submitted";
      result["sequence"] = history.at("revision");
    });
    return { std::move(result), std::move(receipt) };
  } catch (const StartupBlocked& e) {
    result["status"] = "blocked";
    result["blocker"] = e.Describe();
    return { std::move(result), {} };
  }
}

Json QuestScriptRuntime::StoryHandoff(MpActor& owner)
{
  RequireStoryOwner(owner);
  const auto story = QuestJournal::Story(owner);
  const auto& pending = story.at("pending");
  Json result = { { "status", "ready" },
                  { "revision", story.at("schedule").at("revision") },
                  { "handoff", nullptr } };
  if (pending.is_null())
    return result;
  if (pending.at("instance") != owner.GetWorldInstance())
    throw std::runtime_error("Pending scene belongs to another campaign area");
  const auto formId = [&](const char* key) {
    return FormDesc::FromString(pending.at(key).get<std::string>())
      .ToFormId(owner.GetParent()->espmFiles);
  };
  const auto quest = formId("quest"), scene = formId("scene");
  try {
    result["handoff"] = {
      { "sequence", pending.at("sequence") }, { "questId", quest },
      { "sceneId", scene }, { "scenePlan", BuildStoryScenePlan(owner, quest, scene, true) }
    };
  } catch (const StartupBlocked& block) {
    throw std::runtime_error("Saved story scene is no longer available: " +
                             block.code + ": " + block.detail);
  }
  return result;
}

std::shared_ptr<const SaveReceipt> QuestScriptRuntime::AcknowledgeStoryHandoff(
  MpActor& owner, uint64_t sequence)
{
  RequireStoryOwner(owner);
  return QuestJournal::AtomicDurable(owner, [&] {
    auto story = QuestJournal::Story(owner);
    const auto& pending = story.at("pending");
    if (pending.is_null() ||
        pending.at("instance") != owner.GetWorldInstance() ||
        pending.at("sequence") != sequence)
      throw std::runtime_error("Stale story handoff acknowledgement");
    auto& world = *owner.GetParent();
    const auto& browser = world.GetEspm().GetBrowser();
    const auto formId = [&](const char* key) {
      return FormDesc::FromString(pending.at(key).get<std::string>())
        .ToFormId(world.espmFiles);
    };
    const auto quest = formId("quest"), scene = formId("scene");
    const auto record = browser.LookupById(quest);
    if (!record.rec || record.rec->IsDeleted() ||
        record.rec->GetType() != "QUST" ||
        QuestJournal::Get(owner, quest).at("running") != true)
      throw std::runtime_error(
        "Story completion requires the running authored quest");
    QuestJournal::RequireAdapter(owner, quest);
    auto& cache = world.GetEspmCache();
    const auto aliases = espm::QuestAliasData::Read(record.rec, cache);
    try {
      const bool stopOnEnd = ValidateStorySceneEnd(
        browser, scene, quest, record,
        espm::QuestLifecycleData::Read(record.rec, cache),
        espm::QuestScriptData::Read(record.rec, cache), aliases);
      // Earlier journals did not store the flag. Resolve it from the original
      // winning scene on recovery, using the same checks as a new admission.
      if (pending.contains("stopQuestOnEnd") &&
          pending.at("stopQuestOnEnd") != stopOnEnd)
        throw std::runtime_error(
          "Authored scene end flag changed since story admission");
      if (stopOnEnd) {
        QuestJournal::SetScriptState(
          owner,
          PrepareStoryAliasRelease(
            owner, pending.at("quest").get<std::string>(), aliases));
        QuestJournal::Apply(owner, { { "quest", quest }, { "op", "stop" } });
      }
    } catch (const StartupBlocked& blocked) {
      throw std::runtime_error(blocked.code + ": " + blocked.detail);
    }
    story["pending"] = nullptr;
    QuestJournal::StageStory(owner, story);
  });
}

Json QuestScriptRuntime::ProbeStartup(
  MpActor& actor, uint32_t questId, uint32_t startScene,
  const std::vector<PexScript::Lazy>& scripts, const ActorDialogue* dialogue,
  const SequenceRegistration* registration)
{
  CheckFreshStartupCampaign(actor);
  auto* world = actor.GetParent();
  const auto& browser = world->GetEspm().GetBrowser();
  if (registration) {
    const auto& files = world->espmFiles;
    const auto src = std::find(files.begin(), files.end(), registration->plugin);
    if (dialogue || src == files.end() || !registration->rawId)
      throw std::invalid_argument("Invalid startup probe SEQ source");
    const auto* map = browser.GetCombMapping(src - files.begin());
    if (!map || (*map)[registration->rawId >> 24] == 0xff ||
        espm::utils::GetMappedId(registration->rawId, *map) != questId)
      throw std::invalid_argument("SEQ word does not resolve to the requested quest");
  }
  const auto record = browser.LookupById(questId);
  if (!record.rec || record.rec->IsDeleted() ||
      record.rec->GetType() != "QUST")
    throw std::invalid_argument("Startup probe requires a winning live quest");
  const auto key = FormDesc::FromFormId(questId, world->espmFiles).ToString();
  if (Json::parse(actor.GetDynamicFields().GetValueDump(
        QuestJournal::kEnabled)) != Json::array({ key }))
    throw std::invalid_argument(
      "Startup probe requires only its quest enabled");

  StartupProbe probe;
  probe.scene = startScene;
  probe.sequenceRegistration = registration;
  auto& cache = world->GetEspmCache();
  probe.life = espm::QuestLifecycleData::Read(record.rec, cache);
  probe.aliases = espm::QuestAliasData::Read(record.rec, cache);
  const auto metadata = espm::QuestScriptData::Read(record.rec, cache);
  try {
    probe.Next("admission");
    if (dialogue) {
      if (probe.life.event != kActorDialogueEvent)
        throw std::invalid_argument("Actor dialogue requires an ADIA quest");
      probe.Next("story-event");
      const auto location = BindActorDialogue(actor, *dialogue);
      probe.dialogue = dialogue;
      probe.dialogueLocation = location;
      probe.storyEvent = ActorDialogueEventJson(*dialogue, location);
      probe.Next("story-route");
      const auto& routes = dialogue->routes.Find(questId, kActorDialogueEvent);
      probe.storyRoute = { { "candidateCount", routes.size() } };
      if (routes.empty())
        throw StartupBlocked{ "story.route-missing",
                              "No winning ADIA node routes to this quest" };
      if (routes.size() == 1) {
        probe.storyRoute["nodeIds"] = routes.front().nodeIds;
        probe.storyRoute["questIndex"] = routes.front().questIndex;
      }

      probe.Next("story-conditions");
      using Verdict = StoryIndex::Verdict;
      // Every route into this quest has its own necessary node conditions.
      // A failed route excludes the quest only if all its other routes fail.
      StoryIndex::Check candidacy{ Verdict::Reject, {} };
      for (const auto& route : routes) {
        StoryIndex::Check path{ Verdict::Pass, {} };
        for (const auto id : route.nodeIds) {
          const auto* node = dialogue->routes.GetNode(id);
          if (!node)
            throw std::logic_error("Missing node from indexed story route");
          path = CheckStoryNode(actor, *dialogue, location, *node);
          if (path.verdict != Verdict::Pass)
            break;
        }
        if (candidacy.verdict == Verdict::Reject ||
            path.verdict == Verdict::Pass)
          candidacy = path;
        if (candidacy.verdict == Verdict::Pass)
          break;
      }
      if (candidacy.verdict == Verdict::Pass)
        candidacy = CheckStoryConditions(actor, *dialogue, location, record,
                                         probe.life.storyConditions);
      if (candidacy.verdict != Verdict::Pass)
        throw StartupBlocked{ candidacy.verdict == Verdict::Reject
                                ? "story.conditions-false"
                                : "story.condition-unsupported",
                              candidacy.detail };

      probe.Next("story-selection");
      const auto selection = SelectActorDialogue(actor, *dialogue, location);
      probe.storySelection = StorySelectionJson(selection);
      // Required event-member filters can exclude this target even if the
      // ordered traversal stopped at an unrelated earlier quest.
      if (probe.life.unknownFields.empty() &&
          !(probe.life.flags & ~kStartupFlags)) {
        if (auto failure = RequiredEventAliasFailure(
              actor, *dialogue, location, record, probe.aliases))
          throw StartupBlocked{ "alias.event-condition-false", *failure };
      }
      if (selection.verdict != Verdict::Pass)
        throw StartupBlocked{ selection.verdict == Verdict::Reject
                                ? "story.no-candidate"
                                : "story.route-selection",
                              selection.detail.empty()
                                ? "No quest admitted by this event"
                                : selection.detail };
      if (selection.questId != questId)
        throw StartupBlocked{ "story.preceding-quest",
                              "A preceding eligible quest requires a startup "
                              "attempt before this entry" };
      probe.Next("quest-admission");
    } else if (probe.life.event) {
      // ENAM stores the four-character Story Manager event signature.
      std::string name;
      for (unsigned shift = 0; shift < 32; shift += 8) {
        const auto byte = (*probe.life.event >> shift) & 0xff;
        if (byte < 0x20 || byte > 0x7e) {
          name = std::to_string(*probe.life.event);
          break;
        }
        name.push_back(static_cast<char>(byte));
      }
      throw StartupBlocked{ "story.event",
                            "Quest requires story event " + name };
    }
    if (!dialogue && !probe.life.storyConditions.empty())
      throw StartupBlocked{
        "story.conditions",
        "No event context for condition " +
          std::to_string(probe.life.storyConditions[0].data.functionIndex)
      };
    probe.ValidateStartFlags(registration != nullptr);
    probe.Next("aliases");
    // Most quests hit an unsupported first fill. Check it before building an
    // entire VM, then validate subsequent fills in their actual probe order.
    if (!probe.aliases.aliases.empty())
      CheckStartupAlias(probe.aliases.aliases.front(), record,
                        dialogue != nullptr, registration != nullptr,
                        registration != nullptr);
    Execute(actor, questId, 0, metadata, scripts, 0, nullptr, 0, nullptr, {},
            false, {}, {}, {}, nullptr, &probe);
    throw std::logic_error(
      "Startup probe returned without discarding its transaction");
  } catch (const StartupBlocked& blocked) {
    return probe.Result(&blocked);
  } catch (const StartupExercised&) {
    return probe.Result(nullptr);
  } catch (const CampaignReferenceBinding::Missing& missing) {
    const StartupBlocked block{ "reference.materialization", missing.what(),
                                missing.original };
    return probe.Result(&block);
  } catch (const std::runtime_error& error) {
    // Native fragment errors can be prefixed with the owning script/function.
    // Only recognized capability gates are attributed to the quest. Missing
    // source files, bad records and unknown failures must escape to the
    // runner.
    const std::string message = error.what();
    const std::string marker = "Unimplemented native: ";
    std::string code;
    if (auto at = message.find(marker); at != std::string::npos) {
      code = "native." + Lower(message.substr(at + marker.size()));
    } else {
      for (const auto& [reason, key] :
           std::initializer_list<std::pair<const char*, const char*>>{
             { "Nested quest lifecycle change", "quest.nested-lifecycle" },
             { "adapter is not enabled for this campaign",
               "quest.cross-quest-adapter" },
             { "Positive Utility wait requires", "quest.durable-timer" },
             { "Latent campaign event requires", "quest.latent-event" },
             { "Latent quest fragment requires", "quest.latent-fragment" },
             { "Unsupported quest log condition function",
               "condition.function" },
             { "Unsupported quest log condition flags", "condition.flags" },
             { "Unsupported quest condition run-on context",
               "condition.run-on" },
             { "Unsupported quest log flags", "quest.log-flags" },
           }) {
        if (message.find(reason) != std::string::npos) {
          code = key;
          break;
        }
      }
    }
    if (code.empty())
      throw;
    const StartupBlocked blocked{ code, message };
    return probe.Result(&blocked);
  }
}

void QuestScriptRuntime::StartNewGameStage(
  MpActor& owner, const QuestBirthStage& birth,
  const QuestNewGameStarts& registrations)
{
  const auto questId = birth.quest;
  auto& world = *owner.GetParent();
  const auto record = world.GetEspm().GetBrowser().LookupById(questId);
  auto& cache = world.GetEspmCache();
  StartupProbe startup;
  startup.live = true;
  startup.birth = &birth;
  startup.birthScripts = registrations.ScriptIndex();
  const auto& scripts = registrations.Scripts();
  startup.life = espm::QuestLifecycleData::Read(record.rec, cache);
  startup.aliases = espm::QuestAliasData::Read(record.rec, cache);
  const auto meta = espm::QuestScriptData::Read(record.rec, cache);
  try {
    startup.ValidateStartFlags(true);
    const std::vector<uint16_t> selected = birth.index
      ? std::vector<uint16_t>{ *birth.index } : std::vector<uint16_t>{};
    if (startup.selected != selected ||
        startup.aliases.aliases.size() != birth.aliases.size())
      throw std::runtime_error("Changed initial quest stage or aliases");
    Execute(owner, questId, 0, meta, scripts, 0, nullptr, 0, nullptr, {},
            false, {}, {}, {}, nullptr, &startup);
  } catch (const StartupBlocked& blocked) {
    throw std::runtime_error(blocked.code + ": " + blocked.detail);
  }
}

std::vector<PexScript::Lazy> QuestScriptRuntime::LoadScripts(WorldState& world)
{
  return LoadCampaignScripts(world);
}

QuestJobState::Interaction QuestScriptRuntime::CaptureInteraction(
  MpActor& actor, MpObjectReference& target, const std::string& name,
  MpObjectReference& source)
{
  const auto context = ReadInteraction(&actor, target, name, source);
  if (!QuestJournal::ReferenceInitialized(actor, context.target))
    throw std::runtime_error(
      "Campaign interaction requires reference initialization");
  return InteractionPayload(actor, target, name, source, context);
}

QuestJobState::Interaction QuestScriptRuntime::CaptureInteraction(
  MpActor& actor, MpObjectReference& target, const std::string& name,
  MpObjectReference& source, const QuestJournal::CaptureContext& snapshot)
{
  snapshot.Validate(actor);
  auto& world = *actor.GetParent();
  const auto targetLifetime = world.LookupFormByIdNoLoad(target.GetFormId());
  const auto sourceLifetime = world.LookupFormByIdNoLoad(source.GetFormId());
  const auto targetEpoch = target.GetWorldInstanceEpoch();
  const auto sourceEpoch = source.GetWorldInstanceEpoch();
  const auto context = ReadInteraction(&actor, target, name, source);
  if (!snapshot.ReferenceInitialized(actor, context.target))
    throw std::runtime_error(
      "Campaign interaction requires reference initialization");
  auto result = InteractionPayload(actor, target, name, source, context);
  snapshot.Validate(actor);
  if (world.LookupFormByIdNoLoad(target.GetFormId()) != targetLifetime ||
      world.LookupFormByIdNoLoad(source.GetFormId()) != sourceLifetime ||
      target.GetWorldInstanceEpoch() != targetEpoch ||
      source.GetWorldInstanceEpoch() != sourceEpoch)
    throw std::runtime_error("Campaign capture endpoint changed");
  return result;
}

void QuestScriptRuntime::ValidateInteraction(
  MpActor& actor, const QuestJobState::Interaction& event)
{
  auto* world = actor.GetParent();
  if (!world || actor.IsDeleted() ||
      world->LookupFormByIdNoLoad(actor.GetFormId()).get() != &actor)
    throw std::runtime_error("Campaign interaction actor is unavailable");
  const auto targetForm = world->LookupFormByIdNoLoad(
    FormDesc::FromString(event.targetReference).ToFormId(world->espmFiles));
  const auto sourceForm = world->LookupFormByIdNoLoad(
    FormDesc::FromString(event.sourceReference).ToFormId(world->espmFiles));
  auto* target = targetForm ? targetForm->AsObjectReference() : nullptr;
  auto* source = sourceForm ? sourceForm->AsObjectReference() : nullptr;
  if (!target || !source ||
      CaptureInteraction(actor, *target, event.name, *source) != event)
    throw std::runtime_error("Saved campaign interaction binding changed");
  if (QuestJournal::HasActiveTransaction()) {
    QuestJournal::ReadInventory(actor, *target);
    // A visiting player is the exact initiating actor, not a bound campaign
    // inventory target. Its script argument is still the owner's PlayerRef.
    if (FormDesc::FromString(event.source).ToFormId(world->espmFiles) != 0x14)
      QuestJournal::ReadInventory(actor, *source);
  }
}

QuestJobState::ReferenceLoad QuestScriptRuntime::CaptureReferenceLoad(
  MpActor& actor, MpObjectReference& target)
{
  auto* world = actor.GetParent();
  if (!world || actor.IsDeleted() || target.GetParent() != world ||
      target.IsDeleted() ||
      world->LookupFormByIdNoLoad(actor.GetFormId()).get() != &actor ||
      world->LookupFormByIdNoLoad(target.GetFormId()).get() != &target ||
      !target.SharesWorldInstance(actor) ||
      &QuestJournal::Owner(actor) != &actor)
    throw std::runtime_error("Campaign load requires its registered owner");
  const auto [owner, original] = CampaignReferenceBinding::Context(target);
  if (owner != &actor)
    throw std::runtime_error("Reference load belongs to another campaign");
  return { FormDesc::FromFormId(original, world->espmFiles).ToString(),
           target.GetChangeForm().formDesc.ToString(),
           ReferenceTemplates(target) };
}

void QuestScriptRuntime::ValidateReferenceLoad(
  MpActor& actor, const QuestJobState::ReferenceLoad& load)
{
  auto* world = actor.GetParent();
  if (!world || actor.IsDeleted() ||
      world->LookupFormByIdNoLoad(actor.GetFormId()).get() != &actor)
    throw std::runtime_error("Campaign load owner is unavailable");
  const auto targetForm = world->LookupFormByIdNoLoad(
    FormDesc::FromString(load.reference).ToFormId(world->espmFiles));
  auto* target = targetForm ? targetForm->AsObjectReference() : nullptr;
  if (!target || CaptureReferenceLoad(actor, *target) != load)
    throw std::runtime_error("Saved campaign load binding changed");
  if (QuestJournal::HasActiveTransaction())
    QuestJournal::ReadInventory(actor, *target);
}

namespace {
struct PlayerDialogueRecord
{
  uint32_t topic = 0, quest = 0, branch = 0, rootTopic = 0;
  espm::SharedDialogueResponse shared;
  std::vector<uint32_t> links;
  bool topLevel = false, invisibleContinue = false, sayOnce = false;
  uint32_t nextInfo = 0, nextTopic = 0;
  std::optional<espm::DialogueEndFragment> end;
};

uint32_t PrivateNpcInReach(MpActor& actor, MpActor& speaker)
{
  auto& owner = QuestJournal::Owner(actor);
  if (actor.GetWorldInstance().empty() || actor.GetProfileId() < 0 ||
      speaker.GetProfileId() >= 0 || actor.IsDead() || actor.IsDisabled() ||
      speaker.IsDead() || speaker.IsDisabled() || speaker.IsDeleted() ||
      !actor.SharesWorldInstance(speaker) ||
      !(actor.GetCellOrWorld() == speaker.GetCellOrWorld()) ||
      !((actor.GetPos() - speaker.GetPos()).SqrLength() <= 256.f * 256.f))
    throw std::runtime_error(
      "Player and actor must be together in their private cell");
  auto& world = *actor.GetParent();
  auto frame = world.GetEspm().GetBrowser().LookupById(
    actor.GetCellOrWorld().ToFormId(world.espmFiles));
  if (!frame.rec || frame.rec->IsDeleted() || frame.rec->GetType() != "CELL")
    throw std::runtime_error(
      "Private actor interaction requires an interior cell");
  const auto [bound, original] = CampaignReferenceBinding::Context(speaker);
  if (bound != &owner || !original ||
      &CampaignReferenceBinding::Resolve(actor, original) != &speaker)
    throw std::runtime_error("Actor has no matching private identity");
  return original;
}

uint16_t RequireOwningQuestStageFragment(const FunctionInfo& body);

uint16_t OriginalDialogueStage(WorldState& world,
                               const espm::DialogueEndFragment& end)
{
  auto* storage = world.GetScriptStorage();
  if (!storage)
    throw std::runtime_error("Player dialogue requires original scripts");
  const auto pex = ReadCampaignPex(*storage, end.script.name);
  const auto& def = pex->objectTable.front();
  if (Lower(def.parentClassName) != "topicinfo" || !def.autoStateName.empty())
    throw std::runtime_error("Unsupported original dialogue script class");
  const FunctionInfo* body = nullptr;
  for (const auto& state : def.states) {
    if (!state.name.empty())
      continue;
    for (const auto& fn : state.functions) {
      if (Lower(fn.name) == Lower(end.function)) {
        if (body)
          throw std::runtime_error("Ambiguous original player INFO fragment");
        body = &fn.function;
      }
    }
  }
  if (!body)
    throw std::runtime_error("Missing original player INFO fragment");
  return RequireOwningQuestStageFragment(*body);
}

// Any other potentially applicable INFO makes the engine's ordering relevant.
// A different speaker in an unconditional positive GetIsID conjunction proves
// that line cannot win. An OR, malformed CTDA or aliased target is
// inconclusive.
bool RequiresDifferentSpeaker(const espm::LookupResult& info, uint32_t speaker,
                              WorldState& world)
{
  bool different = false, conjunction = true;
  espm::RecordHeaderAccess::IterateFields(
    info.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "CTDA", 4))
        return;
      if (size != sizeof(espm::CTDA)) {
        conjunction = false;
        return;
      }
      espm::CTDA c;
      std::memcpy(&c, data, size);
      if (c.operatorFlag & 1)
        conjunction = false;
      if (c.operatorFlag || c.functionIndex != 72 ||
          c.comparisonValue != 1.f ||
          c.runOnType != espm::CTDA::RunOnTypeFlags::Subject || c.reference)
        return;
      const auto params = c.GetDefaultData();
      if (!params.firstParameter || params.secondParameter)
        return;
      const auto expected = info.ToGlobalId(params.firstParameter);
      const auto rec = world.GetEspm().GetBrowser().LookupById(expected);
      if (rec.rec && !rec.rec->IsDeleted() && rec.rec->GetType() == "NPC_" &&
          expected != speaker)
        different = true;
    },
    world.GetEspmCache());
  return different && conjunction;
}

PlayerDialogueRecord ReadPlayerDialogue(MpActor& actor, MpActor& speaker,
                                        uint32_t id, bool visibleChoice = true)
{
  auto& world = *actor.GetParent();
  auto& browser = world.GetEspm().GetBrowser();
  auto lookup = [&](uint32_t form, const char* expected) {
    const auto rec = browser.LookupById(form);
    if (!rec.rec || rec.rec->IsDeleted() || (rec.rec->GetFlags() & 0x1000) ||
        rec.rec->GetType().ToString() != expected)
      throw std::runtime_error("Invalid original player dialogue record");
    return rec;
  };
  auto fields = [&](const espm::LookupResult& rec, auto visit) {
    espm::RecordHeaderAccess::IterateFields(
      rec.rec,
      [&](const char* tag, uint32_t size, const char* data) {
        visit(std::string_view(tag, 4), size, data);
      },
      world.GetEspmCache());
  };
  const auto word = [](const char* bytes, uint32_t size) {
    if (size != 4)
      throw std::runtime_error("Invalid player dialogue field size");
    uint32_t value;
    std::memcpy(&value, bytes, 4);
    return value;
  };
  // Require the only eligible INFO, ordinary custom player topic, top-level
  // branch and exact source ownership. A condition on another response cannot
  // silently change which original line the player was eligible to choose.
  const auto info = lookup(id, "INFO");
  PlayerDialogueRecord result;
  result.quest = RecordOwningQuest(info, world);
  for (const auto* group : browser.GetParentGroupsEnsured(info.rec)) {
    uint32_t raw;
    if (group->GetParentDIAL(raw))
      result.topic = info.ToGlobalId(raw);
  }
  const auto& siblings = browser.PlayerTopicInfos(result.topic);
  if (siblings.empty() || siblings.size() > 128 ||
      std::find(siblings.begin(), siblings.end(), id) == siblings.end())
    throw std::runtime_error("Invalid original player response membership");
  for (const auto sibling : siblings) {
    if (sibling != id &&
        !RequiresDifferentSpeaker(lookup(sibling, "INFO"), speaker.GetBaseId(),
                                  world))
      throw std::runtime_error(
        "Ambiguous original player responses for this speaker");
  }
  const auto topic = lookup(result.topic, "DIAL");
  auto words = [&](const espm::LookupResult& rec,
                   const std::set<std::string_view>& numeric,
                   const std::set<std::string_view>& harmless) {
    std::map<std::string, uint32_t> values;
    fields(rec, [&](auto tag, auto size, const char* data) {
      if (numeric.count(tag)) {
        if (!values.emplace(std::string(tag), word(data, size)).second)
          throw std::runtime_error("Duplicate player dialogue field");
      } else if (!harmless.count(tag))
        throw std::runtime_error("Unsupported player dialogue field");
    });
    return values;
  };
  // Keys must outlive the transient decompressed record views.
  const auto tv =
    words(topic, { "QNAM", "BNAM", "TIFC", "DATA", "SNAM", "FULL" },
          { "PNAM", "EDID" });
  if ((visibleChoice && (!tv.count("FULL") || !tv.at("FULL"))) ||
      tv.at("DATA") || tv.at("TIFC") != siblings.size() ||
      tv.at("SNAM") != 0x54535543 ||
      topic.ToGlobalId(tv.at("QNAM")) != result.quest)
    throw std::runtime_error("Unsupported original player topic");
  result.branch = topic.ToGlobalId(tv.at("BNAM"));
  const auto branch = lookup(result.branch, "DLBR");
  const auto bv =
    words(branch, { "QNAM", "TNAM", "DNAM", "SNAM" }, { "EDID" });
  if (branch.ToGlobalId(bv.at("QNAM")) != result.quest || bv.at("TNAM") ||
      bv.at("DNAM") > 1 || !bv.at("SNAM"))
    throw std::runtime_error("Unsupported original dialogue branch");
  result.topLevel = bv.at("DNAM") == 1;
  result.rootTopic = branch.ToGlobalId(bv.at("SNAM"));

  const auto quest = lookup(result.quest, "QUST");
  bool prefix = true;
  fields(quest, [&](auto tag, auto size, const char* data) {
    if (tag == "INDX" || tag == "QOBJ" || tag == "ANAM")
      prefix = false;
    if (prefix && tag == "QTGL") {
      // Quest text globals supply journal substitutions, not dialogue predicates.
      lookup(quest.ToGlobalId(word(data, size)), "GLOB");
      return;
    }
    if (prefix && tag != "EDID" && tag != "VMAD" && tag != "FULL" &&
        tag != "DNAM" && tag != "FLTR" && tag != "NEXT")
      throw std::runtime_error("Unsupported quest-wide dialogue conditions");
  });
  const auto saved = QuestJournal::Get(actor, result.quest);
  if (saved.at("running") != true)
    throw std::runtime_error("Player dialogue quest is not running");
  if (!QuestJournal::OriginallyStarted(actor, result.quest))
    QuestJournal::RequireAdapter(actor, result.quest);
  QuestVmState vm(QuestJournal::ScriptState(actor), {}, {});
  std::vector<CampaignCondition> predicates;
  bool matchedSpeaker = false, matchedStage = false, flags = false;
  size_t responses = 0, texts = 0;
  fields(info, [&](auto tag, auto size, const char* data) {
    if (tag == "CTDA") {
      espm::CTDA c;
      if (size != sizeof(c))
        throw std::runtime_error("Malformed dialogue condition");
      std::memcpy(&c, data, size);
      const auto params = c.GetDefaultData();
      const bool playerItemCount = c.functionIndex == 47 &&
        c.runOnType == espm::CTDA::RunOnTypeFlags::Reference &&
        info.ToGlobalId(c.reference) == 0x14;
      const bool subject = c.runOnType == espm::CTDA::RunOnTypeFlags::Subject &&
        !c.reference;
      if ((c.operatorFlag & 0x1f) || (!subject && !playerItemCount) ||
          params.secondParameter || !params.firstParameter)
        throw std::runtime_error("Unsupported player response condition");
      const auto target = info.ToGlobalId(params.firstParameter);
      if (c.functionIndex == 72) {
        lookup(target, "NPC_");
        if (matchedSpeaker || c.operatorFlag || c.comparisonValue != 1.f ||
            speaker.GetBaseId() != target)
          throw std::runtime_error("Player response has a different speaker");
        matchedSpeaker = true;
      } else {
        if (c.functionIndex == 58 && target == result.quest)
          matchedStage = true;
        else if (c.functionIndex != 74 && !playerItemCount)
          throw std::runtime_error("Unsupported player response predicate");
        predicates.push_back(CampaignCondition::Compile(
          c, [&](uint32_t raw) { return info.ToGlobalId(raw); }));
      }
    } else if (tag == "VMAD") {
      if (result.end)
        throw std::runtime_error("Duplicate player INFO VMAD");
      result.end = espm::DialogueEndFragment::Parse(
        reinterpret_cast<const uint8_t*>(data), size);
    } else if (tag == "TCLT") {
      const auto raw = word(data, size);
      if (!raw || result.links.size() >= 64)
        throw std::runtime_error("Invalid player dialogue topic links");
      result.links.push_back(info.ToGlobalId(raw));
    } else if (tag == "ENAM") {
      const auto bits = word(data, size);
      if (flags || (bits != 0 && bits != 0x40 && bits != 0x44))
        throw std::runtime_error("Unsupported player INFO flags or timer");
      result.invisibleContinue = (bits & 0x40) != 0;
      result.sayOnce = (bits & 4) != 0;
      if (result.sayOnce && CampaignDialogueHistory::Completed(actor, id))
        throw std::runtime_error("Original response was already completed");
      flags = true;
    } else if (tag == "CNAM") {
      if (size != 1 || *data)
        throw std::runtime_error("Unsupported INFO favor level");
    } else if (tag == "DNAM") {
      result.shared = espm::SharedDialogueResponse::Read(browser, info,
                                                         world.GetEspmCache());
    } else if (tag == "TRDT") {
      if (size != 24 || responses != texts || ++responses > 64)
        throw std::runtime_error("Malformed player response list");
    } else if (tag == "NAM1") {
      if (!word(data, size) || responses != ++texts)
        throw std::runtime_error("Missing localized player response");
    } else if (tag != "NAM2" && tag != "NAM3")
      throw std::runtime_error("Unsupported player INFO field");
  });
  if ((!responses && !result.shared.info) || texts != responses || !flags ||
      !matchedSpeaker || !matchedStage ||
      !CampaignCondition::Evaluate(
        predicates,
        { actor,
          result.quest,
          [&](uint32_t global) {
            const auto rec = lookup(global, "GLOB");
            const auto value = vm.GetGlobal(
              FormDesc::FromFormId(global, world.espmFiles).ToString());
            return value ? *value : GlobalDefault(rec, world);
          },
          {},
          {} }))
    throw std::runtime_error("Original player dialogue is ineligible");
  if (result.end &&
      saved.at("stage").get<uint32_t>() >=
        OriginalDialogueStage(world, *result.end))
    throw std::runtime_error("Player INFO requires a forward quest stage");
  return result;
}

// A single invisible continuation has two original NPC replies and one
// player choice. Only a unique, unlinked stage-ending target can be folded.
void ResolveDialogueContinuation(MpActor& actor, MpActor& speaker,
                                 PlayerDialogueRecord& source)
{
  if (!source.invisibleContinue) return;
  if (source.end || source.links.size() != 1)
    throw std::runtime_error("Unsupported invisible dialogue continuation");
  const auto topic = source.links.front();
  const auto& infos = actor.GetParent()->GetEspm().GetBrowser().PlayerTopicInfos(topic);
  if (infos.size() != 1)
    throw std::runtime_error("Invisible continuation requires one original response");
  const auto child = ReadPlayerDialogue(actor, speaker, infos.front(), false);
  if (child.quest != source.quest || child.topic != topic || child.topLevel ||
      child.rootTopic != topic || !child.links.empty() || !child.end ||
      child.invisibleContinue || child.shared.info)
    throw std::runtime_error("Unsupported linked dialogue stage");
  source.nextInfo = infos.front();
  source.nextTopic = topic;
  source.end = child.end;
}

PlayerDialogueRecord PlayerDialoguePath(MpActor& actor, MpActor& speaker,
                                        const std::vector<uint32_t>& history)
{
  if (history.empty() || history.size() > 12)
    throw std::runtime_error("Invalid player dialogue path");
  std::optional<PlayerDialogueRecord> previous;
  std::set<uint32_t> seen;
  for (const auto id : history) {
    auto current = ReadPlayerDialogue(actor, speaker, id);
    ResolveDialogueContinuation(actor, speaker, current);
    if (!current.topLevel || !seen.insert(id).second ||
        (previous ? previous->end || previous->branch != current.branch ||
             std::find(previous->links.begin(), previous->links.end(),
                       current.topic) == previous->links.end()
                  : current.topic != current.rootTopic))
      throw std::runtime_error(
        "Player response is outside the authored choice path");
    previous = std::move(current);
  }
  return *previous;
}

// Verify the authored function's data flow before giving the original quest
// its transaction-scoped permission. The numeric stage comes only from PEX
// and the ordinary SetStage VM native still runs the original quest fragment.
uint16_t RequireOwningQuestStageFragment(const FunctionInfo& body)
{
  if (body.IsNative() || body.IsGlobal() || Lower(body.returnType) != "none" ||
      body.params.size() != 1 ||
      Lower(body.params.front().type) != "objectreference")
    throw std::runtime_error("Unsupported dialogue end fragment signature");
  const auto& code = body.code.instructions;
  auto symbol = [](const VarValue& var) -> std::string {
    if (var.GetType() != VarValue::kType_Identifier &&
        var.GetType() != VarValue::kType_String)
      return {};
    return Lower(static_cast<const char*>(var));
  };
  auto local = [&](const VarValue& var, const char* type) {
    const auto key = symbol(var);
    return !key.empty() &&
      std::any_of(body.locals.begin(), body.locals.end(),
                  [&](const auto& def) {
                    return Lower(def.name) == key && Lower(def.type) == type;
                  });
  };
  auto integer = [](const VarValue& var, int exact) {
    return var.GetType() == VarValue::kType_Integer &&
      static_cast<int>(var) == exact;
  };
  size_t n = 0;
  if (code.size() >= 2 && code[0].op == FunctionCode::kOp_Cast &&
      code[0].args.size() == 2 && local(code[0].args[0], "actor") &&
      symbol(code[0].args[1]) == Lower(body.params.front().name) &&
      code[1].op == FunctionCode::kOp_Assign && code[1].args.size() == 2 &&
      local(code[1].args[0], "actor") &&
      symbol(code[1].args[1]) == symbol(code[0].args[0]))
    n = 2;
  if (code.size() != n + 2)
    throw std::runtime_error("Unsupported operations in player INFO fragment");
  const auto& get = code[n];
  const auto& set = code[n + 1];
  if (get.op != FunctionCode::kOp_CallMethod || get.args.size() != 4 ||
      symbol(get.args[0]) != "getowningquest" ||
      symbol(get.args[1]) != "self" || !local(get.args[2], "quest") ||
      !integer(get.args[3], 0) || set.op != FunctionCode::kOp_CallMethod ||
      set.args.size() != 5 || symbol(set.args[0]) != "setstage" ||
      symbol(set.args[1]) != symbol(get.args[2]) ||
      !local(set.args[2], "bool") || !integer(set.args[3], 1) ||
      set.args[4].GetType() != VarValue::kType_Integer ||
      static_cast<int>(set.args[4]) < 0 ||
      static_cast<int>(set.args[4]) > 65535)
    throw std::runtime_error(
      "Player INFO requires original GetOwningQuest().SetStage(literal)");
  return static_cast<uint16_t>(static_cast<int>(set.args[4]));
}
}

Json QuestScriptRuntime::PlayerDialogueChoices(
  MpActor& actor, MpActor& speaker, const std::vector<uint32_t>& completed)
{
  PrivateNpcInReach(actor, speaker);
  auto& browser = actor.GetParent()->GetEspm().GetBrowser();
  Json choices = Json::array();
  QuestJournal::Atomic(actor, [&] {
    std::optional<PlayerDialogueRecord> previous;
    std::vector<uint32_t> candidates;
    if (completed.empty()) {
      candidates = browser.PlayerDialogueRoots(speaker.GetBaseId());
    } else {
      previous = PlayerDialoguePath(actor, speaker, completed);
      if (previous->end || completed.size() >= 12)
        return;
      for (auto topic : previous->links) {
        const auto& infos = browser.PlayerTopicInfos(topic);
        if (infos.size() > 128) continue;
        for (const auto info : infos) {
          if (std::find(completed.begin(), completed.end(), info) ==
              completed.end())
            candidates.push_back(info);
        }
      }
    }
    for (auto id : candidates) {
      std::optional<PlayerDialogueRecord> item;
      try {
        item = ReadPlayerDialogue(actor, speaker, id);
        ResolveDialogueContinuation(actor, speaker, *item);
      } catch (const std::exception&) {
        continue; // Unsupported or ineligible choices never enter the offer.
      }
      if (!item->topLevel || (previous ? item->branch != previous->branch
                   : item->topic != item->rootTopic))
        continue;
      if (choices.size() >= 64)
        throw std::runtime_error("Too many player dialogue choices");
      Json choice = { { "info", id }, { "topic", item->topic } };
      if (item->shared.info)
        choice["sharedResponse"] = true;
      if (item->nextInfo)
        choice["linkedReply"] = true;
      choices.push_back(std::move(choice));
    }
  });
  return choices;
}

QuestScriptRuntime::DialogueTurn QuestScriptRuntime::CapturePlayerDialogue(
  MpActor& actor, MpActor& speaker, std::vector<uint32_t> history)
{
  if (history.empty() || history.size() > 12)
    throw std::invalid_argument("Invalid player conversation depth");
  auto snapshot = QuestJournal::CaptureReadContext(actor);
  auto& world = *actor.GetParent();
  const auto who = world.LookupFormByIdNoLoad(actor.GetFormId());
  const auto npc = world.LookupFormByIdNoLoad(speaker.GetFormId());
  const auto epoch = speaker.GetWorldInstanceEpoch();
  const auto original = PrivateNpcInReach(actor, speaker);
  auto validate = [who, npc, original, epoch, history] {
    auto& actor = *who->AsActor();
    auto& speaker = *npc->AsActor();
    if (speaker.GetWorldInstanceEpoch() != epoch ||
        PrivateNpcInReach(actor, speaker) != original)
      throw std::runtime_error("Player dialogue binding changed");
    QuestJournal::ReadReference(actor, speaker);
    return PlayerDialoguePath(actor, speaker, history);
  };
  PlayerDialogueRecord turn;
  QuestJournal::Atomic(actor, [&] { turn = validate(); });
  const bool scripted = turn.end.has_value();
  snapshot.Validate(actor);
  return {
    turn.topic, turn.shared.info, turn.shared.lines, turn.nextInfo, turn.nextTopic,
    [snapshot, who, validate, scripted, original, id = history.back(),
     used = false]() mutable -> std::shared_ptr<const SaveReceipt> {
      if (used)
        throw std::runtime_error("Player dialogue end already consumed");
      used = true;
      auto& actor = *who->AsActor();
      snapshot.Validate(actor);
      if (!scripted) {
        QuestJournal::Atomic(actor, [&] { validate(); });
        return {};
      }
      return QuestJournal::AtomicDurable(actor, [&] {
        const auto current = validate();
        QuestJournal::AuthorizeDialogueFragment(actor, current.quest);
        auto& world = *actor.GetParent();
        const auto record =
          world.GetEspm().GetBrowser().LookupById(current.quest);
        const auto metadata =
          espm::QuestScriptData::Read(record.rec, world.GetEspmCache());
        if (current.sayOnce) CampaignDialogueHistory::Complete(actor, id);
        const PlayerDialogueEnd end{ current.nextInfo ? current.nextInfo : id,
                                     original, current.end.value() };
        Execute(actor, current.quest, 0, metadata, LoadCampaignScripts(world),
                0, nullptr, 0, nullptr, {}, false, {}, {}, {}, nullptr,
                nullptr, Pickup::None, {}, &end);
      });
    }
  };
}

bool QuestScriptRuntime::ExecuteStage(MpActor& actor, uint32_t questId,
                                      uint16_t stage)
{
  if (!actor.GetParent())
    throw std::runtime_error("Unregistered campaign actor");
  auto& world = *actor.GetParent();
  const auto record = world.GetEspm().GetBrowser().LookupById(questId);
  const auto metadata =
    espm::QuestScriptData::Read(record.rec, world.GetEspmCache());
  return ExecuteStage(actor, questId, stage, metadata,
                      LoadCampaignScripts(world));
}

bool QuestScriptRuntime::ExecuteStage(
  MpActor& actor, uint32_t questId, uint16_t stage,
  const espm::QuestScriptData& metadata,
  const std::vector<PexScript::Lazy>& scripts)
{
  return Execute(actor, questId, stage, metadata, scripts);
}

void QuestScriptRuntime::ExecuteReferenceLoad(MpActor& actor,
                                              uint32_t original)
{
  if (!actor.GetParent())
    throw std::runtime_error("Unregistered campaign actor");
  ExecuteReferenceLoad(actor, original,
                       LoadCampaignScripts(*actor.GetParent()));
}

void QuestScriptRuntime::ExecuteReferenceLoad(
  MpActor& actor, uint32_t original,
  const std::vector<PexScript::Lazy>& scripts)
{
  if (!original || original == 0x14 || original >= 0xff000000)
    throw std::invalid_argument("Expected a static campaign reference");
  Execute(actor, 0, 0, {}, scripts, original);
}

void QuestScriptRuntime::CollectMiscItem(
  MpActor& actor, MpObjectReference& target, bool defaultOnly,
  const std::function<bool()>& guestPickup)
{
  const auto context = ReadInteraction(&actor, target, "OnActivate", actor);
  if ((&QuestJournal::Owner(actor) != &actor) != bool(guestPickup) ||
      context.source != 0x14 || (guestPickup && defaultOnly))
    throw std::runtime_error(
      "Private pickup requires the collecting campaign owner");
  Execute(actor, 0, 0, {}, LoadCampaignScripts(*actor.GetParent()),
          context.target, "OnActivate", context.source, nullptr, {}, false, {},
          {}, {}, nullptr, nullptr,
          defaultOnly ? Pickup::DefaultOnly : Pickup::Activate, guestPickup);
}

std::shared_ptr<const SaveReceipt> QuestScriptRuntime::KillPrivateActor(
  MpActor& player, MpActor& target, float previousHealth)
{
  const auto original = PrivateNpcInReach(player, target);
  auto& owner = QuestJournal::Owner(player);
  auto& world = *player.GetParent();
  const bool ordinary = EvaluateTemplate<espm::NPC_::UseBaseData>(
    &world, target.GetBaseId(), target.GetTemplateChain(),
    [&](const auto& record, const auto& npc) {
      std::optional<uint32_t> flags;
      espm::RecordHeaderAccess::IterateFields(record.rec,
        [&](const char* tag, uint32_t size, const char* bytes) {
          if (std::memcmp(tag, "ACBS", 4)) return;
          if (flags || size != 24) throw std::runtime_error("Invalid actor base death flags");
          uint32_t raw;
          std::memcpy(&raw, bytes, 4);
          flags = raw;
        }, world.GetEspmCache());
      // Female, Respawn and Auto-calc stats do not alter first-death
      // dispatch. An original cell reset is a distinct occurrence.
      return flags && !(*flags & ~0x19u) && !npc.isEssential && !npc.isProtected;
    });
  if (!ordinary)
    throw std::runtime_error("Private lethal hit requires ordinary actor death flags");
  const auto visit = &player == &owner ? WorldState::GuestPickupCheck{} :
    world.CaptureGuestPickup(player, owner);
  if (&player != &owner && !visit)
    throw std::runtime_error("Private death requires a released party visitor");
  const auto epoch = target.GetWorldInstanceEpoch();
  auto current = [&] {
    return (!visit || visit()) && target.GetWorldInstanceEpoch() == epoch &&
      target.GetActorValues().healthPercentage == previousHealth &&
      PrivateNpcInReach(player, target) == original;
  };
  const auto previous = target.GetActorValues();
  const auto receipt = QuestJournal::AtomicDurable(player, [&] {
    QuestJournal::StagePrivateDeath(player, target, current);
    Execute(player, 0, 0, {}, LoadCampaignScripts(world), original, "OnDeath", 0x14,
            nullptr, {}, false, {}, {}, {}, nullptr, nullptr, Pickup::None, {}, nullptr, current);
  });
  // Notification reentry cannot roll back a sealed physical death or repeat
  // its original script. A replacement projection includes the corpse state.
  try {
    target.NotifyCampaignDeath(player, previous);
  } catch (const std::exception& error) {
    world.logger->error("Private death notification failed: {}", error.what());
  }
  return receipt;
}

void QuestScriptRuntime::ValidateNonlethalPlayerHit(MpActor& player,
                                                    MpActor& target)
{
  const auto original = PrivateNpcInReach(player, target);
  auto& owner = QuestJournal::Owner(player);
  auto& world = *player.GetParent();
  const auto visit = &player == &owner
    ? WorldState::GuestPickupCheck{}
    : world.CaptureGuestPickup(player, owner);
  if (&player != &owner && (!visit || !visit()))
    throw std::runtime_error("Private hit requires a released party visitor");
  Execute(player, 0, 0, {}, LoadCampaignScripts(world), original, "OnHit",
          0x14);
  if ((visit && !visit()) || PrivateNpcInReach(player, target) != original)
    throw std::runtime_error(
      "Private combat actor or party changed during hit validation");
}

void QuestScriptRuntime::ExecuteReferenceEvent(MpObjectReference& target,
                                               const char* eventName,
                                               const VarValue* arguments,
                                               size_t count)
{
  // Validate ingress before loading scripts, including for unsupported events.
  ReadReferenceEvent(target, eventName, arguments, count);
  ExecuteReferenceEvent(target, eventName, arguments, count,
                        LoadCampaignScripts(*target.GetParent()));
}

void QuestScriptRuntime::ExecuteReferenceEvent(
  MpObjectReference& target, const char* eventName, const VarValue* arguments,
  size_t count, const std::vector<PexScript::Lazy>& scripts)
{
  const auto context = ReadReferenceEvent(target, eventName, arguments, count);
  Execute(*context.actor, 0, 0, {}, scripts, context.target, eventName,
          context.source);
}

void QuestScriptRuntime::ExecuteJobSegment(
  MpActor& actor, QuestJobState::Job& job,
  const espm::QuestScriptData& metadata,
  const std::vector<PexScript::Lazy>& scripts,
  std::optional<QuestJobState::Completion> completion, bool fixtureAwait,
  const std::map<uint32_t, espm::QuestScriptData>& overrides,
  const std::string& contentManifest, const QuestJobClock& clock,
  std::optional<QuestJobTimerAnchor>* timerAnchor)
{
  if (timerAnchor)
    timerAnchor->reset();
  QuestJournal::RequireJobExecution(actor, job);
  const auto jobs = QuestJournal::JobState(actor);
  const auto* selected = jobs.FindLive(job.id);
  if (!selected || selected->generation != job.generation)
    throw std::runtime_error("Quest job does not own this execution segment");
  const auto& current = job.Current();
  auto& world = *actor.GetParent();
  const auto id = current.quest.empty()
    ? 0
    : FormDesc::FromString(current.quest).ToFormId(world.espmFiles);
  uint32_t target = 0, source = 0;
  const char* name = nullptr;
  if (job.kind == QuestJobState::Kind::Interaction) {
    if (!job.interaction)
      throw std::runtime_error("Interaction job has no saved payload");
    ValidateInteraction(actor, *job.interaction);
    target =
      FormDesc::FromString(job.interaction->target).ToFormId(world.espmFiles);
    source =
      FormDesc::FromString(job.interaction->source).ToFormId(world.espmFiles);
    name = job.interaction->name.c_str();
  } else if (job.kind == QuestJobState::Kind::ReferenceLoad) {
    if (!job.referenceLoad)
      throw std::runtime_error("Reference load job has no saved payload");
    ValidateReferenceLoad(actor, *job.referenceLoad);
    target = FormDesc::FromString(job.referenceLoad->target)
               .ToFormId(world.espmFiles);
  }
  Execute(actor, id, current.stage, metadata, scripts, target, name, source,
          &job, completion, fixtureAwait, overrides, contentManifest, clock,
          timerAnchor);
  QuestJournal::CompleteAdmissionCapture(actor, job);
}

bool QuestScriptRuntime::Execute(
  MpActor& actor, uint32_t questId, uint16_t stage,
  const espm::QuestScriptData& metadata,
  const std::vector<PexScript::Lazy>& scripts, uint32_t loadedReference,
  const char* referenceEvent, uint32_t eventSource, QuestJobState::Job* job,
  std::optional<QuestJobState::Completion> completion, bool fixtureAwait,
  const std::map<uint32_t, espm::QuestScriptData>& overrides,
  const std::string& contentManifest, const QuestJobClock& clock,
  std::optional<QuestJobTimerAnchor>* timerAnchor, StartupProbe* startup,
  Pickup pickup, const std::function<bool()>& guestPickup,
  const PlayerDialogueEnd* dialogue, const std::function<bool()>& death)
{
  if (!actor.GetParent())
    throw std::runtime_error("Unregistered campaign actor");
  auto& world = *actor.GetParent();
  const auto record = world.GetEspm().GetBrowser().LookupById(questId);
  if (!loadedReference && (!record.rec || record.rec->GetType() != "QUST"))
    throw std::invalid_argument("Expected quest record");
  // deque keeps this frame stable when a native queues its child. All frames
  // share one VM heap and the root's budgets and pending inventory events.
  auto* work = job ? &job->Current() : nullptr;
  auto readMetadata = [&](uint32_t id) {
    if (const auto found = overrides.find(id); found != overrides.end())
      return found->second;
    if (id == questId)
      return metadata;
    const auto target = world.GetEspm().GetBrowser().LookupById(id);
    if (!target.rec || target.rec->IsDeleted() ||
        target.rec->GetType() != "QUST")
      throw std::invalid_argument("Expected a live quest record");
    return espm::QuestScriptData::Read(target.rec, world.GetEspmCache());
  };
  bool changed = false;
  const auto run = [&] {
    MpObjectReference* loaded = nullptr;
    if (loadedReference) {
      loaded = &CampaignReferenceBinding::Resolve(actor, loadedReference);
      // Read tracking guards the physical copy's lifetime and phase even
      // when a load handler only changes script variables.
      QuestJournal::ReadInventory(actor, *loaded);
      if (referenceEvent) {
        if (!QuestJournal::ReferenceInitialized(actor, loadedReference))
          throw std::runtime_error(
            "Campaign interaction requires reference initialization");
        if (eventSource != 0x14) {
          auto& source = CampaignReferenceBinding::Resolve(actor, eventSource);
          QuestJournal::ReadInventory(actor, source);
        }
      }
    }
    VirtualMachine vm(scripts, startup ? startup->birthScripts : nullptr);
    PapyrusDebug::RegisterCampaignUserLogs(
      vm, QuestJournal::Owner(actor).GetFormId(), world.logger);
    vm.SetStrictExecution(true);
    vm.prepareEventBody = [&](const Object& object, const char* event,
                              FunctionInfo& fn) {
      CampaignModelMotion::Prepare(vm, object, event, fn);
    };
    if (startup)
      vm.SetUnboundMemberObserver([&](IGameObject& receiver, const char* type,
                                      const char* name, auto kind,
                                      size_t arity) {
        DiagnoseUnboundMember(vm, receiver, type, name, kind, arity);
      });
    bool managedFragment = false;
    if (job)
      vm.RestoreExecutionBudget(job->instructions);
    if (fixtureAwait) {
      if (!job)
        throw std::runtime_error("Fixture await requires a durable job");
      vm.RegisterFunction(
        "FixtureAwait", "AwaitBool", FunctionType::GlobalFunction,
        [&](VarValue, std::vector<VarValue> args) -> VarValue {
          if (args.size() != 1 || args[0].GetType() != VarValue::kType_String)
            throw std::invalid_argument("Fixture await requires a string key");
          const std::string key = static_cast<const char*>(args[0]);
          if (!managedFragment || key.empty() || key.size() > 128 ||
              job->nextOperation > QuestJobState::MaxOperations)
            throw std::runtime_error("Quest await limit exceeded");
          work->token = job->NextToken();
          ++job->nextOperation;
          work->awaitKey = key;
          work->awaitKind = "bool";
          vm.RequestSuspension(work->token, "Bool");
        });
    }
    // The shared server has no global menu pause. Both elapsed-time natives
    // therefore use continuous server time; game-calendar waits stay blocked.
    // Do not register ordinary PapyrusUtility's non-durable Promise timers.
    for (const auto* name : { "Wait", "WaitMenuMode" }) {
      vm.RegisterFunction(
        "Utility", name, FunctionType::GlobalFunction,
        [&, name](VarValue, std::vector<VarValue> args) -> VarValue {
          if (args.size() != 1 || args[0].promise ||
              (args[0].GetType() != VarValue::kType_Float &&
               args[0].GetType() != VarValue::kType_Integer))
            throw std::invalid_argument("Utility wait requires one number");
          const double seconds = args[0].GetType() == VarValue::kType_Integer
            ? static_cast<double>(static_cast<int32_t>(args[0]))
            : static_cast<double>(args[0]);
          if (!std::isfinite(seconds))
            throw std::invalid_argument(
              "Utility wait requires finite seconds");
          // Owned native cores complete nonpositive arguments without queuing
          // a timer. This path is safe in synchronous event/load execution.
          if (seconds <= 0)
            return VarValue::None();
          if (!managedFragment || !job || !work || !clock || !timerAnchor)
            throw std::runtime_error(
              "Positive Utility wait requires a durable timer context");
          if (job->nextOperation > QuestJobState::MaxOperations)
            throw std::runtime_error("Quest timer operation limit exceeded");
          // Native MULSS rounds in float32 before CVTTSS2SI truncates. Clamp
          // first to retain its 24-hour cap without integer overflow/wrapping.
          // Positive sub-millisecond arguments still queue a zero-ms timer.
          const float milliseconds =
            static_cast<float>(std::min(seconds, 86400.0)) * 1000.0f;
          const auto duration = static_cast<uint64_t>(milliseconds);
          const auto now = clock();
          constexpr uint64_t maxUnixMs = 9007199254740991ULL;
          if (now.unixMs > maxUnixMs || duration > maxUnixMs - now.unixMs ||
              duration > std::numeric_limits<uint64_t>::max() - now.steadyMs)
            throw std::overflow_error("Quest timer deadline overflow");
          const auto token = job->NextToken();
          const QuestJobState::Timer timer{ now.unixMs, now.unixMs + duration,
                                            duration };
          const QuestJobTimerAnchor anchor{ token, now.steadyMs + duration };
          work->token = token;
          ++job->nextOperation;
          work->awaitKind = "timer";
          work->awaitKey = std::string("Utility.") + name;
          work->timer = timer;
          *timerAnchor = anchor;
          vm.RequestSuspension(work->token, "None");
        });
    }
    auto policy = std::make_shared<HeuristicPolicy>(&world);
    PapyrusQuest questApi;
    questApi.Register(vm, policy);
    for (const auto* name : { "Start", "Reset" }) {
      vm.RegisterFunction(
        "Quest", name, FunctionType::Method,
        [](VarValue, std::vector<VarValue>) -> VarValue {
          throw std::runtime_error(
            "Nested quest lifecycle change requires a lifecycle adapter");
        });
    }
    auto stack =
      std::shared_ptr<StackData>(new StackData{ StackIdHolder(vm) });
    policy->SetDefaultActor(stack->stackIdHolder.GetStackId(), &actor);
    const auto owner = QuestJournal::Owner(actor).GetFormId();
    std::map<uint32_t, std::shared_ptr<IGameObject>> objects;
    std::map<std::string, std::shared_ptr<Variables>> variables;
    std::function<std::shared_ptr<IGameObject>(uint32_t)> resolve;
    std::function<std::shared_ptr<IGameObject>(uint32_t, uint32_t)>
      resolveAlias;
    std::map<uint32_t, espm::QuestAliasData> aliasDefinitions;
    std::map<uint32_t, espm::QuestLifecycleData> lifecycleDefinitions;
    std::map<std::pair<uint32_t, uint32_t>,
             std::shared_ptr<CampaignAliasObject>>
      aliases;
    const auto encodeObject = [&](IGameObject* value) -> Json {
      if (auto* alias = dynamic_cast<CampaignAliasObject*>(value)) {
        if (alias->OwnerId() != owner)
          throw std::runtime_error("Alias belongs to another campaign");
        return { { "kind", "alias" },
                 { "quest",
                   FormDesc::FromFormId(alias->QuestId(), world.espmFiles)
                     .ToString() },
                 { "id", alias->Definition().id } };
      }
      if (auto* reference = dynamic_cast<CampaignFormObject*>(value)) {
        if (reference->OwnerId() != owner)
          throw std::runtime_error("Form belongs to another campaign");
        return FormDesc::FromFormId(reference->FormId(), world.espmFiles)
          .ToString();
      }
      const EspmGameObject* form = nullptr;
      if (auto* quest = dynamic_cast<CampaignQuestObject*>(value)) {
        if (quest->OwnerId() == owner)
          form = quest;
      } else if (auto* global = dynamic_cast<CampaignGlobalObject*>(value)) {
        if (global->OwnerId() == owner)
          form = global;
      }
      if (!form)
        throw std::runtime_error("Unsupported saved campaign object");
      return FormDesc::FromFormId(
               form->record.ToGlobalId(form->record.rec->GetId()),
               world.espmFiles)
        .ToString();
    };
    const auto decodeObject = [&](const Json& value) -> VarValue {
      if (value.is_object()) {
        if (value.size() != 3 || value.at("kind") != "alias" ||
            !value.at("quest").is_string() ||
            !value.at("id").is_number_integer() ||
            value.at("id").get<int64_t>() < 0 ||
            value.at("id").get<uint64_t>() > INT32_MAX)
          throw std::runtime_error("Invalid saved campaign alias identity");
        return VarValue(resolveAlias(FormDesc::FromString(
                                       value.at("quest").get<std::string>())
                                       .ToFormId(world.espmFiles),
                                     value.at("id").get<uint32_t>())
                          .get());
      }
      return VarValue(resolve(FormDesc::FromString(value.get<std::string>())
                                .ToFormId(world.espmFiles))
                        .get());
    };
    QuestVmState state(QuestJournal::ScriptState(actor), encodeObject,
                       decodeObject);

    resolve = [&](uint32_t id) -> std::shared_ptr<IGameObject> {
      if (objects.count(id))
        return objects.at(id);
      const auto rec = world.GetEspm().GetBrowser().LookupById(id);
      if (id != 0x14 && (!rec.rec || rec.rec->IsDeleted()))
        throw std::runtime_error("Missing or deleted campaign form");
      if (rec.rec && rec.rec->GetType() == "GLOB") {
        auto global = std::make_shared<CampaignGlobalObject>(rec, owner);
        objects[id] = global;
        // The game's GlobalVariable.Value accessors call GetValue/SetValue.
        // Binding the original class lets strict property dispatch reach the
        // same owner-scoped overlay as a direct Papyrus method call.
        espm::QuestScript script;
        script.name = "GlobalVariable";
        auto holder = std::make_shared<Variables>(
          script, rec, Json::object(), resolve, resolveAlias, state);
        vm.AddObject(global, { { script.name, std::move(holder) } });
        return global;
      }

      if (id == 0x14 || rec.rec->GetType() != "QUST") {
        auto form = std::make_shared<CampaignFormObject>(rec, owner, id);
        objects[id] = form;
        if (dialogue && id == dialogue->info) {
          const auto& script = dialogue->binding.script;
          const auto lazy = vm.GetPexByName(script.name);
          const auto pex = lazy.fn ? lazy.fn() : nullptr;
          if (!pex || pex->objectTable.size() != 1 ||
              Lower(pex->objectTable.front().parentClassName) != "topicinfo" ||
              Lower(pex->objectTable.front().NameIndex) != Lower(script.name))
            throw std::runtime_error(
              "Missing original TopicInfo fragment script");
          const auto key =
            FormDesc::FromFormId(questId, world.espmFiles).ToString() +
            "/info:" + FormDesc::FromFormId(id, world.espmFiles).ToString() +
            "/" + Lower(script.name);
          auto holder =
            std::make_shared<Variables>(script, rec, state.GetScript(key),
                                        resolve, resolveAlias, state, true);
          variables.emplace(key, holder);
          vm.AddObject(form, { { script.name, holder } });
        }
        if (id != 0x14 &&
            (rec.rec->GetType() == "REFR" || rec.rec->GetType() == "ACHR")) {
          std::vector<VirtualMachine::ScriptInfo> bindings;
          for (const auto& script :
               CampaignReferenceScripts::Read(world, rec, [&] {
                 auto& copy = CampaignReferenceBinding::Resolve(actor, id);
                 QuestJournal::ReadInventory(actor, copy);
                 return copy.GetChangeForm().templateChain;
               })) {
            const auto pex = vm.GetPexByName(script.name);
            if (!pex.fn)
              throw std::runtime_error("Missing campaign reference script: " +
                                       script.name);
            pex.fn();
            const auto key = "reference:" +
              FormDesc::FromFormId(id, world.espmFiles).ToString() + "/" +
              Lower(script.name);
            auto holder =
              std::make_shared<Variables>(script, rec, state.GetScript(key),
                                          resolve, resolveAlias, state, true);
            variables.emplace(key, holder);
            bindings.push_back({ script.name, holder });
          }
          vm.AddObject(form, bindings);
        }
        return form;
      }
      auto object = std::make_shared<CampaignQuestObject>(rec, owner);
      objects[id] = object;
      const auto data = readMetadata(id);
      std::vector<VirtualMachine::ScriptInfo> bindings;
      for (const auto& script : data.scripts) {
        if (script.status & 2)
          continue;
        // AddObject used to silently ignore missing scripts. Verify each
        // binding.
        const auto pex = vm.GetPexByName(script.name);
        if (!pex.fn)
          throw std::runtime_error("Missing quest script: " + script.name);
        pex.fn();
        const auto key = FormDesc::FromFormId(id, world.espmFiles).ToString() +
          "/" + Lower(script.name);
        if (variables.count(key))
          throw std::runtime_error("Duplicate quest script binding");
        auto holder = std::make_shared<Variables>(
          script, rec, state.GetScript(key), resolve, resolveAlias, state);
        variables[key] = holder;
        bindings.push_back({ script.name, holder });
      }
      vm.AddObject(object, bindings);
      return object;
    };

    auto questKey = [&](uint32_t id) {
      return FormDesc::FromFormId(id, world.espmFiles).ToString();
    };
    auto lifecycle = [&](uint32_t id) -> const espm::QuestLifecycleData& {
      auto it = lifecycleDefinitions.find(id);
      if (it == lifecycleDefinitions.end()) {
        const auto rec = world.GetEspm().GetBrowser().LookupById(id);
        it = lifecycleDefinitions
               .emplace(id, espm::QuestLifecycleData::Read(
                              rec.rec, world.GetEspmCache()))
               .first;
      }
      return it->second;
    };
    auto definitions = [&](uint32_t id) -> const espm::QuestAliasData& {
      auto it = aliasDefinitions.find(id);
      if (it == aliasDefinitions.end()) {
        const auto rec = world.GetEspm().GetBrowser().LookupById(id);
        it = aliasDefinitions
               .emplace(
                 id, espm::QuestAliasData::Read(rec.rec, world.GetEspmCache()))
               .first;
      }
      return it->second;
    };
    resolveAlias = [&](uint32_t id,
                       uint32_t aliasId) -> std::shared_ptr<IGameObject> {
      const auto key = std::make_pair(id, aliasId);
      if (aliases.count(key))
        return aliases.at(key);
      const auto* definition = definitions(id).Find(aliasId);
      if (!definition)
        throw std::runtime_error("Quest alias does not exist");
      auto object =
        std::make_shared<CampaignAliasObject>(owner, id, *definition);
      aliases.emplace(key, object);
      const auto rec = world.GetEspm().GetBrowser().LookupById(id);
      const auto data = readMetadata(id);
      std::vector<VirtualMachine::ScriptInfo> bindings;
      for (const auto& binding : data.aliases) {
        if (binding.object.alias != aliasId)
          continue;
        if (rec.ToGlobalId(binding.object.formId) != id)
          throw std::runtime_error("Alias script is bound to another quest");
        for (const auto& script : binding.scripts) {
          if (script.status & 2)
            continue;
          const auto pex = vm.GetPexByName(script.name);
          if (!pex.fn)
            throw std::runtime_error("Missing alias script: " + script.name);
          pex.fn();
          const auto stateKey = questKey(id) +
            "/alias:" + std::to_string(aliasId) + "/" + Lower(script.name);
          if (variables.count(stateKey))
            throw std::runtime_error("Duplicate alias script binding");
          auto holder =
            std::make_shared<Variables>(script, rec, state.GetScript(stateKey),
                                        resolve, resolveAlias, state);
          variables[stateKey] = holder;
          bindings.push_back({ script.name, holder });
        }
      }
      vm.AddObject(object, bindings);
      return object;
    };

    auto aliasSelf = [&](const VarValue& self) -> CampaignAliasObject& {
      if (self.GetType() != VarValue::kType_Object)
        throw std::invalid_argument("Expected campaign alias");
      auto* object =
        dynamic_cast<CampaignAliasObject*>(static_cast<IGameObject*>(self));
      if (!object || object->OwnerId() != owner)
        throw std::runtime_error("Alias belongs to another campaign");
      return *object;
    };
    auto formId = [&](const VarValue& self) -> uint32_t {
      if (self.GetType() != VarValue::kType_Object)
        throw std::invalid_argument("Expected campaign form");
      auto* object = static_cast<IGameObject*>(self);
      if (const auto* form = dynamic_cast<CampaignFormObject*>(object)) {
        if (form->OwnerId() == owner)
          return form->FormId();
      }
      const EspmGameObject* result = nullptr;
      if (const auto* quest = dynamic_cast<CampaignQuestObject*>(object)) {
        if (quest->OwnerId() == owner)
          result = quest;
      } else if (const auto* global =
                   dynamic_cast<CampaignGlobalObject*>(object)) {
        if (global->OwnerId() == owner)
          result = global;
      }
      if (!result)
        throw std::runtime_error(
          "Form belongs to another campaign or is an alias");
      return result->record.ToGlobalId(result->record.rec->GetId());
    };
    CampaignReferenceQueryApi::Register(vm, actor, formId, resolve);
    CampaignWorldStateApi::Register(vm, actor, formId);
    CampaignFactionApi::Register(vm, actor, formId);
    for (const bool write : { false, true }) {
      vm.RegisterFunction(
        "Actor", write ? "SetRelationshipRank" : "GetRelationshipRank",
        FunctionType::Method,
        [&, write](VarValue self, std::vector<VarValue> args) {
          if (args.size() != (write ? 2u : 1u))
            throw std::invalid_argument("Invalid relationship arguments");
          const auto selfId = formId(self), other = formId(args[0]);
          if ((selfId == 0x14) == (other == 0x14))
            throw std::runtime_error("Expected a private NPC and PlayerRef");
          const auto original = selfId == 0x14 ? other : selfId;
          auto& copy = CampaignReferenceBinding::Resolve(actor, original);
          QuestJournal::ReadReference(
            actor, copy); // Track the private actor through commit.
          const auto base =
            world.GetEspm().GetBrowser().LookupById(copy.GetBaseId());
          if (!copy.AsActor() || !base.rec || base.rec->IsDeleted() ||
              base.rec->GetType() != "NPC_")
            throw std::runtime_error("Expected a private actor relationship");
          const auto npc =
            espm::Convert<espm::NPC_>(base.rec)->GetData(world.GetEspmCache());
          if (!npc.isUnique || npc.baseTemplate)
            throw std::runtime_error(
              "Relationship requires a unique non-templated NPC");
          const auto key =
            FormDesc::FromFormId(copy.GetBaseId(), world.espmFiles).ToString();
          if (write) {
            if (args[1].GetType() != VarValue::kType_Integer)
              throw std::invalid_argument(
                "Relationship rank must be an integer");
            state.SetPlayerRelationship(key, static_cast<int32_t>(args[1]));
            return VarValue::None();
          }
          const auto saved = state.GetPlayerRelationship(key);
          return VarValue(static_cast<int32_t>(
            saved ? *saved
                  : world.GetEspm().GetBrowser().GetPlayerRelationshipRank(
                      copy.GetBaseId())));
        });
    }
    vm.RegisterFunction("Form", "GetFormID", FunctionType::Method,
                        [&](VarValue self, std::vector<VarValue> args) {
                          if (!args.empty())
                            throw std::invalid_argument(
                              "GetFormID takes no arguments");
                          return VarValue(static_cast<int32_t>(formId(self)));
                        });
    vm.RegisterFunction("Game", "GetPlayer", FunctionType::GlobalFunction,
                        [&](VarValue, std::vector<VarValue> args) {
                          if (!args.empty())
                            throw std::invalid_argument(
                              "GetPlayer takes no arguments");
                          return VarValue(resolve(0x14).get());
                        });
    vm.RegisterFunction(
      "ObjectReference", CampaignModelMotion::kRequest, FunctionType::Method,
      [&](VarValue self, std::vector<VarValue> args) {
        if (args.size() != 2 || args[0].GetType() != VarValue::kType_Integer ||
            static_cast<int>(args[0]) != 4 ||
            args[1].GetType() != VarValue::kType_Bool ||
            !static_cast<bool>(args[1]))
          throw std::runtime_error("Unsupported projected model motion");
        const auto original = formId(self);
        if (!loaded || original != loadedReference ||
            (referenceEvent && Lower(referenceEvent) != "oncellattach" &&
             Lower(referenceEvent) != "onload") ||
            (job &&
             (job->kind != QuestJobState::Kind::ReferenceLoad ||
              job->loadPhase != QuestJobState::LoadPhase::Load)))
          throw std::runtime_error(
            "Model motion requires its original load recipient");
        QuestJournal::RequestProjectedKeyframe(actor, original);
        return VarValue::None();
      });
    vm.RegisterFunction(
      "Game", "GetForm", FunctionType::GlobalFunction,
      [&](VarValue, std::vector<VarValue> args) {
        if (args.size() != 1 || args[0].GetType() != VarValue::kType_Integer)
          throw std::invalid_argument("GetForm needs one form ID");
        const auto id = static_cast<uint32_t>(static_cast<int32_t>(args[0]));
        if (id >= 0xff000000)
          throw std::runtime_error(
            "Dynamic form lookup requires campaign reference allocation");
        const auto rec = world.GetEspm().GetBrowser().LookupById(id);
        if (id != 0x14 && (!rec.rec || rec.rec->IsDeleted()))
          return VarValue::None();
        return VarValue(resolve(id).get());
      });
    auto baseObject = [&](VarValue self, std::vector<VarValue> args) {
      if (!args.empty())
        throw std::invalid_argument("Base object getter takes no arguments");
      const auto id = formId(self);
      const auto base = id == 0x14
        ? QuestJournal::Owner(actor).GetBaseId()
        : espm::Loader::GetReferenceBase(
            world.GetEspm().GetBrowser().LookupById(id), world.GetEspmCache());
      return VarValue(resolve(base).get());
    };
    vm.RegisterFunction("ObjectReference", "GetBaseObject",
                        FunctionType::Method, baseObject);
    vm.RegisterFunction("Actor", "GetActorBase", FunctionType::Method,
                        baseObject);

    std::vector<CampaignInventoryApi::Event> inventoryEvents;
    if (job) {
      for (const auto& event : job->events)
        inventoryEvents.push_back(
          { FormDesc::FromString(event.target).ToFormId(world.espmFiles),
            FormDesc::FromString(event.item).ToFormId(world.espmFiles),
            event.count,
            event.container.empty() ? 0
                                    : FormDesc::FromString(event.container)
                                        .ToFormId(world.espmFiles),
            event.added });
    }
    const auto queueInventory = [&](CampaignInventoryApi::Event event) {
        if (inventoryEvents.size() >= 4096)
          throw std::runtime_error("Campaign inventory event limit exceeded");
        inventoryEvents.push_back(event);
      };
    const auto readItemGlobal = [&](uint32_t id) {
        const auto key = FormDesc::FromFormId(id, world.espmFiles).ToString();
        const auto saved = state.GetGlobal(key);
        return saved
          ? *saved
          : GlobalDefault(world.GetEspm().GetBrowser().LookupById(id), world);
      };
    CampaignInventoryApi::Register(vm, actor, formId, queueInventory, readItemGlobal);

    for (const auto& [cls, type] :
         std::vector<std::pair<std::string, std::string>>{
           { "Scene", "SCEN" }, { "TopicInfo", "INFO" } }) {
      vm.RegisterFunction(
        cls, "GetOwningQuest", FunctionType::Method,
        [&, type](VarValue self, std::vector<VarValue> args) {
          const auto record =
            world.GetEspm().GetBrowser().LookupById(formId(self));
          if (!args.empty() || !record.rec ||
              record.rec->GetType().ToString() != type)
            throw std::invalid_argument(
              "Invalid GetOwningQuest receiver or arguments");
          const auto quest = RecordOwningQuest(record, world);
          return quest ? VarValue(resolve(quest).get()) : VarValue::None();
        });
    }

    vm.RegisterFunction(
      "Quest", "GetAlias", FunctionType::Method,
      [&](VarValue self, std::vector<VarValue> args) {
        const auto id = formId(self);
        const auto rec = world.GetEspm().GetBrowser().LookupById(id);
        if (!rec.rec || rec.rec->GetType() != "QUST" || args.size() != 1 ||
            args[0].GetType() != VarValue::kType_Integer)
          throw std::invalid_argument(
            "GetAlias needs a quest and one alias ID");
        const auto aliasId = static_cast<int32_t>(args[0]);
        if (aliasId < 0 ||
            !definitions(id).Find(static_cast<uint32_t>(aliasId)))
          return VarValue::None();
        return VarValue(
          resolveAlias(id, static_cast<uint32_t>(aliasId)).get());
      });
    for (const auto* cls : { "Alias", "ReferenceAlias", "LocationAlias" }) {
      vm.RegisterFunction(
        cls, "GetOwningQuest", FunctionType::Method,
        [&](VarValue self, std::vector<VarValue> args) {
          if (!args.empty())
            throw std::invalid_argument("GetOwningQuest takes no arguments");
          return VarValue(resolve(aliasSelf(self).QuestId()).get());
        });
      vm.RegisterFunction(
        cls, "GetID", FunctionType::Method,
        [&](VarValue self, std::vector<VarValue> args) {
          if (!args.empty())
            throw std::invalid_argument("GetID takes no arguments");
          return VarValue(
            static_cast<int32_t>(aliasSelf(self).Definition().id));
        });
      vm.RegisterFunction(cls, "GetName", FunctionType::Method,
                          [&](VarValue self, std::vector<VarValue> args) {
                            if (!args.empty())
                              throw std::invalid_argument(
                                "GetName takes no arguments");
                            return VarValue(aliasSelf(self).Definition().name);
                          });
    }

    // A running quest's saved binding is the reservation. Consult the
    // transaction's current aliases so a failed start rolls back its claims,
    // and stopping/resetting a quest releases them with its ordinary bindings.
    auto locationAvailable = [&](const espm::QuestAliasDefinition& def,
                                 uint32_t id, uint32_t target) {
      if (def.kind != espm::QuestAliasDefinition::Kind::Location ||
          (def.flags & 0x200))
        return true;
      const auto targetKey = questKey(target);
      const auto ownKey = questKey(id) + "/alias:" + std::to_string(def.id);
      for (const auto& [key, bound] : state.AliasBindings().items()) {
        if (bound != targetKey || key == ownKey)
          continue;
        const auto split = key.rfind("/alias:");
        if (split == std::string::npos)
          throw std::runtime_error("Invalid bound quest alias identity");
        const auto quest = key.substr(0, split);
        const auto claimant = FormDesc::FromString(quest).ToFormId(world.espmFiles);
        if (QuestJournal::Get(actor, claimant).at("running") != true)
          continue;
        for (const auto& claim : definitions(claimant).aliases) {
          if (claim.kind == espm::QuestAliasDefinition::Kind::Location &&
              (claim.flags & 1) &&
              key == quest + "/alias:" + std::to_string(claim.id)) {
            if (def.flags & 2)
              return false;
            const auto detail = "Alias " + std::to_string(def.id) + " (" +
              def.name + ") cannot fill reserved location " + targetKey;
            if (startup)
              throw StartupBlocked{ "alias.location-reserved", detail };
            throw std::runtime_error(detail);
          }
        }
      }
      return true;
    };

    std::map<uint32_t, std::shared_ptr<CampaignFormObject>> birthTargets;
    std::set<std::pair<uint32_t, uint32_t>> resolvingAliases;
    std::function<VarValue(CampaignAliasObject&, bool)> readAliasTarget;
    readAliasTarget = [&](CampaignAliasObject& object,
                          bool staticLocation) -> VarValue {
      const auto& def = object.Definition();
      const auto id = object.QuestId();
      // A stopped/unstarted quest has no active alias instance.
      if (QuestJournal::Get(actor, id).at("running") != true)
        return VarValue::None();
      QuestJournal::RequireAdapter(actor, id);
      if (staticLocation &&
          (def.kind != espm::QuestAliasDefinition::Kind::Location ||
           def.Unsigned("KSIZ").value_or(0)))
        throw std::runtime_error("Location conditions require a location "
                                 "alias without keyword effects");
      const auto stateKey = questKey(id) + "/alias:" + std::to_string(def.id);
      if (startup && startup->birth && id == questId) {
        const auto& bindings = startup->birth->aliases;
        const auto selected = bindings.find(def.id);
        if (selected == bindings.end())
          throw std::runtime_error(
            "Quest birth alias lacks an original placement");
        const auto target = selected->second;
        if (!CampaignFactionApi::RedundantAliasFactions(world, record, def,
                                                        target))
          throw StartupBlocked{
            "alias.effect.ALFC",
            "Alias factions are not already supplied by the original actor"
          };
        const auto originalKey = questKey(target);
        if (const auto saved = state.GetAliasBinding(stateKey);
            saved && *saved != originalKey)
          throw std::runtime_error(
            "New-game alias has a conflicting saved binding");
        // Assign a private logical identity. An alias fill does not load the
        // reference's scripts or create a cross-cell physical NPC.
        state.SetAliasBinding(stateKey, originalKey);
        auto& ref = birthTargets[target];
        if (!ref)
          ref = std::make_shared<CampaignFormObject>(
            world.GetEspm().GetBrowser().LookupById(target), owner, target);
        return VarValue(ref.get());
      }
      const bool registeredFixed = startup && startup->sequenceRegistration &&
        id == questId && (def.Has("ALUA") || def.Has("ALFR"));
      const auto label =
        "Alias " + std::to_string(def.id) + " (" + def.name + ")";
      auto validateTarget = [&](uint32_t target, bool filling) {
        if (registeredFixed && target != 0x14) {
          const auto source = world.GetEspm().GetBrowser().LookupById(target);
          if (target != 0x14 &&
              (!source.rec || source.rec->IsDeleted() ||
               (source.rec->GetType() != "ACHR" &&
                source.rec->GetType() != "REFR")))
            throw StartupBlocked{ "alias.fill.forced-reference",
                                  label + " has no winning placed reference" };
          auto& copy = CampaignReferenceBinding::Resolve(actor, target);
          const auto& physical = QuestJournal::ReadReference(actor, copy);
          if (physical.isDeleted)
            throw StartupBlocked{ "alias.fill.reference-state", label + " has a deleted private copy" };
          if (def.Has("ALFC")) {
            const auto factions = CampaignFactionApi::RedundantAliasFactions(
              world, record, def, target);
            if (!factions ||
                std::any_of(factions->begin(), factions->end(),
                            [&](uint32_t faction) {
                              return CampaignFactionApi::GetRank(actor, copy,
                                                                 faction) != 0;
                            }))
              throw StartupBlocked{ "alias.effect.ALFC",
                                    label +
                                      " has faction effects beyond its "
                                      "existing rank-zero memberships" };
          }
          if (filling && ((physical.isDisabled && !(def.flags & 0x80)) ||
                          (copy.AsActor() && physical.isDead && !(def.flags & 0x10)))) {
            if (def.flags & 2)
              return VarValue::None();
            throw StartupBlocked{ "alias.fill.reference-state", label + " cannot bind the private copy in its current state" };
          }
        }
        auto resolved = resolve(target);
        const auto* form = dynamic_cast<CampaignFormObject*>(resolved.get());
        if (!form)
          throw std::runtime_error(
            "Alias target is not a campaign reference/location");
        const bool location =
          form->record.rec && form->record.rec->GetType() == "LCTN";
        const bool reference = form->IsPlayer() ||
          (form->record.rec &&
           (form->record.rec->GetType() == "ACHR" ||
            form->record.rec->GetType() == "REFR"));
        if ((def.kind == espm::QuestAliasDefinition::Kind::Location &&
             !location) ||
            (def.kind == espm::QuestAliasDefinition::Kind::Reference &&
             !reference))
          throw std::runtime_error("Alias target type mismatch");
        return VarValue(resolved.get());
      };
      if (const auto saved = state.GetAliasBinding(stateKey)) {
        if (saved->is_null()) {
          if (!(def.flags & 2))
            throw std::runtime_error(
              "Required alias has an empty saved binding");
          return VarValue::None();
        }
        return validateTarget(FormDesc::FromString(saved->get<std::string>())
                                .ToFormId(world.espmFiles), false);
      }
      const auto identity = std::make_pair(id, def.id);
      if (resolvingAliases.size() >= 128 ||
          !resolvingAliases.insert(identity).second)
        throw std::runtime_error("Alias resolution cycle or depth limit");
      struct Guard
      {
        std::set<std::pair<uint32_t, uint32_t>>& active;
        std::pair<uint32_t, uint32_t> key;
        ~Guard() { active.erase(key); }
      } guard{ resolvingAliases, identity };
      if (!def.conditions.empty() || !def.unknownFields.empty() ||
          def.Has("ALFI") || def.Has("ALFA") || def.Has("ALCO") ||
          def.Has("ALFE") || def.Has("ALNA"))
        throw std::runtime_error(
          "Alias fill requires lifecycle, world-query or creation support");
      const auto record = world.GetEspm().GetBrowser().LookupById(id);
      std::optional<uint32_t> target;
      const auto forced = def.Unsigned(
        def.kind == espm::QuestAliasDefinition::Kind::Location ? "ALFL"
                                                               : "ALFR");
      const auto unique = def.Unsigned("ALUA");
      const auto external = def.Unsigned("ALEQ");
      if (int(bool(forced)) + int(bool(unique)) + int(bool(external)) != 1)
        throw std::runtime_error(
          "Alias fill is unresolved or has conflicting selectors");
      if (forced) {
        target = record.ToGlobalId(*forced);
      } else if (unique) {
        if (def.kind != espm::QuestAliasDefinition::Kind::Reference)
          throw std::runtime_error("Unique actor used for location alias");
        const auto base = record.ToGlobalId(*unique);
        if (base == 0x7) {
          target = 0x14;
        } else {
          if (registeredFixed && !IsAuthoredUniqueNpc(world, base))
            throw StartupBlocked{ "alias.fill.unique-actor",
                                  label + " has no unambiguous unique NPC base" };
          const auto& placements = world.GetEspm().GetPlacedActorsByBase(base);
          if (registeredFixed && placements.size() != 1)
            throw StartupBlocked{ "alias.fill.unique-actor", label + " has no unambiguous winning placement" };
          if (!placements.empty()) {
            if (placements.size() != 1)
              throw std::runtime_error(
                "Unique actor alias has multiple reference candidates");
            target = placements.front();
          }
        }
      } else {
        const auto aliasId = def.Signed("ALEA");
        if (!aliasId || *aliasId < 0)
          throw std::runtime_error("External alias has no valid alias ID");
        const auto other =
          std::dynamic_pointer_cast<CampaignAliasObject>(resolveAlias(
            record.ToGlobalId(*external), static_cast<uint32_t>(*aliasId)));
        const auto value = readAliasTarget(*other, staticLocation);
        if (static_cast<IGameObject*>(value))
          target = formId(value);
      }
      if (!target || !*target) {
        if (!(def.flags & 2))
          throw std::runtime_error("Required alias has no target");
        state.SetAliasBinding(stateKey, nullptr);
        return VarValue::None();
      }
      if (!locationAvailable(def, id, *target)) {
        state.SetAliasBinding(stateKey, nullptr);
        return VarValue::None();
      }
      const auto result = validateTarget(*target, true);
      if (static_cast<IGameObject*>(result))
        state.SetAliasBinding(stateKey, questKey(*target));
      else
        state.SetAliasBinding(stateKey, nullptr);
      return result;
    };
    auto aliasTarget = [&](CampaignAliasObject& object) {
      return readAliasTarget(object, false);
    };
    for (const auto* method :
         { "GetReference", "GetRef", "GetActorReference", "GetActorRef" }) {
      const std::string name(method);
      vm.RegisterFunction(
        "ReferenceAlias", name, FunctionType::Method,
        [&, name](VarValue self, std::vector<VarValue> args) {
          auto& object = aliasSelf(self);
          if (!args.empty() ||
              object.Definition().kind !=
                espm::QuestAliasDefinition::Kind::Reference)
            throw std::invalid_argument("Expected reference alias getter");
          const auto value = aliasTarget(object);
          if (name == "GetActorReference" || name == "GetActorRef") {
            const auto* form = dynamic_cast<CampaignFormObject*>(
              static_cast<IGameObject*>(value));
            if (!form ||
                (!form->IsPlayer() && form->record.rec->GetType() != "ACHR"))
              return VarValue::None();
          }
          return value;
        });
    }
    vm.RegisterFunction("LocationAlias", "GetLocation", FunctionType::Method,
                        [&](VarValue self, std::vector<VarValue> args) {
                          auto& object = aliasSelf(self);
                          if (!args.empty() ||
                              object.Definition().kind !=
                                espm::QuestAliasDefinition::Kind::Location)
                            throw std::invalid_argument(
                              "Expected location alias getter");
                          return aliasTarget(object);
                        });

    auto globalObject = [&](const VarValue& self) -> CampaignGlobalObject& {
      if (self.GetType() != VarValue::kType_Object)
        throw std::invalid_argument("Expected campaign global self");
      auto* value =
        dynamic_cast<CampaignGlobalObject*>(static_cast<IGameObject*>(self));
      if (!value || value->OwnerId() != owner)
        throw std::runtime_error("Global belongs to another campaign");
      return *value;
    };
    auto globalKey = [&](const CampaignGlobalObject& value) {
      return FormDesc::FromFormId(
               value.record.ToGlobalId(value.record.rec->GetId()),
               world.espmFiles)
        .ToString();
    };
    auto readGlobal = [&](const CampaignGlobalObject& value) {
      const auto saved = state.GetGlobal(globalKey(value));
      return saved ? *saved : GlobalDefault(value.record, world);
    };
    for (const auto* method :
         { "GetValue", "GetValueInt", "SetValue", "SetValueInt", "Mod" }) {
      const std::string name(method);
      vm.RegisterFunction(
        "GlobalVariable", name, FunctionType::Method,
        [&, name](VarValue self, std::vector<VarValue> args) -> VarValue {
          const auto& value = globalObject(self);
          if (name == "GetValue" || name == "GetValueInt") {
            if (!args.empty())
              throw std::invalid_argument("Global getter takes no arguments");
            const auto number = double(readGlobal(value));
            if (name == "GetValue")
              return VarValue(number);
            if (number < INT32_MIN || number > INT32_MAX)
              throw std::runtime_error("Global integer conversion overflow");
            return VarValue(static_cast<int32_t>(number));
          }
          if (args.size() != 1 ||
              (args[0].GetType() != VarValue::kType_Integer &&
               args[0].GetType() != VarValue::kType_Float) ||
              (name == "SetValueInt" &&
               args[0].GetType() != VarValue::kType_Integer))
            throw std::invalid_argument(
              "Global setter needs one numeric value");
          auto number = static_cast<double>(args[0]);
          if (name == "Mod")
            number += readGlobal(value);
          state.SetGlobal(globalKey(value), number);
          return name == "Mod"
            ? VarValue(double(*state.GetGlobal(globalKey(value))))
            : VarValue::None();
        });
    }
    auto readGlobalId = [&](uint32_t id) {
      const auto value =
        std::dynamic_pointer_cast<CampaignGlobalObject>(resolve(id));
      if (!value)
        throw std::runtime_error("Condition expected a campaign global");
      return readGlobal(*value);
    };
    auto readQuestVariable = [&](uint32_t id, const std::string& name) {
      QuestJournal::RequireAdapter(actor, id);
      if (!QuestJournal::Get(actor, id).at("running").get<bool>())
        throw std::runtime_error(
          "Quest variable condition requires a running quest");
      const auto object =
        std::dynamic_pointer_cast<CampaignQuestObject>(resolve(id));
      if (!object)
        throw std::runtime_error("Condition expected a campaign quest");
      const auto data = readMetadata(id);
      std::shared_ptr<PexScript> conditionalScript;
      std::shared_ptr<Variables> holder;
      for (const auto& script : data.scripts) {
        if (script.status & 2)
          continue;
        const auto pex = vm.GetPexByName(script.name).fn();
        if (!Conditional(*pex, pex->objectTable.at(0).userFlags))
          continue;
        if (conditionalScript)
          throw std::runtime_error("Ambiguous conditional quest script");
        conditionalScript = pex;
        holder = variables.at(questKey(id) + "/" + Lower(script.name));
      }
      if (!conditionalScript)
        throw std::runtime_error("Quest has no conditional script");
      std::set<std::string> seen;
      while (conditionalScript) {
        const auto& definition = conditionalScript->objectTable.at(0);
        if (!seen.insert(Lower(definition.NameIndex)).second ||
            seen.size() > 128)
          throw std::runtime_error("Invalid conditional script inheritance");
        for (const auto& variable : definition.variables) {
          if (Lower(variable.name) != Lower(name))
            continue;
          if (!Conditional(*conditionalScript, variable.userFlags))
            throw std::runtime_error("Quest variable is not conditional");
          const auto* value =
            holder->GetVariableByName(name.c_str(), *conditionalScript);
          const auto type = Lower(variable.typeName);
          if (!value ||
              !((type == "int" &&
                 value->GetType() == VarValue::kType_Integer) ||
                (type == "float" &&
                 value->GetType() == VarValue::kType_Float) ||
                (type == "bool" && value->GetType() == VarValue::kType_Bool)))
            throw std::runtime_error(
              "Quest condition variable is not numeric");
          const auto result = type == "bool"
            ? (static_cast<bool>(*value) ? 1.f : 0.f)
            : static_cast<float>(static_cast<double>(*value));
          if (!std::isfinite(result))
            throw std::runtime_error("Nonfinite quest condition variable");
          return result;
        }
        if (definition.parentClassName.empty())
          break;
        const auto parent = vm.GetPexByName(definition.parentClassName);
        if (!parent.fn)
          throw std::runtime_error("Missing conditional script parent");
        conditionalScript = parent.fn();
      }
      throw std::runtime_error("Conditional quest variable does not exist: " +
                               name);
    };
    using AliasKind = espm::QuestAliasDefinition::Kind;
    auto conditionAlias = [&](AliasKind kind) {
      return [&, kind](uint32_t id, uint32_t aliasId) {
        const auto object = std::dynamic_pointer_cast<CampaignAliasObject>(
          resolveAlias(id, aliasId));
        if (!object || object->Definition().kind != kind)
          throw std::runtime_error(kind == AliasKind::Location
                                     ? "Condition requires a location alias"
                                     : "Condition requires a reference alias");
        const auto value =
          readAliasTarget(*object, kind == AliasKind::Location);
        if (!static_cast<IGameObject*>(value))
          return uint32_t{ 0 };
        return formId(value);
      };
    };
    size_t depth = 0;
    std::set<std::pair<uint32_t, uint16_t>> activeStages;
    std::function<bool(uint32_t, uint16_t, bool)> execute;
    struct TerminalStop
    {
      uint32_t quest;
      std::optional<uint32_t> instruction;
    };
    TerminalStop* stopFrame = nullptr;
    vm.RegisterFunction(
      "Quest", "Stop", FunctionType::Method,
      [&](VarValue self, std::vector<VarValue> arguments) {
        const auto* source = self.GetType() == VarValue::kType_Object
          ? dynamic_cast<CampaignQuestObject*>(static_cast<IGameObject*>(self))
          : nullptr;
        if (!source || source->OwnerId() != owner || !stopFrame ||
            source->record.ToGlobalId(source->record.rec->GetId()) !=
              stopFrame->quest ||
            !arguments.empty() || stopFrame->instruction)
          throw std::runtime_error(
            "Nested quest lifecycle change requires a lifecycle adapter");
        // Stop is the last instruction in the winning fragment. Check the
        // actual strict VM counter on return too; an earlier helper cannot
        // borrow this authorization or publish effects after requesting
        // shutdown.
        stopFrame->instruction = vm.GetExecutedInstructions();
        return VarValue::None();
      });
    for (const auto* name : { "SetStage", "SetCurrentStageID" }) {
      vm.RegisterFunction(
        "Quest", name, FunctionType::Method,
        [&](VarValue self, std::vector<VarValue> args) -> VarValue {
          if (self.GetType() != VarValue::kType_Object)
            throw std::invalid_argument("Expected a campaign quest object");
          auto* object = dynamic_cast<CampaignQuestObject*>(
            static_cast<IGameObject*>(self));
          if (!object || object->OwnerId() != owner)
            throw std::runtime_error(
              "Nested stage belongs to another campaign");
          if (args.size() != 1 || args[0].GetType() != VarValue::kType_Integer)
            throw std::invalid_argument("Quest stage must be an integer");
          const auto index = static_cast<int32_t>(args[0]);
          if (index < 0 || index > 65535)
            throw std::invalid_argument("Quest stage out of range");
          const auto targetId =
            object->record.ToGlobalId(object->record.rec->GetId());
          if (managedFragment) {
            // Stop at the native boundary. Entering the child here would put
            // an unserializable C++ native frame below its Papyrus stack.
            QuestJournal::RequireAdapter(actor, targetId);
            if (job->children.size() + 1 >= QuestJobState::MaxDepth ||
                job->nextOperation > QuestJobState::MaxOperations)
              throw std::runtime_error("Quest child work limit exceeded");
            const auto& life = lifecycle(targetId);
            if (std::count_if(life.stages.begin(), life.stages.end(),
                              [&](const auto& entry) {
                                return entry.index == index;
                              }) != 1)
              throw std::runtime_error(
                "Missing or ambiguous child quest stage");
            const auto targetKey =
              FormDesc::FromFormId(targetId, world.espmFiles).ToString();
            const auto reentrant = [&](const QuestJobState::Stage& ancestor) {
              return ancestor.cursor != "done" &&
                ancestor.quest == targetKey && ancestor.stage == index;
            };
            if ((life.flags & espm::QuestLifecycleData::AllowRepeatedStages) &&
                (reentrant(*job) ||
                 std::any_of(job->children.begin(), job->children.end(),
                             reentrant)))
              throw std::runtime_error(
                "Reentrant repeated quest stage requires scheduling");
            QuestJobState::Stage child;
            child.node = job->nextOperation;
            child.quest = targetKey;
            child.stage = static_cast<uint16_t>(index);
            const auto hashManifest = contentManifest.empty()
              ? QuestJobContent::WithMetadataOverrides(
                  world, QuestJobContent::ScriptManifest(scripts), overrides)
              : contentManifest;
            child.contentHash = QuestJobContent::Hash(
              world, targetId, readMetadata(targetId), hashManifest);
            work->token = job->NextToken();
            ++job->nextOperation;
            work->child = child.node;
            work->awaitKey = "quest-stage";
            work->awaitKind = "stage";
            job->children.push_back(std::move(child));
            vm.RequestSuspension(work->token, "Bool");
          }
          return VarValue(
            execute(targetId, static_cast<uint16_t>(index), false));
        });
    }
    // Stage fragments and event handlers share this clean host checkpoint.
    // The native boundary only records intent; it never enters a child VM.
    auto managedCall = [&](const std::shared_ptr<ActivePexInstance>& script,
                           const std::string& selectedState,
                           const std::string& function,
                           const std::vector<VarValue>& args) {
      struct ManagedGuard
      {
        bool& active;
        explicit ManagedGuard(bool& value)
          : active(value)
        {
          active = true;
        }
        ~ManagedGuard() { active = false; }
      } managedGuard(managedFragment);
      PapyrusExecutionResult execution;
      if (work->cursor == "waiting") {
        if (!completion ||
            Lower(work->script) != Lower(script->GetSourcePexName()) ||
            work->function != function || work->child)
          throw std::runtime_error("Saved quest entry mismatch");
        const bool timer = work->awaitKind == "timer";
        if ((!timer && work->awaitKind != "bool" &&
             work->awaitKind != "stage") ||
            completion->kind !=
              (timer ? QuestJobState::Completion::Kind::None
                     : QuestJobState::Completion::Kind::Boolean) ||
            (timer && (completion->value || !work->timer)) ||
            (!timer && work->timer))
          throw std::runtime_error("Quest completion type mismatch");
        const auto saved =
          state.TakeContinuation(job->Scope(*work), work->token);
        if (Lower(saved.resultType) != (timer ? "none" : "bool"))
          throw std::runtime_error("Quest continuation result type mismatch");
        if (!job->completions.emplace(work->token, *completion).second)
          throw std::runtime_error("Quest completion already consumed");
        work->token.clear();
        work->awaitKey.clear();
        work->awaitKind.clear();
        work->timer.reset();
        work->cursor = "begin";
        execution = script->ResumeFunction(
          job->Scope(*work), saved,
          timer ? VarValue::None() : VarValue(completion->value), stack);
      } else {
        work->script = script->GetSourcePexName();
        work->function = function;
        execution = script->StartResumableFunction(
          job->Scope(*work), selectedState, function, args, stack);
      }
      if (execution.continuation) {
        if (work->token != execution.continuation->token ||
            work->awaitKey.empty())
          throw std::runtime_error("Quest await has no saved intent");
        state.PutContinuation(*execution.continuation);
        work->cursor = "waiting";
      }
      return execution;
    };
    uint32_t guestQuest = 0;
    execute = [&](uint32_t targetId, uint16_t targetStage, bool managedEntry) {
      QuestJournal::RequireDeathStage(actor, targetId, targetStage);
      if (guestPickup && targetId != guestQuest)
        throw std::runtime_error("Guest pickup reached another quest");
      if (pickup != Pickup::None &&
          QuestJournal::Get(actor, targetId).at("running") != true)
        throw std::runtime_error(
          "Item activation requires the authored quest to have started");
      if (++depth > 128) {
        --depth;
        throw std::runtime_error("Quest stage recursion limit exceeded");
      }
      struct DepthGuard
      {
        size_t& depth;
        ~DepthGuard() { --depth; }
      } guard{ depth };
      // Native SetStage can also enter from an inventory event after the
      // original stage returned. Recursion depth alone cannot identify the
      // durable outer cursor: only its explicit host entry owns that cursor.
      const bool managed = job && managedEntry;
      const auto target = world.GetEspm().GetBrowser().LookupById(targetId);
      if (!target.rec || target.rec->IsDeleted() ||
          target.rec->GetType() != "QUST")
        throw std::invalid_argument("Expected nested quest record");
      const auto data = readMetadata(targetId);
      const auto& lifecycleData = lifecycle(targetId);
      const auto stageCount = std::count_if(
        lifecycleData.stages.begin(), lifecycleData.stages.end(),
        [&](const auto& definition) { return definition.index == targetStage; });
      if (stageCount != 1)
        throw std::runtime_error(stageCount == 0
                                   ? "Quest stage does not exist"
                                   : "Ambiguous duplicate quest stage index");
      if (job &&
          (lifecycleData.flags &
           espm::QuestLifecycleData::AllowRepeatedStages)) {
        const auto targetKey =
          FormDesc::FromFormId(targetId, world.espmFiles).ToString();
        const auto running = [&](const QuestJobState::Stage& other) {
          // A pristine queued begin has not entered its fragment yet. Event
          // handlers carry a root quest/stage anchor, not a stage invocation.
          return other.cursor == "waiting" && other.quest == targetKey &&
            other.stage == targetStage;
        };
        for (const auto& [otherId, other] : QuestJournal::JobState(actor).live)
          if (otherId != job->id &&
              (running(other) ||
               std::any_of(other.children.begin(), other.children.end(),
                           running)))
            throw std::runtime_error(
              "Repeated quest stage is executing in another live root");
      }
      const auto logs = ReadLogs(target, targetStage, world);
      std::set<uint32_t> seen;
      for (const auto& fragment : data.fragments) {
        if (fragment.stage != targetStage)
          continue;
        if (fragment.logEntry >= logs.size() ||
            !seen.insert(fragment.logEntry).second)
          throw std::runtime_error(
            "Invalid or duplicate quest fragment log binding");
      }
      const bool runningBeforeFragment = !startup && !seen.empty() &&
        QuestJournal::Get(actor, targetId).at("running") == true;
      const auto identity = std::make_pair(targetId, targetStage);
      if (!(managed && work->cursor == "waiting") &&
          !QuestJournal::Apply(actor,
                               { { "quest", targetId },
                                 { "op", "setStage" },
                                 { "index", targetStage } })) {
        if (!(lifecycleData.flags &
              espm::QuestLifecycleData::AllowRepeatedStages))
          return false;
        // Sequential repeat visits are intentional. Reentering a still-active
        // stage needs queued/latent execution, which this synchronous runner
        // cannot reproduce. Refuse it rather than dropping or duplicating work.
        if (activeStages.count(identity))
          throw std::runtime_error(
            "Reentrant repeated quest stage requires scheduling");
        QuestJournal::RecordRepeatedStage(actor, targetId, targetStage);
      }
      // The native dispatcher records a valid stage even when it has no log
      // items, but returns false and has no fragment work to dispatch.
      if (logs.empty())
        return false;
      activeStages.insert(identity);
      struct ActiveStageGuard
      {
        std::set<std::pair<uint32_t, uint16_t>>& active;
        std::pair<uint32_t, uint16_t> identity;
        ~ActiveStageGuard() { active.erase(identity); }
      } activeStageGuard{ activeStages, identity };
      auto object =
        std::dynamic_pointer_cast<CampaignQuestObject>(resolve(targetId));
      if (managed && work->cursor == "waiting" && work->log >= logs.size())
        throw std::runtime_error("Saved quest log is out of range");
      for (size_t logIndex = managed ? work->log : 0; logIndex < logs.size();
           ++logIndex) {
        if (job && ++job->steps > QuestJobState::MaxSteps)
          throw std::runtime_error("Quest job work limit exceeded");
        const bool resuming = managed && work->cursor == "waiting";
        if (!resuming) {
          const bool passes = CampaignCondition::Evaluate(
            logs[logIndex].conditions,
            { actor, targetId, readGlobalId, readQuestVariable,
              conditionAlias(AliasKind::Reference),
              conditionAlias(AliasKind::Location) });
          if (!passes) {
            if (managed)
              work->log = static_cast<uint32_t>(logIndex + 1);
            continue;
          }
        }
        // QSDT completion precedes the fragment. Its IsCompleted/IsActive
        // queries must observe that transition in this same transaction.
        if (!resuming && (logs[logIndex].flags & 1))
          QuestJournal::Apply(actor,
                              { { "quest", targetId }, { "op", "complete" } });
        bool foundFragment = false;
        for (const auto& fragment : data.fragments) {
          if (fragment.stage != targetStage || fragment.logEntry != logIndex)
            continue;
          foundFragment = true;
          const auto script = object->Script(fragment.script);
          const auto function =
            script->GetFunctionByName(fragment.function.c_str(), "");
          if (!function.valid || function.IsNative())
            throw std::runtime_error("Missing quest stage fragment: " +
                                     fragment.function);
          if (startup && startup->birth &&
              (!function.code.instructions.empty() ||
               !function.params.empty() ||
               Lower(function.returnType) != "none"))
            throw std::runtime_error(
              "New-game startup fragment contains executable code");
          TerminalStop candidate{ targetId, {} };
          const bool mayStop = runningBeforeFragment && !resuming &&
            logIndex + 1 == logs.size() && EndsWithSelfStop(function);
          struct RestoreStopFrame
          {
            TerminalStop*& slot;
            TerminalStop* previous;
            ~RestoreStopFrame() { slot = previous; }
          } restoreStop{ stopFrame, stopFrame };
          stopFrame = mayStop ? &candidate : nullptr;
          std::vector<VarValue> args;
          VarValue result;
          try {
            if (managed) {
              if (resuming &&
                  (Lower(work->script) != Lower(fragment.script) ||
                   work->function != fragment.function))
                throw std::runtime_error("Saved quest fragment mismatch");
              const auto execution =
                managedCall(script, "", fragment.function, {});
              if (execution.continuation) {
                if (candidate.instruction)
                  throw std::runtime_error(
                    "Quest shutdown cannot suspend its calling fragment");
                work->log = static_cast<uint32_t>(logIndex);
                return true;
              }
              result = execution.value;
            } else
              result = script->StartFunction(function, args, stack);
          } catch (StartupBlocked& block) {
            block.detail =
              fragment.script + "." + fragment.function + ": " + block.detail;
            throw;
          } catch (const CampaignReferenceBinding::Missing& missing) {
            if (startup)
              throw StartupBlocked{ "reference.materialization",
                                    fragment.script + "." + fragment.function +
                                      ": " + missing.what(), missing.original };
            throw;
          } catch (const std::exception& error) {
            throw std::runtime_error(fragment.script + "." +
                                     fragment.function + ": " + error.what());
          }
          if (result.promise)
            throw std::runtime_error(
              "Latent quest fragment requires durable continuation support");
          if (candidate.instruction) {
            if (*candidate.instruction != vm.GetExecutedInstructions())
              throw std::runtime_error(
                "Quest shutdown was not the final executed instruction");
            StopActiveQuest(actor, targetId, targetStage, data, lifecycleData,
                            definitions(targetId), state, job);
          }
        }
        if (resuming && !foundFragment)
          throw std::runtime_error("Saved quest fragment binding disappeared");
        if (managed)
          work->log = static_cast<uint32_t>(logIndex + 1);
      }
      return true;
    };
    using PassiveAlias = std::pair<uint32_t, espm::QuestScriptData::Alias>;
    std::map<const IGameObject*, PassiveAlias> passiveAliases;
    auto eventRecipients = [&](uint32_t targetId, bool includeAliases,
                               const char* event = nullptr) {
      vm.CheckExecutionBudget();
      std::vector<std::shared_ptr<IGameObject>> recipients{ resolve(
        targetId) };
      if (!includeAliases)
        return recipients;
      // Only aliases with attached scripts need event delivery. Unsupported
      // alias filling must fail the transaction rather than omit a handler.
      const auto eventJournal = QuestJournal::Snapshot(actor);
      for (const auto& [key, progress] : eventJournal.at("quests").items()) {
        if (progress.at("running") != true)
          continue;
        const auto id = FormDesc::FromString(key).ToFormId(world.espmFiles);
        const auto data = readMetadata(id);
        std::set<uint32_t> seen;
        for (const auto& binding : data.aliases) {
          if (std::none_of(
                binding.scripts.begin(), binding.scripts.end(),
                [](const auto& script) { return !(script.status & 2); }) ||
              !seen.insert(binding.object.alias).second)
            continue;
          const auto* definition = definitions(id).Find(binding.object.alias);
          if (!definition)
            throw std::runtime_error("Reference event alias does not exist");
          if (definition->kind != espm::QuestAliasDefinition::Kind::Reference)
            continue;
          // A persisted identity is enough to exclude a different recipient.
          // Resolving its physical copy would require the other NPC's cell.
          const auto saved = state.GetAliasBinding(
            key + "/alias:" + std::to_string(definition->id));
          if (saved && saved->is_string()) {
            const auto other = FormDesc::FromString(saved->get<std::string>())
                                 .ToFormId(world.espmFiles);
            if (other != targetId) {
              const auto placed =
                world.GetEspm().GetBrowser().LookupById(other);
              if (other == 0x14 ||
                  (placed.rec && !placed.rec->IsDeleted() &&
                   (placed.rec->GetType() == "ACHR" ||
                    placed.rec->GetType() == "REFR")))
                continue;
            }
          } else if (saved && saved->is_null() && (definition->flags & 2)) {
            continue;
          }
          // Only an already saved, matching birth alias can receive this
          // read-only original event without its general quest adapter.
          if (!job && event && saved && saved->is_string() &&
              saved->get<std::string>() == questKey(targetId) &&
              QuestJournal::OriginallyStarted(actor, id) &&
              !QuestJournal::HasExplicitAdapter(actor, id) &&
              ((std::string_view(event) == "OnActivate" &&
                eventSource == 0x14) ||
               std::string_view(event) == "OnHit" ||
               std::string_view(event) == "OnCellLoad" ||
               std::string_view(event) == "OnLoad")) {
            if (recipients.size() >= QuestJobState::MaxRecipients)
              throw std::runtime_error("Quest event recipient limit exceeded");
            auto alias =
              std::make_shared<CampaignAliasObject>(owner, id, *definition);
            passiveAliases.emplace(alias.get(), PassiveAlias{ id, binding });
            recipients.push_back(std::move(alias));
            continue;
          }
          // Check enrollment before loading a potential recipient's scripts.
          QuestJournal::RequireAdapter(actor, id);
          auto alias = std::dynamic_pointer_cast<CampaignAliasObject>(
            resolveAlias(id, binding.object.alias));
          const auto target = aliasTarget(*alias);
          if (static_cast<IGameObject*>(target) &&
              formId(target) == targetId) {
            if (recipients.size() >= QuestJobState::MaxRecipients)
              throw std::runtime_error("Quest event recipient limit exceeded");
            recipients.push_back(alias);
          }
        }
      }
      if (recipients.size() > QuestJobState::MaxRecipients)
        throw std::runtime_error("Quest event recipient limit exceeded");
      return recipients;
    };
    auto dispatchReferenceEvent = [&](uint32_t targetId, const char* name,
                                      const std::vector<VarValue>& args,
                                      bool includeAliases) {
      for (const auto& recipient :
           eventRecipients(targetId, includeAliases, name)) {
        const auto passive = passiveAliases.find(recipient.get());
        if (passive == passiveAliases.end()) {
          if (std::string_view(name) == "OnHit")
            RequireEmptyHitHandlers(vm, recipient);
          else
            vm.SendEventSynchronous(recipient, name, args, stack);
        } else {
          const auto& [id, binding] = passive->second;
          ObserveBornAlias(actor, id,
                           *definitions(id).Find(binding.object.alias),
                           binding, name, scripts, state, vm);
          passiveAliases.erase(passive);
        }
      }
    };
    auto eventArguments = [&](const CampaignInventoryApi::Event& event) {
      return std::vector<VarValue>{
        VarValue(resolve(event.item).get()),
        VarValue(static_cast<int32_t>(event.count)),
        event.itemReference ? VarValue(resolve(event.itemReference).get())
                            : VarValue::None(),
        event.container ? VarValue(resolve(event.container).get())
                        : VarValue::None()
      };
    };
    // Primary interaction/load events and later inventory notifications share
    // the saved dispatcher. Each load phase captures its own recipient roster;
    // retiring a primary event never consumes an inventory FIFO position.
    const auto* primaryName = job ? job->PrimaryEventName() : nullptr;
    const bool primaryInteraction =
      primaryName && job->kind == QuestJobState::Kind::Interaction;
    const bool primaryLoad =
      primaryName && job->kind == QuestJobState::Kind::ReferenceLoad;
    const auto dispatchName = [&]() -> const char* {
      return primaryName
        ? primaryName
        : (inventoryEvents.at(job->eventHead).added ? "OnItemAdded"
                                                    : "OnItemRemoved");
    };
    const auto dispatchArguments = [&]() {
      if (primaryLoad)
        return std::vector<VarValue>{};
      return primaryInteraction
        ? std::vector<VarValue>{ VarValue(resolve(eventSource).get()) }
        : eventArguments(inventoryEvents.at(job->eventHead));
    };
    // Resolve canonical receivers through this transaction's fresh object set.
    // Membership was selected once; an alias may legitimately change its
    // target while an earlier handler is running.
    auto dispatchObject = [&](const Json& receiver) {
      if (receiver.is_object()) {
        const auto id =
          FormDesc::FromString(receiver.at("quest").get<std::string>())
            .ToFormId(world.espmFiles);
        QuestJournal::RequireAdapter(actor, id);
        return resolveAlias(id, receiver.at("id").get<uint32_t>());
      }
      return resolve(FormDesc::FromString(receiver.get<std::string>())
                       .ToFormId(world.espmFiles));
    };
    auto roster = [&](QuestJobState::Dispatch& dispatch, bool capture) {
      const auto& identity = dispatch.recipients.at(dispatch.recipient);
      const auto recipient = dispatchObject(identity);
      const auto roots = vm.GetEventAttachments(recipient);
      if (roots.size() > QuestJobState::MaxAttachments)
        throw std::runtime_error("Quest event attachment limit exceeded");
      std::vector<std::string> names, templates;
      std::string reference;
      for (const auto& root : roots) {
        if (!root || !root->IsValid())
          throw std::runtime_error("Invalid quest event attachment");
        names.push_back(root->GetSourcePexName());
      }
      if (identity.is_string()) {
        const auto original = FormDesc::FromString(identity.get<std::string>())
                                .ToFormId(world.espmFiles);
        auto& copy = CampaignReferenceBinding::Resolve(actor, original);
        QuestJournal::ReadInventory(actor, copy);
        reference = copy.GetChangeForm().formDesc.ToString();
        for (const auto& selected : copy.GetChangeForm().templateChain)
          templates.push_back(selected.ToString());
      }
      if (capture) {
        dispatch.roots = std::move(names);
        dispatch.templates = std::move(templates);
        dispatch.reference = std::move(reference);
        dispatch.captured = true;
      } else if (dispatch.roots != names || dispatch.templates != templates ||
                 dispatch.reference != reference)
        throw std::runtime_error("Quest event recipient binding changed");
      return roots;
    };
    // A child stage is still executing on behalf of the saved handler. Its
    // effects cannot commit against a removed alias adapter or a replaced
    // physical receiver while the parent is suspended.
    if (job && job->handler && !job->children.empty())
      roster(*job->dispatch, false);
    bool executedWork = false;
    if (startup) {
      QuestJournal::Apply(actor, { { "quest", questId }, { "op", "start" } });
      std::set<uint32_t> filled;
      for (const auto& def : startup->aliases.aliases) {
        const auto member =
          CheckStartupAlias(def, record, startup->dialogue != nullptr,
                            startup->sequenceRegistration != nullptr ||
                              startup->birth != nullptr,
                            startup->sequenceRegistration != nullptr ||
                              startup->birth != nullptr);
        const auto unique =
          DialogueUniqueBase(def, record, startup->dialogue != nullptr);
        if (member || unique) {
          const auto& event = *startup->dialogue;
          std::optional<uint32_t> target;
          if (member)
            target = ResolveDialogueAliasMember(
              actor, event, startup->dialogueLocation, record, def, *member);
          else {
            target = event.UniqueActorOriginal(
              actor, *unique, world.GetEspm().GetPlacedActorsByBase(*unique));
            if (!target)
              throw StartupBlocked{ "alias.fill.unique-actor",
                                    "Alias " + std::to_string(def.id) + " (" +
                                      def.name +
                                      ") has no unique placed actor matching "
                                      "a bound dialogue participant" };
          }
          const auto key =
            questKey(questId) + "/alias:" + std::to_string(def.id);
          if (state.GetAliasBinding(key))
            throw std::logic_error("Fresh event alias already has a binding");
          if (target && locationAvailable(def, questId, *target))
            state.SetAliasBinding(key, questKey(*target));
          else
            state.SetAliasBinding(key, nullptr);
        }
        auto alias = std::dynamic_pointer_cast<CampaignAliasObject>(
          resolveAlias(questId, def.id));
        const auto value = aliasTarget(*alias);
        if (static_cast<IGameObject*>(value) && formId(value) == 0x14 &&
            CampaignFactionApi::IsFixedPlayerAlias(record, def)) {
          if (def.Has("ALPC")) {
            try {
              CampaignPlayerPackages::RegisterInactive(actor, questId, def.id);
            } catch (const std::runtime_error& error) {
              throw StartupBlocked{ "alias.effect.ALPC", "Alias " +
                std::to_string(def.id) + " (" + def.name + "): " + error.what() };
            }
          }
          if (def.Has("ALFC"))
            QuestJournal::GrantPlayerAliasFactions(actor, questId, def.id);
          if (def.Has("CNTO"))
            CampaignInventoryApi::AddPlayerAliasItems(actor, record, def,
                                                      queueInventory, readItemGlobal);
        }
        const bool reused = static_cast<IGameObject*>(value) &&
          !filled.insert(formId(value)).second;
        const bool fixed = startup->sequenceRegistration &&
          (def.Has("ALUA") || def.Has("ALFR"));
        if (reused && !((unique || fixed) && (def.flags & 8)))
          throw StartupBlocked{ "alias.reuse",
                                "Multiple aliases select the same target" };
        if (unique)
          startup->storyUniqueActorBindings.push_back(
            { { "id", def.id },
              { "baseId", *unique },
              { "formId", formId(value) },
              { "reused", reused } });
        if (member && static_cast<IGameObject*>(value)) {
          const char* name = *member == DialogueMember::Location ? "L1"
            : *member == DialogueMember::Actor1                  ? "R1"
                                                                 : "R2";
          startup->storyAliasBindings.push_back(
            { { "id", def.id },
              { "member", name },
              { "formId", formId(value) } });
        }
      }
      startup->Next("scripts");
      std::vector<std::shared_ptr<IGameObject>> recipients{ resolve(questId) };
      for (const auto& binding : metadata.aliases) {
        if (!definitions(questId).Find(binding.object.alias))
          throw std::runtime_error("Startup script names an undefined alias");
        auto object = resolveAlias(questId, binding.object.alias);
        if (std::find(recipients.begin(), recipients.end(), object) ==
            recipients.end())
          recipients.push_back(object);
      }
      startup->Next("on-init");
      std::vector<std::shared_ptr<IGameObject>> init;
      for (const auto& recipient : recipients)
        for (const auto& root : vm.GetEventAttachments(recipient))
          if (vm.SelectEventHandler(root, "OnInit"))
            init.push_back(recipient);
      if (startup->dialogue) {
        const auto roots = vm.GetEventAttachments(recipients.front());
        const bool concurrent = !init.empty() ||
          !startup->life.stages.empty() || startup->scene || roots.size() > 1;
        Json delivered = Json::array();
        for (const auto& root : roots) {
          if (concurrent)
            RequireOrderIndependentStoryDialogue(vm, root);
          const auto handler = vm.SelectEventHandler(root, "OnStoryDialogue");
          if (!handler)
            continue;
          RequireStoryDialogueSignature(handler->body);
          delivered.push_back(
            { { "attachment", root->GetSourcePexName() },
              { "implementation",
                handler->implementation->GetSourcePexName() },
              { "state", handler->state } });
        }
        if (!delivered.empty()) {
          const auto& dialogue = *startup->dialogue;
          const auto first = DialogueActorOriginal(actor, dialogue.actor1);
          const auto second = DialogueActorOriginal(actor, dialogue.actor2);
          const auto location = startup->dialogueLocation;
          // The Papyrus handles retain each private campaign's stable original
          // identity. Native reference operations resolve only its bound copy.
          vm.SendEventSynchronous(recipients.front(), "OnStoryDialogue",
                                  { VarValue(resolve(location).get()),
                                    VarValue(resolve(first).get()),
                                    VarValue(resolve(second).get()) },
                                  stack);
          startup->storyDialogueDelivery = { { "location", location },
                                             { "actor1Original", first },
                                             { "actor2Original", second },
                                             { "handlers",
                                               std::move(delivered) } };
        }
      }
      if (!init.empty()) {
        if (startup->birth)
          throw StartupBlocked{ "quest.new-game-on-init",
                                "Startup has an authored OnInit handler" };
        if (!(startup->life.flags & espm::QuestLifecycleData::RunOnce) ||
            !startup->selected.empty() || init.size() != 1)
          throw StartupBlocked{
            "quest.on-init-order",
            "Quest reset, stage or multiple OnInit handlers require ordering"
          };
        vm.SendEventSynchronous(init.front(), "OnInit", {}, stack);
      }
      startup->Next("startup-stages");
      // Original registered quests can run while all their later stages
      // remain unset. Only an explicitly flagged stage runs at birth.
      if (startup->selected.empty() && !startup->life.stages.empty() &&
          !startup->sequenceRegistration && !startup->birth)
        throw StartupBlocked{
          "quest.implicit-startup-stage",
          "Quest has stages but no explicit startup stage"
        };
      if (startup->selected.size() > 1)
        throw StartupBlocked{ "quest.startup-stage-order",
                              "Multiple stages are marked for startup" };
      for (auto index : startup->selected) {
        const auto& stages = startup->life.stages;
        if (std::count_if(
              stages.begin(), stages.end(),
              [&](const auto& stage) { return stage.index == index; }) != 1)
          throw StartupBlocked{ "quest.duplicate-startup-stage",
                                std::to_string(index) };
        const auto entry =
          std::find_if(stages.begin(), stages.end(), [&](const auto& stage) {
            return stage.index == index;
          });
        if (entry->flags != espm::QuestLifecycleData::Stage::StartUp)
          throw StartupBlocked{ "quest.startup-stage-flags",
                                std::to_string(entry->flags) };
        execute(questId, index, false);
        startup->stages.push_back(index);
      }
      changed = true;
    } else if (job && job->cursor == "done" && job->children.empty()) {
      if (++job->steps > QuestJobState::MaxSteps)
        throw std::runtime_error("Quest job work limit exceeded");
      if (job->handler) {
        auto& dispatch = *job->dispatch;
        const auto roots = roster(dispatch, false);
        if (job->handler->cursor == "done") {
          // Retiring an already durable handler is a host step, never a
          // fabricated Papyrus completion. Do not rerun its prefix or suffix.
          job->handler.reset();
          ++dispatch.attachment;
          work = job;
        } else {
          const auto& identity = *job->handler->handlerIdentity;
          auto implementation = roots.at(dispatch.attachment);
          size_t depth = 0;
          while (implementation && implementation->IsValid() &&
                 Lower(implementation->GetSourcePexName()) !=
                   Lower(identity.implementation)) {
            if (++depth > 128)
              throw std::runtime_error(
                "Quest event inheritance limit exceeded");
            implementation = implementation->GetParentInstance();
          }
          if (!implementation || !implementation->IsValid())
            throw std::runtime_error(
              "Saved quest handler implementation is missing");
          const auto result =
            managedCall(implementation, identity.state, identity.function,
                        dispatchArguments());
          if (result.value.promise)
            throw std::runtime_error(
              "Quest handler returned an unmanaged promise");
          changed = true;
          executedWork = true;
        }
      } else if (!job->dispatch) {
        if (primaryLoad && job->loadPhase == QuestJobState::LoadPhase::Init &&
            QuestJournal::ReferenceInitialized(actor, loadedReference)) {
          // A completed OnInit is permanent for this campaign reference. The
          // durable skip is a host boundary, with no script instructions.
          job->loadPhase = QuestJobState::LoadPhase::CellLoad;
        } else {
          const auto target = primaryName
            ? loadedReference
            : inventoryEvents.at(job->eventHead).target;
          const bool includeAliases =
            !primaryLoad || job->loadPhase != QuestJobState::LoadPhase::Init;
          QuestJobState::Dispatch dispatch;
          for (const auto& recipient : eventRecipients(target, includeAliases))
            dispatch.recipients.push_back(encodeObject(recipient.get()));
          job->dispatch = std::move(dispatch);
        }
      } else {
        auto& dispatch = *job->dispatch;
        if (dispatch.recipient == dispatch.recipients.size()) {
          if (primaryLoad && job->loadPhase == QuestJobState::LoadPhase::Init)
            QuestJournal::MarkReferenceInitialized(actor, loadedReference);
          job->dispatch.reset();
          if (primaryInteraction)
            job->interactionDone = true;
          else if (primaryLoad) {
            switch (job->loadPhase) {
              case QuestJobState::LoadPhase::Init:
                job->loadPhase = QuestJobState::LoadPhase::CellLoad;
                break;
              case QuestJobState::LoadPhase::CellLoad:
                job->loadPhase = QuestJobState::LoadPhase::Load;
                break;
              case QuestJobState::LoadPhase::Load:
                job->loadPhase = QuestJobState::LoadPhase::Done;
                break;
              default:
                throw std::runtime_error("Invalid reference load phase");
            }
          } else
            ++job->eventHead;
        } else if (!dispatch.captured) {
          roster(dispatch, true);
        } else {
          const auto roots = roster(dispatch, false);
          if (dispatch.attachment == roots.size()) {
            ++dispatch.recipient;
            dispatch.attachment = 0;
            dispatch.captured = false;
            dispatch.roots.clear();
            dispatch.templates.clear();
            dispatch.reference.clear();
          } else {
            const auto selected = vm.SelectEventHandler(
              roots.at(dispatch.attachment), dispatchName());
            if (!selected) {
              ++dispatch.attachment;
            } else {
              if (job->nextHandler > QuestJobState::MaxHandlers)
                throw std::runtime_error("Quest event handler limit exceeded");
              QuestJobState::Stage handler;
              handler.quest = job->quest;
              handler.contentHash = job->contentHash;
              handler.stage = job->stage;
              QuestJobState::HandlerIdentity identity;
              identity.receiver = dispatch.recipients.at(dispatch.recipient);
              identity.rootScript = selected->root->GetSourcePexName();
              identity.implementation =
                selected->implementation->GetSourcePexName();
              identity.state = selected->state;
              identity.function = selected->function;
              identity.sequence = job->nextHandler++;
              handler.handlerIdentity = std::move(identity);
              job->handler = std::move(handler);
            }
          }
        }
      }
    } else if (dialogue) {
      const auto roots = vm.GetEventAttachments(resolve(dialogue->info));
      if (roots.size() != 1)
        throw std::runtime_error("Ambiguous dialogue fragment receiver");
      const auto& root = roots.front();
      const auto body =
        root->GetFunctionByName(dialogue->binding.function.c_str(), "");
      if (!body.valid)
        throw std::runtime_error("Missing player dialogue end fragment");
      const auto expected = RequireOwningQuestStageFragment(body);
      if (QuestJournal::Get(actor, questId).at("stage").get<uint32_t>() >=
          expected)
        throw std::runtime_error("Player INFO requires a forward quest stage");
      std::vector<VarValue> args{ VarValue(resolve(dialogue->speaker).get()) };
      const auto result = root->StartFunction(body, args, stack);
      if (result.promise)
        throw std::runtime_error(
          "Latent dialogue fragment requires a durable continuation");
      const auto visited = QuestJournal::Get(actor, questId).at("stages");
      if (std::find(visited.begin(), visited.end(), expected) == visited.end())
        throw std::runtime_error(
          "Original INFO did not reach its authored stage");
      changed = true;
    } else if (death) {
      auto& target = *loaded->AsActor();
      // A live alias can confer protection or additional events even without
      // a script attached directly to the actor record.
      const auto journal = QuestJournal::Snapshot(actor);
      for (const auto& [key, progress] : journal.at("quests").items()) {
        if (progress.at("running") != true) continue;
        const auto id = FormDesc::FromString(key).ToFormId(world.espmFiles);
        for (const auto& alias : definitions(id).aliases) {
          if (alias.kind != espm::QuestAliasDefinition::Kind::Reference) continue;
          const auto saved = state.GetAliasBinding(key + "/alias:" + std::to_string(alias.id));
          if (!saved || (saved->is_null() && !(alias.flags & 2)) ||
              (!saved->is_null() && (!saved->is_string() || *saved == questKey(loadedReference))))
            throw std::runtime_error("Private death requires a known actor outside live quest aliases");
        }
      }
      const auto receiver = resolve(loadedReference);
      for (const auto& [id, stage] : CampaignDeathHandlers::Inspect(
             actor, target, loadedReference, vm, receiver, formId, resolve))
        QuestJournal::AuthorizeDeathStage(actor, id, stage);
      const auto killer = &QuestJournal::Owner(actor) == &actor ?
        resolve(0x14) : actor.ToGameObject();
      vm.SendEventSynchronous(receiver, "OnDying", { VarValue(killer.get()) }, stack);
      vm.SendEventSynchronous(receiver, "OnDeath", { VarValue(killer.get()) }, stack);
      CampaignInventoryApi::AddDeathItems(actor, target, loadedReference,
                                          queueInventory, readItemGlobal);
      changed = true;
    } else if (referenceEvent && !job) {
      if (std::string_view(referenceEvent) == "OnHit") {
        dispatchReferenceEvent(loadedReference, referenceEvent, {}, true);
        return;
      }
      if (guestPickup)
        guestQuest = RequireGuestPickupQuest(actor, loadedReference, state);
      if (pickup != Pickup::None) {
        const auto count =
          QuestJournal::CollectMiscItem(actor, *loaded, guestPickup);
        const auto placed =
          world.GetEspm().GetBrowser().LookupById(loadedReference);
        const bool persistent = placed.rec &&
          (placed.rec->GetFlags() & espm::RecordFlags::PersistentReference);
        inventoryEvents.push_back({ 0x14, loaded->GetBaseId(), count, 0, true,
                                    persistent ? loadedReference : 0 });
      }
      if (guestPickup) {
        const auto before = QuestJournal::Get(actor, guestQuest).at("stages");
        const auto recipients = eventRecipients(loadedReference, true);
        const std::vector<VarValue> args{ VarValue(
          resolve(eventSource).get()) };
        vm.SendEventSynchronous(recipients.front(), referenceEvent, args,
                                stack);
        if (QuestJournal::Get(actor, guestQuest).at("stages") == before)
          throw std::runtime_error(
            "The placed OnActivate did not advance its bound quest");
        for (size_t i = 1; i < recipients.size(); ++i)
          vm.SendEventSynchronous(recipients[i], referenceEvent, args, stack);
      } else if (pickup != Pickup::DefaultOnly)
        dispatchReferenceEvent(loadedReference, referenceEvent,
                               { VarValue(resolve(eventSource).get()) }, true);
      if (pickup != Pickup::None)
        dispatchReferenceEvent(
          loadedReference, "OnContainerChanged",
          { VarValue(resolve(0x14).get()), VarValue::None() }, true);
      changed = true;
    } else if (loadedReference && !job) {
      if (!QuestJournal::ReferenceInitialized(actor, loadedReference)) {
        // An alias's OnInit belongs to quest startup, not its target's load.
        dispatchReferenceEvent(loadedReference, "OnInit", {}, false);
        QuestJournal::MarkReferenceInitialized(actor, loadedReference);
      }
      dispatchReferenceEvent(loadedReference, "OnCellLoad", {}, true);
      dispatchReferenceEvent(loadedReference, "OnLoad", {}, true);
      changed = true;
    } else {
      changed = execute(questId, stage, job != nullptr);
      executedWork = job != nullptr;
      if (!changed && !job)
        return;
    }
    const bool waiting = work && work->cursor == "waiting";
    // Durable jobs drain the root FIFO in later receipt-gated host steps.
    // Ordinary synchronous entry points retain their atomic delivery policy.
    for (size_t eventIndex = 0; !job && eventIndex < inventoryEvents.size();
         ++eventIndex) {
      // Copy before dispatch: handlers may append more inventory events.
      const auto event = inventoryEvents[eventIndex];
      const auto* name = event.added ? "OnItemAdded" : "OnItemRemoved";
      dispatchReferenceEvent(event.target, name, eventArguments(event), true);
    }
    if (loadedReference &&
        &CampaignReferenceBinding::Resolve(actor, loadedReference) != loaded)
      throw std::runtime_error(
        "Campaign load reference changed during execution");
    if (job && job->kind == QuestJobState::Kind::Interaction)
      ValidateInteraction(actor, *job->interaction);
    else if (job && job->kind == QuestJobState::Kind::ReferenceLoad)
      ValidateReferenceLoad(actor, *job->referenceLoad);
    for (const auto& [key, holder] : variables)
      state.SetScript(key, holder->Save());
    QuestJournal::SetScriptState(actor, state.Save());
    if (job) {
      job->instructions = vm.GetExecutedInstructions();
      if (executedWork)
        work->accepted = changed;
      for (size_t index = job->events.size(); index < inventoryEvents.size();
           ++index) {
        const auto& event = inventoryEvents[index];
        if (event.itemReference)
          throw std::logic_error(
            "Physical pickup requires synchronous publication");
        job->events.push_back(
          { FormDesc::FromFormId(event.target, world.espmFiles).ToString(),
            FormDesc::FromFormId(event.item, world.espmFiles).ToString(),
            event.container
              ? FormDesc::FromFormId(event.container, world.espmFiles)
                  .ToString()
              : std::string(),
            event.count, event.added });
      }
      if (executedWork && !waiting) {
        work->cursor = "done";
        work->log = 0;
        work->script.clear();
        work->function.clear();
        work->token.clear();
        work->awaitKey.clear();
        work->awaitKind.clear();
        work->timer.reset();
        work->failure.clear();
      }
    }
  };
  if (startup && startup->live) {
    if (!QuestJournal::HasActiveTransaction())
      throw std::logic_error(
        "Live story startup requires its durable transaction");
    run();
    if (startup->scene)
      startup->scenePlan = BuildStoryScenePlan(actor, questId, startup->scene, startup->canFace);
  } else if (startup) {
    QuestJournal::Atomic(actor, [&] {
      run();
      startup->Next("scenes");
      if (startup->scene && startup->dialogue) {
        startup->scenePlan =
          BuildSceneDialoguePlan(actor, questId, startup->scene);
        throw StartupBlocked{
          "scene.dialogue-playback",
          FormDesc::FromFormId(startup->scene, world.espmFiles).ToString()
        };
      }
      if (startup->scene)
        throw StartupBlocked{
          "scene.begin-on-quest-start",
          FormDesc::FromFormId(startup->scene, world.espmFiles).ToString()
        };
      startup->steps.push_back(startup->step);
      // A successful diagnostic must leave the campaign exactly as fresh as
      // a rejected diagnostic. Unwind before the journal can publish anything.
      throw StartupExercised{};
    });
  } else if (job || dialogue || death)
    run();
  else
    QuestJournal::Atomic(actor, run);
  return changed;
}
