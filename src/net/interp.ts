// Stopa cizí lodi: zásobník stavů s časem místnosti. Mezi vzorky Hermite
// z pozice a rychlosti (plynulé i v zatáčce), natočení slerp; za posledním
// vzorkem extrapolace nejdéle EXTRAPOLATE_MAX, pak loď stojí.
import type { MobSample } from '../sim/creatures';
import { wrapAngle } from '../sim/flight';
import { qcopy, qslerp, type Quat, type Vec3 } from '../sim/math';
import { newNetState, type NetState } from './codec';
import { NET } from './protocol';

const CAP = 32;

interface Sample { t: number; s: NetState }

export class Track {
  private buf: Sample[] = [];
  /** poslední přijatý stav (mode, flags, hp) */
  last: NetState | null = null;

  push(t: number, s: NetState): void {
    const b = this.buf;
    if (b.length && t <= b[b.length - 1].t) return; // pozdní nebo zdvojený snímek
    const slot = b.length >= CAP ? b.shift()! : { t: 0, s: newNetState() };
    slot.t = t;
    const d = slot.s;
    d.pos.x = s.pos.x; d.pos.y = s.pos.y; d.pos.z = s.pos.z;
    d.vel.x = s.vel.x; d.vel.y = s.vel.y; d.vel.z = s.vel.z;
    qcopy(d.att, s.att); d.mode = s.mode; d.flags = s.flags; d.hp = s.hp;
    b.push(slot);
    this.last = d;
  }

  get size(): number { return this.buf.length; }

  /** Stav v čase t (čas místnosti, ms); false = zatím žádný vzorek */
  sample(t: number, pos: Vec3, att: Quat): boolean {
    const b = this.buf;
    if (!b.length) return false;
    if (t <= b[0].t) { copy(pos, att, b[0].s); return true; }
    const last = b[b.length - 1];
    if (t >= last.t) {
      const dt = Math.min(t - last.t, NET.EXTRAPOLATE_MAX) / 1000;
      const p = last.s.pos, v = last.s.vel;
      pos.x = p.x + v.x * dt; pos.y = p.y + v.y * dt; pos.z = p.z + v.z * dt;
      qcopy(att, last.s.att);
      return true;
    }
    let i = b.length - 2;
    while (i > 0 && b[i].t > t) i--;
    const a = b[i], c = b[i + 1];
    const span = (c.t - a.t) / 1000, u = (t - a.t) / (c.t - a.t);
    // kubický Hermite: rychlosti × délka intervalu = tečny
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    const pa = a.s.pos, pc = c.s.pos, va = a.s.vel, vc = c.s.vel;
    pos.x = h00 * pa.x + h10 * span * va.x + h01 * pc.x + h11 * span * vc.x;
    pos.y = h00 * pa.y + h10 * span * va.y + h01 * pc.y + h11 * span * vc.y;
    pos.z = h00 * pa.z + h10 * span * va.z + h01 * pc.z + h11 * span * vc.z;
    qslerp(att, a.s.att, c.s.att, u);
    return true;
  }
}

function copy(pos: Vec3, att: Quat, s: NetState): void {
  pos.x = s.pos.x; pos.y = s.pos.y; pos.z = s.pos.z;
  qcopy(att, s.att);
}

/**
 * Stopa monster od správce: posledních pár snímků (5× za sekundu), mezi nimi
 * lineárně (tvorové jsou pomalí). Za posledním snímkem pokračuje směrem
 * z posledních dvou nejdéle EXTRAPOLATE_MAX (snímky jsou řidší než u lodí).
 */
export class MobTrack {
  private snaps: { t: number; mobs: Map<number, MobSample> }[] = [];

  push(t: number, mobs: readonly MobSample[]): void {
    const last = this.snaps[this.snaps.length - 1];
    if (last && t <= last.t) return;
    this.snaps.push({ t, mobs: new Map(mobs.map((m) => [m.id, m])) });
    if (this.snaps.length > 8) this.snaps.shift();
  }

  clear(): void { this.snaps.length = 0; }

  /** Tvorové v čase t (hodiny místnosti); prázdné = zatím nic */
  sample(t: number): MobSample[] {
    const s = this.snaps;
    if (!s.length) return [];
    if (t <= s[0].t) return [...s[0].mobs.values()];
    let i = s.length - 1;
    while (i > 0 && s[i].t > t) i--;
    let a = s[i], b = s[i + 1], k: number;
    if (b) k = (t - a.t) / (b.t - a.t);
    else {
      if (s.length < 2) return [...a.mobs.values()];
      b = a; a = s[s.length - 2];
      k = (Math.min(t, b.t + NET.EXTRAPOLATE_MAX) - a.t) / (b.t - a.t);
    }
    const out: MobSample[] = [];
    for (const m of b.mobs.values()) {
      const p = a.mobs.get(m.id);
      if (!p || p.species !== m.species) { out.push(m); continue; }
      out.push({
        id: m.id, species: m.species,
        pos: { x: p.pos.x + (m.pos.x - p.pos.x) * k, y: p.pos.y + (m.pos.y - p.pos.y) * k, z: p.pos.z + (m.pos.z - p.pos.z) * k },
        yaw: p.yaw + wrapAngle(m.yaw - p.yaw) * k, pitch: p.pitch + (m.pitch - p.pitch) * k, roll: p.roll + (m.roll - p.roll) * k,
      });
    }
    return out;
  }
}
