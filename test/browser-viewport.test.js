import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { startTestBrowser } from './cdp-browser.js';
import { SessionBrowser } from '../extension/session-browser.js';
import { fakeChrome } from './fake-chrome.js';

test(
  'real Chrome emulates mobile layout, pixel density and touch, then restores desktop',
  {
    skip: !process.env.CHROME_BINARY && 'Set CHROME_BINARY for viewport regression.',
    timeout: 40000,
  },
  async (t) => {
    const server = createServer((_req, res) =>
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><h1>Viewport fixture</h1><button onclick="this.textContent=\'Clicked\'">Tap me</button>',
        ),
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
    const state = () =>
      cdp.evaluate(
        '({width:innerWidth,height:innerHeight,density:devicePixelRatio,touch:navigator.maxTouchPoints,mobile:matchMedia("(max-width:500px)").matches})',
      );
    const original = await state();
    const chrome = fakeChrome(),
      browser = new SessionBrowser(chrome);
    browser.enabled = true;
    chrome.debugger.sendCommand = (_target, method, params) => cdp.command(method, params);
    const content = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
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
    const run = (args) =>
      browser.run({
        tool: 'set_viewport',
        args,
        sessionID: 'ses_viewport',
        generation: browser.bindings.ses_viewport.generation,
        expiresAt: Date.now() + 25000,
      });
    const { tabID } = await browser.run({
      tool: 'open_tab',
      args: { url },
      sessionID: 'ses_viewport',
      generation: 'g',
      expiresAt: Date.now() + 25000,
    });
    await run({ tabID, mode: 'mobile', width: 390, height: 844, deviceScaleFactor: 3 });
    assert.deepEqual(await state(), {
      width: 390,
      height: 844,
      density: 3,
      touch: 5,
      mobile: true,
    });
    const action = (tool, args = {}) =>
      browser.run({
        tool,
        args: { tabID, ...args },
        sessionID: 'ses_viewport',
        generation: browser.bindings.ses_viewport.generation,
        expiresAt: Date.now() + 25000,
      });
    const snapshot = await action('read_page');
    await action('click', {
      ref: snapshot.elements.find((element) => element.tag === 'button').ref,
    });
    assert.equal(await cdp.evaluate("document.querySelector('button').textContent"), 'Clicked');
    await cdp.navigate(url + '/next');
    assert.equal((await state()).width, 390);
    await run({
      tabID,
      mode: 'mobile',
      width: 844,
      height: 390,
      deviceScaleFactor: 2,
      touch: false,
    });
    assert.deepEqual(await state(), {
      width: 844,
      height: 390,
      density: 2,
      touch: 0,
      mobile: false,
    });
    await run({ tabID, mode: 'desktop' });
    await cdp.evaluate(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    assert.deepEqual(await state(), original);
  },
);
