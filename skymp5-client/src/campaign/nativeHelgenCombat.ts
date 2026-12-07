import type {Actor, Quest} from 'skyrimPlatform';
import type {Sp} from '../services/services/clientListener';
import type {HelgenSample, NativeHelgenPeers} from './nativeHelgenPeers';
import {getMaximumActorValue} from '../sync/actorvalues';

interface Row { actor:number; base:number; branch:number; pos?:number[] }
interface Attack {id:number; name:string}
interface Reading { actor:number; target:number; health:number; engaged?:boolean; pos?:number[]; yaw?:number; attacks?:Attack[] }
const swing=/^(?:(?:attack(?:Power)?Start|bashStart|(?:cross)?bowAttackStart)[a-z0-9_]{0,26}|(?:cross)?bowRelease)$/i;
interface Decision extends Reading { owner:number; members?:number[] }
const aliases:{alias:number;base:number;branch:number}[] = require('../../../skymp5-server/ts/campaign/nativeHelgenEncounterAliases.json');
const placed:{ref:number;base:number;branch:number;kind:string;pos:number[]}[] = require('../../../skymp5-server/ts/campaign/nativeHelgenEncounterRefs.json');
const rows:Row[] = [...aliases.map(r=>({...r,actor:-r.alias})),
    ...placed.filter(r=>r.kind==='death').map(r=>({...r,actor:r.ref}))];
const guideIds=[0,0x2bfa2,0x2bf9e];
const keep=0x5de24;
const near=(a:number[],b:number[],limit:number)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])<=limit;

export class NativeHelgenCombat {
    private decisions = new Map<number,Decision>();
    private retries = new Map<number,{handle:number; target:number; at:number}>();
    private actors = new Map<number,{key:number;handle:number}>();
    private controlled = new Map<number,{
        owner:number;target:number;actorId:number;actorHandle:number;targetId:number;targetHandle:number
    }>();
    private attacks = new Map<number,{id:number;name:string;at:number}[]>();
    private played = new Map<number,{owner:number;id:number}>();
    private replays = new Map<number,{handle:number;name:string;until:number}[]>();
    private nextAttack = Date.now()*16;
    private sequence = 0;
    private received = 0;
    private branch = 0;
    constructor(private sp:Sp,private self:number,private peers:NativeHelgenPeers) {}
    update():void {
        if (Date.now()-this.received>1250) return;
        // The vanilla target selector runs between network samples. Reconcile
        // its current choice on game frames throughout the active decision.
        this.controlled.forEach((control,key) => {
            const decision=this.decisions.get(key);
            if (decision && decision.owner===control.owner && decision.target===control.target)
                this.sp.setNativeHelgenCombatTarget(control.actorId,control.actorHandle,control.targetId,control.targetHandle);
        });
    }
    animationAllowed(id:number,name:string):boolean {
        if (!swing.test(name)) return true;
        const entry=this.actors.get(id);
        if (!entry || this.sp.getReferenceHandle(id)!==entry.handle || Date.now()-this.received>1250) return true;
        const decision=this.decisions.get(entry.key);
        const control=this.controlled.get(entry.key);
        if (!decision || !control || decision.owner!==control.owner || decision.target!==control.target) return true;
        const permits=this.replays.get(id);
        const index=permits?.findIndex(p=>p.handle===entry.handle && p.name===name && p.until>=Date.now());
        if (permits && index!==undefined && index>=0) {
            permits.splice(index,1);
            if (!permits.length) this.replays.delete(id);
            return true;
        }
        return false;
    }
    animationSent(id:number,name:string):void {
        const entry=this.actors.get(id),now=Date.now();
        if (!entry || !swing.test(name) || this.sp.getReferenceHandle(id)!==entry.handle) return;
        const d=this.decisions.get(entry.key);
        if (d && d.owner!==this.self && now-this.received<=1250) return;
        const recent=(this.attacks.get(entry.key)||[]).filter(a=>now-a.at<650).slice(-5);
        recent.push({id:++this.nextAttack,name,at:now}); this.attacks.set(entry.key,recent);
    }
    receive(packet:{branch:number;seq:number;states:Decision[]},sent:number):void {
        if (packet.branch!==this.branch || !Number.isSafeInteger(packet.seq) || packet.seq<=this.sequence ||
            packet.seq>sent || sent-packet.seq>4 || !Array.isArray(packet.states) || packet.states.length>rows.length) return;
        this.sequence=packet.seq; this.received=Date.now(); this.decisions.clear();
        for (const d of packet.states) {
            if (d && Number.isInteger(d.owner) && d.owner>0 && d.owner<=32 && Number.isInteger(d.target) &&
                (d.target===guideIds[this.branch] || (d.target>=0 && d.target<=32)) &&
                Number.isFinite(d.health) && d.health>0 && d.health<=1 && rows.some(r=>r.actor===d.actor))
                this.decisions.set(d.actor,d);
        }
    }
    reset():void { this.sequence=this.received=this.branch=0; this.decisions.clear(); this.retries.clear(); this.actors.clear(); this.controlled.clear(); this.attacks.clear(); this.played.clear(); this.replays.clear(); }
    sample(player:Actor,quest:Quest,s:HelgenSample):Reading[] {
        const result:Reading[]=[];
        if (s.branch!==this.branch) this.reset();
        if (s.world!==0 || s.cell!==keep || s.stage<210 || s.stage>=900 || !guideIds[s.branch]) {
            this.reset(); return result;
        }
        this.branch=s.branch; this.actors.clear(); this.controlled.clear();
        const guide=guideIds[s.branch], now=Date.now();
        // Both soldiers are already live during stage 250. The later quest
        // witnesses gate permanent death receipts, not ordinary combat AI.
        const barracks=s.stage>=250 && s.stage<300 && !quest.isStageDone(300) && near(s.pos,[16,4736,395],2200);
        for (const row of rows) {
            if (row.branch && row.branch!==s.branch) continue;
            if (row.pos ? !near(s.pos,row.pos,3200) : !barracks) continue;
            const id=row.actor>0 ? row.actor : this.sp.resolveNativeHelgenEnemy(-row.actor);
            if (!id || (row.actor<0 && id<0xff000000)) continue;
            const actor=this.sp.Actor.from(this.sp.Game.getFormEx(id));
            if (!actor || actor.getFormID()!==id || actor.getBaseObject()?.getFormID()!==row.base ||
                actor.getParentCell()?.getFormID()!==keep || actor.isDeleted() || actor.isDisabled() ||
                !actor.is3DLoaded() || actor.isDead()) continue;
            const pos=[actor.getPositionX(),actor.getPositionY(),actor.getPositionZ()];
            if (!near(pos,s.pos,2000)) continue;
            const health=actor.getActorValuePercentage('Health');
            if (!Number.isFinite(health) || health<=0 || health>1) continue;
            const handle=this.sp.getReferenceHandle(id);
            if (!handle) continue;
            this.actors.set(id,{key:row.actor,handle});
            const attacks=(this.attacks.get(row.actor)||[]).filter(a=>now-a.at<650).map(({id,name})=>({id,name}));
            const target=actor.getCombatTarget()?.getFormID();
            result.push({actor:row.actor,health,engaged:actor.isInCombat(),pos,yaw:actor.getAngleZ(),
                ...(attacks.length ? {attacks} : {}),target:target===0x14 ? this.self : target===guide ? guide :
                target ? this.peers.combatMember(target) : 0});
            const d=now-this.received<=1250 ? this.decisions.get(row.actor) : undefined;
            if (!d) continue;
            // Nonlethal damage is observed from the engine. Authored death and quest
            // stage handling stay in the existing death receipt path.
            if (health-d.health>0.001) {
                const amount=(health-d.health)*getMaximumActorValue(actor,'Health');
                if (Number.isFinite(amount) && amount>0 && amount<actor.getActorValue('Health'))
                    actor.damageActorValue('Health',amount);
            }
            if (d.owner===this.self) {
                // A remote participant in this same fight must also be a valid target on the host.
                if (Array.isArray(d.members) && d.members.length<32)
                    for (const m of d.members)
                        if (Number.isInteger(m) && m>0 && m<=32 && m!==this.self) this.peers.combatBody(m);
                continue;
            }
            // Correct the original local enemy in the same cell. Its AI still
            // runs native combat and quest scripts. Only the observing copy
            // follows the elected fighter's position and heading.
            const remote=d.pos, yaw=d.yaw;
            if (Array.isArray(remote) && remote.length===3 && remote.every(Number.isFinite) &&
                typeof yaw==='number' && Number.isFinite(yaw) && Math.abs(yaw)<=360 && near(remote,s.pos,3200)) {
                const [x,y,z]=remote;
                const error=Math.hypot(x-pos[0],y-pos[1],z-pos[2]);
                const turn=Math.abs(((yaw-actor.getAngleZ()+540)%360)-180);
                if (error>768) {
                    actor.setPosition(x,y,z);
                    actor.setAngle(0,0,yaw);
                } else if (error>24 || turn>15) {
                    actor.translateTo(x,y,z,0,0,yaw,Math.max(96,error*4),540);
                }
            }
            if (!d.target) continue;
            const chosen=d.target===this.self ? player : d.target===guide ?
                this.sp.Actor.from(this.sp.Game.getFormEx(guide)) : this.peers.combatBody(d.target);
            if (!chosen || chosen.getParentCell()?.getFormID()!==keep || !chosen.is3DLoaded() || chosen.isDead() ||
                !near(pos,[chosen.getPositionX(),chosen.getPositionY(),chosen.getPositionZ()],2200)) continue;
            const targetId=chosen.getFormID(),targetHandle=this.sp.getReferenceHandle(targetId);
            if (!targetHandle) continue;
            this.controlled.set(row.actor,{owner:d.owner,target:d.target,actorId:id,actorHandle:handle,targetId,targetHandle});
            const last=this.retries.get(row.actor);
            if (target!==chosen.getFormID() && !(last?.handle===handle && last.target===d.target && now-last.at<900)) {
                this.retries.set(row.actor,{handle,target:d.target,at:now});
                actor.startCombat(chosen);
                this.sp.writeLogs('BoyhouseProjection',String(now),'Helgen combat target '+row.actor+' -> '+d.target+
                    ' (local '+chosen.getFormID().toString(16)+')');
            }
            if (target!==chosen.getFormID())
                this.sp.setNativeHelgenCombatTarget(id,handle,targetId,targetHandle);
            if (!Array.isArray(d.attacks)) continue;
            for (const attack of d.attacks.slice(0,6)) {
                const prior=this.played.get(row.actor);
                if (!attack || !Number.isSafeInteger(attack.id) || typeof attack.name!=='string' || !swing.test(attack.name) ||
                    (prior?.owner===d.owner && prior.id>=attack.id)) continue;
                this.played.set(row.actor,{owner:d.owner,id:attack.id});
                // SkyrimPlatform queues these calls on the game thread. A
                // batch may contain several swings before any hook fires.
                const permits=(this.replays.get(id) ?? []).filter(p=>p.handle===handle && p.until>=now);
                permits.push({handle,name:attack.name,until:now+400});
                this.replays.set(id,permits);
                this.sp.Debug.sendAnimationEvent(actor,attack.name);
            }
        }
        return result;
    }
}
