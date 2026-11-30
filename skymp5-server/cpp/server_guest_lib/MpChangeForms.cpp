#include "MpChangeForms.h"
#include "JsonUtils.h"
#include <cmath>
#include <set>
#include <spdlog/spdlog.h>

namespace {
// Percentages keep their existing top-level fields for older saves/readers.
constexpr std::pair<const char*, float ActorValues::*> kActorValueFields[] = {
  { "health", &ActorValues::health },
  { "magicka", &ActorValues::magicka },
  { "stamina", &ActorValues::stamina },
  { "healRate", &ActorValues::healRate },
  { "magickaRate", &ActorValues::magickaRate },
  { "staminaRate", &ActorValues::staminaRate },
  { "healRateMult", &ActorValues::healRateMult },
  { "magickaRateMult", &ActorValues::magickaRateMult },
  { "staminaRateMult", &ActorValues::staminaRateMult }
};
std::vector<std::string> ToStringArray(const std::vector<FormDesc>& formDescs)
{
  std::vector<std::string> res(formDescs.size());
  std::transform(formDescs.begin(), formDescs.end(), res.begin(),
                 [](const FormDesc& v) { return v.ToString(); });
  return res;
}

std::vector<FormDesc> ToFormDescsArray(const std::vector<std::string>& strings)
{
  std::vector<FormDesc> res(strings.size());
  std::transform(strings.begin(), strings.end(), res.begin(),
                 [](const std::string& v) { return FormDesc::FromString(v); });
  return res;
}
}

nlohmann::json MpChangeForm::ToJson(const MpChangeForm& changeForm)
{
  auto res = nlohmann::json::object();
  res["recType"] = static_cast<int>(changeForm.recType);
  res["formDesc"] = changeForm.formDesc.ToString();
  res["baseDesc"] = changeForm.baseDesc.ToString();
  res["position"] = { changeForm.position[0], changeForm.position[1],
                      changeForm.position[2] };
  res["angle"] = { changeForm.angle[0], changeForm.angle[1],
                   changeForm.angle[2] };
  res["worldOrCellDesc"] = changeForm.worldOrCellDesc.ToString();
  res["worldInstance"] = changeForm.worldInstance;
  res["inv"] = changeForm.inv.ToJson();
  res["isHarvested"] = changeForm.isHarvested;
  if (changeForm.campaignActivationBlocked)
    res["campaignActivationBlocked"] = true;
  if (changeForm.campaignNoFavorAllowed)
    res["campaignNoFavorAllowed"] = true;
  res["isOpen"] = changeForm.isOpen;
  res["baseContainerAdded"] = changeForm.baseContainerAdded;
  res["nextRelootDatetime"] = changeForm.nextRelootDatetime;
  res["isDisabled"] = changeForm.isDisabled;
  res["profileId"] = changeForm.profileId;
  res["isDeleted"] = changeForm.isDeleted;
  res["count"] = changeForm.count;
  res["isRaceMenuOpen"] = changeForm.isRaceMenuOpen;
  res["dynamicFields"] = changeForm.dynamicFields.GetAsJson();

  if (changeForm.appearanceDump.empty()) {
    res["appearanceDump"] = nullptr;
  } else {
    res["appearanceDump"] = nlohmann::json::parse(changeForm.appearanceDump);
  }

  res["equipmentDump"] = changeForm.equipment.ToJson();

  res["learnedSpells"] = changeForm.learnedSpells.GetLearnedSpells();

  res["healthPercentage"] = changeForm.actorValues.healthPercentage;
  res["magickaPercentage"] = changeForm.actorValues.magickaPercentage;
  res["staminaPercentage"] = changeForm.actorValues.staminaPercentage;
  for (const auto& [name, member] : kActorValueFields) {
    const auto value = changeForm.actorValues.*member;
    if (!std::isfinite(value))
      throw std::runtime_error("Non-finite saved actor value");
    res["actorValues"][name] = value;
  }

  res["healthRespawnPercentage"] = changeForm.healthRespawnPercentage;
  res["magickaRespawnPercentage"] = changeForm.magickaRespawnPercentage;
  res["staminaRespawnPercentage"] = changeForm.staminaRespawnPercentage;

  res["isDead"] = changeForm.isDead;

  res["consoleCommandsAllowed"] = changeForm.consoleCommandsAllowed;

  res["spawnPoint_pos"] = { changeForm.spawnPoint.pos[0],
                            changeForm.spawnPoint.pos[1],
                            changeForm.spawnPoint.pos[2] };
  res["spawnPoint_rot"] = { changeForm.spawnPoint.rot[0],
                            changeForm.spawnPoint.rot[1],
                            changeForm.spawnPoint.rot[2] };
  res["spawnPoint_cellOrWorldDesc"] =
    changeForm.spawnPoint.cellOrWorldDesc.ToString();

  res["spawnDelay"] = changeForm.spawnDelay;
  res["effects"] = changeForm.activeMagicEffects.ToJson();

  if (!changeForm.templateChain.empty()) {
    res["templateChain"] = ToStringArray(changeForm.templateChain);
  }

  // TODO: uncomment when add script vars save feature
  // if (changeForm.lastAnimation.has_value()) {
  //   res["lastAnimation"] = *changeForm.lastAnimation;
  // }

  if (changeForm.setNodeTextureSet.has_value()) {
    res["setNodeTextureSet"] = *changeForm.setNodeTextureSet;
  }

  if (changeForm.setNodeScale.has_value()) {
    res["setNodeScale"] = *changeForm.setNodeScale;
  }

  if (changeForm.displayName.has_value()) {
    res["displayName"] = *changeForm.displayName;
  }

  if (changeForm.factions.has_value()) {
    if (changeForm.factions->size() > Faction::kMaxEntries)
      throw std::runtime_error("Too many saved faction entries");
    auto factionsJson = nlohmann::json::array();
    std::set<FormDesc> unique;
    for (const auto& faction : *changeForm.factions) {
      if (!unique.insert(faction.formDesc).second)
        throw std::runtime_error("Duplicate saved faction entry");
      nlohmann::json obj = { { "formDesc", faction.formDesc.ToString() },
                             { "rank", static_cast<int32_t>(faction.rank) } };
      factionsJson.push_back(obj);
    }
    res["factions"] = { { "entries", factionsJson } };
  }

  return res;
}

MpChangeForm MpChangeForm::JsonToChangeForm(simdjson::dom::element& element)
{
  static const JsonPointer recType("recType");
  static const JsonPointer formDesc("formDesc");
  static const JsonPointer baseDesc("baseDesc");
  static const JsonPointer position("position");
  static const JsonPointer angle("angle");
  static const JsonPointer worldOrCellDesc("worldOrCellDesc");
  static const JsonPointer inv("inv");
  static const JsonPointer isHarvested("isHarvested");
  static const JsonPointer isOpen("isOpen");
  static const JsonPointer baseContainerAdded("baseContainerAdded");
  static const JsonPointer nextRelootDatetime("nextRelootDatetime");
  static const JsonPointer isDisabled("isDisabled");
  static const JsonPointer profileId("profileId");
  static const JsonPointer isDeleted("isDeleted");
  static const JsonPointer count("count");
  static const JsonPointer isRaceMenuOpen("isRaceMenuOpen");
  static const JsonPointer appearanceDump("appearanceDump");
  static const JsonPointer equipmentDump("equipmentDump");
  static const JsonPointer learnedSpells("learnedSpells");
  static const JsonPointer dynamicFields("dynamicFields");
  static const JsonPointer healthPercentage("healthPercentage");
  static const JsonPointer magickaPercentage("magickaPercentage");
  static const JsonPointer staminaPercentage("staminaPercentage");
  static const JsonPointer isDead("isDead");
  static const JsonPointer consoleCommandsAllowed("consoleCommandsAllowed");
  static const JsonPointer spawnPointPos("spawnPoint_pos");
  static const JsonPointer spawnPointRot("spawnPoint_rot");
  static const JsonPointer spawnPointCellOrWorldDesc(
    "spawnPoint_cellOrWorldDesc");
  static const JsonPointer spawnDelay("spawnDelay");
  static const JsonPointer effects("effects");
  static const JsonPointer templateChain("templateChain");
  static const JsonPointer lastAnimation("lastAnimation");
  static const JsonPointer setNodeTextureSet("setNodeTextureSet");
  static const JsonPointer setNodeScale("setNodeScale");
  static const JsonPointer displayName("displayName");
  static const JsonPointer factions("factions");
  static const JsonPointer healthRespawnPercentage("healthRespawnPercentage");
  static const JsonPointer magickaRespawnPercentage(
    "magickaRespawnPercentage");
  static const JsonPointer staminaRespawnPercentage(
    "staminaRespawnPercentage");

  MpChangeForm res;
  ReadEx(element, recType, &res.recType);

  const char* tmp;
  simdjson::dom::element jTmp;

  ReadEx(element, formDesc, &tmp);
  res.formDesc = FormDesc::FromString(tmp);

  ReadEx(element, baseDesc, &tmp);
  res.baseDesc = FormDesc::FromString(tmp);

  ReadEx(element, position, &jTmp);
  for (int i = 0; i < 3; ++i) {
    ReadEx(jTmp, i, &res.position[i]);
  }

  ReadEx(element, angle, &jTmp);
  for (int i = 0; i < 3; ++i) {
    ReadEx(jTmp, i, &res.angle[i]);
  }

  ReadEx(element, worldOrCellDesc, &tmp);
  res.worldOrCellDesc = FormDesc::FromString(tmp);
  // Old saves predate instancing and belong to the shared realm.
  auto instanceValue = element.at_key("worldInstance");
  if (instanceValue.error() != simdjson::NO_SUCH_FIELD) {
    ReadEx(element, JsonPointer("worldInstance"), &res.worldInstance);
    if (res.worldInstance.size() > 128) {
      throw std::runtime_error("worldInstance exceeds 128 bytes");
    }
  }

  ReadEx(element, inv, &jTmp);
  res.inv = Inventory::FromJson(jTmp);

  ReadEx(element, isHarvested, &res.isHarvested);
  if (element.at_key("campaignActivationBlocked").error() != simdjson::NO_SUCH_FIELD)
    ReadEx(element, JsonPointer("campaignActivationBlocked"), &res.campaignActivationBlocked);
  if (element.at_key("campaignNoFavorAllowed").error() != simdjson::NO_SUCH_FIELD)
    ReadEx(element, JsonPointer("campaignNoFavorAllowed"), &res.campaignNoFavorAllowed);
  ReadEx(element, isOpen, &res.isOpen);
  ReadEx(element, baseContainerAdded, &res.baseContainerAdded);
  ReadEx(element, nextRelootDatetime, &res.nextRelootDatetime);
  ReadEx(element, isDisabled, &res.isDisabled);
  ReadEx(element, profileId, &res.profileId);

  if (element.at_pointer(isDeleted.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, isDeleted, &res.isDeleted);
  }

  if (element.at_pointer(count.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, count, &res.count);
  }

  ReadEx(element, isRaceMenuOpen, &res.isRaceMenuOpen);

  ReadEx(element, appearanceDump, &jTmp);
  res.appearanceDump = simdjson::minify(jTmp);
  if (res.appearanceDump == "null") {
    res.appearanceDump.clear();
  }

  ReadEx(element, equipmentDump, &jTmp);
  std::string eqDump = simdjson::minify(jTmp);
  if (eqDump == "null") {
    eqDump.clear();
  } else {
    auto equipment = nlohmann::json::parse(eqDump);
    if (!equipment.contains("numChanges")) {
      equipment["numChanges"] = 0;
      eqDump = equipment.dump();
      spdlog::info("MpChangeForm::JsonToChangeForm {} - Missing 'numChanges' "
                   "key, setting to 0",
                   res.formDesc.ToString());
    }
  }

  if (eqDump.size() > 0) {
    res.equipment = Equipment::FromJson(nlohmann::json::parse(eqDump));
  } else {
    res.equipment = Equipment();
  }

  if (element.at_pointer(learnedSpells.GetData()).error() ==
      simdjson::error_code::SUCCESS) {

    std::vector<LearnedSpells::Data::key_type> learnedSpellsData;

    ReadVector(element, learnedSpells, &learnedSpellsData);

    for (const auto spellId : learnedSpellsData) {
      res.learnedSpells.LearnSpell(spellId);
    }
  }

  ReadEx(element, healthPercentage, &res.actorValues.healthPercentage);
  ReadEx(element, magickaPercentage, &res.actorValues.magickaPercentage);
  ReadEx(element, staminaPercentage, &res.actorValues.staminaPercentage);
  auto savedValues = element["actorValues"];
  if (savedValues.error() != simdjson::error_code::NO_SUCH_FIELD) {
    auto values = savedValues.value();
    for (const auto& [name, member] : kActorValueFields) {
      ReadEx(values, JsonPointer(name), &(res.actorValues.*member));
      if (!std::isfinite(res.actorValues.*member))
        throw std::runtime_error("Non-finite saved actor value");
    }
  }

  if (element.at_pointer(healthRespawnPercentage.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, healthRespawnPercentage, &res.healthRespawnPercentage);
  }

  if (element.at_pointer(magickaRespawnPercentage.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, magickaRespawnPercentage, &res.magickaRespawnPercentage);
  }

  if (element.at_pointer(staminaRespawnPercentage.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, staminaRespawnPercentage, &res.staminaRespawnPercentage);
  }

  ReadEx(element, isDead, &res.isDead);

  if (element.at_pointer(consoleCommandsAllowed.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, consoleCommandsAllowed, &res.consoleCommandsAllowed);
  }

  simdjson::dom::element jDynamicFields;
  ReadEx(element, dynamicFields, &jDynamicFields);
  res.dynamicFields = DynamicFields::FromJson(nlohmann::json::parse(
    static_cast<std::string>(simdjson::minify(jDynamicFields))));

  ReadEx(element, spawnPointPos, &jTmp);
  for (int i = 0; i < 3; ++i) {
    ReadEx(jTmp, i, &res.spawnPoint.pos[i]);
  }

  ReadEx(element, spawnPointRot, &jTmp);
  for (int i = 0; i < 3; ++i) {
    ReadEx(jTmp, i, &res.spawnPoint.rot[i]);
  }

  ReadEx(element, spawnPointCellOrWorldDesc, &tmp);
  res.spawnPoint.cellOrWorldDesc = FormDesc::FromString(tmp);

  ReadEx(element, spawnDelay, &res.spawnDelay);

  if (element.at_pointer(effects.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, effects, &jTmp);
    res.activeMagicEffects = ActiveMagicEffectsMap::FromJson(jTmp);
  }

  if (element.at_pointer(templateChain.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    std::vector<std::string> data;
    ReadVector(element, templateChain, &data);
    res.templateChain = ToFormDescsArray(data);
  }

  if (element.at_pointer(lastAnimation.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    const char* tmp;
    ReadEx(element, lastAnimation, &tmp);
    res.lastAnimation = tmp;
  }

  if (element.at_pointer(setNodeTextureSet.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    simdjson::dom::element data;
    ReadEx(element, setNodeTextureSet, &data);

    if (res.setNodeTextureSet == std::nullopt) {
      res.setNodeTextureSet = std::map<std::string, std::string>();
    }

    for (auto [key, value] : data.get_object()) {
      std::string keyStr = key.data();
      std::string valueStr = value.get_string().value().data();
      res.setNodeTextureSet->emplace(keyStr, valueStr);
    }
  }

  if (element.at_pointer(setNodeScale.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    simdjson::dom::element data;
    ReadEx(element, setNodeScale, &data);

    if (res.setNodeScale == std::nullopt) {
      res.setNodeScale = std::map<std::string, float>();
    }

    for (auto [key, value] : data.get_object()) {
      std::string keyStr = key.data();
      float valueFloat = static_cast<float>(value.get_double().value());
      res.setNodeScale->emplace(keyStr, valueFloat);
    }
  }

  if (element.at_pointer(displayName.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    const char* tmp;
    ReadEx(element, displayName, &tmp);
    res.displayName = tmp;
  }

  if (element.at_pointer(factions.GetData()).error() ==
      simdjson::error_code::SUCCESS) {
    ReadEx(element, factions, &jTmp);
    static const JsonPointer entries("entries");

    simdjson::dom::element parsedEntries;
    ReadEx(jTmp, entries, &parsedEntries);
    const auto array = parsedEntries.get_array().value();
    if (array.size() > Faction::kMaxEntries)
      throw std::runtime_error("Too many saved faction entries");
    std::vector<Faction> factions;
    factions.reserve(array.size());
    std::set<FormDesc> unique;
    static const JsonPointer rank("rank");
    for (const auto& jEntry : array) {
      Faction fact = Faction();
      const char* tmp;
      ReadEx(jEntry, formDesc, &tmp);
      fact.formDesc = FormDesc::FromString(tmp);

      if (!unique.insert(fact.formDesc).second)
        throw std::runtime_error("Duplicate saved faction entry");
      int64_t rankTemp = 0;
      ReadEx(jEntry, rank, &rankTemp);
      // Older writers cast int8 ranks directly to uint32, producing values
      // 2^32-128 through 2^32-1 for negative ranks. Accept exactly that legacy
      // encoding; arbitrary out-of-range integers must never silently narrow.
      constexpr int64_t uint32Span = int64_t(1) << 32;
      if (rankTemp >= uint32Span - 128 && rankTemp < uint32Span)
        rankTemp -= uint32Span;
      if (rankTemp < -128 || rankTemp > 127)
        throw std::runtime_error("Saved faction rank is out of range");
      fact.rank = static_cast<int8_t>(rankTemp);
      factions.push_back(std::move(fact));
    }

    res.factions = factions;
  }

  return res;
}

void LearnedSpells::LearnSpell(const Data::key_type spellId)
{
  _learnedSpellIds.emplace(spellId);
}

void LearnedSpells::ForgetSpell(const Data::key_type spellId)
{
  _learnedSpellIds.erase(spellId);
}

size_t LearnedSpells::Count() const noexcept
{
  return _learnedSpellIds.size();
}

bool LearnedSpells::IsSpellLearned(const Data::key_type spellId) const
{
  return _learnedSpellIds.count(spellId) != 0;
}

std::vector<LearnedSpells::Data::key_type> LearnedSpells::GetLearnedSpells()
  const
{
  return std::vector(_learnedSpellIds.begin(), _learnedSpellIds.end());
}
