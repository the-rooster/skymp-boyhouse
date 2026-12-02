const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync} = require('node:child_process');
const {partyPanelScript} = require('../../skymp5-client/src/campaign/partyPanel.ts');
const {isPartyMenuState} = require('../../skymp5-client/src/campaign/partyMenuState.ts');

const browser = process.env.SKYMP_TEST_BROWSER || [
  path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
].find(exe => fs.existsSync(exe));

test('in-game party menu works in the packaged game document and preserves the underlying widgets', {
  skip: !browser && 'Set SKYMP_TEST_BROWSER to a Chromium executable',
}, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'boyhouse-party-dom-'));
  try {
    const hostile = '<img src=x onerror=window.injected=true>';
    const view = {hotkey: 'F3'};
    const solo = {version: 1, self: 4, leader: null, visiting: null, invitation: {leader: 1, remainingMs: 41500}, players: [
      {id: 1, name: 'Hero', leader: 1}, {id: 2, name: hostile, leader: 1}, {id: 3, name: 'Stranger', leader: null},
      {id: 4, name: 'Loner', leader: null}]};
    const host = {version: 1, self: 1, leader: 1, visiting: 1, invitation: null, players: [
      {id: 1, name: 'Hero', leader: 1, visiting: 1}, {id: 2, name: 'Guest', leader: 1, visiting: 1},
      {id: 3, name: 'Stranger', leader: 9}, {id: 4, name: 'Loner', leader: null, invited: true},
      {id: 5, name: 'Newcomer', leader: null}]};
    const guest = {...host, self: 2};
    for (const state of [solo, host, guest]) assert.ok(isPartyMenuState(state), JSON.stringify(state));
    const scripts = {
      loading: partyPanelScript(null, 3, view),
      solo: partyPanelScript(solo, 7, view),
      soloError: partyPanelScript(solo, 7, {...view, error: 'That invitation has expired.'}),
      host: partyPanelScript(host, 8, view),
      guest: partyPanelScript(guest, 9, view),
      close: partyPanelScript(null),
    };
    for (const [name, src] of Object.entries(scripts)) fs.writeFileSync(path.join(temp, name + '.js'), src);
    const page = fs.readFileSync(path.join(__dirname, 'installer/index.html'), 'utf8')
      .replace('<head>', `<head><script>const messages=[], faults=[]; addEventListener('error', event => { faults.push(event.message); document.documentElement.dataset.faults = faults.join(' | '); });
        window.skyrimPlatform={sendMessage:(...args)=>messages.push(args)};</script>`)
      .replace('</body>', `<script>
        window.skyrimPlatform.widgets.set([{type:'form',caption:'Previous widget'}]);
        function check(value, what){if(!value)throw Error('Party DOM check failed: '+what)}
        const buttons = () => [...document.querySelectorAll('#bh-party button')];
        const labels = () => buttons().map(b => b.textContent);
        const text = () => document.querySelector('#bh-party').textContent;
        function clicked(label, generation, action, value){
          const b=buttons().find(b=>b.textContent===label);
          check(b && !b.disabled, label);b.click();
          check(JSON.stringify(messages.at(-1))===JSON.stringify(['boyhouseParty',generation,action,value]), label+' message');
        }
      </script><script src="loading.js"></script><script>
        check(document.querySelector('#bh-party[open]'), 'opened');
        check(text().includes('Loading party'), 'loading');
        check(JSON.stringify(messages.at(-1)) === JSON.stringify(['boyhouseParty',3,'rendered',0]), 'rendered ack');
        clicked('Close',3,'close',0);
        document.querySelector('#bh-party').dispatchEvent(new Event('cancel',{cancelable:true}));
        check(document.querySelector('#bh-party').open && messages.at(-2)[2] === 'close', 'escape asks the client to close');
        document.querySelector('#bh-party').dispatchEvent(new KeyboardEvent('keydown',{key:'F3'}));
        check(messages.at(-1)[2] === 'close', 'hotkey closes from inside the page');
      </script><script src="solo.js"></script><script>
        check(!document.querySelector('#bh-party img') && !window.injected, 'names are text');
        check(text().includes('Hero invited you to their party. (42 s left)'), 'invitation');
        check(text().includes('You’re not in a party'), 'solo party column');
        check(document.activeElement.textContent === 'Accept', 'accept is focused');
        clicked('Accept',7,'accept',1); clicked('Decline',7,'leave',0);
        clicked('Invite',7,'invite',3);
        check(labels().filter(l => l === 'Invite').length === 1, 'only free players can be invited');
        check(!labels().includes('Leave party'), 'no party to leave');
        check(text().includes('You’re in the shared world.'), 'location');
        buttons().find(b => b.textContent === 'Invite').focus();
      </script><script src="soloError.js"></script><script>
        check(document.activeElement.textContent === 'Invite', 'focus survives a redraw');
        check(document.querySelector('#bh-party [role=alert]').textContent === 'That invitation has expired.', 'error');
      </script><script src="host.js"></script><script>
        const rows = [...document.querySelectorAll('#bh-party .bh-player')].map(r => r.textContent);
        check(rows[0] === 'Hero (you)Party leader · In your campaign', 'leader row: ' + rows[0]);
        check(rows[1] === 'GuestIn your campaign', 'guest row: ' + rows[1]);
        check(rows.includes('LonerInvitation sent') && rows.includes('StrangerIn a party') && rows.includes('NewcomerAvailable'), 'others');
        check(rows.indexOf('NewcomerAvailable') < rows.indexOf('StrangerIn a party'), 'free players first');
        clicked('Remove',8,'kick',2); clicked('Invite',8,'invite',5); clicked('Disband party',8,'leave',0);
        check(labels().filter(l => l === 'Invite').length === 1, 'invited and partied players have no invite');
        check(text().includes('Disbanding sends everyone in your campaign back to their own.'), 'disband warning');
        check(!document.querySelector('#bh-party [role=alert]'), 'error cleared');
      </script><script src="guest.js"></script><script>
        check(!labels().includes('Invite') && !labels().includes('Remove'), 'guests cannot manage the party');
        check(text().includes('Only the party leader can invite players.'), 'leader hint');
        check(text().includes('You’re in Hero’s campaign.'), 'guest location');
        check(text().includes('Leaving the party takes you back to your own campaign.'), 'guest leave warning');
        check(text().includes('To switch parties, leave this one'), 'switch hint');
        clicked('Leave party',9,'leave',0);
      </script><script src="close.js"></script><script>
        check(!document.querySelector('#bh-party'), 'closed');
        check(document.querySelector('#widgets h2').textContent==='Previous widget', 'widgets preserved');
        check(faults.length===0, 'no page errors: ' + faults.join('; '));
        document.body.dataset.checked='passed';
      </script></body>`);
    const filename = path.join(temp, 'index.html');
    fs.writeFileSync(filename, page);
    const result = spawnSync(browser, ['--headless', '--disable-background-networking', '--disable-extensions',
      '--no-first-run', '--disable-gpu', '--user-data-dir=' + path.join(temp, 'profile'),
      '--dump-dom', pathToFileURL(filename).href], {encoding: 'utf8', windowsHide: true, timeout: 30000});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /<body data-checked="passed">/, /data-faults="([^"]*)"/.exec(result.stdout)?.[1] ?? 'no page error');
  } finally {
    fs.rmSync(temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 150});
  }
});
