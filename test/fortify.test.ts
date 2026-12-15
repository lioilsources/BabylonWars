// Akceptace M6 (plán 01 §7.2) měřením: skutečný vrták, stavěč a operace
// pancíře na stěně ze dvou vrstev. Tabulka čísel: `npx tsx scripts/fortify-bench.ts`.
import { describe, expect, it } from 'vitest';
import { breach, duel, repair } from '../scripts/fortify-bench';
import { WEAPON } from '../src/sim/weapons';

/** výstřelů vrtáku na plnou nádrž (2,2 s palby / 0,11 s) */
const TANK = Math.round(1 / WEAPON.DRILL_DRAIN / WEAPON.DRILL_COOLDOWN);
const median = (a: number[]): number => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];

describe('opevnění: cíle ladění (§7.2)', () => {
  it('průraz dvouvrstvé stěny otvorem pro loď ≈ jedna nádrž vrtáku (nejvýš o třetinu víc)', () => {
    const r = [1, 2, 3, 4, 5].map((s) => breach(2, s));
    expect(r.every((x) => x !== null)).toBe(true);
    const shots = median(r.map((x) => x!.shots));
    expect(shots).toBeGreaterThanOrEqual(TANK * 0.75);
    expect(shots).toBeLessThanOrEqual(TANK * 1.4);
    // jedna vrstva padne do jedné nádrže
    expect(median([1, 2, 3, 4, 5].map((s) => breach(2, s, 1)!.shots))).toBeLessThanOrEqual(TANK);
  }, 30_000);

  it('díru zacelí jeden stavitel: s plným zásobníkem do 12 s, s prázdným do půl minuty', () => {
    // §7.2 chce ~15 s; leží mezi plným (zásobník stačí) a prázdným (+1 plát za 2,5 s)
    const empty = [1, 2, 3].map((s) => repair(2, s, 0)!);
    const t = median(empty.map((x) => x.full));
    expect(t).toBeGreaterThan(10);
    expect(t).toBeLessThan(30);
    const full = [1, 2, 3].map((s) => repair(2, s)!);
    expect(full.every((x) => x.full > 0 && x.full < 12 && x.closed < 3)).toBe(true);
  }, 30_000);

  it('obrana vyhraje jeden na jednoho, proti dvěma ženistům ne vždy', () => {
    expect([1, 2, 3].map((s) => duel(1, 2, s, 40))).toEqual([null, null, null]);
    expect([1, 2, 3, 4].map((s) => duel(2, 2, s)).filter((x) => x !== null).length).toBeGreaterThanOrEqual(1);
  }, 60_000);
});
