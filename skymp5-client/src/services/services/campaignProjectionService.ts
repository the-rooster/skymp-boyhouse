import { HelgenCartRenderer } from '../../campaign/helgenCartRenderer';
import { WorldProjectionCoordinator } from '../../campaign/worldProjectionCoordinator';
import { DialoguePanel, dialoguePanelScript, dialogueObservationScript } from '../../campaign/playerDialoguePanel';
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
    private activation?: { local: number; handle: number; copy: number; epoch: string; expires: number };
    private conversation?: { id: string; speaker: number; local: number; handle: number; epoch: string; index: number;
        choices: {info: number; topic: number}[]; info?: number; reading?: boolean; waiting?: boolean; expires: number };
    private playerDialoguePackets: Record<string, unknown>[] = [];
    private playerDialogueClicks: unknown[][] = [];
    private nextSpeakerCheck = 0;
    private observation?: { conversation: string; index: number; speaker: number; epoch: string; expires: number };
    private dialogueFocused = false;
    private phase?: { cue: ScenePhaseCue; deadline: number; startBy: number; submitted: boolean; facingChanged?: boolean };
    private presented?: ScenePhaseCue;
    private run?: { id: number; scene: number; index: number; stopped: boolean; version: 2 | 3 };

    private playerDialogueClick(args: unknown[], engine: NativeWorldProjectionService): void {
        const [tag, id, index, action, info] = args;
        const c = this.conversation;
        if (tag !== 'boyhousePrivateDialogue' || !c || id !== c.id || index !== c.index) return;
        if (action === 'cancel') {
            this.reportPlayerDialogue('cancel');
            this.closePlayerDialogue();
            return;
        }
        if (
            c.waiting ||
            this.coordinator.status.phase !== 'ready' ||
            this.coordinator.replica.packetEpoch !== c.epoch ||
            engine.playerDialogueCopy(c.local, c.handle, c.epoch) !== c.speaker
        )
            return;
        if (
            action === 'choose' &&
            !c.info &&
            Number.isInteger(info) &&
            c.choices.some((choice) => choice.info === info)
        ) {
            c.info = Number(info);
            c.waiting = true;
            this.reportPlayerDialogue('begin', c.info);
        } else if (action === 'finish' && c.info && c.reading) {
            c.waiting = true;
            this.reportPlayerDialogue('end', c.info);
        }
    }

    private acceptPlayerDialogue(
        content: Record<string, unknown>,
        epoch: string,
        engine: NativeWorldProjectionService
    ): void {
        const speaker = content.speaker;
        if (typeof speaker !== 'number' || !Number.isSafeInteger(speaker)) return;
        const form = (n: unknown): n is number =>
            typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 0xff000000;
        const shared = content.responseInfo === undefined && content.responseCount === undefined ? {} :
            form(content.responseInfo) && content.responseInfo !== content.info &&
            typeof content.responseCount === 'number' && Number.isInteger(content.responseCount) &&
            content.responseCount >= 1 && content.responseCount <= 64 ?
                { responseInfo: content.responseInfo, responseCount: content.responseCount } : undefined;
        if (!shared) return;
        const continuation = content.continuation === undefined ? {} : { continuation: content.continuation };
        try {
            if (typeof content.conversation !== 'string' || !/^[a-f0-9]{32}$/.test(content.conversation))
                return;
            if (content.action === 'observeEnd') {
                if (
                    this.observation?.conversation === content.conversation &&
                    this.observation.index === content.index
                )
                    this.clearObservation();
                return;
            }
            if (
                content.action === 'observe' &&
                typeof content.index === 'number' &&
                Number.isSafeInteger(content.index) &&
                form(content.topic) &&
                form(content.info)
            ) {
                if (!this.sp.browser.isVisible() || this.sp.browser.isFocused()) return;
                const text = engine.playerDialogueText(
                    speaker,
                    epoch,
                    { topic: content.topic, info: content.info, ...shared, ...continuation },
                    true
                );
                if (text) {
                    this.observation = {
                        conversation: content.conversation,
                        index: content.index,
                        speaker, epoch,
                        expires: Date.now() + 120000,
                    };
                    this.sp.browser.executeJavaScript(
                        dialogueObservationScript({
                            speaker: text.name,
                            prompt: text.prompt,
                            lines: text.lines,
                        })
                    );
                }
                return;
            }
            if (content.action === 'open') {
                const intent = this.activation;
                this.activation = undefined;
                if (!intent || intent.expires < Date.now() || intent.copy !== speaker || intent.epoch !== epoch)
                    return;
                if (engine.playerDialogueCopy(intent.local, intent.handle, epoch) !== speaker) return;
                this.closePlayerDialogue();
                this.conversation = {
                    id: content.conversation,
                    speaker,
                    local: intent.local,
                    handle: intent.handle,
                    epoch,
                    index: 1,
                    choices: [],
                    expires: Date.now() + 120000,
                };
            }
            const c = this.conversation;
            if (!c || c.id !== content.conversation || c.speaker !== speaker || c.epoch !== epoch) return;
            if (content.action === 'close') {
                this.closePlayerDialogue();
                return;
            }
            if (content.action === 'open' || content.action === 'options') {
                const next = content.action === 'open' ? 1 : c.index + 1;
                if (
                    content.index !== next ||
                    !Array.isArray(content.choices) ||
                    !content.choices.length ||
                    content.choices.length > 64
                )
                    throw Error('Invalid original dialogue choices');
                let name = '';
                c.choices = [];
                const buttons: DialoguePanel['buttons'] = [];
                for (const choice of content.choices) {
                    if (!choice || !form(choice.info) || !form(choice.topic))
                        throw Error('Invalid original dialogue topic');
                    const text = engine.playerDialogueText(speaker, epoch, choice, false);
                    if (!text) throw Error('Original dialogue prompt unavailable');
                    name = text.name;
                    c.choices.push({ info: choice.info, topic: choice.topic });
                    buttons.push({ label: text.prompt, action: 'choose', info: choice.info });
                }
                buttons.push({ label: 'Leave', action: 'cancel' });
                c.index = next;
                c.info = undefined;
                c.waiting = false;
                c.reading = false;
                c.expires = Date.now() + 120000;
                this.showPlayerDialogue({
                    conversation: c.id,
                    index: c.index,
                    speaker: name,
                    lines: [],
                    buttons,
                });
            } else if (
                content.action === 'read' &&
                content.index === c.index &&
                content.info === c.info &&
                form(content.info) &&
                form(content.topic) &&
                c.choices.some((x) => x.info === content.info && x.topic === content.topic)
            ) {
                const text = engine.playerDialogueText(
                    speaker,
                    epoch,
                    { topic: content.topic, info: content.info, ...shared, ...continuation },
                    true
                );
                if (!text || !text.lines.length) throw Error('Original dialogue reply unavailable');
                c.waiting = false;
                c.reading = true;
                c.expires = Date.now() + 120000;
                this.showPlayerDialogue({
                    conversation: c.id,
                    index: c.index,
                    speaker: text.name,
                    lines: text.lines,
                    buttons: [
                        { label: 'Continue', action: 'finish' },
                        { label: 'Leave', action: 'cancel' },
                    ],
                });
            }
        } catch (error) {
            if (content.action !== 'observe' && content.action !== 'observeEnd') {
                this.reportPlayerDialogue('cancel');
                this.closePlayerDialogue();
            }
            logError(this, 'Private dialogue was unavailable', error);
        }
    }

    private reportPlayerDialogue(action: 'begin' | 'end' | 'cancel', info?: number): void {
        const turn = this.conversation;
        if (!turn) return;
        this.controller.emitter.emit('sendMessage', {
            message: {
                t: MsgType.CustomPacket,
                contentJsonDump: JSON.stringify({
                    customPacketType: 'boyhouse.playerDialogue',
                    action,
                    conversation: turn.id,
                    packetEpoch: turn.epoch,
                    index: turn.index,
                    info,
                }),
            },
            reliability: 'reliable',
        });
    }

    private closePlayerDialogue(): void {
        this.conversation = undefined;
        if (!this.dialogueFocused) return;
        this.dialogueFocused = false;
        this.sp.browser.executeJavaScript(dialoguePanelScript());
        this.sp.browser.setFocused(false);
    }

    private showPlayerDialogue(panel: DialoguePanel): void {
        if (!this.sp.browser.isVisible()) throw Error('The game HUD is unavailable');
        if (!this.dialogueFocused) {
            if (this.sp.browser.isFocused()) throw Error('Another menu is active');
            this.sp.browser.setFocused(true);
            this.dialogueFocused = true;
        }
        this.sp.browser.executeJavaScript(dialoguePanelScript(panel));
    }

    private clearObservation(): void {
        if (!this.observation) return;
        this.observation = undefined;
        this.sp.browser.executeJavaScript(dialogueObservationScript());
    }

    private clearDialogue(): void {
        this.playerDialoguePackets = []; this.playerDialogueClicks = [];
        this.clearObservation();
        this.dialogue = [];
        this.lastDialogueSequence = 0;
        this.activation = undefined; this.closePlayerDialogue();
        this.phase = undefined; this.presented = undefined; this.run = undefined;
    }

    private reportTransition(text: string): void {
        try { this.sp.writeLogs('BoyhouseProjection', String(Date.now()), text); }
        catch (error) { logError(this,'Writing the campaign diagnostic failed',error); }
    }

    private showTransitionIssue(message: string, details?:string): void {
        this.reportTransition(details ? message+' '+details : message);
        // The main menu has CEF and tick events but no gameplay updates for Papyrus HUD calls.
        try {
            this.sp.browser.executeJavaScript(`(function(message) {
            if (!document.body) return;
            const previous = document.getElementById('boyhouse-connection-notice');
            if (previous) previous.remove();
            const notice = document.createElement('aside');
            notice.id = 'boyhouse-connection-notice'; notice.setAttribute('role','alert');
            notice.style.cssText = 'position:fixed;top:5%;left:50%;transform:translateX(-50%);max-width:74%;z-index:2147483647;background:#192327;color:white;padding:14px 22px;border:1px solid #9dadae;font:18px Segoe UI,sans-serif;pointer-events:none';
            notice.textContent = message;
            document.body.appendChild(notice);
            setTimeout(() => notice.remove(), 18000);
            })(${JSON.stringify(message)})`);
            this.sp.browser.setVisible(true);
        } catch (error) { logError(this,'Displaying the campaign diagnostic failed',error); }
    }

    constructor(private sp: Sp, private controller: CombinedController, engine: NativeWorldProjectionService) {
        super();
        this.enabled = sp.settings['skymp5-client']['campaign-projection'] === true;
        const network = () => controller.lookupListener(NetworkingService);
        const cartPackets: Record<string,unknown>[] = [];
        const carts = new HelgenCartRenderer((...args) => engine.acquireHelgenCarts(...args),
            packet => controller.emitter.emit('sendMessage',{message:{
                t:MsgType.CustomPacket,contentJsonDump:JSON.stringify(packet),
            }, reliability:'reliable'}), () => Date.now(), (reason,details) => this.showTransitionIssue('Wagon boarding ended. '+reason,details));
        this.coordinator = new WorldProjectionCoordinator(engine, {
            block: epoch => {
                cartPackets.length = 0; carts.reset();
                this.clearDialogue();
                if (epoch) {
                    controller.emitter.emit('multiplayerWorldSelected');
                    network().selectPacketEpoch(epoch);
                } else network().requirePacketEpoch();
                controller.emitter.emit('campaignProjectionPending');
            },
            send: content => controller.emitter.emit('sendMessage', { message: {
                t: MsgType.CustomPacket, contentJsonDump: JSON.stringify(content),
            }, reliability: 'reliable' }),
            drain: epoch => network().drainPacketEpoch(epoch),
            release: epoch => network().releasePacketEpoch(epoch),
            close: error => {
                logError(this, 'Campaign transition failed', error);
                this.showTransitionIssue('Disconnected from the campaign. '+error);
                const coordinatorGeneration = this.coordinator.status;
                // Never destroy the native network client from its own packet
                // callback. A newer session invalidates this deferred close.
                controller.once('tick', () => {
                    const current = this.coordinator.status;
                    if (current.phase === 'failed' && current.generation === coordinatorGeneration.generation) network().close(error);
                });
            },
        });
        // Read-only diagnostics in the same plugin runtime can observe real
        // transition progress without bypassing the coordinator.
        sp.storage['boyhouseProjectionCoordinator'] = this.coordinator;
        if (!this.enabled) return;
        controller.emitter.on('campaignLobbyChanged', open => this.coordinator.setLobbyOpen(open || sp.storage.boyhouseNativeHelgenActive === true));
        controller.emitter.on('nativeHelgenChanged', active => this.coordinator.setLobbyOpen(active));
        controller.emitter.on('connectionAccepted', () => this.coordinator.connect(
            `${Date.now()}_${Math.random().toString(36).slice(2)}`));
        const disconnect = (reason?: string) => {
            const {phase,waiting} = this.coordinator.status;
            if (['draining','applying','awaiting-ready','releasing'].includes(phase)) {
                const progress = phase + (waiting ? ', ' + waiting : '');
                this.showTransitionIssue('Campaign connection closed during ' + progress + '.' + (reason ? ' ' + reason : ''));
            } else if (phase === 'ready' && reason) {
                this.showTransitionIssue('Campaign connection closed. ' + reason);
            }
            cartPackets.length = 0; carts.reset(); this.clearDialogue(); this.coordinator.disconnect();
        };
        controller.emitter.on('connectionDisconnect', event => disconnect(event.reason));
        controller.emitter.on('connectionDenied', event => disconnect(event.error));
        controller.emitter.on('connectionFailed', event => disconnect(event.reason));
        controller.on('activate', (event) => {
            const epoch = this.coordinator.replica.packetEpoch;
            if (!epoch || this.coordinator.status.phase !== 'ready' || event.caster?.getFormID() !== 0x14)
                return;
            const local = event.target?.getFormID();
            if (!local) return;
            const handle = sp.getReferenceHandle(local);
            const copy = engine.playerDialogueCopy(local, handle, epoch);
            if (copy) this.activation = { local, handle, copy, epoch, expires: Date.now() + 10000 };
        });
        controller.on('browserMessage', (event) => {
            if (event.arguments[0] === 'boyhousePrivateDialogue' && this.playerDialogueClicks.length < 16)
                this.playerDialogueClicks.push(event.arguments);
        });
        controller.on('update', () => {
            const epoch = this.coordinator.replica.packetEpoch;
            for (const packet of this.playerDialoguePackets.splice(0)) {
                if (epoch && packet.packetEpoch === epoch && this.coordinator.status.phase === 'ready')
                    this.acceptPlayerDialogue(packet, epoch, engine);
            }
            for (const args of this.playerDialogueClicks.splice(0)) this.playerDialogueClick(args, engine);
            const now = Date.now();
            if (now < this.nextSpeakerCheck) return;
            this.nextSpeakerCheck = now + 250;
            const observation = this.observation;
            if (observation && (now >= observation.expires ||
                !engine.observesPlayerDialogue(observation.speaker, observation.epoch))) this.clearObservation();
            const c = this.conversation;
            if (
                c &&
                (now >= c.expires ||
                    engine.playerDialogueCopy(c.local, c.handle, c.epoch) !== c.speaker ||
                    (this.dialogueFocused && (!sp.browser.isVisible() || !sp.browser.isFocused())))
            ) {
                this.reportPlayerDialogue('cancel');
                this.closePlayerDialogue();
            }
        });
        controller.emitter.on('customPacketMessage', event => {
            let packet: unknown;
            try { packet = JSON.parse(event.message.contentJsonDump); } catch { return; }
            if (packet && typeof packet === 'object' && 'customPacketType' in packet &&
                packet.customPacketType === 'boyhouse.helgenCart') {
                if (engine.supportsHelgenCart && cartPackets.length < 64) cartPackets.push(packet as Record<string,unknown>);
                return;
            }
            if (packet && typeof packet === 'object' && 'customPacketType' in packet &&
                packet.customPacketType === 'boyhouse.playerDialogue') {
                const content = packet as Record<string, unknown>;
                if (this.playerDialoguePackets.length < 64) this.playerDialoguePackets.push(content);
                return;
            }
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
            if (!event.isNativeHelgen && !event.isCausedBySkyrimPlatform && network().isConnected()) network().close('Skyrim loaded a world outside the campaign.');
        });
        let lastProgress = '';
        controller.on('tick', () => {
            this.coordinator.advance(false);
            const {version,phase,waiting} = this.coordinator.status;
            const progress = 'World transfer '+version+' '+phase+(waiting ? ', '+waiting : '');
            if (progress !== lastProgress) { this.reportTransition(progress); lastProgress = progress; }
        });
        controller.on('update', () => {
            const before = this.coordinator.status.phase;
            this.coordinator.advance(true);
            if (before !== 'ready' && this.coordinator.status.phase === 'ready')
                controller.emitter.emit('campaignProjectionReady');
            if (this.coordinator.status.phase === 'ready') {
                if (engine.supportsHelgenCart) {
                    const epoch = this.coordinator.replica.packetEpoch;
                    for (const packet of cartPackets.splice(0)) carts.packet(packet,epoch);
                    carts.tick(epoch);
                }
                this.presentPhase(engine);
                this.presentDialogue(engine);
            }
        });
        controller.once('tick', () => {
            if (network().isConnected()) { network().close('The multiplayer client reloaded.'); network().reconnect(); }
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
