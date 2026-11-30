import { QuestJournalReplica } from "../../campaign/questJournalReplica";
import { MsgType } from "../../messages";
import { ClientListener, CombinedController, Sp } from "./clientListener";
import { NetworkingService } from './networkingService';

export class CampaignQuestService extends ClientListener {
    readonly replica = new QuestJournalReplica();
    private hudScheduled = false;

    constructor(private sp: Sp, private controller: CombinedController) {
        super();
        controller.emitter.on("connectionAccepted", () => {
            if (!controller.lookupListener(NetworkingService).packetEpochRequired) this.subscribe();
        });
        controller.emitter.on('campaignProjectionPending', () => this.replica.clear());
        controller.emitter.on('campaignProjectionReady', () => this.subscribe());
        // A creation gate may have refused the first subscription. Establish a
        // fresh nonce once the server accepts appearance and loadout is settled.
        controller.emitter.on('playerCreationComplete', () => this.subscribe());
        for (const event of ["connectionDisconnect", "connectionDenied", "connectionFailed"] as const)
            controller.emitter.on(event, () => this.replica.clear());
        controller.emitter.on("customPacketMessage", event => {
            try {
                if (this.replica.accept(JSON.parse(event.message.contentJsonDump)) &&
                    this.replica.hasPendingObjectives && !this.hudScheduled) {
                    this.hudScheduled = true;
                    this.controller.once("update", () => this.notifyObjectives());
                }
            }
            catch { /* Ignore invalid JSON; do not replace the current projection. */ }
        });
    }

    private notifyObjectives(): void {
        this.hudScheduled = false;
        for (const change of this.replica.takeObjectiveChanges()) {
            const match = /^([0-9a-f]{1,6}):([^:/\\]+)$/i.exec(change.quest);
            if (!match) continue;
            const form = this.sp.Game.getFormFromFile(parseInt(match[1], 16), match[2]);
            if (!form) continue;
            const raw = this.sp.getQuestObjectiveText?.(form.getFormID(), change.index);
            // Alias markup belongs to the visited campaign. Do not expand
            // it against the local single-player save.
            const name = form.getName();
            const text = raw && !/[<>]/.test(raw) ? raw :
                name ? `${name} (objective ${change.index})` : undefined;
            if (!text) continue;
            const label = change.status === "failed" ? "Failed" : change.status === "completed" ? "Completed" : "New objective";
            this.sp.Debug.notification(`${label} — ${text}`);
        }
    }

    private subscribe(): void {
        const subscriptionId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        this.replica.begin(subscriptionId);
        this.controller.emitter.emit('sendMessage', {
            message: { t: MsgType.CustomPacket, contentJsonDump: JSON.stringify({
                customPacketType: 'boyhouse.questJournal', action: 'subscribe', subscriptionId,
            }) }, reliability: 'reliable',
        });
    }

    printJournal(): void {
        const journal = this.replica.snapshot();
        if (!journal) return this.sp.printConsole(`[Boyhouse] ${this.replica.error}`);
        this.sp.printConsole(`[Boyhouse] Campaign ${journal.campaignOwner}, revision ${journal.revision}, ${Object.keys(journal.quests).length} journal entries`);
        for (const [id, quest] of Object.entries(journal.quests))
            this.sp.printConsole(`${id}: ${JSON.stringify(quest)}`);
    }
}
