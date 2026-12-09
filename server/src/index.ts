// Vstup: GET /room/<KÓD> s Upgrade: websocket → Durable Object místnosti
// (jeden objekt na kód, idFromName). Objekt používá Hibernation API: když
// nikdo nic neposílá, spí a neúčtuje se. Pravidla jsou v src/net/room-core.ts
// (sdílená s testy), tady je jen obal kolem WebSocketů.
// Lobby (M3): GET /lobby = živá čísla a otevřené hry, POST /quick = „Hrát
// spolu“ (kód místnosti). Jeden objekt `Lobby`, pravidla v src/net/lobby-core.ts.
// Místnost se mu hlásí při změně počtu hráčů a alarmem každých 30 s.
import { DurableObject } from 'cloudflare:workers';
import { NET, ROOM_CODE_RE } from '../../src/net/protocol';
import { LobbyCore, type LobbyInfo } from '../../src/net/lobby-core';
import { splitEntries } from '../../src/net/codec';
import { RoomCore, type PlayerAttachment, type RoomStore } from '../../src/net/room-core';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  LOBBY: DurableObjectNamespace<Lobby>;
  ALLOWED_ORIGINS: string;
}

const lobbyOf = (env: Env): DurableObjectStub<Lobby> => env.LOBBY.get(env.LOBBY.idFromName('main'));

/** JSON pro hru z povoleného původu (CORS); jiné původy odpověď nepřečtou */
function json(data: unknown, origin: string, env: Env): Response {
  const h: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (env.ALLOWED_ORIGINS.split(',').includes(origin)) { h['access-control-allow-origin'] = origin; h.vary = 'Origin'; }
  return new Response(JSON.stringify(data), { headers: h });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return new Response('ok');
    const origin = req.headers.get('Origin') ?? '';
    if (url.pathname === '/lobby' && req.method === 'GET') return json(await lobbyOf(env).info(), origin, env);
    if (url.pathname === '/quick' && req.method === 'POST') return json({ code: await lobbyOf(env).quick() }, origin, env);
    const m = /^\/room\/([^/]+)$/.exec(url.pathname);
    if (!m || !ROOM_CODE_RE.test(m[1])) return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    if (!env.ALLOWED_ORIGINS.split(',').includes(origin)) return new Response('origin not allowed', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env> {
  private core: RoomCore;
  private sockets = new Map<number, WebSocket>();
  /** kód místnosti (jméno objektu) pro hlášení lobby; uložený při prvním spojení */
  private code = '';
  private reported = -1;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => { this.code = (await ctx.storage.get<string>('code')) ?? ''; });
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

  async fetch(req: Request): Promise<Response> {
    const code = /\/room\/([^/]+)$/.exec(new URL(req.url).pathname)?.[1] ?? '';
    if (code && code !== this.code) { this.code = code; await this.ctx.storage.put('code', code); }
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
    // změna počtu hráčů (příchod, vyřazení nečinného) → lobby
    await this.report();
  }

  /** Alarm: hlášení lobby a vyřazení nečinných, dokud je v místnosti někdo */
  async alarm(): Promise<void> {
    this.core.sweep(); // nečinní s hrou na pozadí nic neposílají
    this.reported = -1;
    await this.report();
  }

  /** Počet hráčů lobby (jen při změně; alarm hlášení obnovuje) */
  private async report(): Promise<void> {
    const n = this.core.count;
    if (!this.code || n === this.reported) return;
    this.reported = n;
    try { await lobbyOf(this.env).report(this.code, n, this.core.pub); } catch { /* lobby nedostupné: hra jede dál */ }
    if (n > 0 && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + NET.LOBBY_REPORT_MS);
  }

  async webSocketClose(ws: WebSocket): Promise<void> { this.drop(ws); }

  async webSocketError(ws: WebSocket): Promise<void> { this.drop(ws); }

  private drop(ws: WebSocket): void {
    const a = ws.deserializeAttachment() as PlayerAttachment | null;
    if (!a) return;
    this.sockets.delete(a.id);
    this.core.close(a.id);
    this.ctx.waitUntil(this.report());
  }
}

/** Jediné lobby: v paměti (místnosti se znovu ohlásí do 30 s, kdyby objekt usnul) */
export class Lobby extends DurableObject<Env> {
  private core = new LobbyCore(() => Date.now());

  report(code: string, players: number, pub: boolean): void {
    if (ROOM_CODE_RE.test(code)) this.core.report(code, players, pub);
  }

  quick(): string { return this.core.quick(); }

  info(): LobbyInfo { return this.core.info(); }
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
