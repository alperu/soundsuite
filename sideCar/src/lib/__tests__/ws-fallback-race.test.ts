/** @jest-environment node */
/**
 * A stale HTTP fallback must not take over a live WebSocket (bug 2026-12-14).
 *
 * Seen on one host: a WS attempt failed, and fallbackToHttp() started. It
 * awaits an HTTP heartbeat, which took seconds over the VPN. During that wait
 * the next attempt opened a WebSocket. Then the old fallback resumed and ran
 * startHttpHeartbeat(), which cleared m.heartbeatTimer: the WS heartbeat and
 * its dead-socket check. The slot then said `websocket` for hours with no
 * live socket on the master. Nothing pinged it, so nothing found it dead, and
 * a restart was the only cure.
 *
 * Second fault in the same state: commands that came by the HTTP heartbeat
 * were run, but reportResult() skipped the POST because the mode said
 * `websocket`. The master waited for every result until it timed out.
 *
 * Fakes only: `ws` is a fake socket; the master is a local HTTP server.
 */

import http from 'http';
import { EventEmitter } from 'events';

const mockLogLines: string[] = [];
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: (msg: string) => { mockLogLines.push(msg); },
    warn: (msg: string) => { mockLogLines.push(msg); },
    error: (msg: string) => { mockLogLines.push(msg); },
    debug: () => {},
  }),
}));

const mockSockets: FakeWs[] = [];
class FakeWs extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  sent: string[] = [];
  constructor(public url: string) { super(); mockSockets.push(this); }
  send(data: string) { this.sent.push(data); }
  ping() { /* no-op */ }
  close() { this.terminate(); }
  terminate() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', 1006, Buffer.alloc(0));
  }
  /** Finish the handshake. */
  accept() {
    this.readyState = 1;
    this.emit('upgrade', { socket: { localAddress: '127.0.0.1' } });
    this.emit('open');
  }
}
jest.mock('ws', () => ({ __esModule: true, default: FakeWs }));

import { ensureMaster, state } from '../state';
import { connectMaster, disconnectMaster, __testSendHttpHeartbeat } from '../ws-client';

let server: http.Server;
let baseUrl = '';
let heartbeatDelayMs = 0;
let heartbeatCommands: unknown[] = [];
const results: Array<{ commandId: string }> = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/admin/gpu/sidecars/result') {
        results.push(JSON.parse(body));
        res.end('{"ok":true}');
        return;
      }
      if (req.url === '/api/admin/gpu/sidecars/heartbeat') {
        const commands = heartbeatCommands;
        heartbeatCommands = [];
        setTimeout(() => res.end(JSON.stringify({ ok: true, commands })), heartbeatDelayMs);
        return;
      }
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  for (const m of state.masters.values()) disconnectMaster(m);
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  mockSockets.length = 0;
  mockLogLines.length = 0;
  results.length = 0;
  heartbeatDelayMs = 0;
  heartbeatCommands = [];
  for (const m of [...state.masters.values()]) disconnectMaster(m);
  state.masters.clear();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('WS fallback race', () => {
  it('a fallback that resumes after a newer socket opened leaves the WS heartbeat alone', async () => {
    const m = ensureMaster(baseUrl, { wsPort: 1 });
    heartbeatDelayMs = 400;

    connectMaster(m);
    const first = mockSockets[0];
    // The first attempt fails before its handshake: error, then close.
    first.emit('error', new Error('connect EHOSTUNREACH'));
    first.terminate();
    // fallbackToHttp() is now waiting for the slow heartbeat.

    // The reconnect wins the race and opens a WebSocket.
    if (m.wsReconnectTimer) { clearTimeout(m.wsReconnectTimer); m.wsReconnectTimer = null; }
    connectMaster(m);
    const second = mockSockets[1];
    expect(second).toBeDefined();
    second.accept();
    expect(m.connectionMode).toBe('websocket');
    const wsHeartbeat = m.heartbeatTimer;
    expect(wsHeartbeat).not.toBeNull();

    // Let the stale fallback's heartbeat come back.
    await sleep(heartbeatDelayMs + 300);

    expect(m.ws).toBe(second);
    expect(m.connectionMode).toBe('websocket');
    // The WS heartbeat (and its dead-socket check) still runs; HTTP polling does not.
    expect(m.heartbeatTimer === wsHeartbeat).toBe(true);
    expect(m.pollTimer).toBeNull();
    disconnectMaster(m);
  }, 15_000);

  it('a command that came by HTTP gets its result posted, whatever the slot mode says', async () => {
    const m = ensureMaster(baseUrl, { wsPort: 1 });
    m.connectionMode = 'websocket';
    heartbeatCommands = [{ id: 'cmd-test-1', action: 'no-such-action', payload: {} }];

    await __testSendHttpHeartbeat(m);
    for (let i = 0; i < 20 && results.length === 0; i++) await sleep(50);

    expect(results.map((r) => r.commandId)).toEqual(['cmd-test-1']);
  }, 15_000);
});
