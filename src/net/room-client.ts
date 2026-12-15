// Klient místnosti bez sítě: přihlášení, ping, posílání vlastního stavu
// a stopy ostatních hráčů. Hra (src/game/net/) mu dává transport a čas.
// Sám od sebe nic neposílá, když je v místnosti sám (místnost pak spí);
// výjimkou jsou úpravy světa, ty musí do logu i tak, a jednou za HERE_MS
// zpráva „here“, že se hráč hýbe (jinak by ho místnost vyřadila jako
// nečinného). Stojící loď posílá stav jen jednou za KEEPALIVE_MS.
// Úpravy: hra je vykope hned a předá sem (edit); jedou se stavem, potvrdí je
// ozvěna z místnosti. Nepotvrzené se po výpadku pošlou znovu (dvojí vykopání
// nevadí). Cizí úpravy čekají v `incoming`, než je hra vykope.
import { Clock } from './clock';
import { decodeEdits, decodeMobs, decodeSnap, encodeEdit, encodeState, MSG_EDITS, MSG_MOBS, newNetState, type NetState, type OutEdit } from './codec';
import { isOrdered, type EditOp } from './edits';
import type { MobSample } from '../sim/creatures';
import { MobTrack, Track } from './interp';
import { NET, PROTO, type ClientMsg, type FightInfo, type FighterInfo, type BestRoles, type DefenseInfo, type FlagEvent, type FlagGame, type RaceStart, type ServerMsg } from './protocol';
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
  | { type: 'error'; code: string; proto?: number }
  /** rychlý povel a značka od jiného hráče */
  | { type: 'say'; id: number; k: number }
  | { type: 'mark'; id: number; x: number; y: number; z: number }
  /** Přestřelka: celý stav (null = žádná), životy, sestřel, konec */
  | { type: 'fight'; fight: FightInfo | null; ev?: FlagEvent }
  | { type: 'hp'; id: number; hp: number; by: number }
  | { type: 'kill'; id: number; by: number; back: number; score: [number, number] }
  | { type: 'end'; score: [number, number]; players: FighterInfo[]; game?: FlagGame; win?: 0 | 1 | 2; best?: BestRoles; def?: DefenseInfo }
  /** Obrana ostrova: životy monstra po zásahu (0 = sestřel), trup jádra */
  | { type: 'mhp'; id: number; hp: number; by: number }
  | { type: 'core'; hp: number }
  /** odveta: hlasů / potřeba */
  | { type: 'vote'; n: number; need: number };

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
  /** poslední odeslaný stav, pohyb a „here“; tiky 10 Hz (rytmus monster) */
  private lastState = -Infinity;
  private movedAt = -Infinity;
  private lastHere = -Infinity;
  private lastSay = -Infinity;
  private ticks = 0;
  private sent: NetState | null = null;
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
  /** místnost zveřejněná přes !join (openRoom) */
  private toViewers = false;
  /** identita z POST /hello (výsledky v D1); null = hraje bez zápisu */
  ident: { pid: string; tok: string } | null = null;
  /**
   * Obrana ostrova: místnost počítá monstra (posílá je i správci) a potřebuje
   * stav lodi i od hráče, který je v místnosti sám (útok monster, kontrola zásahů)
   */
  roomMobs = false;

  constructor(private tr: Transport, private name: string, private now: () => number, private seed = 0) {}

  get joined(): boolean { return this.id !== 0; }

  /** Transport je otevřený */
  opened(): void {
    this.id = 0;
    this.peers.clear();
    this.mobs.clear();
    this.outbox = [...this.unacked].map(([cid, op]) => ({ cid, op }));
    this.sent = null;
    this.lastHere = -Infinity;
    this.out({ t: 'hello', proto: PROTO, name: this.name, seed: this.seed, epoch: this.epoch, since: this.seq, ...(this.pub ? { pub: true } : {}), ...(this.ident ? { pid: this.ident.pid, tok: this.ident.tok } : {}) });
    this.ping();
  }

  receive(data: string | ArrayBuffer): void {
    this.stats.recvBytes += typeof data === 'string' ? data.length : data.byteLength;
    if (typeof data !== 'string') {
      const type = data.byteLength ? new DataView(data).getUint8(0) : 0;
      if (type === MSG_EDITS) { this.edits(data); return; }
      if (type === MSG_MOBS) {
        const m = decodeMobs(data);
        if (m && (!this.manager || this.roomMobs)) this.mobs.push(m.t, m.mobs);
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
        if (this.toViewers) this.out({ t: 'open' });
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
      case 'error': this.events.push({ type: 'error', code: m.code, ...(typeof m.proto === 'number' ? { proto: m.proto } : {}) }); break;
      case 'say': this.events.push({ type: 'say', id: m.id, k: m.k }); break;
      case 'mark': this.events.push({ type: 'mark', id: m.id, x: m.x, y: m.y, z: m.z }); break;
      case 'fight': this.events.push({ type: 'fight', fight: m.fight, ev: m.ev }); break;
      case 'hp': this.events.push({ type: 'hp', id: m.id, hp: m.hp, by: m.by }); break;
      case 'kill': this.events.push({ type: 'kill', id: m.id, by: m.by, back: m.back, score: m.score }); break;
      case 'end': this.events.push({ type: 'end', score: m.score, players: m.players, game: m.game, win: m.win, best: m.best, def: m.def }); break;
      case 'mhp': this.events.push({ type: 'mhp', id: m.id, hp: m.hp, by: m.by }); break;
      case 'core': this.events.push({ type: 'core', hp: m.hp }); break;
      case 'vote': this.events.push({ type: 'vote', n: m.n, need: m.need }); break;
    }
  }

  /** Jednou za snímek: vlastní stav (když je komu), úpravy, ping; správce přibalí monstra */
  update(state: NetState | null, mobs: readonly MobSample[] | null = null): void {
    const now = this.now();
    // prvních 5 pingů rychle (rychlá synchronizace hodin), pak každé 2 s
    if (now - this.lastPing >= (this.pings < 5 ? 300 : NET.PING_MS)) this.ping();
    if (!this.joined) return;
    if (this.clock.synced && state && now - this.lastSend >= NET.SEND_MS) {
      // pevný rytmus 10 Hz nezávisle na snímcích obrazovky; po pauze znovu od teď
      this.lastSend = now - this.lastSend > 2 * NET.SEND_MS ? now : this.lastSend + NET.SEND_MS;
      const tick = this.ticks++;
      if (this.moved(state)) this.movedAt = now;
      if (this.peers.size > 0 || this.roomMobs) {
        const withMobs = mobs?.length && this.manager && !this.roomMobs && tick % NET.MOBS_EVERY === 0 ? mobs : null;
        // stojící loď bez monster a úprav: stav jen jako udržovací zpráva
        if (this.movedAt === now || withMobs || this.outbox.length || now - this.lastState >= NET.KEEPALIVE_MS) {
          this.lastState = now;
          this.stats.states++;
          // vždy nový buffer: transport ho smí odeslat později (nesdílet)
          this.send(encodeState(state, this.clock.toRoom(now), this.takeEdits(), withMobs));
          return;
        }
      } else if (this.movedAt > this.lastHere && now - this.lastHere >= NET.HERE_MS) {
        this.lastHere = now;
        this.out({ t: 'here' });
      }
    }
    if (this.outbox.length && now - this.lastEdit >= NET.SEND_MS) {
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

  /** Liší se stav od posledního zapamatovaného (pohyb nad 1 cm, otočení, režim, život)? */
  private moved(s: NetState): boolean {
    const o = this.sent;
    if (o && Math.abs(o.pos.x - s.pos.x) < 0.01 && Math.abs(o.pos.y - s.pos.y) < 0.01 && Math.abs(o.pos.z - s.pos.z) < 0.01
      && Math.abs(o.att.x - s.att.x) < 1e-4 && Math.abs(o.att.y - s.att.y) < 1e-4 && Math.abs(o.att.z - s.att.z) < 1e-4
      && Math.abs(o.att.w - s.att.w) < 1e-4 && o.mode === s.mode && o.flags === s.flags && o.hp === s.hp) return false;
    const c = this.sent ??= newNetState();
    c.pos.x = s.pos.x; c.pos.y = s.pos.y; c.pos.z = s.pos.z;
    c.att.x = s.att.x; c.att.y = s.att.y; c.att.z = s.att.z; c.att.w = s.att.w;
    c.mode = s.mode; c.flags = s.flags; c.hp = s.hp;
    return true;
  }

  /** Rychlý povel / značka ostatním; false = moc brzy po předchozím (místnost by ho zahodila) */
  say(k: number): boolean { return this.signal({ t: 'say', k }); }
  mark(x: number, y: number, z: number): boolean { return this.signal({ t: 'mark', x, y, z }); }

  private signal(m: ClientMsg): boolean {
    const now = this.now();
    if (!this.joined || now - this.lastSay < NET.SAY_GAP_MS) return false;
    this.lastSay = now;
    this.out(m);
    return true;
  }

  /** Přestřelka: založ zápas; zásah cizí lodi (místnost ho ověří); vlastní poškození */
  fight(bots = false): void { if (this.joined) this.out({ t: 'fight', bots }); }
  siege(bots = false): void { if (this.joined) this.out({ t: 'siege', bots }); }
  ctf(bots = false): void { if (this.joined) this.out({ t: 'ctf', bots }); }
  /** po konci zápasu: hlas pro odvetu */
  rematch(): void { if (this.joined) this.out({ t: 'rematch' }); }
  /** zveřejni místnost v lobby (po novém připojení znovu, hned po welcome) */
  openRoom(): void { this.pub = true; this.toViewers = true; if (this.joined) this.out({ t: 'open' }); }
  /** radarová věž (pata) a zásah cizí věže */
  tower(x: number, y: number, z: number): void { if (this.joined) this.out({ t: 'tower', x, y, z }); }
  towerHit(team: number, drill: boolean): void { if (this.joined) this.out({ t: 'thit', team, w: drill ? 1 : 0 }); }
  /** nosič vlajku odhodí (přihrávka) */
  drop(): void { if (this.joined) this.out({ t: 'drop' }); }
  hit(id: number, drill: boolean): void { if (this.joined) this.out({ t: 'hit', id, w: drill ? 1 : 0 }); }
  /** Obrana ostrova: založ zápas; zásah monstra (místnost ho ověří) */
  defense(bots = false): void { if (this.joined) this.out({ t: 'defense', bots }); }
  mobHit(id: number, drill: boolean): void { if (this.joined) this.out({ t: 'mhit', id, w: drill ? 1 : 0 }); }
  hurt(d: number): void { if (this.joined) this.out({ t: 'hurt', d: Math.round(d) }); }
  /** vrací false, když nejde poslat (nepřipojeno) — pošle se znovu */
  role(m: number): boolean { if (!this.joined) return false; this.out({ t: 'role', m }); return true; }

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
    this.nextCid = prev.nextCid; this.unacked = prev.unacked; this.pub = prev.pub; this.toViewers = prev.toViewers;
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
      // vykope — dvakrát vykopaná díra je pořád stejná díra). Operace
      // pancíře autor nepoužil, čekal na pořadí v logu.
      if (x.author === this.id && this.unacked.delete(x.cid) && !isOrdered(x.op.kind)) return;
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
