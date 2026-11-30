const scampNativeNode = require(process.cwd() + "/scam_native.node");

export declare interface Bot {
  destroy(): void;
  send(msg: Record<string, unknown>): void;
  // Prime the epoch before sending when inspecting framed replies. Omitting
  // the epoch drains unframed custom packets and ends framed capture.
  pollCustomPackets(epoch?: string): string[];
  watchActor(idx: number): void;
  pollActorTrace(): boolean[];
  pollActorHealthTrace(): { epoch: string; health: number }[];
}

export type SendChatMessageFn = (
  formId: number,
  message: Record<string, unknown>
) => void;

export interface CampaignResumeState {
  attempt: string;
  status: "Pending" | "ProjectionReady" | "Failed";
  actor: number;
  phase: string;
  error?: string;
}

export interface CampaignResumeArea {
  id: string;
  worldOrCell: number;
  center: number[];
  radius: number;
  encounterLevel?: number;
}

export interface CampaignSceneDialoguePlan {
  sceneId: number;
  questId: number;
  lines: {
    index: number;
    phase: number;
    speakerAliasId: number;
    speakerFormId: number;
    speakerCopyId: number;
    topicId: number;
  }[];
}

export interface CampaignSceneDialoguePlanV2 extends CampaignSceneDialoguePlan {
  version: 2;
  lines: (CampaignSceneDialoguePlan["lines"][number] & {
    looks: {
      index: number;
      actorAliasId: number;
      actorFormId: number;
      actorCopyId: number;
      targetAliasId: number;
      targetFormId: number;
      targetCopyId: number;
      faceTarget: boolean;
    }[];
  })[];
}

export interface WorldBaseline {
  schemaVersion: 1;
  actor: number;
  packetEpoch: string;
  messages: Record<string, unknown>[];
}

export interface ScampServer {
  on(event: "playerDialogueActivate", handler: (user: number, actor: number, speaker: number) => void): void;
  playerDialogueChoices(actor: number, speaker: number, path: number[]): {
    info: number;
    topic: number;
    sharedResponse?: boolean;
    linkedReply?: boolean;
  }[];
  capturePlayerDialogue(actor: number, speaker: number, path: number[]): {
    topic: number;
    responseInfo?: number;
    responseCount?: number;
    continuation?: { topic: number; info: number };
    finish(): boolean;
  };
  on(event: "connect", handler: (userId: number) => void): void;
  on(event: "disconnect", handler: (userId: number) => void): void;
  on(
    event: "customPacket",
    handler: (userId: number, content: string) => void
  ): void;
  attachSaveStorage(): void;
  tick(): void;

  createActor(
    formId: number,
    pos: number[],
    angleZ: number,
    cellOrWorld: number,
    userProfileId?: number,
    initializeNewStory?: boolean
  ): number;

  destroyActor(formId: number): void;
  setUserActor(userId: number, actorFormId: number): void;
  getUserActor(userId: number): number;
  getQuestJournalStamp?(actorId: number): string;
  getUserGuid(userId: number): string;
  isConnected(userId: number): boolean;
  getActorName(actorId: number): string;
  getActorPos(actorId: number): number[];
  getActorCellOrWorld(actorId: number): number;
  setRaceMenuOpen(formId: number, open: boolean): void;
  sendCustomPacket(userId: number, jsonContent: string): void;
  setEnabled(actorId: number, enabled: boolean): void;
  getActorsByProfileId(profileId: number): number[];
  createBot(captureCustomPackets?: boolean): Bot;
  getUserByActor(formId: number): number;
  getUserIp(userId: number): string;
  kick(userId: number): void;
  setGameplayBlocked(userId: number, blocked: boolean): void;
  getGameplayBlocked(userId: number): boolean;
  beginPacketEpoch(userId: number): string;
  getPacketEpoch(userId: number): string;
  getWorldBaseline(userId: number, packetEpoch: string): WorldBaseline;
  resumeCampaignActor(userId: number, actorId: number, expectedPhase: string,
    area: CampaignResumeArea | {existingChangesOnly:true}): CampaignResumeState | null;
  setCampaignSceneFacingCapability(probe: ((owner: number) => boolean) | null): void;
  captureCampaignActorDialogue(ownerId: number, firstNpc: number, secondNpc: number):
    () => ReturnType<ScampServer["startCampaignActorDialogue"]> | {status: "clock-initialized"};
  startCampaignActorDialogue(ownerId: number, firstNpc: number, secondNpc: number, gameHours: number, expectedRevision?: number):
    | {status: "submitted"; sequence: number; storyDialogueDelivery?: {
        location: number; actor1Original: number; actor2Original: number;
        handlers: {attachment: string; implementation: string; state: string}[];
      }}
    | {status: "blocked"; blocker: {code: string; detail: string}};
  getCampaignStoryHandoff(ownerId: number):
    | {status: "saving"}
    | {status: "ready"; revision: number; handoff: null | {sequence: number; questId: number; sceneId: number; scenePlan: CampaignSceneDialoguePlan | CampaignSceneDialoguePlanV2}};
  acknowledgeCampaignStoryHandoff(ownerId: number, sequence: number): void;
  /** Original actor references for an authored AI procedure. Read-only metadata. */
  getQuestDialogueActivationPackages(questId: number): Array<{
    aliasId: number; packageIndex: number; packageId: number; templateId: number;
    actorReference: number; targetReference: number; talkFromSelfRadius: number;
    lookAtTarget: boolean; conditionCount: number; hasPackageVmad: boolean;
  }>;
  getCampaignSceneDialoguePlan(ownerId: number, questId: number, sceneId: number):
    | { scenePlan: CampaignSceneDialoguePlan; blocker: null }
    | { scenePlan: null; blocker: { code: string; detail: string } };
  getCampaignSceneDialoguePlanV2(ownerId: number, questId: number, sceneId: number):
    | { scenePlan: CampaignSceneDialoguePlanV2; blocker: null }
    | { scenePlan: null; blocker: { code: string; detail: string } };
  getCampaignResume(userId: number): CampaignResumeState | null;
  captureCampaignResumeProjection(userId: number, packetEpoch: string): {
    attempt: string; proof: string; manifest: Record<string, unknown>; baseline: WorldBaseline;
  };
  completeCampaignResume(userId: number, attempt: string, packetEpoch: string,
    proof: string, publishReady: () => void): boolean;
  detachCampaignActor(userId: number): boolean;
  getPersonalChangedInterior(owner: number, cell: number, witness?: number):
    {id: string; worldOrCell: number; witness: number; copy: number} | "pending" | null;
  hasPersonalCampaignStage(actor: number, quest: number, stage: number): boolean;
  setCampaignDoorRouter(route: (door: {
    actor: number; user: number; door: number; returnDoor: number; from: number; to: number; pos: number[];
  }, commit: (phase: string, step: "check" | "activateSource" | "cross") => void) => boolean): void;
  setCampaignVisibilityCallbacks(
    before: ((owner: number, users: number[]) => boolean) | null,
    after: ((owner: number, users: number[], synchronized: boolean) => boolean) | null,
    captureGuestPickup?: (guest: number, owner: number) => (() => boolean) | undefined
  ): void;

  executeJavaScriptOnChakra(src: string): void;
  clear(): void;
  writeLogs(logLevel: string, message: string): void;
  getPrometheusMetrics(): string;
}

export const createScampServer = (serverSettings: Record<string, unknown>) => {
  const res = new scampNativeNode.ScampServer(JSON.stringify(serverSettings));
  res._setSelf(res);
  return res;
}

export const getScampNative = () => {
  return scampNativeNode;
}
