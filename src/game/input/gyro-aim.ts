// Míření gyroskopem (plán 03): čistá matematika bez DOM a Babylonu.
// Ze dvou po sobě jdoucích orientací telefonu spočítá otočení kolem svislice
// (kurz) a kolem vodorovné osy obrazovky (sklon). Žádná reference se nedrží,
// takže ujíždění `alpha` na iOS nevadí.
//
// Souřadnice uvnitř modulu: jako three.js `DeviceOrientationControls`
// (pravotočivé, Y nahoru). Kamera = obrazovka: +X vpravo, +Y nahoru, dívá se
// po −Z (zadní stranou telefonu). Ven jdou jen skaláry v konvenci addAim:
// dx kladné = doprava, dy kladné = nahoru (radiány).
import { qconj, qfromAxisAngle, qmul, qnormalize, qrotate, quat, vec3, type Quat } from '../../sim/math';
import { TUNING } from '../settings';

const DEG = Math.PI / 180;
/** mezera mezi vzorky, po které se rozdíl nepočítá (probuzení, zadrhnutí) */
export const GYRO_GAP_MS = 100;

const qa = quat(), qb = quat(), qc = quat();
const UNIT_X = vec3(1, 0, 0);

/**
 * Úhly události `deviceorientation` (stupně) a úhel obrazovky
 * (`screen.orientation.angle`) → kvaternion obrazovky ve světě.
 * Euler YXZ z (beta, alpha, −gamma), pak −90° kolem X, pak −úhel kolem Z.
 */
export function orientationQuat(out: Quat, alpha: number, beta: number, gamma: number, screenAngle: number): Quat {
  qfromAxisAngle(qa, 0, 1, 0, alpha * DEG);
  qfromAxisAngle(qb, 1, 0, 0, beta * DEG);
  qmul(out, qa, qb);
  qfromAxisAngle(qb, 0, 0, 1, -gamma * DEG);
  qmul(out, out, qb);
  qfromAxisAngle(qb, 1, 0, 0, -Math.PI / 2);
  qmul(out, out, qb);
  qfromAxisAngle(qb, 0, 0, 1, -screenAngle * DEG);
  qmul(out, out, qb);
  return qnormalize(out);
}

/** Výstup `take` (předalokovaný) */
export interface Aim { x: number; y: number }

export class GyroAim {
  /** poslední úhlová rychlost (rad/s) pro /gp */
  rate = 0;
  private prev = quat();
  private prevT = 0;
  private has = false;
  private dx = 0;
  private dy = 0;
  private d = quat();
  private right = vec3();

  /** Další orientace (z `orientationQuat`) v čase `tMs` */
  sample(q: Quat, tMs: number): void {
    const dt = (tMs - this.prevT) / 1000;
    const first = !this.has;
    if (!first && dt <= 0) return;
    // rozdíl ve světě: q = d · prev → d = q · prev⁻¹
    const d = qmul(this.d, q, qconj(qc, this.prev));
    this.prev.x = q.x; this.prev.y = q.y; this.prev.z = q.z; this.prev.w = q.w;
    this.prevT = tMs;
    this.has = true;
    if (first || dt * 1000 > GYRO_GAP_MS) { this.rate = 0; return; }
    // kratší cesta (q a −q je totéž otočení; přechod alpha přes 0/360)
    const s = d.w < 0 ? -1 : 1;
    const vx = d.x * s, vy = d.y * s, vz = d.z * s;
    const sin = Math.hypot(vx, vy, vz);
    const angle = 2 * Math.atan2(sin, Math.abs(d.w));
    if (angle > TUNING.gyroMaxStep) { this.rate = 0; return; }
    this.rate = angle / dt;
    if (sin < 1e-12) return;
    // tlumení malých pohybů (třes, šum senzoru): pod prahem úměrně rychlosti
    const k = (angle / sin) * Math.min(1, this.rate / TUNING.gyroTighten);
    const wx = vx * k, wy = vy * k, wz = vz * k;
    // kurz kolem svislice: kladné otočení kolem +Y je doleva
    this.dx -= wy;
    // sklon kolem pravé osy obrazovky: kladné zvedá pohled
    const r = qrotate(this.right, q, UNIT_X);
    this.dy += wx * r.x + wy * r.y + wz * r.z;
  }

  /** Nasbírané míření × citlivost; vynuluje */
  take(out: Aim, sens: number): Aim {
    out.x = this.dx * sens; out.y = this.dy * sens;
    this.dx = 0; this.dy = 0;
    return out;
  }

  /** Zapomene minulý vzorek i nasbírané hodnoty */
  reset(): void {
    this.has = false; this.dx = 0; this.dy = 0; this.rate = 0;
  }
}
