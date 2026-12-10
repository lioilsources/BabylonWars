// Míření gyroskopem (plán 03): gyro-aim.ts a R3 ťuknutí / držení, headless.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GamepadInput } from '../src/game/input/gamepad';
import { PAD, PAD_HOLD_MS, viewOnPress, viewOnRelease } from '../src/game/input/gamepad-map';
import { GyroAim, orientationQuat, type Aim } from '../src/game/input/gyro-aim';
import { GyroInput } from '../src/game/input/gyro';
import { defaults, TUNING } from '../src/game/settings';
import { qfromAxisAngle, qmul, qrotate, quat, vec3, type Quat } from '../src/sim/math';

const DEG = Math.PI / 180;
const STEP = 1000 / 60;

/** telefon na šířku nastojato (obrazovka k hráči), kurz `alpha` */
const upright = (alpha: number, angle: 90 | 270): Quat =>
  orientationQuat(quat(), alpha, 0, angle === 90 ? -90 : 90, angle);

/** otočení `q` ve světě kolem osy obrazovky (0 = vpravo, 2 = k hráči) */
const turnAbout = (q: Quat, axis: 0 | 2, deg: number): Quat => {
  const a = qrotate(vec3(), q, axis === 0 ? vec3(1, 0, 0) : vec3(0, 0, 1));
  return qmul(quat(), qfromAxisAngle(quat(), a.x, a.y, a.z, deg * DEG), q);
};

/** dva vzorky za sebou → míření × sens (stupně) */
const pair = (a: Quat, b: Quat, sens = 1): Aim => {
  const g = new GyroAim();
  g.sample(a, 0);
  g.sample(b, STEP);
  const o = g.take({ x: 0, y: 0 }, sens);
  return { x: o.x / DEG, y: o.y / DEG };
};

describe('orientationQuat', () => {
  it('na šířku nastojato: obrazovka nahoru = svislice, pohled vodorovně (obě šířky)', () => {
    for (const angle of [90, 270] as const) {
      const q = upright(30, angle);
      const up = qrotate(vec3(), q, vec3(0, 1, 0)), fwd = qrotate(vec3(), q, vec3(0, 0, -1));
      expect(up.y).toBeCloseTo(1, 9);
      expect(fwd.y).toBeCloseTo(0, 9);
    }
  });
});

describe('GyroAim', () => {
  it('první vzorek nic, dva stejné nulu', () => {
    const g = new GyroAim(), o = { x: 1, y: 1 };
    g.sample(upright(0, 90), 0);
    expect(g.take(o, 2)).toEqual({ x: 0, y: 0 });
    g.sample(upright(0, 90), STEP);
    expect(g.take(o, 2)).toEqual({ x: 0, y: 0 });
  });

  it('otočení doprava o 10° = dx +10° × sens, nastojato, zakloněný i naplocho, obě šířky', () => {
    for (const angle of [90, 270] as const) {
      const g = angle === 90 ? -1 : 1;
      for (const gamma of [90 * g, 45 * g, 0]) {
        // alpha roste proti směru hodinek (shora) → doprava je alpha − 10
        const a = pair(orientationQuat(quat(), 40, 0, gamma, angle), orientationQuat(quat(), 30, 0, gamma, angle), 2);
        expect(a.x).toBeCloseTo(20, 6);
        expect(a.y).toBeCloseTo(0, 6);
      }
    }
  });

  it('pohled zadní stranou výš o 10° = dy +10° × sens (obě šířky)', () => {
    for (const angle of [90, 270] as const) {
      const q0 = upright(0, angle), q1 = turnAbout(q0, 0, 10);
      // kontrola znaménka nezávisle na kódu: zadní strana telefonu míří výš
      expect(qrotate(vec3(), q1, vec3(0, 0, -1)).y).toBeGreaterThan(0.17);
      const a = pair(q0, q1, 2);
      expect(a.y).toBeCloseTo(20, 6);
      expect(a.x).toBeCloseTo(0, 6);
    }
  });

  it('otočení volantem při držení nastojato nic nedá', () => {
    const q0 = upright(0, 90), a = pair(q0, turnAbout(q0, 2, 15));
    expect(a.x).toBeCloseTo(0, 9);
    expect(a.y).toBeCloseTo(0, 9);
  });

  it('mnoho malých kroků = jeden velký krok', () => {
    const g = new GyroAim(), o = { x: 0, y: 0 };
    for (let i = 0; i <= 10; i++) g.sample(upright(-i, 90), i * STEP);
    expect(g.take(o, 1).x / DEG).toBeCloseTo(10, 6);
    expect(pair(upright(0, 90), upright(-10, 90)).x).toBeCloseTo(10, 6);
  });

  it('pod prahem se tlumí, klid dá přesně nulu', () => {
    const slow = TUNING.gyroTighten / 2 * (STEP / 1000) / DEG; // stupně za krok
    const a = pair(upright(0, 90), upright(-slow, 90));
    expect(a.x).toBeGreaterThan(0);
    expect(a.x).toBeCloseTo(slow / 2, 9);
  });

  it('přechod alpha přes 0/360 bez skoku', () => {
    const a = pair(upright(1, 90), upright(359, 90));
    expect(a.x).toBeCloseTo(2, 6);
  });

  it('mezera > 100 ms a nesmyslný krok se zahodí, další vzorek počítá', () => {
    const g = new GyroAim(), o = { x: 0, y: 0 };
    g.sample(upright(0, 90), 0);
    g.sample(upright(-5, 90), 150);
    expect(g.take(o, 1).x).toBe(0);
    g.sample(upright(-6, 90), 150 + STEP);
    expect(g.take(o, 1).x / DEG).toBeCloseTo(1, 6);
    g.sample(upright(-6 - TUNING.gyroMaxStep / DEG - 5, 90), 150 + 2 * STEP);
    expect(g.take(o, 1).x).toBe(0);
    g.sample(upright(-6 - TUNING.gyroMaxStep / DEG - 6, 90), 150 + 3 * STEP);
    expect(g.take(o, 1).x / DEG).toBeCloseTo(1, 6);
  });

  it('take nuluje, reset zapomene minulý vzorek', () => {
    const g = new GyroAim(), o = { x: 0, y: 0 };
    g.sample(upright(0, 90), 0);
    g.sample(upright(-3, 90), STEP);
    expect(g.take(o, 1).x).not.toBe(0);
    expect(g.take(o, 1).x).toBe(0);
    g.reset();
    g.sample(upright(-20, 90), 2 * STEP);
    expect(g.take(o, 1).x).toBe(0);
  });
});

describe('GyroInput', () => {
  it('mimo live nic nepošle a po návratu nepřijde nasbíraná dávka', () => {
    const sent: number[] = [];
    const s = { ...defaults(), gyroAim: true, gyroSens: 1 };
    const g = new GyroInput({ addAim: (dx) => { sent.push(dx); } }, s);
    let live = false;
    g.live = () => live;
    g.sample(0, 0, -90, 90, 0);
    g.sample(-10, 0, -90, 90, STEP);
    g.poll();
    expect(sent).toEqual([]);
    live = true;
    g.poll();
    expect(sent).toEqual([]);
    g.sample(-11, 0, -90, 90, 2 * STEP);
    g.poll();
    expect(sent.length).toBe(1);
    expect(sent[0] / DEG).toBeCloseTo(1, 6);
  });
});

describe('R3: ťuknutí přepne pohled, držení zastaví gyro', () => {
  it('rozhodovací pravidla', () => {
    expect(viewOnPress(false)).toBe(true);
    expect(viewOnPress(true)).toBe(false);
    expect(viewOnRelease(true, PAD_HOLD_MS - 1)).toBe(true);
    expect(viewOnRelease(true, PAD_HOLD_MS + 1)).toBe(false);
    expect(viewOnRelease(false, 10)).toBe(false);
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('GamepadInput hlásí puštění s dobou držení a held()', () => {
    const buttons = Array.from({ length: 17 }, () => ({ value: 0 }));
    const gp = { connected: true, mapping: 'standard', id: 'test', axes: [0, 0, 0, 0], buttons };
    vi.stubGlobal('navigator', { getGamepads: () => [gp] });
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const g = new GamepadInput(defaults());
    const presses: number[] = [], releases: [number, number][] = [];
    g.onPress = (i) => presses.push(i);
    g.onRelease = (i, ms) => releases.push([i, ms]);
    g.poll();
    buttons[PAD.R3].value = 1; now = 1100; g.poll();
    expect(presses).toEqual([PAD.R3]);
    expect(g.held(PAD.R3)).toBe(true);
    buttons[PAD.R3].value = 0; now = 1100 + PAD_HOLD_MS + 50; g.poll();
    expect(g.held(PAD.R3)).toBe(false);
    expect(releases).toEqual([[PAD.R3, PAD_HOLD_MS + 50]]);
  });
});
