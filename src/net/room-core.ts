// Místnost bez sítě: přijímá zprávy od spojení, ohlídá stav každého hráče
// (žetony, čas) a hned ho přepošle ostatním jako snímek s jedním hráčem.
// Úpravy světa očísluje do logu, pošle všem (autorovi jako potvrzení)
// a pozdnímu příchozímu přehraje log. Worker (server/) ji jen obaluje
// WebSockety a úložištěm; testy ji pouští přes falešný transport.
// Monstra řídí správce (nejdéle připojený = nejnižší id); jeho tvory
// přepošle ostatním, od jiných je zahodí. Společný závod: místnost určí čas
// startu a pošle ho všem.
// Přestřelka (M4): místnost drží životy, týmy a skóre. Zásah hlásí střelec
// (vidí cíl tam, kde ho kreslí) a místnost ho ověří: zápas běží, oba žijí,
// jiný tým, cíl není chráněný po spawnu ani ve výkrutu, vzdálenost podle
// posledních stavů a kadence. Sestřelený se vrátí v nejbližší vlně.
// Stav zápasu žije jen v paměti (hibernace ho zahodí; při hře se nespí).
// Boti (M7): doplní týmy zápasu (room-bots.ts); jsou v `players` jako hráči bez
// spojení (id od BOTS.ID0), krok dělá tick() (Worker po BOTS.TICK_MS). Odveta:
// po konci zápasu hlasy hráčů, většina → stejný mód a týmy.
// Obrana ostrova (M7, část 2): všichni v týmu 1 brání jádro proti vlnám monster
// (room-mobs.ts); monstra počítá místnost v tick() a posílá je jako MSG_MOBS,
// zásahy monster ověří stejně jako zásahy lodí (mobHit).
import {
  bodyPos, decodeClient, decodeState, encodeEdits, encodeMobList, encodeState, FLAG_DEAD, FLAG_DRILL, FLAG_FIRE, FLAG_IFRAME, encodeMobs, hullOf, MODES, encodeSnap, logEntry, MSG_EDIT, MSG_STATE, newNetState, stateBody,
  type InEdit, type SnapEntry,
} from './codec';
import {
  cleanName, NET, PROTO, PTS, type BestRoles, type DefenseInfo, type TowerInfo, type ClientMsg, type FightInfo, type FighterInfo, type FlagEvent, type FlagGame, type FlagInfo, type MatchMode, type ServerMsg,
} from './protocol';
import { pickArena, type Arena } from '../sim/arena';
import { qlookRotation } from '../sim/math';
import { BUILD, buildRule } from '../sim/build';
import { plateCells, sphereCells } from '../voxel/armor';
import { BOTS, BotTerrain, cellKey, lineup, RoomBot, type BotShip, type BotWorld } from './room-bots';
import { DEF, MOB_KINDS, Swarm, waveList, type MobKindName, type MobShip } from './room-mobs';
import { decayOp, EDIT_Q, isOrdered, OP_DEGRADE, OP_PLATE, OP_REPAIR, opSize, readOp, writeOp, type EditOp } from './edits';

/** role (index do MODES): stavitel staví a opravuje, ženista vrtá pancíř */
const ROLE_SUB = 0, ROLE_SPACE = 2;

/** Buňka pancíře v místnosti: úroveň, tým a hráč, který ji postavil */
interface ArmorCell { l: number; team: 1 | 2; by: number }

interface Fighter extends FighterInfo {
  /** do kdy je chráněný po spawnu; žetony zásahů; kdo ho kdy naposled zasáhl (asistence) */
  protect: number; htokens: number; hrefill: number; dmg: Map<number, number>;
  /** zásobník plátů (spojitě doplňovaný od magAt); pohlcené zásahy a body za ně; obnovené úrovně; rozbité buňky soupeře */
  mag: number; magAt: number; absorbed: number; armorPts: number; repaired: number; broken: number;
  /** léčení (stavitel): kdy naposled, kolik trupu spoluhráčům celkem */
  healAt: number; healed: number;
}

/**
 * Vlajka v místnosti: kdo ji odhodil, nesebere ji do nopickUntil; kdo ji nesl
 * od posledního návratu domů (asistence, sebrání jen jednou); poslední přihrávka
 */
interface Flag extends FlagInfo { nopick: number; nopickUntil: number; carriers: Set<number>; passBy: number; passAt: number }

/**
 * Zápas o vlajku v místnosti; hold = kdy se příště počítá výdrž obránců;
 * plates = postavené pláty týmů v kole; decay = příští rozpad pancíře v prodloužení;
 * breached = pevnost týmu 1 / 2 už v tomto kole prorazil soupeř (body jen za první průraz)
 */
interface Game extends Omit<FlagGame, 'flags' | 'towers'> {
  flags: Flag[]; hold: number; plates: [number, number]; decay: number; towers: [TowerInfo | null, TowerInfo | null]; breached: [boolean, boolean];
}

/**
 * armor = pancíř postavený v zápase (cellKey → buňka); místnost ho počítá stejně jako klienti.
 * bots = týmy doplňují boti (do BOTS.TEAM lodí); mode = jak zápas začal (odveta)
 */
interface Fight { at: number; end: number; score: [number, number]; f: Map<number, Fighter>; game?: Game; def?: Defense; started: number; armor: Map<number, ArmorCell>; bots: boolean; mode: MatchMode | null }

/**
 * Obrana ostrova v místnosti: jádro a jeho trup, vlna (0 = před první), kdy začne
 * další (0 = vlna běží), kdo se ještě narodí a kdy další, monstra, kdy a s jakým
 * trupem šlo jádro naposled klientům
 */
interface Defense {
  arena: Arena; core: { x: number; y: number; z: number }; hp: number; wave: number; next: number;
  queue: MobKindName[]; spawnAt: number; swarm: Swarm; coreAt: number; coreHp: number; ticks: number;
}

/** Výsledek zápasu pro D1 (zapisuje lobby; identitu ověří podle tokenu) */
export interface MatchResult {
  mode: 'fight' | MatchMode; seed: number; started: number; duration: number; score: [number, number]; players: number;
  rows: { pid: string; tok: string; nick: string; team: 1 | 2; role: number; pts: number; caps: number; kills: number }[];
}

type P3 = { x: number; y: number; z: number };
const dist3 = (a: P3, b: P3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** vzdálenost bodu c od úsečky a–b (průlet kolem vlajky mezi dvěma stavy) */
function segDist(a: P3, b: P3, c: P3): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, l2 = dx * dx + dy * dy + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy + (c.z - a.z) * dz) / l2)) : 0;
  return Math.hypot(a.x + dx * t - c.x, a.y + dy * t - c.y, a.z + dz * t - c.z);
}

export interface RoomIO {
  send(id: number, data: string | ArrayBuffer): void;
  close(id: number, code: number, reason: string): void;
  /** konec zápasu (Worker ho předá lobby k zápisu do D1) */
  result?(r: MatchResult): void;
  /** divák bez spojení (headless simulace botů): stav zápasu a konec */
  spectate?(m: ServerMsg): void;
}

interface Player {
  id: number; name: string; hello: boolean;
  /** bot místnosti (null = hráč se spojením) */
  bot: RoomBot | null;
  body: Uint8Array | null;
  /** čas posledního stavu (hodiny místnosti, od odesílatele, ohlídaný) */
  t: number;
  /** žetony pro stavy (STATE_BURST, doplňuje se po STATE_REFILL_MS) */
  tokens: number; refill: number;
  /** žetony pro úpravy světa (EDIT_BURST, doplňuje se po EDIT_REFILL_MS) */
  etokens: number; erefill: number;
  /** poslední pohyb (změněný stav nebo „here“) a poslední povel/značka */
  active: number; said: number;
  /** zvolená role (index do MODES); trup podle ní dostane při návratu do hry */
  role: number;
  /** identita z POST /hello (ověří ji lobby při zápisu výsledku) */
  pid: string; tok: string;
}

/** Trvalé úložiště místnosti (Durable Object: SQLite); bez něj jen v paměti */
export interface RoomStore {
  load(): { seed: number; epoch: number; log: Uint8Array[] } | null;
  /** nový svět: zahodí log */
  reset(seed: number, epoch: number): void;
  append(entries: readonly Uint8Array[]): void;
}

/** Co si spojení pamatuje přes hibernaci objektu (serializeAttachment) */
export interface PlayerAttachment { id: number; name: string; hello: boolean; seed: number; pub?: boolean; pid?: string; tok?: string }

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
  private fight: Fight | null = null;
  private lastFight = -Infinity;
  /** odveta: poslední zápas (mód, boti, týmy hráčů) a kdo pro ni hlasoval */
  private last: { mode: MatchMode | null; bots: boolean; teams: Map<number, 1 | 2> } | null = null;
  private votes = new Set<number>();
  /** boti: terén (podle seedu), poslední krok, pořadí jejich úprav */
  private terrain: BotTerrain | null = null;
  private lastTick = 0;
  private botCid = 0;
  private pa = { x: 0, y: 0, z: 0 };
  private pb = { x: 0, y: 0, z: 0 };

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
      this.players.set(a.id, Object.assign(this.blank(a.id, a.name, a.hello), { pid: a.pid ?? '', tok: a.tok ?? '' }));
      this.nextId = Math.max(this.nextId, a.id + 1);
      if (a.hello) this.seed = a.seed;
      if (a.pub) this.pub = true;
    }
  }

  private blank(id: number, name: string, hello: boolean): Player {
    const now = this.now();
    return { id, name, hello, bot: null, body: null, t: -Infinity, tokens: NET.STATE_BURST, refill: now, etokens: NET.EDIT_BURST, erefill: now, active: now, said: -Infinity, role: 1, pid: '', tok: '' };
  }

  attachment(id: number): PlayerAttachment | null {
    const p = this.players.get(id);
    return p ? { id: p.id, name: p.name, hello: p.hello, seed: this.seed ?? 0, pub: this.pub, pid: p.pid || undefined, tok: p.tok || undefined } : null;
  }

  /** Počet přihlášených hráčů */
  get count(): number { let n = 0; for (const p of this.players.values()) if (p.hello && !p.bot) n++; return n; }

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
    for (const p of this.players.values()) if (p.hello && !p.bot && (m === 0 || p.id < m)) m = p.id;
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
    const had = p.body !== null;
    if (had) bodyPos(p.body!, this.pa);
    p.body = body;
    p.t = t;
    this.relay(p);
    if (had && this.fight?.game) this.flagStep(p);
    if (this.fight?.game || this.fight?.def) this.heal(p);
    // Obrana ostrova: monstra počítá místnost, tvory správce nepřeposílá
    if (mobs && p.id === this.manager && !this.fight?.def) {
      const buf = encodeMobs(t, mobs);
      for (const o of this.players.values()) if (o.hello && o.id !== p.id) this.tx(o.id, buf);
    }
  }

  /**
   * Vyřadí nečinné: kdo se IDLE_KICK_MS nepohnul (stojí, nebo má hru na pozadí
   * a neposílá nic). Volá se s každou zprávou a z alarmu objektu.
   */
  sweep(): void {
    const now = this.now();
    const g = this.fight?.game;
    if (g) {
      for (const fl of g.flags) if (fl.s === 2 && now >= fl.until) { this.flagHome(fl, g); this.sendFight({ k: 'return', id: 0, f: fl.team }); }
      if (now >= g.hold) this.holdPoints(this.fight!, g, now);
      // prodloužení: stavět nejde a pancíř se rozpadá
      if (g.ot && now >= g.decay) { g.decay += BUILD.DECAY_MS; this.decayArmor(1); }
      if (this.fight?.game === g && now >= g.rend) this.endRound(this.fight!, { k: 'round', id: 0 });
    }
    const f = this.fight;
    if (f && now >= f.end) this.finishFight(f);
    for (const p of [...this.players.values()]) {
      if (!p.hello || p.bot || now - p.active <= NET.IDLE_KICK_MS) continue;
      this.send(p.id, { t: 'error', code: 'idle' });
      this.close(p.id);
      this.io.close(p.id, 4001, 'idle');
    }
  }

  close(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.flagDrop(id, false);
    this.players.delete(id);
    this.fight?.f.delete(id);
    if (p.hello) this.broadcast({ t: 'leave', id }, id);
    if (p.bot) return;
    this.votes.delete(id);
    this.save(true);
    const f = this.fight;
    if ((f?.bots || f?.def) && p.hello) {
      // poslední hráč odešel: boti ani monstra sami nehrají (zápas zmizí bez výsledku); jinak místo po hráči doplní bot
      if (!this.count) { this.fight = null; this.lastFight = this.now(); this.removeBots(); }
      else if (f.bots) { this.fillBots(f); this.sendFight(); }
    }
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
      const op = e.op[0] >= OP_PLATE ? readOp(new DataView(e.op.buffer, e.op.byteOffset, e.op.byteLength), 0) : null;
      if (op && isOrdered(op.kind) && !this.armorEdit(p, op)) continue;
      const entry = logEntry(p.id, e.cid, e.op);
      this.log.push(entry);
      accepted.push(entry);
    }
    if (!accepted.length) return;
    const buf = encodeEdits(first, accepted);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, buf);
  }

  /** Úprava od místnosti (rozpad pancíře): autor 0, mimo žetony */
  private roomEdit(op: EditOp): void {
    if (this.log.length >= NET.EDIT_CAP) return;
    const bytes = new Uint8Array(opSize(op));
    writeOp(new DataView(bytes.buffer), 0, op);
    const entry = logEntry(0, 0, bytes);
    this.log.push(entry);
    const buf = encodeEdits(this.log.length, [entry]);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, buf);
  }

  /** Všechen pancíř o `levels` úrovní slabší (u klientů i v mapě zápasu) */
  private decayArmor(levels: number): void {
    const f = this.fight;
    if (f) for (const [k, c] of f.armor) { c.l -= levels; if (c.l <= 0) f.armor.delete(k); }
    this.roomEdit(decayOp(levels));
  }

  /**
   * Operace pancíře od hráče. Plát a oprava: stavitel v zápase o vlajku,
   * mimo prodloužení, zásobník, strop týmu a pravidla místa. Vrták: v zápase
   * jen ženista; body za rozbitý pancíř soupeře a majiteli za pohlcený zásah.
   * Mimo zápas o vlajku smí jen vrták (bez bodů). false = do logu nejde.
   */
  private armorEdit(p: Player, op: EditOp): boolean {
    const f = this.fight, g = f?.game, now = this.now();
    if (op.kind !== OP_PLATE && op.kind !== OP_REPAIR && op.kind !== OP_DEGRADE) return false; // rozpad posílá jen místnost
    if (!f || !g) return op.kind === OP_DEGRADE;
    const x = this.live(p.id);
    if (!x || !p.body) return false;
    const px = op.pts[0] / EDIT_Q, py = op.pts[1] / EDIT_Q, pz = op.pts[2] / EDIT_Q;
    bodyPos(p.body, this.pa);
    const reach = Math.hypot(px - this.pa.x, py - this.pa.y, pz - this.pa.z);
    if (op.kind === OP_DEGRADE) {
      if (x.role !== ROLE_SPACE || reach > NET.HIT_RANGE) return false;
      const cells: [number, ArmorCell][] = [];
      sphereCells(px, py, pz, op.r / EDIT_Q, (cx, cy, cz) => { const k = cellKey(cx, cy, cz), c = f.armor.get(k); if (c) cells.push([k, c]); });
      // vlastní pancíř se nerozbíjí (zazdění, sabotáž)
      if (cells.length && cells.every(([, c]) => c.team === x.team)) return false;
      const owners = new Set<number>();
      let breach: 1 | 2 | 0 = 0;
      for (const [k, c] of cells) {
        if (c.team !== x.team) owners.add(c.by);
        if (--c.l > 0) continue;
        f.armor.delete(k);
        if (c.team === x.team) continue;
        if (++x.broken % 9 === 0) x.pts += PTS.PLATE_KILL;
        if (!g.breached[c.team - 1]) breach = c.team;
      }
      // první otvor do pevnosti soupeře v kole (aréna nemá komnatu s vlajkou; plán §8)
      if (breach) {
        g.breached[breach - 1] = true;
        x.pts += PTS.BREACH;
        this.sendFight({ k: 'breach', id: p.id, f: breach });
      }
      for (const id of owners) {
        const o = f.f.get(id);
        if (!o || ++o.absorbed % PTS.ARMOR_HITS || o.armorPts >= PTS.ARMOR_CAP) continue;
        o.pts += PTS.ARMOR; o.armorPts += PTS.ARMOR;
      }
      return true;
    }
    // stavěč: zásah do 20 m (dosah + pohyb mezi stavy)
    if (x.role !== ROLE_SUB || g.ot || now >= g.rend || reach > BUILD.REACH + 6) return false;
    x.mag = Math.min(BUILD.MAG, x.mag + (now - x.magAt) / BUILD.REFILL_MS);
    x.magAt = now;
    if (op.kind === OP_PLATE) {
      const i = x.team - 1;
      if (x.mag < 1 || g.plates[i] >= BUILD.TEAM_CAP || buildRule(g.arena, x.team, px, py, pz)) return false;
      const c = plateCells(Math.round(px), Math.round(py), Math.round(pz), op.r - 1);
      for (let j = 0; j < c.length; j += 3) f.armor.set(cellKey(c[j], c[j + 1], c[j + 2]), { l: 3, team: x.team, by: x.id });
      x.mag -= 1;
      g.plates[i]++;
      return true;
    }
    if (x.mag < BUILD.REPAIR_COST) return false;
    let gain = 0;
    sphereCells(px, py, pz, op.r / EDIT_Q, (cx, cy, cz) => {
      const c = f.armor.get(cellKey(cx, cy, cz));
      if (c && c.l < 3) { gain += 3 - c.l; c.l = 3; }
    });
    if (!gain) return false;
    x.mag -= BUILD.REPAIR_COST;
    x.pts += PTS.REPAIR * (Math.floor((x.repaired + gain) / 9) - Math.floor(x.repaired / 9));
    x.repaired += gain;
    return true;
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
      this.tx(id, encodeEdits(i + 1, this.log.slice(i, i + NET.EDIT_REPLAY)));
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
    if (m?.t === 'fight' && p.hello) { this.startFight(null, m.bots === true); return; }
    if (m?.t === 'siege' && p.hello) { this.startFight('siege', m.bots === true); return; }
    if (m?.t === 'ctf' && p.hello) { this.startFight('ctf', m.bots === true); return; }
    if (m?.t === 'defense' && p.hello) { this.startFight('defense', m.bots === true); return; }
    if (m?.t === 'mhit' && p.hello) { this.mobHit(p, m.id, m.w); return; }
    if (m?.t === 'rematch' && p.hello) { this.vote(p); return; }
    if (m?.t === 'drop' && p.hello) { if (this.live(p.id)) this.flagDrop(p.id, true); return; }
    if (m?.t === 'hit' && p.hello) { this.hit(p, m.id, m.w); return; }
    if (m?.t === 'tower' && p.hello) { this.tower(p, m.x, m.y, m.z); return; }
    if (m?.t === 'thit' && p.hello) { this.towerHit(p, m.team, m.w); return; }
    if (m?.t === 'hurt' && p.hello) { this.hurt(p, m.d); return; }
    if (m?.t === 'open' && p.hello) { this.pub = true; return; }
    if (m?.t === 'role' && p.hello) { if (Number.isInteger(m.m) && m.m >= 0 && m.m < MODES.length) p.role = m.m; return; }
    if (m?.t !== 'hello' || p.hello) return;
    if (m.proto !== PROTO) { this.reject(p.id, 'proto'); return; }
    if (this.count >= NET.MAX_PLAYERS) { this.reject(p.id, 'full'); return; }
    p.name = cleanName(m.name);
    p.hello = true;
    if (typeof m.pid === 'string' && typeof m.tok === 'string' && m.pid.length <= 64 && m.tok.length <= 128) { p.pid = m.pid; p.tok = m.tok; }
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
    if (this.fight) {
      // příchozí do menšího týmu (nebo místo bota), hned do hry (s ochranou po spawnu)
      const f = this.fight;
      let team = this.smaller(f);
      const b = this.botToReplace(f);
      if (b) { team = b.team; this.removeBot(b.id); }
      this.enlist(f, p.id, team, Math.max(this.now(), this.backOf(f, team)));
      this.sendFight();
    }
  }

  /**
   * Přestřelka / Obléhání / CTF: začne za FIGHT_DELAY, týmy střídavě podle pořadí
   * příchodu (odveta: týmy z minula, noví do menšího); bots = prázdná místa doplní boti.
   * Veřejné kvůli headless simulaci (scripts/bot-siege.ts); hráči začínají zprávou.
   */
  startFight(mode: MatchMode | null, bots = false, teams?: ReadonlyMap<number, 1 | 2>): void {
    const now = this.now();
    if (this.fight || (!teams && now - this.lastFight < NET.FIGHT_COOLDOWN)) return;
    this.votes.clear();
    const at = now + NET.FIGHT_DELAY;
    // Obléhání a CTF: horní mez konce (s prodloužením); skončí v finishFight
    const len = mode === 'siege' ? 2 * (NET.SIEGE_PREP_MS + NET.SIEGE_ROUND_MS) + NET.SIEGE_SWAP_MS
      : mode === 'ctf' ? NET.CTF_MS + NET.OT_MS : mode === 'defense' ? DEF.MAX_MS : NET.FIGHT_MS;
    const f: Fight = { at, end: at + len, score: [0, 0], f: new Map(), started: now, armor: new Map(), bots, mode };
    if (mode === 'defense') {
      // jádro na vrcholu ostrova týmu 1; monstra přilétají ze strany ostrova týmu 2
      const arena = pickArena(this.seed ?? 0), core = { ...arena.spot[0] };
      const dir = { x: arena.isl[1].x - arena.isl[0].x, z: arena.isl[1].z - arena.isl[0].z };
      f.def = { arena, core, hp: DEF.CORE_HP, wave: 0, next: at + DEF.PREP_MS, queue: [], spawnAt: 0, swarm: new Swarm(core, dir, this.rand), coreAt: 0, coreHp: DEF.CORE_HP, ticks: 0 };
    }
    let i = 0;
    const humans = [...this.players.values()].filter((q) => q.hello && !q.bot).sort((a, b) => a.id - b.id);
    for (const o of humans) if (teams?.has(o.id)) this.enlist(f, o.id, teams.get(o.id)!, at);
    for (const o of humans) if (!teams?.has(o.id)) this.enlist(f, o.id, teams || f.def ? this.smaller(f) : (i++ % 2 + 1) as 1 | 2, at);
    if (mode && mode !== 'defense') {
      const arena = pickArena(this.seed ?? 0);
      const flag = (team: 1 | 2): Flag => ({ team, s: 0, by: 0, ...arena.spot[team - 1], until: 0, nopick: 0, nopickUntil: 0, carriers: new Set(), passBy: 0, passAt: 0 });
      f.game = {
        mode, arena, round: 0, def: mode === 'siege' ? 1 : 0, start: at, play: at, rend: at + NET.CTF_MS,
        flags: mode === 'siege' ? [flag(1)] : [flag(1), flag(2)],
        caps: [0, 0], best: [-1, -1], near: [-1, -1], ot: false, hold: at + NET.HOLD_MS, plates: [0, 0], decay: 0, towers: [null, null], breached: [false, false],
      };
      if (mode === 'siege') this.newRound(f, 0, at);
    }
    this.fillBots(f);
    this.fight = f;
    // zápas o vlajku začíná bez pancíře (zbytky z minula zmizí)
    if (mode && mode !== 'defense') this.decayArmor(3);
    this.sendFight();
  }

  /** Kolo Obléhání: obránci hned, útočníci po přípravě; vlajka doma, všichni znovu do hry */
  private newRound(f: Fight, round: 0 | 1, start: number): void {
    const g = f.game!;
    g.round = round;
    g.def = round === 0 ? 1 : 2;
    g.start = start;
    g.play = start + NET.SIEGE_PREP_MS;
    g.rend = g.play + NET.SIEGE_ROUND_MS;
    g.hold = g.play + NET.HOLD_MS;
    f.at = start;                       // vlny respawnu se počítají od začátku kola
    g.flags[0].team = g.def;
    this.flagHome(g.flags[0], g);
    g.plates = [0, 0];
    g.breached = [false, false];
    // druhé kolo: strany se mění, pevnost obránců prvního kola zmizí
    if (round === 1) { f.armor.clear(); this.decayArmor(3); g.towers = [null, null]; }
    for (const x of f.f.values()) x.back = x.team === g.def ? g.start : g.play;
  }

  /**
   * Konec kola. Obléhání: po prvním výměna stran, po druhém konec zápasu.
   * CTF: remíza v čase → prodloužení (první bod vyhrává), jinak konec.
   */
  private endRound(f: Fight, ev: FlagEvent): void {
    const g = f.game!;
    if (g.mode === 'siege' && g.round === 0) { this.newRound(f, 1, this.now() + NET.SIEGE_SWAP_MS); this.sendFight(ev); return; }
    if (g.mode === 'ctf' && ev.k === 'round' && !g.ot && g.caps[0] === g.caps[1]) {
      g.ot = true;
      g.rend += NET.OT_MS;
      g.decay = this.now() + BUILD.DECAY_MS;
      this.sendFight({ k: 'ot', id: 0 });
      return;
    }
    this.sendFight(ev);
    this.finishFight(f);
  }

  private finishFight(f: Fight): void {
    this.fight = null;
    const now = this.now();
    this.lastFight = now;
    // odveta: stejný mód, boti a týmy hráčů
    this.last = { mode: f.mode, bots: f.bots, teams: new Map([...f.f.values()].filter((x) => !this.players.get(x.id)?.bot).map((x) => [x.id, x.team])) };
    this.votes.clear();
    const g = f.game, players = this.fighters(f);
    const best: BestRoles = [0, 0, 0];
    for (const r of [0, 1, 2] as const) {
      let top = 0;
      for (const x of f.f.values()) if (x.role === r && x.pts > top) { top = x.pts; best[r] = x.id; }
    }
    const endMsg: ServerMsg = { t: 'end', score: f.score, players, game: g && this.gameInfo(g), win: g && gameWinner(g), best, def: f.def && this.defInfo(f.def) };
    this.io.spectate?.(endMsg);
    const end = JSON.stringify(endMsg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, end);
    this.removeBots();
    if (!this.io.result) return;
    const rows: MatchResult['rows'] = [];
    for (const x of f.f.values()) {
      const p = this.players.get(x.id);
      if (p?.pid && !p.bot) rows.push({ pid: p.pid, tok: p.tok, nick: p.name, team: x.team, role: x.role, pts: x.pts, caps: x.caps, kills: x.kills });
    }
    if (rows.length) this.io.result({
      mode: f.def ? 'defense' : g?.mode ?? 'fight', seed: this.seed ?? 0, started: f.started, duration: Math.round((now - f.started) / 1000),
      score: g ? [...g.caps] : [...f.score], players: [...f.f.keys()].filter((id) => id < BOTS.ID0).length, rows,
    });
  }

  private flagHome(fl: Flag, g: Game): void {
    const sp = g.arena.spot[fl.team - 1];
    Object.assign(fl, { s: 0, by: 0, x: sp.x, y: sp.y, z: sp.z, until: 0, passBy: 0, passAt: 0 });
    fl.carriers.clear();
  }

  /** Vlajky po novém stavu hráče: sebrání, vrácení, donesení (jen během hry kola) */
  private flagStep(p: Player): void {
    const f = this.fight!, g = f.game!, now = this.now();
    if (now < g.play || now >= g.rend) return;
    const x = this.live(p.id);
    if (!x) return;
    bodyPos(p.body!, this.pb);
    const a = this.pa, b = this.pb;
    for (const fl of g.flags) {
      if (fl.s === 1) {
        if (fl.by !== p.id) continue;
        fl.x = b.x; fl.y = b.y; fl.z = b.z;
        const d = dist3(b, g.arena.spot[x.team - 1]), i = x.team - 1;
        if (g.mode === 'siege') g.near[i] = g.near[i] < 0 ? Math.round(d) : Math.min(g.near[i], Math.round(d));
        if (d > NET.FLAG_CAP_R) continue;
        this.capture(f, g, fl, x, now);
        return;
      }
      if (segDist(a, b, fl) > NET.FLAG_TAKE_R) continue;
      if (x.team !== fl.team) {
        if (fl.s === 2 && fl.nopick === p.id && now < fl.nopickUntil) continue;
        // nese už jinou vlajku (CTF): druhou nebere
        if (g.flags.some((o) => o.s === 1 && o.by === p.id)) continue;
        if (!fl.carriers.has(p.id)) { x.pts += PTS.TAKE; fl.carriers.add(p.id); }
        fl.s = 1; fl.by = p.id; fl.until = 0;
        fl.x = b.x; fl.y = b.y; fl.z = b.z;
        this.sendFight({ k: 'take', id: p.id, f: fl.team });
      } else if (fl.s === 2) {
        x.pts += PTS.RETURN;
        this.flagHome(fl, g);
        this.sendFight({ k: 'return', id: p.id, f: fl.team });
      }
    }
  }

  /** Donesení: body nosiči, asistence a přihrávka; Obléhání končí kolo, CTF do CTF_CAPS (v prodloužení hned) */
  private capture(f: Fight, g: Game, fl: Flag, x: Fighter, now: number): void {
    const i = x.team - 1;
    g.caps[i]++;
    x.caps++;
    x.pts += PTS.CAP;
    const at = this.players.get(x.id)?.body;
    if (at) bodyPos(at, this.pb);
    for (const o of f.f.values()) {
      if (o.team !== x.team || o.id === x.id) continue;
      let near = false;
      const ob = this.players.get(o.id)?.body;
      if (at && ob && !o.back) { bodyPos(ob, this.pa); near = dist3(this.pa, this.pb) <= NET.ASSIST_R; }
      if (fl.carriers.has(o.id) || near) o.pts += PTS.ASSIST;
      if (o.id === fl.passBy && now - fl.passAt <= NET.PASS_WINDOW_MS) o.pts += PTS.PASS;
    }
    const t = now - g.play;
    g.best[i] = g.best[i] < 0 ? t : Math.min(g.best[i], t);
    if (g.mode === 'siege') { g.near[i] = 0; this.endRound(f, { k: 'cap', id: x.id, f: fl.team }); return; }
    this.flagHome(fl, g);
    if (g.ot || g.caps[i] >= NET.CTF_CAPS) { this.sendFight({ k: 'cap', id: x.id, f: fl.team }); this.finishFight(f); return; }
    this.sendFight({ k: 'cap', id: x.id, f: fl.team });
  }

  /** Výdrž: vlajka doma a soupeř do HOLD_ENEMY_R → body obráncům do NEAR_FLAG_R */
  private holdPoints(f: Fight, g: Game, now: number): void {
    g.hold += NET.HOLD_MS;
    if (g.hold <= now) g.hold = now + NET.HOLD_MS; // dlouho bez zpráv: nedohánět
    if (now < g.play) return;
    for (const fl of g.flags) {
      if (fl.s !== 0) continue;
      const near = (team: boolean, r: number): Fighter[] => [...f.f.values()].filter((x) => {
        const b = this.players.get(x.id)?.body;
        if (x.back || (x.team === fl.team) !== team || !b) return false;
        bodyPos(b, this.pa);
        return dist3(this.pa, fl) <= r;
      });
      if (!near(false, NET.HOLD_ENEMY_R).length) continue;
      for (const x of near(true, NET.NEAR_FLAG_R)) x.pts += PTS.HOLD;
    }
  }

  /** Nosič vlajku pustí: odhodí ji (přihrávka), byl sestřelen nebo odešel */
  private flagDrop(id: number, pass: boolean): void {
    const g = this.fight?.game;
    const fl = g?.flags.find((o) => o.s === 1 && o.by === id);
    if (!fl) return;
    const now = this.now(), body = this.players.get(id)?.body;
    if (body) { bodyPos(body, this.pb); fl.x = this.pb.x; fl.y = this.pb.y; fl.z = this.pb.z; }
    fl.s = 2; fl.by = 0; fl.until = now + NET.FLAG_RETURN_MS;
    fl.nopick = pass ? id : 0;
    fl.nopickUntil = now + NET.FLAG_PASS_MS;
    if (pass) { fl.passBy = id; fl.passAt = now; }
    this.sendFight({ k: pass ? 'pass' : 'drop', id, f: fl.team });
  }

  private gameInfo(g: Game): FlagGame {
    const { mode, arena, round, def, start, play, rend, flags, caps, best, near, ot } = g;
    return {
      mode, arena, round, def, start, play, rend, caps: [...caps], best: [...best], near: [...near], ot,
      towers: [g.towers[0] && { ...g.towers[0] }, g.towers[1] && { ...g.towers[1] }],
      flags: flags.map(({ team, s, by, x, y, z, until }) => ({ team, s, by, x, y, z, until })),
    };
  }

  private enlist(f: Fight, id: number, team: 1 | 2, back: number): void {
    const role = this.players.get(id)?.role ?? 1;
    f.f.set(id, {
      id, team, kills: 0, deaths: 0, hp: hullOf(role), back, pts: 0, caps: 0, role,
      protect: back + NET.PROTECT_MS, htokens: NET.HIT_BURST, hrefill: this.now(), dmg: new Map(),
      mag: BUILD.MAG, magAt: this.now(), absorbed: 0, armorPts: 0, repaired: 0, broken: 0, healAt: this.now(), healed: 0,
    });
  }

  /** Kdy se tým vrací do hry (Obléhání: obránci od začátku kola, útočníci po přípravě) */
  private backOf(f: Fight, team: 1 | 2): number {
    const g = f.game;
    return g ? (team === g.def ? g.start : g.play) : f.at;
  }

  /** Boti doplní oba týmy do BOTS.TEAM lodí (víc hráčů → víc míst) */
  private fillBots(f: Fight): void {
    if (!f.bots) return;
    // Obrana ostrova: jen tým 1 (coop) do BOTS.TEAM lodí
    const size = Math.max(BOTS.TEAM, Math.ceil(this.count / (f.def ? 1 : 2)));
    for (const team of f.def ? [1] as const : [1, 2] as const) {
      let n = 0;
      for (const x of f.f.values()) if (x.team === team) n++;
      for (; n < size; n++) {
        let id = BOTS.ID0;
        while (this.players.has(id)) id++;
        const name = `Bot ${BOTS.NAMES[(id - BOTS.ID0) % BOTS.NAMES.length]}`;
        const p = this.blank(id, name, true);
        p.bot = new RoomBot(id, name, team, this.rand);
        this.players.set(id, p);
        f.f.set(id, { team } as Fighter);    // místo v týmu kvůli rolím; enlist ho hned přepíše
        this.assignRoles(f);
        this.enlist(f, id, team, this.backOf(f, team));
        this.broadcast({ t: 'join', id, name, bot: true }, id);
      }
    }
  }

  /**
   * Role botů: sestava týmu podle úlohy (lineup) bez rolí, které mají hráči;
   * boti podle id berou zbylá místa. Platí od dalšího návratu do hry (jako u hráčů).
   */
  private assignRoles(f: Fight): void {
    const g = f.game;
    for (const team of [1, 2] as const) {
      const need = lineup(f.def ? 'defense' : g?.mode ?? 'fight', g?.mode === 'siege' && g.def !== team);
      const bots: Player[] = [];
      for (const x of f.f.values()) {
        if (x.team !== team) continue;
        const p = this.players.get(x.id);
        if (!p) continue;
        if (p.bot) { bots.push(p); continue; }
        const i = need.indexOf(x.role);
        if (i >= 0) need.splice(i, 1);
      }
      bots.sort((a, b) => a.id - b.id).forEach((p, i) => { p.role = need[i] ?? 1; });
    }
  }

  /** Pozdní příchozí vezme místo botovi z týmu s víc boty (ne nosiči vlajky, radši sestřelenému) */
  private botToReplace(f: Fight): Fighter | null {
    const bots = [...f.f.values()].filter((x) => this.players.get(x.id)?.bot);
    if (!bots.length) return null;
    const per = (t: number): number => bots.filter((x) => x.team === t).length;
    const team = per(1) === per(2) ? this.smaller(f) : per(1) > per(2) ? 1 : 2;
    const carry = (id: number): boolean => !!f.game?.flags.some((o) => o.s === 1 && o.by === id);
    const list = bots.filter((x) => x.team === team && !carry(x.id)).sort((a, b) => (b.back ? 1 : 0) - (a.back ? 1 : 0) || b.id - a.id);
    return list[0] ?? null;
  }

  private removeBot(id: number): void { if (this.players.get(id)?.bot) this.close(id); }

  private removeBots(): void {
    for (const p of [...this.players.values()]) if (p.bot) this.close(p.id);
  }

  /** Hlas pro odvetu; nadpoloviční většina hráčů → stejný mód a týmy hned (bez čekání na cooldown) */
  private vote(p: Player): void {
    if (this.fight || !this.last) return;
    this.votes.add(p.id);
    const need = Math.floor(this.count / 2) + 1;
    const s = JSON.stringify({ t: 'vote', n: this.votes.size, need } satisfies ServerMsg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, s);
    if (this.votes.size >= need) this.startFight(this.last.mode, this.last.bots, this.last.teams);
  }

  /** Běží boti (Worker kvůli nim tiká, i když hráči nic neposílají) */
  get ticking(): boolean {
    if (this.fight?.def) return true;            // monstra Obrany ostrova
    for (const p of this.players.values()) if (p.bot) return true;
    return false;
  }

  /** Krok místnosti s boty (Worker po BOTS.TICK_MS, headless simulace s falešnými hodinami) */
  tick(): void {
    this.sweep();
    const f = this.fight, now = this.now();
    const dt = Math.min(0.25, Math.max(0, (now - this.lastTick) / 1000));
    this.lastTick = now;
    if (!f || dt <= 0) return;
    if (this.terrain?.seed !== (this.seed ?? 0)) this.terrain = new BotTerrain(this.seed ?? 0);
    if (f.def) { this.defenseStep(f, f.def, now, dt); if (this.fight !== f) return; }
    if (!f.bots) return;
    this.assignRoles(f);
    const w = this.botWorld(f, now);
    const acts = {
      shoot: (by: number, target: number): void => {
        const p = this.players.get(by);
        if (p && target >= DEF.ID0) this.mobHit(p, target - DEF.ID0, 0);
        else if (p) this.hit(p, target, 0);
      },
      drop: (by: number): void => { if (this.live(by)) this.flagDrop(by, true); },
      edit: (by: number, op: EditOp): void => {
        const p = this.players.get(by);
        if (!p) return;
        const bytes = new Uint8Array(opSize(op));
        writeOp(new DataView(bytes.buffer), 0, op);
        this.edit(p, [{ cid: ++this.botCid, op: bytes }]);
      },
    };
    const entries: SnapEntry[] = [];
    const bots = [...this.players.values()].filter((p) => p.bot);
    for (const p of bots) {
      if (this.fight !== f) return;               // donesená vlajka ukončila zápas
      const bot = p.bot!, x = f.f.get(p.id);
      if (!x || !this.players.has(p.id)) continue;
      const alive = !!this.live(p.id);
      if (alive && !bot.alive) {
        const mates = [...f.f.values()].filter((o) => o.team === x.team).map((o) => o.id).sort((a, b) => a - b);
        bot.team = x.team;
        bot.spawn(w, Math.max(0, mates.indexOf(p.id)), this.seed ?? 0);
        p.body = null;
      }
      bot.alive = alive;
      bot.team = x.team;
      bot.role = x.role;
      if (alive) bot.step(w, this.terrain, acts, dt);
      if (this.fight !== f) return;
      const body = this.botBody(bot, x);
      const had = p.body !== null;
      if (had) bodyPos(p.body!, this.pa);
      p.body = body;
      p.t = now;
      p.active = now;
      if (had && alive && f.game) this.flagStep(p);
      if (this.fight !== f) return;
      if (alive && (f.game || f.def)) this.heal(p);
      entries.push({ id: p.id, t: now, body });
    }
    if (!entries.length) return;
    const buf = encodeSnap(now, entries);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, buf);
  }

  /** Co boti vědí o zápase (lodě z posledních stavů) */
  private botWorld(f: Fight, now: number): BotWorld {
    const g = f.game, ships: BotShip[] = [];
    for (const x of f.f.values()) {
      const p = this.players.get(x.id);
      if (!p) continue;
      const alive = !!this.live(x.id);
      if (p.bot) { ships.push({ id: x.id, team: x.team, alive, protect: x.protect, role: x.role, pos: p.bot.pos, vel: p.bot.vel }); continue; }
      if (!p.body) continue;
      const dv = new DataView(p.body.buffer, p.body.byteOffset, p.body.byteLength);
      ships.push({
        id: x.id, team: x.team, alive: alive && !(dv.getUint8(33) & FLAG_DEAD), protect: x.protect, role: x.role,
        pos: { x: dv.getFloat32(0, true), y: dv.getFloat32(4, true), z: dv.getFloat32(8, true) },
        vel: { x: dv.getFloat32(12, true), y: dv.getFloat32(16, true), z: dv.getFloat32(20, true) },
      });
    }
    const d = f.def;
    if (d) {
      // Obrana ostrova: jádro jako vlastní vlajka (kolem ní hlídají), monstra jako soupeři
      for (const m of d.swarm.mobs.values()) ships.push({ id: DEF.ID0 + m.id, team: 2, alive: true, protect: 0, role: 1, pos: m.pos, vel: m.vel });
      return {
        now, mode: 'defense', arena: d.arena, def: 0, start: f.at, play: f.at, rend: f.end, ot: false,
        flags: [{ team: 1, s: 0, by: 0, ...d.core }], ships, armor: f.armor, mag: () => 0,
      };
    }
    return {
      now, mode: g?.mode ?? 'fight', arena: g?.arena ?? null, def: g?.def ?? 0, start: g?.start ?? f.at, play: g?.play ?? f.at, rend: g?.rend ?? f.end, ot: g?.ot ?? false,
      flags: g?.flags ?? [], ships, armor: f.armor,
      mag: (id) => { const x = f.f.get(id); return x ? Math.min(BUILD.MAG, x.mag + (now - x.magAt) / BUILD.REFILL_MS) : 0; },
    };
  }

  private botState = newNetState();
  private botUp = { x: 0, y: 1, z: 0 };

  /** Tělo stavu bota (stejný formát jako od klienta) */
  private botBody(b: RoomBot, x: Fighter): Uint8Array {
    const s = this.botState;
    s.pos.x = b.pos.x; s.pos.y = b.pos.y; s.pos.z = b.pos.z;
    s.vel.x = b.vel.x; s.vel.y = b.vel.y; s.vel.z = b.vel.z;
    qlookRotation(s.att, b.fwd, this.botUp);
    s.mode = x.role;
    s.flags = (b.alive ? 0 : FLAG_DEAD) | (b.fire === 1 ? FLAG_FIRE : b.fire === 2 ? FLAG_DRILL : 0);
    s.hp = x.hp;
    return stateBody(encodeState(s, 0));
  }

  private smaller(f: Fight): 1 | 2 {
    if (f.def) return 1;
    let a = 0, b = 0;
    for (const x of f.f.values()) if (x.team === 1) a++; else b++;
    return a <= b ? 1 : 2;
  }

  private fighters(f: Fight): FighterInfo[] {
    return [...f.f.values()].map(({ id, team, kills, deaths, hp, back, pts, caps, role }) => ({ id, team, kills, deaths, hp, back, pts, caps, role }));
  }

  private sendFight(ev?: FlagEvent): void {
    const f = this.fight;
    const info: FightInfo | null = f ? { at: f.at, end: f.end, score: f.score, players: this.fighters(f), game: f.game && this.gameInfo(f.game), def: f.def && this.defInfo(f.def) } : null;
    const msg: ServerMsg = { t: 'fight', fight: info, ev };
    this.io.spectate?.(msg);
    const s = JSON.stringify(msg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, s);
  }

  /** Sestřelený se vrátil (nastala jeho vlna): plný trup, ochrana */
  private revive(x: Fighter, now: number): void {
    if (x.back && now >= x.back) {
      x.protect = x.back + NET.PROTECT_MS; x.back = 0;
      x.role = this.players.get(x.id)?.role ?? x.role;
      x.hp = hullOf(x.role);
      x.dmg.clear();
    }
  }

  /** Zápas běží a hráč v něm žije */
  private live(id: number): Fighter | null {
    const f = this.fight, now = this.now();
    if (!f || now < f.at || now >= f.end) return null;
    const x = f.f.get(id);
    if (!x) return null;
    this.revive(x, now);
    return x.back ? null : x;
  }

  /** Zásah hlášený střelcem; místnost ho ověří a rozhodne */
  private hit(p: Player, targetId: unknown, w: unknown): void {
    const now = this.now();
    if (typeof targetId !== 'number' || targetId === p.id) return;
    const s = this.live(p.id), t = this.live(targetId), tp = this.players.get(targetId);
    if (!s || !t || !tp || s.team === t.team || now < t.protect) return;
    if (!p.body || !tp.body) return;
    bodyPos(p.body, this.pa);
    if (bodyPos(tp.body, this.pb) & FLAG_IFRAME) return;
    const a = this.pa, b = this.pb;
    if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > NET.HIT_RANGE) return;
    if (!this.hitToken(s, now)) return;
    this.damage(t, w === 1 ? NET.DRILL_DAMAGE : NET.GUN_DAMAGE, s);
  }

  /** Obrana ostrova pro klienty */
  private defInfo(d: Defense): DefenseInfo {
    return { arena: d.arena, core: { ...d.core }, hp: Math.ceil(d.hp), max: DEF.CORE_HP, wave: d.wave, next: d.next, left: d.queue.length + d.swarm.mobs.size };
  }

  /**
   * Krok Obrany ostrova: vlny (první po PREP_MS, další WAVE_GAP po odražení
   * předchozí), rození po SPAWN_EVERY, let a útok monster, trup jádra a snímek
   * monster klientům. Zničené jádro zápas ukončí.
   */
  private defenseStep(f: Fight, d: Defense, now: number, dt: number): void {
    if (now < f.at) return;
    const t = this.terrain!;
    if (d.next && now >= d.next) {
      d.wave++;
      d.next = 0;
      d.queue = waveList(d.wave, f.f.size);
      d.spawnAt = now;
      this.sendFight({ k: 'wave', id: 0 });
    }
    if (!d.next) {
      while (d.queue.length && now >= d.spawnAt && d.swarm.mobs.size < DEF.MAX_ALIVE) {
        d.swarm.spawn(d.queue.shift()!, d.wave, t);
        d.spawnAt += DEF.SPAWN_EVERY;
      }
      if (!d.queue.length && !d.swarm.mobs.size) {
        // vlna odražena: body všem obráncům, pauza před další
        f.score[0] = d.wave;
        for (const x of f.f.values()) x.pts += PTS.WAVE;
        d.next = now + DEF.WAVE_GAP;
        this.sendFight({ k: 'cleared', id: 0 });
      }
    }
    const ships: MobShip[] = [];
    for (const x of f.f.values()) {
      const p = this.players.get(x.id), alive = this.live(x.id);
      if (!p?.body || !alive) continue;
      const pos = { x: 0, y: 0, z: 0 };
      if (bodyPos(p.body, pos) & FLAG_DEAD) continue;
      ships.push({ id: x.id, pos, open: now >= x.protect });
    }
    d.swarm.step(dt, ships, t, {
      bite: (id, dmg) => { const x = this.live(id); if (x && now >= x.protect) this.damage(x, dmg, null); },
      core: (dmg) => { d.hp = Math.max(0, d.hp - dmg); },
    });
    if (this.fight !== f) return;
    if (d.hp <= 0) {
      this.sendFight({ k: 'coreDown', id: 0 });
      this.finishFight(f);
      return;
    }
    const hp = Math.ceil(d.hp);
    if (hp !== d.coreHp && now - d.coreAt >= DEF.CORE_SEND_MS) {
      d.coreHp = hp; d.coreAt = now;
      const s = JSON.stringify({ t: 'core', hp } satisfies ServerMsg);
      for (const o of this.players.values()) if (o.hello) this.tx(o.id, s);
    }
    // snímek monster (i prázdný: klient pozná, že zmizela)
    if (d.ticks++ % DEF.SEND_EVERY === 0) {
      const buf = encodeMobList(now, d.swarm.samples());
      for (const o of this.players.values()) if (o.hello) this.tx(o.id, buf);
    }
  }

  /**
   * Zásah monstra hlášený střelcem (hráč nebo bot): Obrana běží, střelec žije,
   * monstrum existuje, vzdálenost od posledního stavu střelce nejvýš HIT_RANGE,
   * kadence jako u lodí. Sestřel: body podle druhu, asistence, skóre.
   */
  private mobHit(p: Player, id: unknown, w: unknown): void {
    const f = this.fight, d = f?.def, now = this.now();
    if (!f || !d || typeof id !== 'number') return;
    const s = this.live(p.id), m = d.swarm.mobs.get(id);
    if (!s || !m || !p.body) return;
    bodyPos(p.body, this.pa);
    if (dist3(this.pa, m.pos) > NET.HIT_RANGE || !this.hitToken(s, now)) return;
    m.hp = Math.max(0, m.hp - (w === 1 ? NET.DRILL_DAMAGE : NET.GUN_DAMAGE));
    m.dmg.set(s.id, now);
    const msg = JSON.stringify({ t: 'mhp', id, hp: m.hp, by: p.id } satisfies ServerMsg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, msg);
    if (m.hp > 0) return;
    d.swarm.mobs.delete(id);
    s.kills++;
    s.pts += MOB_KINDS[m.kind].pts;
    for (const [aid, at] of m.dmg) {
      const o = f.f.get(aid);
      if (o && aid !== s.id && now - at <= NET.DMG_ASSIST_MS) o.pts += PTS.KILL_ASSIST;
    }
    f.score[1]++;
  }

  /** Kadence zásahů: žeton (HIT_BURST, doplňuje se po HIT_REFILL_MS) */
  private hitToken(s: Fighter, now: number): boolean {
    const add = Math.floor((now - s.hrefill) / NET.HIT_REFILL_MS);
    if (add > 0) { s.htokens = Math.min(NET.HIT_BURST, s.htokens + add); s.hrefill += add * NET.HIT_REFILL_MS; }
    if (s.htokens < 1) return false;
    s.htokens--;
    return true;
  }

  /**
   * Radarová věž: stavitel ve hře, mimo prodloužení, jedna na tým, místo
   * podle pravidel stavby, z dosahu stavěče; stojí TOWER_COST plátů
   */
  private tower(p: Player, x: unknown, y: unknown, z: unknown): void {
    const g = this.fight?.game, now = this.now(), s = this.live(p.id);
    if (!g || !s || !p.body || g.ot || now >= g.rend || s.role !== ROLE_SUB) return;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || ![x, y, z].every(Number.isFinite)) return;
    const i = s.team - 1;
    if (g.towers[i]) return;
    bodyPos(p.body, this.pa);
    if (Math.hypot(x - this.pa.x, y - this.pa.y, z - this.pa.z) > BUILD.REACH + 6 || buildRule(g.arena, s.team, x, y, z)) return;
    s.mag = Math.min(BUILD.MAG, s.mag + (now - s.magAt) / BUILD.REFILL_MS);
    s.magAt = now;
    if (s.mag < BUILD.TOWER_COST) return;
    s.mag -= BUILD.TOWER_COST;
    g.towers[i] = { x: Math.round(x), y: Math.round(y), z: Math.round(z), hp: BUILD.TOWER_HP, by: p.id };
    this.sendFight({ k: 'tower', id: p.id, f: s.team });
  }

  /** Zásah věže soupeře hlášený střelcem (kontrola jako u lodí: dostřel, kadence) */
  private towerHit(p: Player, team: unknown, w: unknown): void {
    const g = this.fight?.game, now = this.now(), s = this.live(p.id);
    if (!g || !s || !p.body || (team !== 1 && team !== 2) || team === s.team) return;
    const tw = g.towers[team - 1];
    if (!tw) return;
    bodyPos(p.body, this.pa);
    if (Math.hypot(tw.x - this.pa.x, tw.y - this.pa.y, tw.z - this.pa.z) > NET.HIT_RANGE || !this.hitToken(s, now)) return;
    tw.hp = Math.max(0, tw.hp - (w === 1 ? NET.DRILL_DAMAGE : NET.GUN_DAMAGE));
    if (tw.hp > 0) { this.sendFight(); return; }
    g.towers[team - 1] = null;
    s.pts += PTS.TOWER_KILL;
    this.sendFight({ k: 'towerDown', id: p.id, f: team });
  }

  /** Stavitel léčí živé spoluhráče do HEAL_R (HEAL_HP za sekundu, nejvýš do plného trupu) */
  private heal(p: Player): void {
    const f = this.fight!, now = this.now(), s = this.live(p.id);
    if (!s || s.role !== ROLE_SUB || !p.body) return;
    if (now - s.healAt < 1000) return;
    const hp = Math.round(BUILD.HEAL_HP * Math.min(now - s.healAt, 2000) / 1000);
    s.healAt = now;
    bodyPos(p.body, this.pa);
    for (const o of f.f.values()) {
      if (o.id === s.id || o.team !== s.team || o.back || o.hp >= hullOf(o.role)) continue;
      const b = this.players.get(o.id)?.body;
      if (!b) continue;
      bodyPos(b, this.pb);
      if (dist3(this.pa, this.pb) > BUILD.HEAL_R) continue;
      const add = Math.min(hp, hullOf(o.role) - o.hp);
      o.hp += add;
      s.pts += PTS.HEAL * (Math.floor((s.healed + add) / 10) - Math.floor(s.healed / 10));
      s.healed += add;
      const m = JSON.stringify({ t: 'hp', id: o.id, hp: o.hp, by: 0 } satisfies ServerMsg);
      for (const q of this.players.values()) if (q.hello) this.tx(q.id, m);
    }
  }

  /** Vlastní poškození (náraz do terénu, bot); ne během ochrany po spawnu */
  private hurt(p: Player, d: unknown): void {
    if (typeof d !== 'number' || !(d > 0 && d <= NET.HURT_MAX)) return;
    const t = this.live(p.id);
    if (t && this.now() >= t.protect) this.damage(t, Math.round(d), null);
  }

  private damage(t: Fighter, d: number, by: Fighter | null): void {
    const f = this.fight!, now = this.now();
    t.hp = Math.max(0, t.hp - d);
    if (by) t.dmg.set(by.id, now);
    const s = JSON.stringify({ t: 'hp', id: t.id, hp: t.hp, by: by?.id ?? 0 } satisfies ServerMsg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, s);
    if (t.hp > 0) return;
    const g = f.game, carrier = !!g?.flags.some((o) => o.s === 1 && o.by === t.id);
    if (by) {
      // body: sestřel (nosiče víc), u vlastní vlajky navíc; asistence těm, kdo cíl nedávno zasáhli
      by.pts += carrier ? PTS.KILL_CARRIER : PTS.KILL;
      const own = g?.flags.find((o) => o.team === by.team), tb = this.players.get(t.id)?.body;
      if (own && tb) { bodyPos(tb, this.pa); if (dist3(this.pa, g!.arena.spot[own.team - 1]) <= NET.NEAR_FLAG_R) by.pts += PTS.KILL_NEAR_FLAG; }
      for (const [id, at] of t.dmg) {
        const o = f.f.get(id);
        if (o && id !== by.id && o.team !== t.team && now - at <= NET.DMG_ASSIST_MS) o.pts += PTS.KILL_ASSIST;
      }
    }
    t.dmg.clear();
    this.flagDrop(t.id, false);
    t.deaths++;
    if (by) { by.kills++; f.score[by.team - 1]++; }
    // nejbližší vlna, nejdřív WAVE_MIN_MS po sestřelu
    t.back = f.at + Math.ceil((now + NET.WAVE_MIN_MS - f.at) / NET.WAVE_MS) * NET.WAVE_MS;
    const k = JSON.stringify({ t: 'kill', id: t.id, by: by?.id ?? 0, back: t.back, score: f.score } satisfies ServerMsg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, k);
  }

  /** Společný závod: start za RACE_DELAY všem; nejvýš jeden za RACE_COOLDOWN */
  private race(p: Player, m: Extract<ClientMsg, { t: 'race' }>): void {
    const now = this.now();
    const { x, y, z, hx, hz, salt } = m;
    if (![x, y, z, hx, hz, salt].every((v) => typeof v === 'number' && Number.isFinite(v))) return;
    if (Math.hypot(hx, hz) < 1e-3 || now - this.lastRace < NET.RACE_COOLDOWN) return;
    this.lastRace = now;
    const s = JSON.stringify({ t: 'race', from: p.id, at: now + NET.RACE_DELAY, start: { x, y, z, hx, hz, salt: Math.floor(salt) } } satisfies ServerMsg);
    for (const o of this.players.values()) if (o.hello) this.tx(o.id, s);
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
    this.send(id, code === 'proto' ? { t: 'error', code, proto: PROTO } : { t: 'error', code });
    this.players.delete(id);
    this.io.close(id, 4000, code);
  }

  private relay(from: Player): void {
    const entry: SnapEntry = { id: from.id, t: from.t, body: from.body! };
    const buf = encodeSnap(this.now(), [entry]);
    for (const p of this.players.values()) if (p.hello && p.id !== from.id) this.tx(p.id, buf);
  }

  private send(id: number, m: ServerMsg): void { this.tx(id, JSON.stringify(m)); }

  /** Zpráva hráči (botům se nic neposílá, nemají spojení) */
  private tx(id: number, data: string | ArrayBuffer): void { if (id < BOTS.ID0) this.io.send(id, data); }

  private broadcast(m: ServerMsg, except: number): void {
    const s = JSON.stringify(m);
    for (const p of this.players.values()) if (p.hello && p.id !== except) this.tx(p.id, s);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Vítěz zápasu o vlajku: víc bodů; v Obléhání při shodě rychlejší donesení,
 * pak blíž k cíli; 0 = remíza
 */
export function gameWinner(g: Pick<FlagGame, 'mode' | 'caps' | 'best' | 'near'>): 0 | 1 | 2 {
  const [a, b] = g.caps;
  if (a !== b) return a > b ? 1 : 2;
  if (g.mode === 'ctf') return 0;
  const [ta, tb] = g.best;
  if (ta >= 0 && tb >= 0 && ta !== tb) return ta < tb ? 1 : 2;
  const [na, nb] = g.near;
  if (na === nb) return 0;
  if (na < 0) return 2;
  if (nb < 0) return 1;
  return na < nb ? 1 : 2;
}
