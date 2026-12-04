// Místnost bez sítě: přijímá zprávy od spojení, ohlídá stav každého hráče
// (žetony, čas) a hned ho přepošle ostatním jako snímek s jedním hráčem. Worker (server/) ji jen obaluje WebSockety; testy ji pouští
// přes falešný transport. V M4+ sem přibude autorita (životy, vlajka, skóre).
import { decodeState, encodeSnap, newNetState, stateBody, type SnapEntry } from './codec';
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
}

/** Co si spojení pamatuje přes hibernaci objektu (serializeAttachment) */
export interface PlayerAttachment { id: number; name: string; hello: boolean; seed: number }

export class RoomCore {
  private players = new Map<number, Player>();
  private nextId = 1;
  /** svět místnosti: seed prvního hráče, platí, dokud v ní někdo je */
  private seed: number | null = null;
  private scratch = newNetState();

  constructor(private io: RoomIO, private now: () => number) {}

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
    }
  }

  private blank(id: number, name: string, hello: boolean): Player {
    return { id, name, hello, body: null, t: -Infinity, tokens: NET.STATE_BURST, refill: this.now() };
  }

  attachment(id: number): PlayerAttachment | null {
    const p = this.players.get(id);
    return p ? { id: p.id, name: p.name, hello: p.hello, seed: this.seed ?? 0 } : null;
  }

  /** Počet přihlášených hráčů */
  get count(): number { let n = 0; for (const p of this.players.values()) if (p.hello) n++; return n; }

  message(id: number, data: string | ArrayBuffer): void {
    const p = this.players.get(id);
    if (!p) return;
    if (typeof data === 'string') { this.control(p, data); return; }
    if (!p.hello) return;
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
    p.body = stateBody(data);
    p.t = t;
    this.relay(p);
  }

  close(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    if (p.hello) this.broadcast({ t: 'leave', id }, id);
  }

  private control(p: Player, raw: string): void {
    let m: ClientMsg;
    try { m = JSON.parse(raw) as ClientMsg; } catch { return; }
    if (m?.t === 'ping' && typeof m.c === 'number') { this.send(p.id, { t: 'pong', c: m.c, s: this.now() }); return; }
    if (m?.t !== 'hello' || p.hello) return;
    if (m.proto !== PROTO) { this.reject(p.id, 'proto'); return; }
    if (this.count >= NET.MAX_PLAYERS) { this.reject(p.id, 'full'); return; }
    p.name = cleanName(m.name);
    p.hello = true;
    if (this.seed === null || this.count === 1) this.seed = Number.isSafeInteger(m.seed) ? m.seed : 0;
    const others = [...this.players.values()].filter((o) => o.hello && o.id !== p.id).map((o) => ({ id: o.id, name: o.name }));
    this.send(p.id, { t: 'welcome', id: p.id, proto: PROTO, seed: this.seed!, players: others });
    this.broadcast({ t: 'join', id: p.id, name: p.name }, p.id);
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
