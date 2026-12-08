// Klient místnosti bez sítě: přihlášení, ping, posílání vlastního stavu
// a stopy ostatních hráčů. Hra (src/game/net/) mu dává transport a čas.
// Sám od sebe nic neposílá, když je v místnosti sám (místnost pak spí);
// výjimkou jsou úpravy světa, ty musí do logu i tak.
// Úpravy: hra je vykope hned a předá sem (edit); jedou se stavem, potvrdí je
// ozvěna z místnosti. Nepotvrzené se po výpadku pošlou znovu (dvojí vykopání
// nevadí). Cizí úpravy čekají v `incoming`, než je hra vykope.
import { Clock } from './clock';
import { decodeEdits, decodeMobs, decodeSnap, encodeEdit, encodeState, MSG_EDITS, MSG_MOBS, type NetState, type OutEdit } from './codec';
import type { EditOp } from './edits';
import type { MobSample } from '../sim/creatures';
import { MobTrack, Track } from './interp';
import { NET, PROTO, type ClientMsg, type RaceStart, type ServerMsg } from './protocol';
import type { Quat, Vec3 } from '../sim/math';

export interface Transport { send(data: string | ArrayBuffer): void }

export type ClientEvent =
  | { type: 'welcome'; id: number; seed: number }
  /** místnost má jiný log úprav než ten, co hra drží: zahoď vlastní úpravy (cizí pak přijdou v incoming) */
  | { type: 'reset' }
  /** společný závod začne v čase místnosti `at` */
  | { type: 'race'; from: number; at: number; start: RaceStart }
  | { type: 'result'; id: number; time: number; cp: number; cpTotal: number }
  | { type: 'joined'; id: number; name: string }
  | { type: 'left'; id: number }
  | { type: 'error'; code: string };

export interface Peer { id: number; name: string; track: Track }

export class RoomClient {
  id = 0;
  readonly peers = new Map<number, Peer>();
  readonly clock = new Clock();
  readonly events: ClientEvent[] = [];
  readonly stats = { sentBytes: 0, recvBytes: 0, snaps: 0, states: 0, edits: 0 };
  /** cizí úpravy k vykopání (po pořadí z místnosti) */
  readonly incoming: EditOp[] = [];
  /** verze logu úprav a kolik z něj máme (seq poslední) */
  epoch = 0;
  seq = 0;
  private editsTotal = 0;
  private nextCid = 1;
  private unacked = new Map<number, EditOp>();
  private outbox: OutEdit[] = [];
  private lastEdit = -Infinity;
  /** monstra od správce (když jím nejsme) */
  private mobs = new MobTrack();
  private lastSend = -Infinity;
  private lastPing = -Infinity;
  private pings = 0;
  /** zpoždění kreslení cizích lodí (ms), plynule dohání `delayTarget` */
  delay: number = NET.INTERP_DELAY;
  private lagPeak: number = NET.INTERP_DELAY - NET.INTERP_MARGIN;
  private lagAt = 0;
  private lagJumps = 0;
  private delayAt = 0;
  /** přišli jsme přes „Hrát spolu“ (první hráč zveřejní místnost v lobby) */
  pub = false;

  constructor(private tr: Transport, private name: string, private now: () => number, private seed = 0) {}

  get joined(): boolean { return this.id !== 0; }

  /** Transport je otevřený */
  opened(): void {
    this.id = 0;
    this.peers.clear();
    this.mobs.clear();
    this.outbox = [...this.unacked].map(([cid, op]) => ({ cid, op }));
    this.out({ t: 'hello', proto: PROTO, name: this.name, seed: this.seed, epoch: this.epoch, since: this.seq, ...(this.pub ? { pub: true } : {}) });
    this.ping();
  }

  receive(data: string | ArrayBuffer): void {
    this.stats.recvBytes += typeof data === 'string' ? data.length : data.byteLength;
    if (typeof data !== 'string') {
      const type = data.byteLength ? new DataView(data).getUint8(0) : 0;
      if (type === MSG_EDITS) { this.edits(data); return; }
      if (type === MSG_MOBS) {
        const m = decodeMobs(data);
        if (m && !this.manager) this.mobs.push(m.t, m.mobs);
        return;
      }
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
        this.editsTotal = m.edits;
        if (m.epoch !== this.epoch) {
          // jiný log: hra zahodí své úpravy; nepotvrzené vlastní vykope znovu
          this.epoch = m.epoch;
          this.seq = 0;
          this.events.push({ type: 'reset' });
          this.incoming.length = 0;
          this.incoming.push(...this.unacked.values());
        }
        for (const p of m.players) this.addPeer(p.id, p.name);
        break;
      case 'join': this.addPeer(m.id, m.name); break;
      case 'leave':
        if (this.peers.delete(m.id)) this.events.push({ type: 'left', id: m.id });
        break;
      case 'pong': this.clock.sample(m.c, m.s, this.now()); break;
      case 'race': this.events.push({ type: 'race', from: m.from, at: m.at, start: m.start }); break;
      case 'result': this.events.push({ type: 'result', id: m.id, time: m.time, cp: m.cp, cpTotal: m.cpTotal }); break;
      case 'error': this.events.push({ type: 'error', code: m.code }); break;
    }
  }

  /** Jednou za snímek: vlastní stav (když je komu), úpravy, ping; správce přibalí monstra */
  update(state: NetState | null, mobs: readonly MobSample[] | null = null): void {
    const now = this.now();
    // prvních 5 pingů rychle (rychlá synchronizace hodin), pak každé 2 s
    if (now - this.lastPing >= (this.pings < 5 ? 300 : NET.PING_MS)) this.ping();
    if (!this.joined) return;
    if (this.clock.synced && state && this.peers.size > 0 && now - this.lastSend >= NET.SEND_MS) {
      // pevný rytmus 10 Hz nezávisle na snímcích obrazovky; po pauze znovu od teď
      this.lastSend = now - this.lastSend > 2 * NET.SEND_MS ? now : this.lastSend + NET.SEND_MS;
      const withMobs = mobs && this.manager && this.stats.states % NET.MOBS_EVERY === 0 ? mobs : null;
      this.stats.states++;
      // vždy nový buffer: transport ho smí odeslat později (nesdílet)
      this.send(encodeState(state, this.clock.toRoom(now), this.takeEdits(), withMobs));
    } else if (this.outbox.length && now - this.lastEdit >= NET.SEND_MS) {
      this.lastEdit = now;
      this.send(encodeEdit(this.takeEdits()));
    }
  }

  /** Správce monster = nejdéle připojený (nejnižší id); sám v místnosti jím je taky */
  get manager(): boolean {
    if (!this.joined) return false;
    for (const id of this.peers.keys()) if (id < this.id) return false;
    return true;
  }

  /** Monstra od správce v čase vykreslení (prázdné = zatím nic) */
  sampleMobs(): MobSample[] {
    if (!this.clock.synced) return [];
    const now = this.now();
    this.stepDelay(now);
    return this.mobs.sample(this.clock.toRoom(now) - this.delay);
  }

  /** Založ společný závod (start za RACE_DELAY všem v místnosti) */
  race(start: RaceStart): void { this.out({ t: 'race', ...start }); }

  /** Dojel jsem společný závod */
  result(time: number, cp: number, cpTotal: number): void { this.out({ t: 'result', time, cp, cpTotal }); }

  /** Čas místnosti teď (odpočet závodu) */
  get roomNow(): number { return this.clock.toRoom(this.now()); }

  /** Úprava, kterou hra právě vykopala; false = log místnosti je plný (nekopej) */
  edit(op: EditOp): boolean {
    if (this.full) return false;
    const cid = this.nextCid++;
    this.unacked.set(cid, op);
    this.outbox.push({ cid, op });
    this.stats.edits++;
    return true;
  }

  /** Log místnosti je plný: terén „ztvrdl“ */
  get full(): boolean { return Math.max(this.seq, this.editsTotal) + this.unacked.size >= NET.EDIT_CAP; }

  /** Nepotvrzené vlastní úpravy (po výpadku se pošlou znovu) */
  get pending(): number { return this.unacked.size; }

  /** Stav spojení předaný novému klientovi po výpadku (log, nepotvrzené úpravy) */
  adopt(prev: RoomClient): void {
    this.epoch = prev.epoch; this.seq = prev.seq; this.editsTotal = prev.editsTotal;
    this.nextCid = prev.nextCid; this.unacked = prev.unacked; this.pub = prev.pub;
    this.incoming.push(...prev.incoming);
  }

  private takeEdits(): OutEdit[] { return this.outbox.splice(0, 32); }

  private edits(data: ArrayBuffer): void {
    const e = decodeEdits(data);
    if (!e) return;
    e.list.forEach((x, i) => {
      const seq = e.first + i;
      if (seq <= this.seq) return; // už máme (dohánění se překrylo)
      this.seq = seq;
      this.editsTotal = Math.max(this.editsTotal, seq);
      // vlastní: už vykopané, jen potvrzení (cizí nebo starší vlastní se
      // vykope — dvakrát vykopaná díra je pořád stejná díra)
      if (x.author === this.id && this.unacked.delete(x.cid)) return;
      this.incoming.push(x.op);
    });
  }

  private send(buf: ArrayBuffer): void {
    this.tr.send(buf);
    this.stats.sentBytes += buf.byteLength;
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
