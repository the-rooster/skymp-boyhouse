import { ProjectionEngine, ProjectionProgress } from '../../campaign/worldProjectionCoordinator';
import { ProjectedReference, WorldBaseline, WorldProjection } from '../../campaign/worldProjection';
import type { FormModel } from '../../view/model';
import { MotionType } from 'skyrimPlatform';
import type { Actor, ObjectReference } from 'skyrimPlatform';
import { prepareProcession } from '../../campaign/helgenProcession';
import { HelgenSeats } from '../../campaign/helgenSeats';
import { HelgenGateCast } from '../../campaign/helgenGateCast';
import { allowPrisonerCartIdles } from '../../sync/animation';
import { validCartRoster, validProcession } from '../../campaign/helgenCartRenderer';
import type { CartControl, CartPose, CartSeat, CartVersion, Procession, ProcessionControl, SeatControl } from '../../campaign/helgenCartRenderer';
import { ordinarySceneYaw } from '../../campaign/ownedReferenceLifetime';
import type { OwnedReference } from '../../campaign/ownedReferenceLifetime';
import type { SceneDialogueCue, ScenePhaseCue } from './campaignProjectionService';
import { WorldView } from '../../view/worldView';
import { logError } from '../../logging';
import { ClientListener, CombinedController, Sp } from './clientListener';
import { NativeReferenceOperationService } from './nativeReferenceOperationService';
import { OwnedReferenceService } from './ownedReferenceService';
import { ReferenceSuppressionService } from './referenceSuppressionService';
import { WorldCleanerService } from './worldCleanerService';
import { RemoteServer } from './remoteServer';
import { PlayerSpawnService } from './playerSpawnService';
import { PlayerLoadoutService } from './playerLoadoutService';
import { NetworkingService } from './networkingService';
import { ActorFactionsService } from './actorFactionsService';

interface ControlLease { version: 1; enabled?: boolean[]; }

// Engine adapter for experimental projection connections. Network callbacks
// only retire/reset models or dispatch baselines; native work runs on update.
export class NativeWorldProjectionService extends ClientListener implements ProjectionEngine {
    // Private models may be force-persistent in an ESS even after their visible
    // references retire. A genuine engine load is the only clean boundary.
    private projectedSinceLoad = false;
    get cleanSurvivorWorld(): boolean {
        if (!this.target || this.target.instance || this.target.actor !== this.target.campaignOwner ||
            this.references.length || this.blocked || this.loading || !this.installed) return false;
        const model = this.controller.lookupListener(RemoteServer).getWorldModel();
        return !this.projectedSinceLoad && !this.owned.state.spawnedInWorld && !this.owned.state.references.size &&
            !this.suppression.state.entries.size && !this.operations.isBusy() && !this.seats.occupied &&
            !model.forms.some((form, index) => form && index !== model.playerCharacterFormIdx);
    }

    get supportsNativeHelgen(): boolean {
        return typeof this.sp.nativeHelgenMainMenu === 'function' && typeof this.sp.nativeHelgenCheckpoint === 'function';
    }

    get supportsNativeHelgenAliasEncounters(): boolean {
        return this.supportsNativeHelgen && typeof this.sp.resolveNativeHelgenEnemy === 'function';
    }

    get supportsNativeHelgenRendezvous(): boolean {
        return this.supportsNativeHelgen && typeof this.sp.setNativeHelgenNamingPause === 'function';
    }

    get supportsNativeHelgenOverflow(): boolean {
        return this.supportsNativeHelgen && typeof this.sp.updateNativeHelgenVisuals === 'function' &&
            this.sp.settings['skymp5-client']['campaign-native-helgen-overflow'] === true;
    }

    get supportsHelgenCart(): boolean {
        const settings = this.sp.settings['skymp5-client'];
        return settings['campaign-helgen-cart-test'] === true || settings['campaign-helgen-wagon-seats'] === true;
    }

    get supportsHelgenProcession():boolean {
        return typeof this.sp.setCarriageIgnoreCombat === 'function' && typeof this.sp.getCarriageRestrained === 'function';
    }

    get supportsSharedDialogue(): boolean {
        return typeof this.sp.getSharedPlayerDialogueResponse === 'function';
    }

    get supportsSceneFacing(): boolean {
        return this.sp.settings['skymp5-client']['campaign-scene-body-facing'] === true &&
            typeof this.sp.setSceneActorYaw === 'function';
    }

    private target?: WorldProjection;
    private copies = new Map<number, ProjectedReference>();
    private sceneActors?: Map<number, OwnedReference>;
    private nextSceneCheck = 0;
    private pendingSceneRestore = new Set<OwnedReference>();
    private packetEpoch = '';
    private references: ProjectedReference[] = [];
    private spawnGeneration = 0;
    private acquired = 0;
    private installed = false;
    private restoreIds: number[] = [];
    private blocked = false;
    private loading = false;
    private error?: string;
    private controls: ControlLease;
    private seats: HelgenSeats;
    private gateCast: HelgenGateCast;
    private retiringCast = new Set<OwnedReference>();
    private releaseDraftTeam?: () => void;

    constructor(private sp: Sp, private controller: CombinedController) {
        super();
        this.seats = new HelgenSeats(sp, allowPrisonerCartIdles);
        this.gateCast = new HelgenGateCast(sp, () => this.suppression,
            id => this.controller.lookupListener(RemoteServer).managesOriginalReference(id));
        const key = 'boyhouseProjectionControls';
        const stored = sp.storage[key] as ControlLease | undefined;
        this.controls = stored?.version === 1 ? stored : { version: 1 };
        sp.storage[key] = this.controls;
        controller.emitter.on('createActorMessage', ({message}) => {
            if (!message.isMe && (message.refrId === undefined || message.refrId >= 0xff000000))
                this.projectedSinceLoad = true;
        });
        controller.on('preLoadGame', () => { this.loading = true; this.seats.preLoad(); });
        controller.on('postLoadGame', (event?: { success: boolean }) => {
            if (event?.success === false) { this.loading = false; this.seats.postLoad(false); }
        });
        controller.emitter.on('gameLoad', () => { this.loading = false; this.projectedSinceLoad = false; this.seats.postLoad(true); });
        controller.on('update', () => this.update());
    }

    private get view() { return this.controller.lookupListener(WorldView); }
    private get suppression() { return this.controller.lookupListener(ReferenceSuppressionService).references; }
    private get owned() { return this.controller.lookupListener(OwnedReferenceService).references; }
    private get operations() { return this.controller.lookupListener(NativeReferenceOperationService).operations; }
    private get loadout() { return this.controller.lookupListener(PlayerLoadoutService); }
    private get factions() { return this.controller.lookupListener(ActorFactionsService); }

    cancel(): void {
        // This runs in a network callback. All of these private forms are
        // retired below; their native disposal runs on the next engine update.
        this.seats.cancel();
        this.sceneActors?.forEach(ref => { delete ref.sceneLook; });
        this.sceneActors = undefined;
        this.pendingSceneRestore.clear();
        this.copies.clear();
        this.blocked = true; this.target = undefined; this.packetEpoch = ''; this.references = []; this.acquired = 0; this.installed = false;
        this.error = undefined;
        this.view.setFormViewUpdateAllowed(false);
        this.controller.lookupListener(RemoteServer).resetWorldModel();
        this.owned.state.references.forEach(ref => {
            if (ref.processionPeace) this.retiringCast.add(ref);
        });
        this.owned.retireAll();
        this.controller.lookupListener(WorldCleanerService).setProjectionMode(true);
        this.restoreIds = Array.from(this.suppression.state.entries.keys());
        this.suppression.releaseOwner('campaignProjection');
    }

    drained(): ProjectionProgress {
        const ownedError = Array.from(this.owned.state.references.values()).find(reference => reference.error)?.error;
        const nativeError = this.operations.state.errors[0]?.error;
        const suppressionError = this.restoreIds.map(id => this.suppression.error(id)).find(Boolean);
        const factions = this.factions.drained;
        const error = this.error || ownedError || nativeError || suppressionError || factions.error;
        if (error) return {ready:false,error};
        if (this.seats.occupied) return {ready:false,waiting:'releasing the previous wagon seat'};
        if (this.owned.hasRetiringReferences()) return {ready:false,waiting:'removing previous world objects'};
        if (this.operations.isBusy()) return {ready:false,waiting:'finishing previous engine operations'};
        if (!this.suppression.isSettled(this.restoreIds)) return {ready:false,waiting:'restoring world references'};
        return factions.ready ? {ready:true} : {ready:false,waiting:'restoring actor factions'};
    }

    apply(projection: WorldProjection, baseline: WorldBaseline): void {
        if (!this.drained().ready || this.target) throw Error('Old engine work has not drained');
        const copies = new Map(projection.references.map(reference => [reference.copy, reference]));
        const originals = new Set(projection.references.map(reference => reference.original));
        const references = [...projection.references];
        for (const message of baseline.messages) {
            if (message.t !== 33 || message.isMe) continue;
            const mapping = copies.get(message.refrId);
            if (mapping && (mapping.disabled || mapping.deleted || message.baseId !== mapping.baseId))
                throw Error('Baseline copy conflicts with its projection manifest');
            if (originals.has(message.refrId) || originals.has(message.refrId - 0x100000000))
                throw Error('Baseline contains an original replaced by a campaign copy');
            // The server represents ordinary authored NPCs as 64-bit virtual
            // IDs too. Suppress those originals to prevent a duplicate beside
            // their replicated FormView, even outside a personal instance.
            if (message.refrId > 0x100000000) references.push({
                original: message.refrId - 0x100000000, copy: message.refrId, baseId: message.baseId,
                kind: 'actor', disabled: false, deleted: false,
            });
        }
        if (projection.instance || references.length) this.projectedSinceLoad = true;
        this.copies = copies;
        this.packetEpoch = baseline.packetEpoch;
        this.target = projection; this.acquired = 0; this.installed = false;
        this.gateCast.select(projection,baseline);
        this.references = references;
        if (!this.controller.lookupListener(NetworkingService).applyCampaignBaseline(baseline))
            throw Error('The baseline lost its selected network epoch');
        const spawn = this.controller.lookupListener(PlayerSpawnService).status;
        if (!spawn) throw Error('Baseline did not request a player spawn');
        this.spawnGeneration = spawn.generation;
    }

    observe(): ProjectionProgress {
        const error = this.error || this.operations.state.errors[0]?.error;
        if (error) return { ready: false, error };
        const target = this.target;
        if (!target || this.loading) return {ready:false,waiting:'loading the Skyrim world'};
        const player = this.controller.lookupListener(PlayerSpawnService);
        const loadout = this.loadout.projectionReadiness;
        const factions = this.factions.readiness;
        if (player.status?.phase === 'failed') return { ready: false, error: player.status.error || 'Player spawn failed' };
        // These services can close the connection on the next network tick.
        // Surface their actual failure even while placement and factions are settling.
        if (factions.error) return {ready:false,error:'Actor factions: '+factions.error};
        if (loadout.error) return {ready:false,error:'Player inventory: '+loadout.error};
        if (!player.isReady(this.spawnGeneration)) return {ready:false,waiting:'spawning the player ('+(player.status?.phase ?? 'no spawn')+')'};
        if (!this.installed) return {ready:false,waiting:'installing world references'};
        if (!loadout.ready) return {...loadout,waiting:'applying the player inventory'};
        if (!factions.ready) return {...factions,waiting:'applying actor factions'};
        const originals = this.controller.lookupListener(RemoteServer).getOriginalApplicationProgress();
        if (!originals.ready) return {...originals,waiting:'applying original world objects'};
        const actorValues = this.controller.lookupListener(RemoteServer).getActorValueApplicationProgress();
        if (!actorValues.ready) return {...actorValues,waiting:'applying actor values'};
        const ids = this.references.map(reference => reference.original);
        const suppressionError = ids.map(id => this.suppression.error(id)).find(Boolean);
        if (suppressionError) return { ready: false, error: suppressionError };
        const gate = this.gateCast.progress;
        if (gate.error) return {ready:false,error:gate.error};
        if (!gate.ready || !this.suppression.isSettled(ids) || this.operations.isBusy() || this.owned.hasRetiringReferences())
            return {ready:false,waiting:'finishing world object changes'};
        const views = this.view.getSpawnReadiness(this.controller.lookupListener(RemoteServer).getWorldModel());
        return views.ready ? {ready:true} : {ready:false,error:views.failed[0]?.error,
            waiting:views.pending?.length ? 'loading world object 0x'+views.pending[0].toString(16) : 'waiting for the world view'};
    }

    release(): void {
        if (!this.observe().ready) throw Error('Projection is no longer ready for gameplay');
        this.blocked = false;
        this.reconcileControls();
    }

    acquireHelgenCarts(owner: number, copies: number[], epoch: string, plan: CartSeat[], version: CartVersion = 2, procession?:Procession):
        {host: boolean; controls: CartControl[]; seats: SeatControl; procession?:ProcessionControl} | 'pending' | undefined {
        const target = this.target;
        const settings = this.sp.settings['skymp5-client'];
        const area = target?.instance;
        const allowed = (area === 'campaign:'+owner+':helgen_cart_test' && settings['campaign-helgen-cart-test'] === true) ||
            (area === 'campaign:'+owner+':helgen' && settings['campaign-helgen-wagon-seats'] === true);
        if (!allowed || this.blocked || this.loading || !this.installed ||
            !target?.identity || target.campaignOwner !== owner ||
            epoch !== this.packetEpoch || (version >= 3 && area !== 'campaign:'+owner+':helgen') ||
            !validCartRoster(plan,owner,copies,version) || (version === 4 && (!procession || !validProcession(procession,plan,copies)))) return;
        const model = this.controller.lookupListener(RemoteServer).getWorldModel();
        if (!Array.isArray(plan) || !plan.some(s => s.actor === target.actor) ||
            plan.some(s => this.copies.has(s.actor))) return;
        const originals = [0xb9df3,0xbb970];
        if (copies.some((copy,i) => {
            const ref = this.copies.get(copy);
            if (i >= originals.length) return !!ref; // Extras have dynamic models and no original to replace.
            return !ref || ref.original !== originals[i] || ref.baseId !== 0x75c16 || ref.kind !== 'object' ||
                ref.disabled || ref.deleted;
        })) return;
        const needed = new Set([...copies,...plan.map(s => s.actor)]);
        if (version === 4 && procession) {
            procession.teams.forEach(t => { needed.add(t.horse); needed.add(t.driver); });
            procession.cast.forEach(c => needed.add(c.actor));
        }
        const ready = this.view.getSpawnReadiness(model);
        if (ready.failed.some(f => needed.has(f.remoteId))) return;
        if (ready.pending?.some(id => needed.has(id))) return 'pending';
        for (const id of Array.from(needed)) {
            const form = model.forms.find(f => f?.refrId === id);
            if (!form?.movement) return 'pending';
            if (form.movement.worldOrCell !== 0x3c || form.isDead) return;
            const local = id === target.actor ? 0x14 : this.view.getLocalRefrId(id);
            const ref = local && this.sp.ObjectReference.from(this.sp.Game.getFormEx(local));
            if (!ref || !ref.is3DLoaded()) return 'pending';
        }
        const controls: CartControl[] = [];
        const acquire: (() => void)[] = [];
        const vehicles: (() => ObjectReference | undefined)[] = [];
        let seats: SeatControl | undefined;
        let rig: ReturnType<typeof prepareProcession> | undefined;
        try {
            for (let i = 0; i < copies.length; ++i) {
                const original = originals[i], copy = copies[i];
                const getLocal = original ? () => this.view.getProjectedLocalRefrId(original) :
                    () => this.view.getLocalRefrId(copy);
                const local = getLocal();
                const owned = local && this.owned.state.references.get(local);
                const form = model.forms.find(f => f?.refrId === copy);
                if (!local || local < 0xff000000 || !owned || owned.cartMotion || !form ||
                    form.movement?.worldOrCell !== 0x3c || (!original && form.baseId !== 0x75c16))
                    throw Error('Missing private carriage model');
                const lifetime = this.owned;
                const resolve = (): ObjectReference | undefined => {
                    if (this.target !== target || this.blocked || this.loading || this.packetEpoch !== epoch ||
                        !lifetime.isCurrent(owned) || this.sp.getReferenceHandle(local) !== owned.handle ||
                        getLocal() !== local || this.view.getRemoteRefrId(local) !== copy ||
                        this.view.getLocalRefrId(copy) !== local || !model.forms.includes(form) ||
                        form.movement?.worldOrCell !== 0x3c || (!original && form.baseId !== 0x75c16))
                        return;
                    const ref = this.sp.ObjectReference.from(this.sp.Game.getFormEx(local));
                    if (ref && ref.getBaseObject()?.getFormID() === 0x75c16 && !ref.isDisabled() && !ref.isDeleted() &&
                        ref.is3DLoaded() && ref.getWorldSpace()?.getFormID() === 0x3c) return ref;
                };
                vehicles.push(resolve);
                const sample = (): CartPose => {
                    const ref = resolve();
                    if (!ref) throw Error('Carriage handle changed');
                    return [[ref.getPositionX(),ref.getPositionY(),ref.getPositionZ()],
                        [ref.getAngleX(),ref.getAngleY(),ref.getAngleZ()]];
                };
                const initial = sample();
                if (!initial.every(v => v.every(Number.isFinite))) throw Error('Invalid initial carriage pose');
                let active = true, busy = false;
                const job = (work: (ref: ObjectReference) => void | Promise<void>, done?: () => void) =>
                    lifetime.enqueue(owned,() => {
                        const ref = resolve();
                        if (ref && active) return work(ref);
                    },done);
                controls.push({
                    current: () => active && !!resolve(),
                    ready: () => !busy,
                    sample,
                    enableHost: () => {
                        busy = true;
                        job(ref => { ref.stopTranslation(); return ref.setMotionType(MotionType.Dynamic,true); },
                            () => { busy = false; });
                    },
                    apply: (pose: CartPose) => {
                        // A parked convoy sends a heartbeat with every cart. Avoid native
                        // transform jobs on up to nine props when they are already in place.
                        if (version === 3 && sample().every((v,i) => v.every((n,j) => n === pose[i][j]))) return;
                        busy = true;
                        job(ref => { ref.stopTranslation(); return ref.setAngle(...pose[1]); });
                        job(ref => ref.setPosition(...pose[0]),() => { busy = false; });
                    },
                    release: arrived => {
                        if (!active) return;
                        active = false;
                        // Retired handles are already being disposed. Same-epoch stops
                        // restore ordinary keyframed replication after in-flight native work.
                        const deadline = Date.now()+6000;
                        const restore = (step: number): void => {
                            let applied = false;
                            lifetime.enqueue(owned,() => {
                                const ref = resolve();
                                if (!ref) {
                                    if (Date.now() >= deadline) throw Error('Unable to restore private carriage physics');
                                    return;
                                }
                                applied = true;
                                if (step === 1) return ref.setAngle(...initial[1]);
                                if (step === 2) return ref.setPosition(...initial[0]);
                                ref.stopTranslation();
                                return ref.setMotionType(MotionType.Keyframed,true);
                            },() => {
                                if (applied && (arrived || step === 2)) delete owned.cartMotion;
                                else restore(applied ? step+1 : step);
                            });
                        };
                        restore(0);
                    },
                });
                // Verify all bindings before changing any cart or boarding a rider.
                acquire.push(() => {
                    owned.cartMotion = true;
                    if (version === 4) return;
                    busy = true;
                    job(ref => ref.stopTranslation(),() => { busy = false; });
                });
            }
            if (version === 4 && procession)
                rig = prepareProcession(this.sp,procession,target,model,this.view,this.owned,
                    () => this.target === target && !this.blocked && !this.loading && this.packetEpoch === epoch,vehicles);
            seats = this.seats.prepare(plan,target,model,this.view,this.owned,vehicles,rig?.cast);
            rig?.start();
            for (const start of acquire) start();
        } catch (error) {
            rig?.control.release();
            if (seats) {
                seats.release(false);
                for (const control of controls) control.release(false);
            }
            throw error;
        }
        const team = rig?.control;
        return {host:target.actor === owner,controls,seats,procession:team && {
            ...team, release:() => { this.releaseDraftTeam = () => team.release(); },
        }};
    }

    private sceneActor(copy: number, epoch: string): Actor | 'missing' | 'unloaded' | 'ineligible' {
        if (this.blocked || !this.installed || !this.target?.instance || !this.target.identity ||
            epoch !== this.packetEpoch) return 'ineligible';
        const mapping = this.copies.get(copy);
        if (!mapping || mapping.kind !== 'actor' || mapping.deleted || mapping.disabled) return 'ineligible';
        if (this.loading) return 'unloaded';
        const view = this.view;
        const local = view.getProjectedLocalRefrId(mapping.original);
        if (!local || local < 0xff000000 || view.getRemoteRefrId(local) !== copy) return 'missing';
        const actor = this.sp.Actor.from(this.sp.Game.getFormEx(local));
        if (!actor) return 'missing';
        if (actor.isDeleted() || actor.isDisabled() || actor.isDead()) return 'ineligible';
        return actor.is3DLoaded() ? actor : 'unloaded';
    }

    private playerDialogueSpeaker(copy: number, epoch: string): Actor | undefined {
        const actor = this.sceneActor(copy, epoch);
        const player = this.sp.Game.getPlayer();
        if (typeof actor === 'string' || !player || !actor.isActivationBlocked()) return;
        const cell = this.sceneCell(player);
        if (!cell?.startsWith('i') || this.sceneCell(actor) !== cell) return;
        const local = actor.getFormID();
        const owned = this.owned.state.references.get(local);
        if (!owned || !this.owned.isCurrent(owned) || this.sp.getReferenceHandle(local) !== owned.handle) return;
        return actor;
    }

    observesPlayerDialogue(copy: number, epoch: string): boolean {
        return this.playerDialogueSpeaker(copy, epoch) !== undefined;
    }

    playerDialogueCopy(local: number, handle: number, epoch: string): number | undefined {
        if (!local || !handle || this.sp.getReferenceHandle(local) !== handle) return;
        const copy = this.view.getRemoteRefrId(local);
        const speaker = this.playerDialogueSpeaker(copy, epoch);
        const player = this.sp.Game.getPlayer();
        if (speaker?.getFormID() === local && player && player.getDistance(speaker) <= 256) return copy;
    }

    playerDialogueText(copy: number, epoch: string, choice: {topic: number; info: number; responseInfo?: number; responseCount?: number; continuation?: unknown}, response: boolean):
        { name: string; prompt: string; lines: string[] } | undefined {
        const speaker = this.playerDialogueSpeaker(copy, epoch);
        if (!speaker) return;
        const topic = this.sp.Topic.from(this.sp.Game.getFormEx(choice.topic));
        const prompt = topic?.getName();
        if (!prompt) return;
        const id = speaker.getFormID();
        let lines: string[] = [];
        if (response) {
            const handle = this.sp.getReferenceHandle(id);
            if (choice.responseInfo === undefined && choice.responseCount === undefined) {
                lines = this.sp.getPlayerDialogueResponse(id, handle, choice.topic, choice.info);
            } else if (this.supportsSharedDialogue && choice.responseInfo !== undefined && choice.responseCount !== undefined) {
                lines = this.sp.getSharedPlayerDialogueResponse(id, handle, choice.topic, choice.info,
                    choice.responseInfo, choice.responseCount);
            } else {
                return;
            }
            if (choice.continuation !== undefined) {
                const next = choice.continuation as {topic?: number; info?: number} | null;
                const valid = (id: unknown): id is number =>
                    typeof id === 'number' && Number.isInteger(id) && id > 0 && id < 0xff000000;
                if (!next || !valid(next.info) || !valid(next.topic) || next.info === choice.info) return;
                lines.push(...this.sp.getPlayerDialogueResponse(id, handle, next.topic, next.info));
            }
        }
        return { name: speaker.getDisplayName(), prompt, lines };
    }

    presentSceneDialogue(cue: SceneDialogueCue): 'submitted' | 'missing' | 'unloaded' | 'ineligible' {
        const actor = this.sceneActor(cue.speaker, cue.packetEpoch);
        if (typeof actor === 'string') return actor;
        const scene = this.sp.Scene.from(this.sp.Game.getFormEx(cue.sceneId));
        const topic = this.sp.Topic.from(this.sp.Game.getFormEx(cue.topicId));
        if (!scene || !topic) return 'ineligible';
        // Say uses the speaker's voice and the local game's eligible topic INFO.
        // It returns void and supplies no acknowledgement of audible playback.
        actor.say(topic, null, false);
        return 'submitted';
    }

    private sceneCell(actor: Actor): string | undefined {
        const world = actor.getWorldSpace()?.getFormID();
        if (world) return `w${world}:${Math.floor(actor.getPositionX() / 4096)}:${Math.floor(actor.getPositionY() / 4096)}`;
        const cell = actor.getParentCell()?.getFormID();
        return cell ? 'i' + cell : undefined;
    }

    presentScenePhase(cue: ScenePhaseCue): 'submitted' | 'missing' | 'unloaded' | 'ineligible' {
        const ids = new Set([cue.speaker]);
        cue.looks.forEach(look => { ids.add(look.actor); ids.add(look.target); });
        const actors = new Map<number, Actor>();
        const references = new Map<number, OwnedReference>();
        const player = this.sp.Game.getPlayer();
        if (!player || this.loading) return 'unloaded';
        const cell = this.sceneCell(player);
        if (!cell) return 'unloaded';
        for (const id of Array.from(ids)) {
            const actor = this.sceneActor(id, cue.packetEpoch);
            if (typeof actor === 'string') return actor;
            const local = actor.getFormID();
            const owned = this.owned.state.references.get(local);
            if (!owned || !this.owned.isCurrent(owned) || this.sp.getReferenceHandle(local) !== owned.handle)
                return 'missing';
            if (this.sceneCell(actor) !== cell) return 'ineligible';
            actors.set(id, actor);
            references.set(id, owned);
        }
        const scene = this.sp.Scene.from(this.sp.Game.getFormEx(cue.sceneId));
        const topic = this.sp.Topic.from(this.sp.Game.getFormEx(cue.topicId));
        if (!scene || !topic) return 'ineligible';
        const models = new Map<number, FormModel>();
        if (cue.looks.some(look => look.faceTarget)) {
            if (!this.supportsSceneFacing) return 'ineligible';
            const forms = this.controller.lookupListener(RemoteServer).getWorldModel().forms;
            for (const form of forms) if (form?.refrId) models.set(form.refrId, form);
            if (cue.looks.some(look => look.faceTarget && !models.has(look.actor))) return 'missing';
        }
        this.sceneActors = references;
        this.nextSceneCheck = Date.now() + 100;
        for (const look of cue.looks) {
            const actor = actors.get(look.actor)!;
            const ref = references.get(look.actor)!;
            ref.sceneLook = true;
            if (look.faceTarget) {
                this.pendingSceneRestore.delete(ref);
                const model = models.get(look.actor)!;
                ref.sceneFacing = {copy: look.actor, target: look.target, yaw: look.yaw,
                    ordinaryYaw: look.ordinaryYaw, model, movement: model.movement};
                if (!this.sp.setSceneActorYaw(ref.id, ref.handle, look.yaw))
                    throw Error('Private actor body heading became unavailable');
            }
            actor.setHeadTracking(true);
            actor.setLookAt(actors.get(look.target)!, false);
        }
        actors.get(cue.speaker)!.say(topic, null, false);
        return 'submitted';
    }

    sceneActorsCurrent(): boolean {
        const actors = this.sceneActors;
        if (!actors || this.blocked || this.loading || !this.installed) return false;
        // Retirement is visible immediately. Throttle the native cell/3D
        // queries while a long voice line is playing.
        for (const ref of Array.from(actors.values()))
            if (!this.owned.isCurrent(ref)) return false;
        if (Date.now() < this.nextSceneCheck) return true;
        this.nextSceneCheck = Date.now() + 100;
        const player = this.sp.Game.getPlayer();
        const cell = player && this.sceneCell(player);
        if (!cell) return false;
        for (const [id, ref] of Array.from(actors)) {
            const actor = this.sceneActor(id, this.packetEpoch);
            if (typeof actor === 'string' || actor.getFormID() !== ref.id ||
                this.sp.getReferenceHandle(ref.id) !== ref.handle || this.sceneCell(actor) !== cell) return false;
        }
        return true;
    }

    updateSceneFacing(cue: ScenePhaseCue, changed: boolean): boolean {
        for (const look of cue.looks) {
            if (!look.faceTarget) continue;
            const ref = this.sceneActors?.get(look.actor);
            const facing = ref?.sceneFacing;
            if (!ref || !facing || !this.owned.isCurrent(ref) || facing.copy !== look.actor ||
                facing.target !== look.target || this.sp.getReferenceHandle(ref.id) !== ref.handle) return false;
            if (changed) {
                facing.yaw = look.yaw;
                if (facing.model.movement !== facing.movement) ordinarySceneYaw(facing);
                else facing.ordinaryYaw = look.ordinaryYaw;
            }
            const actor = this.sp.Actor.from(this.sp.Game.getFormEx(ref.id));
            if (!actor || actor.isDead() || actor.isDisabled() || !actor.is3DLoaded()) return false;
            const delta = Math.abs(((actor.getAngleZ() - facing.yaw + 540) % 360) - 180);
            if (delta >= 0.25 && !this.sp.setSceneActorYaw(ref.id, ref.handle, facing.yaw)) return false;
        }
        return true;
    }

    clearSceneLooks(): void {
        const actors = this.sceneActors;
        this.sceneActors = undefined;
        actors?.forEach(ref => {
            if (!ref.sceneLook) return;
            delete ref.sceneLook;
            try {
                if (ref.sceneFacing) this.restoreSceneFacing(ref);
                if (this.loading || !this.owned.isCurrent(ref) || this.sp.getReferenceHandle(ref.id) !== ref.handle) return;
                const actor = this.sp.Actor.from(this.sp.Game.getFormEx(ref.id));
                if (!actor || actor.isDeleted()) return;
                actor.clearLookAt();
                const intent = ref.movementLook;
                let target = intent === undefined ? actor.getCombatTarget() : null;
                if (intent?.handle && this.sp.getReferenceHandle(intent.id) === intent.handle)
                    target = this.sp.Actor.from(this.sp.Game.getFormEx(intent.id));
                actor.setHeadTracking(!!target);
                if (target) actor.setLookAt(target, false);
            } catch (error) { logError(this, 'Releasing campaign headtracking failed', error); }
        });
    }

    private restoreSceneFacing(ref: OwnedReference): void {
        const facing = ref.sceneFacing;
        if (!facing || !this.owned.isCurrent(ref) || this.sp.getReferenceHandle(ref.id) !== ref.handle) {
            this.pendingSceneRestore.delete(ref);
            delete ref.sceneFacing;
            return;
        }
        // Keep hosted samples masked until an unloaded actor can actually be
        // restored. A reused handle must never receive the previous actor's yaw.
        this.pendingSceneRestore.add(ref);
        if (this.loading || !this.sp.setSceneActorYaw(ref.id, ref.handle, ordinarySceneYaw(facing))) return;
        this.pendingSceneRestore.delete(ref);
        delete ref.sceneFacing;
        const movement = facing.model.movement;
        if (facing.restoreOffset && movement && facing.model.isHostedByOther) {
            const actor = this.sp.Actor.from(this.sp.Game.getFormEx(ref.id));
            if (actor) facing.restoreOffset(actor, movement, false);
        }
    }

    disconnect(): void {
        this.gateCast.release();
        this.cancel(); this.blocked = false;
        this.controller.lookupListener(WorldCleanerService).setProjectionMode(false);
    }

    private update(): void {
        if (this.sp.storage.boyhouseNativeHelgenActive === true) return;
        // The engine adapter's update runs before faction restore and reference disposal.
        // Freeze the outgoing actors here, before either side of a hostile pair changes factions.
        if (!this.loading && this.retiringCast.size) {
            let suspended=0;
            this.retiringCast.forEach(ref => {
                if (ref.retired && this.owned.state.references.get(ref.id) === ref &&
                    this.sp.getReferenceHandle(ref.id) === ref.handle) {
                    const actor=this.sp.Actor.from(this.sp.Game.getFormEx(ref.id));
                    if (actor && !actor.isDeleted()) { actor.enableAI(false); ++suspended; }
                }
            });
            this.retiringCast.clear();
            if (suspended) this.sp.writeLogs('BoyhouseProjection',String(Date.now()),'Suspended retiring carriage actors before faction restoration: '+suspended);
        }
        if (this.releaseDraftTeam) {
            const release = this.releaseDraftTeam;
            this.releaseDraftTeam = undefined;
            release();
        }
        this.seats.update();
        if (!this.loading && this.pendingSceneRestore.size)
            this.pendingSceneRestore.forEach(ref => this.restoreSceneFacing(ref));
        if (this.loading || (!this.blocked && !this.controls.enabled && !this.target &&
            !this.loadout.blocksGameplayInput && !this.factions.blocksGameplayInput)) return;
        try {
            this.gateCast.update(Date.now());
            this.reconcileControls();
            const target = this.target;
            if (!target || this.installed || this.error) return;
            const player = this.controller.lookupListener(PlayerSpawnService);
            if (player.status?.phase === 'failed') throw Error(player.status.error || 'Player spawn failed');
            if (!player.isReady(this.spawnGeneration)) return;
            const end = Math.min(this.acquired + 16, this.references.length);
            for (; this.acquired < end; ++this.acquired) {
                const mapping = this.references[this.acquired];
                const original = this.sp.ObjectReference.from(this.sp.Game.getFormEx(mapping.original));
                if (!original || original.isDeleted() || original.getBaseObject()?.getFormID() !== mapping.baseId ||
                    (!!this.sp.Actor.from(original)) !== (mapping.kind === 'actor'))
                    throw Error('Projection original does not match installed content: ' + mapping.original.toString(16));
                // Disabled/deleted campaign copies still suppress their authored
                // original; there must not be a fallback visible vanilla actor.
                this.suppression.acquire('campaignProjection', mapping.original);
            }
            if (this.acquired !== this.references.length) return;
            const ids = this.references.map(reference => reference.original);
            const error = ids.map(id => this.suppression.error(id)).find(Boolean);
            if (error) throw Error(error);
            if (!this.suppression.isSettled(ids)) return;
            this.view.setProjectionReferences(this.references);
            this.view.setFormViewUpdateAllowed(true);
            this.installed = true;
        } catch (error) {
            this.error = String(error); logError(this, 'Applying campaign world failed', error);
            if (this.loadout.blocksGameplayInput) this.loadout.failCreation(this.error);
        }
    }

    private controlFlags(): boolean[] {
        const game = this.sp.Game;
        return [game.isMovementControlsEnabled(), game.isFightingControlsEnabled(),
            game.isCamSwitchControlsEnabled(), game.isLookingControlsEnabled(),
            game.isSneakingControlsEnabled(), game.isMenuControlsEnabled(),
            game.isActivateControlsEnabled(), game.isJournalControlsEnabled()];
    }

    private reconcileControls(): void {
        if (!this.sp.Game.getPlayer()) return;
        const creationBlocked = this.loadout.blocksGameplayInput;
        const blocking = this.blocked || creationBlocked || this.factions.blocksGameplayInput || this.seats.blocksControls;
        if (blocking && !this.controls.enabled) {
            const flags = this.controlFlags();
            // Camera/looking remain available. Only flags changed by this lease
            // are restored; controls already disabled by the game stay disabled.
            this.controls.enabled = flags.map((enabled, index) => enabled && index !== 2 && index !== 3);
        }
        const owned = this.controls.enabled;
        if (!owned) return;
        // Keep the movement/action lease continuously through projection ->
        // creation. The creator needs menu/camera controls even during a later
        // same-actor projection, but ordinary gameplay stays disabled.
        const desired = [blocking, blocking, false, false, blocking,
            blocking && !this.loadout.creationMenuActive, blocking, blocking];
        const current = this.controlFlags();
        const disable = desired.map((hold, index) => hold && current[index]);
        const enable = owned.map((held, index) => held && !desired[index] && !current[index]);
        if (disable.some(Boolean))
            this.sp.Game.disablePlayerControls(disable[0], disable[1], false, false, disable[4], disable[5], disable[6], disable[7], 0);
        if (enable.some(Boolean))
            this.sp.Game.enablePlayerControls(enable[0], enable[1], false, false, enable[4], enable[5], enable[6], enable[7], 0);
        const observed = this.controlFlags();
        if (observed.some((enabled, index) => desired[index] && enabled))
            throw Error('Native player controls did not become blocked');
        if (observed.some((enabled, index) => enable[index] && !enabled))
            throw Error('Native player controls did not restore');
        if (!blocking) this.controls.enabled = undefined;
    }
}
