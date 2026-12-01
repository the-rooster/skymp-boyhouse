import type { Actor } from 'skyrimPlatform';
import type { Sp } from '../services/services/clientListener';
import { getAppearance } from '../sync/appearance';
import { getEquipment } from '../sync/equipment';

/** The key is private to one authenticated character on one campaign run. */
export class NativeHelgenCheckpoints {
    private revisionSupported = true;
    constructor(private sp: Sp, private key: string) {
        if (!/^[0-9a-f]{32}$/.test(key)) throw Error('Invalid Helgen checkpoint key');
    }
    revision(): string|undefined {
        if (!this.revisionSupported) return;
        try {
            const revision=this.sp.nativeHelgenCheckpoint(this.key,'revision');
            if (typeof revision==='string') return revision;
        } catch { /* An older platform only supports its original checkpoint operations. */ }
        this.revisionSupported=false;
        return undefined;
    }
    available(): boolean { return this.escapeAvailable() || this.sp.nativeHelgenCheckpoint(this.key, 'available'); }
    resume(): boolean {
        // If the connection dropped between the final save and its server
        // receipt, replay the escaped player handoff instead of the Keep.
        return this.sp.nativeHelgenCheckpoint(this.key, 'loadEscape') || this.sp.nativeHelgenCheckpoint(this.key, 'load');
    }
    save(): void { this.sp.nativeHelgenCheckpoint(this.key, 'save'); }
    saveEscape(): void { this.sp.nativeHelgenCheckpoint(this.key, 'saveEscape'); }
    escapeAvailable(): boolean { return this.sp.nativeHelgenCheckpoint(this.key, 'escapeAvailable'); }
}

export function captureHelgenCharacter(player: Actor) {
    if (player.getFormID() !== 0x14) throw Error('The Helgen character must be the local player');
    // getEquipment returns the player's complete inventory, retaining wear
    // slots, charges and names on individual stacks. Read it exactly once.
    const equipment = getEquipment(player, 0);
    // The actor's list holds learned spells. Starting spells can instead live
    // on the player base or selected race. Keep only spells still known.
    const known = new Set<number>();
    for (const source of [player, player.getLeveledActorBase(), player.getRace()]) {
        const count = source?.getSpellCount() ?? 0;
        for (let i = 0; i < count; ++i) {
            const spell = source!.getNthSpell(i);
            if (spell && player.hasSpell(spell)) known.add(spell.getFormID());
        }
    }
    const actorValues: Record<string, number> = {level: player.getLevel()};
    for (const pool of ['health', 'magicka', 'stamina']) {
        actorValues[pool] = player.getBaseActorValue(pool);
        actorValues[pool + 'Percentage'] = player.getActorValuePercentage(pool);
    }
    for (const rate of ['healRate', 'magickaRate', 'staminaRate']) {
        actorValues[rate] = player.getBaseActorValue(rate);
        actorValues[rate+'Mult'] = player.getBaseActorValue(rate+'Mult');
    }
    return { appearance: getAppearance(player), inventory: equipment.inv, equipment, actorValues,
        spells: Array.from(known).sort((a, b) => a - b) };
}
