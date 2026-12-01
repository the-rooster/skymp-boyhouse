#include "PartOne.h"
#include "CampaignFrameMessage.h"
#include "CampaignMovement.h"
#include "CampaignReferenceBinding.h"
#include "QuestJobRunner.h"
#include <array>
#include <cassert>
#include <chrono>
#include <openssl/rand.h>
#include <string>
#include <vector>

#include "CreateActorMessage.h"
#include "CustomPacketMessage.h"
#include "DestroyActorMessage.h"
#include "HostStartMessage.h"
#include "HostStopMessage.h"
#include "SetRaceMenuOpenMessage.h"
#include "SpSnippetMessage.h"
#include "UpdateGameModeDataMessage.h"

#include "ActionListener.h"
#include "FormCallbacks.h"
#include "MessageSerializerFactory.h"
#include "OpenSSLSigner.h"
#include "PacketParser.h"

PartOneSendTargetWrapper::PartOneSendTargetWrapper(
  Networking::ISendTarget& underlyingSendTarget_, ServerState& state_)
  : underlyingSendTarget(underlyingSendTarget_)
  , state(state_)
{
}

void PartOneSendTargetWrapper::Send(Networking::UserId targetUserId,
                                    Networking::PacketData data, size_t length,
                                    bool reliable)
{
  if (targetUserId < state.userInfo.size() && state.userInfo[targetUserId] &&
      !state.userInfo[targetUserId]->packetEpoch.empty()) {
    CampaignFrameMessage frame;
    frame.epoch = state.userInfo[targetUserId]->packetEpoch;
    if (length > CampaignFrameMessage::kMaxPayload)
      throw std::runtime_error("Campaign frame payload exceeds limit");
    frame.payload.assign(data, data + length);
    return SendUnframed(targetUserId, frame, reliable);
  }
  return underlyingSendTarget.Send(targetUserId, data, length, reliable);
}

void PartOneSendTargetWrapper::SendUnframed(Networking::UserId userId,
                                            const IMessageBase& message,
                                            bool reliable)
{
  SLNet::BitStream stream;
  PartOne::GetMessageSerializerInstance().Serialize(message, stream);
  underlyingSendTarget.Send(userId, stream.GetData(),
                            stream.GetNumberOfBytesUsed(), reliable);
}

void PartOneSendTargetWrapper::Send(Networking::UserId targetUserId,
                                    const IMessageBase& message, bool reliable)
{
  SLNet::BitStream stream;

  PartOne::GetMessageSerializerInstance().Serialize(message, stream);

  Send(targetUserId,
       reinterpret_cast<Networking::PacketData>(stream.GetData()),
       stream.GetNumberOfBytesUsed(), reliable);
}

class FakeSendTarget : public Networking::ISendTarget
{
public:
  void Send(Networking::UserId targetUserId, Networking::PacketData data,
            size_t length, bool reliable) override
  {
    std::shared_ptr<IMessageBase> message;

    auto deserializeResult =
      PartOne::GetMessageSerializerInstance().Deserialize(data, length);
    nlohmann::json j;
    if (deserializeResult) {
      deserializeResult->message->WriteJson(j);
      message = std::move(deserializeResult->message);
    } else {
      std::string s(reinterpret_cast<const char*>(data + 1), length - 1);
      j = nlohmann::json::parse(s);
    }

    messages.push_back(PartOne::Message{ j, message, targetUserId, reliable });
  }

  std::vector<PartOne::Message> messages;
};

struct PartOne::Impl
{
  simdjson::dom::parser parser;
  espm::Loader* espm = nullptr;

  std::function<void(PartOneSendTargetWrapper* sendTarget,
                     MpObjectReference* emitter, MpObjectReference* listener)>
    onSubscribe, onUnsubscribe;

  espm::CompressedFieldsCache compressedFieldsCache;

  std::shared_ptr<PacketParser> packetParser;
  std::shared_ptr<ActionListener> actionListener;

  std::shared_ptr<spdlog::logger> logger;

  std::unique_ptr<PartOneSendTargetWrapper> sendTarget;
  std::unique_ptr<IDamageFormula> damageFormula{};
  FakeSendTarget fakeSendTarget;

  GamemodeApi::State gamemodeApiState;
  std::vector<uint8_t> updateGamemodeDataMsg;

  std::shared_ptr<OpenSSLSigner> sslSigner; // nullptr if no private key set
  std::string sslSignerKeyAlias;            // empty string
  bool enableGamemodeDataUpdatesBroadcast = false;

  PartOne::OnActorStreamIn onActorStreamIn;
};

PartOne::PartOne(Networking::ISendTarget* sendTarget)
{
  Init();
  SetSendTarget(sendTarget);
}

PartOne::PartOne(std::shared_ptr<Listener> listener,
                 Networking::ISendTarget* sendTarget)
{
  Init();
  AddListener(listener);
  SetSendTarget(sendTarget);
}

PartOne::~PartOne()
{
  // worldState may depend on serverState (actorsMap), we should reset it first
  worldState.Clear();
  serverState = {};
}

void PartOne::SetSendTarget(Networking::ISendTarget* sendTarget)
{
  Networking::ISendTarget* underlyingSendTargetToSet =
    sendTarget ? sendTarget : &pImpl->fakeSendTarget;

  pImpl->sendTarget.reset(
    new PartOneSendTargetWrapper(*underlyingSendTargetToSet, serverState));
}

void PartOne::SetDamageFormula(std::unique_ptr<IDamageFormula> dmgFormula)
{
  pImpl->damageFormula = std::move(dmgFormula);
}

void PartOne::AddListener(std::shared_ptr<Listener> listener)
{
  worldState.listeners.push_back(listener);
}

bool PartOne::IsConnected(Networking::UserId userId) const
{
  return serverState.IsConnected(userId);
}

void PartOne::Tick()
{
  if (!worldState.IsStorageRestoreReady() || worldState.IsRestoring())
    return;
  TickPacketHistoryPlaybacks();
  TickDeferredMessages();
  worldState.Tick([this] {
    if (pImpl->actionListener)
      pImpl->actionListener->TickCampaignMovements();
    TickCampaignResumes();
  });
}

uint32_t PartOne::CreateActor(uint32_t formId, const NiPoint3& pos,
                              float angleZ, uint32_t cellOrWorld,
                              ProfileId profileId)
{
  if (!formId) {
    formId = worldState.GenerateFormId();
  }
  worldState.AddForm(
    std::unique_ptr<MpActor>(
      new MpActor({ pos,
                    { 0, 0, angleZ },
                    FormDesc::FromFormId(cellOrWorld, worldState.espmFiles) },
                  CreateFormCallbacks())),
    formId);
  if (profileId >= 0) {
    auto& ac = worldState.GetFormAt<MpActor>(formId);
    ac.RegisterProfileId(profileId);
  }

  return formId;
}

void PartOne::SetUserActor(Networking::UserId userId, uint32_t actorFormId)
{
  serverState.EnsureUserExists(userId);

  if (auto* previous = serverState.ActorByUser(userId); previous &&
      previous->GetDynamicFields().GetValueDump(
        CampaignMovementPlan::kProperty) != "null")
    throw std::runtime_error(
      "Enrolled actor assignment requires campaign detach");
  if (actorFormId > 0) {
    auto& actor = worldState.GetFormAt<MpActor>(actorFormId);

    if (actor.GetDynamicFields().GetValueDump(
          CampaignMovementPlan::kProperty) != "null")
      throw std::runtime_error(
        "Enrolled actor assignment requires campaign resume");
    if (actor.IsDisabled()) {
      std::stringstream ss;
      ss << "Actor with id " << std::hex << actorFormId << " is disabled";
      throw std::runtime_error(ss.str());
    }

    // Clear actor's hoster if any.
    // HostStop message will be sent on the next attempt to update actor's
    // movement
    // Possible fix for "players link to each other" bug
    // See also ActionListener::SendToNeighbours
    auto hosterActorIt = worldState.hosters.find(actor.GetFormId());
    if (hosterActorIt != worldState.hosters.end()) {
      worldState.hosters.erase(hosterActorIt);
    }

    // Both functions are required here, but it is NOT covered by unit tests
    // properly. If you do something wrong here, players will not be able to
    // interact with items in the same cell after reconnecting.
    actor.UnsubscribeFromAll();
    actor.RemoveFromGridAndUnsubscribeAll();

    serverState.actorsMap.Set(userId, &actor);

    actor.ForceSubscriptionsUpdate();

    // We do the same in MpActor::ApplyChangeForm for non-player characters
    if (actor.IsDead() && !actor.IsRespawning()) {
      spdlog::info("PartOne::SetUserActor {} {:x} - respawning dead actor",
                   userId, actorFormId);
      actor.RespawnWithDelay();
    }

    // This is not currently saved client-side, so reset
    actor.SetLastAnimEvent(std::nullopt);

  } else {
    serverState.actorsMap.Erase(userId);
  }
}

uint32_t PartOne::GetUserActor(Networking::UserId userId)
{
  serverState.EnsureUserExists(userId);

  auto actor = serverState.ActorByUser(userId);
  if (!actor) {
    return 0;
  }
  return actor->GetFormId();
}

std::string PartOne::GetUserGuid(Networking::UserId userId)
{
  serverState.EnsureUserExists(userId);
  return serverState.UserGuid(userId);
}

std::string PartOne::BeginPacketEpoch(Networking::UserId userId)
{
  serverState.EnsureUserExists(userId);
  auto& user = *serverState.userInfo[userId];
  if (!user.gameplayBlocked)
    throw std::runtime_error(
      "Close the gameplay gate before advancing its packet epoch");
  user.packetEpoch = NewCampaignToken();
  return user.packetEpoch;
}

std::string PartOne::NewCampaignToken()
{
  std::array<unsigned char, 16> token;
  if (RAND_bytes(token.data(), token.size()) != 1)
    throw std::runtime_error("Unable to generate packet epoch");
  static constexpr char hex[] = "0123456789abcdef";
  std::string epoch;
  for (auto byte : token) {
    epoch.push_back(hex[byte >> 4]);
    epoch.push_back(hex[byte & 15]);
  }
  return epoch;
}

std::string PartOne::GetPacketEpoch(Networking::UserId userId)
{
  serverState.EnsureUserExists(userId);
  return serverState.userInfo[userId]->packetEpoch;
}

nlohmann::json PartOne::GetWorldBaseline(Networking::UserId userId,
                                         const std::string& packetEpoch)
{
  serverState.EnsureUserExists(userId);
  if (packetEpoch.empty() || GetPacketEpoch(userId) != packetEpoch ||
      !serverState.userInfo[userId]->gameplayBlocked)
    throw std::runtime_error(
      "World baseline requires the blocked current packet epoch");
  auto* actor = serverState.ActorByUser(userId);
  if (!actor || actor->IsDisabled() || actor->IsDeleted())
    throw std::runtime_error(
      "World baseline requires an active assigned actor");
  const auto connection = serverState.userInfo[userId]->connectionIdentity;
  const auto actorId = actor->GetFormId();
  const auto actorLifetime = worldState.LookupFormByIdNoLoad(actorId);
  const auto instanceEpoch = actor->GetWorldInstanceEpoch();
  if (actorLifetime.get() != actor)
    throw std::runtime_error("World baseline actor is no longer registered");

  // Hold every reference alive while per-recipient presentation callbacks run.
  // Snapshot existing subscriptions, never re-subscribe or dispatch OnLoad.
  constexpr size_t maxReferences = 4096, maxBytes = 2 * 1024 * 1024;
  std::vector<std::shared_ptr<MpForm>> forms{ actorLifetime };
  const auto subscriptions = actor->GetEmitters();
  for (auto* emitter : subscriptions) {
    if (emitter == actor)
      continue;
    if (forms.size() >= maxReferences)
      throw std::runtime_error("World baseline has too many references");
    const auto lifetime =
      worldState.LookupFormByIdNoLoad(emitter->GetFormId());
    if (lifetime.get() != emitter || !emitter->SharesWorldInstance(*actor))
      throw std::runtime_error("World baseline has an invalid subscription");
    forms.push_back(lifetime);
  }
  std::sort(forms.begin() + 1, forms.end(), [](const auto& a, const auto& b) {
    return a->GetFormId() < b->GetFormId();
  });
  auto messages = nlohmann::json::array();
  size_t bytes = 256; // Reserve the envelope and array punctuation.
  const auto append = [&](const IMessageBase& message) {
    nlohmann::json json;
    message.WriteJson(json);
    bytes += json.dump().size() + 1;
    if (bytes > maxBytes)
      throw std::runtime_error("World baseline exceeds its byte limit");
    messages.push_back(std::move(json));
  };
  UpdateGameModeDataMessage emptyGamemode;
  if (pImpl->updateGamemodeDataMsg.empty())
    append(emptyGamemode);
  else {
    auto decoded = GetMessageSerializerInstance().Deserialize(
      pImpl->updateGamemodeDataMsg.data(),
      pImpl->updateGamemodeDataMsg.size());
    if (!decoded || decoded->msgType != MsgType::UpdateGamemodeData)
      throw std::runtime_error("Invalid cached gamemode baseline");
    append(*decoded->message);
  }
  for (const auto& lifetime : forms) {
    auto* reference = lifetime->AsObjectReference();
    if (!reference || reference->IsDisabled() || reference->IsDeleted())
      continue;
    auto message = BuildCreateActorMessage(*reference, *actor);
    if (reference == actor) {
      // Empty values are authoritative too: a previous character's loadout
      // and creation flag must not survive a full replacement.
      message.props.inventory = actor->GetInventory();
      message.props.isRaceMenuOpen = actor->IsRaceMenuOpen();
    }
    append(message);
  }
  for (const auto& lifetime : forms) {
    auto* reference = lifetime->AsObjectReference();
    if (reference == actor || reference->IsDisabled() ||
        reference->IsDeleted())
      continue;
    const auto host = worldState.hosters.find(reference->GetFormId());
    if (reference->AsActor() && host != worldState.hosters.end() &&
        host->second == actorId) {
      HostStartMessage message;
      message.target = reference->GetFormId();
      if (message.target < 0xff000000)
        message.target += 0x100000000;
      append(message);
    }
  }
  // Presentation hooks must not change the authority of an in-flight capture.
  if (!IsConnected(userId) ||
      serverState.userInfo[userId]->connectionIdentity != connection ||
      GetPacketEpoch(userId) != packetEpoch ||
      !serverState.userInfo[userId]->gameplayBlocked ||
      serverState.ActorByUser(userId) != actor || actor->IsDisabled() ||
      worldState.LookupFormByIdNoLoad(actorId) != actorLifetime ||
      actor->GetWorldInstanceEpoch() != instanceEpoch)
    throw std::runtime_error("World baseline context changed during capture");
  if (actor->GetEmitters() != subscriptions)
    throw std::runtime_error(
      "World baseline subscriptions changed during capture");
  for (const auto& lifetime : forms) {
    auto* reference = lifetime->AsObjectReference();
    if (worldState.LookupFormByIdNoLoad(reference->GetFormId()) != lifetime ||
        !reference->SharesWorldInstance(*actor) ||
        (reference != actor && !actor->GetEmitters().count(reference)))
      throw std::runtime_error(
        "World baseline subscriptions changed during capture");
  }
  return { { "schemaVersion", 1 },
           { "actor", actorId },
           { "packetEpoch", packetEpoch },
           { "messages", std::move(messages) } };
}

Networking::UserId PartOne::GetUserByActor(uint32_t formId)
{
  auto& form = worldState.LookupFormById(formId);
  if (form) {
    if (auto ac = form.get()->AsActor()) {
      return serverState.UserByActor(ac);
    }
  }
  return Networking::InvalidUserId;
}

void PartOne::DestroyActor(uint32_t actorFormId)
{
  std::shared_ptr<MpActor> destroyedForm;
  worldState.DestroyForm<MpActor>(actorFormId, &destroyedForm);

  serverState.actorsMap.Erase(destroyedForm.get());
}

void PartOne::SetRaceMenuOpen(uint32_t actorFormId, bool open)
{
  auto& actor = worldState.GetFormAt<MpActor>(actorFormId);

  if (actor.IsRaceMenuOpen() == open) {
    return;
  }

  actor.SetRaceMenuOpen(open);

  auto userId = serverState.UserByActor(&actor);
  if (userId == Networking::InvalidUserId) {
    spdlog::warn(
      "PartOne::SetRaceMenuOpen {:x} - actor is not attached to any of users",
      actorFormId);
    return;
  }

  SetRaceMenuOpenMessage message;
  message.open = open;
  pImpl->sendTarget->Send(userId, message, true);
}

void PartOne::SendCustomPacket(Networking::UserId userId,
                               const std::string& jContent)
{
  CustomPacketMessage message;
  message.contentJsonDump = jContent;
  if (userId < serverState.userInfo.size() && serverState.userInfo[userId] &&
      !serverState.userInfo[userId]->packetEpoch.empty()) {
    const auto content = nlohmann::json::parse(jContent);
    const auto type = content.is_object()
      ? content.value("customPacketType", std::string{}) : std::string{};
    if (type == "boyhouse.projection" || type == "boyhouse.lobby" ||
        type == "boyhouse.nativeHelgen") {
      pImpl->sendTarget->SendUnframed(userId, message, true);
      return;
    }
  }
  pImpl->sendTarget->Send(userId, message, true);
}

std::string PartOne::GetActorName(uint32_t actorFormId)
{
  auto& ac = worldState.GetFormAt<MpActor>(actorFormId);
  return ac.GetAppearance() ? ac.GetAppearance()->name : "Prisoner";
}

NiPoint3 PartOne::GetActorPos(uint32_t actorFormId)
{
  auto& ac = worldState.GetFormAt<MpActor>(actorFormId);
  return ac.GetPos();
}

uint32_t PartOne::GetActorCellOrWorld(uint32_t actorFormId)
{
  auto& ac = worldState.GetFormAt<MpActor>(actorFormId);
  return ac.GetCellOrWorld().ToFormId(worldState.espmFiles);
}

const std::set<uint32_t>& PartOne::GetActorsByProfileId(ProfileId profileId)
{
  return worldState.GetActorsByProfileId(profileId);
}

void PartOne::SetEnabled(uint32_t actorFormId, bool enabled)
{
  auto& ac = worldState.GetFormAt<MpActor>(actorFormId);
  enabled ? ac.Enable() : ac.Disable();
}

void PartOne::SetOnActorStreamIn(OnActorStreamIn callback)
{
  ++projectionConfigRevision;
  pImpl->onActorStreamIn = callback;
}

void PartOne::AttachEspm(espm::Loader* espm)
{
  pImpl->espm = espm;
  worldState.AttachEspm(espm, [this] { return CreateFormCallbacks(); });
}

void PartOne::AttachSaveStorage(
  std::shared_ptr<
    Viet::ISaveStorage<MpChangeForm, FormDesc, std::vector<FormDesc>>>
    saveStorage)
{
  worldState.BeginStorageRestore();

  auto start = std::chrono::steady_clock::now();

  int n = 0;
  int numPlayerCharacters = 0;
  try {
    worldState.AttachSaveStorage(saveStorage);
    WorldState::RestorationScope restoration(worldState);
    saveStorage->IterateSync([&](MpChangeForm changeForm) {
      // Do not let players become NPCs
      if (changeForm.profileId != -1 && !changeForm.isDisabled) {
        changeForm.isDisabled = true;
      }

      if (changeForm.isDeleted &&
          changeForm.dynamicFields.GetValueDump(
            CampaignReferenceBinding::kProperty) == "null") {
        pImpl->logger->info(
          "Skipping deleted form {}, will likely overwrite at some point",
          changeForm.formDesc.ToString());
        return;
      }

      bool isFF = changeForm.formDesc.file.empty();

      if (isFF) {
        auto baseId = changeForm.baseDesc.ToFormId(worldState.espmFiles);
        auto lookupRes = GetEspm().GetBrowser().LookupById(baseId);

        if (lookupRes.rec && espm::utils::IsItem(lookupRes.rec->GetType()) &&
            changeForm.dynamicFields.GetValueDump(
              CampaignReferenceBinding::kProperty) == "null") {
          pImpl->logger->info("Skipping FF item {} (type is {}), will likely "
                              "overwrite at some point",
                              changeForm.formDesc.ToString(),
                              lookupRes.rec->GetType().ToString());
          return;
        }
      }

      n++;
      worldState.LoadChangeForm(changeForm, CreateFormCallbacks());
      if (changeForm.profileId >= 0) {
        ++numPlayerCharacters;
        if (changeForm.recType == MpChangeForm::ACHR && isFF &&
            changeForm.dynamicFields.GetValueDump(
              CampaignMovementPlan::kProperty) != "null") {
          const auto id = changeForm.formDesc.ToFormId(worldState.espmFiles);
          const auto loaded = worldState.LookupFormByIdNoLoad(id);
          if (loaded && loaded->AsActor())
            worldState.GetQuestJobs().RememberRestoredVisitor(
              *loaded->AsActor());
        }
      }

      if (n % 25 == 0) {
        pImpl->logger->info("Loaded {} ChangeForms", n);
      }
    });
    worldState.CompleteStorageRestore();
  } catch (...) {
    worldState.FailStorageRestore();
    throw;
  }

  auto end = std::chrono::steady_clock::now();
  auto duration =
    std::chrono::duration_cast<std::chrono::milliseconds>(end - start);

  pImpl->logger->info("AttachSaveStorage took {} seconds and {} milliseconds, "
                      "loaded {} ChangeForms (Including {} player characters)",
                      duration.count() / 1000, duration.count() % 1000, n,
                      numPlayerCharacters);
}

espm::Loader& PartOne::GetEspm() const
{
  return worldState.GetEspm();
}

bool PartOne::HasEspm() const
{
  return !worldState.espmFiles.empty();
}

void PartOne::AttachLogger(std::shared_ptr<spdlog::logger> logger)
{
  pImpl->logger = logger;
  worldState.logger = logger;
}

spdlog::logger& PartOne::GetLogger()
{
  if (!pImpl->logger) {
    throw std::runtime_error("no logger attached");
  }
  return *pImpl->logger;
}

namespace {
class ScopedTask
{
public:
  ScopedTask(std::function<void()> f_)
    : f(f_)
  {
  }
  ~ScopedTask() { f(); }

private:
  const std::function<void()> f;
};
}

void PartOne::HandlePacket(void* partOneInstance, Networking::UserId userId,
                           Networking::PacketType packetType,
                           Networking::PacketData data, size_t length)
{
  auto this_ = reinterpret_cast<PartOne*>(partOneInstance);

  constexpr size_t kMaxSafeGuid = 1024;

  switch (packetType) {
    case Networking::PacketType::ServerSideUserConnect: {
      // Length is trustworthy here because ServerSideUserConnect contents is
      // generated by us at the server side. However, we double-check it to
      // stay protected if the mechanism changes in the future.
      if (length > kMaxSafeGuid) {
        spdlog::error(
          "PartOne::HandlePacket - ServerSideUserConnect packet with "
          "excessive length: {}, truncating",
          length);
        length = kMaxSafeGuid;
      }
      std::string guid(reinterpret_cast<const char*>(data), length);
      return this_->AddUser(userId, UserType::User, guid);
    }
    case Networking::PacketType::ServerSideUserDisconnect: {
      if (userId >= this_->serverState.userInfo.size())
        return;
      const auto currentConnection = [&] {
        const auto& slot = this_->serverState.userInfo[userId];
        return slot ? slot->connectionIdentity : nullptr;
      };
      // Listeners also receive disconnect notifications for unassigned slots.
      // Stop dispatching if a listener connects a new user in this slot.
      const auto incarnation = currentConnection();
      const auto previousDisconnect = this_->serverState.disconnectingUserId;
      ScopedTask t([&, userId, this_] {
        this_->serverState.disconnectingUserId = previousDisconnect;
        if (!incarnation || currentConnection() != incarnation)
          return;
        if (auto actor = this_->serverState.ActorByUser(userId)) {
          // TODO: apply dependency inversion here: connection handling code
          // should not depend on animation system
          this_->animationSystem.ClearInfo(actor);
        }
        try {
          this_->DetachCampaignActor(userId);
        } catch (const std::exception& error) {
          spdlog::error("Campaign disconnect {}: {}", userId, error.what());
        }
        this_->serverState.Disconnect(userId);
      });

      this_->serverState.disconnectingUserId = userId;
      for (auto& listener : this_->worldState.listeners) {
        if (currentConnection() != incarnation)
          break;
        listener->OnDisconnect(userId);
      }
      return;
    }
    case Networking::PacketType::Message:
      return this_->HandleMessagePacket(userId, data, length);
    default:
      spdlog::error("PartOne::HandlePacket - unexpected PacketType: {}",
                    static_cast<int>(packetType));
  }
}

PartOneSendTargetWrapper& PartOne::GetSendTarget() const
{
  if (!pImpl->sendTarget) {
    throw std::runtime_error("No send target found");
  }
  return *pImpl->sendTarget;
}

float PartOne::CalculateDamage(const MpActor& aggressor, const MpActor& target,
                               const HitData& hitData) const
{
  if (!pImpl->damageFormula) {
    throw std::runtime_error("no damage formula");
  }
  return pImpl->damageFormula->CalculateDamage(aggressor, target, hitData);
}

float PartOne::CalculateDamage(const MpActor& aggressor, const MpActor& target,
                               const SpellCastData& spellCastData) const
{
  if (!pImpl->damageFormula) {
    throw std::runtime_error("no damage formula");
  }
  return pImpl->damageFormula->CalculateDamage(aggressor, target,
                                               spellCastData);
}

void PartOne::NotifyGamemodeApiStateChanged(
  const GamemodeApi::State& newState) noexcept
{
  ++projectionConfigRevision;
  UpdateGameModeDataMessage msg;

  msg.eventSources.reserve(newState.createdEventSources.size());
  msg.updateOwnerFunctions.reserve(newState.createdProperties.size());
  msg.updateNeighborFunctions.reserve(newState.createdProperties.size());

  for (auto [eventName, eventSourceInfo] : newState.createdEventSources) {
    msg.eventSources.push_back(
      { eventName, SignJavaScriptSources(eventSourceInfo.functionBody) });
  }

  for (auto [propertyName, propertyInfo] : newState.createdProperties) {
    GamemodeValuePair updateOwnerFunctionsEntry;
    updateOwnerFunctionsEntry.name = propertyName;
    updateOwnerFunctionsEntry.content = SignJavaScriptSources(
      propertyInfo.isVisibleByOwner ? propertyInfo.updateOwner : "");
    msg.updateOwnerFunctions.push_back(updateOwnerFunctionsEntry);

    //  From docs: isVisibleByNeighbors considered to be always false for
    //  properties with `isVisibleByOwner == false`, in that case, actual
    //  flag value is ignored.

    const bool actuallyVisibleByNeighbor =
      propertyInfo.isVisibleByNeighbors && propertyInfo.isVisibleByOwner;

    GamemodeValuePair updateNeighborFunctionsEntry;
    updateNeighborFunctionsEntry.name = propertyName;
    updateNeighborFunctionsEntry.content = SignJavaScriptSources(
      actuallyVisibleByNeighbor ? propertyInfo.updateNeighbor : "");
    msg.updateNeighborFunctions.push_back(updateNeighborFunctionsEntry);
  }

  SLNet::BitStream stream;
  GetMessageSerializerInstance().Serialize(msg, stream);

  if (pImpl->enableGamemodeDataUpdatesBroadcast) {
    spdlog::info("PartOne::NotifyGamemodeApiStateChanged - sending gamemode "
                 "data update to all connected users");
    auto& currentSendTarget = GetSendTarget();
    for (size_t i = 0, n = serverState.maxConnectedId; i <= n; ++i) {
      Networking::UserId userId = static_cast<Networking::UserId>(i);
      if (serverState.IsConnected(userId)) {
        currentSendTarget.Send(
          userId, reinterpret_cast<Networking::PacketData>(stream.GetData()),
          stream.GetNumberOfBytesUsed(), true);
      }
    }
  } else {
    // Intentionally skipped to avoid client instability. See
    // 'enableGamemodeDataUpdatesBroadcast' in server docs.
    spdlog::info("PartOne::NotifyGamemodeApiStateChanged - skipping gamemode "
                 "data update send, clientside hot-reload is disabled");
  }

  pImpl->gamemodeApiState = newState;
  pImpl->updateGamemodeDataMsg.resize(stream.GetNumberOfBytesUsed());
  std::copy(stream.GetData(), stream.GetData() + stream.GetNumberOfBytesUsed(),
            pImpl->updateGamemodeDataMsg.begin());
}

void PartOne::SetPrivateKey(const std::string& keyAlias,
                            const std::string& pkeyPem)
{
  auto pkey = std::make_shared<OpenSSLPrivateKey>(pkeyPem);
  pImpl->sslSigner = std::make_shared<OpenSSLSigner>(pkey);
  pImpl->sslSignerKeyAlias = keyAlias;
}

void PartOne::EnableGamemodeDataUpdatesBroadcast(bool enable)
{
  pImpl->enableGamemodeDataUpdatesBroadcast = enable;
}

std::string PartOne::SignJavaScriptSources(const std::string& src) const
{
  if (src.empty()) {
    return src;
  }

  if (!pImpl->sslSigner) {
    return src + "\n// skymp:sig:n/a";
  }

  std::string signature = pImpl->sslSigner->SignB64(
    reinterpret_cast<const unsigned char*>(src.c_str()), src.length());
  return src +
    fmt::format("\n// skymp:sig:y:CPP{}:{}", pImpl->sslSignerKeyAlias,
                signature);
}

void PartOne::SetPacketHistoryRecording(Networking::UserId userId, bool enable)
{
  if (userId < serverState.userInfo.size() && serverState.userInfo[userId]) {
    if (!serverState.userInfo[userId]->packetHistoryStartTime) {
      serverState.userInfo[userId]->packetHistoryStartTime =
        std::chrono::steady_clock::now();
    }
    serverState.userInfo[userId]->isPacketHistoryRecording = enable;
  } else {
    throw std::runtime_error("Invalid user id " + std::to_string(userId));
  }
}

PacketHistory PartOne::GetPacketHistory(Networking::UserId userId)
{
  if (userId < serverState.userInfo.size() && serverState.userInfo[userId]) {
    return serverState.userInfo[userId]->packetHistory;
  } else {
    throw std::runtime_error("Invalid user id " + std::to_string(userId));
  }
}

void PartOne::ClearPacketHistory(Networking::UserId userId)
{
  if (userId < serverState.userInfo.size() && serverState.userInfo[userId]) {
    serverState.userInfo[userId]->packetHistory = std::move(PacketHistory{});
    serverState.userInfo[userId]->packetHistoryStartTime = std::nullopt;
  } else {
    throw std::runtime_error("Invalid user id " + std::to_string(userId));
  }
}

void PartOne::RequestPacketHistoryPlayback(Networking::UserId userId,
                                           const PacketHistory& history)
{
  if (userId < serverState.userInfo.size() && serverState.userInfo[userId]) {
    serverState.requestedPlaybacks[userId] =
      Playback{ history, std::chrono::steady_clock::now() };
  } else {
    throw std::runtime_error("Invalid user id " + std::to_string(userId));
  }
}

void PartOne::SendHostStop(Networking::UserId badHosterUserId,
                           MpObjectReference& remote)
{
  auto remoteAsActor = remote.AsActor();

  uint64_t longFormId = remote.GetFormId();
  if (remoteAsActor && longFormId < 0xff000000) {
    longFormId += 0x100000000;
  }

  HostStopMessage message;
  message.target = longFormId;
  GetSendTarget().Send(badHosterUserId, message, true);
}

FormCallbacks PartOne::CreateFormCallbacks()
{
  auto st = &serverState;

  FormCallbacks::SubscribeCallback
    subscribe =
      [this](MpObjectReference* emitter, MpObjectReference* listener) {
        return pImpl->onSubscribe(pImpl->sendTarget.get(), emitter, listener);
      },
    unsubscribe = [this](MpObjectReference* emitter,
                         MpObjectReference* listener) {
      return pImpl->onUnsubscribe(pImpl->sendTarget.get(), emitter, listener);
    };

  FormCallbacks::SendToUserFn sendToUser =
    [this, st](MpActor* actor, const IMessageBase& message, bool reliable) {
      SLNet::BitStream stream;
      GetMessageSerializerInstance().Serialize(message, stream);

      auto targetuserId = st->UserByActor(actor);
      if (targetuserId != Networking::InvalidUserId &&
          st->disconnectingUserId != targetuserId) {
        pImpl->sendTarget->Send(
          targetuserId,
          reinterpret_cast<Networking::PacketData>(stream.GetData()),
          stream.GetNumberOfBytesUsed(), reliable);
      }
    };

  FormCallbacks::SendToUserDeferredFn sendToUserDeferred =
    [this, st](MpActor* actor, const IMessageBase& message, bool reliable,
               int deferredChannelId, bool overwritePreviousChannelMessages) {
      SLNet::BitStream stream;
      GetMessageSerializerInstance().Serialize(message, stream);

      if (deferredChannelId < 0 || deferredChannelId >= 100) {
        return spdlog::error(
          "sendToUserDeferred - invalid deferredChannelId {}",
          deferredChannelId);
      }

      auto targetuserId = st->UserByActor(actor);
      if (targetuserId == Networking::InvalidUserId ||
          st->disconnectingUserId == targetuserId) {
        // It's ok, it happens
        return;
      }

      auto& userInfo = st->userInfo[targetuserId];
      if (!userInfo) {
        return spdlog::error("sendToUserDeferred - null userInfo for user {}",
                             targetuserId);
      }

      DeferredMessage deferredMessage;
      deferredMessage.packetData = {
        reinterpret_cast<const Networking::PacketData>(stream.GetData()),
        reinterpret_cast<const Networking::PacketData>(stream.GetData()) +
          stream.GetNumberOfBytesUsed()
      };
      deferredMessage.packetReliable = reliable;
      deferredMessage.actorIdExpected = actor->GetFormId();
      deferredMessage.packetEpochExpected = userInfo->packetEpoch;
      deferredMessage.actorLifetimeExpected =
        worldState.LookupFormByIdNoLoad(actor->GetFormId());
      if (dynamic_cast<const SpSnippetMessage*>(&message)) {
        deferredMessage.effectContext = ClientEffectContext::Capture(*actor);
      }

      if (userInfo->deferredChannels.size() <= deferredChannelId) {
        userInfo->deferredChannels.resize(deferredChannelId + 1);
      }

      if (overwritePreviousChannelMessages) {
        userInfo->deferredChannels[deferredChannelId] = { deferredMessage };
      } else {
        userInfo->deferredChannels[deferredChannelId].push_back(
          deferredMessage);
      }
    };

  FormCallbacks::GetUserIdFn getUserId =
    [this, st](MpActor* actor) -> Networking::UserId {
    return st->UserByActor(actor);
  };

  return { subscribe, unsubscribe, sendToUser, sendToUserDeferred, getUserId };
}

ActionListener& PartOne::GetActionListener()
{
  InitActionListener();
  return *pImpl->actionListener;
}

const std::vector<std::shared_ptr<PartOne::Listener>>& PartOne::GetListeners()
  const
{
  return worldState.listeners;
}

std::vector<PartOne::Message>& PartOne::Messages()
{
  return pImpl->fakeSendTarget.messages;
}

CreateActorMessage PartOne::BuildCreateActorMessage(
  MpObjectReference& emitterRef, MpObjectReference& listenerRef)
{
  auto* emitter = &emitterRef;
  auto* listener = &listenerRef;
  auto& emitterPos = emitter->GetPos();
  auto& emitterRot = emitter->GetAngle();

  bool isMe = emitter == listener;

  MpActor* emitterAsActor = emitter->AsActor();

  CreateActorMessage message;

  std::string jAnimation;

  if (emitterAsActor) {
    auto appearance = emitterAsActor->GetAppearance();
    message.appearance = appearance ? std::optional<Appearance>(*appearance)
                                    : std::optional<Appearance>(std::nullopt);
    if (pImpl->onActorStreamIn) {
      pImpl->onActorStreamIn(*emitterAsActor, *listener, message);
    }
  }

  if (emitterAsActor) {
    message.equipment = emitterAsActor->GetEquipment();
  }

  if (emitterAsActor) {
    message.animation = emitterAsActor->GetLastAnimEvent();
  }

  uint64_t longFormId = emitter->GetFormId();
  if (emitterAsActor && longFormId < 0xff000000) {
    longFormId += 0x100000000;
  }
  message.refrId = longFormId;

  if (emitter->GetBaseId() != 0x00000000 &&
      emitter->GetBaseId() != 0x00000007) {
    message.baseId = emitter->GetBaseId();
  }

  if (emitterAsActor && emitterAsActor->IsDead()) {
    message.isDead = true;
  }

  const bool isOwner = emitter == listener;

  auto mode = VisitPropertiesMode::OnlyPublic;
  if (isOwner) {
    mode = VisitPropertiesMode::All;
  }

  emitter->VisitProperties(message, mode);

  auto isFilteredOut = [&](const CustomPropsEntry& customPropsEntry) {
    if (customPropsEntry.propName.rfind(
          MpObjectReference::GetPropertyPrefixPrivate(), 0) == 0)
      return true;
    auto it = pImpl->gamemodeApiState.createdProperties.find(
      customPropsEntry.propName);
    if (it != pImpl->gamemodeApiState.createdProperties.end()) {
      if (!it->second.isVisibleByOwner) {
        //  From docs: isVisibleByNeighbors is considered to be always false
        //  for properties with `isVisibleByOwner == false`, in that case,
        //  actual flag value is ignored.
        return true;
      }
      if (!it->second.isVisibleByNeighbors && !isOwner) {
        return true;
      }
    }
    return false;
  };

  message.customPropsJsonDumps.erase(
    std::remove_if(message.customPropsJsonDumps.begin(),
                   message.customPropsJsonDumps.end(), isFilteredOut),
    message.customPropsJsonDumps.end());

  const bool hasUser = emitterAsActor &&
    serverState.UserByActor(emitterAsActor) != Networking::InvalidUserId;
  auto hosterIterator = worldState.hosters.find(emitter->GetFormId());

  if (hasUser ||
      (hosterIterator != worldState.hosters.end() &&
       hosterIterator->second != 0 &&
       hosterIterator->second != listener->GetFormId())) {
    message.props.isHostedByOther = true;
  }

  uint32_t worldOrCell =
    emitter->GetCellOrWorld().ToFormId(worldState.espmFiles);

  // See 'perf: improve game framerate #1186'
  // Client needs to know if it is DOOR or not
  if (const std::string& baseType = emitter->GetBaseType();
      baseType == "DOOR") {
    message.baseRecordType = "DOOR";
  }

  message.idx = emitter->GetIdx();
  message.isMe = isMe;
  message.transform.pos = { emitterPos.x, emitterPos.y, emitterPos.z };
  message.transform.rot = { emitterRot.x, emitterRot.y, emitterRot.z };
  message.transform.worldOrCell = worldOrCell;

  return message;
}

void PartOne::Init()
{
  pImpl.reset(new Impl);
  pImpl->logger.reset(new spdlog::logger{ "empty logger" });

  pImpl->onSubscribe = [this](PartOneSendTargetWrapper* sendTarget,
                              MpObjectReference* emitter,
                              MpObjectReference* listener) {
    if (!emitter) {
      throw std::runtime_error("nullptr emitter in onSubscribe");
    }

    MpActor* listenerAsActor = listener->AsActor();
    if (!listenerAsActor) {
      return;
    }

    auto listenerUserId = serverState.UserByActor(listenerAsActor);
    if (listenerUserId == Networking::InvalidUserId) {
      return;
    }

    const auto message = BuildCreateActorMessage(*emitter, *listener);
    sendTarget->Send(listenerUserId, message, true);
  };

  pImpl->onUnsubscribe = [this](PartOneSendTargetWrapper* sendTarget,
                                MpObjectReference* emitter,
                                MpObjectReference* listener) {
    MpActor* listenerAsActor = listener->AsActor();
    if (!listenerAsActor) {
      return;
    }

    auto listenerUserId = serverState.UserByActor(listenerAsActor);
    if (listenerUserId != Networking::InvalidUserId &&
        listenerUserId != serverState.disconnectingUserId) {
      DestroyActorMessage message;
      message.idx = emitter->GetIdx();
      sendTarget->Send(listenerUserId, message, true);
    }
  };
}

void PartOne::AddUser(Networking::UserId userId, UserType type,
                      const std::string& guid)
{
  if (IsConnected(userId)) {
    // A slot can be reused during the previous connection's logout callback.
    // Revoke its assignment before any listener sees the new connection.
    DetachCampaignActor(userId);
    serverState.actorsMap.Erase(userId);
  }
  serverState.Connect(userId, guid);
  for (auto& listener : worldState.listeners)
    listener->OnConnect(userId);

  // Save CPU time by not serializing UpdateGamemodeDataMessage each time
  if (!pImpl->updateGamemodeDataMsg.empty()) {
    GetSendTarget().Send(userId,
                         reinterpret_cast<Networking::PacketData>(
                           pImpl->updateGamemodeDataMsg.data()),
                         pImpl->updateGamemodeDataMsg.size(), true);
  }
}

void PartOne::HandleMessagePacket(Networking::UserId userId,
                                  Networking::PacketData data, size_t length)
{
  if (!serverState.IsConnected(userId)) {
    spdlog::error("PartOne::HandleMessagePacket - received Message packet "
                  "from non-existing user {}, ignoring",
                  userId);
    return;
  }

  if (!pImpl->packetParser) {
    pImpl->packetParser = std::make_shared<PacketParser>();
  }

  InitActionListener();

  auto& userInfo = serverState.userInfo[userId];
  if (userInfo && userInfo->isPacketHistoryRecording) {
    if (!userInfo->packetHistoryStartTime) {
      spdlog::error(
        "Expected packetHistoryStartTime to present, probably incorrect code");
    } else {
      size_t offset = userInfo->packetHistory.buffer.size();

      userInfo->packetHistory.buffer.resize(offset + length);
      std::copy(data, data + length,
                userInfo->packetHistory.buffer.data() + offset);

      auto duration =
        std::chrono::steady_clock::now() - *userInfo->packetHistoryStartTime;
      auto milliseconds =
        std::chrono::duration_cast<std::chrono::milliseconds>(duration);
      auto timeMs = milliseconds.count();

      userInfo->packetHistory.packets.push_back(
        { offset, length, static_cast<uint64_t>(timeMs) });
    }
  }

  if (serverState.activePlaybacks.count(userId) > 0) {
    return;
  }

  pImpl->packetParser->TransformPacketIntoAction(userId, data, length,
                                                 *pImpl->actionListener);
}

void PartOne::InitActionListener()
{
  if (!pImpl->actionListener) {
    pImpl->actionListener = std::make_shared<ActionListener>(*this);
  }
}

void PartOne::TickPacketHistoryPlaybacks()
{
  for (auto& [userId, playback] : serverState.requestedPlaybacks) {
    serverState.activePlaybacks[userId] = std::move(playback);
  }
  serverState.requestedPlaybacks.clear();

  for (auto& [userId, playback] : serverState.activePlaybacks) {
    auto& packetHistory = playback.history;

    while (
      !packetHistory.packets.empty() &&
      playback.startTime +
          std::chrono::milliseconds(packetHistory.packets.front().timeMs) <=
        std::chrono::steady_clock::now()) {
      auto& packet = packetHistory.packets.front();

      if (packetHistory.buffer.size() < packet.offset + packet.length) {
        spdlog::error("Packet history buffer is corrupted");
      } else {
        pImpl->packetParser->TransformPacketIntoAction(
          userId, &packetHistory.buffer[packet.offset], packet.length,
          *pImpl->actionListener);
      }
      packetHistory.packets.pop_front();
    }
  }

  // delete playback if packetHistory.packets is empty
  for (auto it = serverState.activePlaybacks.begin();
       it != serverState.activePlaybacks.end();) {
    if (it->second.history.packets.empty()) {
      it = serverState.activePlaybacks.erase(it);
    } else {
      ++it;
    }
  }
}

void PartOne::TickDeferredMessages()
{
  std::vector<std::shared_ptr<MpActor>> actorsToReconcile;
  for (size_t i = 0, n = serverState.maxConnectedId; i <= n; ++i) {
    Networking::UserId userId = static_cast<Networking::UserId>(i);
    auto& userInfo = serverState.userInfo[userId];
    if (!userInfo) {
      continue;
    }
    if (auto actor = serverState.ActorByUser(userId))
      actorsToReconcile.push_back(std::dynamic_pointer_cast<MpActor>(
        worldState.LookupFormByIdNoLoad(actor->GetFormId())));
    for (auto& channel : userInfo->deferredChannels) {
      for (auto& message : channel) {
        auto actor = serverState.ActorByUser(userId);
        if (!actor) {
          continue;
        }

        if (message.actorIdExpected != actor->GetFormId() ||
            message.actorLifetimeExpected.lock().get() != actor ||
            message.packetEpochExpected != userInfo->packetEpoch) {
          continue;
        }

        if (message.effectContext &&
            !message.effectContext->IsCurrent(*actor)) {
          continue;
        }

        pImpl->sendTarget->Send(
          userId,
          reinterpret_cast<Networking::PacketData>(message.packetData.data()),
          message.packetData.size(), message.packetReliable);
      }
      channel.clear();
    }
  }
  // Rejection callbacks may detach users or enqueue fresh work. Run them only
  // after traversal, holding the original actor lifetimes across callbacks.
  for (const auto& actor : actorsToReconcile)
    if (actor)
      actor->RejectStaleSnippets();
}

MessageSerializer& PartOne::GetMessageSerializerInstance()
{
  static auto g_serializer =
    MessageSerializerFactory::CreateMessageSerializer();
  return *g_serializer;
}

void PartOne::PublishResumeChange(MpObjectReference& emitter,
                                  MpActor& listener, bool added,
                                  const std::function<bool()>& valid)
{
  const auto user = serverState.UserByActor(&listener);
  if (!IsConnected(user))
    return;
  const auto connection = serverState.userInfo[user]->connectionIdentity;
  const auto epoch = GetPacketEpoch(user);
  if (added) {
    auto message = BuildCreateActorMessage(emitter, listener);
    if (!valid() || !IsConnected(user) ||
        serverState.userInfo[user]->connectionIdentity != connection ||
        serverState.ActorByUser(user) != &listener ||
        GetPacketEpoch(user) != epoch ||
        !listener.GetEmitters().count(&emitter))
      throw std::runtime_error(
        "Campaign subscription changed during stream-in");
    GetSendTarget().Send(user, message, true);
  } else {
    DestroyActorMessage message;
    message.idx = emitter.GetIdx();
    GetSendTarget().Send(user, message, true);
  }
}
