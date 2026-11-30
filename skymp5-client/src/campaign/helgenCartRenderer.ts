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
export interface CartSeat { actor: number; slot: number; }
export interface SeatControl {
    halt(): void;
    ready(): boolean;
    release(arrived: boolean): void;
}
interface Session {
    id: string; epoch: string; host: boolean; controls: CartControl[]; seats: SeatControl;
    ready: boolean; drive: boolean; sequence: number; deadline: number; sent: number;
    next?: CartPose[];
}
const token = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x);
const copy = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0xff000000 && x <= 0xffffffff;
const vector = (x: unknown): x is CartVector => Array.isArray(x) && x.length === 3 && x.every(Number.isFinite);
const pose = (x: unknown): x is CartPose => Array.isArray(x) && x.length === 2 && vector(x[0]) && vector(x[1]) &&
    x[0].every(n => Math.abs(n) <= 60000000) && x[1].every(n => Math.abs(n) <= 360);

// All entry points except reset run on engine updates. Never accept native IDs
// from a packet: the adapter independently resolves both fixed original records.
interface Admission {id: string; owner: number; copies: number[]; seats: CartSeat[]; epoch: string; deadline: number; next: number;}

export class HelgenCartRenderer {
    private admission?: Admission;
    private session?: Session;
    constructor(private acquire: (owner: number, copies: number[], epoch: string, seats: CartSeat[]) =>
        { host: boolean; controls: CartControl[]; seats: SeatControl } | 'pending' | undefined,
        private send: (packet: Record<string,unknown>) => void, private now = () => Date.now()) {}

    reset(arrived = false): void {
        const s = this.session;
        this.session = undefined;
        this.admission = undefined;
        if (s) {
            s.seats.release(arrived);
            for (const control of s.controls) control.release(arrived);
        }
    }

    private report(s: Session, op: string, fields: Record<string,unknown> = {}): void {
        this.send({customPacketType:'boyhouse.helgenCart',version:2,run:s.id,epoch:s.epoch,op,...fields});
    }

    packet(p: any, epoch: string): void {
        if (!p || p.customPacketType !== 'boyhouse.helgenCart' || p.version !== 2 ||
            !token(p.run) || !token(epoch) || p.epoch !== epoch) return;
        const s = this.session;
        if (p.op === 'begin') {
            if (s || this.admission || !copy(p.owner) || !Array.isArray(p.copies) || p.copies.length !== 2 ||
                !p.copies.every(copy) || p.copies[0] === p.copies[1]) return;
            if (!Array.isArray(p.seats) || p.seats.length < 1 || p.seats.length > 4 ||
                p.seats.some((v: CartSeat) => !v || !copy(v.actor) || !Number.isInteger(v.slot) || v.slot < 0 || v.slot > 3) ||
                p.seats[0].actor !== p.owner || p.seats.some((v: CartSeat,i: number) =>
                    v.slot !== i + (p.seats.length === 2 || p.seats.length === 3 ? 1 : 0)) ||
                new Set(p.seats.map((v: CartSeat) => v.actor)).size !== p.seats.length ||
                new Set(p.seats.map((v: CartSeat) => v.slot)).size !== p.seats.length) {
                this.send({customPacketType:'boyhouse.helgenCart',version:2,run:p.run,epoch,op:'failed'});
                return;
            }
            this.admission = {id:p.run,owner:p.owner,copies:p.copies,epoch,seats:p.seats,deadline:this.now()+8000,next:0};
            this.admit(epoch);
            return;
        }
        if (p.op === 'stop' && this.admission?.id === p.run && this.admission?.epoch === epoch) {
            this.admission = undefined;
            return;
        }
        if (!s || s.id !== p.run || s.epoch !== epoch) return;
        if (p.op === 'halt' && s.ready) { s.seats.halt(); return; }
        if (p.op === 'stop') { this.reset(p.reason === 'arrived'); return; }
        if (p.op === 'drive' && s.host && s.ready && !s.drive) {
            if (p.parked !== undefined && typeof p.parked !== 'boolean') return;
            s.drive = true;
            s.deadline = this.now()+4000;
            if (!p.parked) for (const control of s.controls) control.enableHost();
        } else if (p.op === 'ack' && s.host && s.drive && Number.isSafeInteger(p.sequence) &&
            p.sequence > 0 && p.sequence <= s.sequence) {
            s.deadline = this.now()+4000;
        } else if (p.op === 'pose' && !s.host && s.ready && Number.isSafeInteger(p.sequence) &&
            p.sequence > s.sequence && Array.isArray(p.poses) && p.poses.length === 2 && p.poses.every(pose)) {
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
        const result = now < a.deadline ? this.acquire(a.owner,a.copies,epoch,a.seats) : undefined;
        if (result === 'pending') { a.next = now + 100; return; }
        this.admission = undefined;
        if (!result) {
            this.send({customPacketType:'boyhouse.helgenCart',version:2,run:a.id,epoch,op:'failed'});
            return;
        }
        this.session = {id:a.id,epoch,...result,ready:false,drive:false,sequence:0,deadline:a.deadline,sent:0};
    }

    tick(epoch: string): void {
        this.admit(epoch);
        const s = this.session;
        if (!s) return;
        try {
            if (s.epoch !== epoch) { this.reset(); return; }
            if (this.now() >= s.deadline || !s.controls.every(c => c.current()))
                throw Error('Carriage authority expired');
            if (!s.controls.every(c => c.ready()) || !s.seats.ready()) return;
            if (!s.ready) { s.ready = true; this.report(s,'ready'); }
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
        } catch { this.reset(); this.report(s,'failed'); }
    }
}
