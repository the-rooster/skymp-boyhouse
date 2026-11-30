#pragma once
#include "LookupResult.h"
#include <cstdint>

namespace espm {
class CombineBrowser;
class CompressedFieldsCache;

// A shared INFO provides lines only. Its parent quest, conditions, links and
// fragments never replace those of the INFO selected by the player.
struct SharedDialogueResponse
{
  uint32_t info = 0;
  uint32_t lines = 0;
  static SharedDialogueResponse Read(const CombineBrowser& browser,
                                     const LookupResult& owner,
                                     CompressedFieldsCache& cache);
};
}
