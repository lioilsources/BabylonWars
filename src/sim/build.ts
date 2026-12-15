// Stavěč (M6 plánu 01): stavitel (ponorka) přichytí plát pancíře 3×3×1 kolmo
// na pohled k mřížce, nebo míří na pancíř a opraví ho. Jediný zdroj hodnot
// opevnění; pravidla stavby kontroluje klient (hláška) i místnost (rozhoduje).
import { armorLevel, isArmor, sphereCells } from '../voxel/armor';
import { raycast, newHit } from '../voxel/raycast';
import { NODE_WALKABLE } from '../voxel/registry';
import { arenaSpawn, type Arena } from './arena';

export const BUILD = {
  MAG: 12,             // plátů v zásobníku…
  REFILL_MS: 2500,     // …+1 za 2,5 s
  COOLDOWN: 1,         // s mezi pláty a opravami při drženém tlačítku (měření M6: obrana drží 1 na 1, ne 2 na 1)
  REACH: 14,           // m dosah stavěče
  FLAG_MAX: 80,        // stavět jde do 80 m od vlastní vlajky…
  FLAG_MIN: 5,         // …ne blíž než 5 m k ní…
  SPAWN_MIN: 12,       // …a 12 m ke spawnu
  SPAWN_SLOTS: 8,      // kolik míst v řadě spawnu se hlídá
  TEAM_CAP: 400,       // plátů na tým za zápas
  REPAIR_COST: 0.5,    // oprava stojí půl plátu
  REPAIR_R: 2,         // m kolem zásahu stavěče
  DEGRADE_R: 1.5,      // vrták sníží úroveň pancíře do 1,5 m
  DECAY_MS: 20_000,    // v prodloužení pancíř každých 20 s zeslábne o úroveň
  // radar na dohled: soupeř je na radaru a mapě, jen když je do SIGHT_R od někoho z týmu…
  SIGHT_R: 250,
  // …nebo do TOWER_R od radarové věže týmu (stavitel, jedna na tým)
  TOWER_R: 300,
  TOWER_HP: 60,
  TOWER_COST: 4,       // plátů ze zásobníku
  TOWER_HEIGHT: 8,     // m stožár; zásah = koule kolem středu
  TOWER_HIT_R: 3,
  TOWER_COOLDOWN: 1,   // s mezi pokusy o stavbu věže
  // ponorka léčí spoluhráče do HEAL_R, HEAL_HP bodů trupu za sekundu
  HEAL_R: 15,
  HEAL_HP: 5,
} as const;

export type BuildAim =
  | { kind: 'plate'; x: number; y: number; z: number; axis: number }
  | { kind: 'repair'; x: number; y: number; z: number };

const hit = newHit();

/**
 * Kam stavěč míří z bodu o ve směru d: na poškozený pancíř → oprava, na terén
 * nebo celý pancíř → plát v buňce před zasaženou plochou (dotýká se jí), kolmo
 * na převažující osu pohledu. Nic v dosahu → null (plát nesmí viset ve vzduchu).
 */
export function aimBuild(nodeAt: (x: number, y: number, z: number) => number,
  ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): BuildAim | null {
  raycast((x, y, z) => NODE_WALKABLE[nodeAt(x, y, z)] === 1, ox, oy, oz, dx, dy, dz, BUILD.REACH, hit);
  if (!hit.hit) return null;
  // výstřel zevnitř terénu nemá plochu
  const face = hit.nx !== 0 || hit.ny !== 0 || hit.nz !== 0;
  if (isArmor(nodeAt(hit.x, hit.y, hit.z))) {
    const l = Math.hypot(dx, dy, dz) || 1;
    const x = ox + dx / l * hit.t, y = oy + dy / l * hit.t, z = oz + dz / l * hit.t;
    // poškozený pancíř v dosahu opravy → oprava; celý pancíř → další plát
    // přichycený k jeho ploše (záplata přes díru, druhá vrstva stěny)
    let damaged = false;
    sphereCells(x, y, z, BUILD.REPAIR_R, (cx, cy, cz) => { const a = armorLevel(nodeAt(cx, cy, cz)); if (a && a < 3) damaged = true; });
    if (damaged || !face) return { kind: 'repair', x, y, z };
  }
  if (!face) return null;
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
  const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  return { kind: 'plate', x: hit.x + hit.nx, y: hit.y + hit.ny, z: hit.z + hit.nz, axis };
}

type P3 = { x: number; y: number; z: number };

/**
 * Radar na dohled: bod p je vidět, když je do SIGHT_R od někoho z týmu
 * (mates = pozice živých lodí týmu), nebo do TOWER_R od radarové věže týmu
 */
export function inSight(p: P3, mates: Iterable<P3>, tower: P3 | null): boolean {
  if (tower && Math.hypot(p.x - tower.x, p.y - tower.y, p.z - tower.z) <= BUILD.TOWER_R) return true;
  for (const q of mates) if (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= BUILD.SIGHT_R) return true;
  return false;
}

export type BuildDeny = 'far' | 'flag' | 'spawn';

const spawns = new WeakMap<Arena, { x: number; y: number; z: number }[][]>();
/** místa spawnu obou týmů (frameSpawn hledá povrch, proto jednou na arénu) */
function spawnsOf(arena: Arena): { x: number; y: number; z: number }[][] {
  let s = spawns.get(arena);
  if (!s) {
    s = [0, 1].map((i) => Array.from({ length: BUILD.SPAWN_SLOTS }, (_, k) => arenaSpawn(arena.isl[i], arena.isl[1 - i], k)));
    spawns.set(arena, s);
  }
  return s;
}

/** Pravidla místa stavby v zápase o vlajku (tým 1 | 2); null = smí */
export function buildRule(arena: Arena, team: 1 | 2, x: number, y: number, z: number): BuildDeny | null {
  const f = arena.spot[team - 1];
  const d = Math.hypot(x - f.x, y - f.y, z - f.z);
  if (d > BUILD.FLAG_MAX) return 'far';
  if (d < BUILD.FLAG_MIN) return 'flag';
  for (const sp of spawnsOf(arena)[team - 1])
    if (Math.hypot(x - sp.x, y - sp.y, z - sp.z) < BUILD.SPAWN_MIN) return 'spawn';
  return null;
}
