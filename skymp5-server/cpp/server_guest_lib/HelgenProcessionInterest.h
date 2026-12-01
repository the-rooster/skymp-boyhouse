#pragma once

#include "MpObjectReference.h"
#include <algorithm>
#include <memory>
#include <unordered_map>
#include <vector>

// The temporary audience is owned by the running server. Save restoration or
// a reused form ID must never inherit a previous procession's visibility.
namespace HelgenProcessionInterest {
struct Group
{
  std::weak_ptr<MpForm> owner;
  std::string phase;
  uint32_t openingJarl = 0;
  std::vector<std::weak_ptr<MpForm>> members;
};

inline auto& Groups()
{
  static std::unordered_map<const MpForm*, std::shared_ptr<Group>> groups;
  return groups;
}

inline std::shared_ptr<Group> Find(const MpObjectReference& ref)
{
  auto it = Groups().find(&ref);
  if (it == Groups().end() || it->second->owner.expired())
    return nullptr;
  auto& members = it->second->members;
  return std::any_of(members.begin(), members.end(), [&](const auto& member) {
    return member.lock().get() == &ref;
  }) ? it->second : nullptr;
}

inline bool Active(const MpObjectReference& ref)
{
  const auto group = Find(ref);
  return group && ref.GetWorldInstance() == group->phase;
}

inline constexpr const char* npcMarker = "helgenProcessionNpc";
void PublishNpcMarker(MpActor& actor, bool active);

inline void Include(const MpObjectReference& ref, std::set<MpObjectReference*>& nearby)
{
  auto group = Find(ref);
  if (!group || ref.GetWorldInstance() != group->phase)
    return;
  for (auto& member : group->members) {
    auto form = member.lock();
    auto* peer = form ? form->AsObjectReference() : nullptr;
    if (peer && peer->GetWorldInstance() == group->phase &&
        peer->GetCellOrWorld() == ref.GetCellOrWorld() && !peer->IsDeleted() &&
        !peer->IsDisabled())
      nearby.insert(peer);
  }
}
}
