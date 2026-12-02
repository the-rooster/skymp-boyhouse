export interface PartyMenuPlayer {
    id: number;
    name: string;
    // The player's party leader, or null when they are not in a party.
    leader: number | null;
    // A live invitation from the viewer's party.
    invited?: boolean;
    // Only for the viewer's own party: whose campaign they are in (null: shared world).
    visiting?: number | null;
}

export interface PartyMenuState {
    version: 1;
    self: number;
    leader: number | null;
    visiting: number | null;
    invitation: { leader: number; remainingMs: number } | null;
    players: PartyMenuPlayer[];
}

// Character IDs are 32-bit server form IDs.
const id = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;
const optionalId = (value: unknown) => value === null || id(value);

export function isPartyMenuState(value: unknown): value is PartyMenuState {
    if (!value || typeof value !== 'object') return false;
    const state = value as Partial<PartyMenuState>;
    if (state.version !== 1 || !id(state.self) || !optionalId(state.leader) || !optionalId(state.visiting) ||
        !Array.isArray(state.players) || state.players.length > 1024) return false;
    const invitation = state.invitation;
    if (invitation !== null && (!invitation || typeof invitation !== 'object' || !id(invitation.leader) ||
        typeof invitation.remainingMs !== 'number' || !Number.isFinite(invitation.remainingMs))) return false;
    const ids = new Set<number>();
    for (const p of state.players) {
        if (!p || typeof p !== 'object' || !id(p.id) || ids.has(p.id) || typeof p.name !== 'string' ||
            !p.name || p.name.length > 64 || !optionalId(p.leader) ||
            (p.invited !== undefined && typeof p.invited !== 'boolean') ||
            (p.visiting !== undefined && !optionalId(p.visiting))) return false;
        ids.add(p.id);
    }
    return ids.has(state.self) && state.players.find(p => p.id === state.self)!.leader === state.leader;
}

// Menu buttons send intent only. The server identifies the sender by connection.
export function partyMenuCommand(action: unknown, value: unknown): Record<string, unknown> | undefined {
    const packet: Record<string, unknown> = { customPacketType: 'boyhouse.instance', action };
    switch (action) {
        case 'invite': case 'kick':
            if (!id(value)) return;
            packet.target = value;
            break;
        case 'accept':
            if (!id(value)) return;
            packet.leader = value;
            break;
        // Leaving without a party declines a pending invitation.
        case 'leave': case 'status':
            break;
        default: return;
    }
    return packet;
}

const friendly: Record<string, string> = {
    'Target already in a party': 'That player is already in a party.',
    'Only the party leader can invite': 'Only the party leader can invite players.',
    'Party is full': 'The party is full.',
    'Invitation missing or expired': 'That invitation has expired. Ask the leader to invite you again.',
    'Cannot join party': 'You can’t join that party right now.',
    'Only the leader can remove another party member': 'Only the party leader can remove players.',
    'Unknown character': 'That player is no longer online.',
    'Party actions are arriving too quickly': 'Slow down a little and try again.',
};

export function partyErrorText(error: unknown): string {
    if (typeof error !== 'string' || !error) return 'That didn’t work. Try again.';
    return friendly[error] ?? error.slice(0, 200);
}
