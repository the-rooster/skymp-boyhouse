#pragma once
#include "libespm/CombineBrowser.h"
#include "libespm/LookupResult.h"
#include "libespm/REFR.h"
#include <cstdint>

class NiPoint3;

namespace LocationalDataUtils {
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
