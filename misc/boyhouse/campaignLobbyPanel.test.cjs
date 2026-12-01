const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync} = require('node:child_process');
const {lobbyPanelScript} = require('../../skymp5-client/src/campaign/lobbyPanel.ts');
const {isLobbyState} = require('../../skymp5-client/src/campaign/lobbyState.ts');

const browser = process.env.SKYMP_TEST_BROWSER || [
  path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
].find(exe => fs.existsSync(exe));

test('persistent onboarding accepts both server decisions and preserves legacy lobby packets', () => {
  const state = { self:1, players:[{id:1, name:'Hero', ready:true, leader:null}], inviteFrom:null, openingAvailable:false };
  assert.ok(isLobbyState(state));
  for (const wagonOnboarding of [true, false]) assert.ok(isLobbyState({...state, wagonOnboarding}));
  for (const wagonOnboarding of ['false', 0, null]) assert.equal(isLobbyState({...state, wagonOnboarding}), false);
  assert.equal(isLobbyState({...state, players:[{...state.players[0], wagonOnboarding:'true'}]}), false);
});

test('party panel works in the packaged game document and preserves the underlying widgets', {
  skip: !browser && 'Set SKYMP_TEST_BROWSER to a Chromium executable',
}, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'boyhouse-lobby-dom-'));
  try {
    const userName = '<img src=x onerror=window.injected=true>';
    const state = {self:1, players:[{id:1, name:'Hero', ready:false, leader:null},
      {id:2, name:userName, ready:false, leader:null}], inviteFrom:2, openingAvailable:false};
    // External scripts match executeJavaScript semantics, including names with HTML syntax.
    fs.writeFileSync(path.join(temp, 'render.js'), lobbyPanelScript(state, 7));
    fs.writeFileSync(path.join(temp, 'wagon.js'), lobbyPanelScript({...state, wagonRehearsal:true,
      players:[{id:1,name:'Hero',ready:true,leader:null}], inviteFrom:null},7));
    const persistent = { ...state, inviteFrom:null, openingReason:'Unused legacy opening reason', wagonOnboarding:true,
      players:[{id:1,name:'Hero',ready:true,leader:1,wagonOnboarding:true}, {id:2,name:'Traveler',ready:true,leader:1,wagonOnboarding:true}] };
    const scenarios = {
      first: persistent, waiting: {...persistent, players:[persistent.players[0], {...persistent.players[1], ready:false}]},
      guest: {...persistent,self:2}, returning: {...persistent,wagonOnboarding:false,
        players:persistent.players.map(p => ({...p,wagonOnboarding:false}))},
      mixed: {...persistent, players:[{...persistent.players[0],wagonOnboarding:false}, persistent.players[1]]},
    };
    for (const [name, model] of Object.entries(scenarios))
      fs.writeFileSync(path.join(temp, name + '.js'), lobbyPanelScript(model, 7));
    fs.writeFileSync(path.join(temp, 'close.js'), lobbyPanelScript());
    const page = fs.readFileSync(path.join(__dirname, 'installer/index.html'),'utf8')
      .replace('<head>', `<head><script>const messages=[], faults=[]; addEventListener('error', event => faults.push(event.message));
        window.skyrimPlatform={sendMessage:(...args)=>messages.push(args)};</script>`)
      .replace('</body>', `<script>
        window.skyrimPlatform.widgets.set([{type:'form',caption:'Previous widget'}]);
        function check(value){if(!value)throw Error('Lobby DOM check failed')}
        function clicked(label, action, value){
          const b=[...document.querySelectorAll('dialog button')].find(b=>b.textContent===label);
          check(b && !b.disabled);b.click();
          check(JSON.stringify(messages.at(-1))===JSON.stringify(['boyhouseCampaignLobby',7,action,value]));
        }
        check(messages[0][0] === 'front-loaded');
      </script><script src="render.js"></script><script>
        check(document.querySelector('dialog[open]') && messages.at(-1)[2] === 'rendered');
        check(!document.querySelector('dialog img') && !window.injected);
        document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}));
        check(document.querySelector('dialog').open);
        clicked('Accept invite','accept',2); clicked('Ready up','ready',true); clicked('Disconnect','disconnect',0);
        const launch=[...document.querySelectorAll('button')].find(b=>b.textContent==='Start Helgen');
        check(launch.disabled);
        document.querySelector('input').value='Unsaved name';
        document.body.dataset.checked='opened';
      </script><script src="render.js"></script><script>
        check(document.body.dataset.checked==='opened' && document.querySelector('input').value==='Unsaved name');
        document.body.dataset.checked='redrawn';
      </script><script src="wagon.js"></script><script>
        check(document.querySelector('dialog h1').textContent === 'Helgen wagon rehearsal');
        clicked('Board wagon','explore',0);
        check(![...document.querySelectorAll('dialog button')].some(b => b.textContent === 'Start Helgen'));
      </script><script src="first.js"></script><script>
        const hasButton = label => [...document.querySelectorAll('dialog button')].some(b => b.textContent === label);
        clicked('Start at Helgen','explore',0);
        check(!hasButton('Enter shared world') && !hasButton('Start Helgen') && !hasButton('Board wagon'));
        check(!document.querySelector('dialog').textContent.includes('Unused legacy opening reason'));
      </script><script src="waiting.js"></script><script>
        check([...document.querySelectorAll('dialog button')].find(b => b.textContent === 'Start at Helgen').disabled);
      </script><script src="guest.js"></script><script>
        check(!hasButton('Start at Helgen') && !hasButton('Continue campaign'));
        check(document.querySelector('dialog').textContent.includes('Waiting for the party leader'));
      </script><script src="returning.js"></script><script>
        clicked('Continue campaign','explore',0);
        check(!hasButton('Start at Helgen') && !hasButton('Board wagon'));
      </script><script src="mixed.js"></script><script>
        clicked('Enter Skyrim','explore',0);
        const rows = [...document.querySelectorAll('dialog .bh-player')];
        check(rows[0].textContent.includes('Saved location') && rows[1].textContent.includes('Helgen wagon'));
        check(document.querySelector('dialog').textContent.includes('same party'));
      </script><script src="close.js"></script><script>
        check(document.body.dataset.checked==='redrawn' && !document.querySelector('dialog'));
        check(document.querySelector('#widgets h2').textContent==='Previous widget');
        check(faults.length===0);
        document.body.dataset.checked='passed';
      </script></body>`);
    const filename=path.join(temp,'index.html');
    fs.writeFileSync(filename,page);
    const result=spawnSync(browser,['--headless','--disable-background-networking','--disable-extensions',
      '--no-first-run', '--disable-gpu', '--user-data-dir='+path.join(temp,'profile'),
      '--dump-dom', pathToFileURL(filename).href],{encoding:'utf8',windowsHide:true,timeout:30000});
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout, /<body data-checked="passed">/);
  } finally {
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
});
