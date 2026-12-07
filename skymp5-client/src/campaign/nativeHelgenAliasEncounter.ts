import type { Actor, Quest } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';
import type { HelgenSample } from './nativeHelgenPeers';

interface Enemy { alias:number; base:number; branch:number; }
interface Fight { id:number; handle:number; engaged:boolean; reported:boolean; requested:boolean; confirmed:boolean; next:number; }

const enemies:Enemy[] = require('../../../skymp5-server/ts/campaign/nativeHelgenEncounterAliases.json');
const keep=0x5de24, mq101=0x3372b, gate=[16,4736,395];
const guides=[0,0x2bfa2,0x2bf9e]; // Hadvar, Ralof
const inRoom=(p:number[])=>Math.abs(p[2]-gate[2])<=280 && Math.hypot(p[0]-gate[0],p[1]-gate[1])<=2200;

// Each game creates its own soldiers. Their only cross-client identity is
// the authored alias on MQ101. Neither native FF numbers nor actors supplied
// by the other player's packet can select a local actor.
export class NativeHelgenAliasEncounter {
    private accepted=new Set<number>();
    private fights=new Map<number,Fight>();
    constructor(private sp:Sp,private send:(alias:number,branch:number)=>void) {}
    receive(p:{alias:number;branch:number;kind:string;ref?:unknown}):void {
        if (p.ref!==undefined || p.kind!=='death' || !enemies.some(r=>r.alias===p.alias && r.branch===p.branch)) return;
        this.accepted.add(p.alias);
    }
    forgetWorld():void { this.fights.clear(); }

    update(player:Actor,quest:Quest,s:HelgenSample):void {
        if (s.world!==0 || s.cell!==keep || s.stage<250 || s.stage>=300 || !inRoom(s.pos) ||
            (s.branch!==1 && s.branch!==2) || quest.getFormID()!==mq101 ||
            quest.isStageDone(300)) return;
        const armed=quest.isStageDone(270) || quest.isStageDone(272);
        if (!armed && s.stage!==250) return;
        const guideId=guides[s.branch], guide=this.sp.Actor.from(this.sp.Game.getFormEx(guideId));
        if (!guide || guide.getFormID()!==guideId || guide.getParentCell()?.getFormID()!==keep) return;
        const now=Date.now();
        for (const row of enemies) {
            if (row.branch!==s.branch) continue;
            const id=this.sp.resolveNativeHelgenEnemy(row.alias);
            if (!id || id<0xff000000 || id>=0xffffffff) continue;
            const actor=this.sp.Actor.from(this.sp.Game.getFormEx(id));
            if (!actor || actor.getFormID()!==id || actor.getBaseObject()?.getFormID()!==row.base ||
                actor.getParentCell()?.getFormID()!==keep || actor.isDeleted() || actor.isDisabled() || !actor.is3DLoaded()) continue;
            const handle=this.sp.getReferenceHandle(id), base=actor.getLeveledActorBase();
            if (!handle || !base || actor.isEssential() || base.isEssential() || base.isProtected()) continue;
            const pos=[actor.getPositionX(),actor.getPositionY(),actor.getPositionZ()];
            if (!inRoom(pos) || Math.hypot(pos[0]-s.pos[0],pos[1]-s.pos[1],pos[2]-s.pos[2])>1800) continue;
            let fight=this.fights.get(row.alias);
            if (!fight || fight.id!==id || fight.handle!==handle) {
                fight={id,handle,engaged:false,reported:false,requested:false,confirmed:false,next:0}; this.fights.set(row.alias,fight);
            }
            const dead=actor.isDead();
            if (!dead && actor.isInCombat()) {
                const target=actor.getCombatTarget()?.getFormID();
                if (target===0x14 || target===guideId || guide.getCombatTarget()?.getFormID()===id ||
                    actor.isHostileToActor(guide) || actor.isHostileToActor(player)) fight.engaged=true;
            }
            if (now<fight.next) continue;
            if (this.accepted.has(row.alias)) {
                // Keep early combat observable, but don't fire the native
                // death script before this player's fight has been armed.
                if (!fight.engaged || !armed) continue;
                if (!dead) {
                    if (!fight.requested) this.sp.writeLogs('BoyhouseProjection',String(now),'Applying shared Helgen defeat on original alias '+row.alias+' ('+id.toString(16)+').');
                    fight.requested=true; fight.next=now+1000; actor.kill(null);
                } else if (fight.requested && !fight.confirmed) {
                    fight.confirmed=true;
                    this.sp.writeLogs('BoyhouseProjection',String(now),'Observed the native death after party replay on alias '+row.alias+'.');
                }
            } else if (dead && fight.engaged) {
                if (!fight.reported) this.sp.writeLogs('BoyhouseProjection',String(now),'Observed the original Helgen fight death on alias '+row.alias+'.');
                fight.reported=true; fight.next=now+1000; this.send(row.alias,s.branch);
            }
        }
    }
}

