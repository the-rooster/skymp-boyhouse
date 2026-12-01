import type { Actor, ObjectReference } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';
import type { FormModel, WorldModel } from '../view/model';
import type { CartSeat, DisplacedRider, SeatControl } from './helgenCartRenderer';
import type { OwnedReferenceLifetime } from './ownedReferenceLifetime';
import type { WorldProjection } from './worldProjection';

// Winning MQ101 stage 12 idles; slot zero is the original player on cart two.
const seats = [
    {cart: 1, original: 0, base: 0, idle: 0xb8c4f, stop: 0xb8c4f, exit: 0x7592d, letter: 'C'},
    {cart: 0, original: 0x654f0, base: 0xcd6bd, idle: 0x106ae4, stop: 0xb8c51, exit: 0x7592c, letter: 'B'},
    {cart: 0, original: 0x654ef, base: 0x1098a1, idle: 0x106ae6, stop: 0xb8c52, exit: 0x7592e, letter: 'D'},
    {cart: 0, original: 0x654ee, base: 0xcd6bc, idle: 0x106ae3, stop: 0xb8c50, exit: 0x1c0bf, letter: 'A'},
    {cart: 0, original: 0, base: 0, idle: 0x106ae9, stop: 0xb8c4e, exit: 0x7592f, letter: 'driver'},
] as const;
const rootNode = 'NPC Root [Root]';

export interface SeatView {
    getLocalRefrId(id: number): number;
    getRemoteRefrId(id: number): number;
    getProjectedLocalRefrId(original: number): number | undefined;
}

type Resolve = () => Actor | null;
interface Rider {
    id: number;
    slot: number;
    cart: number;
    model: FormModel;
    resolve: Resolve;
    current(): boolean;
    mounted: boolean;
    attempts?:number;
    nextAttempt?:number;
    nextDisarm?:number;
    role?:string;
    holdStill?(active:boolean):boolean;
    stopped?: boolean;
    exited?: boolean;
}
interface HiddenPrisoner {
    resolve: Resolve;
    scale: number;
}
export interface CastRider {role?:string; holdStill?(active:boolean):boolean; slot:number; cart:number; id:number; model:FormModel; resolve:Resolve;}
interface Prisoner {
    copy:number;
    land?(row:DisplacedRider):void;
    landingPending?:boolean;
    observe(): {resolve: Resolve; actor: Actor} | undefined;
    hidden?: HiddenPrisoner;
}
interface Ride {
    riders: Rider[];
    prisoners: Prisoner[];
    cart: (() => ObjectReference | undefined)[];
    procession?: boolean;
    waitingFor?:string;
    details?:string;
    halted?: boolean;
    arrived?: boolean;
    exitDeadline?: number;
}

export class HelgenSeats {
    private ride?: Ride;
    private worldLoaded = true;
    constructor(private sp: Sp, private allowIdle: (id: number, letter?: string) => void) {}

    // Skyrim Platform returns a callable placeholder for an absent storage key.
    private get mountedPlayerHandle(): number | undefined {
        const value = this.sp.storage.boyhouseMountedPlayer;
        return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
    }

    get blocksControls() {
        return !!this.mountedPlayerHandle ||
            (!!this.ride && (this.ride.arrived === undefined || this.ride.riders.some(r => r.mounted)));
    }
    get occupied() { return !!this.ride || !!this.mountedPlayerHandle; }

    prepare(plan: CartSeat[], target: WorldProjection, model: WorldModel, view: SeatView,
            owned: OwnedReferenceLifetime, cart: Ride['cart'], cast?: CastRider[]): SeatControl {
        if (this.occupied || !plan.some(s => s.actor === target.actor) ||
            plan[0]?.actor !== target.campaignOwner ||
            model.playerCharacterRefrId !== target.actor)
            throw Error('Invalid party seat roster');
        const ride: Ride = {riders: [], prisoners: [], cart, procession:cast !== undefined};
        for (const entry of plan) {
            const seat = seats[entry.slot];
            if (!seat || !this.sp.Idle.from(this.sp.Game.getFormEx(seat.idle)) ||
                !this.sp.Idle.from(this.sp.Game.getFormEx(seat.stop)) ||
                !this.sp.Idle.from(this.sp.Game.getFormEx(seat.exit))) throw Error('Missing original cart idle');
            const self = entry.actor === target.actor;
            const form = self ? model.forms[model.playerCharacterFormIdx] : model.forms.find(f => f?.refrId === entry.actor);
            if (form?.refrId !== entry.actor || form.movement?.worldOrCell !== 0x3c || form.helgenSeat ||
                form.isDead || target.references.some(r => r.copy === entry.actor))
                throw Error('Party rider must have a live player model in Tamriel');
            const id = self ? 0x14 : view.getLocalRefrId(entry.actor);
            const handle = this.sp.getReferenceHandle(id);
            const own = self ? undefined : owned.state.references.get(id);
            if (!handle || (!self && (!own || own.handle !== handle || !owned.isCurrent(own))))
                throw Error('Missing party rider handle');
            const resolve = () => {
                if (this.sp.getReferenceHandle(id) !== handle || (own && !owned.isCurrent(own))) return null;
                return self ? this.sp.Game.getPlayer() : this.sp.Actor.from(this.sp.Game.getFormEx(id));
            };
            const current = () => model.forms.includes(form) && (self
                ? model.forms[model.playerCharacterFormIdx] === form && model.playerCharacterRefrId === entry.actor
                : view.getRemoteRefrId(id) === entry.actor && view.getLocalRefrId(entry.actor) === id);
            const actor = resolve();
            if (!actor || actor.getFormID() !== id || !actor.is3DLoaded() || actor.isDisabled() || actor.isDeleted() ||
                actor.isDead() || actor.getWorldSpace()?.getFormID() !== 0x3c || actor.isOnMount() ||
                actor.getFurnitureReference() || actor.getSitState() !== 0 || !current())
                throw Error('Party rider cannot board the carriage');
            const index = entry.cart ?? seat.cart;
            ride.riders.push({id, slot: entry.slot, cart:index, model: form, resolve, current, mounted: false});

            if (index >= 2 || !seat.original) continue;
            const prisoner = target.references.find(r => r.original === seat.original);
            if (!prisoner || prisoner.kind !== 'actor' || prisoner.baseId !== seat.base || prisoner.deleted)
                throw Error('Missing campaign prisoner binding');
            if (prisoner.disabled) continue; // The released projection already hides the original.
            // A surviving alias may be at its later Helgen marker outside
            // streaming range. Capture its owned display only when it loads.
            const passenger:Prisoner = {copy:prisoner.copy,observe: () => {
                const local = view.getProjectedLocalRefrId(seat.original);
                if (!local) return;
                const ref = owned.state.references.get(local);
                if (!ref || !owned.isCurrent(ref) || view.getRemoteRefrId(local) !== prisoner.copy ||
                    view.getLocalRefrId(prisoner.copy) !== local) throw Error('Private prisoner binding changed');
                const resolve = () => {
                    if (!owned.isCurrent(ref) || this.sp.getReferenceHandle(local) !== ref.handle) return null;
                    return this.sp.Actor.from(this.sp.Game.getFormEx(local));
                };
                const npc = resolve();
                if (!npc || npc.isDeleted() || npc.getBaseObject()?.getFormID() !== seat.base)
                    throw Error('Private prisoner identity changed');
                if (!npc.is3DLoaded() || npc.isDisabled()) return;
                if (npc.getWorldSpace()?.getFormID() !== 0x3c ||
                    !this.sp.NetImmerse.hasNode(npc,rootNode,false)) throw Error('Private prisoner skeleton changed');
                return {resolve,actor:npc};
            }};
            passenger.land = row => {
                const vehicle = cart[index]();
                if (!vehicle || Math.hypot(row.pos[0]-vehicle.getPositionX(),row.pos[1]-vehicle.getPositionY(),
                    row.pos[2]-vehicle.getPositionZ()) > 512) return;
                const form = model.forms.find(f => f?.refrId === prisoner.copy);
                if (form?.movement) {
                    form.movement = {...form.movement,pos:row.pos,rot:row.rot};
                    form.numMovementChanges = (form.numMovementChanges ?? 0)+1;
                }
                const local = view.getProjectedLocalRefrId(seat.original);
                const ref = local && owned.state.references.get(local);
                if (!local || !ref || !passenger.hidden?.resolve() || !owned.isCurrent(ref)) return;
                const resolve = passenger.hidden.resolve;
                passenger.landingPending = true;
                owned.enqueue(ref,() => { const actor=resolve(); if (actor) return actor.setAngle(...row.rot); });
                owned.enqueue(ref,() => { const actor=resolve(); if (actor) return actor.setPosition(...row.pos); },
                    () => { passenger.landingPending=false; });
            };
            ride.prisoners.push(passenger);
        }
        for (const member of cast ?? []) {
            const seat = seats[member.slot];
            if (!member.resolve() || !seat || ![seat.idle,seat.stop,seat.exit].every(id => this.sp.Idle.from(this.sp.Game.getFormEx(id))))
                throw Error('Missing carriage performer or animation');
            ride.riders.push({...member,current:() => !!member.resolve(),mounted:false});
        }
        this.ride = ride;
        return {ready: () => this.board(ride), pendingSeat:() => ride.waitingFor, seatDetails:() => ride.details, halt: () => { ride.halted = true; }, release: (arrived,displaced) => {
            if (this.ride !== ride || ride.arrived !== undefined) return;
            ride.arrived = arrived;
            if (arrived && ride.procession) for (const row of displaced ?? []) {
                // Only an occupied generic seat can supply a private restored prisoner.
                const prisoner=ride.prisoners.find(p => p.copy === row.actor);
                prisoner?.land?.(row);
            }
        }};
    }

    private board(ride: Ride): boolean {
        if (this.ride !== ride || ride.arrived !== undefined || !this.worldLoaded) throw Error('Cart ride ended');
        let hidden = true;
        for (const p of ride.prisoners) {
            const visible = p.observe();
            if (!visible) continue;
            const npc = visible.actor;
            if (p.hidden && !p.hidden.resolve()) p.hidden = undefined;
            const scale = this.sp.NetImmerse.getNodeScale(npc,rootNode,false);
            if (!Number.isFinite(scale) || scale < 0) throw Error('Invalid prisoner skeleton scale');
            if (scale !== 0) {
                if (!p.hidden) p.hidden = {resolve:visible.resolve,scale};
                this.sp.NetImmerse.setNodeScale(npc,rootNode,0,false);
                hidden = false; // Wait one update for the native render job.
            }
        }
        if (!hidden) return false;
        let seated = true;
        ride.waitingFor = undefined;
        for (const r of ride.riders) {
            const actor = r.resolve(), seat = seats[r.slot];
            if (!actor || !r.current() || actor.isDead() || actor.isDisabled() || !actor.is3DLoaded())
                throw Error('Party rider or carriage changed');
            if (ride.procession) {
                const now = Date.now(), sit = actor.getSitState();
                const fighting = actor.isInCombat(), drawn = actor.isWeaponDrawn();
                if (r.holdStill && !fighting && !drawn && !r.holdStill(true)) {
                    seated = false;
                    ride.waitingFor = r.role+' could not settle into wagon '+(r.cart+1)+'.';
                    ride.details = 'actor=0x'+r.id.toString(16)+' could not verify native restraint';
                    continue;
                }
                if (r.mounted && sit === 3 && !fighting) {
                    if (ride.halted && !r.stopped) {
                        const idle = this.sp.Idle.from(this.sp.Game.getFormEx(seat.stop));
                        if (!idle || !actor.playIdle(idle)) throw Error('Engine refused the stopped carriage idle');
                        r.stopped = true;
                    }
                    continue;
                }
                seated = false;
                const who = r.role || (r.id === 0x14 ? 'Your character' : 'A party member');
                ride.waitingFor = who+' '+(fighting ? 'was still fighting' : sit === 0 ? 'was still standing' :
                    'did not finish taking a seat')+' in wagon '+(r.cart+1)+'.';
                ride.details = 'actor=0x'+r.id.toString(16)+' seat='+seat.letter+' state='+sit+
                    ' combat='+fighting+' drawn='+drawn+' attempts='+(r.attempts ?? 0);
                if (fighting || drawn) {
                    if (now >= (r.nextDisarm ?? 0)) {
                        if (fighting && r.role) actor.stopCombat();
                        if (drawn) actor.sheatheWeapon();
                        r.nextDisarm=now+350;
                    }
                    continue;
                }
                // The engine can accept PlayIdle while a combat or sheathing
                // transition still owns the actor. Retry a standing rider after
                // the transition settles; leave entering/seated actors alone.
                if (sit !== 0 || now < (r.nextAttempt ?? 0) || (r.attempts ?? 0) >= 4) continue;
                r.attempts=(r.attempts ?? 0)+1;
                r.nextAttempt=now+900;
                r.model.helgenProcession=true;
            } else if (r.mounted) {
                if (ride.halted && !r.stopped) {
                    const idle = this.sp.Idle.from(this.sp.Game.getFormEx(seat.stop));
                    if (!idle || !actor.playIdle(idle)) throw Error('Engine refused the stopped carriage idle');
                    r.stopped = true;
                }
                continue;
            }
            const swayC = ride.procession && r.slot === 0 && r.cart !== 1;
            const ridingIdle = swayC ? 0x106ae5 : seat.idle;
            const idle = this.sp.Idle.from(this.sp.Game.getFormEx(ride.halted || (!ride.procession && r.cart >= 2) ? seat.stop : ridingIdle));
            const vehicle = ride.cart[r.cart]();
            if (!idle || !vehicle) throw Error('Missing prisoner seat idle or private vehicle');
            r.mounted = true;
            r.model.helgenSeat = true;
            // A script reload can retire every remote reference while leaving PlayerRef alive.
            if (r.id === 0x14) this.sp.storage.boyhouseMountedPlayer = this.sp.getReferenceHandle(r.id);
            this.allowIdle(r.id, seat.letter);
            actor.stopTranslation();
            actor.clearKeepOffsetFromActor();
            actor.setVehicle(vehicle);
            if (!actor.playIdle(idle) && !ride.procession) throw Error('Engine refused the prisoner seat idle');
        }
        return seated;
    }

    cancel(): void { if (this.ride) this.ride.arrived = false; }
    preLoad(): void { this.cancel(); this.worldLoaded = false; }
    postLoad(replaced: boolean): void {
        this.worldLoaded = true;
        if (replaced) {
            this.ride?.riders.forEach(r => { delete r.model.helgenSeat; delete r.model.helgenProcession; this.allowIdle(r.id); });
            this.ride = undefined;
            delete this.sp.storage.boyhouseMountedPlayer;
        }
    }

    update(): void {
        if (!this.worldLoaded) return;
        const ride = this.ride;
        if (!ride) {
            const handle = this.mountedPlayerHandle;
            if (!handle) return;
            const self = this.sp.Game.getPlayer();
            if (!self) return;
            if (this.sp.getReferenceHandle(0x14) === handle) this.detach(self, true);
            delete this.sp.storage.boyhouseMountedPlayer;
            return;
        }
        if (ride.arrived === undefined) return;
        if (ride.arrived && ride.exitDeadline === undefined) {
            ride.exitDeadline = Date.now()+5000;
            for (const r of ride.riders) {
                const actor = r.resolve(), idle = this.sp.Idle.from(this.sp.Game.getFormEx(seats[r.slot].exit));
                if (!r.mounted || !actor || !actor.is3DLoaded() || !idle) { r.exited = false; continue; }
                actor.waitForAnimationEvent('ExitCartEnd').then(seen => { r.exited = seen; }, () => { r.exited = false; });
                if (!actor.playIdle(idle)) r.exited = false;
            }
        }
        if (ride.arrived && Date.now() < ride.exitDeadline! && ride.riders.some(r => r.mounted && r.exited === undefined)) return;
        let restored = true;
        for (const r of ride.riders) {
            if (r.mounted) {
                const actor = r.resolve();
                if (actor) this.detach(actor, !ride.arrived || !r.exited);
                if (r.id === 0x14 && actor) delete this.sp.storage.boyhouseMountedPlayer;
                r.mounted = false;
            }
            // Release after ExitCartEnd or cancellation, and observe the change before forgetting the ride.
            if (r.holdStill && !r.holdStill(false)) restored=false;
            this.allowIdle(r.id);
            delete r.model.helgenSeat; delete r.model.helgenProcession;
        }
        for (const p of ride.prisoners) {
            if (!p.hidden) continue;
            const npc = p.hidden.resolve();
            if (!npc || npc.isDeleted()) { p.hidden = undefined; continue; } // The owned clone was retired.
            if (p.landingPending || !npc.is3DLoaded() || !this.sp.NetImmerse.hasNode(npc,rootNode,false)) continue;
            const observed = this.sp.NetImmerse.getNodeScale(npc,rootNode,false);
            if (observed !== 0) { p.hidden = undefined; continue; }
            this.sp.NetImmerse.setNodeScale(npc,rootNode,p.hidden.scale,false);
        }
        if (restored && ride.prisoners.every(p => !p.hidden)) this.ride = undefined;
    }

    private detach(actor: Actor, resetIdle: boolean): void {
        actor.setVehicle(null);
        if (resetIdle && actor.is3DLoaded()) this.sp.Debug.sendAnimationEvent(actor,'IdleForceDefaultState');
    }
}
