import type { LobbyState } from './lobbyState';

// The game browser is shared with login and gamemode widgets. Own one modal
// and write all server-supplied text through DOM properties.
export function lobbyPanelScript(state?: LobbyState, generation = 0): string {
    return `(function(model, generation) {
        let dialog = document.getElementById('bh-lobby');
        if (!model) { if (dialog) dialog.remove(); return; }
        if (!document.body) return;
        const el = (tag, content) => {
            const node = document.createElement(tag);
            if (content !== undefined) node.textContent = content;
            return node;
        };
        const send = (action, value) => window.skyrimPlatform.sendMessage('boyhouseCampaignLobby', generation, action, value);
        const button = (label, action, value, disabled) => {
            const b = el('button', label);
            b.type = 'button'; b.disabled = !!disabled;
            b.dataset.key = action + (typeof value === 'number' ? value : '');
            b.onclick = () => send(action, value === undefined ? 0 : value);
            return b;
        };
        const self = model.players.find(p => p.id === model.self);
        const members = model.players.filter(p => p.id === self.id || (self.leader !== null && p.leader === self.leader));
        const leading = self.leader === null || self.leader === self.id;
        const missing = members.filter(p => !p.ready).length;
        const persistent = !model.wagonRehearsal && typeof model.wagonOnboarding === 'boolean';
        const mixed = persistent && model.wagonOnboarding && members.some(p => p.wagonOnboarding === false);
        const oldFocus = dialog && dialog.contains(document.activeElement) ? document.activeElement.dataset.key : '';
        const oldInput = dialog && dialog.querySelector('input');
        const keepDraft = oldInput && (oldInput.value !== oldInput.defaultValue || oldFocus === 'nameInput');
        const draft = keepDraft ? oldInput.value : self.name;
        const cursor = keepDraft ? oldInput.selectionStart : null;
        const oldScroll = dialog ? dialog.scrollTop : 0;
        if (!dialog) {
            dialog = el('dialog'); dialog.id = 'bh-lobby';
            dialog.setAttribute('aria-labelledby', 'bh-lobby-title');
            dialog.addEventListener('cancel', e => e.preventDefault());
            document.body.appendChild(dialog);
        }
        dialog.textContent = '';
        const style = el('style', \`
            #bh-lobby { box-sizing:border-box; position:fixed; inset:0; margin:auto; width:760px; max-width:92vw; max-height:88vh;
                padding:24px 30px; overflow:auto; border:1px solid #8c9796; border-top:3px solid #b8c6c9; color:#eaf0ef;
                background:linear-gradient(110deg,#243238,#152027 74%); box-shadow:0 16px 65px #000; font:17px/1.42 Barlow,"Segoe UI",sans-serif; text-align:left }
            #bh-lobby::backdrop { background:rgba(10,16,20,.74) }
            #bh-lobby * { box-sizing:border-box; font-family:inherit }
            #bh-lobby h1 { margin:0 0 15px; font:normal 36px/1.15 Tavern,Georgia,serif; color:#f3f2e9 }
            #bh-lobby h2 { margin:0 0 7px; font:normal 23px/1.25 Tavern,Georgia,serif }
            #bh-lobby p { margin:6px 0; font-size:16px; color:#c3cece }
            #bh-lobby .bh-cols { display:flex; gap:24px; padding:18px 0; border-top:1px solid #697979; border-bottom:1px solid #697979 }
            #bh-lobby section { flex:1; min-width:0 }
            #bh-lobby .bh-row,#bh-lobby form,#bh-lobby footer { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:6px 0 }
            #bh-lobby .bh-player { flex:1; overflow-wrap:anywhere }
            #bh-lobby small { display:block; color:#b1c2c4; font-size:14px }
            #bh-lobby form { margin-bottom:15px }
            #bh-lobby input,#bh-lobby button { font:inherit; color:inherit; padding:5px 10px; background:#202d33; border:1px solid #879897 }
            #bh-lobby input { min-width:0; width:14em; max-width:100%; background:#141e23 }
            #bh-lobby button:not(:disabled) { cursor:pointer }
            #bh-lobby button:not(:disabled):hover,#bh-lobby button:focus,#bh-lobby input:focus { outline:2px solid #ddd5ae; outline-offset:1px }
            #bh-lobby button:disabled { color:#afbbba; background:transparent; border-color:#5c6d71 }
            #bh-lobby .bh-on { color:#e9e4c9; border-color:#c8be91 }
            #bh-lobby footer { padding-top:6px }
            #bh-lobby .bh-invite { padding:8px 0; color:#e9e4c9 }
            #bh-lobby [role=alert] { color:#f1bea7 }
            @media(max-width:640px){ #bh-lobby { padding:15px } #bh-lobby .bh-cols { display:block } #bh-lobby section+section { margin-top:18px } }
        \`);
        dialog.appendChild(style);
        const title = el('h1', model.wagonRehearsal ? 'Helgen wagon rehearsal' : 'Campaign lobby'); title.id = 'bh-lobby-title'; dialog.appendChild(title);
        const form = el('form'), label = el('label', 'Lobby name'), input = el('input'), save = el('button','Save');
        label.htmlFor = input.id = 'bh-lobby-name'; input.dataset.key = 'nameInput'; input.maxLength = 40;
        input.defaultValue = self.name; input.value = draft; save.type = 'submit'; save.dataset.key = 'saveName';
        form.onsubmit = e => { e.preventDefault(); if (input.value.trim()) send('name', input.value.trim()); };
        form.append(label, input, save); dialog.appendChild(form);
        if (model.inviteFrom !== null && self.leader === null) {
            const from = model.players.find(p => p.id === model.inviteFrom);
            if (from) {
                const offer = el('div'); offer.className = 'bh-invite bh-row';
                offer.append(el('span', from.name + ' invited you to a party.'), button('Accept invite', 'accept', from.id));
                dialog.appendChild(offer);
            }
        }
        const cols = el('div'); cols.className = 'bh-cols';
        const party = el('section'); party.appendChild(el('h2', 'Your party'));
        const others = el('section'); others.appendChild(el('h2', 'In the lobby'));
        function playerRow(section, p, status, control) {
            const row = el('div'), person = el('div', p.name + (p.id === self.id ? ' (you)' : ''));
            row.className = 'bh-row'; person.className = 'bh-player';
            person.appendChild(el('small',status)); row.appendChild(person);
            if (control) row.appendChild(control);
            section.appendChild(row);
        }
        for (const p of members) {
            const role = p.leader === p.id ? 'Party leader · ' : '';
            const destination = mixed ? (p.wagonOnboarding ? ' · Helgen wagon' : ' · Saved location') : '';
            playerRow(party, p, role + (p.ready ? 'Ready' : 'Preparing') + destination,
                leading && p.id !== self.id ? button('Remove','kick',p.id) : null);
        }
        const available = model.players.filter(p => !members.some(m => m.id === p.id));
        if (!available.length) others.appendChild(el('p','Other players will appear here when they join.'));
        for (const p of available) {
            playerRow(others,p,p.leader !== null ? 'In a party' : 'Available',
                leading && p.leader === null ? button('Invite','invite',p.id) : null);
        }
        cols.append(party,others); dialog.appendChild(cols);
        const actions = el('footer');
        const ready = button(self.ready ? 'Cancel ready' : 'Ready up','ready',!self.ready);
        if (!self.ready) ready.className = 'bh-on';
        actions.appendChild(ready);
        if (leading && model.wagonRehearsal) {
            actions.appendChild(button('Board wagon','explore',0,missing));
        } else if (leading && persistent) {
            const launch = mixed ? 'Enter Skyrim' : (model.wagonOnboarding ? 'Start at Helgen' : 'Continue campaign');
            actions.appendChild(button(launch,'explore',0,missing));
        } else if (leading) {
            actions.append(button('Start Helgen','start',0,missing || !model.openingAvailable),
                button('Enter shared world','explore',0,missing));
        }
        if (self.leader !== null) actions.appendChild(button('Leave party','leave'));
        actions.appendChild(button('Disconnect','disconnect'));
        dialog.appendChild(actions);
        if (persistent) {
            const destination = mixed ? 'New characters board the wagon at Helgen. Returning characters resume at their saved locations. You stay in the same party.' :
                model.wagonOnboarding && model.nativeHelgen ? 'Play the original Helgen opening. Escape the Keep to enter the shared world.' :
                model.wagonOnboarding ? (members.length === 1 ? 'Ride the wagon into Helgen, then enter the shared world.' :
                    'Ride the wagons into Helgen together, then enter the shared world.') :
                (members.length === 1 ? 'You’ll resume at your saved location.' : 'Each party member resumes at their saved location.');
            dialog.appendChild(el('p',destination));
        }
        if (missing) dialog.appendChild(el('p', missing === 1 && !self.ready ? 'Ready up when you want to begin.' : 'Waiting for ' + missing + (missing === 1 ? ' player.' : ' players.')));
        else if (!leading) dialog.appendChild(el('p','Waiting for the party leader to start.'));
        if (!model.wagonRehearsal && model.wagonOnboarding === undefined && !model.openingAvailable)
            dialog.appendChild(el('p',model.openingReason || 'The Helgen opening is unavailable on this server.'));
        if (model.error) {
            const error = el('p', model.error); error.setAttribute('role','alert'); dialog.appendChild(error);
        }
        if (!dialog.open) dialog.showModal();
        const items = Array.from(dialog.querySelectorAll('[data-key]'));
        const focus = items.find(b => !b.disabled && b.dataset.key === oldFocus) || ready;
        focus.focus();
        if (focus === input && cursor !== null) input.setSelectionRange(cursor,cursor);
        dialog.scrollTop = oldScroll;
        send('rendered', 0);
    })(${JSON.stringify(state ?? null)},${generation});`;
}
