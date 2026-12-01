import type { Actor } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';
import type { HelgenSample } from './nativeHelgenPeers';

interface Row { ref:number; base:number; kind:'open'|'death'; branch:number; pos:number[]; }
const rows:Row[] = require('../../../skymp5-server/ts/campaign/nativeHelgenEncounterRefs.json');
const keep = 0x5de24;
interface Observation { before?:boolean; observed:boolean; applied:boolean; next:number; }
const distance = (a:number[],b:number[]) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);

// Skyrim continues to run every quest, actor and door. Only settled, ordinary
// changes to matching placed references are shared across the chosen branch.
export class NativeHelgenEncounter {
    private accepted = new Map<number,Set<number>>();
    private observations = new Map<number,Observation>();
    private branch = 0;
    constructor(private sp:Sp, private send:(kind:string,ref:number,branch:number)=>void) {}
    receive(p:{ref:number;kind:string;branch:number}):void {
        const row=rows.find(r=>r.ref===p.ref);
        if (!row || row.kind!==p.kind || (p.branch!==1 && p.branch!==2) || (row.branch && row.branch!==p.branch)) return;
        let accepted=this.accepted.get(p.branch);
        if (!accepted) this.accepted.set(p.branch,accepted=new Set());
        accepted.add(p.ref);
    }
    forgetWorld():void { this.branch=0; this.observations.clear(); }
    update(player:Actor,s:HelgenSample):void {
        if (s.world!==0 || s.cell!==keep || s.stage<210 || s.stage>=900 || !s.branch) {
            if (this.branch) this.forgetWorld();
            return;
        }
        if (this.branch!==s.branch) { this.forgetWorld(); this.branch=s.branch; }
        const accepted=this.accepted.get(s.branch), now=Date.now();
        for (const row of rows) {
            if ((row.branch && row.branch!==s.branch) || distance(s.pos,row.pos)>2800) continue;
            const ref=this.sp.ObjectReference.from(this.sp.Game.getFormEx(row.ref));
            if (!ref || ref.getFormID()!==row.ref || ref.getBaseObject()?.getFormID()!==row.base ||
                ref.getParentCell()?.getFormID()!==keep || ref.isDisabled() || ref.isDeleted() || !ref.is3DLoaded()) continue;
            let o=this.observations.get(row.ref);
            if (!o) this.observations.set(row.ref,o={observed:false,applied:false,next:0});
            let changed:boolean;
            let apply:()=>void;
            if (row.kind==='open') {
                if (ref.isLocked() || ref.isActivationBlocked()) continue;
                const state=ref.getOpenState();
                if (state!==1 && state!==3) continue; // fully open/closed
                changed=state===1; apply=()=>ref.setOpen(true);
            } else {
                const actor=this.sp.Actor.from(ref);
                const base=actor?.getLeveledActorBase();
                if (!actor || !base || actor.isEssential() || base.isEssential() || base.isProtected()) continue;
                changed=actor.isDead();
                if (!changed && !actor.isHostileToActor(player)) continue;
                apply=()=>actor.kill(null);
            }
            if (accepted?.has(row.ref)) {
                if (changed) o.applied=true;
                if (!o.applied && now>=o.next) { o.next=now+1000; apply(); }
            } else {
                if (o.before===false && changed) o.observed=true;
                if (!changed) o.observed=false;
                if (o.observed && now>=o.next && distance(s.pos,row.pos)<=(row.kind==='open'?360:1800)) {
                    o.next=now+1000; this.send(row.kind,row.ref,s.branch);
                }
            }
            o.before=changed;
        }
    }
}
