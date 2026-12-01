import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionBrowser } from '../extension/session-browser.js';
import { fakeChrome } from './fake-chrome.js';

async function fixture(t) {
  const chrome = fakeChrome(),
    browser = new SessionBrowser(chrome);
  browser.enabled = true;
  t.after(() => browser.suspend());
  const command = (tool, args = {}, sessionID = 'ses_viewport') => ({
    tool,
    args,
    sessionID,
    generation: browser.bindings[sessionID]?.generation || 'g',
    expiresAt: Date.now() + 25000,
  });
  const { tabID } = await browser.run(command('open_tab', { url: 'https://example.com' }));
  return { browser, chrome, command, tabID };
}

test('viewport overrides are owned, retained, resettable and invalidate previous frame observations', async (t) => {
  const { browser, chrome, command, tabID } = await fixture(t);
  await browser.run(command('read_page', { tabID }));
  const methods = [];
  const send = chrome.debugger.sendCommand;
  chrome.debugger.sendCommand = async (target, method, params) => {
    methods.push({ target, method, params });
    return send(target, method, params);
  };
  const result = await browser.run(command('set_viewport', { tabID, mode: 'mobile' }));
  assert.equal(result.width, 390);
  assert.equal(result.touch, true);
  assert.equal(methods[0].params.mobile, true);
  assert.equal(methods[0].params.deviceScaleFactor, 3);
  assert.equal(browser.frameDocuments.has(tabID), false);
  assert.equal(browser.debuggers.valid(browser.viewports.leases.get(tabID)), true);
  // Desktop reset must leave an unrelated inspection/capture lease intact.
  const other = await browser.debuggers.acquire(command('read_page'), tabID);
  await browser.run(command('set_viewport', { tabID, mode: 'desktop' }));
  assert.ok(methods.some((entry) => entry.method === 'Emulation.clearDeviceMetricsOverride'));
  assert.equal(browser.viewports.leases.has(tabID), false);
  assert.equal(browser.debuggers.valid(other), true);
  await browser.debuggers.release(other);
  await assert.rejects(
    browser.run(command('set_viewport', { tabID: 1, mode: 'mobile' })),
    /does not own/,
  );
  await assert.rejects(
    browser.run(command('set_viewport', { tabID, mode: 'mobile' }, 'ses_other')),
    /does not own/,
  );
});

test('partial viewport failures roll back and invalid options send no emulation commands', async (t) => {
  const { browser, chrome, command, tabID } = await fixture(t);
  const sent = [];
  chrome.debugger.sendCommand = async (_target, method) => {
    sent.push(method);
    if (method === 'Emulation.setTouchEmulationEnabled' && sent.length === 2)
      throw new Error('Touch setup failed');
  };
  await assert.rejects(
    browser.run(command('set_viewport', { tabID, mode: 'mobile', width: 1 })),
    /Invalid/,
  );
  assert.equal(sent.length, 0);
  await assert.rejects(
    browser.run(command('set_viewport', { tabID, mode: 'mobile' })),
    /Touch setup failed/,
  );
  assert.ok(sent.includes('Emulation.clearDeviceMetricsOverride'));
  assert.equal(browser.viewports.leases.size, 0);
  assert.equal(browser.debuggers.entries.size, 0);
});
