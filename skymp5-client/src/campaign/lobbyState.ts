export interface LobbyPlayer {
    id: number;
    name: string;
    ready: boolean;
    leader: number | null;
    wagonOnboarding?: boolean;
}

export interface LobbyState {
    self: number;
    players: LobbyPlayer[];
    inviteFrom: number | null;
    openingAvailable: boolean;
    nativeHelgen?: boolean;
    wagonRehearsal?: boolean;
    wagonOnboarding?: boolean;
    openingReason?: string;
    error?: string;
}

const id = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;

export function isLobbyState(value: unknown): value is LobbyState {
    if (!value || typeof value !== 'object') return false;
    const state = value as Partial<LobbyState>;
    if (!id(state.self) || typeof state.openingAvailable !== 'boolean' ||
        (state.nativeHelgen !== undefined && typeof state.nativeHelgen !== 'boolean') ||
        (state.wagonRehearsal !== undefined && typeof state.wagonRehearsal !== 'boolean') ||
        (state.wagonOnboarding !== undefined && typeof state.wagonOnboarding !== 'boolean') ||
        (state.openingReason !== undefined && !text(state.openingReason, 512)) ||
        (state.error !== undefined && !text(state.error, 512)) ||
        (state.inviteFrom !== null && !id(state.inviteFrom)) ||
        !Array.isArray(state.players) || state.players.length > 1024) return false;
    const ids = new Set<number>();
    for (const p of state.players) {
        if (!p || !id(p.id) || !text(p.name, 64) || typeof p.ready !== 'boolean' ||
            (p.wagonOnboarding !== undefined && typeof p.wagonOnboarding !== 'boolean') ||
            (p.leader !== null && !id(p.leader)) || ids.has(p.id)) return false;
        ids.add(p.id);
    }
    return ids.has(state.self);
}

export function lobbyCommand(action: unknown, value: unknown): Record<string, unknown> | undefined {
    const packet: Record<string, unknown> = {customPacketType: 'boyhouse.lobby', version: 1, action};
    switch (action) {
        case 'invite': case 'accept': case 'kick':
            if (!id(value)) return;
            packet.target = value;
            break;
        case 'ready':
            if (typeof value !== 'boolean') return;
            packet.ready = value;
            break;
        case 'name':
            if (typeof value !== 'string' || !value.trim() || value.trim().length > 40) return;
            packet.name = value.trim();
            break;
        case 'leave': case 'start': case 'explore':
            break;
        default: return;
    }
    return packet;
}
