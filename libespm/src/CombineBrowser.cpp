#include "libespm/CombineBrowser.h"
#include "libespm/Browser.h"
#include "libespm/CTDA.h"
#include "libespm/GroupHeader.h"
#include "libespm/GroupUtils.h"
#include "libespm/RecordHeader.h"
#include "libespm/RecordHeaderAccess.h"
#include "libespm/Utils.h"
#include <array>
#include <cstring>
#include <fmt/format.h>
#include <memory>
#include <optional>
#include <unordered_set>

namespace espm {

int32_t CombineBrowser::Impl::GetFileIndex(const char* fileName) const noexcept
{
  // returns index of sources array or -1 if not found
  if (fileName[0] != '\0') {
    for (size_t i = 0; i < sources.size(); ++i) {
      if (sources[i].fileName == fileName) {
        return i;
      }
    }
  }
  return -1;
}

LookupResult CombineBrowser::LookupById(uint32_t combFormId) const noexcept
{
  // Otherwise, we'll find a TES4 record in Skyrim.esm which is not relevant
  // for CombineBrowser use cases
  if (combFormId == 0) {
    return LookupResult();
  }

  const RecordHeader* resRec = nullptr;
  uint8_t resFileIdx = 0;
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    auto& src = pImpl->sources[i];
    const uint32_t rawFormId = utils::GetMappedId(combFormId, *src.toRaw);
    if (rawFormId >= 0xff000000)
      continue;
    auto rec = src.br->LookupById(rawFormId);
    if (rec) {
      resRec = rec;
      resFileIdx = (uint8_t)i;
    }
  }
  return resRec ? LookupResult(this, resRec, resFileIdx) : LookupResult();
}

std::vector<LookupResult> CombineBrowser::LookupByIdAll(
  uint32_t combFormId) const noexcept
{
  std::vector<LookupResult> res;
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    auto& src = pImpl->sources[i];
    const uint32_t rawFormId = utils::GetMappedId(combFormId, *src.toRaw);
    if (rawFormId >= 0xff000000)
      continue;
    const RecordHeader* rec = src.br->LookupById(rawFormId);
    if (rec) {
      res.push_back({ this, rec, static_cast<uint8_t>(i) });
    }
  }
  return res;
}

std::pair<const RecordHeader**, size_t> CombineBrowser::FindNavMeshes(
  uint32_t worldSpaceId, CellOrGridPos cellOrGridPos) const noexcept
{
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    auto& src = pImpl->sources[i];
    const uint32_t rawFormId = utils::GetMappedId(worldSpaceId, *src.toRaw);
    if (rawFormId >= 0xff000000)
      continue;
    auto p = src.br->FindNavMeshes(worldSpaceId, cellOrGridPos);
    auto front = p.first;
    auto size = p.second;
    if (front && *front) {
      return { front, size };
    }
  }
  return { nullptr, 0 };
}

std::vector<const std::vector<const RecordHeader*>*>
CombineBrowser::GetRecordsByType(const char* type) const
{
  std::vector<const std::vector<const RecordHeader*>*> res;
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    res.push_back(&pImpl->sources[i].br->GetRecordsByType(type));
  }
  return res;
}

std::vector<LookupResult> CombineBrowser::GetDistinctRecordsByType(
  const char* type) const
{
  if (pImpl->numSources == 0) {
    return {};
  }

  std::unordered_set<formId> formSet;
  std::vector<LookupResult> result;
  for (size_t i = pImpl->numSources - 1; i != static_cast<size_t>(-1); --i) {
    const auto& records = pImpl->sources[i].br->GetRecordsByType(type);
    formSet.reserve(records.size());
    result.reserve(records.size());

    for (auto record : records) {
      auto mappedId =
        utils::GetMappedId(record->GetId(), *pImpl->sources[i].toComb);
      if (formSet.insert(mappedId).second) {
        result.push_back(LookupResult(this, record, static_cast<uint8_t>(i)));
      }
    }
  }

  return result;
}

void CombineBrowser::IndexTopicInfos() const
{
  std::call_once(buildTopicInfos, [&] {
    std::map<uint32_t, std::vector<uint32_t>> index;
    for (const auto& candidate : GetDistinctRecordsByType("INFO")) {
      if (candidate.rec->IsDeleted())
        continue;
      for (const auto* group : GetParentGroupsEnsured(candidate.rec)) {
        uint32_t raw;
        if (group->GetParentDIAL(raw)) {
          const auto key = candidate.ToGlobalId(raw);
          const auto id = candidate.ToGlobalId(candidate.rec->GetId());
          index[key].push_back(id);
        }
      }
    }
    std::map<uint32_t, std::vector<uint32_t>> roots;
    for (const auto& branch : GetDistinctRecordsByType("DLBR")) {
      uint32_t root = 0;
      RecordHeaderAccess::IterateFields(
        branch.rec,
        [&](const char* tag, uint32_t size, const char* bytes) {
          if (!std::memcmp(tag, "SNAM", 4) && size == 4) {
            uint32_t raw;
            std::memcpy(&raw, bytes, 4);
            root = raw ? branch.ToGlobalId(raw) : 0;
          }
        },
        GetCache());
      auto at = index.find(root);
      if (at == index.end() || at->second.size() > 128 ||
          branch.rec->IsDeleted())
        continue;
      for (const auto id : at->second) {
        const auto info = LookupById(id);
        uint32_t npc = 0;
        bool stage = false;
        RecordHeaderAccess::IterateFields(
          info.rec,
          [&](const char* tag, uint32_t size, const char* bytes) {
            if (std::memcmp(tag, "CTDA", 4) || size != sizeof(CTDA))
              return;
            CTDA c;
            std::memcpy(&c, bytes, size);
            if (c.functionIndex == 72 && !c.operatorFlag &&
                c.comparisonValue == 1.f)
              npc = info.ToGlobalId(c.GetDefaultData().firstParameter);
            if (c.functionIndex == 58)
              stage = true;
          },
          GetCache());
        if (npc && stage)
          roots[npc].push_back(id);
      }
    }
    dialogueRoots = std::move(roots);
    playerTopicInfos = std::move(index);
  });
}

const std::vector<uint32_t>& CombineBrowser::PlayerDialogueRoots(
  uint32_t npcBase) const
{
  IndexTopicInfos();
  static const std::vector<uint32_t> empty;
  const auto at = dialogueRoots.find(npcBase);
  return at == dialogueRoots.end() ? empty : at->second;
}

uint32_t CombineBrowser::SoleTopicInfo(uint32_t topic) const
{
  const auto& infos = PlayerTopicInfos(topic);
  return infos.size() == 1 ? infos.front() : 0;
}

const std::vector<uint32_t>& CombineBrowser::PlayerTopicInfos(
  uint32_t topic) const
{
  IndexTopicInfos();
  static const std::vector<uint32_t> empty;
  const auto at = playerTopicInfos.find(topic);
  return at == playerTopicInfos.end() ? empty : at->second;
}

int CombineBrowser::GetPlayerRelationshipRank(uint32_t npcBase) const
{
  constexpr int ambiguousRank = 5; // Authored ranks range from -4 through 4.
  std::call_once(buildPlayerRelations, [&] {
    std::map<uint32_t, int> ranks;
    for (const auto& rel : GetDistinctRecordsByType("RELA")) {
      if (rel.rec->IsDeleted() ||
          LookupById(rel.ToGlobalId(rel.rec->GetId())).rec != rel.rec)
        continue;
      bool found = false;
      RecordHeaderAccess::IterateFields(
        rel.rec,
        [&](const char* tag, uint32_t size, const char* data) {
          if (std::memcmp(tag, "DATA", 4))
            return;
          if (found || size != 16)
            throw std::runtime_error("Invalid RELA data");
          found = true;
          uint32_t first, second;
          uint16_t level;
          std::memcpy(&first, data, 4);
          std::memcpy(&second, data + 4, 4);
          std::memcpy(&level, data + 8, 2);
          first = rel.ToGlobalId(first);
          second = rel.ToGlobalId(second);
          if (first != 7 && second != 7)
            return;
          const auto npc = first == 7 ? second : first;
          if (!npc || level > 8)
            throw std::runtime_error("Invalid player relationship");
          const int rank = 4 - static_cast<int>(level);
          const auto [it, inserted] = ranks.emplace(npc, rank);
          if (!inserted && it->second != rank)
            it->second = ambiguousRank;
        },
        pImpl->cache);
      if (!found)
        throw std::runtime_error("Missing RELA data");
    }
    playerRelations.swap(ranks);
  });
  const auto it = playerRelations.find(npcBase);
  if (it == playerRelations.end())
    return 0;
  if (it->second == ambiguousRank)
    throw std::runtime_error("Ambiguous authored player relationship");
  return it->second;
}

LookupResult CombineBrowser::LookupExteriorCell(uint32_t world, int32_t x,
                                                int32_t y) const
{
  std::call_once(buildExteriorCells, [&] {
    std::map<CellGrid, uint32_t> cells;
    CompressedFieldsCache cache;
    for (const auto& cell : GetDistinctRecordsByType("CELL")) {
      if (cell.rec->IsDeleted())
        continue;
      const auto& parents = GetParentGroupsEnsured(cell.rec);
      uint32_t rawWorld = 0;
      bool inGrid = false;
      for (const auto* group : parents) {
        if (group->GetGroupType() == GroupType::WORLD_CHILDREN)
          group->GetParentWRLD(rawWorld);
        if (group->GetGroupType() == GroupType::EXTERIOR_CELL_SUBBLOCK)
          inGrid = true;
      }
      // Each world also stores a persistent CELL outside the grid. Some
      // persistent cells have an XCLC of (0,0), just like the real grid cell.
      if (!rawWorld || !inGrid)
        continue;
      std::optional<CellGrid> key;
      bool malformed = false;
      RecordHeaderAccess::IterateFields(
        cell.rec,
        [&](const char* tag, uint32_t size, const char* bytes) {
          if (std::memcmp(tag, "XCLC", 4))
            return;
          if (size != 8 && size != 12) {
            malformed = true;
            return;
          }
          int32_t grid[2];
          std::memcpy(grid, bytes, sizeof(grid));
          const CellGrid claim{ cell.ToGlobalId(rawWorld), grid[0], grid[1] };
          if (key) {
            // No coordinate claimed by a multi-XCLC record is unambiguous.
            malformed = true;
            cells[claim] = 0;
          } else {
            key = claim;
          }
        }, cache);
      if (key) {
        const auto inserted = cells.emplace(
          *key, malformed ? 0 : cell.ToGlobalId(cell.rec->GetId()));
        if (!inserted.second)
          inserted.first->second = 0;
      }
    }
    exteriorCells = std::move(cells);
  });
  const auto found = exteriorCells.find({ world, x, y });
  return found == exteriorCells.end() ? LookupResult{}
                                      : LookupById(found->second);
}

std::vector<const std::vector<const RecordHeader*>*>
CombineBrowser::GetRecordsAtPos(uint32_t cellOrWorld, int16_t cellX,
                                int16_t cellY) const
{
  std::vector<const std::vector<const RecordHeader*>*> res;
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    res.push_back(
      &pImpl->sources[i].br->GetRecordsAtPos(cellOrWorld, cellX, cellY));
  }
  return res;
}

const IdMapping* CombineBrowser::GetCombMapping(
  size_t fileIndex) const noexcept
{
  if (fileIndex >= pImpl->numSources) {
    return nullptr;
  }
  return pImpl->sources[fileIndex].toComb.get();
}

const IdMapping* CombineBrowser::GetRawMapping(size_t fileIndex) const noexcept
{
  if (fileIndex >= pImpl->numSources) {
    return nullptr;
  }
  return pImpl->sources[fileIndex].toRaw.get();
}

CompressedFieldsCache& CombineBrowser::GetCache() const noexcept
{
  return pImpl->cache;
}

const GroupStack& CombineBrowser::GetParentGroupsEnsured(
  const RecordHeader* rec) const
{
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    const auto result = pImpl->sources[i].br->GetParentGroupsOptional(rec);
    if (result) {
      return *result;
    }
  }
  throw std::runtime_error(fmt::format(
    "espm::CombineBrowser: no browsers know record id={:#x}", rec->GetId()));
}

const std::vector<const void*>& CombineBrowser::GetSubsEnsured(
  const GroupHeader* group) const
{
  for (size_t i = 0; i < pImpl->numSources; ++i) {
    const auto result = pImpl->sources[i].br->GetSubsOptional(group);
    if (result) {
      return *result;
    }
  }
  throw std::runtime_error(
    "espm::CombineBrowser: no browsers know requested group");
}

}
