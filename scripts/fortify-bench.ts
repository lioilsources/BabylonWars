// Měření opevnění (akceptace M6, plán 01 §7.2): stěna z pancíře na rovné
// skále, ženista ji vrtá skutečnými zbraněmi (Weapons) a operacemi pancíře
// (net/edits.ts), stavitel ji opravuje skutečným stavěčem (aimBuild).
// Spouští ho test/fortify.test.ts (meze) a `npx tsx scripts/fortify-bench.ts`
// (tabulka čísel). Hráče to nenahradí: ženista tu stojí a míří s rozptylem,
// stavitel vidí celou stěnu a volí nejlepší zásah; nikdo nestřílí na lodě.
import { pathToFileURL } from 'node:url';
import { Rng } from '../src/gen/features';
import { applyOp, degradeOp, plateOp, repairOp, type EditOp } from '../src/net/edits';
import { aimBuild, BUILD } from '../src/sim/build';
import { TICK_DT } from '../src/sim/constants';
import { createShip, type ShipState } from '../src/sim/flight';
import { qlookRotation, vec3, type Vec3 } from '../src/sim/math';
import { SHIP_RADIUS } from '../src/sim/sim';
import type { SimEvent } from '../src/sim/tricks';
import { WEAPON, Weapons } from '../src/sim/weapons';
import { ARMOR_3, armorLevel, isArmor } from '../src/voxel/armor';
import { AIR, nodeId, NODE_WALKABLE } from '../src/voxel/registry';
import { newSweep, sweepSphere } from '../src/voxel/sweep';

const STONE = nodeId('dw_nodes:stone');
/** kolik buněk před stěnou se ještě počítá do její tloušťky (záplaty na záplatách) */
const FRONT = 6;

/** buňka → číslo (stěna je malá, ±500 m stačí) */
const key = (x: number, y: number, z: number): number => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);

/** Stěna: x −HALF…HALF, y 1…TOP, vrstvy z = 0, 1 (útočník je na straně z < 0); skála y ≤ 0 */
export const WALL = { HALF: 4, TOP: 9, LAYERS: 2 } as const;

/** Svět stěny: změny v mapě, jinde skála pod nulou a vzduch nad ní */
export class WallWorld {
  private cells = new Map<number, number>();
  constructor(layers: number = WALL.LAYERS) {
    for (let z = 0; z < layers; z++)
      for (let y = 1; y <= WALL.TOP; y++) for (let x = -WALL.HALF; x <= WALL.HALF; x++) this.set(x, y, z, ARMOR_3);
  }
  nodeAt = (x: number, y: number, z: number): number => this.cells.get(key(x, y, z)) ?? (y <= 0 ? STONE : AIR);
  solid = (x: number, y: number, z: number): boolean => NODE_WALKABLE[this.nodeAt(x, y, z)] === 1;
  set(x: number, y: number, z: number, id: number): void { this.cells.set(key(x, y, z), id); }
  /** použije operaci; vrátí počet buněk pancíře, které zmizely */
  apply(op: EditOp): number {
    const res = applyOp(this, op);
    for (let i = 0; i < res.batch.length; i += 4) this.set(res.batch[i], res.batch[i + 1], res.batch[i + 2], res.batch[i + 3]);
    return res.removed.length / 4;
  }
  /**
   * Zkusmo: o kolik by operace zmenšila deficit (stěnu nezmění); malý díl
   * navíc za každou obnovenou úroveň, ať stavitel opraví i poškozený pancíř
   * za záplatou (jinak by mu oprava zakryla místo pro další plát)
   */
  gain(op: EditOp): number {
    const res = applyOp(this, op), old: [number, number, number, number][] = [];
    const before = this.deficit();
    let levels = 0;
    for (let i = 0; i < res.batch.length; i += 4) {
      const [x, y, z] = [res.batch[i], res.batch[i + 1], res.batch[i + 2]];
      const id = this.nodeAt(x, y, z);
      if (isArmor(id)) levels += armorLevel(res.batch[i + 3]) - armorLevel(id);
      old.push([x, y, z, id]);
      this.set(x, y, z, res.batch[i + 3]);
    }
    const after = this.deficit();
    for (const [x, y, z, id] of old.reverse()) this.set(x, y, z, id);
    return before - after + 0.05 * Math.max(0, levels);
  }
  /**
   * Chybějící pancíř: pro každý sloupec stěny (x, y) součet úrovní ve směru z
   * (−FRONT…3, záplaty před stěnou se počítají), deficit = co chybí do dvou plných vrstev
   */
  deficit(): number {
    let d = 0;
    for (let y = 1; y <= WALL.TOP; y++) for (let x = -WALL.HALF; x <= WALL.HALF; x++) {
      let t = 0;
      for (let z = -FRONT; z <= 3; z++) t += armorLevel(this.nodeAt(x, y, z));
      d += Math.max(0, 3 * WALL.LAYERS - t);
    }
    return d;
  }
  /** Proletí loď (koule SHIP_RADIUS) stěnou kolmo, celá pod jejím vrcholem a mezi kraji? */
  passable(): boolean {
    const sw = newSweep(), r = SHIP_RADIUS, lim = WALL.HALF + 0.5 - r;
    for (let y = 0.5 + r + 0.25; y <= WALL.TOP + 0.5 - r; y += 0.25)
      for (let x = -lim; x <= lim; x += 0.25)
        if (!sweepSphere(this.solid, x, y, -FRONT - 2, x, y, 5, r, 0.5, sw).hit) return true;
    return false;
  }
}

/** Ženista před stěnou: drží spoušť, dokud nádrž nevyprázdní, pak čeká na plnou */
class Driller {
  readonly w = new Weapons();
  readonly s: ShipState;
  readonly ev: SimEvent[] = [];
  shots = 0;
  /** kolik nádrží začal vyprazdňovat */
  tanks = 0;
  private holding = false;
  private dir = vec3();
  constructor(pos: Vec3, private aimR: number, private rng: Rng, private aimY = WALL.TOP / 2 + 0.5) {
    this.s = createShip(pos, 0, 'space');
    this.w.setTools(['gun', 'drill']);
    this.w.cycle();
  }
  /** jeden tick; vrátí true, když v něm zmizel pancíř */
  tick(world: WallWorld): boolean {
    let broke = false;
    this.w.step(TICK_DT, world.solid, this.ev);
    if (!this.holding && this.w.drill >= 1) { this.holding = true; this.tanks++; }
    if (this.holding && this.w.drill <= 0) this.holding = false;
    // každý tick jiný bod v kruhu aimR kolem středu díry (hráč „krouží“ nosem)
    const a = this.rng.next() * Math.PI * 2, rr = this.aimR * Math.sqrt(this.rng.next());
    const p = this.s.pos;
    this.dir.x = Math.cos(a) * rr - p.x; this.dir.y = this.aimY + Math.sin(a) * rr - p.y; this.dir.z = -0.5 - p.z;
    const l = Math.hypot(this.dir.x, this.dir.y, this.dir.z);
    this.dir.x /= l; this.dir.y /= l; this.dir.z /= l;
    qlookRotation(this.s.att, this.dir, vec3(0, 1, 0));
    this.w.trigger(this.holding, this.s, TICK_DT, this.ev);
    for (const e of this.ev) {
      if (e.type === 'shot') this.shots++;
      if (e.type !== 'impact' || e.r < WEAPON.DRILL_RADIUS) continue;
      // jako hra (main.ts boreTunnel): pancíř → sníží úroveň do DEGRADE_R
      if (!isArmor(world.nodeAt(Math.round(e.x + e.dx * 0.3), Math.round(e.y + e.dy * 0.3), Math.round(e.z + e.dz * 0.3)))) continue;
      if (world.apply(degradeOp(e.x + e.dx * 0.5, e.y + e.dy * 0.5, e.z + e.dz * 0.5, BUILD.DEGRADE_R))) broke = true;
    }
    this.ev.length = 0;
    return broke;
  }
}

/** Stavitel před stěnou: stavěč s cooldownem a zásobníkem, míří tam, kde nejvíc pomůže */
class Builder {
  mag: number = BUILD.MAG;
  plates = 0; repairs = 0;
  private cd = 0;
  constructor(private pos: Vec3) {}
  tick(world: WallWorld): void {
    this.mag = Math.min(BUILD.MAG, this.mag + TICK_DT * 1000 / BUILD.REFILL_MS);
    this.cd -= TICK_DT;
    if (this.cd > 0 || this.mag < BUILD.REPAIR_COST || !world.deficit()) return;
    const p = this.pos;
    let best: EditOp | null = null, bestV = 0, bestCost = 0;
    for (let y = 0.5; y <= WALL.TOP + 0.5; y += 0.5) for (let x = -WALL.HALF - 0.5; x <= WALL.HALF + 0.5; x += 0.5) {
      const aim = aimBuild(world.nodeAt, p.x, p.y, p.z, x - p.x, y - p.y, -0.5 - p.z);
      if (!aim || (aim.kind === 'plate' && Math.hypot(aim.x - p.x, aim.y - p.y, aim.z - p.z) < 3)) continue;
      const cost = aim.kind === 'plate' ? 1 : BUILD.REPAIR_COST;
      if (this.mag < cost) continue;
      const op = aim.kind === 'plate' ? plateOp(aim.x, aim.y, aim.z, aim.axis) : repairOp(aim.x, aim.y, aim.z, BUILD.REPAIR_R);
      const v = world.gain(op) / cost;
      if (v > bestV) { bestV = v; best = op; bestCost = cost; }
    }
    this.cd = BUILD.COOLDOWN;
    if (!best) return;
    world.apply(best);
    this.mag -= bestCost;
    if (bestCost === 1) this.plates++; else this.repairs++;
  }
}

export interface BreachResult { t: number; shots: number; tanks: number }

/** Jeden ženista 20 m před neopravovanou stěnou: kdy jí poprvé proletí loď */
export function breach(aimR: number, seed: number, layers: number = WALL.LAYERS, limit = 60): BreachResult | null {
  const world = new WallWorld(layers), d = new Driller(vec3(0, WALL.TOP / 2 + 0.5, -20), aimR, new Rng(seed));
  for (let i = 1; i * TICK_DT <= limit; i++)
    if (d.tick(world) && world.passable()) return { t: i * TICK_DT, shots: d.shots, tanks: d.tanks };
  return null;
}

export interface RepairResult { closed: number; full: number; plates: number; repairs: number; deficit: number }

/**
 * Díra po průrazu (ženista vrtá, dokud loď neproletí), pak stavitel 8 m před
 * stěnou se zásobníkem `mag`: za jak dlouho díru zavře (loď neprojde) a za jak
 * dlouho vrátí dvě plné vrstvy (deficit 0); −1 = nestihl do limitu
 */
export function repair(aimR: number, seed: number, mag: number = BUILD.MAG, limit = 60): RepairResult | null {
  const world = new WallWorld(), d = new Driller(vec3(0, WALL.TOP / 2 + 0.5, -20), aimR, new Rng(seed));
  for (let i = 1; ; i++) {
    if (i * TICK_DT > 60) return null;
    if (d.tick(world) && world.passable()) break;
  }
  const deficit = world.deficit();
  const b = new Builder(vec3(0, WALL.TOP / 2 + 0.5, -8));
  b.mag = mag;
  let closed = -1;
  for (let i = 1; i * TICK_DT <= limit; i++) {
    b.tick(world);
    if (closed < 0 && i % 6 === 0 && !world.passable()) closed = i * TICK_DT;
    if (world.deficit() === 0) return { closed: closed < 0 ? i * TICK_DT : closed, full: i * TICK_DT, plates: b.plates, repairs: b.repairs, deficit };
  }
  return { closed, full: -1, plates: b.plates, repairs: b.repairs, deficit };
}

/** n ženistů proti jednomu staviteli u téže stěny: čas průrazu, nebo null (do limitu) */
export function duel(drillers: number, aimR: number, seed: number, limit = 60): number | null {
  const world = new WallWorld(), rng = new Rng(seed);
  const ds = Array.from({ length: drillers }, (_, k) => new Driller(vec3((k - (drillers - 1) / 2) * 6, WALL.TOP / 2 + 0.5, -20), aimR, rng));
  const b = new Builder(vec3(0, WALL.TOP / 2 + 0.5, -8));
  for (let i = 1; i * TICK_DT <= limit; i++) {
    let broke = false;
    for (const d of ds) broke = d.tick(world) || broke;
    b.tick(world);
    if (broke && world.passable()) return i * TICK_DT;
  }
  return null;
}

const median = (a: number[]): number => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const f1 = (v: number): string => v.toFixed(1);

function main(): void {
  const SEEDS = 20;
  console.log(`Průraz stěny ${2 * WALL.HALF + 1}×${WALL.TOP}, bez opravy (medián z ${SEEDS} běhů; nádrž = ${(1 / WEAPON.DRILL_DRAIN).toFixed(1)} s palby)`);
  for (const layers of [1, 2]) for (const aimR of [1, 1.5, 2, 2.5]) {
    const r = Array.from({ length: SEEDS }, (_, s) => breach(aimR, s + 1, layers)).filter((x): x is BreachResult => !!x);
    console.log(`  vrstvy ${layers}, rozptyl ${aimR} m: ${r.length}/${SEEDS} prorazí, čas ${f1(median(r.map((x) => x.t)))} s, ` +
      `výstřelů ${median(r.map((x) => x.shots))}, nádrží ${median(r.map((x) => x.tanks))}`);
  }
  console.log('Oprava díry jedním stavitelem:');
  for (const mag of [BUILD.MAG, 0]) for (const aimR of [1.5, 2.5]) {
    const r = Array.from({ length: SEEDS }, (_, s) => repair(aimR, s + 1, mag)).filter((x): x is RepairResult => !!x);
    console.log(`  zásobník ${mag}, rozptyl ${aimR} m: zavřeno ${f1(median(r.map((x) => x.closed)))} s, dvě plné vrstvy ${f1(median(r.map((x) => x.full)))} s, ` +
      `plátů ${median(r.map((x) => x.plates))}, oprav ${median(r.map((x) => x.repairs))}, deficit díry ${median(r.map((x) => x.deficit))}`);
  }
  console.log('Souboj u stěny (60 s): kolikrát útok prorazí');
  for (const n of [1, 2, 3]) for (const aimR of [1.5, 2.5]) {
    const r = Array.from({ length: SEEDS / 2 }, (_, s) => duel(n, aimR, s + 1));
    const ok = r.filter((x): x is number => x !== null);
    console.log(`  ${n} ženista/é vs 1 stavitel, rozptyl ${aimR} m: ${ok.length}/${r.length}, medián ${ok.length ? f1(median(ok)) : '–'} s`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
