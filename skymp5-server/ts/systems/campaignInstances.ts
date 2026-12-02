import { NativeHelgen, NativeHelgenStore } from "../campaign/nativeHelgen";
import { Settings } from "../settings";
import { System, SystemContext, Content } from "./system";
import { CampaignLobby, launchLobbyParty } from "../campaign/campaignLobby";
import { PartyInstances } from "../campaign/partyInstances";
import { partyMenuState } from "../campaign/partyMenuState";
import { loadSceneTimingIndex } from "../campaign/sceneTimingIndex";
import { playTimedScene } from "../campaign/sceneDialogueClock";
import { CampaignSceneDialogue } from "../campaign/sceneDialogue";
import { PlayerDialogue } from "../campaign/playerDialogue";
import { HelgenWagonStages } from "../campaign/helgenWagonStages";
import { HelgenWagonRehearsal, validateRehearsalSettings } from "../campaign/helgenWagonRehearsal";
import { HelgenWagonOnboarding } from "../campaign/helgenWagonOnboarding";
import { HelgenCartMotion, helgenSeatCapacity, helgenCartOriginals, helgenOpeningOriginals } from "../campaign/helgenCartMotion";
import { ProjectionFeed } from "../campaign/projectionFeed";

export class CampaignInstances implements System {
  systemName = "CampaignInstances";
  private authority: PartyInstances | undefined;
  private lobby?: CampaignLobby;
  private helgenStages?: InstanceType<typeof HelgenWagonStages>;
  private helgenCart?: InstanceType<typeof HelgenCartMotion>;
  private nativeHelgen?: InstanceType<typeof NativeHelgen>;
  private rehearsal?: InstanceType<typeof HelgenWagonRehearsal>;
  private onboarding?: InstanceType<typeof HelgenWagonOnboarding>;
  private projection: ProjectionFeed | undefined;
  private playerDialogue?: PlayerDialogue;
  private actionBudget = new Map<number, { next: number; notifyAfter: number }>();

  async initAsync(ctx: SystemContext): Promise<void> {
    const settings = await Settings.get();
    const config = settings.allSettings?.boyhouseInstances as
      { experimental?: boolean; projection?: boolean; campaignLobby?: boolean; helgenCartMotionTest?: boolean; helgenWagonSeats?: boolean; helgenWagonRehearsal?: boolean; helgenWagonOnboarding?: boolean; helgenWagonRoutePlaytest?: boolean; nativeHelgenOverflow?: boolean; nativeHelgenNamingRendezvous?: boolean; changedInteriors?: boolean; dialogueTimingFile?: string; areas?: {id?:string;worldOrCell?:number}[] } | undefined;
    if (config?.helgenWagonOnboarding === true && (config.helgenWagonRehearsal === true ||
        config.helgenWagonSeats !== true || config.campaignLobby !== true ||
        !config.areas?.some(area => area.id === "helgen" && area.worldOrCell === 0x3c)))
      throw Error("Wagon onboarding requires the campaign lobby, wagon seats and a private Helgen area.");
    if (config?.helgenWagonRehearsal === true) validateRehearsalSettings(settings.allSettings);
    if (config?.helgenWagonSeats === true && (config.experimental !== true || config.projection !== true))
      throw Error("Helgen wagon seats require experimental instances and projection");
    if (config?.campaignLobby === true && (config.experimental !== true || config.projection !== true))
      throw Error("The pre-campaign lobby requires experimental instances and projection.");
    if (config?.experimental !== true) return;
    if (config.changedInteriors === true && config.projection !== true)
      throw Error("Changed-interior routing requires campaign projection");
    const api = ctx.svr as any;
    this.authority = new PartyInstances({
      exists: (id: number) => {
        try { return api.get(id, "type") === "MpActor"; } catch { return false; }
      },
      getInstance: (id: number) => api.get(id, "worldInstance"),
      prepareInstance: (id: number, area: { id: string; worldOrCell: number; center: number[]; radius: number; encounterLevel: number; changedInterior?: boolean }) => {
        // Both ride areas span many exterior cells. Ensure adds only missing
        // private copies; the quest keeps every previously materialized alias.
        if ((config.helgenCartMotionTest === true && area.id === "helgen_cart_test") ||
            (config.helgenWagonSeats === true && area.id === "helgen")) {
          const references = area.id === "helgen" ? helgenOpeningOriginals : helgenCartOriginals;
          api.set(id, "campaignReferences", {instanceArea:area.id, references, encounterLevel:area.encounterLevel});
          return;
        }
        // A discovered area already owns its persisted copies. Only an
        // authenticated crossing may add the original reciprocal door.
        if (!area.changedInterior) api.set(id, "campaignReferences", {
          instanceArea: area.id, encounterLevel: area.encounterLevel,
          area: { worldOrCell: area.worldOrCell, center: area.center, radius: area.radius },
        });
      },
      frame: (id: number) => ctx.svr.getActorCellOrWorld(id),
      changedInterior: config.changedInteriors === true ? (owner: number, cell: number, witness?: number) =>
        witness === undefined ? ctx.svr.getPersonalChangedInterior(owner, cell) :
          ctx.svr.getPersonalChangedInterior(owner, cell, witness) : undefined,
      prepareReturnDoor: (owner: number, area: {id:string; worldOrCell:number; encounterLevel:number}, returnDoor: number) =>
        api.set(owner, "campaignReferences", {
          instanceArea: area.id, encounterLevel: area.encounterLevel, returnDoor: {id: returnDoor, cell: area.worldOrCell},
        }),
      resumeOwner: config.projection === true ? (actor: number, area: { id: string; worldOrCell: number; center: number[]; radius: number; encounterLevel: number; changedInterior?: boolean }, user: number) => {
        return ctx.svr.resumeCampaignActor(user, actor, api.get(actor, "worldInstance"), area.changedInterior ? {existingChangesOnly:true} : {
          id: area.id, worldOrCell: area.worldOrCell, center: [...area.center], radius: area.radius, encounterLevel: area.encounterLevel,
        });
      } : undefined,
      assignedElsewhere: (actor: number, requester: number) => {
        const assigned = ctx.svr.getUserByActor(actor);
        return assigned !== requester && ctx.svr.isConnected(assigned);
      },
      setInstance: (id: number, key: string) => {
        this.projection?.pauseActor(id);
        api.set(id, "worldInstance", key);
      },
      isReady: (id: number) => {
        if (!this.projection) return true;
        const user = ctx.svr.getUserByActor(id);
        return ctx.svr.isConnected(user) && !ctx.svr.getGameplayBlocked(user);
      },
      disable: (id: number) => {
        // Disabled objects are hidden, but native packet handlers still resolve
        // an assigned actor. Remove that authority before closing the socket.
        const user = ctx.svr.getUserByActor(id);
        const connected = ctx.svr.isConnected(user);
        const current = this.projection?.captureConnection(user);
        try {
          if (!connected || !ctx.svr.detachCampaignActor(user)) {
            if (connected) ctx.svr.setUserActor(user, 0);
            api.setEnabled(id, false);
          }
        }
        finally { if (connected && (!current || current())) ctx.svr.kick(user); }
      },
      isInterior: (id: number) => {
        const cell = api.lookupEspmRecordById(id)?.record;
        const fields = cell?.fields.filter((f: {type: string}) => f.type === "DATA");
        return config.projection === true && cell?.type === "CELL" && !(cell.flags & 0x20) && fields?.length === 1 &&
          (fields[0].data.length === 1 || fields[0].data.length === 2) && !!(Buffer.from(fields[0].data)[0] & 1);
      },
      isAuthoredStage: (id: number, stage: number) => {
        const quest = api.lookupEspmRecordById(id)?.record;
        return quest?.type === "QUST" && !(quest.flags & 0x20) &&
          quest.fields.some((f: {type: string; data: Uint8Array}) => f.type === "INDX" &&
            f.data.length >= 2 && Buffer.from(f.data).readUInt16LE() === stage);
      },
      hasPersonalStage: (id: number, quest: number, stage: number) => ctx.svr.hasPersonalCampaignStage(id, quest, stage),
      pause: (id: number) => this.projection!.pauseActor(id),
      isInside: (id: number, area: { worldOrCell: number; center: number[]; radius: number; automaticInterior?: unknown; changedInterior?: boolean }) => {
        if (area.automaticInterior || area.changedInterior) return ctx.svr.getActorCellOrWorld(id) === area.worldOrCell;
        const pos = ctx.svr.getActorPos(id);
        return ctx.svr.getActorCellOrWorld(id) === area.worldOrCell &&
          pos.reduce((sum: number, n: number, i: number) => sum + (n - area.center[i]) ** 2, 0) <= area.radius ** 2;
      },
    }, config.areas ?? []);
    const markNativeHelgenSave=(baseline:any)=>{
      const actor=baseline.actor;
      const receipt=api.get(actor,"private.boyhouse.nativeHelgenImport");
      if (!receipt) return false;
      const key=this.nativeHelgen?.checkpointKey(api.get(actor,"profileId"),receipt);
      const self=baseline.messages[1];
      if (!key || self?.t!==33 || !self.isMe || self.refrId!==actor || !Array.isArray(self.customPropsJsonDumps))
        throw Error("The original Helgen save key could not be restored for this character.");
      self.customPropsJsonDumps.push({propName:"nativeHelgenCheckpointKey",propValueJsonDump:JSON.stringify(key)});
      return true;
    };
    if (config.projection === true) this.projection = new ProjectionFeed({
      connected: (user: number) => ctx.svr.isConnected(user),
      actor: (user: number) => ctx.svr.getUserActor(user),
      instance: (actor: number) => api.get(actor, "worldInstance"),
      read: (actor: number) => api.get(actor, "campaignReferences"),
      beginEpoch: (user: number) => ctx.svr.beginPacketEpoch(user),
      epoch: (user: number) => ctx.svr.getPacketEpoch(user),
      baseline: (user: number, epoch: string) => {
        const baseline = ctx.svr.getWorldBaseline(user, epoch);
        if (!markNativeHelgenSave(baseline)) this.onboarding?.markGateCast(baseline);
        return baseline;
      },
      resume: (user: number) => ctx.svr.getCampaignResume(user),
      captureResume: (user: number, epoch: string) => {
        const capture=ctx.svr.captureCampaignResumeProjection(user,epoch);
        if (capture) markNativeHelgenSave(capture.baseline);
        return capture;
      },
      completeResume: (user: number, attempt: string, epoch: string, proof: string, publishReady: () => void) => {
        const resume = ctx.svr.getCampaignResume(user);
        if (!resume || resume.attempt !== attempt) return false;
        const accepted = ctx.svr.completeCampaignResume(user, attempt, epoch, proof, publishReady);
        if (accepted) this.authority!.confirmPersonalResume(resume.actor, resume.phase);
        return accepted;
      },
      blocked: (user: number) => ctx.svr.getGameplayBlocked(user),
      block: (user: number, blocked: boolean) => ctx.svr.setGameplayBlocked(user, blocked),
      send: (user: number, packet: unknown) => ctx.svr.sendCustomPacket(user, JSON.stringify(packet)),
      close: (user: number, error: unknown) => {
        console.error("Campaign projection failed", user, error);
        const actor = ctx.svr.getUserActor(user);
        if (actor) {
          this.authority?.quarantine(actor);
          this.authority?.reconcile();
        } else ctx.svr.kick(user);
      },
    });
    if (this.projection) {
      const projection = this.projection;
      if (config.helgenCartMotionTest === true || config.helgenWagonSeats === true) {
        const carts = this.helgenCart = new HelgenCartMotion(projection, this.authority, {
          user: (actor: number) => ctx.svr.getUserByActor(actor),
          position: (copy: number) => api.get(copy, "pos"),
          onboarding: (owner: number) => this.onboarding?.groups.get(owner),
          parked: (owner: number) => this.rehearsal?.isArmed(owner),
          move: (owner: number, rows: unknown[]) => api.moveHelgenProcession(owner,rows),
          extraWagons: (owner: number) => (this.rehearsal ?? this.onboarding)?.overflow.ids(owner),
          currentExtraWagons: (owner: number,ids:number[]) => (this.rehearsal ?? this.onboarding)?.overflow.current(owner,ids),
          area: (owner: number) => {
            if (this.rehearsal && !this.rehearsal.isArmed(owner)) return null;
            const instance = api.get(owner,"worldInstance");
            if (config.helgenWagonSeats === true && instance === `campaign:${owner}:helgen`) return "helgen";
            if (config.helgenCartMotionTest === true && instance === `campaign:${owner}:helgen_cart_test`) return "helgen_cart_test";
            return null;
          },
          location: (copy: number) => api.get(copy,"locationalData"),
          setLocation: (copy: number, location: unknown) => api.set(copy,"locationalData",location),
          markerLocation: (original: number) => {
            const lookup = api.lookupEspmRecordById(original), record = lookup?.record;
            // The disposable fixture uses the unmodified Skyrim markers verified
            // by helgen_wagon.py. Never infer a worldspace from an override.
            if (lookup?.fileIndex !== 0 || record?.type !== "REFR" || (record.flags & 0x20)) return;
            const fields = record.fields.filter((field: {type:string}) => field.type === "DATA");
            if (fields.length !== 1 || fields[0].data.length !== 24) return;
            const data = Buffer.from(fields[0].data);
            return {cellOrWorldDesc:"3c:Skyrim.esm", pos:[0,4,8].map(i => data.readFloatLE(i)),
              rot:[12,16,20].map(i => data.readFloatLE(i)*180/Math.PI)};
          },
          activeStage: (owner: number) => {
            const quest = api.get(owner,"questJournal")?.quests?.["3372b:Skyrim.esm"];
            return quest?.running && !quest.completed && Array.isArray(quest.stages) && quest.stages.includes(12) &&
              Number.isInteger(quest.stage) ? quest.stage : null;
          },
          hasHalted: (owner: number) => ctx.svr.hasPersonalCampaignStage(owner,0x3372b,40),
          hasArrived: (owner: number) => ctx.svr.hasPersonalCampaignStage(owner,0x3372b,50),
          enabledPrivateReference: (copy: number, owner: number, identity: string,
            ref: {original:number; baseId:number; kind:string; disabled?:boolean; homeCell?:string}, instance: string) => {
            const binding = api.get(copy, "private.indexed.boyhouse.campaignReference");
            const world = api.get(copy,"worldOrCellDesc");
            return binding?.identity === identity && binding.owner === api.getDescFromId(owner) &&
              binding.original === api.getDescFromId(ref.original) && Boolean(api.get(copy, "isDisabled")) === (ref.disabled === true) &&
              api.get(copy, "worldInstance") === instance &&
              api.get(copy, "baseDesc") === api.getDescFromId(ref.baseId) &&
              (world === "3c:Skyrim.esm" || (ref.disabled === true && !!ref.homeCell && world === ref.homeCell)) &&
              (ref.kind !== "actor" || ref.disabled === true || !api.get(copy,"isDead"));
          },
          send: (user: number, packet: unknown) => ctx.svr.sendCustomPacket(user, JSON.stringify(packet)),
        });
        if (config.helgenWagonSeats === true)
          this.helgenStages = new HelgenWagonStages(this.authority, carts,
            (owner: number) => api.get(owner,"questJournal"), undefined,
            (owner: number) => this.rehearsal?.isSoloBoarding(owner) === true);
        api.beginHelgenCartMotion = (owner: number) => carts.begin(owner);
        if (config.helgenWagonRehearsal === true)
          this.rehearsal = new HelgenWagonRehearsal(api, this.authority, carts);
        if (config.helgenWagonOnboarding === true)
          this.onboarding = new HelgenWagonOnboarding(api, this.authority, carts, undefined, settings.startPoints);
      }
      if (config.campaignLobby === true) {
        const authority = this.authority;
        if (config.helgenWagonOnboarding===true && config.helgenWagonRoutePlaytest!==true) {
          const imported=(profile:number) => {
            const actor=api.getActorsByProfileId(profile)[0];
            return actor && api.get(actor,"private.boyhouse.nativeHelgenImport");
          };
          this.nativeHelgen=new NativeHelgen({
            overflow:config.nativeHelgenOverflow===true,
            namingRendezvous:config.nativeHelgenNamingRendezvous===true,
            supportsAliasEncounters:(user:number)=>projection.supportsNativeHelgenAliasEncounters(user),
            supportsNamingHeartbeat:(user:number)=>projection.supportsNativeHelgenNamingHeartbeat(user),
            supportsNamingRendezvous:(user:number)=>projection.supportsNativeHelgenNamingRendezvous(user),
            supportsOverflow:(user:number)=>projection.supportsNativeHelgenOverflow(user),
            actor:(user:number)=>api.getUserActor(user), connected:(user:number)=>api.isConnected(user),
            capture:(user:number)=>projection.captureConnection(user),
            hasHello:(user:number)=>projection.hasHello(user), supports:(user:number)=>projection.supportsNativeHelgen(user), imported,
            send:(user:number,data:unknown)=>api.sendCustomPacket(user,JSON.stringify(data)),
            reject:(user:number,message:string)=>{ console.warn(message); api.kick(user); },
            recordType:(id:number)=>Number.isInteger(id)&&id>0&&id<=0x04ffffff && api.lookupEspmRecordById(id)?.record?.type,
            adopt:(socket:{user:number;profile:number;spawn:()=>number;run:string},row:any,partyProfiles:number[])=>{
              try {
                // A character may have been changed while its native opening
                // was paused. Preserve it and leave the accepted escape retryable.
                if (imported(socket.profile)!==socket.run && !this.onboarding!.eligibleNative(socket.profile))
                  throw Error("Native Helgen import requires an unfinished player character with its original inventory.");
                const actor=socket.spawn();
                api.importNativeHelgenCharacter(socket.user,socket.profile,socket.run,row.character,row.exit);
                const present=partyProfiles.map(p=>api.getActorsByProfileId(p)[0]).filter(a=>{
                  if (!a) return false;
                  const u=api.getUserByActor(a);
                  return api.isConnected(u) && api.getUserActor(u)===a;
                });
                const leader=api.getActorsByProfileId(partyProfiles[0])[0];
                if (leader && present.includes(leader) && present.includes(actor)) {
                  for (const peer of present.filter(id=>id!==leader)) {
                    const leaderParty=authority.snapshot(leader).leader;
                    if ((leaderParty===null || leaderParty===leader) && authority.snapshot(peer).leader===null) {
                      authority.invite(leader,peer);
                      authority.accept(peer,leader);
                    }
                  }
                }
                projection.holdLobby(socket.user,false);
                return actor;
              } catch (error) {
                // Spawn may fail after assignment. Release only this user's
                // current actor so the immutable accepted escape can retry.
                const attached=api.getUserActor(socket.user);
                if (attached && !api.detachCampaignActor(socket.user)) {
                  api.setUserActor(socket.user,0);
                  api.setEnabled(attached,false);
                }
                throw error;
              }
            },
          }, new NativeHelgenStore((settings.allSettings?.databaseName ?? "world")+".native-helgen"));
        }
        ctx.campaignLobby = this.lobby = new CampaignLobby({
          connected: (user: number) => ctx.svr.isConnected(user),
          hold: (user: number, waiting: boolean) => projection.holdLobby(user, waiting),
          send: (user: number, packet: unknown) => ctx.svr.sendCustomPacket(user, JSON.stringify(packet)),
          deliveryFailed: (user: number, error: Error) => {
            console.error("Lobby packet delivery failed", user, error);
            if (ctx.svr.isConnected(user)) ctx.svr.kick(user);
          },
          nativeHelgen:!!this.nativeHelgen,
          resumeNative:(member:any)=>this.nativeHelgen?.attach(member)===true,
          wagonRehearsal: !!this.rehearsal,
          onboards: this.onboarding ? (profile: number) => this.onboarding!.pending(profile) : undefined,
          openingCapacity: config.helgenWagonSeats === true ? helgenSeatCapacity : undefined,
          openingAvailable: () => typeof ctx.startCampaignOpening === "function",
          launch: (group: {user:number; profile:number; name:string; spawn:() => number}[], opening: boolean) => {
            const native=this.nativeHelgen ? group.filter(m=>this.onboarding!.eligibleNative(m.profile)) : [];
            if (native.length) {
              if (native.some(m=>!projection.supportsNativeHelgen(m.user)))
                throw Error("Each new player needs the current original Helgen client.");
              const others=group.filter(m=>!native.includes(m));
              if (others.some(m=>this.onboarding?.pending(m.profile)))
                throw Error("Finish the interrupted wagon arrival before joining a new native Helgen party.");
              const enroll=()=>this.nativeHelgen!.begin(native,group.map(m=>m.profile));
              if (others.length) launchLobbyParty(others,authority,ctx.svr,enroll);
              else enroll();
              return new Set(native.map(m=>m.user));
            }
            const newcomers = !opening && this.onboarding
              ? group.map(m => this.onboarding!.pending(m.profile)) : [];
            const riders = group.filter((m,i) => newcomers[i]);
            if (riders.some(m => !projection.supportsHelgenProcession(m.user)))
              throw Error("Each new rider needs the current Boyhouse wagon client.");
            if (this.rehearsal) this.rehearsal.validateSize(group.length);
            if (this.rehearsal && group.length > helgenSeatCapacity &&
                group.some(member => !projection.supportsHelgenConvoy(member.user)))
              throw Error("All riders in a party of five or more need the updated wagon convoy client.");
            const handoff = this.rehearsal ? (owner: number, actors: number[]) => this.rehearsal!.launch(owner,actors) :
              opening ? ctx.startCampaignOpening : riders.length ? (_: number, actors: number[]) =>
                this.onboarding!.launch(actors.filter((actor,i) => newcomers[i])) : undefined;
            launchLobbyParty(group, authority, ctx.svr, handoff);
          },
        });
      }
      if (this.authority.automaticCells.size || config.changedInteriors === true) {
        ctx.svr.setCampaignDoorRouter((door, commit) => {
          const current = projection.captureConnection(door.user);
          if (!current() || ctx.svr.getUserActor(door.user) !== door.actor)
            throw Error("Campaign door actor is not assigned");
          const routed = this.authority!.crossDoor(door.actor, door.from, door.to, door.pos, (phase: string, step: "check" | "activateSource" | "cross") => {
            if (!current() || ctx.svr.getUserActor(door.user) !== door.actor)
              throw Error("Campaign door connection was replaced");
            commit(phase, step);
          }, door.returnDoor);
          if (routed) this.sendState(door.actor, ctx);
          return routed;
        });
      }
      const playerDialogue = this.playerDialogue = new PlayerDialogue(projection, this.authority, {
        user: (actor: number) => ctx.svr.getUserByActor(actor),
        sameCell: (actor: number, speaker: number) => api.getActorCellOrWorld(actor) === api.getActorCellOrWorld(speaker),
        choices: (actor: number, speaker: number, path: number[]) => ctx.svr.playerDialogueChoices(actor, speaker, path),
        capture: (actor: number, speaker: number, path: number[]) => ctx.svr.capturePlayerDialogue(actor, speaker, path),
        send: (user: number, packet: unknown) => ctx.svr.sendCustomPacket(user, JSON.stringify(packet)),
      });
      ctx.svr.on("playerDialogueActivate", (user, actor, speaker) => {
        try { playerDialogue.activate(user, actor, speaker); }
        catch (error) { console.debug("Player dialogue activation declined", error); }
      });
      const dialogue = new CampaignSceneDialogue(projection, this.authority, {
        user: (actor: number) => ctx.svr.getUserByActor(actor),
        plan: (owner: number, quest: number, scene: number) => ctx.svr.getCampaignSceneDialoguePlan(owner, quest, scene),
        planPhases: (owner: number, quest: number, scene: number) => api.getCampaignSceneDialoguePlanV2(owner, quest, scene),
        position: (actor: number) => api.getActorPos(actor),
        yaw: (actor: number) => api.get(actor, "angle")[2],
        inSameSceneCell: (viewer: number, participants: Set<number>) => {
          const frame = api.getActorCellOrWorld(viewer);
          const type = api.lookupEspmRecordById(frame)?.record?.type;
          if (type !== "CELL" && type !== "WRLD") return false;
          const pos = api.getActorPos(viewer);
          for (const actor of participants) {
            if (api.getActorCellOrWorld(actor) !== frame) return false;
            if (type === "WRLD") {
              const other = api.getActorPos(actor);
              if (Math.floor(pos[0] / 4096) !== Math.floor(other[0] / 4096) ||
                  Math.floor(pos[1] / 4096) !== Math.floor(other[1] / 4096)) return false;
            }
          }
          return true;
        },
      });
      api.beginCampaignSceneDialogue = (owner: number, quest: number, scene: number) =>
        dialogue.begin(owner, quest, scene);
      // Trusted drivers control the clock and must cancel after the last slot.
      api.beginCampaignScenePhases = (owner: number, quest: number, scene: number) =>
        dialogue.begin(owner, quest, scene, true, 2);
      if (config.dialogueTimingFile !== undefined) {
        const timings = await loadSceneTimingIndex(config.dialogueTimingFile, settings.allSettings,
          api.getEspmLoadOrder());
        ctx.svr.setCampaignSceneFacingCapability((owner: number) => {
          const release = dialogue.view(owner, owner)?.release;
          return release?.scenePhaseVersion === 2 && release.sceneFacingVersion === 1;
        });
        api.playCampaignSceneDialogue = (owner: number, quest: number, scene: number) =>
          playTimedScene(dialogue.begin(owner, quest, scene, true), timings,
            (topic: number) => api.getDescFromId(topic));
        api.playCampaignScenePhases = (owner: number, quest: number, scene: number) =>
          playTimedScene(dialogue.begin(owner, quest, scene, true, 2), timings,
            (id: number) => api.getDescFromId(id));
        // A trusted driver may present a durably admitted scene. Cancellation,
        // a failed clock or a process restart leaves it available for retry.
        api.playCampaignStoryHandoff = (owner: number, sequence: number) => {
          const result = ctx.svr.getCampaignStoryHandoff(owner);
          if (result.status !== "ready" || !result.handoff || result.handoff.sequence !== sequence)
            throw Error("Campaign story handoff is not ready or has changed");
          const {questId, sceneId, scenePlan} = result.handoff;
          const version = "version" in scenePlan ? scenePlan.version : 1;
          if (version !== 1 && version !== 2) throw Error("Unsupported story scene version");
          const playback = playTimedScene(dialogue.begin(owner, questId, sceneId, true, version),
            timings, (id: number) => api.getDescFromId(id));
          return {
            cancel: playback.cancel,
            finished: playback.finished.then((outcome: string) => {
              if (outcome === "completed")
                ctx.svr.acknowledgeCampaignStoryHandoff(owner, sequence);
              return outcome;
            }),
          };
        };
      }
      ctx.svr.setCampaignVisibilityCallbacks(
        (_owner, users) => projection.prepareVisibility(users),
        (_owner, users, synchronized) => projection.completeVisibility(users, synchronized),
        (guest, owner) => this.authority?.captureGuestPickup(guest, owner)
      );
    }
    // Spawn emits this before enabling or subscribing a saved character.
    ctx.gm.on("beforeSpawn", (actor: number, request?: { userId: number; handled: boolean }) => {
      const current = request && this.projection?.captureConnection(request.userId);
      try {
        if (request) this.rehearsal?.beforeSpawn(actor,request.userId);
        if (request) this.onboarding?.beforeSpawn(actor,request.userId);
        this.authority?.recover(actor, request, current);
      }
      catch (error) {
        // Resume validation can fail before native actor assignment. Close the
        // requesting connection even when quarantine cannot find it by actor.
        if (request && ctx.svr.isConnected(request.userId) && (!current || current())) ctx.svr.kick(request.userId);
        throw error;
      }
    });
  }

  connect(userId: number): void { this.projection?.connect(userId); }

  async updateAsync(ctx: SystemContext): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 250));
    for (const actor of this.authority?.reconcile() ?? []) this.sendState(actor, ctx);
    this.projection?.poll();
    this.lobby?.poll();
    this.nativeHelgen?.poll();
    this.helgenCart?.poll();
    this.helgenStages?.poll();
    this.rehearsal?.poll();
    this.onboarding?.poll();
    this.playerDialogue?.poll();
  }

  private sendState(actor: number, ctx: SystemContext, departed?: number): void {
    const user = ctx.svr.getUserByActor(actor);
    if (ctx.svr.isConnected(user)) ctx.svr.sendCustomPacket(user, JSON.stringify({
      customPacketType: "boyhouse.instance", state: this.authority?.snapshot(actor), party: this.partyMenu(actor, ctx, departed),
    }));
  }

  // Names for the in-game party menu. Console clients ignore this field.
  // A disconnecting character is still listed online while its user detaches.
  private partyMenu(actor: number, ctx: SystemContext, departed?: number): unknown {
    if (!this.authority) return undefined;
    try {
      const online = ((ctx.svr as any).get(0, "onlinePlayers") as number[]).filter(id => id !== departed);
      return partyMenuState(this.authority, actor, online, (id: number) => ctx.svr.getActorName(id));
    } catch (error) {
      console.error("Unable to describe the party menu", actor, error);
      return undefined;
    }
  }

  customPacket(userId: number, type: string, content: Content, ctx: SystemContext): void {
    if (type === "boyhouse.nativeHelgen") { this.nativeHelgen?.packet(userId,content); return; }
    if (type === "boyhouse.helgenCart") { this.helgenCart?.packet(userId, content); return; }
    if (type === "boyhouse.lobby") { this.lobby?.command(userId, content); return; }
    if (type === "boyhouse.playerDialogue") {
      try { this.playerDialogue?.packet(userId, content); }
      catch (error) { console.debug("Player dialogue turn declined", error); }
      return;
    }
    if (type === "boyhouse.projection") { this.projection?.packet(userId, content); if (content.action==="hello") this.nativeHelgen?.hello(userId); return; }
    if (type !== "boyhouse.instance" || !this.authority) return;
    const actor = ctx.svr.getUserActor(userId);
    if (!actor) return;
    const reply = (body: Record<string, unknown>) => {
      if (ctx.svr.isConnected(userId)) ctx.svr.sendCustomPacket(userId,
        JSON.stringify({ customPacketType: "boyhouse.instance", ...body }));
    };
    // A private-area acknowledgement can be followed immediately by an
    // invitation. Allow two consecutive actions and refill one every 200 ms.
    const now = performance.now();
    const budget = this.actionBudget.get(userId) ?? { next: now, notifyAfter: 0 };
    if (budget.next - now > 200) {
      if (now >= budget.notifyAfter) {
        budget.notifyAfter = now + 200;
        reply({ ok: false, error: "Party actions are arriving too quickly",
          retryAfterMs: Math.ceil(budget.next - now - 200) });
      }
      return;
    }
    budget.next = Math.max(now, budget.next) + 200;
    this.actionBudget.set(userId, budget);
    const previousMembers = this.authority.snapshot(actor).members;
    let succeeded = false;
    try {
      switch (content.action) {
        case "invite": this.authority.invite(actor, content.target); break;
        case "accept": this.authority.accept(actor, content.leader); break;
        case "leave": this.authority.leave(actor); break;
        case "kick": this.authority.kick(actor, content.target); break;
        case "enter": this.authority.enter(actor, content.owner ?? actor, content.area); break;
        case "exit": this.authority.exit(actor); break;
        case "status": break;
        default: throw new Error("Unknown instance action");
      }
      succeeded = true;
      reply({ ok: true, state: this.authority.snapshot(actor), party: this.partyMenu(actor, ctx) });
    } catch (error) {
      // After quarantine, the original socket can no longer receive a framed action reply.
      if (content.action === "enter" && ctx.svr.getUserActor(userId) !== actor)
        console.error("Campaign phase entry detached the character", { userId, actor }, error);
      reply({ ok: false, error: error instanceof Error ? error.message : "Instance action failed",
        ...(ctx.svr.getUserActor(userId) === actor ? { party: this.partyMenu(actor, ctx) } : {}) });
    }
    // Failure after native admission can revoke this character's visitors too.
    // Notify both previous and current party members after either outcome.
    const recipients = new Set<number>([...previousMembers, ...this.authority.snapshot(actor).members]);
    if (succeeded && (content.action === "invite" || content.action === "kick")) recipients.add(content.target);
    for (const recipient of recipients) if (recipient !== actor) this.sendState(recipient, ctx);
  }

  disconnect(userId: number, ctx: SystemContext): void {
    this.nativeHelgen?.disconnect(userId);
    this.lobby?.disconnect(userId);
    this.playerDialogue?.disconnect(userId);
    this.projection?.disconnect(userId);
    this.actionBudget.delete(userId);
    const actor = ctx.svr.getUserActor(userId);
    if (actor && this.authority) {
      try { this.rehearsal?.disconnect(actor); }
      catch (error) { console.error("Unable to close the disconnected wagon rehearsal",actor,error); }
      try { this.onboarding?.disconnect(actor); }
      catch (error) { console.error("Wagon arrival disconnect recovery pending",actor,error); }
      const members = this.authority.snapshot(actor).members;
      this.authority.leave(actor);
      for (const member of members) if (member !== actor) this.sendState(member, ctx, actor);
    }
  }
}
