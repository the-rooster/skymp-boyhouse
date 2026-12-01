import type { ObjectReference } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';

type Vec = [number,number,number];
type Pose = {pos:Vec; rot:Vec};
interface Footprint { path:number; horse:Pose; cart:Pose; }
interface Ref { id:number; handle:number; base:number; placement?:Pose; }
interface Rider { ref:Ref; seat:number; checked:number; attempts:number; seated:boolean; }
interface Team { index:number; horse:Ref; cart:Ref; driver?:Rider; guests:Map<number,Rider>;
    born:number; motion?:'pending'|'ready'|'failed'; tethered:boolean; following:boolean; path:number; initialCart:Vec; reported:boolean; }
const separation=900;
const cartBase=0x75c16, horseBase=0xb9e1d, driverBase=0x47cba;
const guestBases=[0xcd6bd,0x1098a1,0xcd6bc,0xcd6bd];
const sways=[0x106ae3,0x106ae4,0x106ae5,0x106ae6,0x106ae9];
const distance=(a:Vec,b:Vec)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
function pose(ref:ObjectReference):Pose {
    return {pos:[ref.getPositionX(),ref.getPositionY(),ref.getPositionZ()],
        rot:[ref.getAngleX(),ref.getAngleY(),ref.getAngleZ()]};
}

// Native MQ101 owns the original two teams. Only read their transforms.
// A trailing horse pulls its own cart physically, with no network transforms
// or transform corrections after its single disabled placement.
export class NativeHelgenOverflow {
    private footprints:Footprint[]=[];
    private teams:Team[]=[];
    private stopped=false;
    private owned:Ref[]=[];
    constructor(private sp:Sp) {}
    private log(line:string):void { this.sp.writeLogs('BoyhouseProjection',String(Date.now()),'Extra Helgen wagons: '+line); }
    private resolve(r:Ref):ObjectReference|null {
        if (r.id<0xff000000 || !r.handle || this.sp.getReferenceHandle(r.id)!==r.handle) return null;
        const ref=this.sp.ObjectReference.from(this.sp.Game.getFormEx(r.id));
        return ref && !ref.isDeleted() && ref.getBaseObject()?.getFormID()===r.base ? ref:null;
    }
    private spawn(base:number,p:Pose):Ref {
        const form=this.sp.Game.getFormEx(base);
        if (!form) throw Error('The original carriage form is missing.');
        // This authored marker is behind the moving original carriages.
        // Never allocate Havok bodies at the player sitting inside one of them.
        const anchor=this.sp.ObjectReference.from(this.sp.Game.getFormEx(0xa9de8));
        if (!anchor || anchor.getFormID()!==0xa9de8) throw Error('The roadside carriage marker is missing.');
        const ref=anchor.placeAtMe(form,1,false,true);
        if (!ref || ref.getFormID()<0xff000000) throw Error('Could not place an extra carriage reference.');
        const r={id:ref.getFormID(),handle:this.sp.getReferenceHandle(ref.getFormID()),base,placement:p};
        if (!r.handle) { ref.disableNoWait(false); void ref.delete(); throw Error('New carriage handle unavailable.'); }
        this.owned.push(r);
        // Preserve the stock road pitch/roll before adding Havok to this body.
        void ref.setAngle(...p.rot); void ref.setPosition(...p.pos);
        const actor=this.sp.Actor.from(ref);
        if (actor) {
            actor.setGhost(true); actor.blockActivation(true);
            actor.setActorValue('Aggression',0); actor.setActorValue('Assistance',0);
            if (base!==horseBase) actor.setRestrained(true);
        }
        return r;
    }
    private placed(r:Ref):ObjectReference|null {
        const ref=this.resolve(r);
        if (!ref || !r.placement) return ref;
        // SetPosition/SetAngle are latent. Read the actual disabled reference
        // before enabling it; no live horse or cart is subsequently teleported.
        const actual=pose(ref), target=r.placement;
        const yaw=Math.abs(((actual.rot[2]-target.rot[2]+540)%360)-180);
        if (distance(actual.pos,target.pos)>8 || yaw>8) return null;
        if (!ref.isDisabled()) throw Error('A new trailing carriage reference enabled before placement.');
        ref.enableNoWait(false); r.placement=undefined;
        return null;
    }
    private remove(r:Ref):void {
        const ref=this.resolve(r);
        if (ref) {
            const actor=this.sp.Actor.from(ref);
            if (actor) { actor.clearKeepOffsetFromActor(); if (r.base!==horseBase) actor.setVehicle(null); }
            if (r.base===cartBase) ref.tetherToHorse(null);
            ref.disableNoWait(false); void ref.delete();
        }
        this.owned=this.owned.filter(item=>item!==r);
    }
    retire():void {
        // Dismount bodies before removing their vehicle or draught horse.
        for (const base of [driverBase,...guestBases,cartBase,horseBase])
            for (const r of this.owned.slice()) if (r.base===base) this.remove(r);
        this.teams=[]; this.footprints=[];
    }
    forgetWorld():void {
        this.owned=[]; this.teams=[]; this.footprints=[]; this.stopped=false;
    }
    seat(guest:number):number|undefined {
        const r=this.teams[Math.floor(guest/4)]?.guests.get(guest);
        return r?.seated && this.resolve(r.ref) ? r.ref.id:undefined;
    }
    private mount(rider:Rider,cart:ObjectReference,now:number):boolean {
        const actor=this.sp.Actor.from(this.placed(rider.ref));
        if (!actor?.is3DLoaded()) return false;
        if (actor.getSitState()===3) { rider.seated=true; return true; }
        if (actor.getSitState()===0 && now>=rider.checked) {
            if (rider.attempts>=5) throw Error('A trailing carriage passenger could not sit.');
            if (this.sp.setCarriageIgnoreCombat(rider.ref.id,rider.ref.handle,true)===undefined) return false;
            (this.sp as Sp & {setCollision(id:number,on:boolean):void}).setCollision(rider.ref.id,false);
            actor.stopCombat(); actor.sheatheWeapon();
            actor.setVehicle(cart);
            const idle=this.sp.Idle.from(this.sp.Game.getFormEx(sways[rider.seat]));
            if (!idle) throw Error('The carriage seating animation is missing.');
            actor.playIdle(idle); ++rider.attempts; rider.checked=now+1000;
        }
        rider.seated=false; return false;
    }
    private rider(base:number,p:Pose,seat:number):Rider {
        // A freshly enabled standing actor must not push the wheels or hitch.
        const theta=p.rot[2]*Math.PI/180, side=(seat%2 ? -1:1)*(155+20*seat);
        const pos:Vec=[p.pos[0]+Math.cos(theta)*side,p.pos[1]-Math.sin(theta)*side,p.pos[2]];
        return {ref:this.spawn(base,{pos,rot:[0,0,p.rot[2]]}),seat,checked:0,attempts:0,seated:false};
    }
    private startTeam(index:number,f:Footprint,now:number):Team {
        const horse=this.spawn(horseBase,{pos:f.horse.pos,rot:[0,0,f.horse.rot[2]]});
        const cart=this.spawn(cartBase,f.cart);
        const team:Team={index,horse,cart,guests:new Map(),born:now,tethered:false,following:false,path:f.path,initialCart:f.cart.pos,reported:false};
        this.teams.push(team);
        this.log('Placed team '+(index+1)+' from the rear wagon’s travelled track. Horse '+horse.id.toString(16)+', cart '+cart.id.toString(16)+'.');
        return team;
    }
    update(stage:number,guests:Set<number>):void {
        if (this.stopped) return;
        if (stage>=40) { this.retire(); this.stopped=true; return; }
        if (stage<15) return;
        try { this.advance(guests); }
        catch (error) {
            this.stopped=true; this.retire(); this.log('Removed trailing teams: '+String(error));
        }
    }
    private advance(guests:Set<number>):void {
        const now=Date.now();
        const rearHorse=this.sp.Actor.from(this.sp.Game.getFormEx(0xbb971));
        const rearCart=this.sp.ObjectReference.from(this.sp.Game.getFormEx(0xbb970));
        if (!rearHorse?.is3DLoaded() || !rearCart?.is3DLoaded() || rearHorse.getBaseObject()?.getFormID()!==horseBase ||
            rearCart.getBaseObject()?.getFormID()!==cartBase) return;
        const h=pose(rearHorse),c=pose(rearCart),last=this.footprints[this.footprints.length-1];
        const delta=last?distance(h.pos,last.horse.pos):0;
        if (delta>1000 || distance(h.pos,c.pos)>650) throw Error('Stock carriage position changed discontinuously.');
        if (!last || delta>48) this.footprints.push({path:(last?.path || 0)+delta,horse:h,cart:c});
        const path=this.footprints[this.footprints.length-1].path;
        if (this.footprints.length>220) this.footprints.shift();
        const maxIndex=guests.size ? Math.floor(Math.max(...Array.from(guests))/4):-1;
        const next=this.teams.length,goal=path-separation*(next+1);
        if (next<=maxIndex && next<7 && goal>=0 && (!next || this.teams[next-1].following)) {
            const f=this.footprints.find(p=>p.path>=goal);
            if (f && distance(h.pos,f.horse.pos)>separation*0.75) this.startTeam(next,f,now);
        }
        for (const t of this.teams) {
            const horse=this.sp.Actor.from(this.placed(t.horse));
            const cart=this.placed(t.cart);
            const lead=t.index?this.sp.Actor.from(this.resolve(this.teams[t.index-1].horse)):rearHorse;
            if (!horse?.is3DLoaded() || !cart?.is3DLoaded() || !lead?.is3DLoaded()) {
                if (now-t.born>10000) throw Error('A trailing team could not load its 3D.');
                continue;
            }
            const hp=pose(horse),cp=pose(cart);
            const lp=pose(lead);
            const harness=distance(hp.pos,cp.pos), spacing=distance(hp.pos,lp.pos);
            const roll=Math.abs(Math.sin(cp.rot[1]*Math.PI/180));
            const problem=harness>700 ? 'horse separated from its cart' :
                roll>0.75 ? 'cart rolled sideways' : t.following && spacing<430 ? 'horse caught preceding team' : '';
            if (problem) {
                const describe=(p:Pose)=>p.pos.map(Math.round).join(',')+'; rot '+p.rot.map(Math.round).join(',');
                throw Error('Team '+(t.index+1)+' '+problem+' after '+(now-t.born)+' ms. Harness '+Math.round(harness)+
                    ', spacing '+Math.round(spacing)+', horse '+describe(hp)+', cart '+describe(cp)+', lead '+describe(lp)+'.');
            }
            if (!t.tethered) {
                if (this.sp.setCarriageIgnoreCombat(t.horse.id,t.horse.handle,true)===undefined) continue;
                // Finish creating the dynamic rigid body before attaching
                // the hitch. Changing the motion type afterwards can replace
                // the body which owns that constraint.
                if (!t.motion) {
                    t.motion='pending';
                    cart.setMotionType(1,false).then(()=>{t.motion='ready';},()=>{t.motion='failed';});
                    continue;
                }
                if (t.motion==='failed' || (t.motion!=='ready' && now-t.born>10000))
                    throw Error('The trailing cart could not activate its rigid body.');
                if (t.motion!=='ready') continue;
                cart.tetherToHorse(horse); t.tethered=true;
                t.driver=this.rider(driverBase,cp,4);
            }
            const driver=t.driver!;
            let seated=this.mount(driver,cart,now);
            for (let seat=0;seat<4;seat++) {
                const i=t.index*4+seat;
                let rider=t.guests.get(i);
                if (!guests.has(i)) {
                    if (rider) { this.remove(rider.ref); t.guests.delete(i); }
                    continue;
                }
                if (!rider) { rider=this.rider(guestBases[seat],cp,seat); t.guests.set(i,rider); }
                if (!this.mount(rider,cart,now)) seated=false;
            }
            if (!t.following && seated) {
                horse.keepOffsetFromActor(lead,0,-separation,0,0,0,0,220,40);
                t.following=true; this.log('Seated and following on team '+(t.index+1)+'.');
            } else if (!t.following && now-t.born>15000) throw Error('Trailing team failed its seating checks.');
            if (t.following && !t.reported && path-t.path>separation*(t.index+1)+1200) {
                if (distance(cp.pos,t.initialCart)<150) throw Error('The extra horse did not pull its wagon.');
                t.reported=true; this.log('Observed independent horse and wagon movement on team '+(t.index+1)+'.');
            }
        }
    }
}
