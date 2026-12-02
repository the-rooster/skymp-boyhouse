import { NativeHelgenOverflow } from './nativeHelgenOverflow';
import type { Actor } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';
import { keepOffsetFromActor } from '../sync/movementApply';
import { Appearance, applyAppearance } from '../sync/appearance';

export interface HelgenSample {
    stage: number; branch: number; cell: number; world: number; pos: number[]; rot: number[]; sit: number; completed: boolean;
}
export interface PartyMember { id: number; name: string; }
interface Peer {
    name: string; slot: number; seq: number; seen: number; sample?: HelgenSample; appearance?: Appearance; armor?: number[];
    targetableUntil?:number; reportedBody?:number; label?: number; anchor?: number; ref?: number; handle?: number; applied?: number; base?: number; collisionOff?:boolean; refreshAppearance?:boolean;
}
const prisoners = [0x654f0, 0x654ef, 0x654ee];
const vector = (v: unknown, max: number) => Array.isArray(v) && v.length === 3 &&
    v.every(n => Number.isFinite(n) && Math.abs(n) <= max);
export function validSample(p: HelgenSample): boolean {
    return Number.isInteger(p.stage) && p.stage >= 0 && p.stage <= 1000 &&
        Number.isInteger(p.branch) && p.branch >= 0 && p.branch <= 2 && Number.isSafeInteger(p.cell) && p.cell > 0 && p.cell <= 0xffffff &&
        (p.world === 0x3c || (p.world === 0 && p.cell === 0x5de24)) &&
        Number.isInteger(p.sit) && p.sit >= 0 && p.sit <= 4 && typeof p.completed === 'boolean' &&
        vector(p.pos,250000) && vector(p.rot,360);
}

export class NativeHelgenPeers {
    private peers = new Map<number,Peer>();
    private retiring = new Map<number,number>();
    private visibility?: ReturnType<Sp['getTextsVisibility']>;
    private extra?: NativeHelgenOverflow;
    constructor(private sp: Sp, party: PartyMember[], self: number, overflow=false) {
        if (overflow && party.length>4) this.extra=new NativeHelgenOverflow(sp);
        party.filter(m => m.id !== self).sort((a,b) => a.id-b.id).forEach((m,slot) =>
            this.peers.set(m.id,{name:m.name,slot,seq:0,seen:0}));
    }
    receive(id: number, seq: number, sample: HelgenSample): void {
        const peer = this.peers.get(id);
        if (!peer || !Number.isSafeInteger(seq) || seq <= peer.seq || !validSample(sample)) return;
        peer.seq = seq; peer.seen = Date.now(); peer.sample = sample;
    }
    appearance(id: number, appearance: Appearance, armor?: number[]): void {
        const peer = this.peers.get(id);
        if (peer && appearance && Array.isArray(appearance.headpartIds) &&
            Array.isArray(appearance.options) && Array.isArray(appearance.presets) &&
            Number.isInteger(appearance.raceId) && typeof appearance.name === 'string') {
            const worn = Array.isArray(armor) && armor.length <= 16 ?
                armor.filter(id => Number.isInteger(id) && id > 0 && id <= 0xffffff) : [];
            if (peer.appearance && (JSON.stringify(peer.appearance)!==JSON.stringify(appearance) ||
                JSON.stringify(peer.armor)!==JSON.stringify(worn))) peer.refreshAppearance=true;
            if (!peer.appearance || peer.refreshAppearance)
                this.sp.writeLogs?.('BoyhouseProjection',String(Date.now()),'Received original Helgen party appearance for member '+id+'.');
            peer.appearance=appearance; peer.armor=worn;
        }
    }
    left(id: number): void {
        const peer = this.peers.get(id);
        if (peer) { peer.sample = undefined; peer.seq = 0; }
    }
    forgetWorld(): void {
        this.retiring.clear(); this.extra?.forgetWorld();
        // A native load invalidates every previous reference handle.
        for (const p of Array.from(this.peers.values())) {
            this.unlabel(p); p.ref = p.handle = p.applied = p.base = p.targetableUntil = undefined; p.collisionOff = false; p.sample = undefined; p.seq = 0;
        }
        this.restoreVisibility();
    }
    resetSequences(): void {
        for (const p of Array.from(this.peers.values())) { p.seq = 0; p.sample = undefined; }
    }
    clear(): boolean {
        this.extra?.retire();
        for (const p of Array.from(this.peers.values())) this.hide(p);
        this.restoreVisibility();
        return this.disposed();
    }
    private disposed():boolean {
        for (const [id,handle] of Array.from(this.retiring)) {
            const actor=this.sp.getReferenceHandle(id)===handle ? this.sp.Actor.from(this.sp.Game.getFormEx(id)) : null;
            if (!actor || actor.isDeleted()) this.retiring.delete(id);
        }
        return this.retiring.size===0;
    }
    private restoreVisibility(): void {
        if (this.visibility !== undefined) {
            this.sp.setTextsVisibility(this.visibility); this.visibility = undefined;
        }
    }
    private unlabel(p: Peer): void {
        if (p.label !== undefined) this.sp.destroyText(p.label);
        p.label = p.anchor = undefined;
    }
    private actor(p: Peer): Actor | null {
        if (!p.ref || p.ref < 0xff000000 || !p.handle || this.sp.getReferenceHandle(p.ref) !== p.handle) return null;
        return this.sp.Actor.from(this.sp.Game.getFormEx(p.ref));
    }
    combatMember(ref:number):number {
        for (const [member,p] of Array.from(this.peers))
            if (p.ref===ref && p.sample && Date.now()-p.seen<1500 && this.actor(p)) return member;
        return 0;
    }
    combatBody(member:number):Actor|null {
        const p=this.peers.get(member);
        if (!p?.sample || p.sample.cell!==0x5de24 || p.sample.world!==0 || Date.now()-p.seen>=1500) return null;
        const actor=this.actor(p);
        if (!actor || !actor.is3DLoaded() || actor.isDead()) return null;
        if (!p.targetableUntil) {
            actor.setGhost(false);
            actor.setPlayerTeammate(true,false);
            this.sp.setCollision(actor.getFormID(),true);
        }
        p.targetableUntil=Date.now()+1500;
        return actor;
    }
    private releaseTarget(p:Peer,actor:Actor):void {
        if (!p.targetableUntil) return;
        actor.setPlayerTeammate(false,false);
        actor.setGhost(true);
        this.sp.setCollision(actor.getFormID(),false);
        p.targetableUntil=undefined;
    }
    releaseCombat():void {
        for (const peer of Array.from(this.peers.values())) {
            const actor=peer.targetableUntil && this.actor(peer);
            if (actor) this.releaseTarget(peer,actor);
        }
    }
    private hide(p: Peer): void {
        this.unlabel(p);
        const actor = this.actor(p);
        if (actor) {
            this.releaseTarget(p,actor);
            this.retiring.set(p.ref!,p.handle!);
            actor.clearKeepOffsetFromActor(); actor.disableNoWait(false); void actor.delete();
        }
        p.ref = p.handle = p.applied = p.targetableUntil = undefined; p.collisionOff = false;
    }
    private label(p: Peer, ref: number): void {
        if (p.anchor === ref) return;
        this.unlabel(p);
        if (this.visibility === undefined) {
            this.visibility = this.sp.getTextsVisibility(); this.sp.setTextsVisibility('on');
        }
        p.label = this.sp.createText(0,0,p.appearance?.name || p.name,[1,1,1,0.85]);
        this.sp.setTextRefr(p.label,ref); this.sp.setTextRefrNode(p.label,'NPC Head [Head]');
        this.sp.setTextRefrOffset(p.label,[0,0,12]); p.anchor = ref;
    }
    frame():void {
        if (!this.extra?.active) return;
        const points=new Map(this.extra.frame().map(s=>[s.index,s]));
        for(const p of Array.from(this.peers.values())) {
            if (p.slot<3) continue;
            const point=points.get(p.slot-3);
            if (!point) { if (p.anchor===-1) this.unlabel(p); continue; }
            if (p.anchor!==-1) {
                this.unlabel(p);
                if (this.visibility===undefined) {
                    this.visibility=this.sp.getTextsVisibility(); this.sp.setTextsVisibility('on');
                }
                p.label=this.sp.createText(point.x,point.y,p.appearance?.name||p.name,[1,1,1,0.85]);p.anchor=-1;
            } else if (p.label!==undefined) this.sp.setTextPos(p.label,point.x,point.y);
        }
    }
    update(player: Actor, local: HelgenSample): void {
        if (this.retiring.size) this.disposed();
        if (this.extra) {
            const active = Array.from(this.peers.values()).filter(p=>p.slot>=3 &&
                p.sample?.world===0x3c && p.sample.stage<50 && Date.now()-p.seen<=3000);
            this.extra.update(local.stage,new Set(active.map(p=>p.slot-3)));
        }
        for (const p of Array.from(this.peers.values())) {
            if (p.refreshAppearance) {
                this.hide(p); p.base=undefined; p.refreshAppearance=false;
            }
            const sample = p.sample;
            if (!sample || Date.now()-p.seen > 3000 || sample.world !== local.world ||
                (sample.branch && local.branch && sample.branch !== local.branch) || (!local.world && sample.cell !== local.cell) || (sample.stage < 50) !== (local.stage < 50)) {
                this.hide(p); continue;
            }
            if (local.stage < 50 || (!p.appearance && local.world === 0x3c && local.stage < 150)) {
                // Each original prisoner has real carriage physics and alias
                // scripts; attaching a second body would change the wagon load.
                if (p.slot>=3 && this.extra?.active && local.stage<50) continue;
                const ref = prisoners[p.slot];
                if (ref && this.sp.Actor.from(this.sp.Game.getFormEx(ref))?.is3DLoaded()) this.label(p,ref);
                else this.unlabel(p);
                continue;
            }
            if (p.ref === undefined) this.unlabel(p);
            if (!p.appearance) continue;
            let actor = this.actor(p);
            if (!actor) {
                // A separate actor reference can stream out and rejoin many
                // times while its immutable, generated NPC base stays valid.
                const base = (p.base ? this.sp.ActorBase.from(this.sp.Game.getFormEx(p.base)) : null) ||
                    applyAppearance(p.appearance);
                p.base = base.getFormID();
                actor = this.sp.Actor.from(player.placeAtMe(base,1,false,true));
                if (!actor) continue;
                p.ref = actor.getFormID(); p.handle = this.sp.getReferenceHandle(p.ref);
                if (p.ref < 0xff000000 || !p.handle) { actor.disableNoWait(false); void actor.delete(); continue; }
                this.sp.writeLogs?.('BoyhouseProjection',String(Date.now()),'Created the named Helgen peer '+p.ref.toString(16)+' at original quest stage '+local.stage+'.');
                // Keep peer bodies passive outside a witnessed combat target lease.
                base.setEssential(true);
                actor.setActorValue('AttackDamageMult',0);
                actor.setGhost(true); actor.setRestrained(true); actor.blockActivation(true);
                actor.setActorValue('Aggression',0); actor.setActorValue('Assistance',0);
                actor.setPosition(sample.pos[0],sample.pos[1],sample.pos[2]);
                actor.setAngle(sample.rot[0],sample.rot[1],sample.rot[2]); actor.enableNoWait(false);
                for (const id of p.armor || []) {
                    const armor = this.sp.Armor.from(this.sp.Game.getFormEx(id));
                    if (armor) { actor.addItem(armor,1,true); actor.equipItem(armor,true,true); }
                }
                p.applied = undefined;
            }
            if (p.targetableUntil && (Date.now()>p.targetableUntil || local.cell!==0x5de24)) {
                this.releaseTarget(p,actor);
            }
            if (!actor.is3DLoaded()) { p.collisionOff = false; continue; }
            if (!p.collisionOff) {
                this.sp.setCollision(actor.getFormID(),false);
                p.collisionOff = true;
            }
            this.label(p,actor.getFormID());
            if (p.reportedBody!==actor.getFormID()) {
                p.reportedBody=actor.getFormID();
                this.sp.writeLogs?.('BoyhouseProjection',String(Date.now()),'Displayed loaded named Helgen peer '+p.reportedBody.toString(16)+' at original quest stage '+local.stage+'.');
            }
            if (p.applied === p.seq) continue;
            const [x,y,z] = sample.pos;
            const d = Math.hypot(x-actor.getPositionX(),y-actor.getPositionY(),z-actor.getPositionZ());
            const dx = x - actor.getPositionX(), dy = y - actor.getPositionY();
            const speed = Math.hypot(dx,dy)*4;
            keepOffsetFromActor(actor,{
                runMode: speed < 15 || d > 1024 ? 'Standing' : speed < 175 ? 'Walking' : 'Running',
                direction: Math.atan2(dx,dy)*180/Math.PI - sample.rot[2],
                rot:[sample.rot[0],sample.rot[1],sample.rot[2]],
            },false);
            if (d > 1024) actor.setPosition(x,y,z);
            actor.translateTo(x,y,z,sample.rot[0],sample.rot[1],sample.rot[2],Math.min(1800,Math.max(40,d*4)),360);
            p.applied = p.seq;
        }
    }
}
