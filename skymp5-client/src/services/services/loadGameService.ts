import { ClientListener, CombinedController, Sp } from "./clientListener";
import { ChangeFormNpc } from "skyrimPlatform";
import { NetworkingService } from './networkingService';

export class LoadGameService extends ClientListener {
    get isLoadingPlatformSave(): boolean { return this._isCausedBySkyrimPlatform; }

    constructor(private sp: Sp, private controller: CombinedController) {
        super();
        this.controller.on("loadGame", () => this.onLoadGame());
        this.controller.on('newGame', () => {
            this._isCausedBySkyrimPlatform = false;
            this.onLoadGame(true);
        });
        this.controller.on('postLoadGame', (event?: { success: boolean }) => {
            if (event?.success !== false) return;
            this._isCausedBySkyrimPlatform = false;
            // Pre-load already invalidated the self/model. A failed attempt
            // cannot resume that campaign as ready without a fresh baseline.
            const generation = this.connectionGeneration;
            this.controller.once('tick', () => {
                if (generation !== this.connectionGeneration) return;
                const network = this.controller.lookupListener(NetworkingService);
                if (network.isConnected()) network.close('Skyrim could not load the multiplayer world.');
            });
        });
        for (const event of ['connectionAccepted', 'connectionDisconnect', 'connectionFailed', 'connectionDenied'] as const)
            controller.emitter.on(event, () => { ++this.connectionGeneration; });
    }

    public loadGame(pos: number[], rot: number[], worldOrCell: number, changeFormNpc: ChangeFormNpc = {}, loadOrder?: string[], time?: { seconds: number, minutes: number, hours: number }) {
        // Passing an object replaces the generated save's PlayerBase change form.
        // Omitting it would import two factions from the character used to make template.ess.
        try {
            // @ts-ignore
            this.sp.loadGame(pos, rot, worldOrCell, changeFormNpc, loadOrder, time);
        } catch (e) {
            // Hotfix non-vanilla headparts bug
            // @ts-ignore
            this.sp.loadGame(pos, rot, worldOrCell, {}, loadOrder, time);
        }
        this._isCausedBySkyrimPlatform = true;
    }

    public loadHelgenEscape(key: string): void {
        this._isCausedBySkyrimPlatform = true;
        try {
            const survivor = this.sp.nativeHelgenSurvivor?.(key, 'load') === true;
            if (!survivor && !this.sp.nativeHelgenCheckpoint(key, 'loadEscape'))
                throw Error('This profile is missing its Helgen escape save. Restore the Boyhouse saves from the PC where you escaped Helgen.');
            this.sp.writeLogs?.('BoyhouseProjection', String(Date.now()), survivor ? 'Loading the latest confirmed survivor quest save.' : 'Loading the original Helgen escape save.');
        } catch (error) {
            this._isCausedBySkyrimPlatform = false;
            throw error;
        }
    }

    private onLoadGame(isNewGame = false) {
        try {
            const expected = this.sp.storage?.boyhouseNativeHelgenExpected;
            const managed = expected === (isNewGame ? 'new' : 'checkpoint');
            if (this.sp.storage) delete this.sp.storage.boyhouseNativeHelgenExpected;
            const gameLoadEvent = {
                ...(managed ? {isNativeHelgen: true} : {}),
                isCausedBySkyrimPlatform: this._isCausedBySkyrimPlatform,
                isNewGame,
            };
            this.controller.emitter.emit("gameLoad", gameLoadEvent);
        } catch (e) {
            this.controller.once("tick", () => {
                this._isCausedBySkyrimPlatform = false;
            });
            throw e;
        }
        this.controller.once("tick", () => {
            this._isCausedBySkyrimPlatform = false;
        });
    }

    private _isCausedBySkyrimPlatform = false;
    private connectionGeneration = 0;
}
