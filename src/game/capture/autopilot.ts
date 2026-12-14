// Autopilot režimu natáčení (plán 04): otáčí zaměřovačem k bodu u ostrova.
// Skript tak popisuje dráhu (obleť, podleť, proleť mezi), ne páčky naslepo.
// Levotočivý systém: +X vpravo, +Y nahoru, +Z dopředu.
import { yExtents, type Island } from '../../gen/islands';
import type { ShipState } from '../../sim/flight';
import type { InputFrame } from '../../sim/input';
import { clamp, qaxis, vec3, type Vec3 } from '../../sim/math';
import { newHit, raycast, type SolidFn } from '../../voxel/raycast';

export const AUTOPILOT = {
  GAIN: 2.5,       // rad/s na rad chyby
  RATE: 1.4,       // rad/s strop
  FEELER: 80,      // m: tykadlo ve směru letu (jako bot)
  CLIMB: 1.2,      // s stoupání po zásahu tykadla
} as const;

/** Rámec ostrova: střed, poloměr, výška nad/pod středem a směr příletu (vodorovně, jednotkový). */
export interface IslandFrame { x: number; y: number; z: number; r: number; up: number; down: number; fx: number; fz: number }

export function islandFrame(isl: Island, fromX: number, fromZ: number): IslandFrame {
  const dx = isl.x - fromX, dz = isl.z - fromZ, d = Math.hypot(dx, dz) || 1;
  const [up, down] = yExtents(isl);
  return { x: isl.x, y: isl.y, z: isl.z, r: isl.radius, up, down, fx: dx / d, fz: dz / d };
}

/**
 * bod [x, y, z] skriptu → svět. x, z v poloměrech ostrova; y v jeho výškách:
 * 1 = vrchol (nejvyšší kopec), 0 = střed, −1 = spodek ostrova.
 */
export function framePoint(fr: IslandFrame, p: readonly [number, number, number], out: Vec3 = vec3()): Vec3 {
  // vpravo od směru (fx, fz) v levotočivém systému: (fz, −fx)
  const rx = fr.fz, rz = -fr.fx;
  out.x = fr.x + (p[0] * rx + p[2] * fr.fx) * fr.r;
  out.y = fr.y + p[1] * (p[1] >= 0 ? fr.up : fr.down);
  out.z = fr.z + (p[0] * rz + p[2] * fr.fz) * fr.r;
  return out;
}

const tR = vec3(), tU = vec3(), tD = vec3(), tF = vec3(), tG = vec3(), hit = newHit();

/** Autopilot s tykadlem: když je před lodí terén, cíl se zvedne nad něj. */
export class Autopilot {
  private climb = 0;
  constructor(private readonly solid: SolidFn) {}

  steer(s: ShipState, goal: Vec3, f: InputFrame, dt: number): void {
    qaxis(tF, s.att, 2);
    raycast(this.solid, s.pos.x, s.pos.y, s.pos.z, tF.x, tF.y - 0.1, tF.z, AUTOPILOT.FEELER, hit);
    this.climb = hit.hit ? AUTOPILOT.CLIMB : Math.max(0, this.climb - dt);
    tG.x = goal.x; tG.y = goal.y; tG.z = goal.z;
    if (this.climb > 0) tG.y = Math.max(tG.y, s.pos.y) + Math.hypot(goal.x - s.pos.x, goal.z - s.pos.z);
    steer(s, tG, f, dt);
  }
}

/** přičte do framu otočení zaměřovače k cíli */
export function steer(s: ShipState, goal: Vec3, f: InputFrame, dt: number): void {
  tD.x = goal.x - s.pos.x; tD.y = goal.y - s.pos.y; tD.z = goal.z - s.pos.z;
  const d = Math.hypot(tD.x, tD.y, tD.z);
  if (d < 1) return;
  tD.x /= d; tD.y /= d; tD.z /= d;
  qaxis(tR, s.att, 0); qaxis(tU, s.att, 1);
  const a = s.aim;
  const ex = (tD.x - a.x) * tR.x + (tD.y - a.y) * tR.y + (tD.z - a.z) * tR.z;
  const ey = (tD.x - a.x) * tU.x + (tD.y - a.y) * tU.y + (tD.z - a.z) * tU.z;
  const max = AUTOPILOT.RATE * dt;
  f.aimDX += clamp(ex * AUTOPILOT.GAIN * dt, -max, max);
  f.aimDY += clamp(ey * AUTOPILOT.GAIN * dt, -max, max);
}
