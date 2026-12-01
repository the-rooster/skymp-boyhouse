export type CartVector = [number, number, number];
export type CartPose = [CartVector, CartVector];
export interface CartControl {
    current(): boolean;
    enableHost(): void;
    ready(): boolean;
    sample(): CartPose;
    apply(pose: CartPose): void;
    release(arrived: boolean): void;
}
export interface DisplacedRider {actor:number; pos:CartVector; rot:CartVector;}
export interface CartSeat { actor: number; slot: number; cart?: number; }
export type CartVersion = 2 | 3 | 4;
export interface Procession {
    teams: {horse:number; driver:number}[];
    cast: CartSeat[];
    poses: CartPose[];
    horsePoses: CartPose[];
}
export interface ProcessionControl {
    apply(poses: CartPose[], horses: CartPose[]): void;
    observed(poses: CartPose[], horses: CartPose[]): boolean;
    halt(): void;
    positioned(): boolean;
    positionIssue(poses?: CartPose[], horses?: CartPose[]): string;
    release(): void;
}
export interface SeatControl {
    pendingSeat?(): string | undefined;
    seatDetails?(): string | undefined;
    halt(): void;
    ready(): boolean;
    release(arrived: boolean, displaced?:DisplacedRider[]): void;
}
type AcquiredCarts = {host:boolean; controls:CartControl[]; seats:SeatControl; procession?:ProcessionControl};
interface Frame {sequence:number; poses:CartPose[]; horsePoses:CartPose[];}
interface Session {
    id: string; version: CartVersion; epoch: string; host: boolean; controls: CartControl[]; seats: SeatControl;
    ready: boolean; drive: boolean; sequence: number; deadline: number; sent: number;
    next?: CartPose[];
    procession?: ProcessionControl;
    waiting?: Frame;
    incoming?: Frame;
    observedAt?: number;
    halted?: boolean;
}
const token = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x);
const copy = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0xff000000 && x <= 0xffffffff;
const vector = (x: unknown): x is CartVector => Array.isArray(x) && x.length === 3 && x.every(Number.isFinite);
const pose = (x: unknown): x is CartPose => Array.isArray(x) && x.length === 2 && vector(x[0]) && vector(x[1]) &&
    x[0].every(n => Math.abs(n) <= 60000000) && x[1].every(n => Math.abs(n) <= 360);

// The first two bindings are the original MQ101 carts. Protocol 3 adds
// up to seven stationary private wagons, each with its own four seat idles.
export function validCartRoster(plan: CartSeat[], owner: number, copies: number[], version: CartVersion): boolean {
    if (!copy(owner) || !Array.isArray(plan) || !Array.isArray(copies) ||
        plan.length < (version === 3 ? 5 : 1) || plan.length > (version >= 3 ? 32 : 4) ||
        copies.length !== 2 + Math.ceil(Math.max(0, plan.length - 4) / 4) ||
        !copies.every(copy) || new Set(copies).size !== copies.length || plan[0]?.actor !== owner) return false;
    const ids = new Set(copies);
    return plan.every((seat, i) => {
        if (!seat || !copy(seat.actor) || ids.has(seat.actor)) return false;
        ids.add(seat.actor);
        const slot = (i + (plan.length === 2 || plan.length === 3 ? 1 : 0)) % 4;
        const cart = i < 4 ? (slot === 0 ? 1 : 0) : 2 + Math.floor((i - 4) / 4);
        return seat.slot === slot && (version >= 3 ? seat.cart === cart : seat.cart === undefined);
    });
}

// Extra private wagons have a draft horse and driver, with no additional story NPCs.
export function validProcession(p: Procession, plan: CartSeat[], copies: number[]): boolean {
    if (!p || !Array.isArray(p.teams) || p.teams.length !== copies.length ||
        !Array.isArray(p.cast) || ![p.poses,p.horsePoses].every(a =>
            Array.isArray(a) && a.length === copies.length && a.every(pose))) return false;
    const ids = new Set([...copies,...plan.map(s => s.actor)]);
    const take = (id:number) => {
        if (!copy(id) || ids.has(id)) return false;
        ids.add(id); return true;
    };
    if (!p.teams.every(t => t && take(t.horse) && take(t.driver))) return false;
    const vacancies = new Set(['0:0','0:1','0:2','0:3','1:1','1:2','1:3']);
    for (const seat of plan) vacancies.delete(seat.cart + ':' + seat.slot);
    return p.cast.every(s => s && Number.isInteger(s.cart) && Number.isInteger(s.slot) &&
        take(s.actor) && vacancies.delete(s.cart + ':' + s.slot)) && vacancies.size === 0;
}

interface Admission {
    id: string; version: CartVersion; owner: number; copies: number[]; seats: CartSeat[];
    epoch: string; deadline: number; next: number; procession?: Procession;
}

export class HelgenCartRenderer {
    private admission?: Admission;
    private session?: Session;
    constructor(private acquire: (owner: number, copies: number[], epoch: string, seats: CartSeat[], version: CartVersion, procession?: Procession) =>
        AcquiredCarts | 'pending' | undefined,
        private send: (packet: Record<string,unknown>) => void, private now = () => Date.now(),
        private issue: (reason: string, details?:string) => void = () => {}) {}

    reset(arrived = false, displaced?:DisplacedRider[]): void {
        const s = this.session;
        this.session = undefined;
        this.admission = undefined;
        if (s) {
            s.seats.release(arrived,displaced);
            s.procession?.release();
            for (const control of s.controls) control.release(arrived);
        }
    }

    private report(s: Session, op: string, fields: Record<string,unknown> = {}): void {
        this.send({customPacketType:'boyhouse.helgenCart',version:s.version,run:s.id,epoch:s.epoch,op,...fields});
    }

    packet(p: any, epoch: string): void {
        if (!p || p.customPacketType !== 'boyhouse.helgenCart' || (p.version !== 2 && p.version !== 3 && p.version !== 4) ||
            !token(p.run) || !token(epoch) || p.epoch !== epoch) return;
        const s = this.session;
        if (p.op === 'begin') {
            if (s || this.admission) return;
            if (!validCartRoster(p.seats,p.owner,p.copies,p.version) || (p.version === 4 && !validProcession(p,p.seats,p.copies))) {
                this.issue('The server seat assignment did not match the party or wagons.');
                this.send({customPacketType:'boyhouse.helgenCart',version:p.version,run:p.run,epoch,op:'failed'});
                return;
            }
            this.admission = {id:p.run,version:p.version,owner:p.owner,copies:p.copies,epoch,seats:p.seats,procession:p.version === 4 ? p : undefined,deadline:this.now()+8000,next:0};
            this.admit(epoch);
            return;
        }
        if (p.op === 'stop' && this.admission?.id === p.run && this.admission?.version === p.version && this.admission?.epoch === epoch) {
            this.admission = undefined;
            return;
        }
        if (!s || s.id !== p.run || s.version !== p.version || s.epoch !== epoch) return;
        if (p.op === 'halt' && s.ready) {
            s.seats.halt(); s.procession?.halt(); s.halted = true;
            if (s.version === 4) s.deadline = this.now()+16000;
            return;
        }
        if (p.op === 'stop') {
            const arrived = p.reason === 'arrived';
            const displaced = s.version === 4 && arrived && Array.isArray(p.displaced) && p.displaced.length <= 3 &&
                p.displaced.every((r:any) => r && copy(r.actor) && pose([r.pos,r.rot])) ? p.displaced : undefined;
            this.reset(arrived,displaced);
            return;
        }
        if (s.version === 4) {
            if (p.op === 'drive' && p.moving === true && s.ready && !s.drive) {
                s.drive = true; s.deadline = this.now()+6000; s.observedAt = this.now();
            } else if (p.op === 'pose' && s.drive && Number.isSafeInteger(p.sequence) && p.sequence > s.sequence &&
                [p.poses,p.horsePoses].every(v => Array.isArray(v) && v.length === s.controls.length && v.every(pose))) {
                s.sequence = p.sequence;
                s.incoming = {sequence:p.sequence,poses:p.poses,horsePoses:p.horsePoses};
                if (!s.halted) s.deadline = this.now()+6000;
            }
            return;
        }
        if (p.op === 'drive' && s.host && s.ready && !s.drive) {
            if ((s.version === 3 && p.parked !== true) ||
                (p.parked !== undefined && typeof p.parked !== 'boolean')) return;
            s.drive = true;
            s.deadline = this.now()+4000;
            if (!p.parked) for (const control of s.controls) control.enableHost();
        } else if (p.op === 'ack' && s.host && s.drive && Number.isSafeInteger(p.sequence) &&
            p.sequence > 0 && p.sequence <= s.sequence) {
            s.deadline = this.now()+4000;
        } else if (p.op === 'pose' && !s.host && s.ready && Number.isSafeInteger(p.sequence) &&
            p.sequence > s.sequence && Array.isArray(p.poses) && p.poses.length === s.controls.length && p.poses.every(pose)) {
            s.sequence = p.sequence;
            s.next = p.poses;
            s.deadline = this.now()+4000;
        }
    }

    private admit(epoch: string): void {
        const a = this.admission;
        if (!a) return;
        if (a.epoch !== epoch) { this.admission = undefined; return; }
        const now = this.now();
        if (now < a.next) return;
        let result: AcquiredCarts | 'pending' | undefined;
        let reason = now >= a.deadline ? 'The private wagon or a party player did not finish loading in time.' :
            'The party, private wagon bindings or world changed before boarding.';
        try { if (now < a.deadline) result = this.acquire(a.owner,a.copies,epoch,a.seats,a.version,a.procession); }
        catch (error) { reason = String(error); }
        if (result === 'pending') { a.next = now + 100; return; }
        this.admission = undefined;
        if (!result) {
            this.issue(reason);
            this.send({customPacketType:'boyhouse.helgenCart',version:a.version,run:a.id,epoch,op:'failed'});
            return;
        }
        this.session = {id:a.id,version:a.version,epoch,...result,ready:false,drive:false,sequence:0,deadline:a.deadline,sent:0};
    }

    tick(epoch: string): void {
        this.admit(epoch);
        const s = this.session;
        if (!s) return;
        try {
            if (s.epoch !== epoch) { this.reset(); return; }
            if (this.now() >= s.deadline || !s.controls.every(c => c.current()))
                throw Error(s.version === 4 ? (s.seats.pendingSeat?.() || s.procession?.positionIssue(s.waiting?.poses,s.waiting?.horsePoses) ||
                    'The carriage did not receive the next server position in time') : 'Carriage authority expired');
            if (!s.controls.every(c => c.ready())) return;
            const positioned = s.drive || !s.procession || s.procession.positioned();
            if (!s.seats.ready() || !positioned) {
                if (s.drive && s.version === 4 && this.now() - s.observedAt! > 5000)
                    throw Error(s.seats.pendingSeat?.() || 'A wagon rider lost their native seat');
                return;
            }
            if (!s.ready) { s.ready = true; this.report(s,'ready'); }
            if (s.version === 4) {
                if (!s.procession) throw Error('Missing procession controls');
                const last = s.waiting;
                if (last && s.procession.observed(last.poses,last.horsePoses)) {
                    this.report(s,'seen',{sequence:last.sequence});
                    s.waiting = undefined; s.observedAt = this.now();
                }
                if (s.waiting && this.now() - s.observedAt! >= 5000)
                    throw Error(s.procession.positionIssue(s.waiting.poses,s.waiting.horsePoses) || 'The horses or wagons did not reach the road position');
                if (!s.waiting && s.incoming) {
                    const frame = s.incoming;
                    s.procession.apply(frame.poses,frame.horsePoses);
                    s.waiting = frame; s.incoming = undefined;
                }
                return;
            }
            if (s.host && s.drive && this.now()-s.sent >= 125) {
                const poses = s.controls.map(c => c.sample());
                if (!poses.every(pose)) throw Error('Invalid native cart transform');
                s.sent = this.now();
                this.report(s,'sample',{sequence:++s.sequence,poses});
            } else if (s.next) {
                const poses = s.next;
                s.next = undefined;
                s.controls.forEach((control,i) => control.apply(poses[i]));
            }
        } catch (error) { this.reset(); this.report(s,'failed'); this.issue(error instanceof Error ? error.message : String(error),s.seats.seatDetails?.()); }
    }
}
