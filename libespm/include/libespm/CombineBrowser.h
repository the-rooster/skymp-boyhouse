#pragma once
#include "CellOrGridPos.h"
#include "GroupStack.h"
#include "IdMapping.h"
#include "LookupResult.h"
#include <map>
#include <mutex>
#include <tuple>

namespace espm {

class RecordHeader;
class Browser;

class CombineBrowser
{
  friend class Combiner;

public:
  // Returns default constructed LookupResult on failure
  // Gets record from the last file in the load order
  LookupResult LookupById(uint32_t formId) const noexcept;

  // Returns a record for each file adding/editing record with such id
  std::vector<LookupResult> LookupByIdAll(uint32_t formId) const noexcept;

  std::pair<const RecordHeader**, size_t> FindNavMeshes(
    uint32_t worldSpaceId, CellOrGridPos cellOrGridPos) const noexcept;

  std::vector<const std::vector<const RecordHeader*>*> GetRecordsByType(
    const char* type) const;

  std::vector<LookupResult> GetDistinctRecordsByType(const char* type) const;

  // Winning INFOs remain grouped by topic so ambiguous siblings can be refused.
  const std::vector<uint32_t>& PlayerDialogueRoots(uint32_t npcBase) const;
  uint32_t SoleTopicInfo(uint32_t topic) const;
  const std::vector<uint32_t>& PlayerTopicInfos(uint32_t topic) const;

  // Skyrim represents Player with NPC_ 0x7 in authored RELA records.
  int GetPlayerRelationshipRank(uint32_t npcBase) const;

  // Winning exterior CELL for an authored grid position in a given worldspace.
  LookupResult LookupExteriorCell(uint32_t world, int32_t x, int32_t y) const;

  std::vector<const std::vector<const RecordHeader*>*> GetRecordsAtPos(
    uint32_t cellOrWorld, int16_t cellX, int16_t cellY) const;

  // Returns nullptr on failure
  const IdMapping* GetCombMapping(size_t fileIndex) const noexcept;
  const IdMapping* GetRawMapping(size_t fileIndex) const noexcept;

  // CompressedFieldsCache is not logically related to Combiner, this method is
  // added for usability
  espm::CompressedFieldsCache& GetCache() const noexcept;

  const GroupStack& GetParentGroupsEnsured(const RecordHeader* rec) const;
  const std::vector<const void*>& GetSubsEnsured(
    const GroupHeader* group) const;

private:
  struct Source
  {
    Browser* br = nullptr;
    std::string fileName;
    std::unique_ptr<espm::IdMapping> toComb, toRaw;
  };

  struct Impl
  {
    CompressedFieldsCache cache;

    std::array<Source, 256> sources;
    size_t numSources = 0;
    int32_t GetFileIndex(const char* fileName) const noexcept;
  };
  using CellGrid = std::tuple<uint32_t, int32_t, int32_t>;
  void IndexTopicInfos() const;
  mutable std::once_flag buildTopicInfos;
  mutable std::map<uint32_t, std::vector<uint32_t>> dialogueRoots;
  mutable std::map<uint32_t, std::vector<uint32_t>> playerTopicInfos;

  mutable std::once_flag buildPlayerRelations;
  mutable std::map<uint32_t, int> playerRelations;
  mutable std::once_flag buildExteriorCells;
  mutable std::map<CellGrid, uint32_t> exteriorCells;
  std::shared_ptr<Impl> pImpl;

  CombineBrowser() = default;
  CombineBrowser(const CombineBrowser&) = delete;
  void operator=(const CombineBrowser&) = delete;
};

}
