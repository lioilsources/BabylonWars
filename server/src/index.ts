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
// Denní výzva (M7): POST /daily = výsledek jízdy (+ duch, base64), GET /daily?day=
// = žebříček dne, GET /ghost?day= = duch nejlepší jízdy dne. Čtení hlídá limit
// na adresu (NET.READS_PER_MIN), zápisy limit na hráče (DAILY.POSTS_PER_HOUR).
// Boti (M7): dokud v místnosti hrají boti, objekt tiká po BOTS.TICK_MS (setInterval;
// objekt pak nespí, ale při zápasu nespí ani tak). Bez botů žádný časovač.
import { DurableObject } from 'cloudflare:workers';
import { NET, PROTO, ROOM_CODE_RE, cleanName } from '../../src/net/protocol';
import { DAILY, DAY_RE, checkDaily, dayKey } from '../../src/net/daily';
import { RateLimit } from '../../src/net/limits';
import { GHOST, decodeGhost, fromB64 } from '../../src/sim/ghost';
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
  /** 'eu' = objekty jen v EU; lokální workerd jurisdikce neumí (npm run dev ji vypne) */
  DO_JURISDICTION?: string;
  /** výsledky a žebříček; bez vazby se hraje dál, jen se nic nezapisuje */
  DB?: D1Database;
}

export interface TopRow { nick: string; pts: number; games: number; caps: number }
export interface DailyRow { nick: string; time: number; tries: number }
export interface DailyGhost { nick: string; time: number; ghost: string }
/** Výsledek POST /daily: nejlepší čas hráče dne a jeho pořadí */
export type DailyPost = { ok: true; best: number; rank: number; improved: boolean } | { ok: false; err: 'bad' | 'auth' | 'limit' | 'db' };

// Objekty běží a ukládají data jen v EU (jurisdikce, plán 01 M8, zásady soukromí).
// Pozor: jurisdikce mění id objektu (jiné id než bez ní), proto ji neměň za provozu.
const inEu = (env: Env): boolean => env.DO_JURISDICTION === 'eu';
const lobbyOf = (env: Env): DurableObjectStub<Lobby> => {
  const ns = inEu(env) ? env.LOBBY.jurisdiction('eu') : env.LOBBY;
  return ns.get(ns.idFromName('main'));
};

/** JSON pro hru z povoleného původu (CORS); jiné původy odpověď nepřečtou */
function json(data: unknown, origin: string, env: Env, status = 200): Response {
  const h: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (env.ALLOWED_ORIGINS.split(',').includes(origin)) { h['access-control-allow-origin'] = origin; h.vary = 'Origin'; }
  return new Response(JSON.stringify(data), { status, headers: h });
}

/** null z lobby = vyčerpaný limit dotazů */
const limited = (data: unknown, origin: string, env: Env): Response =>
  data === null ? json({ err: 'limit' }, origin, env, 429) : json(data, origin, env);

/** Tělo POST /daily: výsledek s duchem má desítky kB; větší odmítni hned */
const DAILY_BODY_MAX = 64 * 1024;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return new Response('ok');
    const origin = req.headers.get('Origin') ?? '';
    if (url.pathname === '/lobby' && req.method === 'GET') return json(await lobbyOf(env).info(), origin, env);
    if (url.pathname === '/quick' && req.method === 'POST') return json({ code: await lobbyOf(env).quick() }, origin, env);
    if (url.pathname === '/hello' && req.method === 'POST') return json(await lobbyOf(env).hello(), origin, env);
    const ip = req.headers.get('CF-Connecting-IP') ?? '';
    if (url.pathname === '/top' && req.method === 'GET') {
      const mode = url.searchParams.get('mode') ?? 'ctf';
      if (!['fight', 'siege', 'ctf', 'defense'].includes(mode)) return new Response('bad mode', { status: 400 });
      return limited(await lobbyOf(env).top(mode, url.searchParams.get('week') === '1', ip), origin, env);
    }
    if (url.pathname === '/daily' || url.pathname === '/ghost') {
      if (req.method === 'POST' && url.pathname === '/daily') {
        // CORS: jednoduchý požadavek (text/plain), takže bez preflightu
        const len = Number(req.headers.get('content-length') ?? 0);
        if (len > DAILY_BODY_MAX) return json({ ok: false, err: 'bad' }, origin, env, 413);
        const text = await req.text();
        if (text.length > DAILY_BODY_MAX) return json({ ok: false, err: 'bad' }, origin, env, 413);
        let body: unknown = null;
        try { body = JSON.parse(text); } catch { /* níž jako špatné tělo */ }
        const r = await lobbyOf(env).daily(body);
        return json(r, origin, env, r.ok ? 200 : r.err === 'limit' ? 429 : 400);
      }
      if (req.method !== 'GET') return new Response('method', { status: 405 });
      const day = url.searchParams.get('day') ?? dayKey(Date.now());
      if (!DAY_RE.test(day)) return new Response('bad day', { status: 400 });
      const lobby = lobbyOf(env);
      return limited(url.pathname === '/daily' ? await lobby.dailyTop(day, ip) : await lobby.ghost(day, ip), origin, env);
    }
    const m = /^\/room\/([^/]+)$/.exec(url.pathname);
    if (!m || !ROOM_CODE_RE.test(m[1])) return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    if (!env.ALLOWED_ORIGINS.split(',').includes(origin)) return new Response('origin not allowed', { status: 403 });
    const rooms = inEu(env) ? env.ROOMS.jurisdiction('eu') : env.ROOMS;
    return rooms.get(rooms.idFromName(m[1])).fetch(req);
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
    const wasHello = a.hello, wasPub = this.core.pub;
    this.core.message(a.id, message);
    // jméno, přihlášení a zveřejnění (!join) musí přežít hibernaci
    const now = this.core.attachment(a.id);
    if (now && (now.hello !== wasHello || now.pub !== a.pub)) ws.serializeAttachment(now);
    if (this.core.pub !== wasPub) this.reported = -1; // zveřejnění hned do lobby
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
  /** žebříček a duch dne v paměti; lepší čas je zneplatní */
  private days = new Map<string, { at: number; rows?: DailyRow[]; ghost?: DailyGhost | null }>();
  private reads = new RateLimit(NET.READS_PER_MIN, 60_000, () => Date.now());
  private posts = new RateLimit(DAILY.POSTS_PER_HOUR, 3_600_000, () => Date.now());
  private pruned = 0;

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

  /**
   * Doba uchování (RETAIN, zásady soukromí): úklid D1 nejvýš jednou denně,
   * po zápisu výsledku. Chyba nevadí, zkusí se při dalším zápisu.
   */
  private prune(db: D1Database): void {
    const now = Date.now();
    if (now - this.pruned < RETAIN.EVERY_MS) return;
    this.pruned = now;
    const old = now - RETAIN.DATA_MS;
    this.ctx.waitUntil(db.batch([
      db.prepare('DELETE FROM match_players WHERE match_id IN (SELECT id FROM matches WHERE started_at < ?)').bind(old),
      db.prepare('DELETE FROM matches WHERE started_at < ?').bind(old),
      db.prepare('DELETE FROM daily_results WHERE day < ?').bind(dayKey(old)),
      db.prepare('UPDATE daily_results SET ghost = NULL WHERE ghost IS NOT NULL AND day < ?').bind(dayKey(now - RETAIN.GHOST_MS)),
      // hráč, který 12 měsíců nehrál: pryč i s výsledky
      db.prepare('DELETE FROM match_players WHERE player_id IN (SELECT id FROM players WHERE last_seen < ?)').bind(old),
      db.prepare('DELETE FROM daily_results WHERE player_id IN (SELECT id FROM players WHERE last_seen < ?)').bind(old),
      db.prepare('DELETE FROM players WHERE last_seen < ?').bind(old),
    ]).catch(() => { this.pruned = 0; }));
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
    this.prune(db);
  }

  /** Žebříček módu (celkově, nebo za posledních 7 dní); TOP_CACHE_MS v paměti; null = limit */
  async top(mode: string, week: boolean, ip = ''): Promise<TopRow[] | null> {
    if (!this.reads.take(ip)) return null;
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

  /** Záznam dne v paměti (čerstvý, nebo nový prázdný) */
  private dayCache(day: string): { at: number; rows?: DailyRow[]; ghost?: DailyGhost | null } {
    const now = Date.now();
    let c = this.days.get(day);
    if (!c || now - c.at >= DAILY.CACHE_MS) {
      if (this.days.size > 8) this.days.clear(); // drží se jen pár posledních dní
      c = { at: now };
      this.days.set(day, c);
    }
    return c;
  }

  /** Žebříček denní výzvy (nejlepší čas hráče, počet pokusů); null = limit */
  async dailyTop(day: string, ip = ''): Promise<{ day: string; rows: DailyRow[] } | null> {
    if (!this.reads.take(ip)) return null;
    const db = this.env.DB;
    if (!db) return { day, rows: [] };
    const c = this.dayCache(day);
    if (!c.rows) {
      await this.ensureSchema(db);
      const { results } = await db.prepare(
        `SELECT p.nick AS nick, d.time AS time, d.tries AS tries
         FROM daily_results d JOIN players p ON p.id = d.player_id
         WHERE d.day = ? ORDER BY d.time ASC LIMIT ?`,
      ).bind(day, DAILY.ROWS).all<DailyRow>();
      c.rows = results;
    }
    return { day, rows: c.rows };
  }

  /** Duch nejlepší jízdy dne (base64, src/sim/ghost.ts); {} = zatím žádný; null = limit */
  async ghost(day: string, ip = ''): Promise<DailyGhost | Record<string, never> | null> {
    if (!this.reads.take(ip)) return null;
    const db = this.env.DB;
    if (!db) return {};
    const c = this.dayCache(day);
    if (c.ghost === undefined) {
      await this.ensureSchema(db);
      c.ghost = await db.prepare(
        `SELECT p.nick AS nick, d.time AS time, d.ghost AS ghost
         FROM daily_results d JOIN players p ON p.id = d.player_id
         WHERE d.day = ? AND d.ghost IS NOT NULL ORDER BY d.time ASC LIMIT 1`,
      ).bind(day).first<DailyGhost>();
    }
    return c.ghost ?? {};
  }

  /**
   * Výsledek denní výzvy: ověří identitu a hrubé meze (checkDaily), zapíše
   * pokus; čas a duch se přepíšou jen lepší jízdou. Duch musí jít přečíst
   * a délkou sedět k času, jinak se uloží čas bez ducha.
   */
  async daily(body: unknown): Promise<DailyPost> {
    const db = this.env.DB;
    const b = (body ?? {}) as { pid?: unknown; tok?: unknown; nick?: unknown; day?: unknown; time?: unknown; cp?: unknown; cpTotal?: unknown; ghost?: unknown };
    if (typeof b.pid !== 'string' || typeof b.tok !== 'string' || b.pid.length > 64 || b.tok.length > 128) return { ok: false, err: 'auth' };
    const r = { day: b.day, time: b.time, cp: b.cp, cpTotal: b.cpTotal } as Record<string, unknown>;
    const now = Date.now();
    if (!checkDaily(r, now)) return { ok: false, err: 'bad' };
    if (!(await verifyId(await this.keyOf(), b.pid, b.tok))) return { ok: false, err: 'auth' };
    if (!this.posts.take(b.pid)) return { ok: false, err: 'limit' };
    if (!db) return { ok: false, err: 'db' };
    let ghost: string | null = null;
    if (typeof b.ghost === 'string' && b.ghost.length <= DAILY_BODY_MAX) {
      const pts = decodeGhost(fromB64(b.ghost) ?? new Uint8Array(0));
      const dur = pts ? (pts.length / 3 - 1) * GHOST.STEP : -1;
      if (pts && pts.length && Math.abs(dur - r.time) <= 2) ghost = b.ghost;
    }
    await this.ensureSchema(db);
    const old = await db.prepare('SELECT time FROM daily_results WHERE day = ? AND player_id = ?').bind(r.day, b.pid).first<{ time: number }>();
    const improved = !old || r.time < old.time;
    await db.batch([
      db.prepare('INSERT INTO players (id, nick, created_at, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET nick = excluded.nick, last_seen = excluded.last_seen')
        .bind(b.pid, cleanName(b.nick), now, now),
      db.prepare(
        `INSERT INTO daily_results (day, player_id, time, tries, at, ghost) VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT(day, player_id) DO UPDATE SET tries = tries + 1,
           ghost = CASE WHEN excluded.time < time THEN excluded.ghost ELSE ghost END,
           at = CASE WHEN excluded.time < time THEN excluded.at ELSE at END,
           time = MIN(time, excluded.time)`,
      ).bind(r.day, b.pid, r.time, now, ghost),
    ]);
    this.prune(db);
    if (improved) this.days.delete(r.day);
    const best = improved ? r.time : old.time;
    const ahead = await db.prepare('SELECT COUNT(*) AS n FROM daily_results WHERE day = ? AND time < ?').bind(r.day, best).first<{ n: number }>();
    return { ok: true, best, rank: (ahead?.n ?? 0) + 1, improved };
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

/** Doba uchování dat v D1 (zásady soukromí, public/privacy.html): výsledky a hráči 12 měsíců od posledního zápasu, duchové 30 dní */
const RETAIN = { DATA_MS: 365 * 86_400_000, GHOST_MS: 30 * 86_400_000, EVERY_MS: 86_400_000 } as const;

/** Tabulky D1 (plán 01, §4.5); vznikají líně při prvním zápisu, žádné ruční migrace */
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, nick TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, mode TEXT NOT NULL, seed INTEGER NOT NULL, started_at INTEGER NOT NULL, duration_s INTEGER NOT NULL, score_a INTEGER NOT NULL, score_b INTEGER NOT NULL, players INTEGER NOT NULL, proto INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS matches_mode_time ON matches (mode, started_at)',
  // denní výzva (M7): jeden řádek na hráče a den, nejlepší čas a jeho duch (base64)
  'CREATE TABLE IF NOT EXISTS daily_results (day TEXT NOT NULL, player_id TEXT NOT NULL, time REAL NOT NULL, tries INTEGER NOT NULL, at INTEGER NOT NULL, ghost TEXT, PRIMARY KEY (day, player_id))',
  'CREATE INDEX IF NOT EXISTS daily_day_time ON daily_results (day, time)',
  'CREATE TABLE IF NOT EXISTS match_players (match_id TEXT NOT NULL, player_id TEXT NOT NULL, team INTEGER NOT NULL, class TEXT NOT NULL, points INTEGER NOT NULL, captures INTEGER NOT NULL, kills INTEGER NOT NULL, built INTEGER NOT NULL DEFAULT 0, breached INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (match_id, player_id))',
];
