// Klient místnosti bez sítě: přihlášení, ping, posílání vlastního stavu
// a stopy ostatních hráčů. Hra (src/game/net/) mu dává transport a čas.
// Sám od sebe nic neposílá, když je v místnosti sám (místnost pak spí).
import { Clock } from './clock';
import { decodeSnap, encodeState, STATE_SIZE, type NetState } from './codec';
import { Track } from './interp';
import { NET, PROTO, type ClientMsg, type ServerMsg } from './protocol';
import type { Quat, Vec3 } from '../sim/math';

export interface Transport { send(data: string | ArrayBuffer): void }

export type ClientEvent =
  | { type: 'welcome'; id: number; seed: number }
  | { type: 'joined'; id: number; name: string }
  | { type: 'left'; id: number }
  | { type: 'error'; code: string };

export interface Peer { id: number; name: string; track: Track }

export class RoomClient {
  id = 0;
  readonly peers = new Map<number, Peer>();
  readonly clock = new Clock();
  readonly events: ClientEvent[] = [];
  readonly stats = { sentBytes: 0, recvBytes: 0, snaps: 0, states: 0 };
  private lastSend = -Infinity;
  private lastPing = -Infinity;
  private pings = 0;
  /** zpoždění kreslení cizích lodí (ms), plynule dohání `delayTarget` */
  delay: number = NET.INTERP_DELAY;
  private lagPeak: number = NET.INTERP_DELAY - NET.INTERP_MARGIN;
  private lagAt = 0;
  private lagJumps = 0;
  private delayAt = 0;

  constructor(private tr: Transport, private name: string, private now: () => number, private seed = 0) {}

  get joined(): boolean { return this.id !== 0; }

  /** Transport je otevřený */
  opened(): void {
    this.id = 0;
    this.peers.clear();
    this.out({ t: 'hello', proto: PROTO, name: this.name, seed: this.seed });
    this.ping();
  }

  receive(data: string | ArrayBuffer): void {
    this.stats.recvBytes += typeof data === 'string' ? data.length : data.byteLength;
    if (typeof data !== 'string') {
      const snap = decodeSnap(data);
      if (!snap) return;
      this.stats.snaps++;
      const now = this.now();
      // špička zpoždění stavů (pomalu klesá) → kolik musíme kreslit v minulosti;
      // měří se až s ustáleným odhadem hodin (první ping na studenou místnost
      // trvá i sekundy) a po skoku hodin se začne znovu
      const room = this.clock.count >= 3 ? this.clock.toRoom(now) : null;
      if (this.clock.jumped !== this.lagJumps) { this.lagJumps = this.clock.jumped; this.lagPeak = NET.INTERP_DELAY - NET.INTERP_MARGIN; }
      this.lagPeak -= Math.max(0, now - this.lagAt) * NET.LAG_DECAY;
      this.lagAt = now;
      for (const p of snap.players) {
        if (p.id === this.id) continue;
        if (room !== null) this.lagPeak = Math.max(this.lagPeak, Math.min(room - p.t, NET.INTERP_MAX));
        this.peers.get(p.id)?.track.push(p.t, p.s);
      }
      return;
    }
    let m: ServerMsg;
    try { m = JSON.parse(data) as ServerMsg; } catch { return; }
    switch (m.t) {
      case 'welcome':
        this.id = m.id;
        this.events.push({ type: 'welcome', id: m.id, seed: m.seed });
        for (const p of m.players) this.addPeer(p.id, p.name);
        break;
      case 'join': this.addPeer(m.id, m.name); break;
      case 'leave':
        if (this.peers.delete(m.id)) this.events.push({ type: 'left', id: m.id });
        break;
      case 'pong': this.clock.sample(m.c, m.s, this.now()); break;
      case 'error': this.events.push({ type: 'error', code: m.code }); break;
    }
  }

  /** Jednou za snímek: vlastní stav (když je komu) a ping */
  update(state: NetState | null): void {
    const now = this.now();
    // prvních 5 pingů rychle (rychlá synchronizace hodin), pak každé 2 s
    if (now - this.lastPing >= (this.pings < 5 ? 300 : NET.PING_MS)) this.ping();
    if (!this.joined || !this.clock.synced || !state || this.peers.size === 0 || now - this.lastSend < NET.SEND_MS) return;
    // pevný rytmus 10 Hz nezávisle na snímcích obrazovky; po pauze znovu od teď
    this.lastSend = now - this.lastSend > 2 * NET.SEND_MS ? now : this.lastSend + NET.SEND_MS;
    this.stats.states++;
    // vždy nový buffer: transport ho smí odeslat později (nesdílet)
    this.tr.send(encodeState(state, this.clock.toRoom(now)));
    this.stats.sentBytes += STATE_SIZE;
  }

  /** Pozice a natočení hráče v čase vykreslení; false = zatím nic */
  sample(id: number, pos: Vec3, att: Quat): boolean {
    const p = this.peers.get(id);
    if (!p || !this.clock.synced) return false;
    const now = this.now();
    this.stepDelay(now);
    return p.track.sample(this.clock.toRoom(now) - this.delay, pos, att);
  }

  get delayTarget(): number {
    return Math.min(NET.INTERP_MAX, Math.max(NET.INTERP_MIN, this.lagPeak + NET.INTERP_MARGIN));
  }

  /** zpoždění se mění jako hodiny: nejvýš o 5 % rychlosti času, ať lodě necukají */
  private stepDelay(now: number): void {
    const step = Math.max(0, now - this.delayAt) * 0.05;
    this.delayAt = Math.max(this.delayAt, now);
    const d = this.delayTarget - this.delay;
    this.delay += Math.abs(d) <= step ? d : Math.sign(d) * step;
  }

  private addPeer(id: number, name: string): void {
    if (id === this.id || this.peers.has(id)) return;
    this.peers.set(id, { id, name, track: new Track() });
    this.events.push({ type: 'joined', id, name });
  }

  private ping(): void {
    this.lastPing = this.now();
    this.pings++;
    this.out({ t: 'ping', c: this.lastPing });
  }

  private out(m: ClientMsg): void {
    const s = JSON.stringify(m);
    this.stats.sentBytes += s.length;
    this.tr.send(s);
  }
}
