import type { Sp } from '../services/services/clientListener';

// Skyrim's actor updates and ordinary Papyrus game time stop in our menu.
// Real-time network ticks continue to receive the party release.
export class NativeHelgenNaming {
    private enabled = false;
    private released = false;
    private waiting = false;
    private paused = false;
    private nextSend = 0;
    private deadline = 0;
    private text?: number;
    private visibility?: ReturnType<Sp['getTextsVisibility']>;

    constructor(private sp: Sp, private send: () => void) {}

    configure(enabled: boolean, released: boolean): void {
        this.stop();
        this.enabled = enabled;
        this.released = released;
    }
    get shouldWait(): boolean { return this.enabled && !this.released && !this.waiting; }
    get gamePaused(): boolean { return this.paused; }

    named(atSquare: boolean): void {
        if (!this.enabled || this.released || this.waiting) return;
        this.waiting = true;
        this.deadline = Date.now()+125000;
        if (atSquare && this.sp.setNativeHelgenNamingPause(true)) {
            this.paused = true;
            this.visibility = this.sp.getTextsVisibility();
            this.sp.setTextsVisibility('on');
            this.text = this.sp.createText(48,80,'Waiting for your party to finish creating their characters…',[1,1,1,1]);
            this.sp.setTextSize(this.text,0.8);
            this.sp.writeLogs('BoyhouseProjection',String(Date.now()),'Paused at the original Helgen naming ceremony for party members.');
        }
        this.tick();
    }
    pending(): void {
        if (this.waiting && !this.released) this.deadline=Date.now()+125000;
    }
    tick(): void {
        if (!this.waiting) return;
        const now = Date.now();
        if (now >= this.deadline) {
            this.release();
            return;
        }
        if (now < this.nextSend) return;
        this.nextSend = now+3000; this.send();
    }
    release(): void {
        this.released = true;
        this.stop();
    }
    stop(): void {
        this.waiting = false; this.nextSend = 0; this.enabled = false;
        if (this.paused) {
            this.sp.setNativeHelgenNamingPause(false);
            this.paused = false;
            this.sp.writeLogs('BoyhouseProjection',String(Date.now()),'Released the Helgen party naming pause.');
        }
        if (this.text !== undefined) { this.sp.destroyText(this.text); this.text = undefined; }
        if (this.visibility !== undefined) { this.sp.setTextsVisibility(this.visibility); this.visibility = undefined; }
    }
}

