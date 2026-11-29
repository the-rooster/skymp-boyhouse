#pragma once
#include "LookupResult.h"
#include <vector>

namespace espm {
// Returns the winning placed target's global ID, or zero for an absent link.
// A zero keyword selects only the unkeyworded link.
uint32_t GetLinkedReferenceId(const LookupResult& placed, uint32_t keyword,
                              CompressedFieldsCache& cache);
// Live authored targets for dependency discovery, in record order.
std::vector<uint32_t> GetLinkedReferenceIds(const LookupResult& placed,
                                            CompressedFieldsCache& cache);
}
