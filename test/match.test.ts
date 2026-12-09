import { describe, expect, it } from 'vitest';
import { TICK_DT } from '../src/sim/constants';
import { frameSpawn, islandForCell, islandsWithin, nearestIsland, type Island } from '../src/gen/islands';
import { solidAtWorld } from '../src/gen/generator';
import { emptyInput } from '../src/sim/input';
import { Match, type MatchEvent } from '../src/sim/match';
import { Sim } from '../src/sim/sim';
import { WEAPON } from '../src/sim/weapons';
import type { WorldQuery } from '../src/sim/world-query';
import { newSweep, sweepSphere } from '../src/voxel/sweep';

// prázdný vesmír: nic pevného, spawn v (0, 500, 0)
function emptyWorld(): WorldQuery {
  const solid = (): boolean => false;
  const sw = newSweep();
  return {
    isSolid: solid,
    sweep: (fx, fy, fz, tx, ty, tz, r) => sweepSphere(solid, fx, fy, fz, tx, ty, tz, r, 0.5, sw),
    spawnNear: () => ({ x: 0, y: 500, z: 0, yaw: 0 }),
  };
}
const fakeIsland = (x = 0, y = 300, z = 0, radius = 100): Island => ({ ...islandForCell(0, 0, 42)!, x, y, z, radius });

/** hráč v (0,500,0) míří po +Z; terč stojí v ponorce 60 m před ním */
function duel(team: 0 | 1 | 2 = 2): { m: Match; target: ReturnType<Match['addBot']> & object } {
  const w = emptyWorld();
  const local = new Sim(w, { x: 0, y: 500, z: 0, yaw: 0 }, 'sub', 'free');
  const m = new Match(w, local);
  const target = m.addBot(fakeIsland(), team, 'sub')!;
  target.sim.respawn({ x: 0, y: 500, z: 60, yaw: 0 });
  // terč bez mozku: stojí na místě
  (target as { bot: unknown }).bot = null;
  return { m, target };
}

describe('Match (M0)', () => {
  it('samotný hráč v Matchi letí přesně jako samotný Sim', () => {
    const w = emptyWorld(), sp = { x: 0, y: 500, z: 0, yaw: 0.3 };
    const a = new Sim(w, sp, 'space', 'direct'), b = new Sim(w, sp, 'space', 'direct');
    const m = new Match(w, b);
    const f = emptyInput();
    for (let i = 0; i < 600; i++) {
      f.thrust = Math.sin(i * 0.01); f.aimDX = 0.01 * Math.cos(i * 0.02); f.aimDY = 0.005; f.roll = i % 120 < 60 ? 1 : 0;
      f.fire = i % 50 < 10;
      a.tick(f, 1, TICK_DT); m.tick(f, 1, TICK_DT);
    }
    expect(b.ship.pos).toEqual(a.ship.pos);
    expect(b.ship.att).toEqual(a.ship.att);
    expect(b.pilot.score).toEqual(a.pilot.score);
  });

  it('kulka zasáhne nepřítele, ubere trup a hlásí kdo koho', () => {
    const { m, target } = duel(2);
    const f = emptyInput();
    f.fire = true;
    const ev: MatchEvent[] = [];
    for (let i = 0; i < 30; i++) { m.tick(f, 1, TICK_DT); ev.push(...m.events); m.events.length = 0; }
    const hits = ev.filter((e) => e.type === 'hit');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatchObject({ by: m.localId, target: target.id, damage: WEAPON.GUN_DAMAGE });
    expect(target.sim.ship.hp).toBe(100 - hits.length * WEAPON.GUN_DAMAGE);
  });

  it('spoluhráč a vlastní loď zásah nedostanou', () => {
    const { m, target } = duel(1);
    const f = emptyInput();
    f.fire = true;
    for (let i = 0; i < 60; i++) m.tick(f, 1, TICK_DT);
    expect(target.sim.ship.hp).toBe(100);
    expect(m.local.ship.hp).toBe(100);
    expect(m.events.some((e) => e.type === 'hit')).toBe(false);
  });

  it('sestřel: kill událost, body hráči, terč se po 3 s vrátí', () => {
    const { m, target } = duel(2);
    const f = emptyInput();
    f.fire = true;
    const ev: MatchEvent[] = [];
    for (let i = 0; i < 240 && !target.sim.dead; i++) { m.tick(f, 1, TICK_DT); ev.push(...m.events); m.events.length = 0; }
    expect(target.sim.dead).toBe(true);
    expect(ev.filter((e) => e.type === 'kill')).toEqual([{ type: 'kill', by: m.localId, target: target.id }]);
    expect(ev.some((e) => e.type === 'ship' && e.id === target.id && e.e.type === 'explode')).toBe(true);
    expect(m.localShip.kills).toBe(1);
    expect(target.deaths).toBe(1);
    expect(m.local.pilot.score).toBeGreaterThanOrEqual(100);
    f.fire = false;
    for (let i = 0; i < 200; i++) m.tick(f, 1, TICK_DT);
    expect(target.sim.dead).toBe(false);
    expect(target.sim.ship.hp).toBe(100);
  });

  it('bot krouží kolem ostrova: drží výšku a vzdálenost a nespadne', () => {
    const w = emptyWorld();
    const m = new Match(w, new Sim(w, { x: 0, y: 500, z: 0, yaw: 0 }, 'sub', 'free'));
    const isl = fakeIsland(1000, 300, 1000, 120);
    const bot = m.addBot(isl, 2)!;
    const f = emptyInput();
    // 20 s na usazení na kružnici, pak 60 s měření
    for (let i = 0; i < 20 * 60; i++) m.tick(f, 1, TICK_DT);
    const s = bot.sim.ship, b = bot.bot!;
    let ang = 0, last = Math.atan2(s.pos.x - b.cx, s.pos.z - b.cz), maxRoll = 0;
    for (let i = 0; i < 60 * 60; i++) {
      m.tick(f, 1, TICK_DT);
      const d = Math.hypot(s.pos.x - b.cx, s.pos.z - b.cz);
      expect(Math.abs(d - b.r)).toBeLessThan(25);
      expect(Math.abs(s.pos.y - b.alt)).toBeLessThan(15);
      const a = Math.atan2(s.pos.x - b.cx, s.pos.z - b.cz);
      let da = a - last; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
      ang += da; last = a;
      // křídla zhruba vodorovně (složka Y pravého křídla)
      const r = 2 * (s.att.x * s.att.y + s.att.w * s.att.z);
      maxRoll = Math.max(maxRoll, Math.abs(r));
    }
    expect(bot.sim.dead).toBe(false);
    // 28 m/s po kružnici R ≈ 190 m: za minutu ~1,4 oběhu
    expect(Math.abs(ang)).toBeGreaterThan(2 * Math.PI);
    expect(maxRoll).toBeLessThan(0.35);
  });

  it('boti ve skutečném světě (seed 42) minutu krouží bez nárazu', () => {
    const seed = 42, solid = (x: number, y: number, z: number): boolean => solidAtWorld(x, y, z, seed);
    const sw = newSweep();
    const w: WorldQuery = {
      isSolid: solid,
      sweep: (fx, fy, fz, tx, ty, tz, r) => sweepSphere(solid, fx, fy, fz, tx, ty, tz, r, 0.5, sw),
      spawnNear: () => frameSpawn(islandForCell(0, 0, seed)!),
    };
    const home = islandForCell(0, 0, seed)!;
    const m = new Match(w, new Sim(w, frameSpawn(home), 'sub', 'free', seed));
    // jako /bot ve hře: ostrov nejbližší ke spawnu (jeho kružnice vede skrz
    // domov) + domov a sousedé
    const sp = frameSpawn(home);
    const isls = [nearestIsland(sp.x, sp.z, seed)!.isl, home, ...islandsWithin(home.x, home.z, 700, seed).filter((i) => i !== home).slice(0, 2)];
    for (const isl of isls) { m.addBot(isl, 2); m.addBot(isl, 2); }
    const f = emptyInput();
    const crashes: string[] = [];
    for (let i = 0; i < 60 * 60; i++) {
      m.tick(f, 1, TICK_DT);
      for (const e of m.events) if (e.type === 'ship' && (e.e.type === 'crash' || e.e.type === 'died')) crashes.push(`${e.id}:${e.e.type}@${i}`);
      m.events.length = 0;
    }
    expect(crashes).toEqual([]);
  }, 60_000);

  it('loď ze sítě se netiká a zásahy ji zatím míjí (autorita až v M4)', () => {
    const { m } = duel(2);
    const r = m.addRemote('Ana', 2)!;
    r.sim.ship.pos.x = 0; r.sim.ship.pos.y = 500; r.sim.ship.pos.z = 30;
    const f = emptyInput();
    f.fire = true; f.thrust = 1;
    for (let i = 0; i < 120; i++) m.tick(f, 1, TICK_DT);
    expect(r.sim.ship.pos).toEqual({ x: 0, y: 500, z: 30 });
    expect(r.sim.ship.hp).toBe(100);
    expect(r.remote).toBe(true);
    expect(m.remove(r.id)).toBe(true);
  });

  it('Přestřelka: zásah hráče ze sítě jen nahlásí, vlastní poškození jde místnosti', () => {
    const { m } = duel(2);
    const r = m.addRemote('Ana', 2)!;
    r.sim.ship.pos.x = 0; r.sim.ship.pos.y = 500; r.sim.ship.pos.z = 30;
    m.pvp = true;
    m.local.roomHp = true;
    const f = emptyInput();
    f.fire = true;
    const ev: MatchEvent[] = [];
    for (let i = 0; i < 30; i++) { m.tick(f, 1, TICK_DT); ev.push(...m.events); m.events.length = 0; }
    const hits = ev.filter((e) => e.type === 'hit' && e.target === r.id);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatchObject({ by: m.localId, remote: true, drill: false });
    expect(r.sim.ship.hp).toBe(100); // rozhodne místnost
    // spoluhráč ze sítě zásah nedostane
    r.team = 1;
    ev.length = 0;
    for (let i = 0; i < 30; i++) { m.tick(f, 1, TICK_DT); ev.push(...m.events); m.events.length = 0; }
    expect(ev.some((e) => e.type === 'hit' && e.target === r.id)).toBe(false);
    // vlastní poškození: jen událost, životy a smrt řídí síť
    m.local.events.length = 0;
    m.local.damage(500, true);
    expect(m.local.ship.hp).toBe(100);
    expect(m.local.dead).toBe(false);
    expect(m.local.events).toContainEqual({ type: 'hurt', damage: 500 });
    m.local.kill();
    for (let i = 0; i < 600; i++) m.tick(emptyInput(), 1, TICK_DT);
    expect(m.local.dead).toBe(true); // bez vlny se sám nevrátí
  });

  it('cizí střely se kreslí podle příznaku spouště, nikoho nezasáhnou', () => {
    const { m, target } = duel(2);
    const r = m.addRemote('Ana', 2)!;
    r.sim.ship.pos.z = -60; r.sim.ship.pos.y = 500;
    r.firing = 1;
    for (let i = 0; i < 30; i++) m.tick(emptyInput(), 1, TICK_DT);
    expect(r.sim.weapons.bullets.some((b) => b.alive)).toBe(true);
    expect(target.sim.ship.hp).toBe(100);
    expect(m.local.ship.hp).toBe(100);
  });

  it('boti: strop lodí a úklid', () => {
    const w = emptyWorld();
    const m = new Match(w, new Sim(w, { x: 0, y: 500, z: 0, yaw: 0 }, 'sub', 'free'));
    let n = 0;
    while (m.addBot(fakeIsland(), 2)) n++;
    expect(n).toBe(8);
    expect(m.clearBots()).toBe(8);
    expect(m.ships.size).toBe(1);
    expect(m.remove(m.localId)).toBe(false);
  });
});
