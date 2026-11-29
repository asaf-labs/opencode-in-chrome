import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { startTestBrowser } from './cdp-browser.js';
import { SessionBrowser } from '../extension/session-browser.js';
import { fakeChrome } from './fake-chrome.js';

test(
  'real Chrome uploads hidden file inputs, pastes images/text and rejects stale or invalid targets',
  {
    skip: !process.env.CHROME_BINARY && 'Set CHROME_BINARY for file-input regression.',
    timeout: 40000,
  },
  async (t) => {
    const html = `<!doctype html><input id="file" type="file" accept="image/png" hidden>
    <input id="disabled" type="file" disabled><textarea aria-label="Text">before</textarea>
    <div role="textbox" tabindex="0" id="drop" style="height:100px">Paste image here</div>
    <button id="button" style="width:200px;height:60px">Moving button</button>
    <script>
    window.uploaded=[]; window.pasted=[]; window.clicks=0;
    document.querySelector('#file').onchange=e=>uploaded=[...e.target.files].map(f=>({name:f.name,type:f.type,size:f.size}));
    document.querySelector('#drop').onpaste=e=>{e.preventDefault();pasted=[...e.clipboardData.files].map(f=>({name:f.name,type:f.type,size:f.size}));};
    document.querySelector('#button').onclick=()=>clicks++;
    </script>`;
    const server = createServer((_req, res) =>
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(html),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const cdp = await startTestBrowser(t);
    const url = `http://127.0.0.1:${server.address().port}`;
    await cdp.navigate(url);
    const content = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
    const chrome = fakeChrome();
    const browser = new SessionBrowser(chrome);
    browser.enabled = true;
    chrome.scripting.executeScript = async (request) => {
      if (request.files) {
        await cdp.evaluate(content);
        return [{ frameId: 0 }];
      }
      return [
        {
          frameId: 0,
          result: await cdp.evaluate(
            `(${request.func.toString()})(...${JSON.stringify(request.args || [])})`,
          ),
        },
      ];
    };
    t.after(() => browser.suspend());
    const run = (tool, args = {}) =>
      browser.run({
        tool,
        args,
        id: crypto.randomUUID(),
        sessionID: 'ses_upload',
        generation: browser.bindings.ses_upload?.generation || 'g',
        expiresAt: Date.now() + 25000,
      });
    await run('open_tab', { url });
    let snapshot = await run('read_page');
    const file = snapshot.elements.find((e) => e.type === 'file' && e.hidden);
    assert.ok(file);
    const files = [{ name: 'frame.png', type: 'image/png', data: 'AAGA/w==' }];
    await run('upload_files', { ref: file.ref, files });
    assert.deepEqual(await cdp.evaluate('uploaded'), [
      { name: 'frame.png', type: 'image/png', size: 4 },
    ]);
    await assert.rejects(
      run('upload_files', { ref: file.ref, files: [...files, ...files] }),
      /number of files/,
    );
    await assert.rejects(
      run('upload_files', { ref: file.ref, files: [{ ...files[0], type: 'text/plain' }] }),
      /accepted file types/,
    );
    const disabled = snapshot.elements.find((e) => e.type === 'file' && e.disabled);
    await assert.rejects(run('upload_files', { ref: disabled.ref, files }), /disabled/);
    const drop = snapshot.elements.find((e) => e.type === 'textbox');
    await run('paste', { ref: drop.ref, files });
    assert.deepEqual(await cdp.evaluate('pasted'), [
      { name: 'frame.png', type: 'image/png', size: 4 },
    ]);
    const text = snapshot.elements.find((e) => e.tag === 'textarea');
    await cdp.evaluate(`document.querySelector('textarea').setSelectionRange(0,6)`);
    await run('paste', { ref: text.ref, text: 'שלום 🌍' });
    assert.equal(await cdp.evaluate(`document.querySelector('textarea').value`), 'שלום 🌍');
    await assert.rejects(run('upload_files', { ref: drop.ref, files }), /file-input/);
    snapshot = await run('read_page');
    await assert.rejects(run('upload_files', { ref: file.ref, files }), /expired/);
    // A center shift is harmless while the original dispatch point still hits the button.
    const button = snapshot.elements.find((e) => e.tag === 'button');
    const target = await cdp.evaluate(
      `globalThis.__opencodeChrome.run('click', ${JSON.stringify({ ref: button.ref, documentID: snapshot.documentID })})`,
    );
    await cdp.evaluate(`document.querySelector('#button').style.width='220px'`);
    assert.equal(
      (
        await cdp.evaluate(
          `globalThis.__opencodeChrome.validateClick(${JSON.stringify({ ...target.clickTarget, ref: button.ref })})`,
        )
      ).valid,
      true,
    );
    await cdp.evaluate(`document.querySelector('#button').style.transform='translateX(400px)'`);
    await assert.rejects(
      cdp.evaluate(
        `globalThis.__opencodeChrome.validateClick(${JSON.stringify({ ...target.clickTarget, ref: button.ref })})`,
      ),
      /moved/,
    );
  },
);
