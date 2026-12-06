// Vstup: GET /room/<KÓD> s Upgrade: websocket → Durable Object místnosti
// (jeden objekt na kód, idFromName). Objekt používá Hibernation API: když
// nikdo nic neposílá, spí a neúčtuje se. Pravidla jsou v src/net/room-core.ts
// (sdílená s testy), tady je jen obal kolem WebSocketů.
import { DurableObject } from 'cloudflare:workers';
import { ROOM_CODE_RE } from '../../src/net/protocol';
import { splitEntries } from '../../src/net/codec';
import { RoomCore, type PlayerAttachment, type RoomStore } from '../../src/net/room-core';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ALLOWED_ORIGINS: string;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return new Response('ok');
    const m = /^\/room\/([^/]+)$/.exec(url.pathname);
    if (!m || !ROOM_CODE_RE.test(m[1])) return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const origin = req.headers.get('Origin') ?? '';
    if (!env.ALLOWED_ORIGINS.split(',').includes(origin)) return new Response('origin not allowed', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env> {
  private core: RoomCore;
  private sockets = new Map<number, WebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.core = new RoomCore({
      send: (id, data) => { try { this.sockets.get(id)?.send(data); } catch { /* spojení se právě zavírá */ } },
      close: (id, code, reason) => { const ws = this.sockets.get(id); this.sockets.delete(id); try { ws?.close(code, reason); } catch { /* už zavřené */ } },
    }, () => Date.now(), sqlStore(ctx.storage.sql));
    // po probuzení z hibernace: obnov hráče ze spojení, která přežila
    const alive: PlayerAttachment[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as PlayerAttachment | null;
      if (!a) continue;
      this.sockets.set(a.id, ws);
      alive.push(a);
    }
    this.core.restore(alive);
  }

  async fetch(): Promise<Response> {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const id = this.core.open();
    this.sockets.set(id, server);
    server.serializeAttachment(this.core.attachment(id));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = ws.deserializeAttachment() as PlayerAttachment | null;
    if (!a) return;
    const wasHello = a.hello;
    this.core.message(a.id, message);
    // jméno a přihlášení musí přežít hibernaci
    const now = this.core.attachment(a.id);
    if (now && now.hello !== wasHello) ws.serializeAttachment(now);
  }

  async webSocketClose(ws: WebSocket): Promise<void> { this.drop(ws); }

  async webSocketError(ws: WebSocket): Promise<void> { this.drop(ws); }

  private drop(ws: WebSocket): void {
    const a = ws.deserializeAttachment() as PlayerAttachment | null;
    if (!a) return;
    this.sockets.delete(a.id);
    this.core.close(a.id);
  }
}

/**
 * Log úprav v SQLite objektu: meta (seed, epoch) a řádky se spojenými
 * záznamy — jeden řádek na uložení (nejvýš jednou za EDIT_SAVE_MS), ne na úpravu.
 */
function sqlStore(sql: SqlStorage): RoomStore {
  sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS edits (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)');
  return {
    load() {
      const meta = new Map(sql.exec<{ k: string; v: number }>('SELECT k, v FROM meta').toArray().map((r) => [r.k, r.v]));
      if (!meta.has('seed') || !meta.has('epoch')) return null;
      const log: Uint8Array[] = [];
      for (const r of sql.exec<{ data: ArrayBuffer }>('SELECT data FROM edits ORDER BY id')) {
        const part = splitEntries(new Uint8Array(r.data));
        if (!part) break; // poškozený řádek: dál nečti, pořadí by nesedělo
        log.push(...part);
      }
      return { seed: meta.get('seed')!, epoch: meta.get('epoch')!, log };
    },
    reset(seed, epoch) {
      sql.exec('DELETE FROM edits');
      sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?), (?, ?)', 'seed', seed, 'epoch', epoch);
    },
    append(entries) {
      const size = entries.reduce((n, e) => n + e.length, 0);
      const data = new Uint8Array(size);
      let o = 0;
      for (const e of entries) { data.set(e, o); o += e.length; }
      sql.exec('INSERT INTO edits (data) VALUES (?)', data.buffer);
    },
  };
}
