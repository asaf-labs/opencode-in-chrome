import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';

export const pooledProtocolVersion = '2026-07-28';
const versionKey = 'io.modelcontextprotocol/protocolVersion';
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
const subscriptionKey = 'io.modelcontextprotocol/subscriptionId';
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The SDK still speaks legacy MCP. Adapt the tools-only public boundary to
// stateless MCP, retaining the SDK's framing, validation and per-request cancellation.
// Browser/session state remains in the shared daemon, never on this connection.
export class PooledMcpTransport {
  requests = new Map();
  subscriptions = new Map();
  legacy = false;

  constructor(transport, serverInfo) {
    this.transport = transport;
    this.serverInfo = serverInfo;
  }

  async start() {
    this.transport.onmessage = (message, extra) =>
      void this.receive(message, extra).catch((error) => this.onerror?.(error));
    this.transport.onerror = (error) => this.onerror?.(error);
    this.transport.onclose = () => {
      this.requests.clear();
      this.subscriptions.clear();
      this.onclose?.();
    };
    await this.transport.start();
  }

  error(id, code, message, data) {
    return this.transport.send({
      jsonrpc: '2.0',
      id,
      error: { code, message, ...(data && { data }) },
    });
  }

  result(id, result) {
    return this.transport.send({
      jsonrpc: '2.0',
      id,
      result: {
        ...result,
        resultType: 'complete',
        _meta: { ...result._meta, 'io.modelcontextprotocol/serverInfo': this.serverInfo },
      },
    });
  }

  async receive(message, extra) {
    if (message.method === 'notifications/cancelled' && message.id === undefined) {
      this.requests.delete(message.params?.requestId);
      if (this.subscriptions.delete(message.params?.requestId)) return;
    }
    if (message.id === undefined || !message.method) {
      this.onmessage?.(message, extra);
      return;
    }
    const meta = message.params?._meta;
    const version = meta?.[versionKey];
    if (version === undefined && (message.method === 'initialize' || this.legacy)) {
      if (message.method === 'initialize') this.legacy = true;
      this.onmessage?.(message, extra);
      return;
    }
    if (typeof version !== 'string' || !object(meta?.[capabilitiesKey]))
      return this.error(
        message.id,
        -32602,
        'Protocol version and client capabilities are required.',
      );
    if (version !== pooledProtocolVersion)
      return this.error(message.id, -32022, 'Unsupported protocol version', {
        supported: [pooledProtocolVersion, ...SUPPORTED_PROTOCOL_VERSIONS],
        requested: version,
      });
    if (this.requests.has(message.id) || this.subscriptions.has(message.id))
      return this.error(message.id, -32600, 'Request ID is already in use.');
    if (message.method === 'server/discover')
      return this.result(message.id, {
        supportedVersions: [pooledProtocolVersion, ...SUPPORTED_PROTOCOL_VERSIONS],
        capabilities: { tools: { listChanged: true } },
        ttlMs: 0,
        cacheScope: 'private',
      });
    if (message.method === 'subscriptions/listen') {
      const filter = message.params.notifications;
      if (
        !object(filter) ||
        (filter.toolsListChanged !== undefined && typeof filter.toolsListChanged !== 'boolean')
      )
        return this.error(message.id, -32602, 'Invalid subscription filter.');
      const notifications = filter.toolsListChanged ? { toolsListChanged: true } : {};
      this.subscriptions.set(message.id, notifications);
      await this.transport.send({
        jsonrpc: '2.0',
        method: 'notifications/subscriptions/acknowledged',
        params: { notifications, _meta: { [subscriptionKey]: message.id } },
      });
      return;
    }
    if (!['tools/list', 'tools/call'].includes(message.method))
      return this.error(message.id, -32601, 'Method not found');
    this.requests.set(message.id, message.method);
    this.onmessage?.(message, extra);
  }

  async send(message, options) {
    if (message.method === 'notifications/tools/list_changed') {
      const sends = [];
      if (this.legacy) sends.push(this.transport.send(message, options));
      for (const [id, filter] of this.subscriptions) {
        if (filter.toolsListChanged)
          sends.push(
            this.transport.send({
              ...message,
              params: { ...message.params, _meta: { [subscriptionKey]: id } },
            }),
          );
      }
      await Promise.all(sends);
      return;
    }
    const method = this.requests.get(message.id);
    if (method) {
      this.requests.delete(message.id);
      if (message.result)
        return this.result(message.id, {
          ...message.result,
          ...(method === 'tools/list' ? { ttlMs: 0, cacheScope: 'private' } : {}),
        });
    }
    return this.transport.send(message, options);
  }

  async close() {
    try {
      await Promise.all(
        [...this.subscriptions.keys()].map((id) =>
          this.result(id, { _meta: { [subscriptionKey]: id } }),
        ),
      );
    } finally {
      this.subscriptions.clear();
      this.requests.clear();
      await this.transport.close();
    }
  }
}
