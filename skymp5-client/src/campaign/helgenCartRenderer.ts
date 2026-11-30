export type CartVector = [number, number, number];
export type CartPose = [CartVector, CartVector];
export interface CartControl {
    current(): boolean;
    enableHost(): void;
    ready(): boolean;
    sample(): CartPose;
    apply(pose: CartPose): void;
    release(): void;
}
interface Session {
    id: string; epoch: string; host: boolean; controls: CartControl[];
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
export class HelgenCartRenderer {
    private session?: Session;
    constructor(private acquire: (owner: number, copies: number[], epoch: string) =>
        { host: boolean; controls: CartControl[] } | undefined,
        private send: (packet: Record<string,unknown>) => void, private now = () => Date.now()) {}

    reset(): void {
        const s = this.session;
        this.session = undefined;
        if (s) for (const control of s.controls) control.release();
    }

    private report(s: Session, op: string, fields: Record<string,unknown> = {}): void {
        this.send({customPacketType:'boyhouse.helgenCart',version:1,run:s.id,epoch:s.epoch,op,...fields});
    }

    packet(p: any, epoch: string): void {
        if (!p || p.customPacketType !== 'boyhouse.helgenCart' || p.version !== 1 ||
            !token(p.run) || !token(epoch) || p.epoch !== epoch) return;
        const s = this.session;
        if (p.op === 'begin') {
            if (s || !copy(p.owner) || !Array.isArray(p.copies) || p.copies.length !== 2 ||
                !p.copies.every(copy) || p.copies[0] === p.copies[1]) return;
            const result = this.acquire(p.owner,p.copies,epoch);
            if (!result) {
                this.send({customPacketType:'boyhouse.helgenCart',version:1,run:p.run,epoch,op:'failed'});
                return;
            }
            this.session = {id:p.run,epoch,...result,ready:false,drive:false,sequence:0,deadline:this.now()+10000,sent:0};
            return;
        }
        if (!s || s.id !== p.run || s.epoch !== epoch) return;
        if (p.op === 'stop') { this.reset(); return; }
        if (p.op === 'drive' && s.host && s.ready && !s.drive) {
            s.drive = true;
            s.deadline = this.now()+4000;
            for (const control of s.controls) control.enableHost();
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

    tick(epoch: string): void {
        const s = this.session;
        if (!s) return;
        try {
            if (s.epoch !== epoch) { this.reset(); return; }
            if (this.now() >= s.deadline || !s.controls.every(c => c.current()))
                throw Error('Carriage authority expired');
            if (!s.controls.every(c => c.ready())) return;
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
