// Hra v místnosti: WebSocket ↔ RoomClient ↔ Match. Hráči z místnosti jsou
// v Matchi jako vzdálené lodě; jejich pozici a natočení nastavuje frame()
// z interpolace (RoomClient.sample). Spadlé spojení se znovu připojí
// a dožene log úprav světa.
import { FLAG_BOOST, FLAG_DEAD, FLAG_DRILL, FLAG_FIRE, FLAG_IFRAME, hullOf, MODES, newNetState } from '../../net/codec';
import type { EditOp } from '../../net/edits';
import { NET, parseRoomCode, roomCode, type DefenseInfo, type FightInfo, type FighterInfo, type FlagEvent, type FlagGame, type FlagInfo, type RaceStart } from '../../net/protocol';
import { formatTime } from '../../sim/race';
import type { MobSample } from '../../sim/creatures';
import { RoomClient } from '../../net/room-client';
import type { Match, Team } from '../../sim/match';
import { quat, vec3 } from '../../sim/math';
import type { ShipMode } from '../../sim/flight';

export type NetStatus = 'off' | 'connecting' | 'online' | 'retry' | 'failed' | 'idle';

export interface NetHost {
  match: Match;
  seed: number;
  say(key: NetMsg, ...args: (string | number)[]): void;
  /** místnost odmítla jinou verzi protokolu; serverProto = její verze (null = neuvedla) */
  versionMismatch(serverProto: number | null): void;
  /** místnost má jiný svět: načti hru znovu s jejím seedem */
  reloadWithSeed(seed: number, code: string): void;
  /** cizí úpravy světa (po pořadí z místnosti) */
  applyEdits(ops: EditOp[]): void;
  /** místnost má jiný log: zahoď vlastní úpravy světa */
  resetEdits(): void;
  /** monstra: hlavy pro ostatní (jsme správce) / od správce; změna správce */
  mobs(): MobSample[];
  syncMobs(list: MobSample[]): void;
  managerChanged(): void;
  /** společný závod: start teď; slot = pořadí na startovní čáře */
  startRace(start: RaceStart, slot: number): void;
  /** rychlý povel a značka (od jiného hráče i vlastní ozvěna) */
  said(name: string, k: number, own: boolean): void;
  marked(id: number, name: string, x: number, y: number, z: number): void;
  /** Přestřelka: návrat do hry u týmového spawnu (slot = pořadí v týmu) */
  fightSpawn(team: 1 | 2, slot: number, protect: number): void;
  /** sestřel do přehledu; pos = kde vybuchla cizí loď (jen efekt) */
  feed(k: FeedLine, pos: { x: number; y: number; z: number } | null): void;
  /** místnost potvrdila můj zásah */
  hitConfirmed(): void;
  /** konec zápasu: konečné skóre a tabulka; o vlajku i stav hry a vítěz; best = jména nejlepších podle role (MODES) */
  fightOver(score: [number, number], rows: BoardRow[], game?: FlagGame, win?: 0 | 1 | 2, best?: string[], def?: DefenseInfo): void;
  /** Obrana ostrova: místnost potvrdila zásah monstra / monstrum padlo (jméno střelce, můj sestřel) */
  mobDown(id: number, by: string, mine: boolean): void;
  /** Obléhání / CTF: událost vlajky (jméno hráče, jeho tým, jsem to já, čí vlajka) */
  flagEvent(k: FlagEvent['k'], name: string, team: Team, me: boolean, flag: Team): void;
  /** odveta: hlasů / potřeba (zápas začne sám, až jich je dost) */
  vote(n: number, need: number): void;
}

export interface FeedLine { by: string; byTeam: Team; victim: string; victimTeam: Team; mine: boolean; me: boolean }
export interface BoardRow { name: string; team: 1 | 2; kills: number; deaths: number; pts: number; caps: number; me: boolean }

/** Přestřelka, jak ji klient zná (z místnosti, doplňovaná sestřely) */
export interface FightState { at: number; end: number; score: [number, number]; players: Map<number, FighterInfo>; game?: FlagGame; def?: DefenseInfo }

/** kolik cizích úprav vykopat za snímek (dohánění logu nezamrzne hru) */
const EDITS_PER_FRAME = 200;

export type NetMsg = 'joining' | 'online' | 'joined' | 'left' | 'lost' | 'retry' | 'failed' | 'full' | 'off'
  | 'race' | 'raceGo' | 'result' | 'idle' | 'notInRoom' | 'fight' | 'fightJoin' | 'fightGo' | 'fightBusy' | 'siege' | 'siegeJoin' | 'ctf' | 'ctfJoin' | 'defense' | 'defenseJoin';

const NET_RACE_S = NET.RACE_DELAY / 1000;
const RETRIES = [1000, 2000, 4000, 8000, 15000];

export class NetSession {
  status: NetStatus = 'off';
  code = '';
  client: RoomClient | null = null;
  private ws: WebSocket | null = null;
  private shipOf = new Map<number, number>();
  private retry = 0;
  private retryTimer = 0;
  private state = newNetState();
  private pos = vec3();
  private att = quat();
  /** monstra počítá tahle hra (správce mimo Obranu ostrova) */
  private wasLocal = false;
  /** společný závod: čeká na start / běží (pořadí v cíli) */
  private race: { at: number; start: RaceStart; started: boolean; place: number } | null = null;
  /** Přestřelka (null = žádná neběží) */
  fight: FightState | null = null;
  private fightGo = false;
  /** zvolená role pro příští návrat do hry (index do MODES) a komu už odešla */
  private role = 1;
  private roleSent: { c: RoomClient | null; m: number } = { c: null, m: -1 };
  /** identita pro výsledky v D1 (lobby.identity); posílá se v hello */
  ident: { pid: string; tok: string } | null = null;

  constructor(private url: string, private name: string, private host: NetHost) {}

  get configured(): boolean { return this.url !== ''; }

  /** veřejná hra („Hrát spolu“): první hráč místnost zveřejní v lobby */
  private pub = false;

  /** Kód z adresy/konzole/lobby, nebo nový; vrací použitý kód (null = neplatný) */
  join(raw?: string, pub = false): string | null {
    const code = raw === undefined ? roomCode(Math.random) : parseRoomCode(raw);
    if (!code) return null;
    this.leave(false);
    this.code = code;
    this.pub = pub;
    this.retry = 0;
    this.open();
    return code;
  }

  leave(announce = true): void {
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; ws.onerror = null; try { ws.close(1000, 'leave'); } catch { /* už zavřené */ } }
    this.dropPeers();
    this.clearFight();
    this.client = null;
    this.pendingStart = null;
    if (announce && this.status !== 'off') this.host.say('off');
    this.status = 'off';
    this.code = '';
  }

  private open(): void {
    this.status = this.retry ? 'retry' : 'connecting';
    if (!this.retry) this.host.say('joining', this.code);
    const ws = new WebSocket(`${this.url}/room/${this.code}`);
    ws.binaryType = 'arraybuffer';
    const client = new RoomClient({ send: (d) => { if (ws.readyState === WebSocket.OPEN) ws.send(d); } }, this.name, () => performance.now(), this.host.seed);
    // po výpadku: log a nepotvrzené úpravy jedou dál
    if (this.client) client.adopt(this.client);
    client.pub = this.pub;
    client.ident = this.ident;
    this.ws = ws;
    this.client = client;
    ws.onopen = () => client.opened();
    ws.onmessage = (e) => client.receive(e.data as string | ArrayBuffer);
    ws.onclose = (e) => this.closed(e.code);
    ws.onerror = () => { /* onclose přijde vzápětí */ };
  }

  /** Monstra počítá tahle hra (mimo místnost, nebo jsme správce) */
  get localMonsters(): boolean { const c = this.client; return !c?.joined || (c.manager && !c.roomMobs); }

  /** /race v místnosti: závod pro všechny; false = nejsme online (závod jen pro sebe) */
  requestRace(start: RaceStart): boolean {
    if (this.status !== 'online' || !this.client) return false;
    this.client.race(start);
    return true;
  }

  /** Dojel jsem; v místnosti to oznámí ostatním */
  raceResult(time: number, cp: number, cpTotal: number): void {
    if (!this.race?.started || !this.client) return;
    this.race.place++;
    this.client.result(time, cp, cpTotal);
  }

  /**
   * Úprava světa, kterou chce hra vykopat. Mimo místnost vždy smí; v místnosti
   * jde do logu a false znamená plný log (terén ztvrdl, nekopej).
   */
  edit(op: EditOp): boolean {
    return this.client ? this.client.edit(op) : true;
  }

  /**
   * Vyřazen pro nečinnost: znovu se připoj, až se hráč ozve (klávesa, dotyk,
   * gamepad, návrat na kartu). Log úprav a nepotvrzené úpravy zůstávají.
   */
  wake(): void {
    if (this.status !== 'idle') return;
    this.retry = 0;
    this.open();
  }

  /** Rychlý povel všem v místnosti (i sobě jako ozvěna) */
  say(k: number): void {
    const c = this.client;
    if (this.status !== 'online' || !c) { this.host.say('notInRoom'); return; }
    if (c.say(k)) this.host.said(this.name, k, true);
  }

  /** Značka v prostoru pro všechny v místnosti */
  mark(x: number, y: number, z: number): void {
    const c = this.client;
    if (this.status !== 'online' || !c) { this.host.say('notInRoom'); return; }
    if (c.mark(x, y, z)) this.host.marked(c.id, this.name, x, y, z);
  }

  /**
   * Zápas pro celou místnost (začne za FIGHT_DELAY); bots = prázdná místa
   * doplní boti místnosti. Mimo místnost (a se serverem) založí soukromou
   * a zápas pustí po připojení: první zápas proti botům i bez kamarádů.
   * Vrací kód nové místnosti (hra ho dá do adresy), jinak null.
   */
  start(mode: 'fight' | 'siege' | 'ctf' | 'defense', bots = true): string | null {
    const c = this.client;
    if (this.status === 'off' && this.configured) {
      const code = this.join();
      this.pendingStart = { mode, bots };
      return code;
    }
    if (this.status !== 'online' || !c) { this.host.say('notInRoom'); return null; }
    if (this.fight) { this.host.say('fightBusy'); return null; }
    if (mode === 'ctf') c.ctf(bots); else if (mode === 'siege') c.siege(bots); else if (mode === 'defense') c.defense(bots); else c.fight(bots);
    return null;
  }

  /** zápas, který se pustí po připojení do nové místnosti */
  private pendingStart: { mode: 'fight' | 'siege' | 'ctf' | 'defense'; bots: boolean } | null = null;

  /**
   * !join na Twitchi: místnost pro diváky. Bez místnosti založí veřejnou,
   * v místnosti ji zveřejní v seznamu her lobby. Vrací kód (null = bez serveru).
   */
  openToViewers(): string | null {
    if (!this.configured) return null;
    if (this.status === 'off' || !this.code || !this.client) return this.join(undefined, true);
    this.pub = true;
    this.client.openRoom();
    return this.code;
  }

  /** Po konci zápasu: hlas pro odvetu (stejný mód a týmy) */
  rematch(): void {
    if (this.status !== 'online' || !this.client) { this.host.say('notInRoom'); return; }
    if (this.fight) { this.host.say('fightBusy'); return; }
    this.client.rematch();
  }

  /** nesu vlajku (podle posledního stavu z místnosti) */
  get carrying(): boolean {
    const g = this.fight?.game, c = this.client;
    return !!g && !!c && g.flags.some((f) => f.s === 1 && f.by === c.id);
  }

  /** Přihrávka: odhoď vlajku (sebere ji spoluhráč) */
  dropFlag(): void { if (this.carrying) this.client?.drop(); }

  /** Kde je vlajka teď: u nosiče (moje loď nebo interpolovaná cizí), jinak z místnosti */
  flagPos(f: FlagInfo, out: { x: number; y: number; z: number }): boolean {
    const c = this.client;
    if (!c) return false;
    let p: { x: number; y: number; z: number } = f;
    if (f.s === 1) {
      const m = this.host.match;
      if (f.by === c.id) p = m.local.ship.pos;
      else { const sid = this.shipOf.get(f.by), sh = sid !== undefined ? m.ships.get(sid) : undefined; if (sh) p = sh.sim.ship.pos; }
    }
    out.x = p.x; out.y = p.y; out.z = p.z;
    return true;
  }

  /** Můj zásah cizí lodi (id lodi v Matchi); rozhodne místnost */
  hit(shipId: number, drill: boolean): void {
    if (!this.fight || !this.client) return;
    for (const [peerId, sid] of this.shipOf) if (sid === shipId) { this.client.hit(peerId, drill); return; }
  }

  /** Můj zásah monstra (Obrana ostrova; rozhodne místnost) */
  mobHit(id: number, drill: boolean): void { if (this.fight?.def) this.client?.mobHit(id, drill); }

  /** Radarová věž mého týmu (stavitel; rozhodne místnost) */
  tower(x: number, y: number, z: number): void { if (this.fight?.game) this.client?.tower(x, y, z); }

  /** Můj zásah věže týmu `team` */
  towerHit(team: 1 | 2, drill: boolean): void { if (this.fight?.game) this.client?.towerHit(team, drill); }

  /** Vlastní poškození (náraz) v Přestřelce */
  hurt(d: number): void { if (this.fight) this.client?.hurt(d); }

  /** Čas místnosti (odpočty v HUD) */
  get roomNow(): number { return this.client?.roomNow ?? 0; }

  /** Můj hráč v Přestřelce */
  get fighter(): FighterInfo | null { return (this.client && this.fight?.players.get(this.client.id)) ?? null; }

  /** Tabulka skóre (nejlepší nahoře) */
  board(players = this.fight ? [...this.fight.players.values()] : []): BoardRow[] {
    const me = this.client?.id ?? 0;
    return players.map((p) => ({ name: this.nameOf(p.id), team: p.team, kills: p.kills, deaths: p.deaths, pts: p.pts, caps: p.caps, me: p.id === me }))
      .sort((a, b) => b.pts - a.pts || b.kills - a.kills || a.deaths - b.deaths);
  }

  /** Volba role (režim lodi); místnost ji použije při dalším návratu do hry */
  setRole(mode: ShipMode): void { this.role = Math.max(0, MODES.indexOf(mode)); }

  /** Zápas běží (po odpočtu, před koncem): role se mění až po sestřelu */
  get fightLive(): boolean {
    const f = this.fight, c = this.client;
    return !!f && !!c && c.roomNow >= f.at && c.roomNow < f.end;
  }

  private setFight(info: FightInfo | null, ev?: FlagEvent): void {
    if (!info) { this.clearFight(); return; }
    const c = this.client!;
    const fresh = !this.fight;
    this.fight = { at: info.at, end: info.end, score: info.score, players: new Map(info.players.map((p) => [p.id, { ...p }])), game: info.game, def: info.def };
    // Obrana ostrova: monstra počítá místnost (i pro správce), stav posílám i sám
    c.roomMobs = !!info.def;
    const m = this.host.match;
    m.pvp = true;
    m.local.roomHp = true;
    m.local.setRole(true);
    for (const p of info.players) {
      if (p.id === c.id) m.localShip.team = p.team;
      else { const sid = this.shipOf.get(p.id); const sh = sid !== undefined ? m.ships.get(sid) : undefined; if (sh) sh.team = p.team; }
    }
    const me = this.fight.players.get(c.id);
    if (fresh) {
      this.fightGo = c.roomNow >= info.at;
      const mode = info.def ? 'defense' : info.game?.mode ?? 'fight';
      const key: NetMsg = this.fightGo ? `${mode}Join` : mode;
      this.host.say(key, Math.max(0, Math.round((info.at - c.roomNow) / 1000)), me?.team === 2 ? 2 : 1);
    }
    // Obléhání: kdo teď nemá být ve hře (příprava útočníků, výměna stran), čeká bez výbuchu
    if (info.game?.mode === 'siege' && me?.back && me.back > c.roomNow) m.local.hold();
    if (ev) this.host.flagEvent(ev.k, ev.id ? this.nameOf(ev.id) : '', this.teamOf(ev.id), ev.id === c.id, ev.f ?? 0);
  }

  private clearFight(): void {
    if (!this.fight) return;
    this.fight = null;
    if (this.client) this.client.roomMobs = false;
    const m = this.host.match;
    m.pvp = false;
    m.local.roomHp = false;
    m.local.setRole(false);
    m.local.ship.carry = false;
    // mrtvý bez vlny: obyčejný respawn za chvíli
    if (m.local.dead) m.local.respawnTimer = 1;
    for (const sh of m.ships.values()) if (sh.remote || sh.id === m.localId) sh.team = 1;
  }

  private teamOf(peerId: number): Team { return this.fight?.players.get(peerId)?.team ?? 0; }

  /** Návrat do hry, když nastala moje vlna (nebo začátek zápasu) */
  private fightStep(c: RoomClient): void {
    const f = this.fight;
    if (!f) return;
    const now = c.roomNow;
    // konec zápasu se ztratil (výpadek): po 5 s navíc ho ukonči sám
    if (now >= f.end + 5000) { this.clearFight(); return; }
    // nosič vlajky: rychlost s vlajkou, bez boostu
    const ship = this.host.match.local.ship, carry = this.carrying;
    if (carry && !ship.carry) ship.boostTime = 0;
    ship.carry = carry;
    if (!this.fightGo && now >= f.at) { this.fightGo = true; this.host.say('fightGo'); }
    const me = f.players.get(c.id);
    if (!me || !me.back || now < me.back) return;
    // ochrana běží od vlny (jako v místnosti), ne od chvíle, kdy si jí klient všiml
    const protect = Math.max(0, me.back + NET.PROTECT_MS - now) / 1000;
    me.back = 0;
    me.hp = hullOf(this.role);
    const mates = [...f.players.values()].filter((p) => p.team === me.team).map((p) => p.id).sort((a, b) => a - b);
    this.host.fightSpawn(me.team, Math.max(0, mates.indexOf(c.id)), protect);
  }

  private closed(code = 0): void {
    this.dropPeers();
    this.clearFight();
    this.ws = null;
    // 4000 = odmítnutí (důvod přijde zprávou error), 4001 = vyřazen pro nečinnost
    if (code === 4001) { this.status = 'idle'; this.host.say('idle'); return; }
    if (code === 4000) this.status = 'failed';
    if (this.status === 'failed' || this.status === 'off') return;
    if (this.retry >= RETRIES.length) { this.status = 'failed'; this.host.say('failed'); return; }
    if (this.status === 'online') this.host.say('lost');
    this.status = 'retry';
    this.retryTimer = window.setTimeout(() => this.open(), RETRIES[this.retry++]);
  }

  private dropPeers(): void {
    for (const shipId of this.shipOf.values()) this.host.match.remove(shipId);
    this.shipOf.clear();
  }

  /** Jednou za snímek obrazovky, po ticích simulace */
  frame(): void {
    const c = this.client;
    if (!c) return;
    for (const e of c.events) {
      if (e.type === 'welcome') {
        if (e.seed !== this.host.seed) { this.host.reloadWithSeed(e.seed, this.code); return; }
        this.status = 'online';
        this.retry = 0;
        this.host.say('online', this.code, c.peers.size + 1);
        const ps = this.pendingStart;
        this.pendingStart = null;
        if (ps) this.start(ps.mode, ps.bots);
      } else if (e.type === 'reset') {
        this.host.resetEdits();
      } else if (e.type === 'race') {
        this.race = { at: e.at, start: e.start, started: false, place: 0 };
        this.host.say('race', this.nameOf(e.from), Math.round(NET_RACE_S));
      } else if (e.type === 'result') {
        if (this.race?.started) this.race.place++;
        this.host.say('result', this.nameOf(e.id), formatTime(e.time), this.race?.place ?? 0);
      } else if (e.type === 'joined') {
        const ship = this.host.match.addRemote(e.name);
        if (ship) this.shipOf.set(e.id, ship.id);
        if (this.status === 'online') this.host.say('joined', e.name);
      } else if (e.type === 'left') {
        const shipId = this.shipOf.get(e.id);
        const name = shipId !== undefined ? this.host.match.ships.get(shipId)?.name ?? '' : '';
        if (shipId !== undefined) this.host.match.remove(shipId);
        this.shipOf.delete(e.id);
        this.host.say('left', name);
      } else if (e.type === 'say') {
        this.host.said(this.nameOf(e.id), e.k, false);
      } else if (e.type === 'mark') {
        this.host.marked(e.id, this.nameOf(e.id), e.x, e.y, e.z);
      } else if (e.type === 'fight') {
        this.setFight(e.fight, e.ev);
      } else if (e.type === 'hp') {
        const p = this.fight?.players.get(e.id);
        if (p) p.hp = e.hp;
        if (e.id === c.id) { const me = this.host.match.local; if (!me.dead) me.ship.hp = e.hp; }
        else if (e.by === c.id) this.host.hitConfirmed();
      } else if (e.type === 'kill') {
        const f = this.fight;
        if (f) {
          f.score = e.score;
          const v = f.players.get(e.id), k = f.players.get(e.by);
          if (v) { v.deaths++; v.back = e.back; v.hp = 0; }
          if (k) k.kills++;
        }
        let pos: { x: number; y: number; z: number } | null = null;
        if (e.id === c.id) this.host.match.local.kill();
        else {
          const sid = this.shipOf.get(e.id), sh = sid !== undefined ? this.host.match.ships.get(sid) : undefined;
          if (sh) { sh.sim.dead = true; pos = { ...sh.sim.ship.pos }; }
        }
        this.host.feed({
          by: e.by ? this.nameOf(e.by) : '', byTeam: this.teamOf(e.by), victim: this.nameOf(e.id), victimTeam: this.teamOf(e.id),
          mine: e.by === c.id, me: e.id === c.id,
        }, pos);
      } else if (e.type === 'end') {
        this.host.fightOver(e.score, this.board(e.players), e.game, e.win, e.best?.map((id) => (id ? this.nameOf(id) : '')), e.def);
        this.clearFight();
      } else if (e.type === 'mhp') {
        if (e.hp > 0) { if (e.by === c.id) this.host.hitConfirmed(); }
        else {
          const k = this.fight?.players.get(e.by);
          if (k) k.kills++;
          if (this.fight) this.fight.score[1]++;
          if (this.fight?.def) this.fight.def.left = Math.max(0, this.fight.def.left - 1);
          this.host.mobDown(e.id, e.by ? this.nameOf(e.by) : '', e.by === c.id);
        }
      } else if (e.type === 'core') {
        if (this.fight?.def) this.fight.def.hp = e.hp;
      } else if (e.type === 'vote') {
        this.host.vote(e.n, e.need);
      } else if (e.type === 'error' && e.code === 'idle') {
        // řeší zavření spojení (4001)
      } else if (e.type === 'error') {
        // místnost nás odmítla: znovu se nepřipojuj
        this.status = 'failed';
        if (e.code === 'proto') this.host.versionMismatch(e.proto ?? null);
        else this.host.say(e.code === 'full' ? 'full' : 'failed');
      }
    }
    c.events.length = 0;
    if ((this.roleSent.c !== c || this.roleSent.m !== this.role) && c.role(this.role)) this.roleSent = { c, m: this.role };
    this.fightStep(c);
    if (c.incoming.length) this.host.applyEdits(c.incoming.splice(0, EDITS_PER_FRAME));
    if (this.race && !this.race.started && c.roomNow >= this.race.at) {
      this.race.started = true;
      const ids = [c.id, ...c.peers.keys()].sort((a, b) => a - b);
      this.host.startRace(this.race.start, ids.indexOf(c.id));
      this.host.say('raceGo');
    }
    // monstra: správce je posílá, ostatní je kreslí podle něj (Obrana ostrova: všichni podle místnosti)
    const manager = c.manager, local = this.localMonsters;
    if (local !== this.wasLocal) { this.wasLocal = local; this.host.managerChanged(); }
    if (!local) this.host.syncMobs(c.sampleMobs());

    const me = this.host.match.local;
    const s = me.ship, st = this.state;
    st.pos.x = s.pos.x; st.pos.y = s.pos.y; st.pos.z = s.pos.z;
    st.vel.x = s.vel.x; st.vel.y = s.vel.y; st.vel.z = s.vel.z;
    st.att.x = s.att.x; st.att.y = s.att.y; st.att.z = s.att.z; st.att.w = s.att.w;
    st.mode = Math.max(0, MODES.indexOf(s.mode));
    st.flags = (me.dead ? FLAG_DEAD : 0) | (s.boostTime > 0 ? FLAG_BOOST : 0) | (s.iframes > 0 ? FLAG_IFRAME : 0)
      | (me.firing && me.weapons.weapon !== 'build' && me.weapons.weapon !== 'tower' ? (me.weapons.weapon === 'drill' ? FLAG_DRILL : FLAG_FIRE) : 0);
    st.hp = s.hp;
    c.update(st, manager && local ? this.host.mobs() : null);

    for (const [peerId, shipId] of this.shipOf) {
      const ship = this.host.match.ships.get(shipId);
      if (!ship || !c.sample(peerId, this.pos, this.att)) continue;
      const rs = ship.sim.ship, last = c.peers.get(peerId)?.track.last;
      rs.pos.x = this.pos.x; rs.pos.y = this.pos.y; rs.pos.z = this.pos.z;
      rs.att.x = this.att.x; rs.att.y = this.att.y; rs.att.z = this.att.z; rs.att.w = this.att.w;
      if (last) {
        rs.vel.x = last.vel.x; rs.vel.y = last.vel.y; rs.vel.z = last.vel.z;
        rs.mode = MODES[last.mode];
        rs.hp = last.hp;
        ship.sim.dead = (last.flags & FLAG_DEAD) !== 0;
        ship.firing = last.flags & FLAG_DRILL ? 2 : last.flags & FLAG_FIRE ? 1 : 0;
      }
    }
  }

  private nameOf(peerId: number): string {
    if (peerId === this.client?.id) return this.name;
    const shipId = this.shipOf.get(peerId);
    return (shipId !== undefined ? this.host.match.ships.get(shipId)?.name : undefined) ?? '?';
  }

  /** Řádek do přehledu výkonu */
  get summary(): string {
    const c = this.client;
    if (this.status === 'off' || !c) return '';
    const rtt = Number.isFinite(c.clock.rtt) ? `${c.clock.rtt.toFixed(0)} ms` : '—';
    return `room ${this.code} · ${this.status} · ${c.peers.size + 1} hráčů · rtt ${rtt} · zpoždění ${c.delay.toFixed(0)} ms`
      + `${c.manager ? ' · správce monster' : ''}`
      + ` · úpravy ${c.seq}${c.pending ? ` (+${c.pending})` : ''}${c.full ? ' plno' : ''}`
      + ` · ↑${(c.stats.sentBytes / 1024).toFixed(0)} ↓${(c.stats.recvBytes / 1024).toFixed(0)} kB`;
  }
}
