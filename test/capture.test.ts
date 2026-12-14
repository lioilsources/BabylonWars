import { describe, expect, it } from 'vitest';
import { ShotPlayer, type Shot } from '../src/game/capture/script';
import { framePoint, islandFrame } from '../src/game/capture/autopilot';
import { SHOTS } from '../src/game/capture/shots';
import { emptyInput } from '../src/sim/input';
import { TICK_DT } from '../src/sim/constants';
import { cachedIsland, yExtents } from '../src/gen/islands';

const shot: Shot = {
  name: 't', dur: 1, warmup: 0.5,
  keys: [
    { t: -0.5, cmd: ['mode fighter'], hold: { thrust: 1 } },
    { t: 0.5, tap: ['weapon'], hold: { yaw: 0.6, fire: true } },
  ],
};

describe('ShotPlayer', () => {
  it('předehra bez snímků, pak přesně dur × 60 snímků', () => {
    const p = new ShotPlayer(shot, TICK_DT);
    let warm = 0, rec = 0;
    while (!p.done) { p.advance(); if (p.recording) rec++; else warm++; }
    expect(p.frames).toBe(60);
    expect(warm).toBe(30);
    expect(rec).toBe(60);
  });

  it('klíč platí od svého ticku, akce jen jednou', () => {
    const p = new ShotPlayer(shot, TICK_DT);
    const cmds: string[] = [], taps: string[] = [];
    let firstFire = -1;
    for (let i = 0; i < 120; i++) {
      const o = p.advance();
      cmds.push(...o.cmd); taps.push(...o.tap);
      if (p.hold.fire && firstFire < 0) firstFire = i;
    }
    expect(cmds).toEqual(['mode fighter']);
    expect(taps).toEqual(['weapon']);
    // t = 0.5 s záběru = 1 s od začátku předehry = 60. tick
    expect(firstFire).toBe(60);
  });

  it('fill přičte osy a míření za tick', () => {
    const p = new ShotPlayer(shot, TICK_DT);
    for (let i = 0; i < 61; i++) p.advance();
    const f = emptyInput();
    p.fill(f, TICK_DT);
    expect(f.thrust).toBe(1);
    expect(f.fire).toBe(true);
    expect(f.aimDX).toBeCloseTo(0.6 * TICK_DT, 9);
  });
});

describe('autopilot', () => {
  const isl = cachedIsland(0, 0, 42) ?? cachedIsland(1, 0, 42)!;
  // přílet od −Z: +z rámce = +Z světa, +x rámce = +X světa
  const fr = islandFrame(isl, isl.x, isl.z - 500);

  it('rámec ostrova: x a z v poloměrech, y ve výškách ostrova', () => {
    const [up, down] = yExtents(isl);
    const a = framePoint(fr, [1, 1, 0]);
    expect(a.x).toBeCloseTo(isl.x + isl.radius, 6);
    expect(a.z).toBeCloseTo(isl.z, 6);
    expect(a.y).toBeCloseTo(isl.y + up, 6);
    const b = framePoint(fr, [0, -1, 2]);
    expect(b.z).toBeCloseTo(isl.z + 2 * isl.radius, 6);
    expect(b.y).toBeCloseTo(isl.y - down, 6);
  });
});

describe('záběry', () => {
  it('jména jsou jedinečná a časy v rozsahu', () => {
    const names = SHOTS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    for (const s of SHOTS) for (const k of s.keys) {
      expect(k.t).toBeGreaterThanOrEqual(-(s.warmup ?? 0));
      expect(k.t).toBeLessThan(s.dur);
    }
  });
});
