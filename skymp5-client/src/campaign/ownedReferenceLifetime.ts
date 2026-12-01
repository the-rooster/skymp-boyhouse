import type { Movement } from '../sync/movement';
import type { FormModel } from '../view/model';

export interface SceneFacing {
    copy: number;
    target: number;
    yaw: number;
    ordinaryYaw: number;
    model: FormModel;
    // Set by the ordinary motion writer only when it updates a remote offset.
    restoreOffset?: (actor: import("skyrimPlatform").Actor, movement: Movement, facing: boolean) => void;
    movement?: FormModel['movement'];
}

export function ordinarySceneYaw(facing: SceneFacing): number {
    const movement = facing.model.movement;
    if (movement && movement !== facing.movement && Number.isFinite(movement.rot[2])) {
        facing.ordinaryYaw = ((movement.rot[2] % 360) + 360) % 360;
        facing.movement = movement;
    }
    return facing.ordinaryYaw;
}

export function maskHostedSceneYaw(movement: Movement, facing: SceneFacing): void {
    const yaw = ordinarySceneYaw(facing);
    // Direction is relative to rendered heading. Preserve world-space travel.
    if (movement.runMode !== 'Standing')
        movement.direction = ((movement.direction + movement.rot[2] - yaw) % 360 + 360) % 360;
    movement.rot[2] = yaw;
}

interface ReferenceWork {
    run(): void | Promise<void>;
    complete?(): void;
}

interface ReferenceOperation {
    work?: ReferenceWork;
    disposal: boolean;
    settled: boolean;
    error?: string;
}

export interface OwnedReference {
    readonly id: number;
    readonly handle: number;
    readonly generation: number;
    retired: boolean;
    sceneLook?: boolean;
    processionPeace?: {previous?:boolean; nextCheck:number; aggression?:number; assistance?:number;};
    carriageSpawnAI?: boolean;
    carriageRestraint?: {previous:boolean; nextWrite:number};
    cartMotion?: boolean;
    sceneFacing?: SceneFacing;
    // Most recent ordinary movement intent for this specific native lifetime.
    movementLook?: { id: number; handle: number } | null;
    work: ReferenceWork[];
    operation?: ReferenceOperation;
    error?: string;
    cleanupFailed?: boolean;
}

export interface OwnedReferenceState {
    version: 1;
    generation: number;
    spawnedInWorld?: boolean;
    references: Map<number, OwnedReference>;
    queue: number[];
    queued: Set<number>;
    cursor: number;
}

export interface OwnedReferenceAdapter {
    identity(id: number): number;
    getCarriageRestrained?(id:number,handle:number):boolean | undefined;
    ignoreCombat?(id:number,handle:number,ignore:boolean):boolean|undefined;
    reportPeace?(id:number,previous:boolean):void;
    dispose(id: number, handle: number): Promise<void>;
    released(id: number): void;
    report(id: number, error: string): void;
    canStart?(id: number, handle: number): boolean;
}

// Native promises only settle records. All following work and cleanup run on
// update, with identity checked again. No native wrapper survives a callback.
export class OwnedReferenceLifetime {
    static createState(): OwnedReferenceState {
        return { version: 1, generation: 0, references: new Map(), queue: [], queued: new Set(), cursor: 0 };
    }

    readonly state: OwnedReferenceState;
    private adapter: OwnedReferenceAdapter;
    private limit: number;

    constructor(adapter: OwnedReferenceAdapter, state = OwnedReferenceLifetime.createState(), limit = 4096) {
        this.adapter = adapter; this.state = state; this.limit = limit;
    }

    claim(id: number): OwnedReference {
        this.state.spawnedInWorld = true;
        if (!Number.isInteger(id) || id < 0xff000000 || id > 0xffffffff) throw Error('Only temporary references can be owned');
        if (this.state.references.has(id)) throw Error('Reference is already owned or awaiting cleanup');
        this.requireCapacity();
        const generation = this.state.generation;
        const handle = this.adapter.identity(id);
        if (!handle || generation !== this.state.generation) throw Error('Cannot capture reference identity');
        const reference: OwnedReference = { id, handle, generation, retired: false, work: [] };
        this.state.references.set(id, reference);
        return reference;
    }

    requireCapacity(): void {
        if (this.state.references.size >= this.limit) throw Error('Owned reference limit exceeded');
    }

    isCurrent(reference: OwnedReference): boolean {
        return this.contains(reference) && !reference.retired;
    }

    setCarriageRestraint(ref:OwnedReference, actor:import('skyrimPlatform').Actor, active:boolean):boolean {
        if (!this.contains(ref) || this.adapter.identity(ref.id) !== ref.handle ||
            actor.getFormID() !== ref.id || (active && ref.retired)) return false;
        let held=ref.carriageRestraint;
        if (!active && !held) return true;
        const read = () => this.adapter.getCarriageRestrained?.(ref.id,ref.handle);
        const current=read();
        if (!active) {
            // A different life state (e.g. dead or unconscious) must not be overwritten.
            if (!held!.previous && current === true) {
                actor.setRestrained(false);
                if (read() === true) return false;
            }
            delete ref.carriageRestraint;
            return true;
        }
        if (current === undefined) return false;
        if (!held) held=ref.carriageRestraint={previous:current,nextWrite:0};
        if (current) return true;
        if (Date.now() < held.nextWrite) return false;
        held.nextWrite=Date.now()+200;
        actor.setRestrained(true);
        return read() === true;
    }

    resumeCarriageAI(ref:OwnedReference, actor:import('skyrimPlatform').Actor, keepPeace:boolean):void {
        if (ref.carriageSpawnAI === undefined) return;
        if (!this.isCurrent(ref) || this.adapter.identity(ref.id) !== ref.handle || actor.getFormID() !== ref.id)
            throw Error('The carriage actor changed before its AI resumed.');
        const enabled=ref.carriageSpawnAI;
        actor.enableAI(enabled);
        // Enabling AI may allocate a fresh process. Reassert the truce before the next game step.
        if (actor.isAIEnabled() !== enabled || (keepPeace && enabled && !this.setProcessionPeace(ref,actor,true))) {
            actor.enableAI(false);
            throw Error('The private carriage actor could not resume protected AI.');
        }
        delete ref.carriageSpawnAI;
    }

    // The engine's Ignore Combat package bit is independent of ordinary
    // Aggression/Assistance values. Keep its original value for this handle.
    setProcessionPeace(ref:OwnedReference, actor:import('skyrimPlatform').Actor, enabled:boolean):boolean {
        if (!this.contains(ref) || this.adapter.identity(ref.id) !== ref.handle ||
            actor.getFormID() !== ref.id || (enabled && ref.retired)) return false;
        let held = ref.processionPeace;
        if (!enabled) {
            if (!ref.retired && ref.carriageSpawnAI !== undefined) this.resumeCarriageAI(ref,actor,false);
            if (!held) return true;
            if (held.previous !== undefined) this.adapter.ignoreCombat?.(ref.id,ref.handle,held.previous);
            // A hot reload can retire a copy created by the previous JS release.
            if (held.aggression) actor.modActorValue('Aggression',-held.aggression);
            if (held.assistance) actor.modActorValue('Assistance',-held.assistance);
            delete ref.processionPeace;
            return true;
        }
        if (!this.adapter.ignoreCombat) throw Error('The carriage requires an updated Skyrim Platform client.');
        if (!held) held = ref.processionPeace = {nextCheck:0};
        const previous = this.adapter.ignoreCombat(ref.id,ref.handle,true);
        if (previous === undefined) return false; // Disabled actor has no AI process yet.
        if (held.previous === undefined) {
            held.previous = previous;
            this.adapter.reportPeace?.(ref.id,previous);
        }
        if (Date.now() >= held.nextCheck) {
            held.nextCheck=Date.now()+200;
            if (actor.isWeaponDrawn()) actor.sheatheWeapon();
        }
        return true;
    }

    enqueue(reference: OwnedReference, run: ReferenceWork['run'], complete?: ReferenceWork['complete']): boolean {
        if (!this.isCurrent(reference)) return false;
        if (reference.work.length >= 16) throw Error('Reference work queue limit exceeded');
        reference.work.push({ run, complete }); this.schedule(reference.id);
        return true;
    }

    retire(reference: OwnedReference): void {
        if (!this.contains(reference)) return;
        reference.retired = true; reference.work = [];
        // Do not retain old FormViews through a completed spawn callback.
        if (reference.operation) reference.operation.work = undefined;
        this.schedule(reference.id);
    }

    retireAll(): void { this.state.references.forEach(reference => this.retire(reference)); }

    forgetWorld(): void {
        this.state.spawnedInWorld = false;
        this.state.references.forEach(reference => {
            reference.retired = true; reference.work = [];
            if (reference.operation) reference.operation.work = undefined;
        });
        ++this.state.generation;
        this.state.references.clear(); this.state.queue = []; this.state.queued.clear(); this.state.cursor = 0;
    }

    // A coordinator must wait for actual native disposal, not just cancellation.
    hasRetiringReferences(): boolean {
        return Array.from(this.state.references.values()).some(reference => reference.retired);
    }

    hasNativeOperation(id: number, handle?: number): boolean {
        const reference = this.state.references.get(id);
        return !!reference && (handle === undefined || reference.handle === handle) &&
            !!reference.operation && !reference.operation.settled;
    }

    update(budget = 16): void {
        if (!Number.isInteger(budget) || budget < 1 || budget > 64) throw Error('Invalid reference work budget');
        const count = Math.min(budget, this.state.queue.length - this.state.cursor);
        const generation = this.state.generation;
        for (let i = 0; i < count && generation === this.state.generation; ++i) {
            const id = this.state.queue[this.state.cursor++]; this.state.queued.delete(id);
            const reference = this.state.references.get(id);
            if (reference) this.advance(reference);
        }
        if (this.state.cursor > 1024 || this.state.cursor === this.state.queue.length) {
            this.state.queue = this.state.queue.slice(this.state.cursor); this.state.cursor = 0;
        }
    }

    private contains(reference: OwnedReference): boolean {
        return reference.generation === this.state.generation && this.state.references.get(reference.id) === reference;
    }

    private schedule(id: number): void {
        if (!this.state.queued.has(id)) { this.state.queued.add(id); this.state.queue.push(id); }
    }

    private start(reference: OwnedReference, run: ReferenceWork['run'], operation: ReferenceOperation): void {
        reference.operation = operation;
        const finish = (error?: unknown) => {
            operation.settled = true;
            if (error !== undefined) operation.error = String(error);
            if (this.contains(reference)) this.schedule(reference.id);
        };
        try { Promise.resolve(run()).then(() => finish(), finish); }
        catch (error) { finish(error); }
    }

    private release(reference: OwnedReference): void {
        if (!this.contains(reference)) return;
        this.state.references.delete(reference.id);
        this.adapter.released(reference.id);
    }

    private advance(reference: OwnedReference): void {
        const wasRetired = reference.retired;
        try {
            const operation = reference.operation;
            if (operation && !operation.settled) return;
            if (reference.cleanupFailed) return;
            if (operation) {
                reference.operation = undefined;
                if (operation.error) {
                    if (operation.disposal) reference.cleanupFailed = true;
                    throw Error(operation.error);
                }
            }
            const identity = this.adapter.identity(reference.id);
            if (!this.contains(reference)) return;
            if (identity !== reference.handle) {
                // The original vanished or the numeric FormID was reused. Never
                // touch the replacement, even if it has the same NPC base.
                this.release(reference); return;
            }
            if (operation?.disposal) {
                reference.cleanupFailed = true;
                throw Error('Native deletion completed without deleting the owned reference');
            }
            if (!reference.retired && operation?.work?.complete) operation.work.complete();
            if (!this.contains(reference)) return;
            if (this.adapter.canStart && !this.adapter.canStart(reference.id, reference.handle)) {
                this.schedule(reference.id); return;
            }
            if (reference.retired) {
                this.start(reference, () => this.adapter.dispose(reference.id, reference.handle),
                    { disposal: true, settled: false });
            } else {
                const work = reference.work.shift();
                if (work) this.start(reference, work.run, { work, disposal: false, settled: false });
            }
        } catch (error) {
            if (!this.contains(reference)) return;
            if (wasRetired) reference.cleanupFailed = true;
            reference.error = String(error);
            this.retire(reference);
            this.adapter.report(reference.id, reference.error);
        }
    }
}
