#include "libespm/DialogueActivationPackage.h"
#include "libespm/IterateFields.h"
#include "libespm/Loader.h"
#include "libespm/QuestAliasData.h"
#include <algorithm>
#include <array>
#include <cstring>
#include <optional>
#include <string_view>

namespace espm {
namespace {
struct Field
{
  std::string_view tag, data;
};

template <class T>
T Number(std::string_view bytes, size_t offset = 0)
{
  T value;
  if (offset > bytes.size() || bytes.size() - offset < sizeof(T))
    throw std::runtime_error("Truncated package field");
  std::memcpy(&value, bytes.data() + offset, sizeof(T));
  return value;
}

bool Text(std::string_view bytes, std::string_view text)
{
  return bytes.size() == text.size() + 1 && bytes.back() == 0 &&
    bytes.substr(0, text.size()) == text;
}

bool Is(const LookupResult& rec, const char* type)
{
  return rec.rec && !rec.rec->IsDeleted() && rec.rec->GetType() == type;
}

struct Package
{
  uint32_t parent = 0, version = 0, conditions = 0;
  bool scripted = false;
  std::array<Field, 3> types{}, values{};
  std::array<uint8_t, 3> slots{};
  std::vector<Field> procedure;
};

// Decode complete overrides of three inputs. Each UNAM indexes the parallel
// ANAM/value list. PKC2 operands select slots, not positions in that list.
std::optional<Package> ReadPackage(const LookupResult& rec, bool isTemplate,
                                   CompressedFieldsCache& cache)
{
  if (!Is(rec, "PACK"))
    return {};
  Package p;
  bool valid = true, header = false, inputs = false, footer = false;
  std::vector<Field> fields;
  IterateFields_(
    rec.rec,
    [&](const char* key, uint32_t size, const char* bytes) {
      const std::string_view tag(key, 4), data(bytes, size);
      if (tag == "PKDT") {
        valid &= !header && size == 12 &&
          Number<uint8_t>(data, 4) == (isTemplate ? 19 : 18);
        header = true;
      } else if (tag == "PKCU") {
        if (inputs || size != 12 || Number<uint32_t>(data) != 3) {
          valid = false;
          return;
        }
        inputs = true;
        const auto parent = Number<uint32_t>(data, 4);
        p.parent = parent ? rec.ToGlobalId(parent) : 0;
        p.version = Number<uint32_t>(data, 8);
      } else if (tag == "POBA") {
        footer = true;
      } else if (valid && inputs && !footer) {
        fields.push_back({ tag, data });
      } else if (!inputs && tag == "CTDA") {
        ++p.conditions;
      } else if (!inputs && tag == "VMAD") {
        p.scripted = true;
      }
    },
    cache);
  if (!valid || !header || !inputs || !footer || fields.size() < 10 ||
      (p.parent == 0) != isTemplate || fields[9].tag != "XNAM" ||
      fields[9].data.size() != 1)
    return {};
  for (size_t i = 0; i < 3; ++i) {
    if (fields[2 * i].tag != "ANAM" || fields[6 + i].tag != "UNAM" ||
        fields[6 + i].data.size() != 1)
      return {};
    p.types[i] = fields[2 * i];
    p.values[i] = fields[2 * i + 1];
    p.slots[i] = Number<uint8_t>(fields[6 + i].data);
  }
  if (p.slots[0] == p.slots[1] || p.slots[1] == p.slots[2] ||
      p.slots[0] == p.slots[2])
    return {};
  p.procedure.assign(fields.begin() + 10, fields.end());
  return p;
}

std::optional<std::array<uint8_t, 3>> ProcedureOperands(const Package& p)
{
  // Only an unconditional sequence with one DialogueActivate child. A Say
  // procedure can use identical actor inputs but is a different engine action.
  const auto& f = p.procedure;
  if (f.size() != 19 || f[0].tag != "ANAM" || !Text(f[0].data, "Sequence") ||
      f[1].tag != "CITC" || f[1].data != std::string_view("\0\0\0\0", 4) ||
      f[2].tag != "PRCB" ||
      f[2].data != std::string_view("\1\0\0\0\0\0\0\0", 8) ||
      f[3].tag != "ANAM" || !Text(f[3].data, "Procedure") ||
      f[4].tag != "CITC" || f[4].data != f[1].data || f[5].tag != "PNAM" ||
      !Text(f[5].data, "DialogueActivate") || f[6].tag != "FNAM" ||
      f[6].data != std::string_view("\1\0\0\0", 4))
    return {};
  std::array<uint8_t, 3> operands{};
  for (size_t i = 0; i < operands.size(); ++i) {
    if (f[7 + i].tag != "PKC2" || f[7 + i].data.size() != 1)
      return {};
    operands[i] = Number<uint8_t>(f[7 + i].data);
  }
  // The template ends with editor names/flags for its public inputs. Reject
  // any further branch, procedure or condition even if its name also matches.
  std::array<bool, 3> seen{};
  for (size_t i = 10; i < f.size(); i += 3) {
    if (f[i].tag != "UNAM" || f[i].data.size() != 1 ||
        f[i + 1].tag != "BNAM" || f[i + 1].data.empty() ||
        f[i + 1].data.back() != 0 || f[i + 2].tag != "PNAM" ||
        f[i + 2].data != std::string_view("\1\0\0\0", 4))
      return {};
    const auto slot = Number<uint8_t>(f[i].data);
    const auto it = std::find(p.slots.begin(), p.slots.end(), slot);
    if (it == p.slots.end() || seen[it - p.slots.begin()])
      return {};
    seen[it - p.slots.begin()] = true;
  }
  return operands;
}

const Field* Input(const Package& p, uint8_t slot, const char* type,
                   const char* tag, size_t bytes)
{
  for (size_t i = 0; i < p.slots.size(); ++i)
    if (p.slots[i] == slot && Text(p.types[i].data, type) &&
        p.values[i].tag == tag && p.values[i].data.size() == bytes)
      return &p.values[i];
  return nullptr;
}

uint32_t FixedActor(const Loader& loader, const LookupResult& quest,
                    const QuestAliasDefinition& alias)
{
  if (alias.kind != QuestAliasDefinition::Kind::Reference ||
      !alias.conditions.empty())
    return 0;
  // Other selector types must be resolved against campaign runtime state.
  for (const auto& field : alias.fields)
    if (field.first != "ALID" && field.first != "FNAM" &&
        field.first != "ALPC" && field.first != "ALUA" &&
        field.first != "ALFR" && field.first != "ALFC" &&
        field.first != "ALSP" && field.first != "VTCK")
      return 0;
  const auto forced = alias.Unsigned("ALFR"), unique = alias.Unsigned("ALUA");
  if (bool(forced) == bool(unique))
    return 0;
  if (forced)
    return quest.ToGlobalId(*forced);
  const uint32_t base = quest.ToGlobalId(*unique);
  if (!Is(loader.GetBrowser().LookupById(base), "NPC_"))
    return 0;
  const auto& refs = loader.GetPlacedActorsByBase(base);
  return refs.size() == 1 ? refs.front() : 0;
}
}

std::vector<DialogueActivationPackage> ReadQuestDialogueActivationPackages(
  const Loader& loader, uint32_t questId)
{
  const auto& browser = loader.GetBrowser();
  const auto quest = browser.LookupById(questId);
  if (!Is(quest, "QUST"))
    throw std::invalid_argument(
      "Expected a winning quest for dialogue packages");
  CompressedFieldsCache cache;
  std::vector<DialogueActivationPackage> results;
  for (const auto& alias : QuestAliasData::Read(quest.rec, cache).aliases) {
    const auto packages = alias.fields.find("ALPC");
    if (packages == alias.fields.end())
      continue;
    for (size_t index = 0; index < packages->second.size(); ++index) {
      uint32_t raw;
      std::memcpy(&raw, packages->second[index].data(),
                  sizeof(raw)); // ALPC validated by QuestAliasData
      const auto id = quest.ToGlobalId(raw);
      const auto record = browser.LookupById(id);
      const auto p = ReadPackage(record, false, cache);
      if (!p || !p->procedure.empty())
        continue;
      const auto base =
        ReadPackage(browser.LookupById(p->parent), true, cache);
      if (!base || base->version != p->version || base->conditions ||
          base->scripted)
        continue;
      const auto operands = ProcedureOperands(*base);
      if (!operands)
        continue;
      const auto validate = [&](const Package& data) {
        return Input(data, (*operands)[0], "SingleRef", "PTDA", 12) &&
          Input(data, (*operands)[1], "Location", "PLDT", 12) &&
          Input(data, (*operands)[2], "Bool", "CNAM", 1);
      };
      if (!validate(*base) || !validate(*p))
        continue;
      const auto target =
        Input(*p, (*operands)[0], "SingleRef", "PTDA", 12)->data;
      const auto location =
        Input(*p, (*operands)[1], "Location", "PLDT", 12)->data;
      const auto look =
        Number<uint8_t>(Input(*p, (*operands)[2], "Bool", "CNAM", 1)->data);
      // PTDA 0 is a specific reference. PLDT 12 is NearSelf. All other
      // target/location union variants require their own runtime resolver.
      if (Number<uint32_t>(target) != 0 || Number<uint32_t>(target, 8) != 0 ||
          Number<uint32_t>(location) != 12 ||
          Number<uint32_t>(location, 4) != 0 ||
          Number<int32_t>(location, 8) < 0 || look > 1)
        continue;
      const auto rawTarget = Number<uint32_t>(target, 4);
      if (!rawTarget)
        continue;
      const auto targetId = record.ToGlobalId(rawTarget);
      const auto actorId = FixedActor(loader, quest, alias);
      const auto isNpc = [&](uint32_t ref) {
        const auto placed = browser.LookupById(ref);
        return ref && ref != 0x14 && Is(placed, "ACHR") &&
          Is(browser.LookupById(Loader::GetReferenceBase(placed, cache)),
             "NPC_");
      };
      if (actorId == targetId || !isNpc(actorId) || !isNpc(targetId))
        continue;
      results.push_back({ alias.id, static_cast<uint32_t>(index), id,
                          p->parent, actorId, targetId,
                          Number<uint32_t>(location, 8), p->conditions,
                          look != 0, p->scripted });
    }
  }
  return results;
}
}
