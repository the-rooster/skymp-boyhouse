#include "CampaignReferenceScripts.h"
#include "WorldState.h"
#include "libespm/RecordHeaderAccess.h"
#include "papyrus-vm/VirtualMachine.h"
#include <algorithm>
#include <array>
#include <cctype>
#include <cstring>
#include <optional>
#include <set>
#include <stdexcept>

namespace {
std::string Lower(std::string value)
{
  for (auto& c : value)
    if (c >= 'A' && c <= 'Z')
      c += 'a' - 'A';
  return value;
}

void MapIds(espm::QuestScriptValue& value, const espm::LookupResult& source)
{
  if (value.type == 1 && value.formId)
    value.formId = source.ToGlobalId(value.formId);
  for (auto& element : value.elements)
    MapIds(element, source);
}

void Merge(std::vector<espm::QuestScript>& result,
           const espm::LookupResult& source, WorldState& world)
{
  const auto data =
    espm::QuestScriptData::ReadSimple(source.rec, world.GetEspmCache());
  std::set<std::string> seen;
  for (const auto& script : data.scripts) {
    const auto name = Lower(script.name);
    if (name.empty() || !seen.insert(name).second)
      throw std::runtime_error(
        "Invalid or duplicate reference script binding");
    auto existing =
      std::find_if(result.begin(), result.end(), [&](const auto& entry) {
        return Lower(entry.name) == name;
      });
    if (script.status & 2) {
      if (existing != result.end())
        result.erase(existing);
      continue;
    }
    if (existing == result.end()) {
      result.push_back({ script.name, 0, {} });
      existing = result.end() - 1;
    }
    std::set<std::string> properties;
    for (auto property : script.properties) {
      const auto propertyName = Lower(property.name);
      if (propertyName.empty() || !properties.insert(propertyName).second)
        throw std::runtime_error("Invalid or duplicate reference property");
      auto previous = std::find_if(
        existing->properties.begin(), existing->properties.end(),
        [&](const auto& entry) { return Lower(entry.name) == propertyName; });
      if (property.status == 3) {
        if (previous != existing->properties.end())
          existing->properties.erase(previous);
        continue;
      }
      MapIds(property.value, source);
      if (previous == existing->properties.end())
        existing->properties.push_back(std::move(property));
      else
        *previous = std::move(property);
    }
  }
}
}

std::vector<espm::QuestScript> CampaignReferenceScripts::Read(
  WorldState& world, const espm::LookupResult& reference,
  const std::function<std::vector<FormDesc>()>& selectedTemplates)
{
  if (!reference.rec || reference.rec->IsDeleted() ||
      (reference.rec->GetType() != "REFR" &&
       reference.rec->GetType() != "ACHR"))
    throw std::invalid_argument("Expected an owned placed reference");
  std::optional<uint32_t> baseId;
  espm::RecordHeaderAccess::IterateFields(
    reference.rec,
    [&](const char* tag, uint32_t size, const char* bytes) {
      if (std::memcmp(tag, "NAME", 4))
        return;
      if (baseId || size != 4)
        throw std::runtime_error("Malformed reference script base");
      uint32_t raw;
      std::memcpy(&raw, bytes, 4);
      baseId = reference.ToGlobalId(raw);
    },
    world.GetEspmCache());
  if (!baseId || !*baseId)
    throw std::runtime_error("Reference scripts have no base record");
  const auto& browser = world.GetEspm().GetBrowser();
  auto sourceId = *baseId;
  std::set<uint32_t> templates;
  std::optional<uint32_t> previousNpc;
  std::optional<std::vector<FormDesc>> selected;
  while (true) {
    const auto source = browser.LookupById(sourceId);
    if (!source.rec || source.rec->IsDeleted())
      throw std::runtime_error("Missing reference script base/template");
    if (source.rec->GetType() == "LVLN") {
      if (!selectedTemplates || !previousNpc)
        throw std::runtime_error(
          "Reference scripts require campaign leveled actor template selection");
      // Allocation already selected and persisted this NPC's template chain.
      // Script initialization must use that same choice, never roll again.
      if (!selected)
        selected = selectedTemplates();
      if (selected->empty() || selected->size() > 128 ||
          selected->front().ToFormId(world.espmFiles) != *baseId)
        throw std::runtime_error("Invalid campaign script template selection");
      auto current = std::find_if(selected->begin(), selected->end(),
                                  [&](const auto& value) {
        return value.ToFormId(world.espmFiles) == *previousNpc;
      });
      if (current == selected->end() || ++current == selected->end())
        throw std::runtime_error("Incomplete campaign script template selection");
      sourceId = current->ToFormId(world.espmFiles);
      const auto chosen = browser.LookupById(sourceId);
      if (!chosen.rec || chosen.rec->IsDeleted() ||
          chosen.rec->GetType() != "NPC_")
        throw std::runtime_error("Invalid selected campaign script NPC");
      continue;
    }
    if (source.rec->GetType() != "NPC_")
      break;
    const auto id = source.ToGlobalId(source.rec->GetId());
    if (!templates.insert(id).second || templates.size() > 128)
      throw std::runtime_error(
        "Reference script template cycle/depth exceeded");
    previousNpc = id;
    std::optional<uint32_t> parent;
    std::optional<uint16_t> flags;
    espm::RecordHeaderAccess::IterateFields(
      source.rec,
      [&](const char* tag, uint32_t size, const char* bytes) {
        if (!std::memcmp(tag, "TPLT", 4)) {
          if (parent || size != 4)
            throw std::runtime_error("Malformed NPC script template");
          uint32_t raw;
          std::memcpy(&raw, bytes, 4);
          parent = raw ? source.ToGlobalId(raw) : 0;
        } else if (!std::memcmp(tag, "ACBS", 4)) {
          if (flags || size != 24)
            throw std::runtime_error("Malformed NPC script template flags");
          uint16_t raw;
          std::memcpy(&raw, bytes + 18, 2);
          flags = raw;
        }
      },
      world.GetEspmCache());
    if (!flags)
      throw std::runtime_error("NPC script template has no flags");
    if (!parent.value_or(0) || !(*flags & 0x200))
      break;
    const auto next = browser.LookupById(*parent);
    if (next.rec && next.rec->GetType() != "NPC_" &&
        next.rec->GetType() != "LVLN")
      throw std::runtime_error("NPC script template target has wrong type");
    sourceId = *parent;
  }
  std::vector<espm::QuestScript> result;
  Merge(result, browser.LookupById(sourceId), world);
  Merge(result, reference, world);
  return result;
}

namespace {
std::string MotionName(std::string value)
{
  for (auto& c : value)
    c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return value;
}
std::string Symbol(const VarValue& arg)
{
  return arg.GetType() == VarValue::kType_Identifier
    ? MotionName(static_cast<const char*>(arg))
    : "";
}
bool IntegerArg(const VarValue& v, int n)
{
  return v.GetType() == VarValue::kType_Integer && static_cast<int>(v) == n;
}
bool BooleanArg(const VarValue& v, bool b)
{
  return v.GetType() == VarValue::kType_Bool && static_cast<bool>(v) == b;
}
bool IsLocal(const FunctionInfo& f, const std::string& name,
             const char* expected)
{
  return !name.empty() &&
    std::count_if(f.locals.begin(), f.locals.end(), [&](const auto& local) {
      return MotionName(local.name) == name &&
        MotionName(local.type) == expected;
    }) == 1;
}
bool OriginalMotionGetter(VirtualMachine& vm, const Object& object)
{
  if (MotionName(object.parentClassName) != "objectreference")
    return false;
  for (const auto& p : object.properties)
    if (MotionName(p.name) == "motion_keyframed")
      return false;
  for (const auto& s : object.states)
    for (const auto& fn : s.functions) {
      const auto name = MotionName(fn.name);
      if (name == "setmotiontype" || name == "is3dloaded")
        return false;
    }
  const auto source = vm.GetPexByName("ObjectReference");
  const auto script = source.fn ? source.fn() : nullptr;
  if (!script || script->objectTable.size() != 1)
    return false;
  const auto& reference = script->objectTable[0];
  if (MotionName(reference.NameIndex) != "objectreference")
    return false;
  bool query = false, change = false;
  for (const auto& state : reference.states) {
    for (const auto& named : state.functions) {
      const auto name = MotionName(named.name);
      if (name != "is3dloaded" && name != "setmotiontype")
        continue;
      const auto& method = named.function;
      if (!state.name.empty() || method.flags != 2 ||
          !method.code.instructions.empty())
        return false;
      if (name == "is3dloaded") {
        if (query || !method.params.empty() ||
            MotionName(method.returnType) != "bool")
          return false;
        query = true;
      } else {
        if (change || method.params.size() != 2 ||
            MotionName(method.returnType) != "none" ||
            MotionName(method.params[0].type) != "int" ||
            MotionName(method.params[1].type) != "bool")
          return false;
        change = true;
      }
    }
  }
  if (!query || !change)
    return false;
  for (const auto& p : reference.properties) {
    if (MotionName(p.name) != "motion_keyframed")
      continue;
    const auto& body = p.readHandler.code.instructions;
    return p.flags == 1 && !p.readHandler.flags &&
      p.readHandler.params.empty() &&
      MotionName(p.readHandler.returnType) == "int" &&
      MotionName(p.type) == "int" && body.size() == 1 &&
      body[0].op == FunctionCode::kOp_Return && body[0].args.size() == 1 &&
      IntegerArg(body[0].args[0], 4);
  }
  return false;
}
}

void CampaignModelMotion::Prepare(VirtualMachine& vm, const Object& object,
                                  const char* event, FunctionInfo& f)
{
  const auto name = MotionName(event);
  if (name != "onload" && name != "oncellattach")
    return;
  auto& ops = f.code.instructions;
  using Op = FunctionCode;
  // The renderer query may only govern a keyframe request to this same
  // reference. Reject changed branches, extra effects, and nonlocal writes.
  const std::array<std::pair<uint8_t, size_t>, 9> layout{
    { { Op::kOp_CompareEQ, 3 },
      { Op::kOp_Cast, 2 },
      { Op::kOp_JumpF, 2 },
      { Op::kOp_CallMethod, 4 },
      { Op::kOp_Cast, 2 },
      { Op::kOp_JumpF, 2 },
      { Op::kOp_PropGet, 3 },
      { Op::kOp_CallMethod, 6 },
      { Op::kOp_Jump, 1 } }
  };
  if (ops.size() != layout.size() || !f.params.empty() || f.flags ||
      MotionName(f.returnType) != "none")
    return;
  for (size_t i = 0; i < ops.size(); ++i)
    if (ops[i].op != layout[i].first || ops[i].args.size() != layout[i].second)
      return;
  const auto guard = Symbol(ops[0].args[0]);
  const auto ready = Symbol(ops[3].args[2]);
  const auto mode = Symbol(ops[6].args[2]);
  if (!IsLocal(f, guard, "bool") || !IsLocal(f, ready, "bool") ||
      !IsLocal(f, mode, "int") || guard == ready ||
      Symbol(ops[0].args[1]).empty() || !BooleanArg(ops[0].args[2], false) ||
      Symbol(ops[1].args[0]) != guard || Symbol(ops[1].args[1]) != guard ||
      Symbol(ops[2].args[0]) != guard || !IntegerArg(ops[2].args[1], 3) ||
      Symbol(ops[3].args[0]) != "is3dloaded" ||
      Symbol(ops[3].args[1]) != "self" || !IntegerArg(ops[3].args[3], 0) ||
      Symbol(ops[4].args[0]) != guard || Symbol(ops[4].args[1]) != ready ||
      Symbol(ops[5].args[0]) != guard || !IntegerArg(ops[5].args[1], 4) ||
      Symbol(ops[6].args[0]) != "motion_keyframed" ||
      Symbol(ops[6].args[1]) != "self" ||
      Symbol(ops[7].args[0]) != "setmotiontype" ||
      Symbol(ops[7].args[1]) != "self" ||
      !IsLocal(f, Symbol(ops[7].args[2]), "none") ||
      !IntegerArg(ops[7].args[3], 2) || Symbol(ops[7].args[4]) != mode ||
      !BooleanArg(ops[7].args[5], true) || !IntegerArg(ops[8].args[0], 1) ||
      !OriginalMotionGetter(vm, object))
    return;
  // Keep the original saved-variable guard, getter, operands and instruction
  // offsets. The client evaluates Is3DLoaded on its own generation when it
  // applies the requested motion. No server-side Boolean substitutes for it.
  ops[3] = { Op::kOp_Jump, { VarValue(2) } };
  ops[7].args[0] = VarValue(VarValue::kType_Identifier, kRequest);
}
