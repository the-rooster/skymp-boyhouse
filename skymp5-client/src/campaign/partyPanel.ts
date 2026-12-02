import type { PartyMenuState } from './partyMenuState';

export interface PartyPanelView {
    hotkey: string;
    // Shown before the first server reply or when the server has no parties.
    notice?: string;
    error?: string;
}

// The game browser is shared with login, chat and gamemode widgets. Own one
// modal and write all server-supplied text through DOM properties.
export function partyPanelScript(state: PartyMenuState | null | undefined, generation = 0, view?: PartyPanelView): string {
    return `(function(model, generation, view) {
        let dialog = document.getElementById('bh-party');
        if (!view) { if (dialog) dialog.remove(); return; }
        if (!document.body) return;
        const el = (tag, content) => {
            const node = document.createElement(tag);
            if (content !== undefined) node.textContent = content;
            return node;
        };
        const send = (action, value) => window.skyrimPlatform.sendMessage('boyhouseParty', generation, action, value);
        const button = (label, action, value, title) => {
            const b = el('button', label);
            b.type = 'button';
            b.dataset.key = action + (typeof value === 'number' ? value : '');
            if (title) b.title = title;
            b.onclick = () => send(action, value === undefined ? 0 : value);
            return b;
        };
        // Keep focus only where the player moved it, not on an earlier default.
        const focused = dialog && dialog.contains(document.activeElement) ? document.activeElement.dataset.key : '';
        const oldFocus = focused !== (dialog && dialog.dataset.autoFocus) ? focused : '';
        const oldScroll = dialog ? dialog.scrollTop : 0;
        if (!dialog) {
            dialog = el('dialog'); dialog.id = 'bh-party';
            dialog.setAttribute('aria-labelledby', 'bh-party-title');
            dialog.addEventListener('cancel', e => { e.preventDefault(); send('close', 0); });
            dialog.addEventListener('keydown', e => { if (e.key === dialog.dataset.hotkey) { e.preventDefault(); send('close', 0); } });
            document.body.appendChild(dialog);
        }
        dialog.dataset.hotkey = view.hotkey;
        dialog.textContent = '';
        dialog.appendChild(el('style', \`
            #bh-party { box-sizing:border-box; position:fixed; inset:0; margin:auto; width:720px; max-width:92vw; max-height:86vh;
                padding:22px 28px; overflow:auto; border:1px solid #8c9796; border-top:3px solid #b8c6c9; color:#eaf0ef;
                background:linear-gradient(110deg,#243238,#152027 74%); box-shadow:0 16px 65px #000; font:17px/1.42 Barlow,"Segoe UI",sans-serif; text-align:left }
            #bh-party::backdrop { background:rgba(10,16,20,.45) }
            #bh-party * { box-sizing:border-box; font-family:inherit }
            #bh-party h1 { margin:0 0 4px; font:normal 34px/1.15 Tavern,Georgia,serif; color:#f3f2e9 }
            #bh-party h2 { margin:0 0 7px; font:normal 22px/1.25 Tavern,Georgia,serif }
            #bh-party p { margin:6px 0; font-size:16px; color:#c3cece }
            #bh-party .bh-cols { display:flex; gap:24px; margin-top:12px; padding:16px 0; border-top:1px solid #697979; border-bottom:1px solid #697979 }
            #bh-party section { flex:1; min-width:0 }
            #bh-party .bh-row,#bh-party footer { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:6px 0 }
            #bh-party .bh-player { flex:1; overflow-wrap:anywhere }
            #bh-party small { display:block; color:#b1c2c4; font-size:14px }
            #bh-party button { font:inherit; color:inherit; padding:5px 10px; background:#202d33; border:1px solid #879897; cursor:pointer }
            #bh-party button:hover,#bh-party button:focus { outline:2px solid #ddd5ae; outline-offset:1px }
            #bh-party .bh-on { color:#e9e4c9; border-color:#c8be91 }
            #bh-party .bh-invite { margin:10px 0 0; padding:10px 12px; color:#e9e4c9; border:1px solid #c8be91; background:rgba(200,190,145,.08) }
            #bh-party .bh-invite span { flex:1 }
            #bh-party footer { padding-top:8px }
            #bh-party footer .bh-gap { flex:1 }
            #bh-party [role=alert] { color:#f1bea7 }
            @media(max-width:640px){ #bh-party { padding:15px } #bh-party .bh-cols { display:block } #bh-party section+section { margin-top:18px } }
        \`));
        const title = el('h1', 'Party'); title.id = 'bh-party-title'; dialog.appendChild(title);
        const close = button('Close', 'close', 0, 'Close (' + view.hotkey + ' or Esc)');
        if (!model) {
            dialog.appendChild(el('p', view.notice || 'Loading party…'));
            const actions = el('footer'), gap = el('span'); gap.className = 'bh-gap';
            actions.append(gap, close); dialog.appendChild(actions);
        } else {
            const byId = new Map(model.players.map(p => [p.id, p]));
            const nameOf = id => id === model.self ? 'you' : (byId.get(id) ? byId.get(id).name : 'another player');
            const owner = id => id === model.self ? 'your' : nameOf(id) + '’s';
            const where = id => id === null ? 'Shared world' : 'In ' + owner(id) + ' campaign';
            const inParty = model.leader !== null;
            const leading = !inParty || model.leader === model.self;
            const members = model.players.filter(p => inParty && p.leader === model.leader)
                .sort((a, b) => (b.id === model.leader) - (a.id === model.leader) || a.name.localeCompare(b.name));
            const others = model.players.filter(p => p.id !== model.self && !(inParty && p.leader === model.leader))
                .sort((a, b) => (a.leader !== null) - (b.leader !== null) || a.name.localeCompare(b.name));
            dialog.appendChild(el('p', model.visiting === null ? 'You’re in the shared world.' :
                model.visiting === model.self ? 'You’re in your own campaign.' : 'You’re in ' + owner(model.visiting) + ' campaign.'));
            if (model.invitation && !inParty) {
                const offer = el('div'); offer.className = 'bh-invite bh-row';
                const seconds = Math.max(1, Math.ceil(model.invitation.remainingMs / 1000));
                offer.append(el('span', nameOf(model.invitation.leader) + ' invited you to their party. (' + seconds + ' s left)'));
                const accept = button('Accept', 'accept', model.invitation.leader); accept.className = 'bh-on';
                offer.append(accept, button('Decline', 'leave'));
                dialog.appendChild(offer);
            }
            const cols = el('div'); cols.className = 'bh-cols';
            const party = el('section'); party.appendChild(el('h2', 'Your party'));
            const online = el('section'); online.appendChild(el('h2', 'Players online'));
            const row = (section, p, status, control) => {
                const line = el('div'), person = el('div', p.name + (p.id === model.self ? ' (you)' : ''));
                line.className = 'bh-row'; person.className = 'bh-player';
                person.appendChild(el('small', status)); line.appendChild(person);
                if (control) line.appendChild(control);
                section.appendChild(line);
            };
            if (!inParty) party.appendChild(el('p', 'You’re not in a party. Invite someone from the list.'));
            for (const p of members) {
                const role = p.id === model.leader ? 'Party leader · ' : '';
                const location = p.visiting === undefined ? '' : where(p.visiting);
                row(party, p, role + location, leading && p.id !== model.self ? button('Remove', 'kick', p.id) : null);
            }
            if (!others.length) online.appendChild(el('p', 'Nobody else is online right now.'));
            const full = members.length >= 32;
            for (const p of others) {
                const status = p.leader !== null ? 'In a party' : p.invited ? 'Invitation sent' : 'Available';
                row(online, p, status, leading && !full && p.leader === null && !p.invited ? button('Invite', 'invite', p.id) : null);
            }
            if (!leading) online.appendChild(el('p', 'Only the party leader can invite players.'));
            cols.append(party, online); dialog.appendChild(cols);
            const actions = el('footer');
            const disband = inParty && model.leader === model.self && members.length > 1;
            if (inParty) actions.appendChild(button(disband ? 'Disband party' : 'Leave party', 'leave'));
            const gap = el('span'); gap.className = 'bh-gap';
            actions.append(gap, close); dialog.appendChild(actions);
            const guests = members.some(p => p.id !== model.self && p.visiting === model.self);
            if (disband && guests) dialog.appendChild(el('p', 'Disbanding sends everyone in your campaign back to their own.'));
            else if (inParty && model.visiting !== null && model.visiting !== model.self)
                dialog.appendChild(el('p', 'Leaving the party takes you back to your own campaign.'));
            if (inParty) {
                dialog.appendChild(el('p', 'Go through a door after a party member to join them inside.'));
                dialog.appendChild(el('p', 'To switch parties, leave this one, then accept the other leader’s invitation.'));
            }
        }
        if (view.error) {
            const error = el('p', view.error); error.setAttribute('role', 'alert'); dialog.appendChild(error);
        }
        if (!dialog.open) dialog.showModal();
        const items = Array.from(dialog.querySelectorAll('button[data-key]'));
        const kept = oldFocus && items.find(b => b.dataset.key === oldFocus);
        const focus = kept || items.find(b => b.className === 'bh-on') || close;
        dialog.dataset.autoFocus = kept ? '' : focus.dataset.key;
        focus.focus();
        dialog.scrollTop = oldScroll;
        send('rendered', 0);
    })(${JSON.stringify(state ?? null)}, ${generation}, ${JSON.stringify(view ?? null)});`;
}
