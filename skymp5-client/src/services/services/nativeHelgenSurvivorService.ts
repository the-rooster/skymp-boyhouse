import { ClientListener, CombinedController, Sp } from './clientListener';
import type { NativeWorldProjectionService } from './nativeWorldProjectionService';
import { PlayerSpawnService } from './playerSpawnService';

const beforeTheStorm = 0x4e50d;
interface Milestone { quest: number; stage: number; }
interface SaveRequest { key: string; ticket: string; started: number; milestone: Milestone; }

export class NativeHelgenSurvivorService extends ClientListener {
    private ready = false;
    private key?: string;
    private observed?: number;
    private milestone?: Milestone;
    private pending?: SaveRequest;
    private safeSince = 0;
    private nextSample = 0;
    private nextSave = 0;
    private previousSample = 0;

    constructor(private sp: Sp, private controller: CombinedController, private projection: NativeWorldProjectionService) {
        super();
        if (typeof sp.nativeHelgenSurvivor !== 'function') return;
        controller.emitter.on('campaignProjectionReady', () => { this.ready = true; });
        for (const event of ['campaignProjectionPending','gameLoad','connectionAccepted','connectionDisconnect',
            'connectionDenied','connectionFailed'] as const) controller.emitter.on(event, () => this.reset());
        controller.on('preLoadGame', () => this.reset());
        controller.emitter.on('createActorMessage', ({message}) => {
            // Never certify a save taken during the appearance of a peer/copy,
            // even when the corresponding view has not yet reached its first frame.
            if (!message.isMe && (message.refrId === undefined || message.refrId >= 0xff000000)) this.invalidate();
        });
        controller.on('questStage', event => {
            if (!this.key || !this.ready || !event.quest) return;
            const quest = event.quest.getFormID();
            if (quest > 0 && quest < 0x05000000 && quest !== 0x3372b && event.stage > 0 &&
                this.projection.cleanSurvivorWorld) this.record(quest, event.stage);
        });
        controller.on('update', () => {
            try { this.update(); }
            catch (error) {
                this.invalidate();
                this.nextSample = Date.now() + 5000;
                this.log('Waiting to preserve survivor progress: ' + String(error));
            }
        });
    }

    private log(message: string) { this.sp.writeLogs('BoyhouseProjection', String(Date.now()), message); }

    private invalidate() {
        this.safeSince = 0;
        const pending = this.pending;
        this.pending = undefined;
        if (pending) this.sp.nativeHelgenSurvivor(pending.key, 'discard', pending.ticket);
    }

    private reset() {
        this.invalidate();
        this.key = this.observed = this.milestone = undefined;
        this.ready = false;
        this.nextSample = this.nextSave = this.previousSample = 0;
    }

    private record(quest: number, stage: number) {
        if (this.milestone?.quest === quest && this.milestone.stage === stage) return;
        this.milestone = {quest, stage};
        this.safeSince = 0;
    }

    private update() {
        const now = Date.now();
        if (!this.ready || now < this.nextSample) return;
        this.nextSample = now + 250;
        const key = this.controller.lookupListener(PlayerSpawnService).readySurvivorKey;
        if (!key || !this.projection.cleanSurvivorWorld) {
            this.invalidate();
            this.key = this.observed = this.milestone = undefined;
            return;
        }
        const nextQuest = this.sp.Quest.from(this.sp.Game.getFormEx(beforeTheStorm));
        if (!nextQuest) { this.invalidate(); return; }
        const stage = nextQuest.getCurrentStageID();
        if (key !== this.key || this.observed === undefined) {
            this.invalidate();
            this.key = key;
            this.observed = stage;
            this.milestone = undefined;
            return;
        }
        if (stage !== this.observed) {
            if (stage > 0 && nextQuest.isStageDone(stage)) this.record(beforeTheStorm, stage);
            this.observed = stage;
        }
        const milestone = this.milestone;
        if (!milestone) return;
        const player = this.sp.Game.getPlayer();
        const quest = milestone.quest === beforeTheStorm ? nextQuest : this.sp.Quest.from(this.sp.Game.getFormEx(milestone.quest));
        if (!player || !quest?.isStageDone(milestone.stage) || player.isDead() || player.isInCombat() ||
            player.getCombatState() !== 0 || player.getSitState() !== 0 || player.isOnMount() || player.isSwimming() ||
            player.isInKillMove() || player.isBleedingOut() || !(player.getActorValuePercentage('Health') >= 0.65) ||
            this.sp.Utility.isInMenuMode() || this.sp.Ui.isMenuOpen('Loading Menu') || this.sp.Ui.isMenuOpen('Fader Menu') ||
            this.sp.Ui.isMenuOpen('MessageBoxMenu') || !this.sp.Game.isMovementControlsEnabled()) {
            this.invalidate(); return;
        }
        if (this.previousSample < now - 1000) this.safeSince = 0;
        this.previousSample = now;
        const pending = this.pending;
        if (pending) {
            if (this.sp.nativeHelgenSurvivor(key, 'commit', pending.ticket)) {
                this.pending = undefined;
                if (this.milestone === pending.milestone) this.milestone = undefined;
                this.log('Preserved the survivor quest save at quest 0x' + pending.milestone.quest.toString(16) +
                    ', stage ' + pending.milestone.stage + '.');
            } else if (now - pending.started > 20000) this.invalidate();
            return;
        }
        if (!this.safeSince) this.safeSince = now;
        if (now < this.safeSince + 3500 || now < this.nextSave) return;
        this.nextSave = now + 30000;
        const ticket = this.sp.nativeHelgenSurvivor(key, 'save');
        if (ticket) this.pending = {key, ticket, started: now, milestone};
    }
}
