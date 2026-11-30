#include "libespm/Browser.h"
#include "libespm/ACHR.h"
#include "libespm/CELL.h"
#include "libespm/COBJ.h"
#include "libespm/CellOrGridPos.h"
#include "libespm/CompressedFieldsCache.h"
#include "libespm/FACT.h"
#include "libespm/GroupDataInternal.h"
#include "libespm/GroupUtils.h"
#include "libespm/KYWD.h"
#include "libespm/LCTN.h"
#include "libespm/NAVM.h"
#include "libespm/NavMeshKey.h"
#include "libespm/QUST.h"
#include "libespm/REFR.h"
#include "libespm/RecordHeader.h"
#include "libespm/RefrKey.h"
#include "libespm/WRLD.h"
#include <algorithm>
#include <cstring>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <unordered_map>
#include <vector>

namespace espm {

struct Browser::Impl
{

  Impl() { objectReferences.reserve(100'000); }

  const char* buf = nullptr;
  size_t length = 0;

  size_t pos = 0;
  uint32_t fiDataSizeOverride = 0;
  std::unordered_map<uint32_t, const RecordHeader*> recById;
  std::unordered_map<uint64_t, std::vector<const RecordHeader*>> navmeshes;
  std::unordered_map<uint64_t, std::vector<const RecordHeader*>>
    cellOrWorldChildren;
  std::unordered_map<const GroupHeader*, const GroupDataInternal*>
    groupDataByGroupPtr;
  std::unordered_map<const RecordHeader*, const GroupStack*>
    groupStackByRecordPtr;
  std::vector<const RecordHeader*> objectReferences;
  std::vector<const RecordHeader*> otherCellChildren;
  std::vector<const RecordHeader*> placedActors;
  std::vector<const RecordHeader*> constructibleObjects;
  std::vector<const RecordHeader*> keywords;
  std::vector<const RecordHeader*> locations;
  std::vector<const RecordHeader*> factions, relationships;
  std::vector<const RecordHeader*> quests;
  std::vector<const RecordHeader*> scenes;
  std::once_flag collectTopicInfos;
  std::vector<const RecordHeader*> topicInfos;
  std::vector<const RecordHeader*> storyEvents, storyBranches, storyQuestNodes,
    dialogueBranches;
  std::vector<const RecordHeader*> worlds;
  std::vector<const RecordHeader*> cells;
  std::vector<const RecordHeader*> leveledItems, leveledActors, leveledSpells;

  GroupStack grStack;
  std::vector<std::unique_ptr<GroupStack>> grStackCopies;
  std::vector<std::unique_ptr<GroupDataInternal>> grDataHolder;

  CompressedFieldsCache dummyCache;

  // may return null
  const GroupStack* GetParentGroupsOptional(
    const RecordHeader* rec) const noexcept
  {
    const auto it = groupStackByRecordPtr.find(rec);
    if (it == groupStackByRecordPtr.end()) {
      return nullptr;
    }
    return it->second;
  }

  // may return null
  const std::vector<const void*>* GetSubsOptional(
    const GroupHeader* rec) const noexcept
  {
    const auto it = groupDataByGroupPtr.find(rec);
    if (it == groupDataByGroupPtr.end()) {
      return nullptr;
    }
    return &it->second->subs;
  }
};

Browser::Browser(const void* fileContent, size_t length)
  : pImpl(std::make_unique<Impl>())
{
  pImpl->buf = static_cast<const char*>(fileContent);
  pImpl->length = length;
  while (ReadAny(nullptr))
    ;
  pImpl->dummyCache.data.clear();
}

Browser::~Browser() = default;

const RecordHeader* Browser::LookupById(uint32_t formId) const noexcept
{
  auto it = pImpl->recById.find(formId);
  if (it == pImpl->recById.end()) {
    return nullptr;
  }
  return it->second;
}

std::pair<const RecordHeader**, size_t> Browser::FindNavMeshes(
  uint32_t worldSpaceId, CellOrGridPos cellOrGridPos) const noexcept
{
  try {
    auto& vec = pImpl->navmeshes.at(NavMeshKey(worldSpaceId, cellOrGridPos));
    return { vec.data(), vec.size() };
  } catch (const std::out_of_range&) {
    return { nullptr, 0 };
  }
}

const std::vector<const RecordHeader*>& Browser::GetRecordsByType(
  const char* type) const
{
  // Additional records in a cell group can also carry XESP and XAPR.
  // Keep these separate from REFR, whose consumers assume REFR layout.
  if (!std::strcmp(type, "other-cell-children"))
    return pImpl->otherCellChildren;
  if (!std::strcmp(type, espm::REFR::kType)) {
    return pImpl->objectReferences;
  }
  if (!std::strcmp(type, espm::ACHR::kType))
    return pImpl->placedActors;
  if (!std::strcmp(type, espm::COBJ::kType)) {
    return pImpl->constructibleObjects;
  }
  if (!std::strcmp(type, espm::KYWD::kType)) {
    return pImpl->keywords;
  }
  if (!std::strcmp(type, espm::LCTN::kType)) {
    return pImpl->locations;
  }
  if (!std::strcmp(type, "RELA"))
    return pImpl->relationships;
  if (!std::strcmp(type, espm::FACT::kType)) {
    return pImpl->factions;
  }
  if (!std::strcmp(type, espm::QUST::kType)) {
    return pImpl->quests;
  }
  if (!std::strcmp(type, "DLBR"))
    return pImpl->dialogueBranches;
  if (!std::strcmp(type, "SMEN"))
    return pImpl->storyEvents;
  if (!std::strcmp(type, "SMBN"))
    return pImpl->storyBranches;
  if (!std::strcmp(type, "SMQN"))
    return pImpl->storyQuestNodes;
  if (!std::strcmp(type, "INFO")) {
    // Ordinary world loads do not need a dialogue response index. Walk the
    // already parsed topic groups only when a caller requests it.
    std::call_once(pImpl->collectTopicInfos, [&] {
      std::vector<const RecordHeader*> infos;
      for (const auto& entry : pImpl->groupDataByGroupPtr) {
        if (entry.first->GetGroupType() != GroupType::TOPIC_CHILDREN)
          continue;
        ForEachChildRecord(*this, entry.first, [&](const RecordHeader* rec) {
          if (rec->GetType() == "INFO")
            infos.push_back(rec);
          return false;
        });
      }
      // Match the file order of the other typed record lists.
      std::sort(infos.begin(), infos.end(), std::less<const RecordHeader*>{});
      pImpl->topicInfos = std::move(infos);
    });
    return pImpl->topicInfos;
  }
  if (!std::strcmp(type, "SCEN"))
    return pImpl->scenes;
  if (!std::strcmp(type, espm::WRLD::kType)) {
    return pImpl->worlds;
  }
  if (!std::strcmp(type, espm::CELL::kType)) {
    return pImpl->cells;
  }
  if (!std::strcmp(type, "LVLI"))
    return pImpl->leveledItems;
  if (!std::strcmp(type, "LVLN"))
    return pImpl->leveledActors;
  if (!std::strcmp(type, "LVSP"))
    return pImpl->leveledSpells;
  throw std::runtime_error(
    "GetRecordsByType currently supports only REFR, ACHR, "
    "COBJ, KYWD, LCTN, FACT, RELA, QUST, SCEN, INFO, DLBR, SMEN, SMBN, SMQN, WRLD, "
    "CELL, LVLI, LVLN and LVSP "
    "records");
}

const std::vector<const RecordHeader*>& Browser::GetRecordsAtPos(
  uint32_t cellOrWorld, int16_t cellX, int16_t cellY) const
{
  const auto it =
    pImpl->cellOrWorldChildren.find(RefrKey(cellOrWorld, cellX, cellY));
  if (it == pImpl->cellOrWorldChildren.end()) {
    const static std::vector<const RecordHeader*> g_defaultValue{};
    return g_defaultValue;
  }
  return it->second;
}

const GroupStack* Browser::GetParentGroupsOptional(
  const RecordHeader* rec) const
{
  return pImpl->GetParentGroupsOptional(rec);
}

const GroupStack& Browser::GetParentGroupsEnsured(
  const RecordHeader* rec) const
{
  const auto opt = GetParentGroupsOptional(rec);
  if (!opt) {
    throw std::runtime_error("espm::Browser: no parent groups for record");
  }
  return *opt;
}

const std::vector<const void*>* Browser::GetSubsOptional(
  const GroupHeader* group) const
{
  return pImpl->GetSubsOptional(group);
}

const std::vector<const void*>& Browser::GetSubsEnsured(
  const GroupHeader* group) const
{
  const auto opt = GetSubsOptional(group);
  if (!opt) {
    throw std::runtime_error("espm::Browser: no subs for record");
  }
  return *opt;
}

bool Browser::ReadAny(const GroupStack* parentGrStack)
{
  if (pImpl->pos >= pImpl->length) {
    return false;
  }

  const char* pType = static_cast<const char*>(pImpl->buf + pImpl->pos);
  pImpl->pos += 4;
  const uint32_t* pDataSize =
    reinterpret_cast<const uint32_t*>(pImpl->buf + pImpl->pos);
  pImpl->pos += 4;

  const bool isGrup = !std::memcmp(pType, "GRUP", 4);
  if (isGrup) {
    // Read group header
    const auto grHeader =
      reinterpret_cast<const GroupHeader*>(pImpl->buf + pImpl->pos);

    const auto grData = new GroupDataInternal;
    pImpl->grDataHolder.emplace_back(grData);
    pImpl->groupDataByGroupPtr.emplace(grHeader, grData);

    pImpl->pos += sizeof(GroupHeader);
    const size_t end = pImpl->pos + *pDataSize - 24;

    pImpl->grStack.push_back(grHeader);
    auto p = new GroupStack(pImpl->grStack);
    pImpl->grStackCopies.emplace_back(p);
    while (pImpl->pos < end) {
      const char* nextSub = &pImpl->buf[pImpl->pos];
      if (ReadAny(p)) {
        grData->subs.push_back(nextSub);
      }
    }
    pImpl->grStack.pop_back();
  } else {
    // Read record header
    const auto recHeader =
      reinterpret_cast<const RecordHeader*>(pImpl->buf + pImpl->pos);
    pImpl->groupStackByRecordPtr.emplace(recHeader, parentGrStack);

    pImpl->recById[recHeader->id] = recHeader;

    Type t = recHeader->GetType();
    if (t == "LVLI")
      pImpl->leveledItems.push_back(recHeader);
    if (t == "LVLN")
      pImpl->leveledActors.push_back(recHeader);
    if (t == "LVSP")
      pImpl->leveledSpells.push_back(recHeader);
    if (utils::Is<espm::REFR>(t) || utils::Is<espm::ACHR>(t)) {
      pImpl->objectReferences.push_back(recHeader);
      if (utils::Is<espm::ACHR>(t))
        pImpl->placedActors.push_back(recHeader);
      const auto refr = reinterpret_cast<const REFR*>(recHeader);

      CompressedFieldsCache dummyCache;
      const auto data = refr->GetData(dummyCache);

      if (data.loc) {
        const int16_t x = static_cast<int16_t>(data.loc->pos[0] / 4096);
        const int16_t y = static_cast<int16_t>(data.loc->pos[1] / 4096);
        const auto cellOrWorld = GetWorldOrCell(*this, refr);
        const RefrKey refrKey(cellOrWorld, x, y);
        pImpl->cellOrWorldChildren[refrKey].push_back(refr);
      }
    } else if (parentGrStack && !parentGrStack->empty()) {
      const auto group = parentGrStack->back()->GetGroupType();
      if (group == GroupType::CELL_CHILDREN ||
          group == GroupType::CELL_PERSISTENT_CHILDREN ||
          group == GroupType::CELL_TEMPORARY_CHILDREN ||
          group == GroupType::CELL_VISIBLE_DISTANT_CHILDREN)
        pImpl->otherCellChildren.push_back(recHeader);
    }

    if (utils::Is<espm::COBJ>(t)) {
      pImpl->constructibleObjects.push_back(recHeader);
    }

    if (utils::Is<espm::KYWD>(t)) {
      pImpl->keywords.push_back(recHeader);
    }

    if (utils::Is<espm::LCTN>(t)) {
      pImpl->locations.push_back(recHeader);
    }

    if (utils::Is<espm::FACT>(t)) {
      pImpl->factions.push_back(recHeader);
    }

    if (utils::Is<espm::NAVM>(t)) {
      auto nvnm = reinterpret_cast<const NAVM*>(recHeader);

      auto& v = pImpl->navmeshes[NavMeshKey(
        nvnm->GetData(pImpl->dummyCache).worldSpaceId,
        nvnm->GetData(pImpl->dummyCache).cellOrGridPos)];
      v.push_back(nvnm);
    }

    if (utils::Is<espm::QUST>(t)) {
      pImpl->quests.push_back(recHeader);
    }

    if (t == "DLBR")
      pImpl->dialogueBranches.push_back(recHeader);
    if (t == "RELA")
      pImpl->relationships.push_back(recHeader);
    if (t == "SMEN")
      pImpl->storyEvents.push_back(recHeader);
    if (t == "SMBN")
      pImpl->storyBranches.push_back(recHeader);
    if (t == "SMQN")
      pImpl->storyQuestNodes.push_back(recHeader);
    if (t == "SCEN")
      pImpl->scenes.push_back(recHeader);

    if (utils::Is<espm::WRLD>(t)) {
      pImpl->worlds.push_back(recHeader);
    }

    if (utils::Is<espm::CELL>(t)) {
      pImpl->cells.push_back(recHeader);
    }

    pImpl->pos += sizeof(RecordHeader) + *pDataSize;
  }
  return true;
}

}
