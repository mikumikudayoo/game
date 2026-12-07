/** ENTROPY game server: WebSocket rooms at /ws, HTTP API under /api, health check at /healthz. */
import type { Database } from 'bun:sqlite';
import type { ServerWebSocket } from 'bun';
import { MAX_FRAME_BYTES, NET_VERSION, decode, encode, type ClientMsg, type ServerMsg } from '@entropy/protocol';
import { MAX_RESULT_BYTES, handleApi, withCors } from './api.ts';
import { openDb } from './db.ts';
import { VerifyPool } from './verify-pool.ts';
import { Hub, send, sendError, type HubOptions, type Peer, type Room } from './rooms.ts';

const PING_EVERY_MS = 5000;
const BURST = 60;
const SUSTAINED_PER_S = 30;
const MAX_BUFFERED = 8 * 1024 * 1024;

export interface ServerOptions extends Omit<HubOptions, 'pool'> {
  /** verification workers; defaults to a pool sized from ENTROPY_VERIFY_WORKERS */
  pool?: VerifyPool;
  port?: number;
  /** SQLite path, or ':memory:' */
  dbPath?: string;
}

export interface RunningServer {
  url: string;
  port: number;
  hub: Hub;
  db: Database;
  stop(): void;
}

class Conn implements Peer {
  id = crypto.randomUUID();
  playerId = '';
  name = '';
  session = '';
  room: Room | null = null;
  slot = -1;
  hello = false;
  ws: ServerWebSocket<Conn> | null = null;
  tokens = BURST;
  refilled = performance.now();

  sendRaw(raw: string): void {
    const ws = this.ws;
    if (!ws) return;
    if (ws.getBufferedAmount() > MAX_BUFFERED) return void ws.close(1013, 'slow');
    ws.send(raw);
  }

  /** Token bucket: BURST messages at once, SUSTAINED_PER_S on average. */
  allow(): boolean {
    const now = performance.now();
    this.tokens = Math.min(BURST, this.tokens + ((now - this.refilled) / 1000) * SUSTAINED_PER_S);
    this.refilled = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

const randomSecret = (): string => {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Buffer.from(a).toString('base64url');
};

export function startServer(opts: ServerOptions = {}): RunningServer {
  const db = openDb(opts.dbPath);
  const pool = opts.pool ?? new VerifyPool();
  const hub = new Hub({ ...opts, pool });
  const conns = new Set<Conn>();

  const server = Bun.serve<Conn>({
    port: opts.port ?? Number(process.env.PORT ?? 8787),
    maxRequestBodySize: MAX_RESULT_BYTES + 1024,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/ws') {
        if (srv.upgrade(req, { data: new Conn() })) return undefined;
        return withCors(new Response('expected a WebSocket upgrade', { status: 426 }));
      }
      const res = await handleApi(req, db, pool);
      return res ?? withCors(new Response('not found', { status: 404 }));
    },
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      open(ws) {
        ws.data.ws = ws;
        conns.add(ws.data);
      },
      message(ws, raw) {
        const c = ws.data;
        if (!c.allow()) {
          sendError(c, 'rate', 'Too many messages');
          ws.close(1008, 'rate');
          return;
        }
        const msg = decode<ClientMsg>(typeof raw === 'string' ? raw : new Uint8Array(raw));
        if (!msg) return sendError(c, 'bad-message', 'Could not read the message');
        try {
          if (msg.t === 'hello') return onHello(c, ws, msg);
          if (!c.hello) return sendError(c, 'bad-message', 'Send hello first');
          if (msg.t === 'pong') return;
          hub.handle(c, msg);
        } catch (e) {
          console.error('ws handler error', e instanceof Error ? e.message : String(e));
          sendError(c, 'bad-message', 'Could not handle the message');
        }
      },
      close(ws) {
        conns.delete(ws.data);
        hub.disconnect(ws.data);
        ws.data.ws = null;
      },
    },
  });

  function onHello(c: Conn, ws: ServerWebSocket<Conn>, msg: Extract<ClientMsg, { t: 'hello' }>): void {
    if (msg.v !== NET_VERSION) {
      sendError(c, 'version', `Protocol version ${NET_VERSION} required. Update the app.`);
      ws.close(1008, 'version');
      return;
    }
    if (c.hello || typeof msg.playerId !== 'string' || msg.playerId.length > 64 || typeof msg.name !== 'string') {
      return sendError(c, 'bad-message', 'Bad hello');
    }
    c.hello = true;
    c.playerId = msg.playerId;
    c.name = msg.name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24) || 'Operator';
    c.session = randomSecret();
    send(c, { t: 'welcome', v: NET_VERSION, session: c.session, time: Date.now() } satisfies ServerMsg);
  }

  const pinger = setInterval(() => {
    const raw = encode({ t: 'ping', at: Date.now() });
    for (const c of conns) if (c.hello) c.sendRaw(raw);
  }, PING_EVERY_MS);

  const port = server.port ?? 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    hub,
    db,
    stop() {
      clearInterval(pinger);
      hub.stop();
      pool.close();
      server.stop(true);
      db.close();
    },
  };
}

if (import.meta.main) {
  const s = startServer();
  console.log(`entropy server listening on ${s.url}`);
  const quit = (): void => {
    s.stop();
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}
