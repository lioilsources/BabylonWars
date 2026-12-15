// Obrana ostrova (M7 část 2): vlny monster s životy a útokem, zásahy ověřené
// místností, zničení jádra, boti obránci vydrží pár vln a obtížnost roste.
import { describe, expect, it } from 'vitest';
import { Rng } from '../src/gen/features';
import { decodeMobs, MSG_MOBS, newNetState, type NetState } from '../src/net/codec';
import { NET, type ServerMsg } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { BOTS } from '../src/net/room-bots';
import { RoomCore } from '../src/net/room-core';
import { DEF, MOB_KINDS, waveHp, waveList, type Mob } from '../src/net/room-mobs';
import { playDefense } from '../scripts/bot-defense';

const SEED = 42;

const st = (x: number, y: number, z: number): NetState => {
  const s = newNetState();
  s.pos.x = x; s.pos.y = y; s.pos.z = z;
  return s;
};

interface Spy { fight: { f: Map<number, { hp: number; kills: number; pts: number; team: number }>; score: [number, number]; def?: { hp: number; wave: number; swarm: { mobs: Map<number, Mob> } } } | null }

/** Místnost s klienty bez zpoždění; tiká jako Worker; zachytí, co dostal hráč */
class Net {
  now = 1_000_000;
  q: (() => void)[] = [];
  room: RoomCore;
  conns = new Map<number, RoomClient>();
  got: (ServerMsg | { t: 'mobs'; n: number })[] = [];
  seen: ServerMsg[] = [];
  private nextTick = 0;
  constructor() {
    const rng = new Rng(11);
    this.room = new RoomCore({
      send: (id, d) => {
        const c = this.conns.get(id);
        if (!c) return;
        if (typeof d === 'string') this.got.push(JSON.parse(d) as ServerMsg);
        else if (new DataView(d).getUint8(0) === MSG_MOBS) this.got.push({ t: 'mobs', n: decodeMobs(d)?.mobs.length ?? -1 });
        this.q.push(() => c.receive(d));
      },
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
  run(ms: number, step: () => void = () => {}): void {
    for (const end = this.now + ms; this.now < end;) {
      this.now += 20;
      for (const fn of this.q.splice(0)) fn();
      if (this.now >= this.nextTick) { this.nextTick = this.now + BOTS.TICK_MS; this.room.tick(); }
      step();
    }
  }
}

describe('Obrana ostrova', () => {
  it('vlny rostou: víc monster a životů, boss v každé 5. vlně', () => {
    for (let n = 1; n < 12; n++) {
      expect(waveList(n + 1, 3).length).toBeGreaterThanOrEqual(waveList(n, 3).length);
      if ((n + 1) % DEF.BOSS_EVERY && n % DEF.BOSS_EVERY) expect(waveHp(n + 1, 3)).toBeGreaterThan(waveHp(n, 3));
    }
    expect(waveList(5, 3)).toContain('boss');
    expect(waveList(4, 3)).not.toContain('boss');
    // víc obránců → víc monster
    expect(waveList(3, 6).length).toBeGreaterThan(waveList(3, 1).length);
  });

  it('zásah monstra ověří místnost (dostřel), sestřel dá body a skóre; monstra chodí snímkem', () => {
    const net = new Net();
    const a = net.connect('Ana');
    let me = st(0, 400, 0);
    const step = (): void => { me.pos.y += Math.sin(net.now / 300) * 0.05; a.update(me); };
    net.run(300, step);
    a.defense(false);
    a.roomMobs = true;                            // sám v místnosti: stav posílá kvůli monstrům (NetSession)
    net.run(NET.FIGHT_DELAY + DEF.PREP_MS + 200, step);
    const f = net.spy.fight!, d = f.def!;
    expect(d.wave).toBe(1);
    expect(net.room.ticking).toBe(true);          // monstra tikají i bez botů
    net.run(DEF.SPAWN_EVERY + 300, step);
    expect(net.got.some((m) => m.t === 'mobs' && m.n > 0)).toBe(true);
    // klient je správce monster, ale při Obraně kreslí monstra místnosti
    expect(a.manager).toBe(true);
    expect(a.sampleMobs().length).toBeGreaterThan(0);
    expect(a.events.some((e) => e.type === 'fight' && e.fight?.def?.wave === 1)).toBe(true);
    const mob = [...d.swarm.mobs.values()][0];
    // daleko: zásah se zahodí
    me = st(mob.pos.x + 2000, 400, mob.pos.z);
    net.run(200, step);
    a.mobHit(mob.id, false);
    net.run(100, step);
    expect(mob.hp).toBe(mob.max);
    // blízko: zásah platí, střelec ho dostane potvrzený
    me = st(mob.pos.x + 30, mob.pos.y, mob.pos.z);
    net.run(200, step);
    a.mobHit(mob.id, false);
    net.run(100, step);
    expect(mob.hp).toBe(mob.max - NET.GUN_DAMAGE);
    expect(net.got.some((m) => m.t === 'mhp' && m.id === mob.id && m.by === a.id)).toBe(true);
    expect(a.events.some((e) => e.type === 'mhp' && e.id === mob.id)).toBe(true);
    // dostřílet (kadence: dávka HIT_BURST, pak 10 za sekundu)
    for (let i = 0; i < 20 && d.swarm.mobs.has(mob.id); i++) {
      me = st(mob.pos.x + 30, mob.pos.y, mob.pos.z);
      a.mobHit(mob.id, false);
      net.run(150, step);
    }
    expect(d.swarm.mobs.has(mob.id)).toBe(false);
    const x = f.f.get(a.id)!;
    expect(x.kills).toBe(1);
    expect(x.pts).toBe(MOB_KINDS[mob.kind].pts);
    expect(f.score[1]).toBe(1);
  });

  it('bez obránců monstra zničí jádro a zápas skončí', () => {
    const net = new Net();
    const a = net.connect('Ana');
    // hráč daleko od jádra (monstra ho nenajdou), hýbe se (nečinnost)
    const step = (): void => a.update(st(3000, 400 + Math.sin(net.now / 300), 3000));
    net.run(300, step);
    a.defense(false);
    net.run(NET.FIGHT_DELAY + 200, step);
    const f = net.spy.fight!;
    let low: number = DEF.CORE_HP;
    net.run(240_000, () => { step(); if (f.def) low = Math.min(low, f.def.hp); });
    expect(low).toBe(0);
    expect(net.spy.fight).toBeNull();
    const end = net.seen.find((m) => m.t === 'end');
    expect(end?.t === 'end' && end.def?.hp).toBe(0);
    expect(net.got.some((m) => m.t === 'core')).toBe(true);
    expect(net.seen.some((m) => m.t === 'fight' && m.ev?.k === 'coreDown')).toBe(true);
    expect(net.room.ticking).toBe(false);
  });

  it('boti obránci odrazí aspoň 3 vlny, vlny sílí', () => {
    const r = playDefense(1, 4);
    expect(r.cleared).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < r.waves.length; i++) expect(r.waves[i].hp).toBeGreaterThan(r.waves[i - 1].hp);
    expect(r.kills).toBeGreaterThan(10);
  });
});
