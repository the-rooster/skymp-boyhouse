import { DxScanCode, MenuOpenEvent } from 'skyrimPlatform';
import { partyPanelScript } from '../../campaign/partyPanel';
import { isPartyMenuState, partyErrorText, partyMenuCommand, PartyMenuState } from '../../campaign/partyMenuState';
import { MsgType } from '../../messages';
import { QueryKeyCodeBindings } from '../events/queryKeyCodeBindings';
import { BrowserService } from './browserService';
import { ClientListener, CombinedController, Sp } from './clientListener';

const HOTKEY = DxScanCode.F3;
const HOTKEY_NAME = 'F3';
const POLL_MS = 2000;
// The menu reports a missing party system after this long without a reply.
const UNAVAILABLE_MS = 4000;

// In-game party menu over the existing boyhouse.instance commands. The server
// remains the authority; this view only sends requests and shows its replies.
export class CampaignPartyService extends ClientListener {
    private inWorld = false;
    private open = false;
    private state?: PartyMenuState;
    private error?: string;
    private notice?: string;
    private generation = 0;
    private rendered = '';
    private openedAt = 0;
    private toggledAt = 0;
    private pollAt = 0;
    private renderRetryAt = 0;
    private leaving = false;
    private notifications: string[] = [];

    constructor(private sp: Sp, private controller: CombinedController) {
        super();
        controller.emitter.on('createActorMessage', e => {
            if (e.message.isMe) this.inWorld = true;
        });
        for (const event of ['connectionDisconnect', 'connectionDenied', 'connectionFailed'] as const) {
            controller.emitter.on(event, () => {
                this.inWorld = false;
                this.state = undefined;
                this.close();
            });
        }
        controller.emitter.on('queryKeyCodeBindings', e => this.onKeys(e));
        controller.emitter.on('customPacketMessage', e => {
            let packet;
            try { packet = JSON.parse(e.message.contentJsonDump); } catch { return; }
            if (packet?.customPacketType === 'boyhouse.instance') this.onPacket(packet);
        });
        controller.on('browserMessage', event => {
            const [tag, token, action, value] = event.arguments;
            if (tag !== 'boyhouseParty' || !this.open) return;
            // Closing never depends on which drawing the player saw.
            if (action === 'close') { this.close(); return; }
            if (token !== this.generation) return;
            if (action === 'rendered') { this.renderRetryAt = 0; return; }
            const content = partyMenuCommand(action, value);
            if (!content) return;
            if (action === 'leave') this.leaving = true;
            this.error = undefined;
            this.send(content);
        });
        controller.on('menuOpen', (e: MenuOpenEvent) => {
            if (this.open && this.browser().isGameMenu(e.name)) this.close();
        });
        // Tilted can discard executeJavaScript before CEF finishes loading.
        controller.on('tick', () => {
            if (!this.open) return;
            const now = Date.now();
            if (now >= this.pollAt) {
                this.pollAt = now + POLL_MS;
                this.send({ customPacketType: 'boyhouse.instance', action: 'status' });
            }
            if (!this.state && !this.notice && now - this.openedAt >= UNAVAILABLE_MS) {
                this.notice = 'Parties aren’t available on this server right now.';
                this.render(true);
            } else if (this.renderRetryAt && now >= this.renderRetryAt) this.render(true);
        });
        // Papyrus notifications need the game thread.
        controller.on('update', () => {
            for (const text of this.notifications.splice(0)) this.sp.Debug.notification(text);
        });
    }

    private browser(): BrowserService {
        return this.controller.lookupListener(BrowserService);
    }

    private onKeys(e: QueryKeyCodeBindings): void {
        const toggle = e.isDown([HOTKEY]);
        if (!toggle && !(this.open && e.isDown([DxScanCode.Escape]))) return;
        // The browser can report the same key press as a page key event.
        if (Date.now() - this.toggledAt < 300) return;
        if (this.open) this.close();
        else if (toggle) this.show();
    }

    private show(): void {
        if (this.open || !this.inWorld || !this.browser().canOpenOverlay()) return;
        this.open = true;
        this.openedAt = this.toggledAt = Date.now();
        this.pollAt = 0;
        this.notice = undefined;
        this.error = undefined;
        this.controller.emitter.emit('partyMenuChanged', true);
        this.render(true);
    }

    private close(): void {
        if (!this.open) return;
        this.open = false;
        this.toggledAt = Date.now();
        this.renderRetryAt = 0;
        ++this.generation;
        this.rendered = '';
        this.sp.browser.executeJavaScript(partyPanelScript(null));
        this.controller.emitter.emit('partyMenuChanged', false);
    }

    private onPacket(packet: Record<string, unknown>): void {
        if (isPartyMenuState(packet.party)) {
            this.notifyChanges(this.state, packet.party);
            this.state = packet.party;
            this.notice = undefined;
        }
        // Status polls also succeed, so an error stays until the next click.
        if (packet.ok === false) {
            this.error = partyErrorText(packet.error);
            this.leaving = false;
        }
        if (this.open) this.render(false);
    }

    private notifyChanges(before: PartyMenuState | undefined, after: PartyMenuState): void {
        const name = (state: PartyMenuState, id: number) => state.players.find(p => p.id === id)?.name ?? 'Someone';
        const offer = after.leader === null ? after.invitation?.leader : undefined;
        const previousOffer = before && before.leader === null ? before.invitation?.leader : undefined;
        if (offer !== undefined && offer !== previousOffer && !this.open)
            this.notifications.push(`${name(after, offer)} invited you to a party. Press ${HOTKEY_NAME} to answer.`);
        if (!before || before.self !== after.self) return;
        const members = (state: PartyMenuState) => new Set(state.leader === null ? [] :
            state.players.filter(p => p.leader === state.leader).map(p => p.id));
        const was = members(before), now = members(after);
        if (before.leader !== null && after.leader === null) {
            if (!this.leaving) this.notifications.push('You’re no longer in a party.');
        } else {
            now.forEach(id => {
                if (!was.has(id) && id !== after.self && was.size) this.notifications.push(`${name(after, id)} joined the party.`);
            });
            was.forEach(id => {
                if (!now.has(id) && id !== after.self && now.size) this.notifications.push(`${name(before, id)} left the party.`);
            });
        }
        if (after.leader === null) this.leaving = false;
    }

    private render(force: boolean): void {
        if (!this.open) return;
        const view = { hotkey: HOTKEY_NAME, notice: this.notice, error: this.error };
        // Countdown refreshes keep the drawing; a changed roster invalidates old clicks.
        const key = JSON.stringify([this.state && { ...this.state, invitation: this.state.invitation?.leader }, view]);
        if (key !== this.rendered) {
            this.rendered = key;
            ++this.generation;
        } else if (!force && !this.state?.invitation) return;
        this.renderRetryAt = Date.now() + 1000;
        this.sp.browser.executeJavaScript(partyPanelScript(this.state ?? null, this.generation, view));
    }

    private send(content: Record<string, unknown>): void {
        this.controller.emitter.emit('sendMessage', {
            message: { t: MsgType.CustomPacket, contentJsonDump: JSON.stringify(content) }, reliability: 'reliable',
        });
    }
}
