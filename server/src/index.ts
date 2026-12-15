// Vstup: GET /room/<KÓD> s Upgrade: websocket → Durable Object místnosti
// (jeden objekt na kód, idFromName). Objekt používá Hibernation API: když
// nikdo nic neposílá, spí a neúčtuje se. Pravidla jsou v src/net/room-core.ts
// (sdílená s testy), tady je jen obal kolem WebSocketů.
// Lobby (M3): GET /lobby = živá čísla a otevřené hry, POST /quick = „Hrát
// spolu“ (kód místnosti). Jeden objekt `Lobby`, pravidla v src/net/lobby-core.ts.
// Místnost se mu hlásí při změně počtu hráčů a alarmem každých 30 s.
// Výsledky (M5): POST /hello = identita hráče (id + HMAC token, klíč v úložišti
// lobby), konec zápasu pošle místnost lobby a to ho zapíše do D1 (vazba DB);
// GET /top?mode=&week=1 = žebříček (zápasy s aspoň RANKED_MIN hráči, 60 s v paměti).
// Boti (M7): dokud v místnosti hrají boti, objekt tiká po BOTS.TICK_MS (setInterval;
// objekt pak nespí, ale při zápasu nespí ani tak). Bez botů žádný časovač.
import { DurableObject } from 'cloudflare:workers';
import { NET, PROTO, ROOM_CODE_RE } from '../../src/net/protocol';
import { hmacKey, signId, verifyId } from '../../src/net/identity';
import { MODES } from '../../src/net/codec';
import { LobbyCore, type LobbyInfo } from '../../src/net/lobby-core';
import { splitEntries } from '../../src/net/codec';
import { BOTS } from '../../src/net/room-bots';
import { RoomCore, type MatchResult, type PlayerAttachment, type RoomStore } from '../../src/net/room-core';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  LOBBY: DurableObjectNamespace<Lobby>;
  ALLOWED_ORIGINS: string;
  /** výsledky a žebříček; bez vazby se hraje dál, jen se nic nezapisuje */
  DB?: D1Database;
}

export interface TopRow { nick: string; pts: number; games: number; caps: number }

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
    if (url.pathname === '/hello' && req.method === 'POST') return json(await lobbyOf(env).hello(), origin, env);
    if (url.pathname === '/top' && req.method === 'GET') {
      const mode = url.searchParams.get('mode') ?? 'ctf';
      if (!['fight', 'siege', 'ctf', 'defense'].includes(mode)) return new Response('bad mode', { status: 400 });
      return json(await lobbyOf(env).top(mode, url.searchParams.get('week') === '1'), origin, env);
    }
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
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => { this.code = (await ctx.storage.get<string>('code')) ?? ''; });
    this.core = new RoomCore({
      send: (id, data) => { try { this.sockets.get(id)?.send(data); } catch { /* spojení se právě zavírá */ } },
      close: (id, code, reason) => { const ws = this.sockets.get(id); this.sockets.delete(id); try { ws?.close(code, reason); } catch { /* už zavřené */ } },
      result: (r) => { ctx.waitUntil(lobbyOf(env).results(r).catch(() => { /* D1 nedostupné: výsledek se ztratí, hra jede */ })); },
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
    this.ticker();
    // změna počtu hráčů (příchod, vyřazení nečinného) → lobby
    await this.report();
  }

  /** Boti hrají → krok místnosti po BOTS.TICK_MS; bez nich časovač zastaví */
  private ticker(): void {
    if (this.core.ticking) {
      this.timer ??= setInterval(() => { this.core.tick(); if (!this.core.ticking) this.ticker(); }, BOTS.TICK_MS);
    } else if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Alarm: hlášení lobby a vyřazení nečinných, dokud je v místnosti někdo */
  async alarm(): Promise<void> {
    this.core.sweep(); // nečinní s hrou na pozadí nic neposílají
    this.ticker();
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
    this.ticker();
    this.ctx.waitUntil(this.report());
  }
}

/**
 * Jediné lobby: seznam her v paměti (místnosti se znovu ohlásí do 30 s, kdyby
 * objekt usnul). Klíč identity v úložišti objektu (vznikne při prvním /hello),
 * zápis výsledků do D1 a žebříček.
 */
export class Lobby extends DurableObject<Env> {
  private core = new LobbyCore(() => Date.now());
  private key: Promise<CryptoKey> | null = null;
  private schema: Promise<unknown> | null = null;
  private tops = new Map<string, { at: number; rows: TopRow[] }>();

  private keyOf(): Promise<CryptoKey> {
    this.key ??= (async () => {
      let raw = await this.ctx.storage.get<ArrayBuffer>('idkey');
      if (!raw) { raw = crypto.getRandomValues(new Uint8Array(32)).buffer; await this.ctx.storage.put('idkey', raw); }
      return hmacKey(new Uint8Array(raw));
    })();
    return this.key;
  }

  /** Tabulky jednou za život objektu; při chybě se zkusí znovu příště */
  private ensureSchema(db: D1Database): Promise<unknown> {
    this.schema ??= db.batch(SCHEMA.map((q) => db.prepare(q))).catch((e: unknown) => { this.schema = null; throw e; });
    return this.schema;
  }

  /** Nová identita: id + token (klient si je uloží) */
  async hello(): Promise<{ pid: string; tok: string }> {
    const pid = crypto.randomUUID();
    return { pid, tok: await signId(await this.keyOf(), pid) };
  }

  /** Konec zápasu z místnosti: ověří identity a zapíše zápas do D1 (jedna dávka) */
  async results(r: MatchResult): Promise<void> {
    const db = this.env.DB;
    if (!db) return;
    const key = await this.keyOf();
    const rows = [];
    for (const x of r.rows) if (await verifyId(key, x.pid, x.tok)) rows.push(x);
    if (!rows.length) return;
    await this.ensureSchema(db);
    const id = crypto.randomUUID(), now = Date.now();
    await db.batch([
      db.prepare('INSERT INTO matches (id, mode, seed, started_at, duration_s, score_a, score_b, players, proto) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, r.mode, r.seed, r.started, r.duration, r.score[0], r.score[1], r.players, PROTO),
      ...rows.flatMap((x) => [
        db.prepare('INSERT INTO players (id, nick, created_at, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET nick = excluded.nick, last_seen = excluded.last_seen')
          .bind(x.pid, x.nick, now, now),
        db.prepare('INSERT OR IGNORE INTO match_players (match_id, player_id, team, class, points, captures, kills) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(id, x.pid, x.team, MODES[x.role] ?? 'fighter', x.pts, x.caps, x.kills),
      ]),
    ]);
  }

  /** Žebříček módu (celkově, nebo za posledních 7 dní); TOP_CACHE_MS v paměti */
  async top(mode: string, week: boolean): Promise<TopRow[]> {
    const db = this.env.DB, k = `${mode}:${week}`, now = Date.now(), hit = this.tops.get(k);
    if (!db) return [];
    if (hit && now - hit.at < NET.TOP_CACHE_MS) return hit.rows;
    await this.ensureSchema(db);
    const { results } = await db.prepare(
      `SELECT p.nick AS nick, SUM(mp.points) AS pts, COUNT(*) AS games, SUM(mp.captures) AS caps
       FROM match_players mp JOIN matches m ON m.id = mp.match_id JOIN players p ON p.id = mp.player_id
       WHERE m.mode = ? AND m.players >= ? AND m.started_at >= ?
       GROUP BY mp.player_id ORDER BY pts DESC LIMIT ?`,
    ).bind(mode, NET.RANKED_MIN, week ? now - 7 * 86_400_000 : 0, NET.TOP_ROWS).all<TopRow>();
    this.tops.set(k, { at: now, rows: results });
    return results;
  }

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

/** Tabulky D1 (plán 01, §4.5); vznikají líně při prvním zápisu, žádné ruční migrace */
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, nick TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, mode TEXT NOT NULL, seed INTEGER NOT NULL, started_at INTEGER NOT NULL, duration_s INTEGER NOT NULL, score_a INTEGER NOT NULL, score_b INTEGER NOT NULL, players INTEGER NOT NULL, proto INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS matches_mode_time ON matches (mode, started_at)',
  'CREATE TABLE IF NOT EXISTS match_players (match_id TEXT NOT NULL, player_id TEXT NOT NULL, team INTEGER NOT NULL, class TEXT NOT NULL, points INTEGER NOT NULL, captures INTEGER NOT NULL, kills INTEGER NOT NULL, built INTEGER NOT NULL DEFAULT 0, breached INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (match_id, player_id))',
];
