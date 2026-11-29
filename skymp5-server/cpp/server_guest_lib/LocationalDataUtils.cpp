#include "LocationalDataUtils.h"
#include "NiPoint3.h"

#include "libespm/GroupUtils.h"
#include "libespm/RecordHeaderAccess.h"
#include <cmath>
#include <limits>
#include "libespm/Utils.h"

const NiPoint3& LocationalDataUtils::GetPos(
  const espm::REFR::LocationalData* locationalData)
{
  return *reinterpret_cast<const NiPoint3*>(locationalData->pos);
}

NiPoint3 LocationalDataUtils::GetRot(
  const espm::REFR::LocationalData* locationalData)
{
  static const auto kPi = std::acos(-1.f);
  return { locationalData->rotRadians[0] / kPi * 180.f,
           locationalData->rotRadians[1] / kPi * 180.f,
           locationalData->rotRadians[2] / kPi * 180.f };
}

uint32_t LocationalDataUtils::GetWorldOrCell(
  const espm::CombineBrowser& br, const espm::LookupResult& refrLookupRes)
{
  auto mapping = br.GetCombMapping(refrLookupRes.fileIdx);
  uint32_t worldOrCell = espm::utils::GetMappedId(
    espm::GetWorldOrCell(br, refrLookupRes.rec), *mapping);
  return worldOrCell;
}

espm::LookupResult LocationalDataUtils::GetEditorLocation(
  const espm::CombineBrowser& browser, uint32_t id,
  espm::CompressedFieldsCache& cache)
{
  const auto placed = browser.LookupById(id);
  if (!placed.rec || placed.rec->IsDeleted() ||
      (placed.rec->GetType() != "REFR" && placed.rec->GetType() != "ACHR"))
    return {};
  const auto* parent = espm::GetCellGroup(browser, placed.rec);
  uint32_t rawCell = 0;
  if (!parent || !parent->GetParentCELL(rawCell) || !rawCell)
    return {};

  uint32_t cellId = placed.ToGlobalId(rawCell);
  if (const auto* exterior =
        espm::GetExteriorWorldGroup(browser, placed.rec)) {
    // Persistent exterior refs live under a storage cell. Their editor
    // positions identify the real grid cell, including negative coordinates.
    uint32_t rawWorld = 0;
    const auto pos =
      reinterpret_cast<const espm::REFR*>(placed.rec)->GetData(cache).loc;
    if (!exterior->GetParentWRLD(rawWorld) || !rawWorld || !pos)
      return {};
    const double x = std::floor(pos->pos[0] / 4096.0);
    const double y = std::floor(pos->pos[1] / 4096.0);
    constexpr auto min = std::numeric_limits<int32_t>::min();
    constexpr auto max = std::numeric_limits<int32_t>::max();
    if (!(x >= min && x <= max && y >= min && y <= max))
      return {};
    const auto grid = browser.LookupExteriorCell(placed.ToGlobalId(rawWorld),
                                                 static_cast<int32_t>(x),
                                                 static_cast<int32_t>(y));
    if (!grid.rec)
      return {};
    cellId = grid.ToGlobalId(grid.rec->GetId());
  }
  const auto cell = browser.LookupById(cellId);
  if (!cell.rec || cell.rec->IsDeleted() || cell.rec->GetType() != "CELL")
    return {};
  uint32_t locationId = 0;
  espm::RecordHeaderAccess::IterateFields(
    cell.rec,
    [&](const char* tag, uint32_t size, const char* bytes) {
      if (!std::memcmp(tag, "XLCN", 4) && size == 4) {
        uint32_t raw;
        std::memcpy(&raw, bytes, sizeof(raw));
        locationId = raw ? cell.ToGlobalId(raw) : 0;
      }
    },
    cache);
  const auto loc = browser.LookupById(locationId);
  return loc.rec && !loc.rec->IsDeleted() && loc.rec->GetType() == "LCTN"
    ? loc
    : espm::LookupResult{};
}
