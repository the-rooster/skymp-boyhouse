const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync} = require('node:child_process');
const {lobbyPanelScript} = require('../../skymp5-client/src/campaign/lobbyPanel.ts');

const browser = process.env.SKYMP_TEST_BROWSER || [
  path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
].find(exe => fs.existsSync(exe));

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
    fs.writeFileSync(path.join(temp, 'close.js'), lobbyPanelScript());
    const page = fs.readFileSync(path.join(__dirname, 'installer/index.html'),'utf8')
      .replace('<head>', `<head><script>const messages=[];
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
      </script><script src="close.js"></script><script>
        check(document.body.dataset.checked==='redrawn' && !document.querySelector('dialog'));
        check(document.querySelector('#widgets h2').textContent==='Previous widget');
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
