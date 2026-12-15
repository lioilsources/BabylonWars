import { describe, expect, it } from 'vitest';
import { Rng } from '../src/gen/features';
import { newNetState, type NetState } from '../src/net/codec';
import {
  applyOp, capsuleOp, decayOp, degradeOp, isOrdered, OP_DECAY, opSize, plateOp, readOp, repairOp, writeOp, type EditOp,
} from '../src/net/edits';
import { NET, PTS } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { RoomCore } from '../src/net/room-core';
import { aimBuild, BUILD, buildRule, inSight } from '../src/sim/build';
import { pickArena } from '../src/sim/arena';
import { Weapons } from '../src/sim/weapons';
import { createShip } from '../src/sim/flight';
import { vec3 } from '../src/sim/math';
import type { SimEvent } from '../src/sim/tricks';
import { ARMOR_1, ARMOR_2, ARMOR_3, armorLevel } from '../src/voxel/armor';
import { AIR, NODE_WALKABLE } from '../src/voxel/registry';
import { VoxelWorld } from '../src/voxel/world';

const SEED = 42;
const bytes = (op: EditOp): Uint8Array => { const b = new Uint8Array(opSize(op)); writeOp(new DataView(b.buffer), 0, op); return b; };
const use = (w: VoxelWorld, op: EditOp): void => { w.setNodes(applyOp(w.exact, op).batch); };
const lvl = (w: VoxelWorld, x: number, y: number, z: number): number => armorLevel(w.exactNodeAt(x, y, z));

/** první vzduch nad terénem ve sloupci (x, z) */
function surface(w: VoxelWorld, x: number, z: number): number {
  for (let y = 700; y > 150; y--) if (NODE_WALKABLE[w.exactNodeAt(x, y, z)]) return y + 1;
  throw new Error('bez terénu');
}

describe('pancíř: operace', () => {
  it('cesta tam a zpět; nesmysly zahodí', () => {
    for (const op of [plateOp(3, -4, 5, 2), degradeOp(1.5, 2, -3.25, 1.5), repairOp(0, 1, 2, 2), decayOp(3)])
      expect(readOp(new DataView(bytes(op).buffer), 0)).toEqual(op);
    const bad = bytes(plateOp(0, 0, 0, 0)); bad[1] = 4;      // osa 3 neexistuje
    expect(readOp(new DataView(bad.buffer), 0)).toBeNull();
    expect(isOrdered(capsuleOp(0, 0, 0, 0, 0, 0, 2).kind)).toBe(false);
    expect(isOrdered(OP_DECAY)).toBe(true);
  });

  it('plát 3×3×1, vrták sníží úroveň, oprava vrátí, rozpad ubere všude', () => {
    const w = new VoxelWorld(SEED);
    use(w, plateOp(0, 600, 0, 2));                            // kolmo na z: x, y ±1
    expect(w.edits.armorCells()).toHaveLength(27);
    expect(lvl(w, 1, 601, 0)).toBe(3);
    expect(lvl(w, 0, 600, 1)).toBe(0);
    use(w, degradeOp(0, 600, 1, BUILD.DEGRADE_R));             // rohy jsou 1,73 m daleko
    expect(lvl(w, 0, 600, 0)).toBe(2);
    expect(lvl(w, 1, 601, 0)).toBe(3);
    use(w, degradeOp(0, 600, 1, BUILD.DEGRADE_R));
    expect(w.exactNodeAt(1, 600, 0)).toBe(ARMOR_1);
    use(w, repairOp(0, 600, 0, BUILD.REPAIR_R));
    expect(w.exactNodeAt(1, 600, 0)).toBe(ARMOR_3);
    use(w, degradeOp(0, 600, 1, BUILD.DEGRADE_R));
    use(w, decayOp(1));
    expect([w.exactNodeAt(0, 600, 0), w.exactNodeAt(1, 601, 0)]).toEqual([ARMOR_1, ARMOR_2]);
    const res = applyOp(w.exact, decayOp(3));
    expect(res.removed.length / 4).toBe(9);                   // sutina
    w.setNodes(res.batch);
    expect(w.edits.armorCells()).toHaveLength(0);
    expect(w.exactNodeAt(0, 600, 0)).toBe(AIR);
  });

  it('kopání pancíř obchází; kopání a stavba nezávisí na pořadí', () => {
    const r = new Rng(9);
    const y0 = surface(new VoxelWorld(SEED), 0, 0);
    const carves: EditOp[] = [], armor: EditOp[] = [];
    for (let i = 0; i < 30; i++) {
      const x = (r.next() - 0.5) * 40, z = (r.next() - 0.5) * 40, y = y0 + (r.next() - 0.7) * 10;
      carves.push(capsuleOp(x, y, z, x, y, z, 2 + r.next() * 3));
      armor.push(r.next() < 0.7 ? plateOp(Math.round(x), Math.round(y), Math.round(z), Math.floor(r.next() * 3)) : degradeOp(x, y, z, 1.5));
    }
    // pancíř v pořadí logu, kopání kdykoli (autor ho vykope hned, ostatní v logu)
    const a = new VoxelWorld(SEED), b = new VoxelWorld(SEED);
    for (let i = 0; i < 30; i++) { use(a, carves[i]); use(a, armor[i]); }
    for (const op of armor) use(b, op);
    for (const op of [...carves].reverse()) use(b, op);
    expect(a.edits.armorCells().length).toBeGreaterThan(50);
    expect(b.edits.dump()).toEqual(a.edits.dump());
    // kráter přes plát: pancíř zůstane
    const n = a.edits.armorCells().length;
    for (let i = 0; i < 30; i += 3) use(a, carves[i]);
    expect(a.edits.armorCells()).toHaveLength(n);
  });
});

describe('stavěč', () => {
  it('míří na terén → plát před plochou, na poškozený pancíř → oprava, na celý → další plát, do prázdna nic', () => {
    const w = new VoxelWorld(SEED);
    const y = surface(w, 0, 0);
    const aim = aimBuild(w.exact.nodeAt, 0, y + 8, 0, 0, -1, 0)!;
    expect(aim).toEqual({ kind: 'plate', x: 0, y, z: 0, axis: 1 });
    use(w, plateOp(aim.x, aim.y, aim.z, 1));
    expect(aimBuild(w.exact.nodeAt, 0, y + 8, 0, 0, -1, 0)).toEqual({ kind: 'plate', x: 0, y: y + 1, z: 0, axis: 1 });
    use(w, degradeOp(0, y, 0, BUILD.DEGRADE_R));
    expect(aimBuild(w.exact.nodeAt, 0, y + 8, 0, 0, -1, 0)).toMatchObject({ kind: 'repair' });
    expect(aimBuild(w.exact.nodeAt, 0, y + 40, 0, 0, -1, 0)).toBeNull();   // dál než 14 m
  });

  it('zásobník: plát jen s cooldownem, doplňuje se po 2,5 s', () => {
    const wp = new Weapons(), s = createShip(vec3(0, 500, 0), 0, 'sub'), ev: SimEvent[] = [];
    wp.setTools(['gun', 'build']);
    expect(wp.cycle()).toBe('build');
    wp.plates = 0;
    for (let i = 0; i < 90; i++) { wp.step(1 / 60, () => false, ev); wp.trigger(true, s, 1 / 60, ev); }
    expect(ev.filter((e) => e.type === 'build')).toHaveLength(Math.ceil(1.5 / BUILD.COOLDOWN));   // 1,5 s
    expect(ev.some((e) => e.type === 'shot')).toBe(false);
    expect(wp.plates).toBeCloseTo(1500 / BUILD.REFILL_MS, 5);
    wp.setTools(['gun']);
    expect(wp.weapon).toBe('gun');
  });

  it('radar na dohled: do 250 m od spoluhráče nebo 300 m od věže', () => {
    const o = { x: 0, y: 0, z: 0 };
    expect(inSight({ x: 240, y: 0, z: 0 }, [o], null)).toBe(true);
    expect(inSight({ x: 260, y: 0, z: 0 }, [o], null)).toBe(false);
    expect(inSight({ x: 260, y: 0, z: 0 }, [], { x: 0, y: 0, z: 0 })).toBe(true);
    expect(inSight({ x: 310, y: 0, z: 0 }, [o], o)).toBe(false);
  });

  it('pravidla místa: do 80 m od vlastní vlajky, ne u ní, ne u spawnu', () => {
    const ar = pickArena(SEED), f = ar.spot[0];
    expect(buildRule(ar, 1, f.x + 20, f.y, f.z)).toBeNull();
    expect(buildRule(ar, 1, f.x + 2, f.y, f.z)).toBe('flag');
    expect(buildRule(ar, 1, f.x + 100, f.y, f.z)).toBe('far');
    expect(buildRule(ar, 2, f.x + 20, f.y, f.z)).toBe('far');           // cizí vlajka
  });
});

const st = (x: number, y: number, z: number): NetState => {
  const s = newNetState();
  s.pos.x = x; s.pos.y = y; s.pos.z = z;
  return s;
};

/** Místnost a klienti bez zpoždění (zprávy se doručí v dalším kroku) */
class Net {
  now = 1_000_000;
  q: (() => void)[] = [];
  room: RoomCore;
  conns = new Map<number, RoomClient>();
  constructor() {
    this.room = new RoomCore({ send: (id, d) => { const c = this.conns.get(id); if (c) this.q.push(() => c.receive(d)); }, close: () => {} }, () => this.now);
  }
  connect(name: string): RoomClient {
    const id = this.room.open();
    const c = new RoomClient({ send: (d) => this.q.push(() => this.room.message(id, d)) }, name, () => this.now, SEED);
    this.conns.set(id, c);
    c.opened();
    return c;
  }
  run(ms: number, step: () => void): void {
    for (const end = this.now + ms; this.now < end;) {
      this.now += 16;
      for (const fn of this.q.splice(0)) fn();
      step();
    }
  }
}

describe('pancíř v místnosti (Obléhání)', () => {
  it('stavitel staví u vlajky, ženista vrtá: body, zásobník, strop; klienti mají stejný pancíř; druhé kolo ho smaže', () => {
    const net = new Net();
    const a = net.connect('Ana'), b = net.connect('Bo');
    const wa = new VoxelWorld(SEED), wb = new VoxelWorld(SEED);
    const ar = pickArena(SEED), f = ar.spot[0];
    const pa = { x: f.x + 28, y: f.y + 5, z: f.z + 4 }, pb = { x: f.x + 40, y: f.y + 5, z: f.z };
    // plát i: mřížka 4 × n po 3 m ve stěně kolmé na x
    const at = (i: number): [number, number, number] => [f.x + 20, f.y + 3 * Math.floor(i / 4), f.z + 3 * (i % 4)];
    const pts = (id: number): number => (net.room as unknown as { fight: { f: Map<number, { pts: number }> } }).fight.f.get(id)!.pts;
    const step = (): void => {
      a.update(st(pa.x, pa.y + Math.sin(net.now / 400) * 0.3, pa.z));
      b.update(st(pb.x, pb.y + Math.sin(net.now / 400) * 0.3, pb.z));
      for (const [c, w] of [[a, wa], [b, wb]] as const) for (const op of c.incoming.splice(0)) use(w, op);
    };
    net.run(1000, step);
    a.role(0); b.role(2);                                    // stavitel a ženista
    net.run(200, step);
    a.siege();
    net.run(NET.FIGHT_DELAY + 500, step);
    // stavba: 14 plátů naráz, projde zásobník (12); daleko od vlajky nic
    for (let i = 0; i < 14; i++) a.edit(plateOp(...at(i), 0));
    a.edit(plateOp(f.x + 20, f.y, f.z + 90, 0));
    net.run(500, step);
    expect(wa.edits.armorCells()).toHaveLength(12 * 9 * 3);
    expect(wb.edits.dump()).toEqual(wa.edits.dump());
    // ženista smí až po přípravě; vrták do plátu 0 (3 zásahy = zničený)
    const hitAt = (i: number): EditOp => { const [x, y, z] = at(i); return degradeOp(x + 0.5, y, z, BUILD.DEGRADE_R); };
    b.edit(hitAt(0));
    net.run(300, step);
    expect(lvl(wa, ...at(0))).toBe(3);
    net.run(NET.SIEGE_PREP_MS, step);
    for (let i = 0; i < 10; i++) { b.edit(hitAt(i)); b.edit(hitAt(i)); b.edit(hitAt(i)); net.run(100, step); }
    net.run(300, step);
    expect(wb.edits.dump()).toEqual(wa.edits.dump());
    expect(wa.edits.armorCells()).toHaveLength(2 * 9 * 3);
    // 30 zásahů do pancíře stavitele → 3 × ARMOR; 10 zničených plátů → 10 × PLATE_KILL,
    // k tomu jednou BREACH za první průraz pevnosti v kole
    expect(pts(a.id)).toBe(3 * PTS.ARMOR);
    expect(pts(b.id)).toBe(10 * PTS.PLATE_KILL + PTS.BREACH);
    // oprava: stavitel obnoví poškozený plát 11 (úrovně 2 → 3), 9 úrovní = REPAIR
    b.edit(hitAt(11)); net.run(200, step);
    expect(lvl(wa, ...at(11))).toBe(2);
    const before = pts(a.id);
    a.edit(repairOp(at(11)[0] + 0.5, at(11)[1], at(11)[2], BUILD.REPAIR_R));
    net.run(300, step);
    expect(lvl(wa, ...at(11))).toBe(3);
    expect(pts(a.id)).toBe(before + PTS.REPAIR);
    // klient sám rozpad poslat nesmí
    b.edit(decayOp(3)); net.run(200, step);
    expect(wa.edits.armorCells()).toHaveLength(2 * 9 * 3);
    expect(wb.edits.dump()).toEqual(wa.edits.dump());
    // druhé kolo (konec času prvního): pancíř zmizí u všech
    net.run(NET.SIEGE_ROUND_MS, step);
    expect(wa.edits.armorCells()).toHaveLength(0);
    expect(wb.edits.armorCells()).toHaveLength(0);
  });
});

describe('radarová věž a léčení (místnost)', () => {
  it('věž: jedna na tým, stojí pláty, soupeř ji zničí (body); stavitel léčí spoluhráče do 15 m', () => {
    const net = new Net();
    const a = net.connect('Ana'), b = net.connect('Bo'), c = net.connect('Cyd');   // týmy 1, 2, 1
    const ar = pickArena(SEED), f = ar.spot[0];
    const pos = [{ x: f.x + 20, y: f.y + 6, z: f.z }, { x: f.x + 60, y: f.y + 6, z: f.z }, { x: f.x + 28, y: f.y + 6, z: f.z }];
    const step = (): void => [a, b, c].forEach((cl, k) => cl.update(st(pos[k].x, pos[k].y + Math.sin(net.now / 400) * 0.3, pos[k].z)));
    const room = net.room as unknown as { fight: { f: Map<number, { pts: number; hp: number }>; game: { towers: ({ hp: number } | null)[] } } };
    net.run(1000, step);
    a.role(0); b.role(2); c.role(1);
    net.run(200, step);
    a.ctf();
    net.run(NET.FIGHT_DELAY + 500, step);
    a.tower(f.x + 22, f.y + 1, f.z);
    a.tower(f.x + 24, f.y + 1, f.z);                          // druhá věž ne
    b.tower(f.x + 22, f.y + 1, f.z);                          // ženista nestaví
    net.run(300, step);
    const g = room.fight.game;
    expect(g.towers[0]).toMatchObject({ hp: BUILD.TOWER_HP });
    expect(g.towers[1]).toBeNull();
    const ev = (cl: RoomClient) => cl.events.filter((e) => e.type === 'fight').map((e) => (e as { ev?: { k: string } }).ev?.k).filter(Boolean);
    expect(ev(b)).toContain('tower');
    // soupeř ji sestřelí: kanón 8 → 8 zásahů (kadence žetonů)
    for (let i = 0; i < 12; i++) { b.towerHit(1, false); net.run(200, step); }
    expect(g.towers[0]).toBeNull();
    expect(ev(a)).toContain('towerDown');
    expect(room.fight.f.get(b.id)!.pts).toBe(PTS.TOWER_KILL);
    // léčení: Cyd (stíhačka, trup 70) dostane zásah a stojí 8 m od stavitele
    c.hurt(30);
    net.run(300, step);
    const hp0 = room.fight.f.get(c.id)!.hp;
    expect(hp0).toBe(40);
    net.run(4100, step);
    expect(room.fight.f.get(c.id)!.hp).toBeGreaterThanOrEqual(hp0 + 4 * BUILD.HEAL_HP);
    net.run(4000, step);
    expect(room.fight.f.get(c.id)!.hp).toBe(70);              // nejvýš plný trup
    expect(room.fight.f.get(a.id)!.pts).toBe(3 * PTS.HEAL);   // 30 bodů trupu
    // daleko (> 15 m) neléčí
    c.hurt(20); pos[2].x = f.x + 60;
    net.run(3000, step);
    expect(room.fight.f.get(c.id)!.hp).toBe(50);
  });
});
