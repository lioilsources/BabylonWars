// Aréna pro týmové módy s vlajkou (Obléhání, CTF): ze seedu dva ostrovy podobné
// velikosti 680–1 020 m od sebe a aspoň jeden ostrov mezi nimi. Čistá funkce
// seedu — místnost i klienti dostanou stejnou arénu. Vlajka stojí na vrcholu.

import { solidAtWorld } from '../gen/generator';
import { cachedIsland, frameSpawn, yExtents, type Island } from '../gen/islands';

export const ARENA = {
  DIST_MIN: 680,       // m mezi středy ostrovů…
  DIST_MAX: 1020,      // …(stíhačka 17–25 s, ponorka 35–50 s)
  SIZE_RATIO: 0.7,     // menší ostrov aspoň 70 % poloměru většího
  SEARCH: 6,           // buněk od domova na každou stranu
  FLAG_LIFT: 3,        // vlajka tolik m nad skálou
} as const;

export interface ArenaIsland { x: number; y: number; z: number; r: number }
export interface ArenaSpot { x: number; y: number; z: number }
export interface Arena {
  /** ostrov týmu 1 a týmu 2 */
  isl: [ArenaIsland, ArenaIsland];
  /** místo vlajky na vrcholu ostrova týmu 1 a 2 */
  spot: [ArenaSpot, ArenaSpot];
}

/** Ostrov mezi a, b: střed v prostřední polovině spojnice a do 250 m od ní */
function between(a: Island, b: Island, c: Island): boolean {
  const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
  const t = ((c.x - a.x) * dx + (c.z - a.z) * dz) / l2;
  if (t < 0.25 || t > 0.75) return false;
  const px = a.x + dx * t - c.x, pz = a.z + dz * t - c.z;
  return Math.hypot(px, pz) < 250;
}

/** Vrchol ostrova: první skála shora ve sloupci nad středem */
export function flagSpot(isl: ArenaIsland & { up: number; down: number }, seed: number): ArenaSpot {
  const x = Math.round(isl.x), z = Math.round(isl.z);
  for (let y = Math.ceil(isl.y + isl.up); y >= Math.floor(isl.y - isl.down); y--)
    if (solidAtWorld(x, y, z, seed)) return { x, y: y + 1 + ARENA.FLAG_LIFT, z };
  return { x, y: Math.round(isl.y), z };
}

export function pickArena(seed: number): Arena {
  const list: Island[] = [];
  const n = ARENA.SEARCH;
  for (let cx = -n; cx <= n; cx++) for (let cz = -n; cz <= n; cz++) {
    const isl = cachedIsland(cx, cz, seed);
    if (isl) list.push(isl);
  }
  // nejbližší vyhovující dvojice k domovu (střed spojnice); pak s volnějšími pravidly
  for (const strict of [true, false]) {
    let best: [Island, Island] | null = null, bestD = Infinity;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      const lo = strict ? ARENA.DIST_MIN : ARENA.DIST_MIN * 0.7, hi = strict ? ARENA.DIST_MAX : ARENA.DIST_MAX * 1.3;
      if (d < lo || d > hi) continue;
      if (Math.min(a.radius, b.radius) < ARENA.SIZE_RATIO * Math.max(a.radius, b.radius) && strict) continue;
      if (strict && !list.some((c) => c !== a && c !== b && between(a, b, c))) continue;
      const m = Math.hypot((a.x + b.x) / 2, (a.z + b.z) / 2);
      if (m < bestD) { bestD = m; best = a.x < b.x || (a.x === b.x && a.z < b.z) ? [a, b] : [b, a]; }
    }
    if (best) return arenaOf(best[0], best[1], seed);
  }
  // seed bez vhodné dvojice (nepravděpodobné): domov a nejvzdálenější ostrov v dosahu
  const home = cachedIsland(0, 0, seed)!;
  const far = list.filter((o) => o !== home).sort((p, q) => Math.hypot(q.x, q.z) - Math.hypot(p.x, p.z))[0] ?? home;
  return arenaOf(home, far, seed);
}

function arenaOf(a: Island, b: Island, seed: number): Arena {
  const one = (i: Island): [ArenaIsland, ArenaSpot] => {
    const [up, down] = yExtents(i);
    const ai = { x: i.x, y: i.y, z: i.z, r: i.radius };
    return [ai, flagSpot({ ...ai, up, down }, seed)];
  };
  const [ia, sa] = one(a), [ib, sb] = one(b);
  return { isl: [ia, ib], spot: [sa, sb] };
}

/** Spawn týmu vedle jeho ostrova, na straně odvrácené od soupeře; slot = řada po 15 m */
export function arenaSpawn(own: ArenaIsland, other: ArenaIsland, slot: number): { x: number; y: number; z: number; yaw: number } {
  const ox = own.x - (other.x - own.x), oz = own.z - (other.z - own.z);
  const sp = frameSpawn({ x: own.x, y: own.y, z: own.z, radius: own.r } as Island, ox, oz);
  // řada kolmo ke směru k soupeři
  const dx = other.x - own.x, dz = other.z - own.z, l = Math.hypot(dx, dz) || 1;
  const side = (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 15;
  return { x: sp.x + (-dz / l) * side, y: sp.y, z: sp.z + (dx / l) * side, yaw: Math.atan2(dx, dz) };
}
