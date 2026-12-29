import { randomUUID } from 'node:crypto';

const MAX_LINK = 16_384;
const TIMEOUT = 10_000;
const MAX_FRAME = 6 * 1024 * 1024;
const invalid = () => new Error('pairing');

export function connectionOf(value) {
  const { v, scope, endpoint, publicKeyB64, deviceToken, relay } = value ?? {};
  if (v !== 2 || scope !== 'runtime' || relay || typeof endpoint !== 'string'
    || typeof publicKeyB64 !== 'string' || !/^[a-zA-Z0-9+/]{43}=$/.test(publicKeyB64)
    || typeof deviceToken !== 'string' || !/^[a-f0-9]{48,128}$/.test(deviceToken)) throw invalid();
  const address = new URL(endpoint);
  if (!['ws:', 'wss:'].includes(address.protocol) || address.username || address.password
    || address.hash || !address.hostname || address.port === '0') throw invalid();
  return { v, scope, endpoint: address.href, publicKeyB64, deviceToken };
}

export function readPairingLink(input) {
  if (typeof input !== 'string' || input.length > MAX_LINK) throw invalid();
  const link = new URL(input.trim());
  const code = link.searchParams.get('code') ?? link.hash.slice(1);
  if (link.protocol !== 'orca:' || link.host !== 'pair' || !['', '/'].includes(link.pathname)
    || !/^[A-Za-z0-9_-]+$/.test(code)) throw invalid();
  return connectionOf(JSON.parse(Buffer.from(code, 'base64url').toString('utf8')));
}

// A paired connection is privileged. Only these read methods are available to the event handlers.
const READS = new Set(['status.get', 'notifications.getMissedSince', 'bots.roster', 'bots.items.owner.list']);
const STREAMS = new Set(['notifications.subscribe', 'runtime.clientEvents.subscribe']);

export async function connect(offer, signal, { pairing = false, Socket = globalThis.WebSocket } = {}) {
  const { createPairedE2EEClientHandshake, NODE_PAIRED_E2EE_PRIMITIVES } = await import('./orca-pairing.mjs');
  return new Promise((resolve, reject) => {
    if (signal.aborted || !Socket) throw invalid();
    const handshake = createPairedE2EEClientHandshake({
      primitives: NODE_PAIRED_E2EE_PRIMITIVES, hostPublicKeyB64: offer.publicKeyB64,
      framing: 'v2', transport: 'direct',
    });
    const socket = new Socket(offer.endpoint);
    const pending = new Map();
    const deadline = setTimeout(() => close(), TIMEOUT);
    let phase = 'hello';
    let end;
    const closed = new Promise((done) => { end = done; });
    const cancel = () => close();
    signal.addEventListener('abort', cancel, { once: true });

    function close(reason = 'offline') {
      if (phase === 'closed') return;
      phase = 'closed';
      signal.removeEventListener('abort', cancel);
      clearTimeout(deadline);
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
      }
      pending.clear();
      try { socket.close(); } catch {}
      reject(new Error(reason));
      end(reason);
    }

    function request(method, params, emit) {
      return new Promise((accept, fail) => {
        const permitted = emit ? STREAMS.has(method)
          : READS.has(method) || (pairing && method === 'pairing.exchangeTicket');
        if (phase !== 'open' || !permitted || pending.size >= 32) throw invalid();
        const id = randomUUID();
        const timer = setTimeout(() => close(), TIMEOUT);
        pending.set(id, { resolve: accept, reject: fail, emit, timer });
        try {
          socket.send(handshake.channel.sealText(JSON.stringify({
            id, deviceToken: offer.deviceToken, method, params,
          })));
        } catch { close(); }
      });
    }

    function receive(text) {
      if (typeof text !== 'string' || text.length > MAX_FRAME) return close('protocol');
      if (phase === 'hello') {
        if (handshake.acceptReadyText(text) !== 'accepted') return close('identity');
        phase = 'auth';
        socket.send(handshake.sealAuthSync({ kind: 'token', deviceToken: offer.deviceToken }));
        return;
      }
      const plain = handshake.channel.openText(text);
      if (plain === null) return close('protocol');
      if (phase === 'auth') {
        if (handshake.classifyAuthReply(plain).kind !== 'authenticated') return close('denied');
        phase = 'open';
        clearTimeout(deadline);
        resolve({ request, closed, close });
        return;
      }
      const frame = JSON.parse(plain);
      if (frame._keepalive === true) return;
      const entry = pending.get(frame.id);
      if (!entry) return close('protocol');
      if (frame.ok !== true) return close(frame.error?.code === 'unauthorized' ? 'denied' : 'rpc');
      if (entry.emit) {
        if (frame.result?.type === 'end') return close();
        if (frame.result?.type !== 'ready') return entry.emit(frame.result);
      } else pending.delete(frame.id);
      clearTimeout(entry.timer);
      entry.resolve(frame.result);
    }

    socket.onopen = () => {
      if (phase !== 'hello') return;
      try { socket.send(handshake.helloText()); } catch { close(); }
    };
    socket.onmessage = ({ data }) => {
      if (phase === 'closed') return;
      try { receive(data); } catch { close('protocol'); }
    };
    socket.onerror = () => close();
    socket.onclose = () => close();
  });
}
