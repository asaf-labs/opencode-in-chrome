import { EventEmitter } from 'node:events';
import { pooledProtocolVersion } from '../bridge/pooled-mcp-transport.js';

export const metadata = {
  'io.modelcontextprotocol/protocolVersion': pooledProtocolVersion,
  'io.modelcontextprotocol/clientCapabilities': {},
};

// Raw wire client: intentionally never initializes the legacy SDK handshake.
export async function wire(t, transport) {
  let id = 0;
  const pending = new Map();
  const events = new EventEmitter();
  transport.onmessage = (message) => {
    if (message.method) events.emit(message.method, message);
    else {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  };
  transport.onerror = (error) => events.emit('transportError', error);
  await transport.start();
  t.after(() => transport.close());
  const request = (method, params = {}) => {
    const requestID = ++id;
    const result = new Promise((resolve) => pending.set(requestID, resolve));
    void transport.send({
      jsonrpc: '2.0',
      id: requestID,
      method,
      params: { _meta: metadata, ...params },
    });
    return { id: requestID, result };
  };
  return {
    transport,
    events,
    request,
    call: (method, params) => request(method, params).result,
    cancel: (requestId) =>
      transport.send({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId },
      }),
  };
}
