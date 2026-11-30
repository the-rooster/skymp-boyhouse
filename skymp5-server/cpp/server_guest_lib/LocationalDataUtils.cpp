#include "LocationalDataUtils.h"
#include "NiPoint3.h"

#include "libespm/GroupUtils.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/Utils.h"
#include <cmath>
#include <cstring>
#include <limits>
#include <stdexcept>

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

namespace {
espm::LookupResult ExteriorCellAt(const espm::CombineBrowser& browser,
                                  uint32_t worldId, float posX, float posY)
{
  const auto x = std::floor(posX / 4096.0);
  const auto y = std::floor(posY / 4096.0);
  constexpr auto min = std::numeric_limits<int32_t>::min();
  constexpr auto max = std::numeric_limits<int32_t>::max();
  if (!(x >= min && x <= max && y >= min && y <= max))
    return {};
  return browser.LookupExteriorCell(worldId, static_cast<int32_t>(x),
                                    static_cast<int32_t>(y));
}

bool IsInterior(const espm::LookupResult& cell,
                espm::CompressedFieldsCache& cache)
{
  std::optional<uint16_t> flags;
  espm::RecordHeaderAccess::IterateFields(
    cell.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "DATA", 4))
        return;
      // Skyrim CELL DATA occurs as both one and two bytes. Do not read past
      // the one-byte form or silently accept malformed/duplicate metadata.
      if (flags || (size != 1 && size != 2))
        throw std::runtime_error("Invalid campaign cell flags");
      uint16_t value = static_cast<uint8_t>(data[0]);
      if (size == 2)
        value |= uint16_t(static_cast<uint8_t>(data[1])) << 8;
      flags = value;
    },
    cache);
  if (!flags)
    throw std::runtime_error("Campaign cell has no flags");
  return (*flags & 1) != 0;
}
}

std::optional<uint32_t> LocationalDataUtils::WorldSpaceId(
  const espm::CombineBrowser& browser, const espm::LookupResult& record,
  espm::CompressedFieldsCache& cache)
{
  if (!record.rec || record.rec->IsDeleted() ||
      (record.rec->GetType() != "CELL" && record.rec->GetType() != "WRLD"))
    throw std::invalid_argument(
      "Reference requires a winning live CELL or WRLD");
  if (record.rec->GetType() == "WRLD")
    return record.ToGlobalId(record.rec->GetId());
  if (IsInterior(record, cache))
    return std::nullopt;
  const auto* group = espm::GetExteriorWorldGroup(browser, record.rec);
  uint32_t raw = 0;
  if (!group || !group->GetParentWRLD(raw) || !raw)
    throw std::runtime_error("Exterior cell has no parent worldspace");
  const auto id = record.ToGlobalId(raw);
  const auto parent = browser.LookupById(id);
  if (!parent.rec || parent.rec->IsDeleted() ||
      parent.rec->GetType() != "WRLD")
    throw std::runtime_error("Exterior cell parent is not a worldspace");
  return id;
}

LocationalDataUtils::CellAtPosition LocationalDataUtils::GetCellAt(
  const espm::CombineBrowser& browser, uint32_t frame, const NiPoint3& pos,
  espm::CompressedFieldsCache& cache)
{
  const auto space = browser.LookupById(frame);
  const auto worldId = WorldSpaceId(browser, space, cache);
  if (!worldId)
    return { space, true };

  const auto grid = ExteriorCellAt(browser, *worldId, pos.x, pos.y);
  if (!grid.rec || grid.rec->GetType() != "CELL" || grid.rec->IsDeleted() ||
      IsInterior(grid, cache))
    throw std::invalid_argument(
      "Reference has no unique live exterior grid CELL");
  if (space.rec->GetType() == "CELL" && space.rec != grid.rec) {
    // A persistent storage cell can contain references across a world. An
    // actual exterior grid CELL and the actor's live position must agree.
    for (const auto* group : browser.GetParentGroupsEnsured(space.rec))
      if (group->GetGroupType() == espm::GroupType::EXTERIOR_CELL_SUBBLOCK)
        throw std::invalid_argument(
          "Reference position disagrees with exterior CELL");
  }
  return { grid, false };
}

espm::LookupResult LocationalDataUtils::GetCurrentLocation(
  const espm::CombineBrowser& browser, uint32_t frame, const NiPoint3& pos,
  espm::CompressedFieldsCache& cache)
{
  const auto cell = GetCellAt(browser, frame, pos, cache).cell;
  std::optional<uint32_t> id;
  espm::RecordHeaderAccess::IterateFields(
    cell.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "XLCN", 4))
        return;
      if (size != 4 || id.has_value())
        throw std::runtime_error("Invalid current cell location field");
      uint32_t raw;
      std::memcpy(&raw, data, sizeof(raw));
      id = raw ? cell.ToGlobalId(raw) : 0;
    },
    cache);
  if (!id.value_or(0))
    return {};
  const auto location = browser.LookupById(*id);
  if (!location.rec || location.rec->IsDeleted() ||
      location.rec->GetType() != "LCTN")
    throw std::runtime_error(
      "Current cell location does not resolve to a live Location");
  return location;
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
    const auto grid = ExteriorCellAt(browser, placed.ToGlobalId(rawWorld),
                                     pos->pos[0], pos->pos[1]);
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
