import { lobbyPanelScript } from '../../campaign/lobbyPanel';
import { isLobbyState, lobbyCommand, LobbyState } from '../../campaign/lobbyState';
import { MsgType } from '../../messages';
import { ClientListener, CombinedController, Sp } from './clientListener';
import { NetworkingService } from './networkingService';

export class CampaignLobbyService extends ClientListener {
    private accepting = false;
    private state?: LobbyState;
    private generation = 0;
    private renderRetryAt = 0;

    constructor(private sp: Sp, private controller: CombinedController) {
        super();
        controller.emitter.on('connectionAccepted', () => {
            this.closePanel();
            this.accepting = true;
        });
        for (const event of ['connectionDisconnect', 'connectionDenied', 'connectionFailed'] as const)
            controller.emitter.on(event, () => this.end());
        controller.emitter.on('createActorMessage', e => {
            if (e.message.isMe) this.end();
        });
        controller.emitter.on('customPacketMessage', e => {
            if (!this.accepting) return;
            let packet;
            try { packet = JSON.parse(e.message.contentJsonDump); } catch { return; }
            if (packet?.customPacketType === 'boyhouse.nativeHelgen' && packet.version === 1 && packet.op === 'start') {
                this.closePanel(); return;
            }
            if (packet?.customPacketType !== 'boyhouse.lobby' || packet.version !== 1) return;
            if (packet.op === 'departed') { this.end(); return; }
            if (packet.op !== 'state' || !isLobbyState(packet)) return;
            const opening = !this.state;
            this.state = packet;
            ++this.generation;
            if (opening) controller.emitter.emit('campaignLobbyChanged', true);
            this.render();
        });
        controller.emitter.on('browserWindowLoaded', () => {
            if (this.state) this.render();
        });
        // Tilted discards executeJavaScript until CEF's OnLoadEnd. The page can
        // emit front-loaded while that native gate is still closed.
        controller.on('tick', () => {
            if (this.state && this.renderRetryAt && Date.now() >= this.renderRetryAt) this.render();
        });
        controller.on('browserMessage', event => {
            const [tag, token, action, value] = event.arguments;
            if (tag !== 'boyhouseCampaignLobby' || !this.state || this.generation !== token) return;
            if (action === 'rendered') {
                this.renderRetryAt = 0;
                return;
            }
            if (action === 'disconnect') {
                this.controller.lookupListener(NetworkingService).close();
                return;
            }
            const content = lobbyCommand(action, value);
            if (content) controller.emitter.emit('sendMessage', {
                message: { t: MsgType.CustomPacket, contentJsonDump: JSON.stringify(content) }, reliability: 'reliable',
            });
        });
    }

    private render(): void {
        this.renderRetryAt = this.state ? Date.now() + 1000 : 0;
        this.sp.browser.executeJavaScript(lobbyPanelScript(this.state, this.generation));
    }

    private closePanel(): void {
        if (!this.state) return;
        this.state = undefined;
        ++this.generation;
        this.render();
        this.controller.emitter.emit('campaignLobbyChanged', false);
    }

    private end(): void {
        this.accepting = false;
        this.closePanel();
    }
}
