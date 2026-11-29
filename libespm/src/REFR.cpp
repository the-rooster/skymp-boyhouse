#include "libespm/REFR.h"
#include "libespm/CombineBrowser.h"
#include "libespm/LinkedReference.h"
#include "libespm/RecordHeaderAccess.h"
#include <stdexcept>

namespace espm {

namespace {
template <class F>
void VisitLinkedReferences(const LookupResult& placed,
                           CompressedFieldsCache& cache, F visit)
{
  const auto isPlaced = [](const RecordHeader* record) {
    return record && !record->IsDeleted() &&
      (record->GetType() == "REFR" || record->GetType() == "ACHR");
  };
  if (!isPlaced(placed.rec) || !placed.parent)
    return;
  RecordHeaderAccess::IterateFields(
    placed.rec,
    [&](const char* tag, uint32_t size, const char* data) {
      if (std::memcmp(tag, "XLKR", 4))
        return;
      if (size != 4 && size != 8)
        throw std::runtime_error("Malformed placed reference XLKR");
      uint32_t rawKeyword = 0;
      if (size == 8)
        std::memcpy(&rawKeyword, data, sizeof(rawKeyword));
      uint32_t rawTarget;
      std::memcpy(&rawTarget, data + size - sizeof(rawTarget), sizeof(rawTarget));
      const auto target = rawTarget ? placed.ToGlobalId(rawTarget) : 0;
      visit(rawKeyword ? placed.ToGlobalId(rawKeyword) : 0,
            target && isPlaced(placed.parent->LookupById(target).rec) ? target : 0);
    },
    cache);
}
}

uint32_t GetLinkedReferenceId(const LookupResult& placed, uint32_t keyword,
                              CompressedFieldsCache& cache)
{
  uint32_t target = 0;
  bool matched = false;
  VisitLinkedReferences(placed, cache, [&](uint32_t key, uint32_t id) {
    if (key != keyword)
      return;
    if (matched)
      throw std::runtime_error("Duplicate placed reference link keyword");
    matched = true;
    target = id;
  });
  return target;
}

std::vector<uint32_t> GetLinkedReferenceIds(const LookupResult& placed,
                                            CompressedFieldsCache& cache)
{
  std::vector<uint32_t> result;
  VisitLinkedReferences(placed, cache, [&](uint32_t, uint32_t target) {
    if (target)
      result.push_back(target);
  });
  return result;
}

REFR::Data REFR::GetData(
  CompressedFieldsCache& compressedFieldsCache) const noexcept
{
  Data result;
  espm::RecordHeaderAccess::IterateFields(
    this,
    [&](const char* type, uint32_t dataSize, const char* data) {
      if (!std::memcmp(type, "NAME", 4)) {
        result.baseId = *reinterpret_cast<const uint32_t*>(data);
      } else if (!std::memcmp(type, "XSCL", 4)) {
        result.scale = *reinterpret_cast<const float*>(data);
      } else if (!std::memcmp(type, "DATA", 4)) {
        result.loc = reinterpret_cast<const LocationalData*>(data);
      } else if (!std::memcmp(type, "XTEL", 4)) {
        result.teleport = reinterpret_cast<const DoorTeleport*>(data);
      } else if (!std::memcmp(type, "XPRM", 4)) {
        result.boundsDiv2 = reinterpret_cast<const float*>(data);
      } else if (!std::memcmp(type, "XCNT", 4)) {
        result.count = *reinterpret_cast<const uint32_t*>(data);
      } else if (!std::memcmp(type, "XAPD", 4)) {
        result.isParentActivationOnly =
          *reinterpret_cast<const uint8_t*>(data);
      } else if (!std::memcmp(type, "XAPR", 4)) {
        ActivationParentInfo info;
        info = *reinterpret_cast<const ActivationParentInfo*>(data);
        result.activationParents.push_back(info);
      } else if (!std::memcmp(type, "XLKR", 4)) {
        [[likely]] if (dataSize == 8) {
          result.linkedRefKeywordId = *reinterpret_cast<const uint32_t*>(data);
          result.linkedRefId = *reinterpret_cast<const uint32_t*>(data + 4);
        } else if (dataSize == 4) {
          result.linkedRefId = *reinterpret_cast<const uint32_t*>(data);
        }
      } else if (!std::memcmp(type, "XOWN", 4)) {
        result.ownerFaction = *reinterpret_cast<const uint32_t*>(data);
      } else if (!std::memcmp(type, "FULL", 4)) {
        result.mapMarkerName = *reinterpret_cast<const lstring*>(data);
      } else if (!std::memcmp(type, "FNAM", 4)) {
        result.mapMarkerFlags = *reinterpret_cast<const MapMarkerFlags*>(data);
      } else if (!std::memcmp(type, "TNAM", 4)) {
        result.mapMarkerType = *reinterpret_cast<const MapMarkerType*>(data);
      }
    },
    compressedFieldsCache);
  return result;
}

}
