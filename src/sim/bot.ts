// Bot pro M0: 6DoF loď, která krouží kolem ostrova ve stálé výšce a drží
// křídla ve vodorovné poloze. Jen terč — nestřílí. Výstup je obyčejný
// InputFrame, takže bot letí přes stejnou simulaci jako hráč.
// Výška kružnice je nad vrcholy všech ostrovů, které kružnice míjí (sousedé
// v mřížce 340 m do ní zasahují), a tykadlo před lodí ho zvedne nad kopec,
// strom nebo díru po palbě, kterou výpočet z profilu nezná.
import { islandsWithin, yExtents, type Island } from '../gen/islands';
import { raycast, newHit, type SolidFn } from '../voxel/raycast';
import type { ShipState } from './flight';
import type { InputFrame } from './input';
import { clamp, qaxis, qconj, qrotate, quat, vec3, type Vec3 } from './math';

export const BOT = {
  ORBIT_GAP: 70,      // m od okraje ostrova
  CLEAR: 20,          // m nad nejvyšším vrcholem (yExtents už má rezervu na kopce)
  FEELER: 70,         // m: tykadlo ve směru letu
  FEELER_EVERY: 6,    // ticků mezi paprsky
  LEAD: 0.35,         // rad: jak daleko po kružnici míří dopředu
  THRUST: 0.7,        // 28 m/s
  GAIN: 1.6,          // rad/s na rad chyby
  RATE_MAX: 1.2,      // rad/s
  LEVEL_GAIN: 2,
} as const;

const tConj = quat(), tDir = vec3(), tRight = vec3(), tFwd = vec3(), hit = newHit();

export class Bot {
  /** střed a poloměr kružnice, výška letu */
  readonly cx: number; readonly cz: number; readonly r: number; readonly alt: number;

  /** dir = 1 po směru hodin (shora), −1 proti */
  private climb = 0;
  private feelT = 0;

  constructor(isl: Island, seed: number, readonly dir: 1 | -1 = 1) {
    this.cx = isl.x; this.cz = isl.z;
    this.r = isl.radius + BOT.ORBIT_GAP;
    let top = isl.y + yExtents(isl)[0];
    for (const o of islandsWithin(isl.x, isl.z, this.r + 20, seed)) top = Math.max(top, o.y + yExtents(o)[0]);
    this.alt = top + BOT.CLEAR;
  }

  /** Bod na kružnici, kam bot zrovna míří */
  target(s: ShipState, out: Vec3 = vec3()): Vec3 {
    const a = Math.atan2(s.pos.x - this.cx, s.pos.z - this.cz) + this.dir * BOT.LEAD;
    out.x = this.cx + Math.sin(a) * this.r; out.y = this.alt; out.z = this.cz + Math.cos(a) * this.r;
    return out;
  }

  /** Vyplní vstup na jeden tick */
  think(s: ShipState, f: InputFrame, dt: number, solid: SolidFn): void {
    // tykadlo: když je před lodí terén, stoupej, dokud nezmizí (+ chvíli navíc)
    if (--this.feelT <= 0) {
      this.feelT = BOT.FEELER_EVERY;
      qaxis(tFwd, s.att, 2);
      raycast(solid, s.pos.x, s.pos.y, s.pos.z, tFwd.x, tFwd.y - 0.15, tFwd.z, BOT.FEELER, hit);
      if (hit.hit) this.climb = 1;
    }
    this.climb = Math.max(0, this.climb - dt);
    const t = this.target(s, tDir);
    t.x -= s.pos.x; t.y -= s.pos.y; t.z -= s.pos.z;
    if (this.climb > 0) t.y += Math.hypot(t.x, t.z);
    // směr k cíli v osách lodi (+X doprava, +Y nahoru, +Z dopředu)
    qrotate(t, qconj(tConj, s.att), t);
    const yawErr = Math.atan2(t.x, t.z), pitchErr = Math.atan2(t.y, Math.hypot(t.x, t.z));
    const rate = (e: number): number => clamp(e * BOT.GAIN, -BOT.RATE_MAX, BOT.RATE_MAX) * dt;
    f.aimDX = rate(yawErr); f.aimDY = rate(pitchErr);
    // pravé křídlo nahoře → výkrut doprava (kladný roll ho položí)
    qaxis(tRight, s.att, 0);
    f.roll = clamp(tRight.y * BOT.LEVEL_GAIN, -1, 1);
    f.thrust = this.climb > 0 ? BOT.THRUST * 0.5 : BOT.THRUST;
    f.strafe = 0; f.vertical = 0; f.padX = 0; f.padY = 0;
    f.fire = false; f.boost = false; f.stickThrottle = false; f.buttons = 0;
  }
}
