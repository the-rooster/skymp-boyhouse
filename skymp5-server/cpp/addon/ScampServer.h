#pragma once

#include "GamemodeApi.h"
#include "LocalizationProvider.h"
#include "NetworkingMock.h"
#include "PartOne.h"
#include "QuestNewGameStarts.h"
#include "ScampServerListener.h"
#include "libespm/QuestStartSceneIndex.h"
#include "libespm/StoryEventRouteIndex.h"
#include "papyrus-vm/PexScript.h"

#include <map>
#include <memory>
#include <optional>

#include <napi.h>
#include <nlohmann/json.hpp>
#include <spdlog/spdlog.h>

namespace prometheus {
class Registry;
}
class CampaignVisibilityBarrier;
struct CampaignStoryObservation;

class ScampServer : public Napi::ObjectWrap<ScampServer>
{
  friend class ScampServerListener;

public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports);
  ScampServer(const Napi::CallbackInfo& info);

  static Napi::Value WriteLogs(const Napi::CallbackInfo& info);

  // private methods, not intended for use in gamemode
  Napi::Value _SetSelf(const Napi::CallbackInfo& info);

  // public API methods
  Napi::Value AttachSaveStorage(const Napi::CallbackInfo& info);
  Napi::Value Tick(const Napi::CallbackInfo& info);
  Napi::Value On(const Napi::CallbackInfo& info);
  Napi::Value CreateActor(const Napi::CallbackInfo& info);
  Napi::Value SetUserActor(const Napi::CallbackInfo& info);
  Napi::Value GetQuestJournalStamp(const Napi::CallbackInfo& info);
  Napi::Value GetUserActor(const Napi::CallbackInfo& info);
  Napi::Value GetUserGuid(const Napi::CallbackInfo& info);
  Napi::Value IsConnected(const Napi::CallbackInfo& info);
  Napi::Value GetActorPos(const Napi::CallbackInfo& info);
  Napi::Value GetActorCellOrWorld(const Napi::CallbackInfo& info);
  Napi::Value GetActorName(const Napi::CallbackInfo& info);
  Napi::Value DestroyActor(const Napi::CallbackInfo& info);
  Napi::Value SetRaceMenuOpen(const Napi::CallbackInfo& info);
  Napi::Value GetActorsByProfileId(const Napi::CallbackInfo& info);
  Napi::Value SetEnabled(const Napi::CallbackInfo& info);
  Napi::Value CreateBot(const Napi::CallbackInfo& info);
  Napi::Value GetUserByActor(const Napi::CallbackInfo& info);
  Napi::Value GetUserIp(const Napi::CallbackInfo& info);
  Napi::Value Kick(const Napi::CallbackInfo& info);
  Napi::Value SetGameplayBlocked(const Napi::CallbackInfo& info);
  Napi::Value ImportNativeHelgenCharacter(const Napi::CallbackInfo& info);
  Napi::Value GetGameplayBlocked(const Napi::CallbackInfo& info);
  Napi::Value BeginPacketEpoch(const Napi::CallbackInfo& info);
  Napi::Value GetPacketEpoch(const Napi::CallbackInfo& info);
  Napi::Value ResumeCampaignActor(const Napi::CallbackInfo& info);
  Napi::Value GetQuestDialogueActivationPackages(const Napi::CallbackInfo& info);
  Napi::Value GetCampaignSceneDialoguePlan(const Napi::CallbackInfo& info);
  Napi::Value GetCampaignSceneDialoguePlanV2(const Napi::CallbackInfo& info);
  Napi::Value SetCampaignSceneFacingCapability(const Napi::CallbackInfo& info);
  Napi::Value CaptureCampaignActorDialogue(const Napi::CallbackInfo& info);
  Napi::Value StartCampaignActorDialogue(const Napi::CallbackInfo& info);
  Napi::Value PlayerDialogueChoices(const Napi::CallbackInfo& info);
  Napi::Value CapturePlayerDialogue(const Napi::CallbackInfo& info);
  Napi::Value GetCampaignStoryHandoff(const Napi::CallbackInfo& info);
  Napi::Value AcknowledgeCampaignStoryHandoff(const Napi::CallbackInfo& info);
  bool StorySaveReady(uint32_t owner);
  Napi::Value ProbeQuestStartup(const Napi::CallbackInfo& info);
  Napi::Value ProbeActorDialogueSelection(const Napi::CallbackInfo& info);
  Napi::Value GetCampaignResume(const Napi::CallbackInfo& info);
  Napi::Value CaptureCampaignResumeProjection(const Napi::CallbackInfo& info);
  Napi::Value CompleteCampaignResume(const Napi::CallbackInfo& info);
  Napi::Value DetachCampaignActor(const Napi::CallbackInfo& info);
  Napi::Value GetWorldBaseline(const Napi::CallbackInfo& info);
  Napi::Value GetPersonalChangedInterior(const Napi::CallbackInfo& info);
  Napi::Value HasPersonalCampaignStage(const Napi::CallbackInfo& info);
  Napi::Value SetHelgenProcessionRoster(const Napi::CallbackInfo& info);
  Napi::Value MoveHelgenProcession(const Napi::CallbackInfo& info);
  Napi::Value SetCampaignDoorRouter(const Napi::CallbackInfo& info);
  Napi::Value SetCampaignVisibilityCallbacks(const Napi::CallbackInfo& info);

  Napi::Value GetLocalizedString(const Napi::CallbackInfo& info);
  Napi::Value GetServerSettings(const Napi::CallbackInfo& info);
  Napi::Value Clear(const Napi::CallbackInfo& info);
  Napi::Value MakeProperty(const Napi::CallbackInfo& info);
  Napi::Value MakeEventSource(const Napi::CallbackInfo& info);
  Napi::Value Get(const Napi::CallbackInfo& info);
  Napi::Value Set(const Napi::CallbackInfo& info);
  Napi::Value Place(const Napi::CallbackInfo& info);
  Napi::Value LookupEspmRecordById(const Napi::CallbackInfo& info);
  Napi::Value GetNeighborsByPosition(const Napi::CallbackInfo& info);
  Napi::Value GetAllForms(const Napi::CallbackInfo& info);
  Napi::Value GetEspmLoadOrder(const Napi::CallbackInfo& info);
  Napi::Value GetDescFromId(const Napi::CallbackInfo& info);
  Napi::Value GetIdFromDesc(const Napi::CallbackInfo& info);
  Napi::Value CallPapyrusFunction(const Napi::CallbackInfo& info);
  Napi::Value RegisterPapyrusFunction(const Napi::CallbackInfo& info);
  Napi::Value SendCustomPacket(const Napi::CallbackInfo& info);

  Napi::Value SetPacketHistoryRecording(const Napi::CallbackInfo& info);
  Napi::Value GetPacketHistory(const Napi::CallbackInfo& info);
  Napi::Value ClearPacketHistory(const Napi::CallbackInfo& info);
  Napi::Value RequestPacketHistoryPlayback(const Napi::CallbackInfo& info);

  Napi::Value GetPrometheusMetrics(const Napi::CallbackInfo& info);

  Napi::Value FindFormsByPropertyValue(const Napi::CallbackInfo& info);

  // SkyrimPlatform3 backend implementation

  Napi::Value SP3ListClasses(const Napi::CallbackInfo& info);
  Napi::Value SP3GetBaseClass(const Napi::CallbackInfo& info);
  Napi::Value SP3ListStaticFunctions(const Napi::CallbackInfo& info);
  Napi::Value SP3ListMethods(const Napi::CallbackInfo& info);
  Napi::Value SP3GetFunctionImplementation(const Napi::CallbackInfo& info);
  Napi::Value SP3DynamicCast(const Napi::CallbackInfo& info);

  const std::shared_ptr<PartOne>& GetPartOne() const { return partOne; }
  const GamemodeApi::State& GetGamemodeApiState() const
  {
    return gamemodeApiState;
  }

  bool IsGameModeInsideDeathEventHandler(
    uint32_t dyingFormId, float* outHealthPercentageBeforeDeath = nullptr,
    float* outMagickaPercentageBeforeDeath = nullptr,
    float* outStaminaPercentageBeforeDeath = nullptr) const;

private:
  Napi::Value SubmitCampaignActorDialogue(
    Napi::Env env, uint32_t id, uint32_t firstId, uint32_t secondId,
    std::optional<double> explicitHours, std::optional<uint64_t> revision,
    const CampaignStoryObservation* observation = nullptr);
  Napi::Value ReadSceneDialoguePlan(const Napi::CallbackInfo& info,
                                    bool directed);
  std::shared_ptr<PartOne> partOne;
  std::shared_ptr<CampaignVisibilityBarrier> campaignVisibilityBarrier;
  std::shared_ptr<Networking::IServer> server;
  std::shared_ptr<Networking::MockServer> serverMock;
  std::shared_ptr<ScampServerListener> listener;
  Napi::Env tickEnv;
  Napi::ObjectReference emitter;
  Napi::ObjectReference self;
  Napi::FunctionReference emit;
  Napi::FunctionReference sceneFacingCapability;
  std::shared_ptr<spdlog::logger> logger;
  nlohmann::json serverSettings;
  GamemodeApi::State gamemodeApiState;
  Napi::Reference<Napi::Value> parsedServerSettings;
  std::shared_ptr<prometheus::Registry> promRegistry;

  std::map<std::string, std::shared_ptr<LocalizationProvider>>
    localizationProviders;
  std::string defaultLanguage;
  std::optional<std::vector<std::string>> cachedAvailableLanguages;

  std::map<uint32_t, std::shared_ptr<const SaveReceipt>> storySaves;
  std::optional<QuestNewGameStarts> newGameStarts;
  std::optional<espm::QuestStartSceneIndex> startupScenes;
  std::optional<espm::StoryEventRouteIndex> startupRoutes;
  std::optional<std::vector<PexScript::Lazy>> startupScripts;
  static Napi::FunctionReference constructor;
};
