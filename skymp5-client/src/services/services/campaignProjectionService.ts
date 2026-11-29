import { WorldProjectionCoordinator } from '../../campaign/worldProjectionCoordinator';
import { MsgType } from '../../messages';
import { logError } from '../../logging';
import { ClientListener, CombinedController, Sp } from './clientListener';
import { NativeWorldProjectionService } from './nativeWorldProjectionService';
import { NetworkingService } from './networkingService';

export interface SceneDialogueCue {
    customPacketType: 'boyhouse.sceneDialogue';
    protocolVersion: 1;
    packetEpoch: string;
    sequence: number;
    sceneId: number;
    actionIndex: number;
    speaker: number;
    topicId: number;
    slotMs?: number;
}

function isSceneDialogueCue(packet: unknown): packet is SceneDialogueCue {
    if (!packet || typeof packet !== 'object') return false;
    const cue = packet as Partial<SceneDialogueCue>;
    const integer = (v: unknown, min: number, max: number) =>
        typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
    return cue.customPacketType === 'boyhouse.sceneDialogue' && cue.protocolVersion === 1 &&
        typeof cue.packetEpoch === 'string' && /^[a-f0-9]{32}$/.test(cue.packetEpoch) &&
        integer(cue.sequence, 1, Number.MAX_SAFE_INTEGER) && integer(cue.actionIndex, 0, 0xffffffff) &&
        integer(cue.sceneId, 1, 0xfeffffff) && integer(cue.topicId, 1, 0xfeffffff) &&
        integer(cue.speaker, 0xff000000, 0xffffffff) &&
        (cue.slotMs === undefined || integer(cue.slotMs, 1, Number.MAX_SAFE_INTEGER));
}

interface ScenePhaseEnvelope {
    customPacketType: 'boyhouse.scenePhase';
    protocolVersion: 2 | 3;
    packetEpoch: string;
    sequence: number;
    sceneId: number;
    runId: number;
}
export interface ScenePhaseCue extends ScenePhaseEnvelope {
    op: 'phase';
    phaseIndex: number;
    actionIndex: number;
    topicId: number;
    speaker: number;
    slotMs: number;
    looks: ({ actor: number; target: number; faceTarget: false } | (FacingHeading & { faceTarget: true }))[];
}
export interface FacingHeading {
    actor: number;
    target: number;
    yaw: number;
    ordinaryYaw: number;
}
interface FacingUpdate extends ScenePhaseEnvelope {
    op: 'facing';
    phaseIndex: number;
    headings: FacingHeading[];
}
type ScenePhaseStop = ScenePhaseEnvelope & { op: 'stop' };

function isScenePhase(packet: unknown): packet is ScenePhaseCue | ScenePhaseStop | FacingUpdate {
    if (!packet || typeof packet !== 'object') return false;
    const cue = packet as Partial<Omit<ScenePhaseCue, 'op'>> & { op?: unknown; headings?: FacingHeading[] };
    const uint = (n: unknown, min: number, max: number) =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
    const copy = (n: unknown) => uint(n, 0xff000000, 0xffffffff);
    if (cue.customPacketType !== 'boyhouse.scenePhase' || (cue.protocolVersion !== 2 && cue.protocolVersion !== 3) ||
        typeof cue.packetEpoch !== 'string' || !/^[a-f0-9]{32}$/.test(cue.packetEpoch) ||
        !uint(cue.sequence, 1, Number.MAX_SAFE_INTEGER) || !uint(cue.runId, 1, Number.MAX_SAFE_INTEGER) ||
        !uint(cue.sceneId, 1, 0xfeffffff)) return false;
    const angle = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 360;
    const directed = (h: FacingHeading) => angle(h.yaw) && angle(h.ordinaryYaw);
    if (cue.op === 'stop') return true;
    if (cue.op === 'facing') {
        if (cue.protocolVersion !== 3 || !uint(cue.phaseIndex, 0, 0xffffffff) ||
            !Array.isArray(cue.headings) || !cue.headings.length || cue.headings.length > 64) return false;
        const seen = new Set<number>();
        for (const h of cue.headings) {
            if (!h || !copy(h.actor) || !copy(h.target) || h.actor === h.target || !directed(h) || seen.has(h.actor)) return false;
            seen.add(h.actor);
        }
        return true;
    }
    if (cue.op !== 'phase' || !uint(cue.phaseIndex, 0, 0xffffffff) || !uint(cue.actionIndex, 0, 0xffffffff) ||
        !uint(cue.topicId, 1, 0xfeffffff) || !copy(cue.speaker) || !uint(cue.slotMs, 1, 0x7fffffff) ||
        !Array.isArray(cue.looks) || cue.looks.length > 64) return false;
    const sources = new Set<number>();
    for (const look of cue.looks) {
        if (!look || !copy(look.actor) || !copy(look.target) || look.actor === look.target ||
            !(look.faceTarget === false || (cue.protocolVersion === 3 && look.faceTarget === true && directed(look))) || sources.has(look.actor)) return false;
        sources.add(look.actor);
    }
    return true;
}

export class CampaignProjectionService extends ClientListener {
    readonly coordinator: WorldProjectionCoordinator;
    readonly enabled: boolean;
    private dialogue: { cue: SceneDialogueCue; expires: number }[] = [];
    private lastDialogueSequence = 0;
    private phase?: { cue: ScenePhaseCue; deadline: number; startBy: number; submitted: boolean; facingChanged?: boolean };
    private presented?: ScenePhaseCue;
    private run?: { id: number; scene: number; index: number; stopped: boolean; version: 2 | 3 };

    private clearDialogue(): void {
        this.dialogue = [];
        this.lastDialogueSequence = 0;
        this.phase = undefined; this.presented = undefined; this.run = undefined;
    }

    constructor(private sp: Sp, private controller: CombinedController, engine: NativeWorldProjectionService) {
        super();
        this.enabled = sp.settings['skymp5-client']['campaign-projection'] === true;
        const network = () => controller.lookupListener(NetworkingService);
        this.coordinator = new WorldProjectionCoordinator(engine, {
            block: epoch => {
                this.clearDialogue();
                if (epoch) network().selectPacketEpoch(epoch); else network().requirePacketEpoch();
                controller.emitter.emit('campaignProjectionPending');
            },
            send: content => controller.emitter.emit('sendMessage', { message: {
                t: MsgType.CustomPacket, contentJsonDump: JSON.stringify(content),
            }, reliability: 'reliable' }),
            drain: epoch => network().drainPacketEpoch(epoch),
            release: epoch => network().releasePacketEpoch(epoch),
            close: error => {
                logError(this, 'Campaign transition failed', error);
                const coordinatorGeneration = this.coordinator.status;
                // Never destroy the native network client from its own packet
                // callback. A newer session invalidates this deferred close.
                controller.once('tick', () => {
                    const current = this.coordinator.status;
                    if (current.phase === 'failed' && current.generation === coordinatorGeneration.generation) network().close();
                });
            },
        });
        // Read-only diagnostics in the same plugin runtime can observe real
        // transition progress without bypassing the coordinator.
        sp.storage['boyhouseProjectionCoordinator'] = this.coordinator;
        if (!this.enabled) return;
        controller.emitter.on('connectionAccepted', () => this.coordinator.connect(
            `${Date.now()}_${Math.random().toString(36).slice(2)}`));
        for (const event of ['connectionDisconnect', 'connectionDenied', 'connectionFailed'] as const)
            controller.emitter.on(event, () => { this.clearDialogue(); this.coordinator.disconnect(); });
        controller.emitter.on('customPacketMessage', event => {
            let packet: unknown;
            try { packet = JSON.parse(event.message.contentJsonDump); } catch { return; }
            if (isSceneDialogueCue(packet) || isScenePhase(packet)) {
                const phase = this.coordinator.status.phase;
                if ((phase === 'releasing' || phase === 'ready') &&
                    packet.packetEpoch === this.coordinator.replica.packetEpoch &&
                    packet.sequence > this.lastDialogueSequence) {
                    if (packet.protocolVersion === 3 && !engine.supportsSceneFacing) return;
                    this.lastDialogueSequence = packet.sequence;
                    if (packet.customPacketType === 'boyhouse.scenePhase') {
                        if (packet.op === 'facing') this.acceptFacing(packet);
                        else this.acceptPhase(packet);
                        return;
                    }
                    this.phase = undefined;
                    if (this.run) this.run.stopped = true;
                    // A new timed slot ends the previous one, even if its NPC never loaded.
                    if (packet.slotMs !== undefined)
                        this.dialogue = this.dialogue.filter(line => line.cue.slotMs === undefined);
                    // Preserve the newest live cues if an engine release stalls.
                    if (this.dialogue.length === 32) this.dialogue.shift();
                    this.dialogue.push({ cue: packet, expires: Date.now() + Math.min(packet.slotMs ?? 5000, 5000) });
                }
                return;
            }
            this.coordinator.receive(packet);
        });
        controller.emitter.on('gameLoad', event => {
            if (!event.isCausedBySkyrimPlatform && network().isConnected()) network().close();
        });
        controller.on('tick', () => this.coordinator.advance(false));
        controller.on('update', () => {
            const before = this.coordinator.status.phase;
            this.coordinator.advance(true);
            if (before !== 'ready' && this.coordinator.status.phase === 'ready')
                controller.emitter.emit('campaignProjectionReady');
            if (this.coordinator.status.phase === 'ready') {
                this.presentPhase(engine);
                this.presentDialogue(engine);
            }
        });
        controller.once('tick', () => {
            if (network().isConnected()) { network().close(); network().reconnect(); }
        });
    }

    // Packet callbacks only update intent. All engine writes run on update.
    private acceptFacing(packet: FacingUpdate): void {
        const pending = this.phase;
        if (!pending || pending.cue.protocolVersion !== 3 || pending.cue.runId !== packet.runId ||
            pending.cue.sceneId !== packet.sceneId || pending.cue.phaseIndex !== packet.phaseIndex) return;
        const directed = pending.cue.looks.filter((look): look is FacingHeading & {faceTarget:true} => look.faceTarget);
        if (directed.length !== packet.headings.length ||
            directed.some((look, i) => look.actor !== packet.headings[i].actor || look.target !== packet.headings[i].target)) return;
        directed.forEach((look, i) => Object.assign(look, packet.headings[i]));
        pending.facingChanged = true;
    }

    private acceptPhase(packet: ScenePhaseCue | ScenePhaseStop): void {
        if (this.run?.id === packet.runId && this.run.version !== packet.protocolVersion) return;
        if (packet.op === 'stop') {
            if (this.run && packet.runId < this.run.id) return;
            if (this.run?.id === packet.runId && this.run.scene === packet.sceneId) {
                this.run.stopped = true;
                this.phase = undefined;
            }
            return;
        }
        if (this.run && packet.runId < this.run.id) return;
        if (this.run?.id === packet.runId &&
            (this.run.scene !== packet.sceneId || this.run.stopped || packet.phaseIndex <= this.run.index)) return;
        this.run = { id: packet.runId, scene: packet.sceneId, index: packet.phaseIndex, stopped: false, version: packet.protocolVersion };
        this.dialogue = [];
        const now = Date.now();
        this.phase = { cue: packet, deadline: now + packet.slotMs, startBy: now + Math.min(5000, packet.slotMs), submitted: false };
    }

    private presentPhase(engine: NativeWorldProjectionService): void {
        const pending = this.phase;
        const now = Date.now();
        if (this.presented && (this.presented !== pending?.cue || now >= pending.deadline)) {
            engine.clearSceneLooks();
            this.presented = undefined;
        }
        if (!pending) return;
        try {
            if (now >= pending.deadline || (!pending.submitted && now >= pending.startBy)) this.phase = undefined;
            else if (!pending.submitted) {
                const result = engine.presentScenePhase(pending.cue);
                if (result === 'submitted') {
                    this.presented = pending.cue;
                    pending.submitted = true;
                } else if (result === 'ineligible') this.phase = undefined;
            } else if (!engine.sceneActorsCurrent() || (pending.cue.protocolVersion === 3 &&
                !engine.updateSceneFacing(pending.cue, !!pending.facingChanged))) {
                engine.clearSceneLooks();
                this.presented = undefined;
                this.phase = undefined;
            }
            pending.facingChanged = false;
        } catch (error) {
            engine.clearSceneLooks();
            this.presented = undefined; this.phase = undefined;
            logError(this, 'Presenting campaign scene phase failed', error);
        }
    }

    private presentDialogue(engine: NativeWorldProjectionService): void {
        if (!this.dialogue.length) return;
        const epoch = this.coordinator.replica.packetEpoch;
        const now = Date.now();
        const pending = this.dialogue = this.dialogue.filter(line => line.expires > now && line.cue.packetEpoch === epoch);
        const next = pending[0];
        if (!next) return;
        try {
            const result = engine.presentSceneDialogue(next.cue);
            // An authored reply must wait for the preceding speaker or its expiry.
            if (result === 'missing' || result === 'unloaded') return;
        } catch (error) {
            // Say may already have reached Skyrim. Never submit it twice.
            logError(this, 'Presenting campaign scene dialogue failed', error);
        }
        pending.shift();
    }
}
