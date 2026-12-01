import type { Sp } from '../services/services/clientListener';

export interface VisualSeat { index:number; x:number; y:number; visible:boolean; }
export interface VisualWagons { status:string; seats:VisualSeat[]; horses:number[][]; carts:number[][]; }

// Native render nodes have no game FormIDs. Party names use their projected
// head positions. No actor, AI, physics, scripted reference or save is created.
export class NativeHelgenOverflow {
    private mask=0;
    private status='';
    constructor(private sp:Sp) {}
    update(stage:number,guests:Set<number>):void {
        let mask=0;
        if (stage>=15 && stage<50)
            for (const guest of Array.from(guests)) if (Number.isInteger(guest) && guest>=0 && guest<28) mask|=1<<guest;
        if (!mask) this.retire();
        else this.mask=mask;
    }
    get active():boolean { return !!this.mask; }
    frame():VisualSeat[] {
        if (!this.mask) return [];
        const state=this.sp.updateNativeHelgenVisuals(this.mask);
        if (state.status!==this.status) {
            this.status=state.status;
            if (this.status) this.sp.writeLogs('BoyhouseProjection',String(Date.now()),'Trailing wagon display: '+this.status);
        }
        return state.seats.filter(s=>Number.isInteger(s.index) && s.index>=0 && s.index<28 &&
            !!(this.mask&(1<<s.index)) && s.visible===true && Number.isFinite(s.x) && Number.isFinite(s.y));
    }
    retire():void {
        if (this.mask) this.sp.updateNativeHelgenVisuals(0);
        this.mask=0; this.status='';
    }
    forgetWorld():void { this.retire(); }
}

