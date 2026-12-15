import { describe, expect, it } from 'vitest';
import { DAILY, checkDaily, dailySpec, dayKey } from '../src/net/daily';
import { RateLimit } from '../src/net/limits';
import { GHOST, GhostRecorder, decodeGhost, encodeGhost, fromB64, ghostAt, ghostDuration, toB64 } from '../src/sim/ghost';
import { buildRoute } from '../src/sim/race';
import { Rng } from '../src/gen/features';
import { vec3 } from '../src/sim/math';

const NOON = Date.UTC(2026, 11, 15, 12, 0, 0);

describe('denní výzva (M7 část 3)', () => {
  it('den je datum UTC; výzva dne je pro všechny stejná a jiný den jiná', () => {
    expect(dayKey(NOON)).toBe('2026-12-15');
    expect(dayKey(Date.UTC(2026, 11, 15, 23, 59))).toBe('2026-12-15');
    expect(dayKey(Date.UTC(2026, 11, 16, 0, 0))).toBe('2026-12-16');
    const a = dailySpec('2026-12-15'), b = dailySpec('2026-12-15'), c = dailySpec('2026-12-16');
    expect(a).toEqual(b);
    expect(c.seed).not.toBe(a.seed);
    expect(a.seed).toBeGreaterThan(0);
    expect(a.seed).toBeLessThan(2 ** 31);
    expect(Math.hypot(a.hx, a.hz)).toBeCloseTo(1, 6);
  });

  it('trať dne má checkpointy i cíl (týden dní)', () => {
    for (let d = 1; d <= 7; d++) {
      const s = dailySpec(`2026-12-0${d}`);
      const r = buildRoute(vec3(s.x, s.y, s.z), s.hx, s.hz, s.seed, new Rng((s.seed ^ s.salt) >>> 0));
      expect(r.meta.filter((m) => m.checkpoint).length).toBeGreaterThan(3);
      expect(r.meta[r.meta.length - 1].finish).toBe(true);
      // trať vede od ostrova ven (první bod za startem leží ve směru kurzu)
      const p = r.points[1];
      expect((p.x - s.x) * s.hx + (p.z - s.z) * s.hz).toBeGreaterThan(0);
    }
  });

  it('server bere jen celou trať, rozumný čas a dnešek (včerejšek těsně po půlnoci)', () => {
    const ok = { day: '2026-12-15', time: 95.4, cp: 12, cpTotal: 12 };
    expect(checkDaily(ok, NOON)).toBe(true);
    expect(checkDaily({ ...ok, cp: 11 }, NOON)).toBe(false);
    expect(checkDaily({ ...ok, time: DAILY.MIN_TIME - 1 }, NOON)).toBe(false);
    expect(checkDaily({ ...ok, time: DAILY.MAX_TIME + 1 }, NOON)).toBe(false);
    expect(checkDaily({ ...ok, time: Number.NaN }, NOON)).toBe(false);
    expect(checkDaily({ ...ok, day: '2026-12-14' }, NOON)).toBe(false);
    expect(checkDaily({ ...ok, day: '2026-12-14' }, Date.UTC(2026, 11, 15, 0, 5))).toBe(true);
    expect(checkDaily({ ...ok, day: '2026-12-16' }, NOON)).toBe(false);
    expect(checkDaily({ ...ok, day: "2026-12-15' OR 1" }, NOON)).toBe(false);
    expect(checkDaily({}, NOON)).toBe(false);
  });
});

describe('duch závodu', () => {
  /** jízda po šroubovici 60 s, tik 1/60 s */
  const ride = (): GhostRecorder => {
    const rec = new GhostRecorder();
    for (let i = 0; i <= 3600; i++) {
      const t = i / 60;
      rec.sample(t, vec3(Math.cos(t) * 300 + 1234.5, 80 + t * 2, Math.sin(t) * 300 - 987.25));
    }
    return rec;
  };

  it('vzorky po GHOST.STEP podle času závodu', () => {
    const rec = ride();
    expect(rec.count).toBe(60 / GHOST.STEP + 1);
  });

  it('kódování: chyba pod rozlišení, bez sčítání, ~6 B na vzorek', () => {
    const rec = ride(), bytes = rec.encode(), pts = decodeGhost(bytes)!;
    expect(bytes.length).toBeLessThan(rec.count * 6 + 16);
    expect(pts.length).toBe(rec.pts.length);
    let worst = 0;
    for (let i = 0; i < pts.length; i++) worst = Math.max(worst, Math.abs(pts[i] - rec.pts[i]));
    expect(worst).toBeLessThan(GHOST.Q * 0.6 + 1e-3);
    expect(ghostDuration(pts)).toBeCloseTo(60, 6);
  });

  it('poškozená data a cizí verze se odmítnou', () => {
    const bytes = encodeGhost([1, 2, 3, 4, 5, 6]);
    expect(decodeGhost(bytes)).not.toBeNull();
    expect(decodeGhost(bytes.subarray(0, bytes.length - 1))).toBeNull();
    const v = bytes.slice(); v[0] = 99;
    expect(decodeGhost(v)).toBeNull();
    expect(decodeGhost(new Uint8Array(0))).toBeNull();
    expect(decodeGhost(encodeGhost([]))!.length).toBe(0);
  });

  it('přehrání: mezi vzorky lineárně, za koncem stojí v cíli', () => {
    const pts = decodeGhost(encodeGhost([0, 0, 0, 10, 0, 0, 10, 20, 0]))!;
    const p = vec3();
    expect(ghostAt(pts, GHOST.STEP / 2, p)).toBe(true);
    expect(p.x).toBeCloseTo(5, 5);
    ghostAt(pts, GHOST.STEP * 1.5, p);
    expect([p.x, p.y]).toEqual([10, expect.closeTo(10, 5)]);
    ghostAt(pts, 999, p);
    expect([p.x, p.y]).toEqual([10, 20]);
    ghostAt(pts, -1, p);
    expect(p.x).toBe(0);
    expect(ghostAt(new Float32Array(0), 1, p)).toBe(false);
  });

  it('base64 tam a zpět (i dlouhý duch)', () => {
    const bytes = encodeGhost(Array.from({ length: GHOST.MAX_SAMPLES * 3 }, (_, i) => (i * 7.3) % 500));
    expect(fromB64(toB64(bytes))).toEqual(bytes);
    expect(fromB64('***')).toBeNull();
  });
});

describe('limit dotazů', () => {
  it('pevné okno na klíč, po okně znovu', () => {
    let now = 0;
    const l = new RateLimit(3, 1000, () => now);
    expect([l.take('a'), l.take('a'), l.take('a'), l.take('a')]).toEqual([true, true, true, false]);
    expect(l.take('b')).toBe(true);
    now = 1000;
    expect(l.take('a')).toBe(true);
  });

  it('mapa neroste bez meze', () => {
    let now = 0;
    const l = new RateLimit(1, 1000, () => now, 100);
    for (let i = 0; i < 1000; i++) l.take(`ip${i}`);
    expect(l.size).toBeLessThanOrEqual(100);
    now = 5000;
    l.take('x');
    expect(l.size).toBeLessThanOrEqual(100);
  });
});
