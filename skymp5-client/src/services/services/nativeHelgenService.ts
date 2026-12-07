import { NativeHelgenKeepSaves } from '../../campaign/nativeHelgenKeepSaves';
import { NativeHelgenNaming } from '../../campaign/nativeHelgenNaming';
import { isLobbyState } from '../../campaign/lobbyState';
import { NativeHelgenCombat } from '../../campaign/nativeHelgenCombat';
import { NativeHelgenAliasEncounter } from '../../campaign/nativeHelgenAliasEncounter';
import { NativeHelgenEncounter } from '../../campaign/nativeHelgenEncounter';
import { NativeHelgenCheckpoints, captureHelgenCharacter } from '../../campaign/nativeHelgenCheckpoints';
import { HelgenSample, NativeHelgenPeers, PartyMember, PeerGear, validSample } from '../../campaign/nativeHelgenPeers';
import type { Actor } from 'skyrimPlatform';
const {isPeerAction,isPeerFormId} = require('../../../../skymp5-server/ts/campaign/nativeHelgenPeerVisuals');
import { getEquipment } from '../../sync/equipment';
import { getAppearance } from '../../sync/appearance';
import { MsgType } from '../../messages';
import { ClientListener, CombinedController, Sp } from './clientListener';

const channel = 'boyhouse.nativeHelgen';
const key = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
type Offer = {run:string; token:string; checkpointKey:string; self:number; leader:number; party:PartyMember[];
    combatVersion?:number; resume:boolean; checkpoint:number; overflow?:boolean; visualOverflow?:boolean; adoptionAck?:boolean; aliasEncounters?:boolean; namingHeartbeat?:boolean; namingRendezvous?:boolean; namingReleased?:boolean; named?:boolean};
export function validOffer(p: Offer): boolean {
    if (!key(p.run) || !key(p.token) || !key(p.checkpointKey) || typeof p.resume !== 'boolean' ||
        (p.namingRendezvous !== undefined && (p.namingRendezvous !== true || !Array.isArray(p.party) || p.party.length<2 ||
            typeof p.namingReleased !== 'boolean' || typeof p.named !== 'boolean')) ||
        (p.namingHeartbeat !== undefined && (p.namingHeartbeat!==true || p.namingRendezvous!==true)) ||
        (p.aliasEncounters !== undefined && typeof p.aliasEncounters !== 'boolean') ||
        (p.adoptionAck !== undefined && typeof p.adoptionAck !== 'boolean') ||
        !Number.isInteger(p.checkpoint) || p.checkpoint < 0 || p.checkpoint > 4 ||
        !Array.isArray(p.party) || p.party.length < 1 || p.party.length > (p.overflow === true ? 32 : 4) ||
        (p.overflow !== undefined && (p.overflow !== true || p.party.length <= 4 || p.visualOverflow !== true)) ||
        (p.visualOverflow !== undefined && (p.visualOverflow!==true || p.overflow!==true))) return false;
    const ids = new Set<number>();
    for (const m of p.party) {
        if (!m || !Number.isSafeInteger(m.id) || m.id < 1 || m.id > 32 || ids.has(m.id) ||
            typeof m.name !== 'string' || m.name.length > 64) return false;
        ids.add(m.id);
    }
    return ids.has(p.self) && ids.has(p.leader);
}

export class NativeHelgenService extends ClientListener {
    private offer?: Offer;
    private save?: NativeHelgenCheckpoints;
    private peers?: NativeHelgenPeers;
    private encounter?: NativeHelgenEncounter;
    private aliasEncounter?: NativeHelgenAliasEncounter;
    private combat?: NativeHelgenCombat;
    private connected = false;
    private state: 'waiting'|'ready'|'loading'|'playing'|'adopting'|'awaitingEntry'|'error' = 'waiting';
    private liveRun?: string;
    private sequence = 0;
    private nextSample = 0;
    private checkpoint = 0;
    private saved = 0;
    private appearanceSent = false;
    private appearanceAttempts = 0;
    private nextAppearance = 0;
    private nextGear = 0;
    private lastGear?: PeerGear;
    private refreshGearAt = 0;
    private actionSerial = Date.now()*16;
    private named = false;
    private sentCharacter = false;
    private adoptAttempts = 0;
    private nextAdopt = 0;
    private waitForSave = 0;
    private creatorOpen = false;
    private namedHere = false;
    private confirmNamedSave = 0;
    private resuming = false;
    private loadingEscape = false;
    private respawn = false;
    private namePauseBy = 0;
    private squareSaveConfirmed = false;
    private naming: NativeHelgenNaming;
    private keepSaves: NativeHelgenKeepSaves;

    constructor(private sp:Sp, private controller:CombinedController) {
        super();
        sp.hooks?.sendAnimationEvent?.add({
            enter: ctx => { if (this.combat && !this.combat.animationAllowed(ctx.selfId,ctx.animEventName)) ctx.animEventName=''; },
            leave: ctx => {
                if (!ctx.animationSucceeded) return;
                this.combat?.animationSent(ctx.selfId,ctx.animEventName);
                if (ctx.selfId !== 0x14 || this.state !== 'playing' || !this.connected || !this.offer ||
                    this.offer.party.length < 2 || !isPeerAction(ctx.animEventName)) return;
                const offer=this.offer, name=ctx.animEventName, at=Date.now();
                // A hook can run on the animation thread. Send on the game update,
                // discarding events that belonged to a previous load or session.
                this.controller.once('update',()=>{
                    if (this.connected && this.state==='playing' && this.offer===offer && Date.now()-at<500)
                        this.send('action',{id:++this.actionSerial,name});
                });
            }
        });
        this.keepSaves = new NativeHelgenKeepSaves(sp);
        this.naming = new NativeHelgenNaming(sp,()=>this.send('named'));
        controller.emitter.on('connectionAccepted', () => {
            this.connected = true; this.offer = undefined; this.sequence = 0; this.peers?.resetSequences();
        });
        for (const e of ['connectionFailed','connectionDisconnect','connectionDenied'] as const)
            controller.emitter.on(e, () => { this.connected = false; this.offer = undefined; this.peers?.releaseCombat(); this.combat?.reset(); this.naming.stop(); });
        controller.emitter.on('customPacketMessage', ({message}) => {
            if (!this.connected) return;
            let p;
            try { p = JSON.parse(message.contentJsonDump); } catch { return; }
            const self = p?.self;
            // An import can commit just before its final acknowledgement loses
            // the connection. Enrolled newcomers get a renewed offer instead
            // of a lobby. Only a returning self on the new socket exits here.
            if (!this.offer && this.liveRun && this.state === 'awaitingEntry' && p?.version === 1 &&
                p.customPacketType === 'boyhouse.lobby' && p.op === 'state' && isLobbyState(p) &&
                p.nativeHelgen === true && p.players.some(m=>m.id===self && m.wagonOnboarding===false)) {
                this.reset(); this.active(false);
                return;
            }
            if (p?.customPacketType !== channel || p.version !== 1) return;
            try { this.packet(p); } catch (error) { this.fail(error); }
        });
        controller.on('tick', () => {
            try { this.tick(); } catch (error) { this.fail(error); }
        });
        controller.on('preLoadGame', () => { this.peers?.forgetWorld(); this.combat?.reset(); this.encounter?.forgetWorld(); this.aliasEncounter?.forgetWorld();
            if (this.naming.gamePaused) this.naming.stop(); });
        controller.on('deathStart', e => {
            if (this.liveRun && this.state === 'playing' && e.actorDying?.getFormID() === 0x14) this.respawn = true;
        });
        controller.emitter.on('gameLoad', e => {
            if (!e.isNativeHelgen) {
                if (this.offer || this.liveRun) { this.reset(); this.active(false); }
                return;
            }
            if (this.state !== 'loading' || !this.offer) return;
            this.liveRun = this.offer.run; this.state = 'playing';
            this.creatorOpen = this.namedHere = false; this.namePauseBy = 0; this.squareSaveConfirmed = this.resuming;
            this.named = this.resuming; // Only post-naming milestones write our managed save slots.
            this.saved = this.loadingEscape ? 4 : 0;
            this.keepSaves.reset(this.resuming);
            this.loadingEscape = false;
            this.respawn = false;
            this.log('Skyrim loaded the original Helgen campaign.');
        });
        controller.on('menuOpen', e => {
            if (this.liveRun && e.name === 'RaceSex Menu') this.creatorOpen = true;
        });
        controller.on('menuClose', e => {
            if (this.liveRun && this.creatorOpen && e.name === 'RaceSex Menu') {
                this.creatorOpen = false; this.named = this.namedHere = true;
                this.namePauseBy = Date.now()+2000; this.nextSample=0;
            }
        });
        controller.on('update', () => {
            try { this.combat?.update(); this.update(); } catch (error) { this.fail(error); }
        });
    }

    private log(message:string): void {
        this.sp.writeLogs('BoyhouseProjection',String(Date.now()),message);
    }
    private active(value:boolean): void {
        this.sp.storage.boyhouseNativeHelgenActive = value;
        this.controller.emitter.emit('nativeHelgenChanged',value);
    }
    private send(op:string,fields:Record<string,unknown> = {}): void {
        const s = this.offer;
        if (!s || !this.connected) return;
        this.controller.emitter.emit('sendMessage',{message:{t:MsgType.CustomPacket,
            contentJsonDump:JSON.stringify({customPacketType:channel,version:1,run:s.run,token:s.token,op,...fields})},
            reliability:op === 'observe' ? 'unreliable' : 'reliable'});
    }
    private fail(error:unknown): void {
        if (this.state === 'error') return;
        this.state = 'error'; this.naming.stop();
        const reason = 'Helgen could not continue. '+String(error);
        this.log(reason); this.sp.printConsole(reason);
        this.controller.once('update', () => this.sp.Debug.notification(reason));
    }
    private reset(): void {
        this.naming.stop(); this.keepSaves.reset(false);
        this.offer = this.liveRun = undefined; this.save = undefined;
        this.combat = this.encounter = this.aliasEncounter = undefined;
        this.state = 'waiting'; this.checkpoint = this.saved = this.waitForSave = 0;
        this.creatorOpen = this.namedHere = this.squareSaveConfirmed = false; this.confirmNamedSave = this.namePauseBy = 0;
        this.sentCharacter = this.named = this.appearanceSent = false;
        this.loadingEscape = this.respawn = false;
        delete this.sp.storage.boyhouseNativeHelgenExpected;
    }
    private packet(p:any): void {
        if (p.op === 'offer') {
            if (p.overflow===true && (this.sp.settings['skymp5-client']['campaign-native-helgen-overflow']!==true ||
                typeof this.sp.updateNativeHelgenVisuals!=='function')) return;
            if (!validOffer(p) || (this.offer && this.offer.run !== p.run) ||
                (this.liveRun && this.liveRun !== p.run)) return;
            if (this.offer?.token === p.token) return;
            if (p.namingRendezvous && typeof this.sp.setNativeHelgenNamingPause !== 'function') return;
            this.naming.configure(p.namingRendezvous===true,p.namingReleased===true);
            this.offer = p; this.sequence = 0; this.state = 'waiting';
            this.checkpoint = p.checkpoint; this.appearanceSent = false; this.sentCharacter = false;
            this.appearanceAttempts = this.nextAppearance = 0;
            this.lastGear=undefined; this.nextGear=this.refreshGearAt=0;
            this.adoptAttempts = this.nextAdopt = 0;
            if (p.aliasEncounters===true && typeof this.sp.resolveNativeHelgenEnemy==='function') {
                this.aliasEncounter ??= new NativeHelgenAliasEncounter(this.sp,(alias,branch)=>this.send('encounter',{kind:'death',alias,branch}));
            } else this.aliasEncounter=undefined;
            this.save = new NativeHelgenCheckpoints(this.sp,p.checkpointKey);
            if (!this.liveRun) {
                this.peers = new NativeHelgenPeers(this.sp,p.party,p.self,p.overflow===true);
                this.encounter = new NativeHelgenEncounter(this.sp,(kind,ref,branch) => this.send('encounter',{kind,ref,branch}));
            }
            this.combat = p.combatVersion===1 && p.party.length>1 && this.peers && p.aliasEncounters &&
                typeof this.sp.setNativeHelgenCombatTarget==='function' ?
                new NativeHelgenCombat(this.sp,p.self,this.peers) : undefined;
            this.active(true);
            return;
        }
        if (!this.offer || p.run !== this.offer.run || p.token !== this.offer.token) return;
        if (p.op === 'start' && this.state === 'ready') {
            if (this.liveRun === p.run) { this.state = 'playing'; return; }
            this.loadingEscape = this.offer.resume && this.offer.checkpoint === 4 && this.save!.escapeAvailable();
            this.resuming = this.loadingEscape || (this.offer.resume && this.save!.available());
            this.sp.storage.boyhouseNativeHelgenExpected = this.resuming ? 'checkpoint' : 'new';
            this.state = 'loading';
            this.sp.browser.setFocused(false); this.sp.browser.setVisible(false);
            (this.sp as Sp & {blockPapyrusEvents(block:boolean):void}).blockPapyrusEvents(false);
            const started = this.loadingEscape ? this.sp.nativeHelgenCheckpoint(this.offer.checkpointKey,'loadEscape') :
                this.resuming ? this.save!.resume() : this.sp.nativeHelgenMainMenu(true);
            if (!started)
                throw Error('Skyrim could not start its New Game menu or load the Helgen checkpoint.');
            this.log(this.resuming ? 'Loading local Helgen checkpoint.' : 'Starting Skyrim New Game from the title menu.');
        } else if (p.op === 'namedPending' && this.offer.namingHeartbeat===true) this.naming.pending();
        else if (p.op === 'namedRelease' && this.offer.namingRendezvous) this.naming.release();
        else if (p.op === 'peer') this.peers?.receive(p.peer,p.seq,p);
        else if (p.op === 'peerAppearance') this.peers?.appearance(p.peer,p.appearance,p.armor,p.gear);
        else if (p.op === 'peerGear') this.peers?.equipment(p.peer,p.gear);
        else if (p.op === 'peerAction' && this.state==='playing' && isPeerAction(p.name)) {
            const offer=this.offer, at=Date.now();
            this.controller.once('update',()=>{
                if (this.connected && this.offer===offer && this.state==='playing' && Date.now()-at<500)
                    this.peers?.action(p.peer,p.id,p.name);
            });
        }
        else if (p.op === 'combatState') this.combat?.receive(p,this.sequence);
        else if (p.op === 'encounterState') {
            if (p.alias !== undefined) this.aliasEncounter?.receive(p);
            else this.encounter?.receive(p);
        }
        else if (p.op === 'peerLeft') this.peers?.left(p.peer);
        else if (p.op === 'checkpoint' && Number.isInteger(p.checkpoint) && p.checkpoint >= this.checkpoint && p.checkpoint <= 4)
            this.checkpoint = p.checkpoint;
        else if (p.op === 'adopt' && p.self === this.offer.self && this.sentCharacter && this.state === 'playing') {
            this.state = 'adopting';
        } else if (this.state === 'awaitingEntry' && p.self === this.offer.self && this.offer.adoptionAck) {
            if (p.op === 'entered') this.finishAdoption();
            else if (p.op === 'adoptFailed') {
                const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(this.adoptAttempts-1,4)));
                const reason = String(p.message || 'The server could not finish importing this character.').slice(0,250);
                this.log('Helgen character import will retry. '+reason);
                if (this.adoptAttempts === 1)
                    this.controller.once('update', () => this.sp.Debug.notification('Your Helgen save is ready. Retrying shared world entry.'));
                this.nextAdopt = Date.now()+delay;
                this.state = 'adopting';
            } else if (p.op === 'error') this.fail(p.message || 'The server rejected the Helgen handoff.');
        }
        else if (p.op === 'appearanceRejected') {
            this.appearanceSent = false;
            this.nextAppearance = Date.now()+2000;
            this.log('The party could not display this appearance. '+String(p.message || ''));
        }
        else if (p.op === 'error') this.fail(typeof p.message === 'string' ? p.message : 'The server rejected the Helgen handoff.');
    }
    private publishGear(player:Actor, now:number):void {
        if (now<this.nextGear) return;
        this.nextGear=now+500;
        try {
            const equipment=getEquipment(player,0);
            const worn=new Set<number>(),left=new Set<number>();
            for (const entry of equipment.inv.entries) {
                if ((!entry.worn && !entry.wornLeft) || entry.count<=0 || !isPeerFormId(entry.baseId)) continue;
                const form=this.sp.Game.getFormEx(entry.baseId);
                if (!this.sp.Armor.from(form) && !this.sp.Weapon.from(form) && !this.sp.Ammo.from(form) && !this.sp.Light.from(form)) continue;
                if (entry.worn) worn.add(entry.baseId);
                if (entry.wornLeft) left.add(entry.baseId);
            }
            const gear={worn:Array.from(worn).sort((a,b)=>a-b),left:Array.from(left).sort((a,b)=>a-b),
                leftSpell:isPeerFormId(equipment.leftSpell) ? equipment.leftSpell! : 0,
                rightSpell:isPeerFormId(equipment.rightSpell) ? equipment.rightSpell! : 0};
            if (now>=this.refreshGearAt || JSON.stringify(gear)!==JSON.stringify(this.lastGear)) {
                this.send('gear',{gear}); this.lastGear=gear; this.refreshGearAt=now+5000;
            }
        } catch {
            // Outfit/stack changes can temporarily give inconsistent counts.
            // Keep the previous visual snapshot and re-read after the transition.
        }
    }
    private tick(): void {
        this.naming.tick();
        if (!this.offer || this.state !== 'waiting') return;
        if (!this.liveRun && !this.sp.nativeHelgenMainMenu(false)) return;
        this.state = 'ready'; this.send('ready');
    }
    private finishAdoption(): void {
        // Before the first normal self baseline is handled on this network tick.
        this.sp.storage.boyhouseAdoptNativeHelgen = true;
        this.active(false); this.reset();
    }
    private update(): void {
        if (this.state === 'adopting') {
            if (!this.connected || !this.offer || Date.now()<this.nextAdopt || this.peers?.clear() === false) return;
            this.peers = undefined;
            ++this.adoptAttempts;
            if (this.offer.adoptionAck) {
                this.state = 'awaitingEntry';
                this.send('adopted');
            } else {
                this.send('adopted');
                this.finishAdoption();
            }
            return;
        }
        if (!this.offer || !this.connected || this.state !== 'playing') {
            if (!this.connected) this.peers?.clear();
            return;
        }
        if (this.naming.gamePaused) return;
        this.peers?.frame(); // Display interpolation follows native frames, independently of network samples.
        if (this.respawn) {
            this.respawn = false;
            if (this.save!.available()) {
                this.sp.storage.boyhouseNativeHelgenExpected = 'checkpoint';
                this.state = 'loading'; this.resuming = true;
                if (!this.save!.resume()) throw Error('Skyrim could not restore the Helgen checkpoint after death.');
                return;
            }
        }
        const now = Date.now();
        if (now < this.nextSample || this.sp.Ui.isMenuOpen('Loading Menu') || this.sp.Ui.isMenuOpen('Main Menu')) return;
        this.nextSample = now+250;
        if (this.confirmNamedSave && now>=this.confirmNamedSave) {
            if (this.save!.available()) {
                this.confirmNamedSave=0; this.squareSaveConfirmed=true;
                this.log('Confirmed the local named Helgen square save.');
            } else this.confirmNamedSave=now+1000;
        }
        const player = this.sp.Game.getPlayer();
        const quest = this.sp.Quest.from(this.sp.Game.getFormEx(0x3372b));
        if (!player || !quest || !player.is3DLoaded()) return;
        const sample:HelgenSample = {stage:quest.getCurrentStageID(),completed:quest.isCompleted(),
            branch:quest.isStageDone(210) ? 1 : quest.isStageDone(220) ? 2 : 0,
            cell:player.getParentCell()?.getFormID() || 0,world:player.getWorldSpace()?.getFormID() || 0,
            pos:[player.getPositionX(),player.getPositionY(),player.getPositionZ()],
            rot:[player.getAngleX(),player.getAngleY(),player.getAngleZ()],sit:player.getSitState()};
        if (!validSample(sample)) return;
        const combat=this.combat?.sample(player,quest,sample);
        this.send('observe',{seq:++this.sequence,...sample,drawn:player.isWeaponDrawn(),...(combat?.length ? {combat} : {})});
        if (this.naming.shouldWait && this.named && sample.stage >= 75 && !this.sp.Ui.isMenuOpen('RaceSex Menu') &&
            !this.sp.Ui.isMenuOpen('MessageBoxMenu')) {
            const square=sample.stage===75 && sample.sit===0 && sample.world===0x3c;
            // At first naming, let the regular save retire peer bodies and
            // confirm the .ess before freezing. A slow disk cannot stall the
            // original scene while waiting for the party rendezvous to start.
            if (!square || this.squareSaveConfirmed || !this.namePauseBy || now>=this.namePauseBy) {
                if (!this.squareSaveConfirmed && this.confirmNamedSave && this.saved===1) {
                    this.saved=0; this.confirmNamedSave=0;
                }
                this.naming.named(square);
                if (this.naming.gamePaused) return;
            }
        }
        this.encounter?.update(player,sample);
        this.aliasEncounter?.update(player,quest,sample);
        if (this.named && this.offer.party.length>1) this.publishGear(player,now);
        if (this.named && !this.appearanceSent && this.appearanceAttempts<3 && now>=this.nextAppearance &&
            !this.sp.Ui.isMenuOpen('RaceSex Menu') && !this.sp.Ui.isMenuOpen('MessageBoxMenu')) {
            ++this.appearanceAttempts; this.nextAppearance=now+2000;
            try {
                const armor=this.lastGear?.worn.filter(id=>this.sp.Armor.from(this.sp.Game.getFormEx(id))).slice(0,16) ?? [];
                this.send('appearance',{appearance:getAppearance(player),armor});
                this.appearanceSent = true;
            } catch (error) {
                // Peers can still follow the original prisoner. The local
                // campaign and its saves run independently of this cosmetic.
                this.log('Could not read the appearance for party peers. '+String(error));
            }
        }
        // A local .ess contains actual quest aliases, inventory and Havok.
        // Never serialize a moving wagon, or ephemeral peer references.
        const namedSquare = this.namedHere && this.checkpoint >= 2 && sample.stage === 75 &&
            sample.sit === 0 && sample.world === 0x3c;
        let milestone = 0;
        if (namedSquare) milestone = 1;
        else if (this.checkpoint === 2 && this.named && sample.sit === 0 && sample.stage >= 150 &&
            sample.stage < 200 && sample.world === 0x3c) milestone = 2;
        else if (this.checkpoint === 4 && sample.completed && sample.world === 0x3c) milestone = 4;
        if (this.keepSaves.update(player,quest,sample,this.checkpoint,this.save!,()=>this.peers?.clear()!==false)) return;
        if (milestone > this.saved && !this.sp.Utility.isInMenuMode() &&
            !this.sp.Ui.isMenuOpen('RaceSex Menu') && !this.sp.Ui.isMenuOpen('MessageBoxMenu') &&
            (namedSquare || this.sp.Game.isMovementControlsEnabled())) {
            // The original square still locks movement. It is safe to save
            // immediately on foot after naming, once all peer replicas retire.
            if (this.peers && !this.peers.clear()) return;
            if (milestone === 4) this.save!.saveEscape();
            else this.save!.save();
            this.saved = milestone; this.waitForSave = now+1500;
            if (milestone === 1) this.confirmNamedSave=now+500;
            this.log('Queued native Helgen checkpoint at quest stage '+sample.stage+'.');
            return;
        }
        if (now < this.waitForSave) return;
        this.waitForSave = 0;
        if (this.checkpoint === 4 && this.saved === 4 && sample.completed && !this.sentCharacter) {
            if (!this.save!.escapeAvailable()) return;
            this.send('escape',{character:captureHelgenCharacter(player)}); this.sentCharacter = true; return;
        }
        if (!this.sentCharacter) this.peers?.update(player,sample);
    }
}
