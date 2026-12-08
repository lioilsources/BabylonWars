// Místnost bez sítě: přijímá zprávy od spojení, ohlídá stav každého hráče
// (žetony, čas) a hned ho přepošle ostatním jako snímek s jedním hráčem.
// Úpravy světa očísluje do logu, pošle všem (autorovi jako potvrzení)
// a pozdnímu příchozímu přehraje log. Worker (server/) ji jen obaluje
// WebSockety a úložištěm; testy ji pouští přes falešný transport.
// Monstra řídí správce (nejdéle připojený = nejnižší id); jeho tvory
// přepošle ostatním, od jiných je zahodí. Společný závod: místnost určí čas
// startu a pošle ho všem. V M4+ sem přibude autorita (životy, vlajka, skóre).
import {
  decodeClient, decodeState, encodeEdits, encodeMobs, encodeSnap, logEntry, MSG_EDIT, MSG_STATE, newNetState, stateBody,
  type InEdit, type SnapEntry,
} from './codec';
import { cleanName, NET, PROTO, type ClientMsg, type ServerMsg } from './protocol';

export interface RoomIO {
  send(id: number, data: string | ArrayBuffer): void;
  close(id: number, code: number, reason: string): void;
}

interface Player {
  id: number; name: string; hello: boolean;
  body: Uint8Array | null;
  /** čas posledního stavu (hodiny místnosti, od odesílatele, ohlídaný) */
  t: number;
  /** žetony pro stavy (STATE_BURST, doplňuje se po STATE_REFILL_MS) */
  tokens: number; refill: number;
  /** žetony pro úpravy světa (EDIT_BURST, doplňuje se po EDIT_REFILL_MS) */
  etokens: number; erefill: number;
  /** poslední pohyb (změněný stav nebo „here“) a poslední povel/značka */
  active: number; said: number;
}

/** Trvalé úložiště místnosti (Durable Object: SQLite); bez něj jen v paměti */
export interface RoomStore {
  load(): { seed: number; epoch: number; log: Uint8Array[] } | null;
  /** nový svět: zahodí log */
  reset(seed: number, epoch: number): void;
  append(entries: readonly Uint8Array[]): void;
}

/** Co si spojení pamatuje přes hibernaci objektu (serializeAttachment) */
export interface PlayerAttachment { id: number; name: string; hello: boolean; seed: number; pub?: boolean }

export class RoomCore {
  private players = new Map<number, Player>();
  private nextId = 1;
  /** svět místnosti: seed prvního hráče, platí, dokud v ní někdo je */
  private seed: number | null = null;
  private scratch = newNetState();
  /** log úprav světa; seq = index + 1 */
  private log: Uint8Array[] = [];
  private epoch = 0;
  private saved = 0;
  private lastSave = -Infinity;
  private lastRace = -Infinity;
  /** veřejná místnost (v seznamu her lobby); určí první hráč */
  pub = false;

  constructor(private io: RoomIO, private now: () => number, private store?: RoomStore, private rand = Math.random) {
    const d = store?.load();
    if (d) { this.seed = d.seed; this.epoch = d.epoch; this.log = d.log; this.saved = d.log.length; }
  }

  get edits(): number { return this.log.length; }

  /** Nové spojení; vrací jeho id (hráčem je až po hello) */
  open(): number {
    const id = this.nextId++;
    this.players.set(id, this.blank(id, '', false));
    return id;
  }

  /** Po probuzení z hibernace: spojení, která přežila */
  restore(list: readonly PlayerAttachment[]): void {
    for (const a of list) {
      this.players.set(a.id, this.blank(a.id, a.name, a.hello));
      this.nextId = Math.max(this.nextId, a.id + 1);
      if (a.hello) this.seed = a.seed;
      if (a.pub) this.pub = true;
    }
  }

  private blank(id: number, name: string, hello: boolean): Player {
    const now = this.now();
    return { id, name, hello, body: null, t: -Infinity, tokens: NET.STATE_BURST, refill: now, etokens: NET.EDIT_BURST, erefill: now, active: now, said: -Infinity };
  }

  attachment(id: number): PlayerAttachment | null {
    const p = this.players.get(id);
    return p ? { id: p.id, name: p.name, hello: p.hello, seed: this.seed ?? 0, pub: this.pub } : null;
  }

  /** Počet přihlášených hráčů */
  get count(): number { let n = 0; for (const p of this.players.values()) if (p.hello) n++; return n; }

  message(id: number, data: string | ArrayBuffer): void {
    const p = this.players.get(id);
    if (!p) return;
    this.sweep();
    if (!this.players.has(id)) return;
    if (typeof data === 'string') { this.control(p, data); return; }
    if (!p.hello || !data.byteLength) return;
    const type = new DataView(data).getUint8(0);
    if (type !== MSG_STATE && type !== MSG_EDIT) return;
    const d = decodeClient(data);
    if (!d) return;
    if (d.edits.length) this.edit(p, d.edits);
    this.save(false);
    if (type === MSG_STATE) this.state(p, data, d.mobs);
  }

  /** Správce monster: nejdéle připojený hráč */
  get manager(): number {
    let m = 0;
    for (const p of this.players.values()) if (p.hello && (m === 0 || p.id < m)) m = p.id;
    return m;
  }

  private state(p: Player, data: ArrayBuffer, mobs: Uint8Array | null): void {
    const now = this.now();
    const add = Math.floor((now - p.refill) / NET.STATE_REFILL_MS);
    if (add > 0) { p.tokens = Math.min(NET.STATE_BURST, p.tokens + add); p.refill += add * NET.STATE_REFILL_MS; }
    if (p.tokens < 1) return;
    const d = decodeState(data, this.scratch);
    if (!d) return;
    p.tokens--;
    // čas od klienta jen dopředu; první stav a skoky ohlídá čas místnosti
    // (Date.now() ve Workeru se posouvá jen při I/O, proto ne každý stav)
    let t = d.t;
    if (t <= p.t) return;
    if (!(t - p.t <= NET.TIME_SLACK) || p.t === -Infinity) t = Math.min(now + NET.TIME_AHEAD, Math.max(now - NET.TIME_SLACK, t));
    const body = stateBody(data);
    if (!p.body || !sameBytes(p.body, body)) p.active = now;
    p.body = body;
    p.t = t;
    this.relay(p);
    if (mobs && p.id === this.manager) {
      const buf = encodeMobs(t, mobs);
      for (const o of this.players.values()) if (o.hello && o.id !== p.id) this.io.send(o.id, buf);
    }
  }

  /**
   * Vyřadí nečinné: kdo se IDLE_KICK_MS nepohnul (stojí, nebo má hru na pozadí
   * a neposílá nic). Volá se s každou zprávou a z alarmu objektu.
   */
  sweep(): void {
    const now = this.now();
    for (const p of [...this.players.values()]) {
      if (!p.hello || now - p.active <= NET.IDLE_KICK_MS) continue;
      this.send(p.id, { t: 'error', code: 'idle' });
      this.close(p.id);
      this.io.close(p.id, 4001, 'idle');
    }
  }

  close(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    if (p.hello) this.broadcast({ t: 'leave', id }, id);
    this.save(true);
  }

  /** Úpravy od hráče: do logu (do stropu a podle žetonů) a všem včetně autora */
  private edit(p: Player, list: InEdit[]): void {
    const now = this.now();
    const add = Math.floor((now - p.erefill) / NET.EDIT_REFILL_MS);
    if (add > 0) { p.etokens = Math.min(NET.EDIT_BURST, p.etokens + add); p.erefill += add * NET.EDIT_REFILL_MS; }
    const first = this.log.length + 1, accepted: Uint8Array[] = [];
    for (const e of list) {
      if (this.log.length >= NET.EDIT_CAP || p.etokens < 1) break;
      p.etokens--;
      const entry = logEntry(p.id, e.cid, e.op);
      this.log.push(entry);
      accepted.push(entry);
    }
    if (!accepted.length) return;
    const buf = encodeEdits(first, accepted);
    for (const o of this.players.values()) if (o.hello) this.io.send(o.id, buf);
  }

  private save(force: boolean): void {
    if (!this.store || this.log.length <= this.saved) return;
    const now = this.now();
    if (!force && now - this.lastSave < NET.EDIT_SAVE_MS) return;
    this.store.append(this.log.slice(this.saved));
    this.saved = this.log.length;
    this.lastSave = now;
  }

  private newWorld(seed: number): void {
    this.seed = seed;
    this.epoch = 1 + Math.floor(this.rand() * 0xfffffffe);
    this.log = [];
    this.saved = 0;
    this.store?.reset(seed, this.epoch);
  }

  /** Přehraje log od `since` (dohánění po výpadku nebo pozdní příchod) */
  private replay(id: number, since: number): void {
    for (let i = since; i < this.log.length; i += NET.EDIT_REPLAY)
      this.io.send(id, encodeEdits(i + 1, this.log.slice(i, i + NET.EDIT_REPLAY)));
  }

  private control(p: Player, raw: string): void {
    let m: ClientMsg;
    try { m = JSON.parse(raw) as ClientMsg; } catch { return; }
    if (m?.t === 'ping' && typeof m.c === 'number') { this.send(p.id, { t: 'pong', c: m.c, s: this.now() }); return; }
    if (m?.t === 'race' && p.hello) { this.race(p, m); return; }
    if (m?.t === 'result' && p.hello) {
      const { time, cp, cpTotal } = m;
      if ([time, cp, cpTotal].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0))
        this.broadcast({ t: 'result', id: p.id, time, cp, cpTotal }, p.id);
      return;
    }
    if (m?.t === 'here' && p.hello) { p.active = this.now(); return; }
    if ((m?.t === 'say' || m?.t === 'mark') && p.hello) { this.signal(p, m); return; }
    if (m?.t !== 'hello' || p.hello) return;
    if (m.proto !== PROTO) { this.reject(p.id, 'proto'); return; }
    if (this.count >= NET.MAX_PLAYERS) { this.reject(p.id, 'full'); return; }
    p.name = cleanName(m.name);
    p.hello = true;
    p.active = this.now();
    if (this.count === 1) this.pub = m.pub === true;
    if (this.seed === null || this.count === 1) {
      // první hráč určí svět; se stejným seedem log úprav zůstává
      const seed = Number.isSafeInteger(m.seed) ? m.seed : 0;
      if (seed !== this.seed || !this.epoch) this.newWorld(seed);
    }
    const others = [...this.players.values()].filter((o) => o.hello && o.id !== p.id).map((o) => ({ id: o.id, name: o.name }));
    this.send(p.id, { t: 'welcome', id: p.id, proto: PROTO, seed: this.seed!, epoch: this.epoch, edits: this.log.length, players: others });
    const since = m.epoch === this.epoch && Number.isSafeInteger(m.since) && m.since! >= 0 ? Math.min(m.since!, this.log.length) : 0;
    this.replay(p.id, since);
    this.broadcast({ t: 'join', id: p.id, name: p.name }, p.id);
  }

  /** Společný závod: start za RACE_DELAY všem; nejvýš jeden za RACE_COOLDOWN */
  private race(p: Player, m: Extract<ClientMsg, { t: 'race' }>): void {
    const now = this.now();
    const { x, y, z, hx, hz, salt } = m;
    if (![x, y, z, hx, hz, salt].every((v) => typeof v === 'number' && Number.isFinite(v))) return;
    if (Math.hypot(hx, hz) < 1e-3 || now - this.lastRace < NET.RACE_COOLDOWN) return;
    this.lastRace = now;
    const s = JSON.stringify({ t: 'race', from: p.id, at: now + NET.RACE_DELAY, start: { x, y, z, hx, hz, salt: Math.floor(salt) } } satisfies ServerMsg);
    for (const o of this.players.values()) if (o.hello) this.io.send(o.id, s);
  }

  /** Povel nebo značka ostatním; nejvýš jeden za SAY_GAP_MS (proti zahlcení) */
  private signal(p: Player, m: Extract<ClientMsg, { t: 'say' | 'mark' }>): void {
    const now = this.now();
    if (now - p.said < NET.SAY_GAP_MS) return;
    if (m.t === 'say') {
      if (!Number.isInteger(m.k) || m.k < 0 || m.k >= NET.SAYS) return;
      p.said = now;
      this.broadcast({ t: 'say', id: p.id, k: m.k }, p.id);
    } else {
      const { x, y, z } = m;
      if (![x, y, z].every((v) => typeof v === 'number' && Number.isFinite(v))) return;
      p.said = now;
      this.broadcast({ t: 'mark', id: p.id, x, y, z }, p.id);
    }
  }

  private reject(id: number, code: 'proto' | 'full'): void {
    this.send(id, { t: 'error', code });
    this.players.delete(id);
    this.io.close(id, 4000, code);
  }

  private relay(from: Player): void {
    const entry: SnapEntry = { id: from.id, t: from.t, body: from.body! };
    const buf = encodeSnap(this.now(), [entry]);
    for (const p of this.players.values()) if (p.hello && p.id !== from.id) this.io.send(p.id, buf);
  }

  private send(id: number, m: ServerMsg): void { this.io.send(id, JSON.stringify(m)); }

  private broadcast(m: ServerMsg, except: number): void {
    const s = JSON.stringify(m);
    for (const p of this.players.values()) if (p.hello && p.id !== except) this.io.send(p.id, s);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
