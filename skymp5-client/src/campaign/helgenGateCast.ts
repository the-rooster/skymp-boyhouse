import type { ObjectReference } from 'skyrimPlatform';
import type { ReferenceSuppression } from './referenceSuppression';
import type { Sp } from '../services/services/clientListener';
import type { WorldBaseline, WorldProjection } from './worldProjection';

// These placed MQ101 actors belong to the party's opening. If left active at
// the shared gate, the original Imperial drivers and soldier attack Ralof.
const guards = [[0x654f5,0x47cba], [0x654f6,0x47cba], [0x654f9,0x46794]] as const;
const owner = 'helgenSharedGateCast';

function atGate(ref: ObjectReference | null): boolean {
    return !!ref && ref.getWorldSpace()?.getFormID() === 0x3c &&
        Math.hypot(ref.getPositionX()-20350,ref.getPositionY()+79500,ref.getPositionZ()-8480) < 4096;
}

export class HelgenGateCast {
    private active = false;
    private nextCheck = 0;

    constructor(private sp: Sp, private leases: () => ReferenceSuppression,
        private managedOriginal: (id:number) => boolean) {}

    select(target: WorldProjection, baseline: WorldBaseline): void {
        const self = baseline.messages.find(m => m.t === 33 && m.isMe && m.refrId === target.actor);
        this.active = (target.instance === '' || target.instance === 'campaign:'+target.campaignOwner+':helgen') &&
            self?.customPropsJsonDumps?.some((p: {propName:string;propValueJsonDump:string}) =>
                p.propName === owner && p.propValueJsonDump === 'true') === true;
        this.nextCheck = 0;
        if (!this.active) this.release();
    }

    release(): void {
        this.active = false;
        for (const [id] of guards) this.leases().release(owner,id);
    }

    update(now: number): void {
        if (!this.active || now < this.nextCheck) return;
        this.nextCheck = now+250;
        const playerNear = atGate(this.sp.Game.getPlayer());
        const leases = this.leases();
        for (const [id,base] of guards) {
            const ref = playerNear && !this.managedOriginal(id) && this.sp.ObjectReference.from(this.sp.Game.getFormEx(id));
            const hide = !!ref && !ref.isDeleted() && ref.getBaseObject()?.getFormID() === base && atGate(ref);
            if (hide && !leases.state.entries.get(id)?.owners.has(owner)) leases.acquire(owner,id);
            else if (!hide) leases.release(owner,id);
        }
    }

    get progress(): {ready:boolean;error?:string} {
        if (!this.active) return {ready:true};
        const leases = this.leases();
        const ids = guards.map(([id]) => id);
        return {ready:leases.isSettled(ids),error:ids.map(id => leases.error(id)).find(Boolean)};
    }
}
