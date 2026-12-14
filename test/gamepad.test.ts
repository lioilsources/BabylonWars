// Ovladač (plán 02): mapování z gamepad-map.ts proti simulaci, headless.
import { describe, expect, it } from 'vitest';
import { fillFromPad, PAD, PAD_HELD, PAD_TAPS, padEdges, stickRadial, type PadOpts, type PadState } from '../src/game/input/gamepad-map';
import { TUNING } from '../src/game/settings';
import type { ControlPreset, ShipMode } from '../src/sim/flight';
import { BTN, emptyInput, type InputFrame } from '../src/sim/input';
import { qaxis, vec3 } from '../src/sim/math';
import { Sim } from '../src/sim/sim';
import { newSweep, sweepSphere } from '../src/voxel/sweep';
import type { WorldQuery } from '../src/sim/world-query';

const DT = 1 / 60;
const air = (): WorldQuery => {
  const solid = (): boolean => false;
  const sw = newSweep();
  return {
    isSolid: solid,
    sweep: (fx, fy, fz, tx, ty, tz, r) => sweepSphere(solid, fx, fy, fz, tx, ty, tz, r, 0.5, sw),
    spawnNear: () => ({ x: 0, y: 500, z: 0, yaw: 0 }),
  };
};

/** Stav ovladače: osy [lx, ly, rx, ry] (API: dolů +), stisknutá tlačítka */
type Pad = { lx?: number; ly?: number; rx?: number; ry?: number; b?: Partial<Record<number, number>> };
const pad = (p: Pad = {}): PadState => {
  const buttons = new Array<number>(17).fill(0);
  for (const [k, v] of Object.entries(p.b ?? {})) buttons[Number(k)] = v ?? 0;
  return { axes: [p.lx ?? 0, p.ly ?? 0, p.rx ?? 0, p.ry ?? 0], buttons };
};
const opts = (o: Partial<PadOpts> = {}): PadOpts => ({ rateStick: false, invertY: false, sens: 1, dt: DT, maskA: false, ...o });
const frame = (p: Pad, o: Partial<PadOpts> = {}): InputFrame => { const f = emptyInput(); fillFromPad(f, pad(p), opts(o)); return f; };

const sim = (mode: ShipMode, control: ControlPreset = 'free'): Sim => new Sim(air(), { x: 0, y: 500, z: 0, yaw: 0 }, mode, control);
const run = (s: Sim, n: number, p: Pad | ((t: number) => Pad), o: Partial<PadOpts> = {}): void => {
  const f = emptyInput();
  for (let t = 0; t < n; t++) {
    Object.assign(f, emptyInput());
    fillFromPad(f, pad(typeof p === 'function' ? p(t) : p), opts({ rateStick: o.rateStick ?? (s.ship.control === 'stick' && s.ship.mode !== 'sub'), ...o }));
    s.tick(f, 1);
  }
};
const fwd = vec3();
const heading = (s: Sim): number => Math.atan2(qaxis(fwd, s.ship.att, 2).x, fwd.z);
const bulletsOf = (s: Sim): number => s.weapons.bullets.filter((b) => b.alive).length;

describe('ovladač: ponorka', () => {
  it('levá páčka pohyb, L1/L2 nahoru/dolů, pravá páčka kurz, R2 střelba', () => {
    const a = sim('sub'); run(a, 60, { ly: -1 });
    expect(a.ship.vel.z).toBeGreaterThan(10);
    const b = sim('sub'); run(b, 60, { lx: 1 });
    expect(b.ship.vel.x).toBeGreaterThan(5);
    expect(heading(b)).toBeCloseTo(0, 5);
    const c = sim('sub'); run(c, 60, { b: { [PAD.L1]: 1 } });
    expect(c.ship.vel.y).toBeGreaterThan(5);
    const d = sim('sub'); run(d, 60, { b: { [PAD.L2]: 1 } });
    expect(d.ship.vel.y).toBeLessThan(-5);
    const e = sim('sub'); run(e, 60, { rx: 1 });
    expect(heading(e)).toBeGreaterThan(0.3);
    const g = sim('sub'); run(g, 60, { ry: -1 });
    expect(g.ship.pitch).toBeGreaterThan(0.3);
    const h = sim('sub'); run(h, 30, { b: { [PAD.R2]: 1, [PAD.L1]: 1 } });
    expect(bulletsOf(h)).toBeGreaterThan(0);
    expect(h.ship.vel.y).toBeGreaterThan(0);
  });
  it('v řízení direct točí R1 + pravá páčka výkrut a kurz stojí', () => {
    const s = sim('sub', 'direct'); run(s, 30, { rx: 1, b: { [PAD.R1]: 1 } });
    expect(Math.abs(s.ship.roll)).toBeGreaterThan(0.5);
    expect(heading(s)).toBeCloseTo(0, 5);
    const t = sim('sub', 'direct'); run(t, 30, { rx: 1 });
    expect(t.ship.roll).toBeCloseTo(0, 5);
  });
});

describe('ovladač: 6DoF', () => {
  it('šest os zvlášť i tři posuvy najednou', () => {
    const f = frame({ lx: 1, ly: -1, rx: 0.8, ry: -0.8, b: { [PAD.L1]: 1 } });
    expect(f.strafe).toBeCloseTo(Math.SQRT1_2, 2);
    expect(f.thrust).toBeCloseTo(Math.SQRT1_2, 2);
    expect(f.vertical).toBe(1);
    expect(f.aimDX).toBeGreaterThan(0);
    expect(f.aimDY).toBeGreaterThan(0);
    expect(frame({ rx: 1, b: { [PAD.R1]: 1 } }).roll).toBe(1);

    const s = sim('space', 'direct');
    run(s, 90, { lx: 0.7, ly: -0.7, b: { [PAD.L1]: 1 } });
    expect(s.ship.vel.x).toBeGreaterThan(3);
    expect(s.ship.vel.z).toBeGreaterThan(3);
    expect(s.ship.vel.y).toBeGreaterThan(3);
  });
  it('výkrut, boost z A i L3, střelba spolu s L1', () => {
    const r = sim('space', 'direct'); run(r, 30, { rx: -1, b: { [PAD.R1]: 1 } });
    expect(Math.abs(qaxis(fwd, r.ship.att, 0).y)).toBeGreaterThan(0.3);
    expect(heading(r)).toBeCloseTo(0, 3);
    for (const k of [PAD.A, PAD.L3]) {
      const s = sim('space', 'direct'); run(s, 3, { b: { [k]: 1 } });
      expect(s.ship.boostTime).toBeGreaterThan(0);
    }
    const f = sim('space', 'direct'); run(f, 30, { b: { [PAD.R2]: 1, [PAD.L1]: 1 } });
    expect(bulletsOf(f)).toBeGreaterThan(0);
    expect(f.ship.vel.y).toBeGreaterThan(0);
  });
});

describe('ovladač: stíhačka', () => {
  it.each(['free', 'direct', 'stick'] as const)('%s: plyn, náklon, L1 nos nahoru, boost', (c) => {
    const a = sim('fighter', c); run(a, 60, { ly: -1 });
    expect(a.ship.speed).toBeGreaterThan(15);
    const b = sim('fighter', c); run(b, 40, { lx: 1 });
    expect(qaxis(fwd, b.ship.att, 0).y).toBeLessThan(-0.2);
    const n = sim('fighter', c); run(n, 40, { b: { [PAD.L1]: 1 } });
    expect(qaxis(fwd, n.ship.att, 2).y).toBeGreaterThan(0.2);
    const d = sim('fighter', c); run(d, 3, { b: { [PAD.A]: 1 } });
    expect(d.ship.boostTime).toBeGreaterThan(0);
  });
  it('stick: pravá páčka je knipl, s R1 výkrut', () => {
    expect(frame({ rx: 1 }, { rateStick: true }).padX).toBe(1);
    const f = frame({ rx: 1, b: { [PAD.R1]: 1 } }, { rateStick: true });
    expect(f.padX).toBe(0);
    expect(f.roll).toBe(1);
  });
  it('classic: dvojí švih výkrut, držet L1 looping, 2× dozadu Immelmann, drift', () => {
    const roll = sim('fighter', 'classic');
    run(roll, 20, (t) => ({ lx: t < 4 || (t >= 8 && t < 12) ? 1 : 0 }));
    expect(roll.ship.trick?.name).toBe('barrel_roll');
    const loop = sim('fighter', 'classic'); loop.ship.speed = 35;
    run(loop, 60, { ly: -1, b: { [PAD.L1]: 1 } });
    expect(loop.ship.trick?.name).toBe('loop');
    const imm = sim('fighter', 'classic'); imm.ship.speed = 30;
    run(imm, 20, (t) => ({ ly: t < 4 || (t >= 8 && t < 12) ? 1 : 0 }));
    expect(imm.ship.trick?.name).toBe('immelmann');
    const drift = sim('fighter', 'classic');
    const before = drift.pilot.score;
    run(drift, 30, { lx: 1, ly: 1 });
    expect(drift.pilot.score).toBeGreaterThan(before);
  });
  it('dvojí přitlačení levé páčky dopředu neboostuje', () => {
    const s = sim('fighter');
    run(s, 40, (t) => ({ ly: t < 6 || (t >= 12 && t < 18) ? -1 : 0 }));
    expect(s.ship.boostTime).toBe(0);
  });
});

describe('ovladač: páčky a nastavení', () => {
  it('radiální mrtvá zóna', () => {
    const o = { x: 0, y: 0 };
    expect(stickRadial(o, 0.08, 0.08, TUNING.gamepadDeadzone)).toEqual({ x: 0, y: 0 });
    stickRadial(o, 1, 1, TUNING.gamepadDeadzone);
    expect(Math.hypot(o.x, o.y)).toBeCloseTo(1);
    expect(frame({ lx: 0.1 }).strafe).toBe(0);
  });
  it('invertY obrací jen pravou páčku ↕, padSens násobí míření, ne knipl', () => {
    expect(frame({ ry: -1 }).aimDY).toBeGreaterThan(0);
    expect(frame({ ry: -1 }, { invertY: true }).aimDY).toBeLessThan(0);
    expect(frame({ ly: -1 }, { invertY: true }).thrust).toBe(1);
    expect(frame({ rx: 1 }, { sens: 2 }).aimDX).toBeCloseTo(frame({ rx: 1 }).aimDX * 2);
    expect(frame({ rx: 1 }, { sens: 2, rateStick: true }).padX).toBe(1);
  });
  it('A při otevřené liště povelů neboostuje, L3 ano', () => {
    expect(frame({ b: { [PAD.A]: 1 } }, { maskA: true }).boost).toBe(false);
    expect(frame({ b: { [PAD.L3]: 1 } }, { maskA: true }).boost).toBe(true);
  });
});

describe('ovladač: úplnost a konflikty', () => {
  it('každé pole InputFrame a každý bit BTN jde vyvolat', () => {
    const tries: [Pad, Partial<PadOpts>][] = [
      [{ lx: 1, ly: -1, rx: 1, ry: -1, b: { [PAD.L1]: 1, [PAD.R2]: 1, [PAD.A]: 1 } }, {}],
      [{ lx: -1, ly: 1, b: { [PAD.L2]: 1, [PAD.R1]: 1 }, rx: 1 }, {}],
      [{ rx: 1, ry: -1 }, { rateStick: true }],
    ];
    const seen = new Set<string>();
    let bits = 0;
    for (const [p, o] of tries) {
      const f = frame(p, o);
      bits |= f.buttons;
      for (const [k, v] of Object.entries(f)) if (k !== 'buttons' && v !== 0 && v !== false) seen.add(k);
    }
    for (const k of Object.keys(emptyInput())) if (k !== 'buttons') expect(seen, k).toContain(k);
    for (const [k, v] of Object.entries(BTN)) expect(bits & v, k).toBe(v);
  });
  it('každá akce má tlačítko a žádné tlačítko není držené i akcí (kromě A)', () => {
    const actions = new Set(Object.values(PAD_TAPS));
    for (const a of ['confirm', 'back', 'headlight', 'weapon', 'map', 'settings', 'view', 'mode', 'mark', 'says', 'fight']) {
      expect(actions, a).toContain(a);
    }
    for (const i of PAD_HELD) if (i !== PAD.A) expect(PAD_TAPS[i], `index ${i}`).toBeUndefined();
    // D-pad je jen na akce: nesmí hýbat lodí (dřívější D-pad → výkrut + Přestřelka)
    for (const i of [PAD.UP, PAD.DOWN, PAD.LEFT, PAD.RIGHT]) {
      const f = frame({ b: { [i]: 1 } });
      expect(f.roll + f.strafe + f.thrust + f.vertical + f.buttons).toBe(0);
    }
  });
  it('hrany: držené tlačítko dá akci jednou, první snímek hranu dá', () => {
    const out: number[] = [];
    let m = padEdges(0, pad({ b: { [PAD.Y]: 1 } }), out);
    expect(out).toEqual([PAD.Y]);
    m = padEdges(m, pad({ b: { [PAD.Y]: 1 } }), out);
    expect(out).toEqual([]);
    m = padEdges(m, pad(), out);
    padEdges(m, pad({ b: { [PAD.Y]: 1, [PAD.B]: 1 } }), out);
    expect(out).toEqual([PAD.B, PAD.Y]);
  });
});
