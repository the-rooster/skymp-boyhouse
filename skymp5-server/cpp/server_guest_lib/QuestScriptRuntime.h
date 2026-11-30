#pragma once
#include "QuestJobClock.h"
#include "QuestJobState.h"
#include "QuestJournal.h"
#include "libespm/QuestScriptData.h"
#include "papyrus-vm/PexScript.h"
#include <nlohmann/json.hpp>

class MpActor;
class MpObjectReference;
class WorldState;
struct QuestBirthStage;
class QuestNewGameStarts;
namespace espm {
class StoryEventRouteIndex;
class QuestStartSceneIndex;
}

struct CampaignStoryObservation
{
  uint64_t utcMs;
  uint64_t journalRevision;
};

class QuestScriptRuntime
{
public:
  static std::vector<PexScript::Lazy> LoadScripts(WorldState& world);
  // Capture only registered, already-materialized private references. These
  // helpers do not create copies or submit work. Validation inside AtomicJob
  // also tracks target/NPC source reads; player source remains the initiator.
  static QuestJobState::Interaction CaptureInteraction(
    MpActor& actor, MpObjectReference& target, const std::string& name,
    MpObjectReference& source);
  static QuestJobState::Interaction CaptureInteraction(
    MpActor& actor, MpObjectReference& target, const std::string& name,
    MpObjectReference& source, const QuestJournal::CaptureContext& context);
  static void ValidateInteraction(MpActor& actor,
                                  const QuestJobState::Interaction& event);
  // Load work belongs to the campaign owner and may precede initialization.
  // Capture/validation preserve the physical target and its chosen templates.
  static QuestJobState::ReferenceLoad CaptureReferenceLoad(
    MpActor& actor, MpObjectReference& target);
  static void ValidateReferenceLoad(MpActor& actor,
                                    const QuestJobState::ReferenceLoad& load);
  // Called within the selected root's AtomicJob lease. Other live roots share
  // the current campaign heap but retain their own saved stacks and budgets.
  // The caller persists the updated job alongside the heap. It never
  // dispatches an awaited operation. Fixture awaits are explicitly opt-in test
  // injection. timerAnchor is provisional output: publish it only after
  // AtomicJob succeeds, and never resume it before that segment's durable
  // receipt.
  static void ExecuteJobSegment(
    MpActor& actor, QuestJobState::Job& job,
    const espm::QuestScriptData& metadata,
    const std::vector<PexScript::Lazy>& scripts,
    std::optional<QuestJobState::Completion> completion = {},
    bool fixtureAwait = false,
    const std::map<uint32_t, espm::QuestScriptData>& overrides = {},
    const std::string& contentManifest = {}, const QuestJobClock& clock = {},
    std::optional<QuestJobTimerAnchor>* timerAnchor = nullptr);
  // Trusted experimental stage execution. The quest adapter remains
  // responsible for startup, alias filling and external effects. Unsupported
  // natives throw and roll back journal/VM state. No client packet invokes
  // this API.
  static bool ExecuteStage(MpActor& actor, uint32_t questId, uint16_t stage);

  // Exercise a first start in an isolated, pristine campaign. The return
  // records reached phases; the transaction is discarded even on success.
  struct ActorDialogue
  {
    MpActor& actor1; // Initiating NPC
    MpActor& actor2; // Addressed NPC
    const espm::StoryEventRouteIndex& routes;
    // Match a winning NPC_ base and its indexed live ACHR placements to
    // exactly one authenticated participant in this campaign.
    std::optional<uint32_t> UniqueActorOriginal(
      MpActor& owner, uint32_t base,
      const std::vector<uint32_t>& placements) const;
  };
  // Select the first candidate due a startup attempt in a fresh campaign.
  // This read-only event probe has no requested quest and does not start one.
  static nlohmann::json ProbeActorDialogueSelection(
    MpActor& owner, const ActorDialogue& dialogue);
  struct StoryStart
  {
    nlohmann::json result;
    std::shared_ptr<const SaveReceipt> receipt;
  };
  // Validate the ordered private participants when a trusted event is
  // observed.
  static CampaignStoryObservation CaptureActorDialogue(
    MpActor& owner, const ActorDialogue& dialogue);
  static StoryStart StartActorDialogue(
    MpActor& owner, const ActorDialogue& dialogue,
    const espm::QuestStartSceneIndex& scenes,
    const std::vector<PexScript::Lazy>& scripts,
    std::optional<double> explicitHours,
    std::optional<uint64_t> expectedRevision = {},
    const CampaignStoryObservation* observation = nullptr, bool canFace = false);
  // The caller authenticates the socket, released party projection and ordered
  // response history. Only the captured turn can complete its original INFO.
  // The server hit handler may apply nonlethal damage if every original
  // OnHit recipient resolves to an empty handler in its current state.
  static std::shared_ptr<const SaveReceipt> KillPrivateActor(MpActor& player, MpActor& target, float previousHealth);
  static void ValidateNonlethalPlayerHit(MpActor& player, MpActor& target);
  static nlohmann::json PlayerDialogueChoices(
    MpActor& actor, MpActor& speaker, const std::vector<uint32_t>& completed);
  struct DialogueTurn
  {
    uint32_t topic, responseInfo, responseCount, nextInfo, nextTopic;
    std::function<std::shared_ptr<const SaveReceipt>()> finish;
  };
  static DialogueTurn CapturePlayerDialogue(MpActor& actor, MpActor& speaker,
                                            std::vector<uint32_t> history);

  static nlohmann::json StoryHandoff(MpActor& owner);
  static std::shared_ptr<const SaveReceipt> AcknowledgeStoryHandoff(
    MpActor& owner, uint64_t sequence);
  // Read authored topics and the running quest's saved private speaker roles.
  // The trusted caller authorizes and drives playback separately.
  static nlohmann::json GetCampaignSceneDialoguePlan(MpActor& owner,
                                                     uint32_t questId,
                                                     uint32_t sceneId);
  static nlohmann::json GetCampaignSceneDialoguePlanV2(MpActor& owner,
                                                       uint32_t questId,
                                                       uint32_t sceneId);
  // The offline caller reads this word from the named plugin's SEQ. The
  // probe independently resolves it against the native loader and winning QUST.
  struct SequenceRegistration
  {
    std::string plugin;
    uint32_t rawId;
  };
  static nlohmann::json ProbeStartup(
    MpActor& actor, uint32_t questId, uint32_t startScene,
    const std::vector<PexScript::Lazy>& scripts,
    const ActorDialogue* dialogue = nullptr,
    const SequenceRegistration* registration = nullptr);

  // Explicit dependency injection for deterministic VM fixtures. Production
  // uses owned QUST metadata and PEX storage through the overload above.
  static bool ExecuteStage(MpActor& actor, uint32_t questId, uint16_t stage,
                           const espm::QuestScriptData& metadata,
                           const std::vector<PexScript::Lazy>& scripts);

  // One reference load transaction: OnInit once per campaign identity, then
  // OnCellLoad/OnLoad. The reference must already have a private world copy.
  static void ExecuteReferenceLoad(MpActor& actor, uint32_t original);
  static void ExecuteReferenceLoad(
    MpActor& actor, uint32_t original,
    const std::vector<PexScript::Lazy>& scripts);

  // Synchronous native interaction ingress. Only supported one-reference
  // events are accepted; native objects never enter the isolated VM. Guests
  // act as PlayerRef in the owner's history, just like Game.GetPlayer().
  static void CollectMiscItem(MpActor& actor, MpObjectReference& target,
                              bool defaultOnly,
                              const std::function<bool()>& guestPickup = {});
  static void ExecuteReferenceEvent(MpObjectReference& target,
                                    const char* eventName,
                                    const VarValue* arguments, size_t count);
  static void ExecuteReferenceEvent(
    MpObjectReference& target, const char* eventName,
    const VarValue* arguments, size_t count,
    const std::vector<PexScript::Lazy>& scripts);

private:
  friend class QuestJournal;
  static void StartNewGameStage(MpActor& owner, const QuestBirthStage& birth,
                                const QuestNewGameStarts& registrations);
  struct StartupProbe;
  enum class Pickup
  {
    None,
    Activate,
    DefaultOnly
  };
  struct PlayerDialogueEnd
  {
    uint32_t info, speaker;
    espm::DialogueEndFragment binding;
  };
  static bool Execute(
    MpActor& actor, uint32_t questId, uint16_t stage,
    const espm::QuestScriptData& metadata,
    const std::vector<PexScript::Lazy>& scripts, uint32_t loadedReference = 0,
    const char* referenceEvent = nullptr, uint32_t eventSource = 0,
    QuestJobState::Job* job = nullptr,
    std::optional<QuestJobState::Completion> completion = {},
    bool fixtureAwait = false,
    const std::map<uint32_t, espm::QuestScriptData>& overrides = {},
    const std::string& contentManifest = {}, const QuestJobClock& clock = {},
    std::optional<QuestJobTimerAnchor>* timerAnchor = nullptr,
    StartupProbe* startup = nullptr, Pickup pickup = Pickup::None,
    const std::function<bool()>& guestPickup = {},
    const PlayerDialogueEnd* dialogue = nullptr, const std::function<bool()>& death = {});
};
