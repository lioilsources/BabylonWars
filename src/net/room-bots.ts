// Boti v místnosti (M7 plánu 01): doplní prázdná místa v týmech Přestřelky,
// Obléhání a CTF. Běží v RoomCore (autoritativně, ve Workeru), takže je vidí
// všichni klienti stejně, i pozdní příchozí, a nestojí žádnou příchozí zprávu:
// jejich stav místnost rozesílá jako stav hráče (odchozí zprávy se neúčtují).
//
// Místnost nemá voxelový svět, proto je let botů zjednodušený: loď je bod
// s rychlostí role (CLASSES), otáčí se omezenou rychlostí, terén zná jen
// z profilu ostrovů (islandColumnTop, bez děr po palbě) a pancíř z mapy
// pancíře zápasu, kterou místnost drží kvůli bodům. Pancířem neproletí
// (koule SHIP_RADIUS + půl buňky), přes terén přelétá.
//
// Role (jako hráči): stavitel (ponorka) staví krychli z plátů kolem vlastní
// vlajky a opravuje ji, ženista (6DoF) vrtá pancíř soupeře a dírou vletí
// pro vlajku, běžec (stíhačka) loví obránce, sbírá upuštěnou vlajku
// a doprovází nosiče. Obránci honí nosiče a vracejí upuštěnou vlajku.
// Střelba: zásah s pravděpodobností podle vzdálenosti, přes stejnou kontrolu
// v místnosti jako zásahy hráčů (dostřel, kadence, ochrana po spawnu).
import { islandColumnTop } from '../gen/generator';
import { cachedIsland, frameSpawn, islandsWithin, type Island } from '../gen/islands';
import { arenaSpawn, type Arena } from '../sim/arena';
import { BUILD, buildRule } from '../sim/build';
import { CLASSES } from '../sim/classes';
import { SHIP_RADIUS } from '../sim/sim';
import { WEAPON } from '../sim/weapons';
import { MODES } from './codec';
import { degradeOp, plateOp, repairOp, type EditOp } from './edits';
import { DEF } from './room-mobs';

export const BOTS = {
  ID0: 1000,            // id botů (hráči mají id od 1, vejde se do u16 snímku)
  TEAM: 3,              // boti doplní každý tým do tolika lodí
  TICK_MS: 100,         // krok botů (10 Hz jako stavy hráčů)
  TURN: [1.3, 1.5, 2.2], // rad/s podle role (MODES: ponorka, stíhačka, 6DoF)
  ACCEL: 30,            // m/s² (ponorka a 6DoF mění rychlost, stíhačka letí pořád)
  FIGHTER_MIN: 15,      // m/s
  CLEAR: 14,            // m nad terénem na cestě
  LOOK: [10, 25, 45, 70, 100], // m dopředu (výhled na terén)
  GROUND_MIN: 2.5,      // m: nejníž nad terénem
  GUN_RANGE: 220,       // m: na kolik bot střílí
  GUN_CONE: 0.22,       // rad od nosu
  GUN_P_NEAR: 0.4,      // pravděpodobnost zásahu z blízka…
  GUN_P_FAR: 0.08,      // …a na hranici dostřelu
  GUN_P_FAST: 0.6,      // násobek proti rychlé lodi (nad 30 m/s)
  SHELL: 5,             // pevnost: krychle plátů 5 buněk od vlajky…
  SHELL2: 6,            // …a druhá vrstva na straně k soupeři
  ROWS_DOWN: 4,         // stěna nejvýš tolik řad pod vlajku (k terénu)
  BUILDER_GAP: 9,       // m: stavitel od plátu, který staví
  STANDOFF: 15,         // m: ženista od stěny, kterou vrtá
  SCATTER: 2,           // m: rozptyl vrtáku kolem místa průrazu
  ENTRY: 12,            // m: odkud se vlétá do pevnosti
  GRAB: 3,              // m od vlajky (sebere ji místnost do FLAG_TAKE_R)
  GUARD_R: 30,          // m: obránce krouží kolem vlajky
  ENGAGE_R: 160,        // m od vlajky: obránce se pustí do útočníka
  HUNT_R: 600,          // m: v Přestřelce loví do takové vzdálenosti
  STANDOFF_GUN: 45,     // m: ponorka a 6DoF drží odstup od cíle
  PLAN_MS: 500,         // ms mezi hledáním cesty do pevnosti
  RALLY: 220,           // m před vlajkou soupeře: útočníci se tu sejdou…
  RALLY_WAIT: 15_000,   // …nejdéle tolik ms, pak jdou i sami
  WEAVE: 4,             // m: ženista uhýbá do stran, když vrtá
  CLEAR_R: 80,          // m od vlajky: obránci, kteří ženistovi brání vrtat…
  DRILL_GUARDS: 1,      // …vrtá, jen když jich tam je nejvýš tolik, nebo je útočníků u pevnosti víc
  PASS_R: 45,           // m: nosič přihraje stíhačce, která je tak blízko
  NAMES: ['Rex', 'Ája', 'Bobík', 'Žeryk', 'Punťa', 'Azor', 'Bára', 'Fík'],
} as const;

type P3 = { x: number; y: number; z: number };
const ROLE_SUB = 0, ROLE_FIGHTER = 1, ROLE_SPACE = 2;

/** Číselný klíč buňky (mapa pancíře zápasu); ±4096 buněk v každé ose */
export const cellKey = (x: number, y: number, z: number): number => ((x + 4096) * 8192 + (y + 4096)) * 8192 + (z + 4096);

export interface BotCell { l: number; team: 1 | 2 }

/** Loď v zápase, jak ji vidí boti (hráči z posledního stavu, boti přímo) */
export interface BotShip { id: number; team: 1 | 2; alive: boolean; protect: number; role: number; pos: P3; vel: P3 }

export interface BotFlag { team: 1 | 2; s: 0 | 1 | 2; by: number; x: number; y: number; z: number }

/** Co bot ví o zápase (místnost ho skládá jednou za krok) */
export interface BotWorld {
  now: number;
  /** defense = Obrana ostrova: vlajka v `flags` je jádro, monstra jsou v `ships` jako tým 2 */
  mode: 'fight' | 'siege' | 'ctf' | 'defense';
  arena: Arena | null;
  def: 0 | 1 | 2; start: number; play: number; rend: number; ot: boolean;
  flags: readonly BotFlag[];
  ships: readonly BotShip[];
  armor: ReadonlyMap<number, BotCell>;
  /** zásobník plátů stavitele (místnost ho počítá spojitě) */
  mag(id: number): number;
}

/** Co bot udělá; místnost rozhodne stejně jako u hráče */
export interface BotActs {
  shoot(by: number, target: number): void;
  edit(by: number, op: EditOp): void;
  /** přihrávka: nosič vlajku odhodí (sebere ji spoluhráč) */
  drop(by: number): void;
}

/** Terén pro boty: výška povrchu ve sloupci z profilu ostrovů (2 m mřížka, cache) */
export class BotTerrain {
  private cache = new Map<number, number>();
  private list: Island[] = [];
  constructor(readonly seed: number) {}

  ground(x: number, z: number): number {
    const ix = Math.round(x / 2), iz = Math.round(z / 2);
    const k = (ix + 32768) * 65536 + (iz + 32768);
    let g = this.cache.get(k);
    if (g === undefined) {
      if (this.cache.size > 200_000) this.cache.clear();
      g = -1e9;
      for (const isl of islandsWithin(ix * 2, iz * 2, 2, this.seed, this.list)) {
        const t = islandColumnTop(isl, ix * 2, iz * 2, this.seed);
        if (t !== null && t + 1 > g) g = t + 1;
      }
      this.cache.set(k, g);
    }
    return g;
  }
}

/** Plát plánu pevnosti: střed, osa, normála ven (pro místo stavitele) */
interface PlanPlate { x: number; y: number; z: number; axis: number; n: P3 }

/** Plán pevnosti týmu (krychle kolem vlajky, strana k soupeři první, pak druhá vrstva) */
export function fortPlan(arena: Arena, team: 1 | 2, terrain: BotTerrain): PlanPlate[] {
  const f = arena.spot[team - 1], o = arena.spot[2 - team];
  const ex = o.x - f.x, ez = o.z - f.z;
  // strany: normála, pořadí (k soupeři první, odvrácená poslední)
  const sides: P3[] = [{ x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }];
  sides.sort((a, b) => (b.x * ex + b.z * ez) - (a.x * ex + a.z * ez));
  const out: PlanPlate[] = [];
  const face = (n: P3, r: number): void => {
    if (n.y) {
      for (const [u, w] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]])
        out.push({ x: f.x + u * 3, y: f.y + r, z: f.z + w * 3, axis: 1, n });
      return;
    }
    const ux = n.z !== 0 ? 1 : 0, uz = n.x !== 0 ? 1 : 0;
    for (const u of [0, -1, 1]) {
      const cx = f.x + n.x * r + ux * u * 3, cz = f.z + n.z * r + uz * u * 3;
      // řady od vlajky dolů, dokud spodní buňky nesedí na terénu
      for (let v = 1; v >= -BOTS.ROWS_DOWN; v--) {
        const cy = f.y + v * 3;
        out.push({ x: cx, y: cy, z: cz, axis: n.x ? 0 : 2, n });
        let low = -1e9;
        for (const d of [-1, 0, 1]) low = Math.max(low, terrain.ground(cx + ux * d, cz + uz * d));
        if (cy - 1 <= low) break;
      }
    }
  };
  face(sides[0], BOTS.SHELL);
  face({ x: 0, y: 1, z: 0 }, BOTS.SHELL);
  face(sides[1], BOTS.SHELL);
  face(sides[2], BOTS.SHELL);
  face(sides[3], BOTS.SHELL);
  face(sides[0], BOTS.SHELL2);
  return out.filter((p) => !buildRule(arena, team, p.x, p.y, p.z));
}

const len = (x: number, y: number, z: number): number => Math.hypot(x, y, z);
const dist = (a: P3, b: P3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Je v kouli kolem p pancíř? (loď tudy neproletí) */
export function armorNear(armor: ReadonlyMap<number, BotCell>, x: number, y: number, z: number, r: number): boolean {
  const r2 = r * r;
  for (let cz = Math.ceil(z - r); cz <= Math.floor(z + r); cz++)
    for (let cy = Math.ceil(y - r); cy <= Math.floor(y + r); cy++)
      for (let cx = Math.ceil(x - r); cx <= Math.floor(x + r); cx++) {
        const dx = cx - x, dy = cy - y, dz = cz - z;
        if (dx * dx + dy * dy + dz * dz <= r2 && armor.has(cellKey(cx, cy, cz))) return true;
      }
  return false;
}

/** Proletí loď po úsečce a → b bez pancíře? */
export function pathClear(armor: ReadonlyMap<number, BotCell>, a: P3, b: P3, r = SHIP_RADIUS + 0.5): boolean {
  const d = dist(a, b), n = Math.max(1, Math.ceil(d / 0.75));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (armorNear(armor, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, r)) return false;
  }
  return true;
}

/** První buňka pancíře na paprsku a → b (null = žádná do délky + 6 m); vrací bod vstupu a buňku */
function armorRay(armor: ReadonlyMap<number, BotCell>, a: P3, b: P3, out: P3): BotCell | null {
  const d = dist(a, b), l = d + 6, n = Math.ceil(l / 0.25);
  const dx = (b.x - a.x) / d, dy = (b.y - a.y) / d, dz = (b.z - a.z) / d;
  for (let i = 0; i <= n; i++) {
    const t = i * 0.25, x = a.x + dx * t, y = a.y + dy * t, z = a.z + dz * t;
    const c = armor.get(cellKey(Math.round(x), Math.round(y), Math.round(z)));
    if (c) { out.x = x; out.y = y; out.z = z; return c; }
  }
  return null;
}

/**
 * Průchod pevností kolem vlajky F: bod 12 m venku (strany, vrch, posunuté po ploše),
 * odkud vede volná cesta dovnitř (from = null) nebo zevnitř z bodu from ven.
 * Nejbližší k `near`; null = pevnost je zavřená.
 */
function gate(armor: ReadonlyMap<number, BotCell>, t: BotTerrain, F: P3, nx: number, nz: number, near: P3, from: P3 | null): P3 | null {
  const cands: P3[] = [{ x: nx, y: 0, z: nz }, { x: 0, y: 1, z: 0 }, { x: -nz, y: 0, z: nx }, { x: nz, y: 0, z: -nx }, { x: -nx, y: 0, z: -nz }];
  let best = Infinity, out: P3 | null = null;
  for (const n of cands) for (const u of [0, -2, 2]) for (const v of [0, -2, 2]) {
    // posun po ploše stěny (u, v v rovině kolmé na n)
    const ox = n.y ? u : n.z !== 0 ? u : 0, oz = n.y ? v : n.x !== 0 ? u : 0, oy = n.y ? 0 : v;
    const E = { x: F.x + n.x * BOTS.ENTRY + ox, y: F.y + n.y * BOTS.ENTRY + oy + 1, z: F.z + n.z * BOTS.ENTRY + oz };
    const I = from ?? { x: F.x + n.x * 2 + ox * 0.3, y: F.y + n.y * 2 + oy * 0.3, z: F.z + n.z * 2 + oz * 0.3 };
    if (E.y < t.ground(E.x, E.z) + BOTS.GROUND_MIN) continue;
    const d = dist(near, E);
    if (d >= best || !pathClear(armor, E, I)) continue;
    best = d; out = E;
  }
  return out;
}

/** Sestava týmu podle úlohy (index do MODES); bot vezme první místo, které nemá hráč */
export function lineup(mode: BotWorld['mode'], attack: boolean): number[] {
  if (mode === 'fight') return [ROLE_FIGHTER, ROLE_SPACE, ROLE_FIGHTER, ROLE_SPACE];
  if (mode === 'defense') return [ROLE_FIGHTER, ROLE_SPACE, ROLE_SUB, ROLE_FIGHTER];
  if (mode === 'ctf') return [ROLE_SPACE, ROLE_SUB, ROLE_FIGHTER, ROLE_SPACE];
  return attack ? [ROLE_SPACE, ROLE_SPACE, ROLE_FIGHTER, ROLE_FIGHTER] : [ROLE_SUB, ROLE_FIGHTER, ROLE_SPACE, ROLE_FIGHTER];
}

type Job = 'hunt' | 'build' | 'drill' | 'run' | 'guard';

export class RoomBot {
  readonly pos: P3 = { x: 0, y: 0, z: 0 };
  readonly vel: P3 = { x: 0, y: 0, z: 0 };
  /** směr nosu (jednotkový) */
  readonly fwd: P3 = { x: 0, y: 0, z: 1 };
  /** 0 nic, 1 kanón, 2 vrták (příznak ve stavu pro kreslení střel) */
  fire = 0;
  alive = false;
  role: number = ROLE_FIGHTER;
  private gunCd = 0;
  private drillCd = 0;
  private tank = 1;
  private drillIdle = 0;
  private drilling = false;
  private buildCd = 0;
  /** vlet do pevnosti: odkud (venku) a jestli už letí dovnitř; kudy ven s vlajkou */
  private entry: P3 | null = null;
  private dashing = false;
  private exit: P3 | null = null;
  private away: P3 | null = null;
  private planAt = -Infinity;
  private orbit = 0;
  /** v posledním kroku narazil do pancíře */
  private stuck = false;
  /** sraz útočníků před pevností: od kdy čeká, jestli už je po něm */
  private rallyAt = 0;
  private rallied = false;
  private aim: P3 = { x: 0, y: 0, z: 0 };
  private tmp: P3 = { x: 0, y: 0, z: 0 };

  constructor(readonly id: number, readonly name: string, public team: 1 | 2, private rand: () => number) {
    this.orbit = rand() * Math.PI * 2;
  }

  /** Návrat do hry u týmového spawnu (stejné místo jako u hráčů) */
  spawn(w: BotWorld, slot: number, seed: number): void {
    let sp: { x: number; y: number; z: number; yaw: number };
    if (w.arena) sp = arenaSpawn(w.arena.isl[this.team - 1], w.arena.isl[2 - this.team], slot);
    else {
      const home = cachedIsland(0, 0, seed)!;
      const s = frameSpawn(home, home.x + (this.team === 1 ? -1000 : 1000), home.z);
      sp = { ...s, z: s.z + (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 15 };
    }
    this.pos.x = sp.x; this.pos.y = sp.y; this.pos.z = sp.z;
    this.fwd.x = Math.sin(sp.yaw); this.fwd.y = 0; this.fwd.z = Math.cos(sp.yaw);
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.entry = this.exit = this.away = null;
    this.dashing = false;
    this.rallied = false;
    this.rallyAt = 0;
    this.tank = 1;
  }

  private job(w: BotWorld, mates: readonly BotShip[]): Job {
    if (w.mode === 'defense') return 'guard';   // Obrana ostrova: všichni hlídají jádro
    if (w.mode === 'fight' || !w.arena) return 'hunt';
    const attack = w.mode === 'siege' && w.def !== this.team;
    if (w.mode === 'siege') {
      if (!attack) return this.role === ROLE_SUB ? 'build' : 'guard';
      return this.role === ROLE_SPACE ? 'drill' : 'run';
    }
    // CTF: stavitel brání, ženista vrtá, první stíhačka útočí, další hlídá
    if (this.role === ROLE_SUB) return 'build';
    if (this.role === ROLE_SPACE) return 'drill';
    const first = mates.filter((m) => m.role === ROLE_FIGHTER).sort((a, b) => a.id - b.id)[0];
    return !first || first.id === this.id ? 'run' : 'guard';
  }

  /** Jeden krok bota: rozhodnutí, let, střelba */
  step(w: BotWorld, t: BotTerrain, acts: BotActs, dt: number): void {
    this.fire = 0;
    if (!this.alive) return;
    const ships = w.ships, mates = ships.filter((s) => s.team === this.team);
    const enemies = ships.filter((s) => s.team !== this.team && s.alive);
    const job = this.job(w, mates);
    const a = w.arena;
    // vlajka, kterou útočím, a vlastní (kterou bráním); v Obléhání je jen jedna
    const theirs = a ? w.flags.find((f) => f.team !== this.team) ?? null : null;
    const ours = a ? w.flags.find((f) => f.team === this.team) ?? null : null;
    const carrying = !!a && w.flags.some((f) => f.s === 1 && f.by === this.id);
    const live = w.now >= w.play && w.now < w.rend;
    let goal: P3 | null = null, face: P3 | null = null, hover = this.role !== ROLE_FIGHTER, drill: P3 | null = null;
    let target: BotShip | null = null;

    if (carrying && a) {
      // s vlajkou: z pevnosti ven, kudy přišel, pak kus od ní a nad ni, pak domů k vlastní tyči
      const fort = a.spot[2 - this.team];
      // cestu ven mezitím zavřel stavitel: jiný průchod (jinak ženista vrtá, viz stuck)
      if (this.exit && w.now - this.planAt >= BOTS.PLAN_MS && !pathClear(w.armor, this.pos, this.exit)) {
        this.planAt = w.now;
        const h = a.spot[this.team - 1];
        this.exit = gate(w.armor, t, fort, Math.sign(h.x - fort.x), Math.sign(h.z - fort.z), h, this.pos) ?? this.exit;
      }
      if (this.exit && dist(this.pos, this.exit) < 3) {
        const ex = this.exit.x - fort.x, ez = this.exit.z - fort.z, el = Math.hypot(ex, ez) || 1;
        this.away = { x: fort.x + ex / el * 30, y: fort.y + BOTS.SHELL2 + 14, z: fort.z + ez / el * 30 };
        this.exit = null;
      }
      if (this.away && dist(this.pos, this.away) < 6) this.away = null;
      // venku z pevnosti: pomalá loď přihraje vlajku stíhačce poblíž (nese ji 40 m/s místo 15–22)
      const runner = this.role !== ROLE_FIGHTER && !this.exit
        ? mates.find((m) => m.alive && m.role === ROLE_FIGHTER && m.id !== this.id && dist(m.pos, this.pos) < BOTS.PASS_R) : undefined;
      if (runner && dist(this.pos, fort) > BOTS.ENTRY + 3) { acts.drop(this.id); this.away = null; }
      if (this.exit) goal = this.exit;
      else if (this.away) goal = this.away;
      else { goal = a.spot[this.team - 1]; hover = false; }
    } else if (ours && ours.s === 2 && (job === 'guard' || job === 'build' || dist(this.pos, ours) < 150)) {
      goal = ours;                                   // upuštěná vlastní vlajka: dotkni se jí (vrátí se)
      hover = false;
    } else if (ours && ours.s === 1 && job !== 'drill' && job !== 'run') {
      target = ships.find((s) => s.id === ours.by) ?? null;   // nosič naší vlajky: honit
    } else if (theirs && theirs.s === 1 && theirs.by !== this.id && (job === 'run' || job === 'drill')) {
      // spoluhráč nese vlajku: doprovod (střílí, co ho honí)
      // stíhačka letí k nosiči (chytí přihrávku), ostatní se drží za ním
      const c = ships.find((s) => s.id === theirs.by);
      if (c && this.role === ROLE_FIGHTER) goal = { x: c.pos.x, y: c.pos.y + 3, z: c.pos.z };
      else if (c) { goal = { x: c.pos.x - c.vel.x * 0.6, y: c.pos.y + 6, z: c.pos.z - c.vel.z * 0.6 }; hover = false; }
    } else if (theirs && theirs.s === 2 && (job === 'run' || job === 'drill') && live) {
      goal = theirs;                                 // upuštěná vlajka soupeře: seber ji
      hover = false;
    } else if (job === 'build' && a) {
      const b = this.build(w, t, a, acts, dt);
      goal = b.goal; face = b.face;
    } else if ((job === 'drill' || job === 'run') && a && theirs && live) {
      const r = this.assault(w, t, a, theirs, job);
      goal = r.goal; face = r.face; drill = r.drill; if (r.fly) hover = false;
    }
    if (!goal && !target && (job === 'guard' || job === 'build' || job === 'hunt' || job === 'run' || job === 'drill')) {
      // obrana / lov: nejbližší soupeř u vlajky (v Přestřelce kdekoli)
      // útočníci hlídají okolí vlajky soupeře, obránci své, v Přestřelce kdekoli
      const home = job === 'hunt' ? null : job === 'run' || job === 'drill' ? theirs : ours;
      const range = home ? (w.mode === 'defense' ? DEF.ENGAGE_R : BOTS.ENGAGE_R) : BOTS.HUNT_R;
      let best = Infinity;
      for (const e of enemies) {
        const d = dist(home ?? this.pos, e.pos);
        if (d < range && d < best) { best = d; target = e; }
      }
      if (!target && home) {
        // klid: kroužit kolem vlajky
        this.orbit += dt * (hover ? 0.3 : 1.1);
        const r = hover ? BOTS.GUARD_R * 0.7 : BOTS.GUARD_R;
        goal = { x: home.x + Math.sin(this.orbit) * r, y: home.y + 12, z: home.z + Math.cos(this.orbit) * r };
      } else if (!target && a && job !== 'hunt' && !live) {
        goal = { x: a.spot[this.team - 1].x, y: a.spot[this.team - 1].y + 25, z: a.spot[this.team - 1].z }; // čekání na start
      }
    }
    if (target) {
      const tp = target.pos;
      if (hover) {
        const d = dist(this.pos, tp) || 1;
        goal = { x: tp.x + (this.pos.x - tp.x) / d * BOTS.STANDOFF_GUN, y: tp.y + 8, z: tp.z + (this.pos.z - tp.z) / d * BOTS.STANDOFF_GUN };
        face = tp;
      } else goal = { x: tp.x + target.vel.x * 0.4, y: tp.y + target.vel.y * 0.4, z: tp.z + target.vel.z * 0.4 };
    }
    if (!goal) goal = { x: this.pos.x + this.fwd.x * 50, y: this.pos.y, z: this.pos.z + this.fwd.z * 50 };
    const speed = carrying ? CLASSES[MODES[this.role]].carry : CLASSES[MODES[this.role]].speed;
    this.fly(w, t, goal, face, hover, speed, dt);
    // zavřený v pevnosti (stavitel zacelil díru) nebo před stěnou: ženista vrtá ve směru cesty
    if (this.stuck && !drill && this.role === ROLE_SPACE) {
      const gx = goal.x - this.pos.x, gy = goal.y - this.pos.y, gz = goal.z - this.pos.z, gl = len(gx, gy, gz) || 1;
      drill = { x: this.pos.x + gx / gl * 4, y: this.pos.y + gy / gl * 4, z: this.pos.z + gz / gl * 4 };
    }
    // zbraně: vrták na pevnost, jinak kanón na soupeře v kuželu před nosem
    this.drillStep(drill, w, acts, dt);
    if (!this.drilling) this.gun(w, enemies, acts, dt);
  }

  /** Stavitel: plát z plánu, kde chybí pancíř; jinak oprava poškozeného; zásobník a cooldown jako hráč */
  private planCache: { arena: Arena; team: number; list: PlanPlate[] } | null = null;
  private build(w: BotWorld, t: BotTerrain, a: Arena, acts: BotActs, dt: number): { goal: P3 | null; face: P3 | null } {
    if (this.planCache?.arena !== a || this.planCache.team !== this.team) this.planCache = { arena: a, team: this.team, list: fortPlan(a, this.team, t) };
    this.buildCd -= dt;
    const mag = w.mag(this.id);
    const canBuild = !w.ot && w.now >= w.start && w.now < w.rend;
    let want: PlanPlate | null = null, repair: P3 | null = null;
    for (const p of this.planCache.list) {
      let missing = 0, hurt = 0;
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
        const x = p.axis === 0 ? p.x : p.x + u, y = p.axis === 1 ? p.y : p.y + (p.axis === 0 ? u : v), z = p.axis === 2 ? p.z : p.z + v;
        const c = w.armor.get(cellKey(x, y, z));
        if (!c || c.team !== this.team) missing++;
        else if (c.l < 3) hurt++;
      }
      if (missing) { want = p; break; }
      if (hurt && !repair) repair = p;
    }
    const p = want ?? (repair as PlanPlate | null);
    if (!p || !canBuild) return { goal: null, face: null };
    const spot = { x: p.x + p.n.x * BOTS.BUILDER_GAP, y: p.y + p.n.y * BOTS.BUILDER_GAP + (p.n.y ? 0 : 3), z: p.z + p.n.z * BOTS.BUILDER_GAP };
    if (dist(this.pos, p) <= BUILD.REACH + 4 && this.buildCd <= 0) {
      if (want && mag >= 1) { acts.edit(this.id, plateOp(p.x, p.y, p.z, p.axis)); this.buildCd = BUILD.COOLDOWN; }
      else if (!want && mag >= BUILD.REPAIR_COST) { acts.edit(this.id, repairOp(p.x, p.y, p.z, BUILD.REPAIR_R)); this.buildCd = BUILD.COOLDOWN; }
    }
    return { goal: spot, face: p };
  }

  /**
   * Útok na pevnost: najdi volnou cestu k vlajce (strany a vrch pevnosti,
   * místo průrazu). Volná → vlétni (6DoF a ponorka; stíhačka jen k vlajce
   * bez pancíře kolem). Jinak ženista vrtá stěnu k soupeři, běžec loví obránce.
   */
  private assault(w: BotWorld, t: BotTerrain, a: Arena, fl: BotFlag, job: Job): { goal: P3 | null; face: P3 | null; drill: P3 | null; fly?: boolean } {
    const F = { x: fl.x, y: fl.y, z: fl.z };
    // strana k útočníkům (od vlajky k jejich ostrovu)
    const home = a.spot[this.team - 1];
    let nx = home.x - F.x, nz = home.z - F.z;
    if (Math.abs(nx) >= Math.abs(nz)) { nx = Math.sign(nx); nz = 0; } else { nz = Math.sign(nz); nx = 0; }
    const wall = { x: F.x + nx * BOTS.SHELL, y: F.y + 1, z: F.z + nz * BOTS.SHELL };
    // sraz: na pevnost se jde aspoň ve dvou (sám ženista nebo běžec padne dřív, než něco udělá)
    if (!this.rallied && fl.s === 0) {
      const hx = home.x - F.x, hz = home.z - F.z, hl = Math.hypot(hx, hz) || 1;
      const R = { x: F.x + hx / hl * BOTS.RALLY, y: F.y + 30, z: F.z + hz / hl * BOTS.RALLY };
      const mates = w.ships.filter((m) => m.team === this.team && m.alive && m.id !== this.id);
      // na srazu všichni živí spoluhráči (kdo už je u pevnosti, na toho se nečeká), nejdéle RALLY_WAIT
      const away = mates.filter((m) => dist(m.pos, R) >= 70 && dist(m.pos, F) > BOTS.RALLY - 60).length;
      if (dist(this.pos, R) < 40 && !this.rallyAt) this.rallyAt = w.now;
      if ((this.rallyAt && (!away || w.now - this.rallyAt >= BOTS.RALLY_WAIT)) || dist(this.pos, F) < BOTS.RALLY - 60) this.rallied = true;
      else return { goal: R, face: F, drill: null, fly: true };
    }
    const canEnter = this.role !== ROLE_FIGHTER || !armorNear(w.armor, F.x, F.y, F.z, BOTS.SHELL2 + 3);
    if (canEnter && fl.s === 0) {
      // vlet: dokud je cesta k vlajce volná (stavitel díru mezitím mohl zacelit)
      if (this.dashing && pathClear(w.armor, this.pos, F)) return { goal: F, face: F, drill: null };
      this.dashing = false;
      if (w.now - this.planAt >= BOTS.PLAN_MS) {
        this.planAt = w.now;
        this.entry = null;
        this.entry = gate(w.armor, t, F, nx, nz, this.pos, null);
      }
      if (this.entry) {
        if (dist(this.pos, this.entry) < 3) { this.dashing = true; this.exit = this.entry; return { goal: F, face: F, drill: null }; }
        return { goal: this.entry, face: F, drill: null, fly: dist(this.pos, this.entry) > 60 };
      }
    } else { this.dashing = false; this.entry = null; }
    // u pevnosti víc obránců: nejdřív je sestřelit (při vrtání se nestřílí), vrtat až v okně do jejich návratu
    const near = (team: boolean): number => w.ships.filter((s) => (s.team === this.team) === team && s.alive && dist(s.pos, F) < BOTS.CLEAR_R).length;
    const guards = near(false);
    if (job === 'drill' && (guards <= BOTS.DRILL_GUARDS || guards < near(true))) {
      // ženista: na místo před stěnou, vrtá s rozptylem kolem průrazu
      const side = Math.sin(w.now / 1000 * 1.3 + this.id) * BOTS.WEAVE;
      const spot = { x: wall.x + nx * BOTS.STANDOFF - nz * side, y: wall.y + 2, z: wall.z + nz * BOTS.STANDOFF + nx * side };
      const near = dist(this.pos, spot) < 6;
      return { goal: spot, face: wall, drill: near ? wall : null, fly: dist(this.pos, spot) > 60 };
    }
    return { goal: null, face: null, drill: null };
  }

  /** Let k cíli: otáčení omezenou rychlostí, nad terénem, pancířem neproletí */
  private fly(w: BotWorld, t: BotTerrain, goal: P3, face: P3 | null, hover: boolean, speed: number, dt: number): void {
    const p = this.pos;
    this.stuck = false;
    let dx = goal.x - p.x, dz = goal.z - p.z;
    const hd = Math.hypot(dx, dz);
    let gy = goal.y;
    // na cestě nad terénem (výhled dopředu); u cíle smí níž
    if (hd > 40) {
      let need = t.ground(p.x, p.z) + BOTS.CLEAR;
      for (const L of BOTS.LOOK) if (L < hd) need = Math.max(need, t.ground(p.x + dx / hd * L, p.z + dz / hd * L) + BOTS.CLEAR);
      if (gy < need) gy = need;
    }
    let dy = gy - p.y;
    // k cíli přes pevnost zvenku: nejdřív nad ni (pancíř se obletí shora); zevnitř ven jen vrtákem
    const fort = w.arena?.spot.find((s) => Math.hypot(s.x - p.x, s.z - p.z) < 60) ?? null;
    const ahead = Math.min(30, len(dx, gy - p.y, dz)) / (len(dx, gy - p.y, dz) || 1);
    if (fort && dist(p, fort) > BOTS.SHELL2 + 2 && w.armor.size
      && !pathClear(w.armor, p, { x: p.x + dx * ahead, y: p.y + (gy - p.y) * ahead, z: p.z + dz * ahead })) {
      const over = fort.y + BOTS.SHELL2 + 10;
      if (p.y < over - 3) { dx = 0; dz = 0; dy = over - p.y; } else dy = over - p.y;
    }
    const d = len(dx, dy, dz) || 1;
    const ux = dx / d, uy = dy / d, uz = dz / d;
    const turn = BOTS.TURN[this.role] * dt;
    if (this.role === ROLE_FIGHTER || !hover) {
      // stíhačka (a kdo spěchá): nos k cíli, letí, kam míří
      rotateToward(this.fwd, ux, uy, uz, turn);
      const v = this.role === ROLE_FIGHTER ? speed : Math.min(speed, Math.max(4, d * 1.5));
      this.vel.x = this.fwd.x * v; this.vel.y = this.fwd.y * v; this.vel.z = this.fwd.z * v;
    } else {
      // ponorka a 6DoF: rychlost k cíli (zpomalí u něj), nos na cíl střelby / stavby
      const want = Math.min(speed, d * 1.2), acc = BOTS.ACCEL * dt;
      const tx = ux * want - this.vel.x, ty = uy * want - this.vel.y, tz = uz * want - this.vel.z, tl = len(tx, ty, tz);
      const k = tl > acc ? acc / tl : 1;
      this.vel.x += tx * k; this.vel.y += ty * k; this.vel.z += tz * k;
      const fc = face ?? (want > 2 ? { x: p.x + ux, y: p.y + uy, z: p.z + uz } : null);
      if (fc) {
        const fx = fc.x - p.x, fy = fc.y - p.y, fz = fc.z - p.z, fl = len(fx, fy, fz) || 1;
        rotateToward(this.fwd, fx / fl, fy / fl, fz / fl, turn);
      }
    }
    const nx = p.x + this.vel.x * dt, nz = p.z + this.vel.z * dt;
    let ny = p.y + this.vel.y * dt;
    const g = t.ground(nx, nz) + BOTS.GROUND_MIN;
    if (ny < g) { ny = g; if (this.vel.y < 0) this.vel.y = 0; }
    if (w.arena && armorNear(w.armor, nx, ny, nz, SHIP_RADIUS + 0.5) && !armorNear(w.armor, p.x, p.y, p.z, SHIP_RADIUS + 0.5)) {
      // pancíř: stát (stíhačka se zvedne; ženista si cestu provrtá)
      this.stuck = true;
      this.vel.x = this.vel.z = 0;
      this.vel.y = this.role === ROLE_FIGHTER ? 8 : 0;
      p.y += this.vel.y * dt;
      return;
    }
    p.x = nx; p.y = ny; p.z = nz;
  }

  /** Vrták: dávky jako Weapons (nádrž 2,2 s, nabíjení po pauze); zásah = první pancíř na paprsku */
  private drillStep(at: P3 | null, w: BotWorld, acts: BotActs, dt: number): void {
    const want = !!at && (this.drilling ? this.tank > 0 : this.tank >= Math.max(WEAPON.DRILL_MIN, 0.95));
    this.drilling = want;
    if (!want || !at) {
      if (this.drillCd < 0) this.drillCd = 0;
      this.drillIdle += dt;
      if (this.drillIdle >= WEAPON.DRILL_DELAY) this.tank = Math.min(1, this.tank + WEAPON.DRILL_RECHARGE * dt);
      return;
    }
    this.drillIdle = 0;
    this.tank = Math.max(0, this.tank - WEAPON.DRILL_DRAIN * dt);
    this.fire = 2;
    this.drillCd -= dt;
    while (this.drillCd <= 0) {
      this.drillCd += WEAPON.DRILL_COOLDOWN;
      // náhodný bod v kruhu kolem místa průrazu (rozptyl ruky jako v měření M6)
      const r = BOTS.SCATTER * Math.sqrt(this.rand()), ang = this.rand() * Math.PI * 2;
      const fx = at.x - this.pos.x, fz = at.z - this.pos.z, fl = Math.hypot(fx, fz) || 1;
      this.aim.x = at.x + (-fz / fl) * Math.cos(ang) * r; this.aim.y = at.y + Math.sin(ang) * r; this.aim.z = at.z + (fx / fl) * Math.cos(ang) * r;
      const c = armorRay(w.armor, this.pos, this.aim, this.tmp);
      if (c && c.team !== this.team) acts.edit(this.id, degradeOp(this.tmp.x, this.tmp.y, this.tmp.z, BUILD.DEGRADE_R));
    }
  }

  /** Kanón: soupeř v kuželu před nosem a v dostřelu, pancíř mezi nimi ne; zásah s pravděpodobností */
  private gun(w: BotWorld, enemies: readonly BotShip[], acts: BotActs, dt: number): void {
    this.gunCd -= dt;
    let best: BotShip | null = null, bd = Infinity;
    for (const e of enemies) {
      const dx = e.pos.x - this.pos.x, dy = e.pos.y - this.pos.y, dz = e.pos.z - this.pos.z, d = len(dx, dy, dz);
      if (d > BOTS.GUN_RANGE || d < 1 || d >= bd) continue;
      const cos = (dx * this.fwd.x + dy * this.fwd.y + dz * this.fwd.z) / d;
      if (cos < Math.cos(BOTS.GUN_CONE)) continue;
      best = e; bd = d;
    }
    const blocked = !!best && w.armor.size > 0 && !!armorRay(w.armor, this.pos, best.pos, this.tmp) && dist(this.pos, this.tmp) < bd;
    if (!best || blocked) { if (this.gunCd < 0) this.gunCd = 0; return; }
    this.fire = 1;
    while (this.gunCd <= 0) {
      this.gunCd += WEAPON.COOLDOWN;
      if (w.now < best.protect) continue;
      let pHit = BOTS.GUN_P_NEAR + (BOTS.GUN_P_FAR - BOTS.GUN_P_NEAR) * (bd / BOTS.GUN_RANGE);
      if (len(best.vel.x, best.vel.y, best.vel.z) > 30) pHit *= BOTS.GUN_P_FAST;
      if (this.rand() < pHit) acts.shoot(this.id, best.id);
    }
  }
}

/** Otočí jednotkový vektor v ke směru (x, y, z) nejvýš o úhel max */
function rotateToward(v: P3, x: number, y: number, z: number, max: number): void {
  const cos = Math.max(-1, Math.min(1, v.x * x + v.y * y + v.z * z)), ang = Math.acos(cos);
  if (ang <= max || ang < 1e-6) { v.x = x; v.y = y; v.z = z; return; }
  const k = max / ang;
  v.x += (x - v.x) * k; v.y += (y - v.y) * k; v.z += (z - v.z) * k;
  const l = len(v.x, v.y, v.z) || 1;
  v.x /= l; v.y /= l; v.z /= l;
}
