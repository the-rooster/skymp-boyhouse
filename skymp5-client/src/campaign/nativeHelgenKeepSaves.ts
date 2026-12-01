import type { Actor, Quest } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';
import type { HelgenSample } from './nativeHelgenPeers';
import type { NativeHelgenCheckpoints } from './nativeHelgenCheckpoints';

const keep=0x5de24;
const milestones=[800,650,500,400,300];

// Alternate the same two native VM snapshots already used before entering
// the Keep. A new slot counts only when the engine finishes writing it.
export class NativeHelgenKeepSaves {
    private committed=0;
    private restoring=false;
    private legacySaved=false;
    private candidate=0;
    private safeSince=0;
    private sampled=0;
    private nextAttempt=0;
    private pending?:{stage:number;previous:string;queued:number;poll:number};

    constructor(private sp:Sp) {}
    reset(restoring:boolean):void {
        this.committed=this.candidate=this.sampled=this.safeSince=this.nextAttempt=0;
        this.pending=undefined; this.restoring=restoring; this.legacySaved=false;
    }
    update(player:Actor,quest:Quest,s:HelgenSample,witness:number,save:NativeHelgenCheckpoints,retire:()=>boolean):boolean {
        const now=Date.now(),inside=s.cell===keep && s.world===0 && !!s.branch && s.stage>=210 && s.stage<900;
        const stage=inside ? milestones.find(m=>s.stage===m || quest.isStageDone(m)) || 210 : 0;
        if (this.restoring) {
            // This settled player already came from this precise native save.
            // Do not overwrite the other copy merely because it was loaded.
            this.committed=stage; this.restoring=false;
        }
        if (this.pending) {
            const p=this.pending;
            if (now<p.poll) return inside;
            p.poll=now+750;
            const generation=save.revision();
            if (generation && generation!==p.previous) {
                this.committed=p.stage; this.pending=undefined;
                this.sp.writeLogs('BoyhouseProjection',String(now),'Confirmed native Helgen Keep checkpoint '+p.stage+'.');
            } else if (now-p.queued>=12000) {
                this.pending=undefined; this.candidate=0; this.nextAttempt=now+3000;
                this.sp.writeLogs('BoyhouseProjection',String(now),'Keep save not confirmed. Waiting for another safe opportunity.');
            } else return inside;
        }
        if (this.legacySaved || !inside || witness!==3 || stage<=this.committed) { this.candidate=0; return false; }
        const health=player.getActorValuePercentage('Health');
        const safe=s.sit===0 && !player.isDead() && !player.isBleedingOut() && !player.isOnMount() &&
            !player.isInKillMove() && !player.isSwimming() && player.getCombatState()===0 && !player.isInCombat() &&
            Number.isFinite(health) && health>=0.65 && !this.sp.Utility.isInMenuMode() &&
            !this.sp.Ui.isMenuOpen('Loading Menu') && !this.sp.Ui.isMenuOpen('Fader Menu') &&
            !this.sp.Ui.isMenuOpen('MessageBoxMenu') && this.sp.Game.isMovementControlsEnabled();
        if (!safe) { this.candidate=0; return false; }
        const guide=this.sp.Actor.from(this.sp.Game.getFormEx(s.branch===1?0x2bfa2:0x2bf9e));
        if (guide?.getParentCell()?.getFormID()===keep && guide.is3DLoaded() && guide.isInCombat() &&
            Math.hypot(guide.getPositionX()-s.pos[0],guide.getPositionY()-s.pos[1],guide.getPositionZ()-s.pos[2])<1500) {
            this.candidate=0; return false;
        }
        if (this.candidate!==stage || now-this.sampled>900) { this.candidate=stage; this.safeSince=now; }
        this.sampled=now;
        if (now<this.safeSince+2250 || now<this.nextAttempt) return false;
        const generation=save.revision();
        if (generation===undefined && this.committed) { this.legacySaved=true; return false; }
        if (!retire()) return true;
        save.save();
        this.nextAttempt=now+15000;
        if (generation===undefined) this.legacySaved=true; // One safe entrance save for older clients.
        else this.pending={stage,previous:generation,queued:now,poll:now+500};
        this.sp.writeLogs('BoyhouseProjection',String(now),'Queued native Helgen Keep checkpoint '+stage+' at quest stage '+s.stage+'.');
        return true;
    }
}

