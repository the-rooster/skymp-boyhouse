#pragma once
#include "libespm/CombineBrowser.h"
#include "libespm/LookupResult.h"
#include "libespm/REFR.h"
#include <cstdint>
#include <optional>

class NiPoint3;

namespace LocationalDataUtils {
struct CellAtPosition
{
  espm::LookupResult cell;
  bool interior;
};
std::optional<uint32_t> WorldSpaceId(const espm::CombineBrowser& browser,
                                     const espm::LookupResult& space,
                                     espm::CompressedFieldsCache& cache);
CellAtPosition GetCellAt(const espm::CombineBrowser& browser, uint32_t frame,
                         const NiPoint3& pos,
                         espm::CompressedFieldsCache& cache);
const NiPoint3& GetPos(const espm::REFR::LocationalData* locationalData);
NiPoint3 GetRot(const espm::REFR::LocationalData* locationalData);
// Resolve the current authoritative frame. A worldspace frame uses the
// current grid coordinates; an unassigned winning CELL has no Location.
espm::LookupResult GetCurrentLocation(const espm::CombineBrowser& browser,
                                      uint32_t frame, const NiPoint3& pos,
                                      espm::CompressedFieldsCache& cache);
espm::LookupResult GetEditorLocation(const espm::CombineBrowser& browser,
                                     uint32_t id,
                                     espm::CompressedFieldsCache& cache);
uint32_t GetWorldOrCell(const espm::CombineBrowser& br,
                        const espm::LookupResult& refrLookupRes);
}
