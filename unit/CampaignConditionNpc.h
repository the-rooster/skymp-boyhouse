#pragma once
#include "MpActor.h"

// A condition test can observe a death already committed by a different
// operation. Publish the same corpse fields as a restored private replica,
// without running gameplay callbacks or nesting another quest transaction.
class CampaignConditionNpc final : public MpActor
{
public:
  using MpActor::MpActor;
  void RestoreCommittedDeath() { CommitPreparedActorDeath(); }
};
