import type { Actor, ObjectReference } from 'skyrimPlatform';
import type { FormModel, WorldModel } from '../view/model';
import type { Sp } from '../services/services/clientListener';
import type { CartPose, Procession, ProcessionControl } from './helgenCartRenderer';
import type { CastRider, SeatView } from './helgenSeats';
import type { OwnedReference, OwnedReferenceLifetime } from './ownedReferenceLifetime';
import type { WorldProjection } from './worldProjection';

// MQ101 stage 12's wagon, passenger slot and placed actor / NPC_ base.
const passengers = [
    [[0x654ed,0xf778f],[0x654f0,0xcd6bd],[0x654ef,0x1098a1],[0x654ee,0xcd6bc]],
    [[],[0x654fb,0x4679a],[0x2bf9e,0x2bf9d],[0x1b131,0x1414d]],
];
interface NativeActor { lease:OwnedReference; id:number; handle:number; model:FormModel; resolve():Actor|null; }

function distance(ref:ObjectReference, pose:CartPose):number {
    return Math.hypot(ref.getPositionX()-pose[0][0],ref.getPositionY()-pose[0][1],ref.getPositionZ()-pose[0][2]);
}

function reached(ref:ObjectReference, pose:CartPose):boolean {
    const yawError = Math.abs((ref.getAngleZ()-pose[1][2]+540)%360-180);
    return distance(ref,pose) <= 12 && yawError <= 8;
}

// Each leg is one quarter-second of the authority's route. Translate in-engine
// between samples so the camera, attached riders and harness move each frame.
function translate(ref:ObjectReference, pose:CartPose):number {
    const length = distance(ref,pose);
    ref.translateTo(...pose[0],...pose[1],Math.max(2,length/0.20),360);
    return length;
}

export function prepareProcession(sp:Sp, data:Procession, target:WorldProjection, model:WorldModel,
        view:SeatView, owned:OwnedReferenceLifetime, current:()=>boolean, carts:(()=>ObjectReference|undefined)[]) {
    const bind = (copy:number, original:number|undefined, base:number):NativeActor => {
        const mapping = target.references.find(r => r.copy === copy);
        if (original ? !mapping || mapping.original !== original || mapping.baseId !== base ||
            mapping.kind !== 'actor' || mapping.disabled || mapping.deleted : !!mapping)
            throw Error('Invalid private carriage actor binding for '+copy.toString(16));
        const local = view.getLocalRefrId(copy);
        const form = model.forms.find(f => f?.refrId === copy);
        const lease = owned.state.references.get(local);
        if (form?.helgenProcessionNpc !== true) throw Error('The server did not identify a private carriage actor before boarding.');
        if (!form || form.baseId !== base || !lease || local < 0xff000000 || form.helgenSeat)
            throw Error('Missing private carriage actor '+copy.toString(16));
        const resolve = () => {
            if (!current() || !owned.isCurrent(lease) || sp.getReferenceHandle(local) !== lease.handle ||
                view.getLocalRefrId(copy) !== local || view.getRemoteRefrId(local) !== copy ||
                (original && view.getProjectedLocalRefrId(original) !== local) || !model.forms.includes(form) ||
                form.movement?.worldOrCell !== 0x3c || form.isDead) return null;
            const actor = sp.Actor.from(sp.Game.getFormEx(local));
            return actor?.getBaseObject()?.getFormID() === base && !actor.isDead() && !actor.isDisabled() &&
                !actor.isDeleted() && actor.is3DLoaded() && actor.getWorldSpace()?.getFormID() === 0x3c ? actor : null;
        };
        if (!resolve()) throw Error('Carriage actor unavailable '+copy.toString(16));
        return {id:local,handle:lease.handle,model:form,lease,resolve};
    };
    const horses = data.teams.map((t,i) => bind(t.horse,[0xb9df2,0xbb971][i],0xb9e1d));
    const cast:(NativeActor & CastRider)[] = data.teams.map((t,i) => ({...bind(t.driver,[0x654f5,0x654f6][i],0x47cba),cart:i,slot:4,role:'The Imperial driver'}));
    for (const rider of data.cast) {
        const [original,base] = passengers[rider.cart!][rider.slot];
        const role = rider.cart === 1 ? ['','Lokir','Ralof','Ulfric'][rider.slot] : 'The Stormcloak prisoner';
        const performer=bind(rider.actor,original,base);
        // MQ101 gives Ralof and Ulfric StayInCart through quest aliases. Their
        // private displays keep their original bases, which only have home packages.
        const holdStill = original === 0x2bf9e || original === 0x1b131
            ? (active:boolean) => {
                const actor=performer.resolve();
                // An expired projection's original owned copy is cleaned up by disposal.
                return actor ? owned.setCarriageRestraint(performer.lease,actor,active) : !active;
            } : undefined;
        cast.push({...performer,cart:rider.cart!,slot:rider.slot,role,holdStill});
    }
    const active = new Set<number>();
    const walking = new Set<number>();
    let halted = false;
    const gait = (horse:Actor,i:number,speed:number) => {
        if (speed > 3 && !halted) {
            if (!walking.has(i)) {
                // Match the native walking controller used for remote actors in movementApply.
                // TranslateTo positions the reference, but alone leaves HorseSpeedSampled at zero.
                horse.keepOffsetFromActor(horse,0,3,-512,0,0,0,2048,1);
                sp.Debug.sendAnimationEvent(horse,'moveStart');
                sp.Debug.sendAnimationEvent(horse,'moveForward');
                walking.add(i);
            }
            horse.setAnimationVariableFloat('Speed',speed);
        } else if (walking.delete(i)) {
            horse.clearKeepOffsetFromActor();
            horse.setAnimationVariableFloat('Speed',0);
            sp.Debug.sendAnimationEvent(horse,'moveStop');
        }
    };
    const retryAt:number[] = [];
    const face = (h:NativeActor, horse:Actor, goal:CartPose) => {
        const yaw = (goal[1][2]%360+360)%360;
        if (Math.abs((horse.getAngleZ()-yaw+540)%360-180)>3 && !sp.setSceneActorYaw(h.id,h.handle,yaw))
            throw Error('The draft horse could not face the road.');
    };
    const control:ProcessionControl = {
        positioned() { return control.observed(data.poses,data.horsePoses); },
        positionIssue(poses = data.poses, horsePoses = data.horsePoses) {
            for (let i = 0; i < horses.length; ++i) {
                const refs = [carts[i](),horses[i].resolve()];
                for (let j = 0; j < refs.length; ++j) {
                    const ref = refs[j], role = (j ? 'Horse ' : 'Wagon ') + (i+1), goal = (j ? horsePoses : poses)[i];
                    if (!ref) return role+' is no longer loaded.';
                    if (!reached(ref,goal)) return role+' is '+Math.round(distance(ref,goal))+
                        ' units from its road position, heading '+Math.round(ref.getAngleZ())+' (expected '+Math.round(goal[1][2])+').';
                }
            }
            return '';
        },
        apply(poses, horsePoses) {
            horses.forEach((h,i) => {
                const horse = h.resolve(), wagon = carts[i]();
                if (!horse || !wagon) throw Error('A carriage or horse disappeared on the route');
                translate(wagon,poses[i]);
                const travel = translate(horse,horsePoses[i]);
                face(h,horse,horsePoses[i]);
                retryAt[i]=Date.now()+350;
                gait(horse,i,travel*4);
            });
        },
        observed(poses,horsePoses) {
            let allReached=true;
            horses.forEach((h,i) => {
                const horse=h.resolve(), wagon=carts[i]();
                if (!horse || !wagon) throw Error('A carriage or horse lost its private reference');
                face(h,horse,horsePoses[i]);
                const wagonReady = reached(wagon,poses[i]), horseReady = reached(horse,horsePoses[i]);
                if (wagonReady && horseReady) return;
                allReached=false;
                if (Date.now() >= (retryAt[i] ?? 0)) {
                    retryAt[i]=Date.now()+350;
                    if (!wagonReady) translate(wagon,poses[i]);
                    if (!horseReady) translate(horse,horsePoses[i]);
                }
            });
            return allReached;
        },
        halt() {
            halted = true;
            horses.forEach((h,i) => { const horse=h.resolve(); if (horse) gait(horse,i,0); });
        },
        release() {
            for (const i of Array.from(active)) {
                const h=horses[i], horse=h.resolve(), wagon=carts[i]();
                if (wagon) wagon.tetherToHorse(null);
                if (horse) { horse.stopTranslation(); gait(horse,i,0); }
                delete h.model.helgenSeat; delete h.model.helgenProcession;
            }
            active.clear();
        },
    };
    return {cast,control,start() {
        for (const npc of [...horses,...cast]) {
            const actor=npc.resolve();
            if (!actor) throw Error('A carriage performer disappeared before boarding.');
            owned.resumeCarriageAI(npc.lease,actor,true);
        }
        horses.forEach((h,i) => {
            const horse = h.resolve(), wagon = carts[i]();
            if (!horse || !wagon) throw Error('Missing a horse or carriage before boarding');
            // Both are private copies. Never tether an authored reference or surrender
            // a keyframed cart to local Havok while the server advances the route.
            active.add(i);
            h.model.helgenProcession = true; h.model.helgenSeat = true;
            horse.stopTranslation(); horse.clearKeepOffsetFromActor();
            wagon.tetherToHorse(horse);
            if (!reached(wagon,data.poses[i])) translate(wagon,data.poses[i]);
            if (!reached(horse,data.horsePoses[i])) translate(horse,data.horsePoses[i]);
            face(h,horse,data.horsePoses[i]);
            retryAt[i]=Date.now()+350;
        });
    }};
}
