// Boti místnosti (M7 část 1): doplnění týmů, náhrada při příchodu a odchodu,
// stavba a vrták v Obléhání, střelba a odveta.
import { describe, expect, it } from 'vitest';
import { Rng } from '../src/gen/features';
import { newNetState, type NetState } from '../src/net/codec';
import { NET, type ServerMsg } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { BOTS, BotTerrain, fortPlan, lineup, pathClear, cellKey } from '../src/net/room-bots';
import { RoomCore } from '../src/net/room-core';
import { pickArena } from '../src/sim/arena';
import { buildRule } from '../src/sim/build';
import { playSiege } from '../scripts/bot-siege';

const SEED = 42;

const st = (x: number, y: number, z: number): NetState => {
  const s = newNetState();
  s.pos.x = x; s.pos.y = y; s.pos.z = z;
  return s;
};

interface Spy { fight: { f: Map<number, { team: number; role: number; hp: number; back: number }>; armor: Map<number, unknown> } | null }

/** Místnost s klienty bez zpoždění; tiká jako Worker (BOTS.TICK_MS) */
class Net {
  now = 1_000_000;
  q: (() => void)[] = [];
  room: RoomCore;
  conns = new Map<number, RoomClient>();
  seen: ServerMsg[] = [];
  private nextTick = 0;
  constructor() {
    const rng = new Rng(7);
    this.room = new RoomCore({
      send: (id, d) => { const c = this.conns.get(id); if (c) this.q.push(() => c.receive(d)); },
      close: (id) => { this.conns.delete(id); },
      spectate: (m) => { this.seen.push(m); },
    }, () => this.now, undefined, () => rng.next());
  }
  get spy(): Spy { return this.room as unknown as Spy; }
  connect(name: string): RoomClient {
    const id = this.room.open();
    const c = new RoomClient({ send: (d) => this.q.push(() => this.room.message(id, d)) }, name, () => this.now, SEED);
    this.conns.set(id, c);
    c.opened();
    return c;
  }
  leave(c: RoomClient): void { this.conns.forEach((v, id) => { if (v === c) { this.conns.delete(id); this.room.close(id); } }); }
  run(ms: number, step: () => void = () => {}): void {
    for (const end = this.now + ms; this.now < end;) {
      this.now += 20;
      for (const fn of this.q.splice(0)) fn();
      if (this.now >= this.nextTick) { this.nextTick = this.now + BOTS.TICK_MS; this.room.tick(); }
      step();
    }
  }
}

const bots = (net: Net): number[] => [...(net.spy.fight?.f.keys() ?? [])].filter((id) => id >= BOTS.ID0);

describe('boti místnosti', () => {
  it('doplní týmy, nepočítají se mezi hráče, posílají stav; příchozí vezme místo botovi, odchozího nahradí bot', () => {
    const net = new Net();
    const a = net.connect('Ana');
    const here = st(0, 400, 0);
    net.run(500, () => a.update(here));
    a.siege(true);
    net.run(NET.FIGHT_DELAY + 1000, () => a.update(here));
    expect(net.spy.fight!.f.size).toBe(2 * BOTS.TEAM);
    expect(bots(net)).toHaveLength(2 * BOTS.TEAM - 1);
    expect(net.room.count).toBe(1);
    expect(net.room.ticking).toBe(true);
    // klient je zná jako ostatní hráče a dostává jejich stav (obránci už létají)
    expect(a.peers.size).toBe(2 * BOTS.TEAM - 1);
    const alive = [...a.peers.values()].filter((p) => p.track.last && p.track.last.pos.y !== 0);
    expect(alive.length).toBeGreaterThan(0);
    // správce monster zůstává hráč
    expect(a.manager).toBe(true);
    // druhý hráč vezme místo botovi
    const b = net.connect('Bo');
    net.run(500, () => { a.update(here); b.update(here); });
    expect(net.spy.fight!.f.size).toBe(2 * BOTS.TEAM);
    expect(bots(net)).toHaveLength(2 * BOTS.TEAM - 2);
    expect(b.peers.size).toBe(2 * BOTS.TEAM - 1);
    // odchod: bot místo něj
    net.leave(b);
    net.run(300, () => a.update(here));
    expect(bots(net)).toHaveLength(2 * BOTS.TEAM - 1);
    // poslední hráč odešel: zápas s boty zmizí
    net.leave(a);
    net.run(300);
    expect(net.spy.fight).toBeNull();
    expect(net.room.ticking).toBe(false);
  });

  it('bez botů (nobots) jako dřív; role botů podle sestavy bez rolí hráčů', () => {
    const net = new Net();
    const a = net.connect('Ana');
    net.run(300, () => a.update(st(0, 400, 0)));
    a.siege(false);
    net.run(NET.FIGHT_DELAY, () => a.update(st(0, 400, 0)));
    expect(net.spy.fight!.f.size).toBe(1);
    expect(net.room.ticking).toBe(false);
    // sestavy: obránci mají stavitele, útočníci dva ženisty
    expect(lineup('siege', false)[0]).toBe(0);
    expect(lineup('siege', true).slice(0, 2)).toEqual([2, 2]);
  });

  it('Obléhání bot proti botům: stavitel postaví pevnost podle pravidel, ženista ji prorazí, vlajka se sebere', () => {
    const arena = pickArena(SEED), t = new BotTerrain(SEED);
    const plan = fortPlan(arena, 1, t);
    expect(plan.length).toBeGreaterThan(30);
    for (const p of plan) expect(buildRule(arena, 1, p.x, p.y, p.z)).toBeNull();
    const runs = [1, 2, 3].map((s) => playSiege(s));
    for (const r of runs) {
      expect(r.edits).toBeGreaterThan(100);   // pláty, opravy a vrták jdou logem
      expect(r.breaches).toBeGreaterThan(0);
      expect(r.kills).toBeGreaterThan(5);
    }
    expect(runs.reduce((n, r) => n + r.takes, 0)).toBeGreaterThan(0);
  });

  it('pevnost bez díry je neprůletná, s dírou průletná', () => {
    const armor = new Map<number, { l: number; team: 1 | 2 }>();
    for (let y = -4; y <= 4; y++) for (let z = -4; z <= 4; z++) armor.set(cellKey(0, y, z), { l: 3, team: 1 });
    const a = { x: -10, y: 0, z: 0 }, b = { x: 10, y: 0, z: 0 };
    expect(pathClear(armor, a, b)).toBe(false);
    for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) armor.delete(cellKey(0, y, z));
    expect(pathClear(armor, a, b)).toBe(true);
  });

  it('bot střílí na hráče: místnost mu ubírá trup', () => {
    const net = new Net();
    const a = net.connect('Ana');
    a.role(2);
    const me = st(0, 400, 0);
    net.run(300, () => a.update(me));
    a.fight(true);
    net.run(NET.FIGHT_DELAY + 500, () => a.update(me));
    // hráč visí nad domovským ostrovem mezi týmy; boti soupeře ho najdou a střílí
    const x = net.spy.fight!.f.get(a.id)!;
    const hull = x.hp;
    let low = hull;
    net.run(40_000, () => { low = Math.min(low, x.hp); a.update(me); });
    expect(low).toBeLessThan(hull);
  });

  it('odveta: po konci hlasuje většina, začne stejný mód se stejnými týmy', () => {
    const net = new Net();
    const a = net.connect('Ana'), b = net.connect('Bo');
    // pohyb (jinak by je místnost po 2 min vyřadila jako nečinné)
    const step = (): void => { const w = Math.sin(net.now / 500); a.update(st(0, 400 + w, 0)); b.update(st(5, 400 + w, 0)); };
    net.run(300, step);
    a.ctf(true);
    net.run(NET.FIGHT_DELAY + 200, step);
    const teams = [a.id, b.id].map((id) => net.spy.fight!.f.get(id)!.team);
    net.run(NET.CTF_MS + NET.OT_MS + 1000, step);
    expect(net.spy.fight).toBeNull();
    expect(bots(net)).toHaveLength(0);
    a.rematch();
    net.run(200, step);
    expect(net.spy.fight).toBeNull();                         // 1 ze 2 nestačí
    expect(net.seen.some((m) => m.t === 'end')).toBe(true);
    b.rematch();
    net.run(200, step);
    const f = net.spy.fight!;
    expect(f).not.toBeNull();
    expect([a.id, b.id].map((id) => f.f.get(id)!.team)).toEqual(teams);
    expect(bots(net).length).toBeGreaterThan(0);
    // odveta se netýká probíhajícího zápasu
    a.rematch();
    net.run(200, step);
    expect(net.spy.fight).toBe(f);
  });
});
