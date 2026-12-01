#include "ActionListener.h"
#include "HelgenProcessionInterest.h"
#include "AnimationSystem.h"
#include "CampaignMovement.h"
#include "CampaignReferenceBinding.h"
#include "ConditionsEvaluator.h"
#include "ConsoleCommands.h"
#include "CropRegeneration.h"
#include "Exceptions.h"
#include "GetBaseActorValues.h"
#include "HitData.h"
#include "MathUtils.h"
#include "MovementValidation.h"
#include "MpObjectReference.h"
#include "MsgType.h"
#include "Overloaded.h"
#include "QuestJobRunner.h"
#include "QuestJournal.h"
#include "QuestScriptRuntime.h"
#include "WorldState.h"
#include "gamemode_events/CustomEvent.h"
#include "gamemode_events/EatItemEvent.h"
#include "gamemode_events/UpdateAppearanceAttemptEvent.h"
#include "gamemode_events/UpdateEquipmentAttemptEvent.h"
#include "script_objects/EspmGameObject.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <fmt/format.h>
#include <fmt/ranges.h>
#include <spdlog/spdlog.h>
#include <unordered_set>

#include "CustomPacketMessage.h"
#include "HostStartMessage.h"
#include "HostStopMessage.h"
#include "SpSnippet.h"
#include "UpdateAnimVariablesMessage.h"
#include "UpdateEquipmentMessage.h"

namespace FormIdCasts {
uint32_t LongToNormal(uint64_t longFormId)
{
  return static_cast<uint32_t>(longFormId % 0x100000000);
}
}

std::optional<ActionListener::ActorUpdateContext>
ActionListener::AuthorizeActorUpdate(uint32_t idx, Networking::UserId userId)
{
  MpActor* myActor = partOne.serverState.ActorByUser(userId);
  // The old behavior is doing nothing in that case. This is covered by tests
  if (!myActor) {
    spdlog::warn("SendToNeighbours - No actor assigned to user");
    return std::nullopt;
  }

  MpForm* form = partOne.worldState.LookupFormByIdx(idx);
  MpActor* actor = form ? form->AsActor() : nullptr;
  if (!actor) {
    spdlog::error("SendToNeighbours - Target actor doesn't exist");
    return std::nullopt;
  }

  // Rejection sends may invoke host callbacks too. Hold both native objects
  // before any send and never let a reused form ID inherit this authority.
  auto& world = partOne.worldState;
  ActorUpdateContext context;
  context.actor = world.LookupFormByIdNoLoad(actor->GetFormId());
  context.requester = world.LookupFormByIdNoLoad(myActor->GetFormId());
  if (context.actor.get() != actor || context.requester.get() != myActor)
    return std::nullopt;
  context.userId = userId;
  context.idx = idx;
  context.actorEpoch = actor->GetWorldInstanceEpoch();
  context.requesterEpoch = myActor->GetWorldInstanceEpoch();
  const auto& users = partOne.serverState.userInfo;
  if (userId < users.size() && users[userId]) {
    context.connection = users[userId]->connectionIdentity;
    context.packetEpoch = users[userId]->packetEpoch;
  }

  if (!myActor->SharesWorldInstance(*actor)) {
    partOne.SendHostStop(userId, *actor);
    return std::nullopt;
  }

  if (idx != myActor->GetIdx()) {
    // Possible fix for "players link to each other" bug
    // See also PartOne::SetUserActor
    Networking::UserId actorsOwningUserId =
      partOne.serverState.UserByActor(actor);
    if (actorsOwningUserId != Networking::InvalidUserId) {
      spdlog::error("SendToNeighbours - No permission to update actor {:x} "
                    "(already owned by user {})",
                    actor->GetFormId(), actorsOwningUserId);
      // Revoke the rejected lease before a send callback can create another.
      partOne.worldState.hosters.erase(actor->GetFormId());
      partOne.SendHostStop(userId, *actor);
      return std::nullopt;
    }

    auto it = partOne.worldState.hosters.find(actor->GetFormId());
    if (it == partOne.worldState.hosters.end() ||
        it->second != myActor->GetFormId()) {
      if (idx == 0) {
        spdlog::warn("SendToNeighbours - idx=0, <Message>::ReadJson or "
                     "similar is probably incorrect");
      }
      spdlog::error(
        "SendToNeighbours - No permission to update actor {:x} (not a hoster)",
        actor->GetFormId());
      partOne.SendHostStop(userId, *actor);
      return std::nullopt;
    }
  }

  return context;
}

bool ActionListener::IsActorUpdateCurrent(
  const ActorUpdateContext& context) const
{
  auto* actor = context.actor->AsActor();
  auto* requester = context.requester->AsActor();
  auto& world = partOne.worldState;
  auto& state = partOne.serverState;
  if (!actor || !requester || actor->GetParent() != &world ||
      requester->GetParent() != &world ||
      world.LookupFormByIdNoLoad(actor->GetFormId()) != context.actor ||
      world.LookupFormByIdNoLoad(requester->GetFormId()) !=
        context.requester ||
      world.LookupFormByIdx(context.idx) != actor ||
      actor->GetIdx() != context.idx ||
      state.ActorByUser(context.userId) != requester ||
      actor->GetWorldInstanceEpoch() != context.actorEpoch ||
      requester->GetWorldInstanceEpoch() != context.requesterEpoch ||
      !actor->SharesWorldInstance(*requester))
    return false;
  const auto* user = context.userId < state.userInfo.size()
    ? state.userInfo[context.userId].get()
    : nullptr;
  if (context.connection) {
    if (!user || user->connectionIdentity != context.connection ||
        user->packetEpoch != context.packetEpoch)
      return false;
  } else if (user)
    return false;
  if (actor != requester) {
    const auto lease = world.hosters.find(actor->GetFormId());
    if (state.UserByActor(actor) != Networking::InvalidUserId ||
        lease == world.hosters.end() ||
        lease->second != requester->GetFormId())
      return false;
  }
  return true;
}

MpActor* ActionListener::PublishToNeighbours(
  const ActorUpdateContext& context, Networking::PacketData data,
  size_t length, bool reliable, const std::function<bool()>& stillCurrent)
{
  const auto current = [&] {
    return IsActorUpdateCurrent(context) && (!stillCurrent || stillCurrent());
  };
  if (!current())
    return nullptr;
  auto* actor = context.actor->AsActor();
  auto& world = partOne.worldState;
  auto& state = partOne.serverState;
  struct Recipient
  {
    std::shared_ptr<MpForm> lifetime;
    uint64_t epoch;
    Networking::UserId userId;
    std::shared_ptr<const uint8_t> connection;
    std::string packetEpoch;
  };
  std::vector<Recipient> recipients;
  for (auto* listener : actor->GetActorListeners()) {
    const auto userId = state.UserByActor(listener);
    if (userId == Networking::InvalidUserId)
      continue;
    const auto lifetime = world.LookupFormByIdNoLoad(listener->GetFormId());
    if (lifetime.get() != listener)
      continue;
    const auto* user =
      userId < state.userInfo.size() ? state.userInfo[userId].get() : nullptr;
    recipients.push_back({ lifetime, listener->GetWorldInstanceEpoch(), userId,
                           user ? user->connectionIdentity : nullptr,
                           user ? user->packetEpoch : std::string{} });
  }

  for (const auto& recipient : recipients) {
    if (!current())
      return nullptr;
    auto* listener = recipient.lifetime->AsActor();
    const auto* user = recipient.userId < state.userInfo.size()
      ? state.userInfo[recipient.userId].get()
      : nullptr;
    const bool sameConnection = recipient.connection
      ? user && user->connectionIdentity == recipient.connection &&
        user->packetEpoch == recipient.packetEpoch
      : !user;
    const auto& listeners = actor->GetActorListeners();
    if (!sameConnection || !listener || listener->IsDeleted() ||
        listener->IsDisabled() ||
        world.LookupFormByIdNoLoad(listener->GetFormId()) !=
          recipient.lifetime ||
        listener->GetWorldInstanceEpoch() != recipient.epoch ||
        !listener->SharesWorldInstance(*actor) ||
        state.ActorByUser(recipient.userId) != listener ||
        std::find(listeners.begin(), listeners.end(), listener) ==
          listeners.end())
      continue;
    partOne.GetSendTarget().Send(recipient.userId, data, length, reliable);
  }

  return current() ? actor : nullptr;
}

MpActor* ActionListener::SendToNeighbours(uint32_t idx,
                                          Networking::UserId userId,
                                          Networking::PacketData data,
                                          size_t length, bool reliable)
{
  const auto context = AuthorizeActorUpdate(idx, userId);
  return context ? PublishToNeighbours(*context, data, length, reliable)
                 : nullptr;
}

MpActor* ActionListener::SendToNeighbours(uint32_t idx,
                                          const RawMessageData& rawMsgData,
                                          bool reliable)
{
  return SendToNeighbours(idx, rawMsgData.userId, rawMsgData.unparsed,
                          rawMsgData.unparsedLength, reliable);
}

bool ActionListener::IsMessageAllowed(Networking::UserId userId, MsgType type,
                                      bool hasVerifiedEpoch) const
{
  const auto& users = partOne.serverState.userInfo;
  if (userId >= users.size() || !users[userId])
    return true;
  if (type == MsgType::CustomPacket)
    return true; // The control-channel allowlist is checked below.
  if (users[userId]->gameplayBlocked ||
      (!users[userId]->packetEpoch.empty() && !hasVerifiedEpoch))
    return false;
  const auto* actor = partOne.serverState.ActorByUser(userId);
  return !actor || !actor->IsRaceMenuOpen() ||
    type == MsgType::UpdateAppearance;
}

bool ActionListener::IsPacketEpochCurrent(Networking::UserId userId,
                                          const std::string& epoch) const
{
  const auto& users = partOne.serverState.userInfo;
  return userId < users.size() && users[userId] &&
    !users[userId]->gameplayBlocked && !users[userId]->packetEpoch.empty() &&
    users[userId]->packetEpoch == epoch;
}

void ActionListener::OnCustomPacket(const RawMessageData& rawMsgData,
                                    const CustomPacketMessage& msg)
{
  simdjson::dom::parser parser;
  auto content = parser.parse(msg.contentJsonDump).value();
  const auto& users = partOne.serverState.userInfo;
  const auto* actor =
    rawMsgData.userId < users.size() && users[rawMsgData.userId]
    ? partOne.serverState.ActorByUser(rawMsgData.userId)
    : nullptr;
  if (rawMsgData.userId < users.size() && users[rawMsgData.userId] &&
      (users[rawMsgData.userId]->gameplayBlocked ||
       (actor && actor->IsRaceMenuOpen()) ||
       (!users[rawMsgData.userId]->packetEpoch.empty() &&
        !rawMsgData.hasVerifiedEpoch))) {
    std::string_view type;
    // Creation retains the projection handshake, but neither a second login
    // nor custom gameplay may bypass the new-character gate.
    if (content["customPacketType"].get(type) != simdjson::SUCCESS ||
        (type != "boyhouse.projection" &&
         (actor || (type != "loginWithSkympIo" && type != "boyhouse.lobby" &&
                    type != "boyhouse.nativeHelgen"))))
      return;
  }
  for (auto& listener : partOne.GetListeners()) {
    listener->OnCustomPacket(rawMsgData.userId, content);
  }
}

void ActionListener::OnUpdateMovement(const RawMessageData& rawMsgData,
                                      const UpdateMovementMessage& msg)
{
  // Binary packets can carry NaN/infinity even where JSON cannot. Reject all
  // nonfinite input before permission side effects, correction or mutation.
  const auto finite = [](float value) { return std::isfinite(value); };
  const auto finitePoint = [&](const std::array<float, 3>& point) {
    return std::all_of(point.begin(), point.end(), finite);
  };
  if (!finitePoint(msg.data.pos) || !finitePoint(msg.data.rot) ||
      !finite(msg.data.direction) || !finite(msg.data.healthPercentage) ||
      !finite(msg.data.speed) ||
      (msg.data.lookAt && !finitePoint(*msg.data.lookAt)))
    return;

  const auto context = AuthorizeActorUpdate(msg.idx, rawMsgData.userId);
  if (!context)
    return;
  auto* actor = context->actor->AsActor();
  auto* requester = context->requester->AsActor();
  // During the moving opening the server owns vehicle, cast and rider
  // positions. Delayed ordinary packets must not pull actors off the route.
  if (HelgenProcessionInterest::Active(*actor))
    return;
  const auto currentPos = actor->GetPos();
  const auto currentRot = actor->GetAngle();
  const auto currentCellOrWorld = actor->GetCellOrWorld();
  const NiPoint3 requestedPos{ msg.data.pos[0], msg.data.pos[1],
                               msg.data.pos[2] };
  const NiPoint3 requestedRot{ msg.data.rot[0], msg.data.rot[1],
                               msg.data.rot[2] };
  std::shared_ptr<const uint8_t> invocation;
  const auto current = [&](const NiPoint3& position,
                           const NiPoint3& rotation) {
    if (invocation) {
      const auto active = activeMovements.find(actor);
      if (active == activeMovements.end() || active->second != invocation)
        return false;
    }
    if (!IsActorUpdateCurrent(*context) || actor->IsDeleted() ||
        actor->IsDisabled() || requester->IsDeleted() ||
        requester->IsDisabled() ||
        actor->GetCellOrWorld() != currentCellOrWorld ||
        actor->GetPos() != position || actor->GetAngle() != rotation ||
        !IsMessageAllowed(rawMsgData.userId, MsgType::UpdateMovement,
                          rawMsgData.hasVerifiedEpoch))
      return false;
    const auto& users = partOne.serverState.userInfo;
    return rawMsgData.userId >= users.size() || !users[rawMsgData.userId] ||
      (!users[rawMsgData.userId]->isDisconnecting &&
       !users[rawMsgData.userId]->campaignVisibilityFailed);
  };
  if (!current(currentPos, currentRot))
    return;

  // A retained save must settle before another sample can consume flags,
  // correct the client, or alter the accepted trigger baseline.
  if (actor->HasPendingCampaignMovement())
    return;

  const bool teleportFlag = actor->GetTeleportFlag();
  actor->SetTeleportFlag(false);
  // A server teleport intentionally corrects/rejects one finite packet.
  // This internal sentinel is not client movement input.
  static const NiPoint3 kInfinityPos = {
    std::numeric_limits<float>::infinity(),
    std::numeric_limits<float>::infinity(),
    std::numeric_limits<float>::infinity()
  };
  const auto& espmFiles = partOne.worldState.espmFiles;
  if (!MovementValidation::Validate(
        partOne, currentPos, currentRot, currentCellOrWorld,
        teleportFlag ? kInfinityPos : requestedPos,
        FormDesc::FromFormId(msg.data.worldOrCell, espmFiles),
        rawMsgData.userId, actor, espmFiles))
    return;

  if (actor->UsesCampaignMovement()) {
    AdmitCampaignMovement(*context, rawMsgData, msg);
    return;
  }

  // Supersede an outer packet only after this one passes validation. A newer
  // accepted call can have exactly the same transform but different flags.
  invocation = std::make_shared<const uint8_t>(0);
  struct MovementInvocation
  {
    decltype(activeMovements)& active;
    MpActor* actor;
    std::shared_ptr<const uint8_t> token;
    ~MovementInvocation()
    {
      const auto found = active.find(actor);
      if (found != active.end() && found->second == token)
        active.erase(found);
    }
  } invocationGuard{ activeMovements, actor, invocation };
  activeMovements.insert_or_assign(actor, invocation);

  actor->SetPos(requestedPos, SetPosMode::CalledByUpdateMovement);
  // Subscription and trigger callbacks can replace, move or reassign either
  // participant. Preserve their changes instead of applying the packet tail.
  if (!current(requestedPos, currentRot))
    return;
  actor->SetAngle(requestedRot, SetAngleMode::CalledByUpdateMovement);
  if (!current(requestedPos, requestedRot))
    return;

  ApplyMovementFlags(*actor, msg);

  // Publish only accepted movement, using the resulting listener set. Each
  // send can reenter host code; no actor writes follow publication.
  PublishToNeighbours(*context, rawMsgData.unparsed, rawMsgData.unparsedLength,
                      false,
                      [&] { return current(requestedPos, requestedRot); });
}

void ActionListener::ApplyMovementFlags(MpActor& target,
                                        const UpdateMovementMessage& msg)
{
  auto* actor = &target;
  if (partOne.worldState.lastMovUpdateByIdx.size() <= msg.idx) {
    const auto newSize = static_cast<size_t>(msg.idx) + 1;
    partOne.worldState.lastMovUpdateByIdx.resize(newSize);
  }
  if (!msg.data.isBlocking)
    actor->IncreaseBlockCount();
  else
    actor->ResetBlockCount();
  actor->SetAnimationVariableBool(
    AnimationVariableBool::kVariable_bInJumpState, msg.data.isInJumpState);
  actor->SetAnimationVariableBool(
    AnimationVariableBool::kVariable__skymp_isWeapDrawn, msg.data.isWeapDrawn);
  actor->SetAnimationVariableBool(AnimationVariableBool::kVariable_IsBlocking,
                                  msg.data.isBlocking);
  actor->SetAnimationVariableBool(AnimationVariableBool::kVariable_IsSneaking,
                                  msg.data.isSneaking);
  if (actor->GetBlockCount() == 5) {
    actor->SetIsBlockActive(false);
    actor->ResetBlockCount();
  }
  if (msg.data.runMode != "Standing")
    actor->SetLastAnimEvent(std::nullopt);
  partOne.worldState.lastMovUpdateByIdx[msg.idx] =
    std::chrono::system_clock::now();
}

void ActionListener::AdmitCampaignMovement(
  const ActorUpdateContext& context, const RawMessageData& raw,
  const UpdateMovementMessage& message)
{
  auto& actor = *context.actor->AsActor();
  auto& requester = *context.requester->AsActor();
  // Bound both retained packet bytes and the outbox before any admission.
  if (!raw.unparsed || !raw.unparsedLength || raw.unparsedLength > 65536 ||
      (!pendingMovements.contains(&actor) && pendingMovements.size() >= 256))
    throw std::runtime_error(
      "Campaign movement publication capacity exceeded");
  auto pending = std::make_shared<PendingMovement>();
  pending->context = context;
  pending->plan = actor.PrepareCampaignMovement(
    requester,
    { message.data.pos[0], message.data.pos[1], message.data.pos[2] },
    { message.data.rot[0], message.data.rot[1], message.data.rot[2] });
  pending->plan->SetAuthorityValidator(
    [this, context, verified = raw.hasVerifiedEpoch] {
      if (!IsActorUpdateCurrent(context) ||
          !IsMessageAllowed(context.userId, MsgType::UpdateMovement, verified))
        return false;
      const auto& users = partOne.serverState.userInfo;
      return context.userId < users.size() && users[context.userId] &&
        !users[context.userId]->isDisconnecting &&
        !users[context.userId]->campaignVisibilityFailed &&
        partOne.worldState.lastMovUpdateByIdx.size() > context.idx;
    });
  auto& owner = QuestJournal::Owner(requester);
  pending->owner = partOne.worldState.LookupFormByIdNoLoad(owner.GetFormId());
  pending->ownerEpoch = owner.GetWorldInstanceEpoch();
  pending->campaignIdentity = CampaignReferenceBinding::GetIdentity(owner);
  pending->cell = actor.GetCellOrWorld();
  pending->verifiedEpoch = raw.hasVerifiedEpoch;
  pending->message = message;
  pending->bytes.assign(raw.unparsed, raw.unparsed + raw.unparsedLength);
  if (partOne.worldState.lastMovUpdateByIdx.size() <= message.idx)
    partOne.worldState.lastMovUpdateByIdx.resize(
      static_cast<size_t>(message.idx) + 1);
  auto& slot = pendingMovements[&actor];
  auto previous = slot;
  slot = pending;
  try {
    const auto result = partOne.worldState.GetQuestJobs().AdmitMovement(
      requester, pending->plan);
    // AdmitMovement has no duplicate/query path. Its return transfers the
    // exact new receipt without allocating after physical publication.
    pending->receipt = result.receipt;
    activeMovements.erase(&actor);
    // Transient animation state belongs to acceptance time. Delaying these
    // writes until storage acknowledges could overwrite a newer animation.
    ApplyMovementFlags(actor, pending->message);
  } catch (...) {
    const auto found = pendingMovements.find(&actor);
    if (found != pendingMovements.end() && found->second == pending) {
      if (previous)
        found->second = std::move(previous);
      else
        pendingMovements.erase(found);
    }
    throw;
  }
}

bool ActionListener::IsPendingMovementCurrent(
  const PendingMovement& pending) const
{
  try {
    if (!IsActorUpdateCurrent(pending.context) ||
        !IsMessageAllowed(pending.context.userId, MsgType::UpdateMovement,
                          pending.verifiedEpoch))
      return false;
    auto& actor = *pending.context.actor->AsActor();
    auto& requester = *pending.context.requester->AsActor();
    auto& owner = QuestJournal::Owner(requester);
    if (actor.IsDeleted() || actor.IsDisabled() || requester.IsDeleted() ||
        requester.IsDisabled() || owner.IsDeleted() ||
        pending.owner.get() != &owner ||
        owner.GetWorldInstanceEpoch() != pending.ownerEpoch ||
        partOne.worldState.LookupFormByIdNoLoad(owner.GetFormId()) !=
          pending.owner ||
        CampaignReferenceBinding::GetIdentity(owner) !=
          pending.campaignIdentity ||
        actor.GetCellOrWorld() != pending.cell ||
        actor.GetPos() != pending.plan->GetPosition() ||
        actor.GetAngle() != pending.plan->GetAngle() ||
        actor.GetChangeForm().dynamicFields.GetValueDump(
          CampaignMovementPlan::kProperty) != pending.plan->GetBaselineDump())
      return false;
    const auto id = pending.context.userId;
    const auto& users = partOne.serverState.userInfo;
    return id < users.size() && users[id] && !users[id]->isDisconnecting &&
      !users[id]->campaignVisibilityFailed;
  } catch (...) {
    return false;
  }
}

void ActionListener::TickCampaignMovements()
{
  // Copy ready entries before callbacks; sends may accept newer movement or
  // disconnect any participant. Erase each entry before invoking host code.
  std::vector<std::shared_ptr<PendingMovement>> ready;
  ready.reserve(pendingMovements.size());
  for (const auto& [actor, pending] : pendingMovements)
    if (pending->receipt &&
        pending->receipt->GetState() != SaveReceipt::State::Pending)
      ready.push_back(pending);
  for (const auto& pending : ready) {
    auto* actor = pending->context.actor->AsActor();
    const auto found = pendingMovements.find(actor);
    if (found == pendingMovements.end() || found->second != pending)
      continue;
    pendingMovements.erase(found);
    if (pending->receipt->GetState() != SaveReceipt::State::Durable ||
        !IsPendingMovementCurrent(*pending))
      continue;
    try {
      PublishToNeighbours(pending->context, pending->bytes.data(),
                          pending->bytes.size(), false,
                          [&] { return IsPendingMovementCurrent(*pending); });
    } catch (...) {
      // An accepted save cannot be rolled back by an unreliable packet send.
      // New movement or a reconnect supplies a fresh authoritative snapshot.
      spdlog::warn("Accepted campaign movement could not be published");
    }
  }
}

void ActionListener::OnUpdateAnimation(const RawMessageData& rawMsgData,
                                       const UpdateAnimationMessage& msg)
{
  MpActor* myActor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!myActor) {
    return;
  }

  const auto context = AuthorizeActorUpdate(msg.idx, rawMsgData.userId);
  if (!context || HelgenProcessionInterest::Active(*context->actor->AsActor()))
    return;
  auto* targetActor = PublishToNeighbours(*context, rawMsgData.unparsed,
                                           rawMsgData.unparsedLength, false);

  if (!targetActor) {
    return;
  }

  // Only process animation system and set last anim event for player's actor
  if (targetActor != myActor) {
    return;
  }

  partOne.animationSystem.Process(targetActor, msg.data);
  targetActor->SetLastAnimEvent(msg.data);
}

void ActionListener::OnUpdateAppearance(const RawMessageData& rawMsgData,
                                        const UpdateAppearanceMessage& msg)
{
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor || !msg.data.has_value() || msg.idx != actor->GetIdx()) {
    return;
  }
  const auto finite = [](float value) { return std::isfinite(value); };
  if (!finite(msg.data->weight) ||
      !std::all_of(msg.data->options.begin(), msg.data->options.end(),
                   finite) ||
      !std::all_of(msg.data->presets.begin(), msg.data->presets.end(), finite))
    return;

  const bool isAllowed = actor->IsRaceMenuOpen();

  if (isAllowed) {
    // Store the accepted snapshot before opening gameplay. The reliable echo
    // includes the owner and is wrapped once with each recipient's epoch.
    actor->SetAppearance(&msg.data.value());
    actor->SetRaceMenuOpen(false);
    SendToNeighbours(msg.idx, rawMsgData, true);
  }

  UpdateAppearanceAttemptEvent updateAppearanceAttemptEvent(
    actor, msg.data.value(), isAllowed);
  updateAppearanceAttemptEvent.Fire(actor->GetParent());
}

void ActionListener::OnUpdateEquipment(const RawMessageData& rawMsgData,
                                       const UpdateEquipmentMessage& msg)
{
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor) {
    return;
  }

  bool isAllowed = true;
  const auto actorFormId = actor->GetFormId();
  const Equipment& data = msg.data;
  const Inventory& equipmentInv = data.inv;
  uint32_t leftSpell = data.leftSpell.value_or(0);
  uint32_t rightSpell = data.rightSpell.value_or(0);
  uint32_t voiceSpell = data.voiceSpell.value_or(0);
  uint32_t instantSpell = data.instantSpell.value_or(0);

  enum class SpellSlotId : size_t
  {
    Left = 0,
    Right,
    Voice,
    Instant,
    kCount
  };

  std::array<uint32_t, static_cast<size_t>(SpellSlotId::kCount)>
    spellIdsToRemove = {};

  if (leftSpell > 0 && !actor->IsSpellLearned(leftSpell)) {
    spdlog::warn("ActionListener::OnUpdateEquipment {:x} - rejected equipment "
                 "update: spell {:x} is not learned",
                 actorFormId, leftSpell);
    isAllowed = false;
    spellIdsToRemove[static_cast<size_t>(SpellSlotId::Left)] = leftSpell;
  }

  if (rightSpell > 0 && !actor->IsSpellLearned(rightSpell)) {
    spdlog::warn("ActionListener::OnUpdateEquipment {:x} - rejected equipment "
                 "update: spell {:x} is not learned",
                 actorFormId, rightSpell);
    isAllowed = false;
    spellIdsToRemove[static_cast<size_t>(SpellSlotId::Right)] = rightSpell;
  }

  if (voiceSpell > 0 && !actor->IsSpellLearned(voiceSpell)) {
    spdlog::warn("ActionListener::OnUpdateEquipment {:x} - rejected equipment "
                 "update: spell {:x} is not learned",
                 actorFormId, voiceSpell);
    isAllowed = false;
    spellIdsToRemove[static_cast<size_t>(SpellSlotId::Voice)] = voiceSpell;
  }

  if (instantSpell > 0 && !actor->IsSpellLearned(instantSpell)) {
    spdlog::warn("ActionListener::OnUpdateEquipment {:x} - rejected equipment "
                 "update: spell {:x} is not learned",
                 actorFormId, instantSpell);
    isAllowed = false;
    spellIdsToRemove[static_cast<size_t>(SpellSlotId::Instant)] = instantSpell;
  }

  std::vector<uint32_t> itemIdsToUnequip;

  const auto& inventory = actor->GetInventory();
  for (auto& entry : equipmentInv.entries) {
    if (!inventory.HasItem(entry.baseId)) {
      spdlog::warn(
        "ActionListener::OnUpdateEquipment {:x} - rejected equipment "
        "update: inventory does not contain item {:x}",
        actorFormId, entry.baseId);
      isAllowed = false;
      break;
    }
  }

  if (isAllowed) {
    auto worldState = actor->GetParent();
    if (worldState) {
      uint32_t occupiedSlots = 0;
      // Track which item owns each bit so we can report conflicts
      std::array<uint32_t, 32> slotOwner = {};
      for (auto& entry : equipmentInv.entries) {
        if (entry.GetWorn() == Inventory::Worn::None) {
          continue;
        }
        auto lookupRes =
          worldState->GetEspm().GetBrowser().LookupById(entry.baseId);
        if (!lookupRes.rec || lookupRes.rec->GetType() != espm::ARMO::kType) {
          continue;
        }
        auto armoData = espm::GetData<espm::ARMO>(entry.baseId, worldState);
        uint32_t bodyPartFlags = 0;
        if (armoData.bod2.present) {
          bodyPartFlags = armoData.bod2.bodyPartFlags;
        } else if (armoData.bodt.present) {
          bodyPartFlags = armoData.bodt.bodyPartFlags;
        }
        if (bodyPartFlags == 0) {
          continue;
        }
        uint32_t overlap = occupiedSlots & bodyPartFlags;
        if (overlap) {
          // Collect all conflicting item IDs from slotOwner
          std::unordered_set<uint32_t> conflictingItems;
          conflictingItems.insert(entry.baseId);
          for (int bit = 0; bit < 32; ++bit) {
            if (overlap & (1u << bit)) {
              conflictingItems.insert(slotOwner[bit]);
            }
          }
          std::string conflictList;
          for (uint32_t id : conflictingItems) {
            if (!conflictList.empty()) {
              conflictList += ", ";
            }
            conflictList += fmt::format("{:x}", id);
          }
          std::string binaryStr(32, '0');
          for (int bit = 31; bit >= 0; --bit) {
            if (overlap & (1u << (31 - bit))) {
              binaryStr[bit] = '1';
            }
          }
          spdlog::warn(
            "ActionListener::OnUpdateEquipment {:x} - rejected equipment "
            "update: items [{}] share armor slot flags {:x} (0b{})",
            actorFormId, conflictList, overlap, binaryStr);
          isAllowed = false;
          for (uint32_t id : conflictingItems) {
            itemIdsToUnequip.push_back(id);
          }
          break;
        }
        for (int bit = 0; bit < 32; ++bit) {
          if (bodyPartFlags & (1u << bit)) {
            slotOwner[bit] = entry.baseId;
          }
        }
        occupiedSlots |= bodyPartFlags;
      }
    }
  }

  if (isAllowed) {
    SendToNeighbours(msg.idx, rawMsgData, true);
    actor->SetEquipment(data);
  } else {
    actor->SendInventoryUpdate();

    for (uint32_t spellId : spellIdsToRemove) {
      if (spellId == 0) {
        continue;
      }
      SpSnippetObjectArgument spellArg;
      spellArg.formId = spellId;
      spellArg.type = "Spell";
      std::vector<std::optional<
        std::variant<bool, double, std::string, SpSnippetObjectArgument>>>
        args;
      args.push_back(spellArg);
      SpSnippet("Actor", "RemoveSpell", args, actor->GetFormId())
        .Execute(actor, SpSnippetMode::kNoReturnResult);
    }

    // Calculate diff between current (server) equipment and new (rejected)
    // equipment. Items worn in the new set but not in the current set need
    // to be unequipped on the client to revert the unauthorized change.
    {
      const auto& currentEquip = actor->GetEquipment().inv;

      std::unordered_set<uint32_t> currentWornIds;
      for (const auto& entry : currentEquip.entries) {
        if (entry.GetWorn() != Inventory::Worn::None) {
          currentWornIds.insert(entry.baseId);
        }
      }

      for (const auto& entry : equipmentInv.entries) {
        if (entry.GetWorn() != Inventory::Worn::None &&
            currentWornIds.find(entry.baseId) == currentWornIds.end()) {
          spdlog::info(
            "ActionListener::OnUpdateEquipment {:x} - unequipping item {:x} "
            "(not in current equipment, unauthorized change)",
            actorFormId, entry.baseId);
          itemIdsToUnequip.push_back(entry.baseId);
        }
      }

      // TODO: consider doing EquipItem for items worn in current equipment
      // but not worn in the new equipment (client tried to unequip them)
    }

    for (uint32_t itemId : itemIdsToUnequip) {
      SpSnippetObjectArgument itemArg;
      itemArg.formId = itemId;
      itemArg.type = "Form";
      std::vector<std::optional<
        std::variant<bool, double, std::string, SpSnippetObjectArgument>>>
        args;
      args.push_back(itemArg);
      args.push_back(false);
      args.push_back(true);
      SpSnippet("Actor", "UnequipItem", args, actor->GetFormId())
        .Execute(actor, SpSnippetMode::kNoReturnResult);
    }
  }

  UpdateEquipmentAttemptEvent updateEquipmentAttemptEvent(actor, data,
                                                          isAllowed);
  updateEquipmentAttemptEvent.Fire(actor->GetParent());
}

void ActionListener::OnActivate(const RawMessageData& rawMsgData,
                                const ActivateMessage& msg)
{
  if (!partOne.HasEspm())
    throw std::runtime_error("No loaded esm or esp files are found");

  const auto ac = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!ac)
    throw std::runtime_error("Can't do this without Actor attached");

  auto it =
    partOne.worldState.hosters.find(static_cast<uint32_t>(msg.data.caster));
  auto hosterId = it == partOne.worldState.hosters.end() ? 0 : it->second;

  if (msg.data.caster != 0x14) {
    if (hosterId != ac->GetFormId()) {
      std::stringstream ss;
      ss << std::hex << "Bad hoster is attached to caster 0x"
         << msg.data.caster << ", expected 0x" << ac->GetFormId()
         << ", but found 0x" << hosterId;
      throw std::runtime_error(ss.str());
    }
  }

  auto targetPtr = std::dynamic_pointer_cast<MpObjectReference>(
    partOne.worldState.LookupFormById(static_cast<uint32_t>(msg.data.target)));
  if (!targetPtr)
    return;

  constexpr bool kDefaultProcessingOnlyFalse = false;
  if (!ac->SharesWorldInstance(*targetPtr)) {
    return;
  }

  if (targetPtr->GetDynamicFields().GetValueDump(
        CampaignReferenceBinding::kProperty) != "null" &&
      (msg.data.caster != 0x14 || !targetPtr->GetListeners().count(ac)))
    return; // A network request represents the subscribing player's own
            // action.
  if (targetPtr->IsPrivateCorpse() && !msg.data.isSecondActivation &&
      (msg.data.caster != 0x14 || msg.data.corpseLootVersion != 1)) return;
  bool activated = false;
  if (msg.data.caster == 0x14) {
    activated =
      targetPtr->ActivateFromAssignedPlayer(*ac, msg.data.isSecondActivation);
  } else {
    auto& source = partOne.worldState.GetFormAt<MpObjectReference>(
      static_cast<uint32_t>(msg.data.caster));
    targetPtr->Activate(source, kDefaultProcessingOnlyFalse,
                        msg.data.isSecondActivation);
  }
  if (activated && !msg.data.isSecondActivation && msg.data.caster == 0x14 &&
      targetPtr->AsActor() && !targetPtr->AsActor()->IsDead() &&
      targetPtr->AsActor()->GetProfileId() < 0) {
    for (const auto& listener : partOne.GetListeners()) {
      if (partOne.serverState.ActorByUser(rawMsgData.userId) != ac ||
          ac->GetWorldInstance().empty() ||
          !ac->SharesWorldInstance(*targetPtr))
        break;
      listener->OnPlayerDialogueActivate(rawMsgData.userId, ac->GetFormId(),
                                         targetPtr->GetFormId());
    }
  }
  if (hosterId) {
    auto actor =
      std::dynamic_pointer_cast<MpActor>(partOne.worldState.LookupFormById(
        static_cast<uint32_t>(msg.data.caster)));
    if (actor) {
      actor->EquipBestWeapon();
    }
  }
}

void ActionListener::OnPutItem(const RawMessageData& rawMsgData,
                               const PutItemMessage& msg)
{
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor) {
    return;
  }

  auto& ref = partOne.worldState.GetFormAt<MpObjectReference>(msg.target);

  auto worldState = actor->GetParent();
  if (!worldState) {
    return spdlog::error("No WorldState attached");
  }

  if (worldState->HasKeyword(msg.baseId, "SweetCantDrop")) {
    return spdlog::error("Attempt to put SweetCantDrop item {:x}",
                         actor->GetFormId());
  }

  Inventory::Entry entry;
  entry.baseId = msg.baseId;
  entry.count = msg.count;
  static_cast<Inventory::ExtraData&>(entry) =
    static_cast<const Inventory::ExtraData&>(msg);
  entry.SetWorn(Inventory::Worn::None);

  ref.PutItem(*actor, entry);
}

void ActionListener::OnTakeItem(const RawMessageData& rawMsgData,
                                const TakeItemMessage& msg)
{
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor) {
    return;
  }

  auto& ref = partOne.worldState.GetFormAt<MpObjectReference>(msg.target);

  auto worldState = actor->GetParent();
  if (!worldState) {
    return spdlog::error("No WorldState attached");
  }

  if (worldState->HasKeyword(msg.baseId, "SweetCantDrop")) {
    return spdlog::error("Attempt to take SweetCantDrop item {:x}",
                         actor->GetFormId());
  }

  Inventory::Entry entry;
  entry.baseId = msg.baseId;
  entry.count = msg.count;
  static_cast<Inventory::ExtraData&>(entry) =
    static_cast<const Inventory::ExtraData&>(msg);

  ref.TakeItem(*actor, entry, msg.corpseCountBefore);
}

void ActionListener::OnDropItem(const RawMessageData& rawMsgData,
                                const DropItemMessage& msg)
{
  uint32_t baseId = FormIdCasts::LongToNormal(msg.baseId);
  MpActor* ac = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!ac) {
    return spdlog::error("Unable to drop an item from user with id: {}.",
                         rawMsgData.userId);
  }

  auto worldState = ac->GetParent();
  if (!worldState) {
    return spdlog::error("No WorldState attached");
  }

  if (worldState->HasKeyword(baseId, "SweetCantDrop")) {
    return spdlog::error("Attempt to drop SweetCantDrop item {:x}",
                         ac->GetFormId());
  }

  Inventory::Entry entry;
  entry.baseId = baseId;
  entry.count = msg.count;

  ac->DropItem(baseId, entry);
}

void ActionListener::OnPlayerBowShot(const RawMessageData& rawMsgData,
                                     const PlayerBowShotMessage& msg)
{
  MpActor* ac = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!ac) {
    return spdlog::error("Unable to shot from user with id: {}.",
                         rawMsgData.userId);
  }

  if (HelgenProcessionInterest::Active(*ac))
    return;

  auto worldState = ac->GetParent();
  if (!worldState) {
    return;
  }

  auto ammoLookupRes =
    worldState->GetEspm().GetBrowser().LookupById(msg.ammoId);
  if (!ammoLookupRes.rec) {
    return spdlog::error("ActionListener::OnPlayerBowShot {:x} - unable to "
                         "find espm record for {:x}",
                         ac->GetFormId(), msg.ammoId);
  }

  if (ammoLookupRes.rec->GetType().ToString() != "AMMO") {
    return spdlog::error(
      "ActionListener::OnPlayerBowShot {:x} - unable to shot not an ammo {:x}",
      ac->GetFormId(), msg.ammoId);
  }

  ac->RemoveItem(msg.ammoId, 1, nullptr);
}

void ActionListener::OnFinishSpSnippet(const RawMessageData& rawMsgData,
                                       const FinishSpSnippetMessage& msg)
{
  // Wire indices are signed 64-bit; narrowing first would let negative or
  // oversized values alias another pending continuation.
  if (msg.snippetIdx < 0 ||
      msg.snippetIdx >= std::numeric_limits<uint32_t>::max())
    return;
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor) {
    throw std::runtime_error(
      "Unable to finish SpSnippet: No Actor found for user " +
      std::to_string(rawMsgData.userId));
  }

  actor->ResolveSnippet(
    static_cast<uint32_t>(msg.snippetIdx),
    SpSnippet::VarValueFromSpSnippetReturnValue(msg.returnValue));
}

void ActionListener::OnEquip(const RawMessageData& rawMsgData,
                             const OnEquipMessage& msg)
{
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor) {
    throw std::runtime_error(
      "Unable to finish SpSnippet: No Actor found for user " +
      std::to_string(rawMsgData.userId));
  }

  std::ignore = actor->OnEquip(msg.baseId);
}

void ActionListener::OnConsoleCommand(const RawMessageData& rawMsgData,
                                      const ConsoleCommandMessage& msg)
{
  MpActor* me = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (me) {
    std::vector<ConsoleCommands::Argument> consoleArgs;
    consoleArgs.resize(msg.data.args.size());
    for (size_t i = 0; i < msg.data.args.size(); i++) {
      consoleArgs[i] = ConsoleCommands::Argument(msg.data.args[i]);
    }
    ConsoleCommands::Execute(*me, msg.data.commandName, consoleArgs);
  }
}

void ActionListener::OnCraftItem(const RawMessageData& rawMsgData,
                                 const CraftItemMessage& msg)
{
  craftService->OnCraftItem(rawMsgData, msg.data.craftInputObjects,
                            msg.data.workbench, msg.data.resultObjectId);
}

void ActionListener::OnHostAttempt(const RawMessageData& rawMsgData,
                                   const HostMessage& msg)
{
  uint32_t remoteId = FormIdCasts::LongToNormal(msg.remoteId);

  MpActor* me = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!me) {
    throw std::runtime_error("Unable to host without actor attached");
  }

  auto& remote = partOne.worldState.GetFormAt<MpObjectReference>(remoteId);
  // The vehicle controller owns these actors. HostStart would release them
  // to ordinary NPC AI and immediately equip their best combat weapon.
  if (!me->SharesWorldInstance(remote) || HelgenProcessionInterest::Active(remote)) {
    return;
  }

  auto user = partOne.serverState.UserByActor(remote.AsActor());
  if (user != Networking::InvalidUserId) {
    return;
  }

  auto& hoster = partOne.worldState.hosters[remoteId];
  const uint32_t prevHoster = hoster;

  const auto remoteIdx = remote.GetIdx();
  auto& timestamps = partOne.worldState.lastMovUpdateByIdx;
  const auto now = std::chrono::system_clock::now();
  const auto hostResetTimeout = std::chrono::seconds(2);

  if (hoster == 0 || timestamps.size() <= remoteIdx ||
      !timestamps[remoteIdx] || now - *timestamps[remoteIdx] > hostResetTimeout) {
    // A client can ask to host a new reference before its first movement.
    if (timestamps.size() <= remoteIdx)
      timestamps.resize(static_cast<size_t>(remoteIdx) + 1);
    timestamps[remoteIdx] = now;
    hoster = me->GetFormId();
    partOne.GetLogger().info("Hoster changed from {:x} to {:x} for {:x}",
                             prevHoster, hoster, remoteId);
    auto* remoteAsActor = remote.AsActor();
    // Capture this grant before notifying clients. Deferred values belong to
    // this actor, hosting connection and phase incarnation.
    auto actorGrant = remoteAsActor
      ? AuthorizeActorUpdate(remoteIdx, rawMsgData.userId)
      : std::nullopt;
    remote.UpdateHoster(hoster);
    if (remoteAsActor) {
      remoteAsActor->EquipBestWeapon();
    }

    uint64_t longFormId = remote.GetFormId();
    if (remoteAsActor && longFormId < 0xff000000) {
      longFormId += 0x100000000;
    }

    HostStartMessage message;
    message.target = longFormId;
    partOne.GetSendTarget().Send(rawMsgData.userId, message, true);

    if (actorGrant) {
      partOne.worldState.SetTimer(std::chrono::seconds(1))
        .Then([this, grant = std::move(*actorGrant)](Viet::Void) {
          if (!IsActorUpdateCurrent(grant))
            return;
          auto* target = grant.actor->AsActor();
          auto* requester = grant.requester->AsActor();
          if (target->IsDisabled() || target->IsDeleted() ||
              requester->IsDisabled() || requester->IsDeleted() ||
              HelgenProcessionInterest::Active(*target))
            return;
          const auto values = target->GetActorValues();
          ChangeValuesMessage msg;
          msg.idx = grant.idx;
          msg.data.health = values.healthPercentage;
          msg.data.magicka = values.magickaPercentage;
          msg.data.stamina = values.staminaPercentage;
          requester->SendToUser(msg, true);
        });
    }

    auto& prevHosterForm = partOne.worldState.LookupFormById(prevHoster);
    if (MpActor* prevHosterActor =
          prevHosterForm ? prevHosterForm->AsActor() : nullptr) {
      auto prevHosterUser = partOne.serverState.UserByActor(prevHosterActor);
      if (prevHosterUser != Networking::InvalidUserId &&
          prevHosterUser != rawMsgData.userId) {
        HostStopMessage message;
        message.target = longFormId;
        partOne.GetSendTarget().Send(prevHosterUser, message, true);
      }
    }
  }
}

void ActionListener::OnCustomEvent(const RawMessageData& rawMsgData,
                                   const CustomEventMessage& msg)
{
  auto ac = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!ac) {
    return;
  }
  if (msg.eventName.empty() || msg.eventName[0] != '_') {
    return;
  }

  nlohmann::json jsonArray = nlohmann::json::array();

  for (auto& arg : msg.argsJsonDumps) {
    jsonArray.push_back(nlohmann::json::parse(arg));
  }

  const std::string jsonArrayDump = jsonArray.dump();

  for (auto& listener : partOne.GetListeners()) {
    CustomEvent customEvent(ac->GetFormId(), msg.eventName, jsonArrayDump);
    listener->OnMpApiEvent(customEvent);
  }
}

void ActionListener::OnChangeValues(const RawMessageData& rawMsgData,
                                    const ChangeValuesMessage& msg)
{
  MpActor* actor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!actor) {
    return spdlog::error(
      "ActionListener::OnChangeValues - no Actor attached to userId {}",
      rawMsgData.userId);
  }

  if (actor->ShouldSkipRestoration()) {
    return;
  }

  const auto now = std::chrono::steady_clock::now();
  const float timeAfterRegeneration = CropPeriodAfterLastRegen(
    actor->GetDurationOfAttributesPercentagesUpdate(now).count());

  const auto& currentValues = actor->GetActorValues();

  ChangeValuesMessage outMsg;
  outMsg.idx = actor->GetIdx();
  bool sendOutMsg = false;

  auto process = [&](espm::ActorValue av, std::optional<float> inputVal,
                     float currentVal, std::optional<float>& outVal) {
    if (!inputVal.has_value()) {
      return;
    }

    if (MathUtils::IsNearlyEqual(currentVal, *inputVal)) {
      return;
    }

    float newVal = *inputVal;

    if (av == espm::ActorValue::Health) {
      newVal = HelgenProcessionInterest::Active(*actor) && newVal < currentVal
        ? currentVal : CropHealthRegeneration(newVal, timeAfterRegeneration, actor);
    } else if (av == espm::ActorValue::Magicka) {
      newVal = CropMagickaRegeneration(newVal, timeAfterRegeneration, actor);
    }

    if (!MathUtils::IsNearlyEqual(newVal, *inputVal)) {
      outVal = newVal;
      sendOutMsg = true;
    }

    actor->SetPercentage(av, newVal);
  };

  process(espm::ActorValue::Health, msg.data.health,
          currentValues.healthPercentage, outMsg.data.health);
  process(espm::ActorValue::Magicka, msg.data.magicka,
          currentValues.magickaPercentage, outMsg.data.magicka);
  process(espm::ActorValue::Stamina, msg.data.stamina,
          currentValues.staminaPercentage, outMsg.data.stamina);

  if (sendOutMsg) {
    actor->SendToUser(outMsg, true);
  }
}

namespace {

bool IsUnarmedAttack(const uint32_t sourceFormId)
{
  return sourceFormId == 0x1f4;
}

float CalculateCurrentHealthPercentage(const MpActor& actor, float damage,
                                       float healthPercentage,
                                       float* outBaseHealth)
{
  const uint32_t baseId = actor.GetBaseId();
  const uint32_t raceId = actor.GetRaceId();
  WorldState* espmProvider = actor.GetParent();

  const float baseHealth =
    GetBaseActorValues(espmProvider, baseId, raceId, actor.GetTemplateChain())
      .health;

  if (outBaseHealth) {
    *outBaseHealth = baseHealth;
  }

  const float damagePercentage = damage / baseHealth;
  const float currentHealthPercentage = healthPercentage - damagePercentage;

  /// TODO add check for nan and inf!
  return currentHealthPercentage <= 0.f ? 0.f : currentHealthPercentage;
}

float GetReach(const MpActor& actor, const uint32_t source,
               float reachHotfixMult)
{
  auto espmProvider = actor.GetParent();
  if (IsUnarmedAttack(source)) {
    uint32_t raceId = actor.GetRaceId();
    return reachHotfixMult *
      espm::GetData<espm::RACE>(raceId, espmProvider).unarmedReach;
  }
  auto weapDNAM = espm::GetData<espm::WEAP>(source, espmProvider).weapDNAM;
  float fCombatDistance =
    espm::GetData<espm::GMST>(espm::GMST::kFCombatDistance, espmProvider)
      .value;
  float weaponReach = weapDNAM ? weapDNAM->reach : 0;
  return reachHotfixMult * weaponReach * fCombatDistance;
}

NiPoint3 RotateZ(const NiPoint3& point, float angle)
{
  static const float kPi = std::acos(-1.f);
  static const float kAngleToRadians = kPi / 180.f;
  float cos = std::cos(angle * kAngleToRadians);
  float sin = std::sin(angle * kAngleToRadians);

  return { point.x * cos - point.y * sin, point.x * sin + point.y * cos,
           point.z };
}

float GetSqrDistanceToBounds(const MpActor& actor, const MpActor& target)
{
  // TODO(#491): Figure out where to take the missing reach component
  constexpr float kPatch = 15.f;

  auto bounds = actor.GetBounds();
  auto targetBounds = target.GetBounds();

  // "Y" is "face" of character
  const float angleZ = 90.f - target.GetAngle().z;
  float direction = actor.GetAngle().z;

  // vector from target to the actor
  NiPoint3 position = actor.GetPos() - target.GetPos();
  position += RotateZ(
    NiPoint3(kPatch + bounds.pos2[1], 0.f, 0.f + bounds.pos2[2]), direction);

  NiPoint3 pos = RotateZ(position, angleZ);

  bool isProjectionInside[3] = {
    (targetBounds.pos1[0] <= pos.x && pos.x <= targetBounds.pos2[0]),
    (targetBounds.pos1[1] <= pos.y && pos.y <= targetBounds.pos2[1]),
    (targetBounds.pos1[2] <= pos.z && pos.z <= targetBounds.pos2[2])
  };

  NiPoint3 nearestCorner = {
    pos[0] > 0 ? 0.f + targetBounds.pos2[0] : 0.f + targetBounds.pos1[0],
    pos[1] > 0 ? 0.f + targetBounds.pos2[1] : 0.f + targetBounds.pos1[1],
    pos[2] > 0 ? 0.f + targetBounds.pos2[2] : 0.f + targetBounds.pos1[2],
  };

  return NiPoint3(isProjectionInside[0] ? 0.f : pos.x - nearestCorner.x,
                  isProjectionInside[1] ? 0.f : pos.y - nearestCorner.y,
                  isProjectionInside[2] ? 0.f : pos.z - nearestCorner.z)
    .SqrLength();
}

bool IsBowOrCrossbowShot(const HitData& hitData, WorldState* worldState)
{
  if (!worldState || !worldState->HasEspm()) {
    return false;
  }

  if (hitData.isBashAttack) {
    return false;
  }

  auto sourceLookupRes =
    worldState->GetEspm().GetBrowser().LookupById(hitData.source);
  if (!sourceLookupRes.rec) {
    return false;
  }

  auto source = espm::Convert<espm::WEAP>(sourceLookupRes.rec);
  if (!source) {
    return false;
  }

  auto weapDNAM = source->GetData(worldState->GetEspmCache()).weapDNAM;

  if (weapDNAM->animType != espm::WEAP::AnimType::Bow &&
      weapDNAM->animType != espm::WEAP::AnimType::Crossbow) {
    return false;
  }

  return true;
}

bool IsDistanceValid(const MpActor& actor, const MpActor& targetActor,
                     const HitData& hitData)
{
  float sqrDistance = GetSqrDistanceToBounds(actor, targetActor);

  // TODO: fix bounding boxes for creatures such as chicken, mudcrab, etc
  float reachPveHotfixMult =
    (actor.GetBaseId() <= 0x7 && targetActor.GetBaseId() <= 0x7)
    ? 1.f
    : std::numeric_limits<float>::infinity();

  float reach = GetReach(actor, hitData.source, reachPveHotfixMult);

  // For bow/crossbow shots we don't want to check melee radius
  if (IsBowOrCrossbowShot(hitData, actor.GetParent())) {
    constexpr float kExteriorCellWidthUnits = 4096.f;
    reach = kExteriorCellWidthUnits * 2;
  }

  return reach * reach > sqrDistance;
}

bool CanHit(const MpActor& actor, const HitData& hitData,
            const std::chrono::duration<float>& timePassed)
{
  WorldState* espmProvider = actor.GetParent();
  auto weapDNAM =
    espm::GetData<espm::WEAP>(hitData.source, espmProvider).weapDNAM;

  if (weapDNAM) {
    float speedMult = weapDNAM->speed;
    return timePassed.count() >= (1.1 * (1 / speedMult)) -
      (1.1 * (1 / speedMult) * (speedMult <= 0.75 ? 0.45 : 0.3));
  }

  throw std::runtime_error(
    fmt::format("Cannot get weapon speed from source: {0:x}", hitData.source));
}

bool ShouldBeBlocked(const MpActor& aggressor, const MpActor& target)
{
  NiPoint3 targetViewDirection = target.GetViewDirection();
  NiPoint3 aggressorDirection = aggressor.GetPos() - target.GetPos();
  if (targetViewDirection * aggressorDirection <= 0) {
    return false;
  }
  float angle =
    std::acos((targetViewDirection * aggressorDirection) /
              (targetViewDirection.Length() * aggressorDirection.Length()));
  return angle < 1;
}
}

void ActionListener::OnHit(const RawMessageData& rawMsgData,
                           const HitMessage& msg)
{
  MpActor* myActor = partOne.serverState.ActorByUser(rawMsgData.userId);

  if (!myActor) {
    return spdlog::error(
      "ActionListener::OnHit - no Actor attached to userId {}",
      rawMsgData.userId);
  }

  MpActor* aggressor = nullptr;

  HitData hitData = msg.data;
  if (hitData.aggressor == 0x14) {
    aggressor = myActor;
    hitData.aggressor = aggressor->GetFormId();
  } else {
    aggressor = &partOne.worldState.GetFormAt<MpActor>(hitData.aggressor);
    auto it = partOne.worldState.hosters.find(hitData.aggressor);
    if (it == partOne.worldState.hosters.end() ||
        it->second != myActor->GetFormId()) {
      spdlog::error("SendToNeighbours - No permission to send OnHit with "
                    "aggressor actor {:x}",
                    aggressor->GetFormId());
      return;
    }
  }

  if (hitData.target == 0x14) {
    hitData.target = myActor->GetFormId();
  }

  MpForm* targetForm = partOne.worldState.LookupFormById(hitData.target).get();
  MpObjectReference* targetRef =
    targetForm ? targetForm->AsObjectReference() : nullptr;
  if (!targetRef) {
    spdlog::error("ActionListener::OnHit - MpObjectReference not found for "
                  "hitData.target {:x}",
                  hitData.target);
    return;
  }

  if (!myActor->SharesWorldInstance(*aggressor) ||
      !aggressor->SharesWorldInstance(*targetRef) ||
      HelgenProcessionInterest::Active(*aggressor) || HelgenProcessionInterest::Active(*targetRef)) {
    return;
  }

  const FormDesc& aggressorCellOrWorld = aggressor->GetCellOrWorld();
  const FormDesc& targetCellOrWorld = targetRef->GetCellOrWorld();

  if (aggressorCellOrWorld != targetCellOrWorld) {
    const std::vector<std::string>& files = partOne.worldState.espmFiles;
    spdlog::error(
      "ActionListener::OnHit - aggressor and targetRef are in different cells "
      "or world. Aggressor: {:x}, targetRef: {:x}, cellOrWorld of aggressor: "
      "{:x}, cellOrWorld of targetRef: {:x}",
      aggressor->GetFormId(), targetRef->GetFormId(),
      aggressorCellOrWorld.ToFormId(files), targetCellOrWorld.ToFormId(files));
    return;
  }

  // TODO: repair IsDistanceValid instead
  if (!IsBowOrCrossbowShot(hitData, &partOne.worldState)) {
    const NiPoint3& aggressorPos = aggressor->GetPos();
    const NiPoint3& targetPos = targetRef->GetPos();
    constexpr float kExteriorCellWidthUnits = 4096.f;
    if ((aggressorPos - targetPos).SqrLength() >
        kExteriorCellWidthUnits * kExteriorCellWidthUnits) {
      spdlog::error("ActionListener::OnHit - aggressor and targetRef are too "
                    "distant. Aggressor: {:x}, targetRef: {:x}",
                    aggressor->GetFormId(), targetRef->GetFormId());
      return;
    }
  }

  if (aggressor->IsDead()) {
    spdlog::debug(fmt::format("{:x} actor is dead and can't attack. "
                              "requesting respawn in order to fix death state",
                              aggressor->GetFormId()));
    aggressor->RespawnWithDelay(true);
    return;
  }

  auto sourceInEspm =
    partOne.GetEspm().GetBrowser().LookupById(hitData.source);

  const bool privateNpc = targetRef->AsActor() &&
    targetRef->GetDynamicFields().GetValueDump(
      CampaignReferenceBinding::kProperty) != "null";
  if (privateNpc && aggressor != myActor)
    return;

  const bool isSourceSpell =
    sourceInEspm.rec && sourceInEspm.rec->GetType() == espm::SPEL::kType;

  const auto equipment = aggressor->GetEquipment();

  if (isSourceSpell && equipment.IsSpellEquipped(hitData.source)) {
    if (privateNpc)
      return;
    OnSpellHit(aggressor, targetRef, hitData);
    return;
  }

  const bool isUnarmed = IsUnarmedAttack(hitData.source);

  if (equipment.inv.HasItem(hitData.source) || isUnarmed) {
    try {
      OnWeaponHit(aggressor, targetRef, hitData, isUnarmed);
    } catch (const std::exception& error) {
      if (!privateNpc)
        throw;
      spdlog::debug("Private hit on {:x} was rejected: {}", hitData.target,
                    error.what());
    }
    return;
  }

  if (aggressor->GetInventory().HasItem(hitData.source) == false) {
    spdlog::debug("{:x} actor has no {:x} weapon and can't attack",
                  hitData.aggressor, hitData.source);
  }

  spdlog::debug("{:x} weapon is not equipped by {:x} actor and cannot be used",
                hitData.source, hitData.aggressor);
}

void ActionListener::OnUpdateAnimVariables(
  const RawMessageData& rawMsgData, const UpdateAnimVariablesMessage& msg)
{
  const MpActor* myActor = partOne.serverState.ActorByUser(rawMsgData.userId);
  if (!myActor) {
    throw std::runtime_error("Unable to change values without Actor attached");
  }

  if (!HelgenProcessionInterest::Active(*myActor))
    SendToNeighbours(myActor->idx, rawMsgData);
}

void ActionListener::OnSpellCast(const RawMessageData& rawMsgData,
                                 const SpellCastMessage& msg)
{
  MpActor* myActor = partOne.serverState.ActorByUser(rawMsgData.userId);

  if (!myActor) {
    throw std::runtime_error("Unable to change values without Actor attached");
  }

  MpActor* caster = nullptr;

  SpellCastData spellCastData = msg.data;

  if (spellCastData.caster == 0x14 ||
      spellCastData.caster == myActor->GetFormId()) {
    caster = myActor;
    spellCastData.caster = caster->GetFormId();
  } else {
    caster = &partOne.worldState.GetFormAt<MpActor>(spellCastData.caster);
    const auto it = partOne.worldState.hosters.find(spellCastData.caster);

    if (it == partOne.worldState.hosters.end() ||
        it->second != myActor->GetFormId()) {
      spdlog::error(
        "SendToNeighbours - No permission to send OnSpellCast with "
        "caster actor {:x}",
        caster->GetFormId());
      return;
    }
  }

  if (spellCastData.target == 0x14) {
    spellCastData.target = myActor->GetFormId();
  }

  if (!myActor->SharesWorldInstance(*caster) || HelgenProcessionInterest::Active(*caster)) {
    return;
  }
  const auto spellTarget =
    partOne.worldState.LookupFormById(spellCastData.target);
  const auto targetReference =
    spellTarget ? spellTarget->AsObjectReference() : nullptr;
  if (targetReference && (!caster->SharesWorldInstance(*targetReference) ||
      HelgenProcessionInterest::Active(*targetReference))) {
    return;
  }

  if (caster->IsDead()) {
    spdlog::info(fmt::format("{:x} actor is dead and can't spell cast. "
                             "requesting respawn in order to fix death state",
                             caster->GetFormId()));
    caster->RespawnWithDelay(true);
    return;
  }

  const auto equipment = caster->GetEquipment();

  if (equipment.IsSpellEquipped(spellCastData.spell) == false) {
    spdlog::info("ActionListener::OnSpellCast - spell {0:x} not "
                 "found in equipment",
                 spellCastData.spell);
    return;
  }

  SendToNeighbours(myActor->idx, rawMsgData);

  if (spellCastData.interruptCast) {
    return;
  }

  auto& browser = partOne.worldState.GetEspm().GetBrowser();

  const std::array<VarValue, 1> args{ VarValue(
    std::make_shared<EspmGameObject>(
      browser.LookupById(spellCastData.spell))) };

  caster->SendPapyrusEvent("OnSpellCast", args.data(), args.size());

  const auto targetRef = std::dynamic_pointer_cast<MpObjectReference>(
    partOne.worldState.LookupFormById(spellCastData.target));

  if (!targetRef) {
    spdlog::info(
      "ActionListener::OnSpellCast - MpObjectReference not found for "
      "spellCastData.target {:x}",
      spellCastData.target);
    return;
  }

  // TODO: apply magic effects if this is not a fireball-like spell.
  // Previous attempt was not successful, so it was deleted.
}

void ActionListener::OnUnknown(const RawMessageData& rawMsgData)
{
  spdlog::warn("ActionListener::OnUnknown - Got unhandled message");
}

void ActionListener::OnSpellHit(MpActor* aggressor,
                                MpObjectReference* targetRef,
                                const HitData& hitData)
{
  SendPapyrusOnHitEvent(aggressor, targetRef, hitData);

  auto* targetActorPtr = targetRef ? targetRef->AsActor() : nullptr;
  if (!targetActorPtr) {
    return; // Not an actor, damage calculation is not needed
  }

  auto targetActorValues = targetActorPtr->GetChangeForm().actorValues;

  SpellCastData spellCastData{ aggressor->GetFormId(),
                               targetActorPtr->GetFormId(),
                               hitData.source,
                               false,
                               false,
                               SpellType::Left };

  float damage =
    partOne.CalculateDamage(*aggressor, *targetActorPtr, spellCastData);
  damage = damage <= 0.f ? 0.f : damage;

  targetActorValues.healthPercentage = CalculateCurrentHealthPercentage(
    *targetActorPtr, damage, targetActorValues.healthPercentage, nullptr);

  static const auto kHealthAvFilter =
    std::vector<espm::ActorValue>{ espm::ActorValue::Health };

  targetActorPtr->NetSetPercentages(targetActorValues, aggressor,
                                    kHealthAvFilter);

  spdlog::info("OnSpellHit - Target {0:x} is hit by {1:x} spell on {2} "
               "damage. By caster: {3:x})",
               spellCastData.target, spellCastData.spell, damage,
               spellCastData.caster);
}

void ActionListener::OnWeaponHit(MpActor* aggressor,
                                 MpObjectReference* targetRef, HitData hitData,
                                 [[maybe_unused]] bool isUnarmed)
{
  const auto currentHitTime = std::chrono::steady_clock::now();

  auto* targetActorPtr = targetRef ? targetRef->AsActor() : nullptr;
  const bool privateNpc = targetActorPtr &&
    targetActorPtr->GetDynamicFields().GetValueDump(
      CampaignReferenceBinding::kProperty) != "null";
  if (!privateNpc)
    SendPapyrusOnHitEvent(aggressor, targetRef, hitData);
  if (!targetActorPtr) {
    return; // Not an actor, damage calculation is not needed
  }

  auto& targetActor = *targetActorPtr;

  if (privateNpc) {
    const auto source =
      partOne.GetEspm().GetBrowser().LookupById(hitData.source);
    if (!source.rec || source.rec->IsDeleted() ||
        source.rec->GetType() != espm::WEAP::kType || hitData.projectile ||
        hitData.isBashAttack || hitData.isPowerAttack ||
        hitData.isSneakAttack ||
        IsBowOrCrossbowShot(hitData, &partOne.worldState))
      throw std::runtime_error(
        "Private weapon hit requires an ordinary melee attack");
    const float reach = GetReach(*aggressor, hitData.source, 1.f);
    // A placed leveled NPC can have zero OBND in its winning NPC_ (the
    // resolved creature has a model). Keep this conservative reach check
    // independent of upstream's unbounded creature-box workaround.
    const auto distance =
      (aggressor->GetPos() - targetActor.GetPos()).SqrLength();
    if (!std::isfinite(reach) || reach <= 0 || !(distance <= reach * reach))
      throw std::runtime_error("Private melee target is outside weapon reach");
  }

  const auto lastHitTimeAnyTarget = aggressor->GetLastHitTime(std::nullopt);
  const std::chrono::duration<float> timePassedAnyTarget =
    currentHitTime - lastHitTimeAnyTarget;

  constexpr float kSplashTimeWindow = 0.1f;
  constexpr size_t kMaxSplashTargets = 4;

  // Splash attack detection. Non-vanilla feature, fixes anticheat-vs-mod
  // issues
  const bool isSplash = timePassedAnyTarget.count() < kSplashTimeWindow;

  if (isSplash) {
    spdlog::info("Splash attack detected from aggressor {:x} to target {:x}",
                 aggressor->GetFormId(), targetActor.GetFormId());

    // Check if THIS specific target was hit recently
    auto lastHitSpecific = aggressor->GetLastHitTime(targetActor.GetFormId());
    std::chrono::duration<float> timeSinceSpecific =
      currentHitTime - lastHitSpecific;

    // If the specific target was hit faster than the splash window
    if (timeSinceSpecific.count() < kSplashTimeWindow) {
      spdlog::warn("Splash attack from {:x} to {:x} ignored, target hit "
                   "too recently",
                   aggressor->GetFormId(), targetActor.GetFormId());
      return;
    }

    if (aggressor->CountRecentHits(std::chrono::duration<float>(
          kSplashTimeWindow)) >= kMaxSplashTargets) {
      spdlog::warn("Splash attack from {:x} to {:x} ignored, too many "
                   "targets hit recently",
                   aggressor->GetFormId(), targetActor.GetFormId());
      return;
    }
  } else if (!CanHit(*aggressor, hitData, timePassedAnyTarget)) {
    WorldState* espmProvider = targetActor.GetParent();
    auto weapDNAM =
      espm::GetData<espm::WEAP>(hitData.source, espmProvider).weapDNAM;
    float expectedAttackTime = (1.1 * (1 / weapDNAM->speed)) -
      (1.1 * (1 / weapDNAM->speed) * (weapDNAM->speed <= 0.75 ? 0.45 : 0.3));
    spdlog::debug(
      "OnWeaponHit - Target {0:x} is not available for attack due to fast "
      "attack speed. Weapon: {1:x}. Elapsed time: {2}. Expected attack time: "
      "{3}",
      hitData.target, hitData.source, timePassedAnyTarget.count(),
      expectedAttackTime);
    return;
  }

  // if (IsDistanceValid(*aggressor, targetActor, hitData) == false) {
  //   float distance =
  //     std::sqrt(GetSqrDistanceToBounds(*aggressor, targetActor));

  //   // TODO: fix bounding boxes for creatures such as chicken, mudcrab, etc
  //   float reachPveHotfixMult =
  //     (aggressor->GetBaseId() <= 0x7 && targetActor.GetBaseId() <= 0x7)
  //     ? 1.f
  //     : std::numeric_limits<float>::infinity();

  //   float reach = GetReach(*aggressor, hitData.source, reachPveHotfixMult);
  //   uint32_t aggressorId = aggressor->GetFormId();
  //   uint32_t targetId = targetActor.GetFormId();
  //   spdlog::debug(
  //     fmt::format("{:x} actor can't reach {:x} target because distance {} is
  //     "
  //                 "greater then first actor attack radius {}",
  //                 aggressorId, targetId, distance, reach));
  //   return;
  // }

  ActorValues currentActorValues = targetActor.GetChangeForm().actorValues;

  float healthPercentage = currentActorValues.healthPercentage;

  if (targetActor.IsBlockActive()) {
    if (ShouldBeBlocked(*aggressor, targetActor)) {
      bool isRemoteBowAttack = false;

      auto sourceLookupResult =
        targetActor.GetParent()->GetEspm().GetBrowser().LookupById(
          hitData.source);
      if (sourceLookupResult.rec &&
          sourceLookupResult.rec->GetType() == espm::WEAP::kType) {
        auto weapData =
          espm::GetData<espm::WEAP>(hitData.source, targetActor.GetParent());
        if (weapData.weapDNAM) {
          if (weapData.weapDNAM->animType == espm::WEAP::AnimType::Bow ||
              weapData.weapDNAM->animType == espm::WEAP::AnimType::Crossbow) {
            if (!hitData.isBashAttack) {
              isRemoteBowAttack = true;
            }
          }
        }
      }

      bool isBlockingByShield = false;

      auto targetActorEquipmentEntries =
        targetActor.GetEquipment().inv.entries;
      for (auto& entry : targetActorEquipmentEntries) {
        if (entry.GetWorn() != Inventory::Worn::None) {
          auto res =
            targetActor.GetParent()->GetEspm().GetBrowser().LookupById(
              entry.baseId);
          if (res.rec && res.rec->GetType() == espm::ARMO::kType) {
            auto data =
              espm::GetData<espm::ARMO>(entry.baseId, targetActor.GetParent());
            bool isShield = data.equipSlotId > 0;
            if (isShield) {
              isBlockingByShield = isShield;
            }
          }
        }
      }

      if (!isRemoteBowAttack || isBlockingByShield) {
        hitData.isHitBlocked = true;
      }
    }
  }

  float damage = partOne.CalculateDamage(*aggressor, targetActor, hitData);
  damage = damage < 0.f ? 0.f : damage;
  float outBaseHealth = 0.f;
  currentActorValues.healthPercentage = CalculateCurrentHealthPercentage(
    targetActor, damage, healthPercentage, &outBaseHealth);

  currentActorValues.healthPercentage =
    currentActorValues.healthPercentage < 0.f
    ? 0.f
    : currentActorValues.healthPercentage;

  const auto healthFilter =
    std::vector<espm::ActorValue>{ espm::ActorValue::Health };
  if (privateNpc) {
    QuestScriptRuntime::ValidateNonlethalPlayerHit(*aggressor, targetActor);
    if (!std::isfinite(currentActorValues.healthPercentage))
      throw std::runtime_error("Private weapon damage is not finite");
    if (currentActorValues.healthPercentage <= 0.f) {
      QuestScriptRuntime::KillPrivateActor(*aggressor, targetActor, healthPercentage);
      aggressor->SetLastHitTime(targetActor.GetFormId(), currentHitTime);
      return;
    }
    auto latest = targetActor.GetActorValues();
    if (latest.healthPercentage != healthPercentage)
      throw std::runtime_error(
        "Private actor health changed during hit validation");
    latest.healthPercentage = currentActorValues.healthPercentage;
    targetActor.SetPercentages(latest, aggressor);
    targetActor.NetSendChangeValues(targetActor.GetActorValues(),
                                    healthFilter);
  } else {
    targetActor.NetSetPercentages(currentActorValues, aggressor, healthFilter);
  }
  aggressor->SetLastHitTime(targetActor.GetFormId(), currentHitTime);

  spdlog::debug(
    "OnWeaponHit - Target {0:x} is hit by {1} damage. Percentage was: {3}, "
    "percentage now: {2}, base health: {4})",
    hitData.target, damage, currentActorValues.healthPercentage,
    healthPercentage, outBaseHealth);
}

void ActionListener::SendPapyrusOnHitEvent(MpActor* aggressor,
                                           MpObjectReference* target,
                                           const HitData& hitData)
{
  auto& browser = partOne.worldState.GetEspm().GetBrowser();
  std::array<VarValue, 7> args;
  args[0] = VarValue(aggressor->ToGameObject()); // akAggressor
  args[1] = VarValue(std::make_shared<EspmGameObject>(
    browser.LookupById(hitData.source)));    // akSource
  args[2] = VarValue::None();                // akProjectile
  args[3] = VarValue(hitData.isPowerAttack); // abPowerAttack
  args[4] = VarValue(hitData.isSneakAttack); // abSneakAttack
  args[5] = VarValue(hitData.isBashAttack);  // abBashAttack
  args[6] = VarValue(hitData.isHitBlocked);  // abHitBlocked
  target->SendPapyrusEvent("OnHit", args.data(), args.size());
}
