import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import { PooledMcpTransport, pooledProtocolVersion } from '../bridge/pooled-mcp-transport.js';
import { createSharedBridge } from '../bridge/shared-server.js';
import { ProfileHub } from '../bridge/profiles.js';
import { ensureConfig } from '../bridge/config.js';
import { SessionBrowser } from '../extension/session-browser.js';
import { fakeChrome } from './fake-chrome.js';
import { metadata, wire } from './mcp-wire.js';

async function fixture(t) {
  const [client, server] = InMemoryTransport.createLinkedPair();
  const transport = new PooledMcpTransport(server, { name: 'test', version: '1' });
  const mcp = new Server(
    { name: 'test', version: '1' },
    { capabilities: { tools: { listChanged: true } } },
  );
  mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
  await mcp.connect(transport);
  t.after(() => mcp.close());
  return { ...(await wire(t, client)), mcp, pooled: transport };
}

test('modern discovery and per-request version validation work without initialize', async (t) => {
  const f = await fixture(t);
  const discovered = (await f.call('server/discover')).result;
  assert.ok(discovered.supportedVersions.includes(pooledProtocolVersion));
  assert.deepEqual(discovered.capabilities, { tools: { listChanged: true } });
  assert.equal(discovered.resultType, 'complete');
  assert.equal(discovered._meta['io.modelcontextprotocol/serverInfo'].name, 'test');
  const listed = (await f.call('tools/list')).result;
  assert.deepEqual(listed.tools, []);
  assert.equal(listed.ttlMs, 0);
  assert.equal(listed.cacheScope, 'private');
  assert.equal(listed.resultType, 'complete');
  assert.equal((await f.call('tools/list', { _meta: {} })).error.code, -32602);
  const unsupported = await f.call('tools/list', {
    _meta: { ...metadata, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' },
  });
  assert.equal(unsupported.error.code, -32022);
  assert.ok(unsupported.error.data.supported.includes(pooledProtocolVersion));
  assert.equal((await f.call('resources/list')).error.code, -32601);
  assert.equal(f.pooled.requests.size, 0);
});

test('catalog subscriptions acknowledge, filter, cancel and close without retaining requests', async (t) => {
  const f = await fixture(t);
  let changes = 0;
  f.events.on('notifications/tools/list_changed', () => changes++);
  await f.mcp.sendToolListChanged();
  assert.equal(changes, 0);
  const acknowledged = once(f.events, 'notifications/subscriptions/acknowledged');
  const subscription = f.request('subscriptions/listen', {
    notifications: { toolsListChanged: true, promptsListChanged: true },
  });
  const [ack] = await acknowledged;
  assert.deepEqual(ack.params.notifications, { toolsListChanged: true });
  assert.equal(ack.params._meta['io.modelcontextprotocol/subscriptionId'], subscription.id);
  const changed = once(f.events, 'notifications/tools/list_changed');
  await f.mcp.sendToolListChanged();
  assert.equal(
    (await changed)[0].params._meta['io.modelcontextprotocol/subscriptionId'],
    subscription.id,
  );
  await f.cancel(subscription.id);
  await f.mcp.sendToolListChanged();
  assert.equal(changes, 1);
  assert.equal(f.pooled.subscriptions.size, 0);
  const acknowledgedAgain = once(f.events, 'notifications/subscriptions/acknowledged');
  const closing = f.request('subscriptions/listen', { notifications: { toolsListChanged: true } });
  await acknowledgedAgain;
  await f.mcp.close();
  assert.equal(
    (await closing.result).result._meta['io.modelcontextprotocol/subscriptionId'],
    closing.id,
  );
});

test('concurrent requests retain metadata and cancellation only aborts its own call', async (t) => {
  const f = await fixture(t);
  const started = new EventEmitter();
  const controllers = new Map();
  f.mcp.setRequestHandler(
    CallToolRequestSchema,
    (request, extra) =>
      new Promise((resolve) => {
        const session = extra._meta['ai.opencode/sessionID'];
        controllers.set(session, extra.signal);
        extra.signal.addEventListener(
          'abort',
          () => {
            resolve({ content: [] });
            started.emit('cancelled');
          },
          { once: true },
        );
        started.emit('started');
        if (session === 'ses_fast') resolve({ content: [{ type: 'text', text: session }] });
      }),
  );
  const ready = once(started, 'started');
  const slow = f.request('tools/call', {
    name: 'test',
    _meta: { ...metadata, 'ai.opencode/sessionID': 'ses_slow' },
  });
  await ready;
  const fast = await f.call('tools/call', {
    name: 'test',
    _meta: { ...metadata, 'ai.opencode/sessionID': 'ses_fast' },
  });
  assert.equal(fast.result.content[0].text, 'ses_fast');
  const cancelled = once(started, 'cancelled');
  await f.cancel(slow.id);
  await cancelled;
  assert.equal(controllers.get('ses_slow').aborted, true);
  assert.equal(controllers.get('ses_fast').aborted, false);
  assert.equal(f.pooled.requests.size, 0);
});

test(
  'one modern stdio supervisor isolates profiles and tab ownership for concurrent sessions',
  { timeout: 20000 },
  async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'chrome-pooled-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const hub = new ProfileHub({ sessionTitle: async () => null });
    const token = 'a'.repeat(64);
    const bridge = createSharedBridge({ token, port: 0 }, { hub });
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    t.after(() => bridge.close());
    const port = bridge.server.address().port;
    const configURL = pathToFileURL(path.join(directory, 'config.json'));
    // Use the generated token for both sides without publishing any pairing material.
    const config = await ensureConfig({ port }, configURL);
    // The test bridge has its own fixed token; write the disposable config accordingly.
    await writeFile(configURL, JSON.stringify({ ...config, token }));
    const profiles = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Work' },
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Personal' },
    ];
    for (const profile of profiles) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/browser`, {
        origin: `chrome-extension://${'b'.repeat(32)}`,
      });
      await once(ws, 'open');
      t.after(() => ws.terminate());
      const browser = new SessionBrowser(fakeChrome(), (message) =>
        ws.send(JSON.stringify(message)),
      );
      browser.enabled = true;
      ws.on('message', async (data) => {
        const message = JSON.parse(data);
        if (message.type === 'cancel') return browser.cancel(message);
        if (message.type !== 'command') return;
        try {
          ws.send(
            JSON.stringify({ type: 'result', id: message.id, result: await browser.run(message) }),
          );
        } catch (error) {
          ws.send(JSON.stringify({ type: 'result', id: message.id, error: error.message }));
        }
      });
      const ready = once(ws, 'message');
      ws.send(
        JSON.stringify({ type: 'hello', version: 3, token, profile, enabled: true, bindings: {} }),
      );
      await ready;
    }
    const f = await wire(
      t,
      new StdioClientTransport({
        command: process.execPath,
        args: [
          fileURLToPath(new URL('../bridge/shared-main.js', import.meta.url)),
          '--config',
          fileURLToPath(configURL),
        ],
        stderr: 'pipe',
      }),
    );
    assert.ok(
      (await f.call('server/discover')).result.supportedVersions.includes(pooledProtocolVersion),
    );
    assert.equal((await f.call('tools/list')).result.tools.length, 33);
    const call = async (session, name, args = {}) => {
      const response = await f.call('tools/call', {
        name,
        arguments: args,
        _meta: { ...metadata, 'ai.opencode/sessionID': session },
      });
      assert.equal(response.error, undefined);
      return response.result;
    };
    const text = (result) => JSON.parse(result.content[0].text);
    await Promise.all(
      profiles.map((profile, index) =>
        call(`ses_profile${index}`, 'select_profile', { profileID: profile.id }),
      ),
    );
    const opened = await Promise.all(
      profiles.map((profile, index) =>
        call(`ses_profile${index}`, 'open_tab', {
          url: 'https://example.com',
          profileID: profile.id,
        }),
      ),
    );
    // Chrome tab IDs may coincide in different profiles; session/profile routing must not.
    assert.equal(text(opened[0]).profileID, profiles[0].id);
    assert.equal(text(opened[1]).profileID, profiles[1].id);
    assert.equal(
      (
        await call('ses_profile0', 'read_page', {
          tabID: text(opened[1]).tabID,
          profileID: profiles[1].id,
        })
      ).isError,
      true,
    );
    await call('ses_other', 'select_profile', { profileID: profiles[0].id });
    assert.equal(
      (
        await call('ses_other', 'close_tab', {
          tabID: text(opened[0]).tabID,
          profileID: profiles[0].id,
        })
      ).isError,
      true,
    );
    const personal = hub.profiles.get(profiles[1].id);
    personal.hub.browserEnabled = false;
    assert.equal(
      (await call('ses_profile1', 'open_tab', { url: 'https://example.org' })).isError,
      true,
    );
    assert.equal(text(await call('ses_profile0', 'list_tabs')).profileID, profiles[0].id);
    await f.transport.close();
    assert.equal(hub.selections.get('ses_profile0'), profiles[0].id);
    assert.equal(hub.profiles.get(profiles[0].id).hub.browserEnabled, true);
  },
);
