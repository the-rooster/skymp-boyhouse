#include "CampaignReferencesBinding.h"
#include "CampaignReferenceFactory.h"
#include "NapiHelper.h"
#include "LocationalDataUtils.h"

Napi::Value CampaignReferencesBinding::Get(Napi::Env env, ScampServer& server,
                                           uint32_t id)
{
  auto& actor = server.GetPartOne()->worldState.GetFormAt<MpActor>(id);
  return NapiHelper::ParseJson(env, CampaignReferenceFactory::Snapshot(actor));
}

void CampaignReferencesBinding::Set(Napi::Env env, ScampServer& server,
                                    uint32_t id, Napi::Value command)
{
  const auto value =
    nlohmann::json::parse(NapiHelper::Stringify(env, command));
  if (!value.is_object() ||
      value.size() != (value.contains("instanceArea") ? 3 : 2) ||
      int(value.contains("references")) + int(value.contains("area")) +
          int(value.contains("returnDoor")) !=
        1 ||
      (value.contains("returnDoor") && !value.contains("instanceArea")))
    throw std::invalid_argument("Invalid campaign allocation command");
  const auto& level = value.at("encounterLevel");
  if (!level.is_number_integer() || level.get<int64_t>() < 1 ||
      level.get<uint64_t>() > 65535)
    throw std::invalid_argument("Invalid encounter level");
  auto& owner = server.GetPartOne()->worldState.GetFormAt<MpActor>(id);
  const bool preparing = value.contains("instanceArea");
  const auto areaId =
    preparing ? value.at("instanceArea").get<std::string>() : std::string();
  if (value.contains("area")) {
    const auto& area = value.at("area");
    if (!area.is_object() || area.size() != 3 ||
        !area.at("worldOrCell").is_number_integer() ||
        area.at("worldOrCell").get<int64_t>() <= 0 ||
        area.at("worldOrCell").get<uint64_t>() >= 0xff000000 ||
        !area.at("center").is_array() || area.at("center").size() != 3 ||
        !area.at("radius").is_number())
      throw std::invalid_argument("Invalid campaign allocation area");
    for (const auto& coordinate : area.at("center"))
      if (!coordinate.is_number())
        throw std::invalid_argument("Invalid campaign allocation center");
    const NiPoint3 center{ area["center"][0].get<float>(),
                           area["center"][1].get<float>(),
                           area["center"][2].get<float>() };
    if (preparing)
      CampaignReferenceFactory::PrepareArea(
        owner, areaId, area.at("worldOrCell").get<uint32_t>(), center,
        area.at("radius").get<float>(), level.get<uint32_t>());
    else
      CampaignReferenceFactory::EnsureArea(
        owner, area.at("worldOrCell").get<uint32_t>(), center,
        area.at("radius").get<float>(), level.get<uint32_t>());
    return;
  }
  if (value.contains("returnDoor")) {
    const auto& door = value.at("returnDoor");
    if (!door.is_object() || door.size() != 2 ||
        !door.at("id").is_number_unsigned() ||
        !door.at("id").get<uint64_t>() ||
        door.at("id").get<uint64_t>() >= 0xff000000 ||
        !door.at("cell").is_number_unsigned() ||
        !door.at("cell").get<uint64_t>() ||
        door.at("cell").get<uint64_t>() >= 0xff000000)
      throw std::invalid_argument("Invalid campaign return door");
    const auto original = door.at("id").get<uint32_t>();
    const auto copies = CampaignReferenceFactory::Prepare(
      owner, areaId, { original }, level.get<uint32_t>());
    auto& world = *owner.GetParent();
    auto& copy = world.GetFormAt<MpObjectReference>(copies.at(0));
    const auto& browser = world.GetEspm().GetBrowser();
    const auto placed = browser.LookupById(original);
    const auto source = espm::Convert<espm::REFR>(placed.rec);
    const auto loc =
      source ? source->GetData(world.GetEspmCache()).loc : nullptr;
    const auto base = browser.LookupById(copy.GetBaseId());
    if (copy.IsDisabled() || copy.IsDeleted() || !base.rec ||
        base.rec->GetType() != "DOOR" ||
        copy.GetCellOrWorld().ToFormId(world.espmFiles) !=
          door.at("cell").get<uint32_t>() ||
        !loc || copy.GetPos() != LocationalDataUtils::GetPos(loc))
      throw std::runtime_error(
        "The destination campaign has no usable original return door");
    return;
  }
  if (!value.at("references").is_array() ||
      value.at("references").size() > 4096)
    throw std::invalid_argument("Invalid campaign allocation references");
  std::vector<uint32_t> originals;
  for (const auto& ref : value.at("references")) {
    if (!ref.is_number_integer() || ref.get<int64_t>() <= 0 ||
        ref.get<uint64_t>() >= 0xff000000)
      throw std::invalid_argument("Invalid campaign original reference");
    originals.push_back(ref.get<uint32_t>());
  }
  if (preparing)
    CampaignReferenceFactory::Prepare(owner, areaId, originals,
                                      level.get<uint32_t>());
  else
    CampaignReferenceFactory::Ensure(owner, originals, level.get<uint32_t>());
}
