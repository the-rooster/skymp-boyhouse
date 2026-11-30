#pragma once
#include "QuestJobClock.h"
#include "QuestJobState.h"
#include "QuestJournal.h"
#include "SaveReceipt.h"
#include "libespm/QuestScriptData.h"
#include "papyrus-vm/PexScript.h"
#include <functional>
#include <map>
#include <memory>

class MpActor;
class MpForm;
class MpObjectReference;
class WorldState;
class CampaignMovementPlan;

// Trusted host coordinator. Waiting requests and completed results are only
// observable after their exact segment has committed to storage. No client
// packet can submit jobs or supply completions through this interface.
class QuestJobRunner
{
public:
  enum class Status
  {
    Pending,
    Ready,
    Waiting,
    Sleeping,
    Completed,
    // This request is permanently consumed, but its detailed result is gone.
    // No payload/result equivalence is asserted and it can never execute
    // again.
    Retired,
    Failed
  };
  struct RequestId
  {
    std::string owner;
    uint64_t generation = 0, sequence = 0;
    bool operator==(const RequestId&) const = default;
  };
  // The two namespaces remain distinct even if a legacy command's spelling
  // equals a numbered request's canonical diagnostic name.
  struct Request
  {
    Request(std::string command);
    Request(const char* command);
    Request(RequestId id);
    const std::string command;
    const std::optional<RequestId> sequence;
  };
  using MetadataOverrides = std::map<uint32_t, espm::QuestScriptData>;
  struct OccurrenceId
  {
    std::string owner, campaignIdentity;
    uint64_t generation = 0, sequence = 0;
    bool operator==(const OccurrenceId&) const = default;
  };
  struct CapturedOccurrence
  {
    OccurrenceId id;
    std::string actor, instance;
    QuestJobState::Interaction interaction;
    bool operator==(const CapturedOccurrence&) const = default;
  };
  struct OccurrenceTarget
  {
    MpObjectReference* target = nullptr;
    std::string name;
  };
  enum class AdmissionStatus
  {
    Pending,
    Durable,
    Failed
  };
  struct AdmissionResult
  {
    AdmissionStatus status = AdmissionStatus::Pending;
    std::optional<RequestId> request;
    std::string error;
  };
  struct AdmissionBatchResult
  {
    AdmissionStatus status = AdmissionStatus::Pending;
    std::shared_ptr<const SaveReceipt> receipt;
    std::vector<AdmissionResult> results;
  };
  // Connection attempts may supersede the token without releasing the owner
  // hold or replacing any accepted save receipt.
  using ResumeLease = std::shared_ptr<const uint8_t>;
  ResumeLease AcquireResumeLease(MpActor& owner);
  AdmissionBatchResult InspectResumeLease(MpActor& owner,
                                          const ResumeLease& lease);
  AdmissionBatchResult AdmitResume(
    MpActor& owner, const ResumeLease& lease,
    const std::shared_ptr<CampaignMovementPlan>& plan);
  void CompleteResumeLease(MpActor& owner, const ResumeLease& lease);
  bool HasResumeHold(MpActor& owner) const;
  enum class ResultKind
  {
    Stage,
    Interaction,
    ReferenceLoad,
    Unknown
  };
  struct Result
  {
    Status status = Status::Pending;
    uint64_t job = 0;
    bool accepted = false;
    std::string token, key, error;
    // accepted is meaningful only for Stage results.
    ResultKind kind = ResultKind::Unknown;
  };
  // Prospective only: does not reserve, publish or acknowledge an admission.
  RequestId NextRequest(MpActor& actor);
  // Prospective capture only. Neither call reserves or consumes a sequence.
  // Movement uses this capture contract through AdmitMovement below.
  OccurrenceId NextOccurrence(MpActor& actor);
  CapturedOccurrence CaptureOccurrence(MpActor& actor, const OccurrenceId& id,
                                       MpObjectReference& target,
                                       const std::string& name,
                                       MpObjectReference& source);
  // Capture a fresh contiguous prospective range without loading scripts or
  // reserving identities. A shared context belongs only to this read pass.
  std::vector<CapturedOccurrence> CaptureOccurrences(
    MpActor& actor, const QuestJournal::CaptureContext& context,
    const std::vector<OccurrenceTarget>& targets, MpObjectReference& source);
  std::vector<CapturedOccurrence> CaptureOccurrences(
    MpActor& actor, const std::vector<OccurrenceTarget>& targets,
    MpObjectReference& source);
  AdmissionResult AdmitOccurrence(MpActor& actor,
                                  const CapturedOccurrence& occurrence);
  AdmissionResult AdmitOccurrence(MpActor& actor,
                                  const CapturedOccurrence& occurrence,
                                  const MetadataOverrides& overrides,
                                  const std::vector<PexScript::Lazy>& scripts,
                                  bool automatic = false);
  // All new contiguous occurrences capture their initial recipient rosters in
  // one transaction. Handler bodies execute only after its shared receipt.
  // Entirely existing batches are queries; mixed existing/new batches fail.
  // Empty batches seal an unchanged owner snapshot and consume no identities.
  AdmissionBatchResult AdmitOccurrences(
    MpActor& actor, const std::vector<CapturedOccurrence>& occurrences);
  AdmissionBatchResult AdmitOccurrences(
    MpActor& actor, const std::vector<CapturedOccurrence>& occurrences,
    const MetadataOverrides& overrides,
    const std::vector<PexScript::Lazy>& scripts, bool automatic = false);
  // Atomically save the physical sample and all of its fresh occurrences.
  // Movement never resolves through an old-batch query: every successful
  // return carries this sample's exact nonnull receipt, even with no events.
  AdmissionBatchResult AdmitMovement(
    MpActor& requester, const std::shared_ptr<CampaignMovementPlan>& plan);
  AdmissionBatchResult AdmitMovement(
    MpActor& requester, const std::shared_ptr<CampaignMovementPlan>& plan,
    const MetadataOverrides& overrides,
    const std::vector<PexScript::Lazy>& scripts, bool automatic = false);
  // Admission durability is independent of subsequent handler status. A
  // consumed occurrence whose details were retired has no request result.
  AdmissionResult InspectOccurrence(MpActor& actor, const OccurrenceId& id);
  Result Submit(MpActor& actor, const Request& command, uint32_t quest,
                uint16_t stage);
  Result Submit(MpActor& actor, const Request& command, uint32_t quest,
                uint16_t stage, const espm::QuestScriptData& metadata,
                const std::vector<PexScript::Lazy>& scripts);
  Result Submit(MpActor& actor, const Request& command, uint32_t quest,
                uint16_t stage, const MetadataOverrides& overrides,
                const std::vector<PexScript::Lazy>& scripts,
                bool automatic = false);
  Result SubmitEvent(MpActor& actor, const Request& command,
                     MpObjectReference& target, const std::string& name,
                     MpObjectReference& source);
  Result SubmitEvent(MpActor& actor, const Request& command,
                     MpObjectReference& target, const std::string& name,
                     MpObjectReference& source,
                     const MetadataOverrides& overrides,
                     const std::vector<PexScript::Lazy>& scripts,
                     bool automatic = false);
  Result SubmitLoad(MpActor& actor, const Request& command,
                    MpObjectReference& target);
  Result SubmitLoad(MpActor& actor, const Request& command,
                    MpObjectReference& target,
                    const MetadataOverrides& overrides,
                    const std::vector<PexScript::Lazy>& scripts,
                    bool automatic = false);
  Result Resume(MpActor& actor, const Request& command,
                const std::string& token, bool completion);
  Result Resume(MpActor& actor, const Request& command,
                const std::string& token, bool completion,
                const espm::QuestScriptData& metadata,
                const std::vector<PexScript::Lazy>& scripts);
  Result Resume(MpActor& actor, const Request& command,
                const std::string& token, bool completion,
                const MetadataOverrides& overrides,
                const std::vector<PexScript::Lazy>& scripts);
  // Advance one internally scheduled segment after its predecessor is durable.
  // Resume cannot complete pending internal work. Matching already-consumed
  // tokens are harmless queries, regardless of their original source.
  Result Advance(MpActor& actor, const Request& command);
  Result Advance(MpActor& actor, const Request& command,
                 const MetadataOverrides& overrides,
                 const std::vector<PexScript::Lazy>& scripts);
  Result Inspect(MpActor& actor, const Request& command);
  // Numbered requests already Completed/Retired are harmless no-ops.
  void Retry(MpActor& actor, const Request& command);
  // Trusted dependency injection. Changing an armed live clock is refused.
  void SetClock(QuestJobClock clock);
  // Real elapsed milliseconds while this server is up, anchored to UTC for
  // comparison with story checkpoints written by previous processes.
  uint64_t StoryUtcMilliseconds();
  void SetSchedulerFixtureContent(const MetadataOverrides& overrides,
                                  const std::vector<PexScript::Lazy>& scripts);

private:
  friend class PartOne;
  friend class WorldState;
  friend class QuestJournal;
  explicit QuestJobRunner(WorldState& world);
  void Stop() noexcept;
  void Pump() noexcept;
  void OnActorLoaded(MpActor& actor) noexcept;
  void HoldRestoredOwner(MpActor& owner);
  void RememberRestoredVisitor(MpActor& actor);
  void RequireVisitorReturned(MpActor& actor) const;
  ResumeLease AcquireVisitorResumeLease(
    MpActor& visitor,
    const std::function<std::shared_ptr<const SaveReceipt>()>& sealPersonal);
  ResumeLease RequireJournalAccess(MpActor& actor, bool emptyAdmission);
  void ValidateJournalAccess(MpActor& actor, const ResumeLease& lease);
  void RequireSaveReady(MpActor& actor);
  struct ColdVisitor
  {
    std::weak_ptr<MpForm> actor;
    uint64_t epoch;
    int32_t profile;
    std::string phase, baseline;
  };
  std::map<uint32_t, ColdVisitor> coldVisitors;
  bool IsColdVisitor(MpActor& actor) const;
  struct ResumeHold
  {
    std::weak_ptr<MpForm> owner;
    uint64_t epoch = 0;
    std::string instance, identity;
    ResumeLease lease;
    bool journalPermit = false;
    std::shared_ptr<const SaveReceipt> sealedReceipt;
    std::shared_ptr<CampaignMovementPlan> sealedPlan;
  };
  std::map<uint32_t, std::shared_ptr<ResumeHold>> resumeHolds;
  std::shared_ptr<ResumeHold> RequireResumeLease(MpActor&, const ResumeLease&);
  struct Barrier
  {
    uint64_t job = 0, lastJob = 0, generation = 0;
    std::weak_ptr<MpForm> owner;
    std::shared_ptr<const SaveReceipt> receipt;
    bool busy = false;
    std::vector<uint64_t> retiredIds;
    uint64_t retirementGeneration = 0;
    std::shared_ptr<const SaveReceipt> retirementReceipt;
    uint64_t occurrence = 0, lastOccurrence = 0, occurrenceGeneration = 0;
    uint64_t admittingOccurrence = 0, admittingLastOccurrence = 0,
             admittingGeneration = 0;
    std::shared_ptr<const SaveReceipt> admissionReceipt;
  };
  struct Scheduled
  {
    uint64_t job = 0;
    uint64_t generation = 1;
    uint32_t actor = 0;
    std::string command, error, instance, contentMode;
    bool waitingExternal = false, quarantined = false, sequenced = false;
    bool automatic = false;
    std::optional<QuestJobTimerAnchor> timer;
    std::weak_ptr<MpForm> owner;
  };
  struct CampaignWork
  {
    std::map<uint64_t, Scheduled> jobs;
    uint64_t lastPumpedJob = 0;
    std::weak_ptr<MpForm> owner;
  };
  struct FixtureContent
  {
    MetadataOverrides metadata;
    std::vector<PexScript::Lazy> scripts;
  };
  QuestJobTime Now();
  bool TimerReady(MpActor&, const QuestJobState::Job&);
  void Track(MpActor& owner, const QuestJobState::Job& job);
  void RequireContext(MpActor& actor, const QuestJobState::Job& job) const;
  void RequireReady(MpActor& actor);
  void RequireRequest(MpActor&, const Request&, const QuestJobState&) const;
  void RequireOccurrence(MpActor&, const OccurrenceId&,
                         const QuestJobState&) const;
  AdmissionResult InspectOccurrence(MpActor&, const OccurrenceId&,
                                    const QuestJobState&);
  std::optional<AdmissionBatchResult> PrepareOccurrences(
    MpActor&, const std::vector<CapturedOccurrence>&);
  std::vector<CapturedOccurrence> CaptureMovement(
    MpActor&, const std::shared_ptr<CampaignMovementPlan>&);
  AdmissionBatchResult AdmitOccurrencesWithContent(
    MpActor&, const std::vector<CapturedOccurrence>&,
    const std::vector<PexScript::Lazy>&, const MetadataOverrides&,
    const std::string&, bool fixtureAwait, bool automatic,
    std::shared_ptr<CampaignMovementPlan> movement = {});
  std::optional<Result> Retired(MpActor&, const Request&,
                                const QuestJobState&);
  std::optional<Result> Retired(MpActor&, const Request&);
  const std::vector<PexScript::Lazy>& Scripts();
  Result SubmitWithContent(MpActor&, const Request&, uint32_t, uint16_t,
                           const std::vector<PexScript::Lazy>&,
                           const MetadataOverrides&, const std::string&,
                           bool fixtureAwait, bool automatic);
  Result AdmitWithContent(MpActor&, const Request&, QuestJobState::Job,
                          const std::vector<PexScript::Lazy>&,
                          const MetadataOverrides&, const std::string&,
                          bool fixtureAwait, bool automatic,
                          const CapturedOccurrence* occurrence = nullptr);
  Result ResumeWithContent(MpActor&, const Request&, const std::string&, bool,
                           const std::vector<PexScript::Lazy>&,
                           const MetadataOverrides&, const std::string&,
                           bool fixtureAwait);
  Result AdvanceWithContent(MpActor&, const Request&,
                            const std::vector<PexScript::Lazy>&,
                            const MetadataOverrides&, const std::string&,
                            bool fixtureAwait);
  void ValidateContent(const QuestJobState::Job&, const MetadataOverrides&,
                       const std::string&) const;
  Result RunSegment(MpActor&, QuestJobState, uint64_t jobId,
                    const std::vector<PexScript::Lazy>&,
                    const MetadataOverrides&, const std::string&,
                    std::optional<QuestJobState::Completion>,
                    bool fixtureAwait, bool submit, bool consumeChild = false,
                    std::vector<uint64_t> retiredIds = {});
  WorldState& world;
  bool stopped = false;
  bool pumping = false;
  uint32_t lastPumpedOwner = 0;
  QuestJobClock clock;
  std::optional<uint64_t> lastSteadyMs;
  std::optional<QuestJobTime> storyClockOrigin;
  std::optional<FixtureContent> schedulerFixture;
  std::map<uint32_t, CampaignWork> scheduled;
  std::map<uint32_t, Barrier> barriers;
  std::vector<PexScript::Lazy> scripts;
  std::string manifest;
};
