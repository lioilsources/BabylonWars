import { describe, expect, it } from 'vitest';
import { Clock } from '../src/net/clock';
import { decodeSnap, decodeState, encodeSnap, encodeState, newNetState, STATE_SIZE, type NetState } from '../src/net/codec';
import { Track } from '../src/net/interp';
import { NET, parseRoomCode, PROTO, roomCode } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { RoomCore } from '../src/net/room-core';
import { Rng } from '../src/gen/features';
import { decodeClient, decodeMobs, encodeMobs } from '../src/net/codec';
import { Creatures, SPECIES_NAMES, type MobSample } from '../src/sim/creatures';
import { HOME } from '../src/gen/islands';
import { quat, vec3 } from '../src/sim/math';
import { CLASSES } from '../src/sim/classes';

const st = (x: number, y = 0, z = 0, vx = 0, vy = 0, vz = 0): NetState => {
  const s = newNetState();
  s.pos.x = x; s.pos.y = y; s.pos.z = z; s.vel.x = vx; s.vel.y = vy; s.vel.z = vz;
  return s;
};

describe('protokol a kodek', () => {
  it('kód místnosti: 5 znaků bez zaměnitelných, normalizace', () => {
    const r = new Rng(7);
    for (let i = 0; i < 50; i++) expect(parseRoomCode(roomCode(() => r.next()))).not.toBeNull();
    expect(parseRoomCode(' ab3cd ')).toBe('AB3CD');
    expect(parseRoomCode('AB0CD')).toBeNull();   // nula je zaměnitelná s O
    expect(parseRoomCode('ABCD')).toBeNull();
  });

  it('stav přežije cestu tam a zpět (natočení na 1/32767)', () => {
    const s = st(1234.5, 320.25, -987.75, 12, -3, 40);
    const a = Math.SQRT1_2;
    s.att.x = 0; s.att.y = a; s.att.z = 0; s.att.w = a; s.mode = 2; s.flags = 3; s.hp = 57;
    const buf = encodeState(s, 1234567.5);
    expect(buf.byteLength).toBe(STATE_SIZE);
    const { t, s: d } = decodeState(buf)!;
    expect(t).toBe(1234567.5);
    expect(d.pos).toEqual(s.pos);
    expect(d.vel).toEqual(s.vel);
    expect(d.att.y).toBeCloseTo(a, 4);
    expect(d.att.w).toBeCloseTo(a, 4);
    expect([d.mode, d.flags, d.hp]).toEqual([2, 3, 57]);
  });

  it('nesmysly zahodí: délka, typ, NaN', () => {
    expect(decodeState(new ArrayBuffer(10))).toBeNull();
    const b = encodeState(st(1), 0);
    new DataView(b).setUint8(0, 9);
    expect(decodeState(b)).toBeNull();
    expect(decodeState(encodeState(st(NaN), 0))).toBeNull();
    expect(decodeState(encodeState(st(1), NaN))).toBeNull();
    expect(decodeSnap(new ArrayBuffer(3))).toBeNull();
  });

  it('snímek nese id, čas příjmu a tělo', () => {
    const body = (s: NetState): Uint8Array => new Uint8Array(encodeState(s, 0).slice(9));
    const buf = encodeSnap(5000, [{ id: 3, t: 4900, body: body(st(10)) }, { id: 7, t: 4950, body: body(st(-5, 2)) }]);
    const snap = decodeSnap(buf)!;
    expect(snap.now).toBe(5000);
    expect(snap.players.map((p) => [p.id, p.t, p.s.pos.x, p.s.pos.y])).toEqual([[3, 4900, 10, 0], [7, 4950, -5, 2]]);
    expect(buf.byteLength).toBe(10 + 2 * 45);
  });
});

describe('hodiny a interpolace', () => {
  it('posun hodin z nejrychlejšího pingu', () => {
    const c = new Clock();
    const OFF = 1_700_000_000_000, r = new Rng(3);
    for (let i = 0; i < 8; i++) {
      const sent = i * 1000, up = 20 + r.next() * 80, down = 20 + r.next() * 80;
      c.sample(sent, sent + up + OFF, sent + up + down);
    }
    // chyba ≤ polovina asymetrie nejlepšího vzorku
    expect(Math.abs(c.target - OFF)).toBeLessThan(40);
    c.sample(9000, 9000 + 5 + OFF, 9010);
    expect(Math.abs(c.target - OFF)).toBeLessThanOrEqual(5);
    const before = c.toRoom(9010) - 9010;
    // nový odhad se dohání plynule: za 16 ms nejvýš o 0,8 ms
    expect(Math.abs(c.toRoom(9026) - 9026 - before)).toBeLessThanOrEqual(16 * 0.05 + 1e-9);
    c.toRoom(20_000);
    expect(c.offset).toBe(c.target);
  });

  it('Hermite je přesný pro rovnoměrný pohyb, extrapolace má strop', () => {
    const t = new Track(), p = vec3(), q = quat();
    for (let i = 0; i <= 5; i++) t.push(i * 100, st(i * 4, 0, 0, 40));
    t.sample(250, p, q);
    expect(p.x).toBeCloseTo(10, 6);
    t.sample(500 + 100, p, q);
    expect(p.x).toBeCloseTo(24, 6);
    t.sample(500 + 5000, p, q);
    expect(p.x).toBeCloseTo(20 + 40 * NET.EXTRAPOLATE_MAX / 1000, 6);
    // starší snímek se nezapíše
    t.push(300, st(999));
    t.sample(300, p, q);
    expect(p.x).toBeCloseTo(12, 6);
  });

  it('Hermite drží kružnici (zatáčka bez řezání rohů)', () => {
    const t = new Track(), p = vec3(), q = quat();
    const R = 200, w = 0.2; // 40 m/s
    for (let i = 0; i <= 20; i++) {
      const a = w * i * 0.1;
      t.push(i * 100, st(R * Math.cos(a), 0, R * Math.sin(a), -R * w * Math.sin(a), 0, R * w * Math.cos(a)));
    }
    let worst = 0;
    for (let ms = 0; ms <= 2000; ms += 7) {
      t.sample(ms, p, q);
      worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.z) - R));
    }
    expect(worst).toBeLessThan(0.01);
  });
});

/** Falešná síť: každé spojení má zpoždění tam i zpět s kolísáním, pořadí drží (jako TCP) */
class FakeNet {
  now = 1_000_000;
  private q: { at: number; fn: () => void }[] = [];
  private seq = 0;
  readonly room: RoomCore;
  private conns = new Map<number, { client: RoomClient; upLast: number; downLast: number }>();
  closed: number[] = [];

  constructor(private rng: Rng, private lat = [40, 120]) {
    this.room = new RoomCore({
      send: (id, d) => {
        const c = this.conns.get(id);
        if (c) c.downLast = this.later(c.downLast, () => c.client.receive(d));
      },
      close: (id) => { this.closed.push(id); this.conns.delete(id); },
    }, () => this.now);
  }

  private later(last: number, fn: () => void): number {
    const at = Math.max(last, this.now + this.lat[0] + this.rng.next() * (this.lat[1] - this.lat[0]));
    this.q.push({ at: at + (this.seq++) * 1e-6, fn });
    return at;
  }

  connect(name: string, proto = PROTO): RoomClient {
    const id = this.room.open();
    const conn = { client: null as unknown as RoomClient, upLast: 0, downLast: 0 };
    conn.client = new RoomClient({
      send: (d) => {
        if (proto !== PROTO && typeof d === 'string') d = d.replace(`"proto":${PROTO}`, `"proto":${proto}`);
        conn.upLast = this.later(conn.upLast, () => this.room.message(id, d));
      },
    }, name, () => this.now);
    this.conns.set(id, conn);
    conn.client.opened();
    return conn.client;
  }

  disconnect(c: RoomClient): void {
    for (const [id, v] of this.conns) if (v.client === c) { this.conns.delete(id); this.room.close(id); }
  }

  run(ms: number, step: (now: number) => void, frame = 16): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now += frame;
      this.q.sort((a, b) => a.at - b.at);
      while (this.q.length && this.q[0].at <= this.now) this.q.shift()!.fn();
      step(this.now);
    }
  }
}

describe('místnost + klienti přes falešnou síť', () => {
  // dráha hráče k: kružnice kolem vlastního středu
  const path = (k: number, ms: number): NetState => {
    const a = ms / 1000 * 0.3 + k, R = 150;
    return st(k * 1000 + R * Math.cos(a), 300 + k, R * Math.sin(a), -R * 0.3 * Math.sin(a), 0, R * 0.3 * Math.cos(a));
  };

  it('tři hráči se vidí: interpolace sedí na skutečnou dráhu', () => {
    const net = new FakeNet(new Rng(11));
    const cs = [net.connect('Ana'), net.connect('Bo'), net.connect('Cyd')];
    const p = vec3(), q = quat();
    let worst = 0, checked = 0, jump = 0;
    const prevErr = new Map<string, { x: number; y: number; z: number }>();
    net.run(8000, (now) => {
      cs.forEach((c, k) => c.update(path(k, now)));
      if (now < 3000 + 1_000_000) return;
      for (const c of cs) for (const peer of c.peers.values()) {
        if (!c.sample(peer.id, p, q)) continue;
        // kreslíme čas místnosti − zpoždění; pravda = dráha v tom čase (± chyba hodin obou stran)
        const k = cs.findIndex((o) => o.id === peer.id);
        const tr = path(k, c.clock.toRoom(now) - c.delay);
        const e = { x: p.x - tr.pos.x, y: p.y - tr.pos.y, z: p.z - tr.pos.z };
        worst = Math.max(worst, Math.hypot(e.x, e.y, e.z));
        const key = `${c.id}-${peer.id}`, pe = prevErr.get(key);
        if (pe) jump = Math.max(jump, Math.hypot(e.x - pe.x, e.y - pe.y, e.z - pe.z));
        prevErr.set(key, e);
        checked++;
      }
    });
    expect(cs.map((c) => [...c.peers.values()].map((x) => x.name).sort())).toEqual([['Bo', 'Cyd'], ['Ana', 'Cyd'], ['Ana', 'Bo']]);
    expect(checked).toBeGreaterThan(1000);
    // posun je z odhadu hodin obou stran (45 m/s × desítky ms, při kolísání
    // 40–120 ms a snímcích po 16 ms) — stálý, loď se kvůli němu necuká
    expect(worst).toBeLessThan(5);
    // plynulost: chyba se mezi snímky obrazovky skoro nemění
    expect(jump).toBeLessThan(0.5);
  });

  it('rozpočet: 10 stavů za sekundu na hráče, od každého ostatního 10 snímků', () => {
    const net = new FakeNet(new Rng(5));
    const a = net.connect('A'), b = net.connect('B'), c = net.connect('C');
    net.run(1000, () => {});
    const s0 = a.stats.states, n0 = a.stats.snaps;
    net.run(10_000, (now) => { a.update(path(0, now)); b.update(path(1, now)); c.update(path(2, now)); });
    expect((a.stats.states - s0) / 10).toBeGreaterThan(9.8);
    expect((a.stats.states - s0) / 10).toBeLessThanOrEqual(10.1);
    expect((a.stats.snaps - n0) / 10).toBeGreaterThan(19.5);
    expect((a.stats.snaps - n0) / 10).toBeLessThanOrEqual(20.2);
  });

  it('zpoždění kreslení se přizpůsobí síti', () => {
    for (const [lat, lo, hi] of [[[10, 30], 60, 110], [[100, 250], 250, 400]] as const) {
      const net = new FakeNet(new Rng(8), [...lat]);
      const a = net.connect('A'), b = net.connect('B');
      const p = vec3(), q = quat();
      net.run(20_000, (now) => { a.update(path(0, now)); b.update(path(1, now)); a.sample(b.id, p, q); });
      expect(a.delay).toBeGreaterThanOrEqual(lo);
      expect(a.delay).toBeLessThanOrEqual(hi);
    }
  });

  it('sám v místnosti nic neposílá (jen pingy)', () => {
    const net = new FakeNet(new Rng(2));
    const a = net.connect('Solo');
    net.run(5000, (now) => a.update(path(0, now)));
    expect(a.joined).toBe(true);
    expect(a.stats.states).toBe(0);
    expect(a.stats.snaps).toBe(0);
  });

  it('odchod a příchod: události, stopa zmizí', () => {
    const net = new FakeNet(new Rng(9));
    const a = net.connect('A'), b = net.connect('B');
    net.run(1000, () => {});
    // reset: první vstup — místnost má svůj log úprav, vlastní díry se zahodí
    expect(a.events.map((e) => e.type)).toEqual(['welcome', 'reset', 'joined']);
    // svět místnosti = seed prvního hráče (FakeNet posílá 0)
    expect(a.events[0]).toMatchObject({ type: 'welcome', seed: 0 });
    net.disconnect(b);
    net.run(500, () => {});
    expect(a.peers.size).toBe(0);
    expect(a.events.at(-1)).toEqual({ type: 'left', id: b.id });
  });

  it('plná místnost a stará verze protokolu dostanou chybu', () => {
    const net = new FakeNet(new Rng(4));
    const cs = Array.from({ length: NET.MAX_PLAYERS }, (_, i) => net.connect(`P${i}`));
    net.run(1000, () => {});
    const late = net.connect('Late'), old = net.connect('Old', PROTO - 1);
    net.run(1000, () => {});
    expect(cs.every((c) => c.joined)).toBe(true);
    expect(late.events).toEqual([{ type: 'error', code: 'full' }]);
    expect(old.events).toEqual([{ type: 'error', code: 'proto' }]);
    expect(net.closed.length).toBe(2);
    expect(net.room.count).toBe(NET.MAX_PLAYERS);
  });

  it('jméno se očistí, víc než 25 stavů/s se zahodí', () => {
    const sent: (string | ArrayBuffer)[] = [];
    let now = 0;
    const room = new RoomCore({ send: (_id, d) => sent.push(d), close: () => {} }, () => now);
    const a = room.open(), b = room.open();
    room.message(a, JSON.stringify({ t: 'hello', proto: PROTO, name: '<script>Evil\u0007' + 'x'.repeat(50) }));
    room.message(b, JSON.stringify({ t: 'hello', proto: PROTO, name: 'B' }));
    expect(room.attachment(a)!.name).toBe('scriptEvil' + 'x'.repeat(14));
    sent.length = 0;
    // 1 s po 5 ms = 200 stavů; projde dávka 5 + 25 doplněných za sekundu
    for (let i = 0; i < 200; i++) { now += 5; room.message(a, encodeState(st(i), now)); }
    const relayed = sent.filter((d) => typeof d !== 'string').length;
    expect(relayed).toBeGreaterThanOrEqual(29);
    expect(relayed).toBeLessThanOrEqual(31);
    // stav z budoucnosti se ořízne
    now += 1000;
    room.message(a, encodeState(st(0), now + 1e9));
    expect(decodeSnap(sent.at(-1) as ArrayBuffer)!.players[0].t).toBe(now + NET.TIME_AHEAD);
  });
});

describe('M2: monstra od správce a společný závod', () => {
  const st0 = (x = 0): NetState => st(x, 300);
  /** tvor letí po ose x 10 m/s */
  const mob = (now: number): MobSample => ({ id: 7, species: 2, pos: { x: (now - 1_000_000) / 100, y: 400, z: 5 }, yaw: 1, pitch: 0.1, roll: -0.2 });

  it('kodek: tvory za blokem úprav, cesta tam a zpět', () => {
    const buf = encodeState(st0(), 5, [], [mob(1_001_000)]);
    const d = decodeClient(buf)!;
    expect(d.edits).toEqual([]);
    const m = decodeMobs(encodeMobs(123, d.mobs!))!;
    expect(m.t).toBe(123);
    expect(m.mobs[0]).toMatchObject({ id: 7, species: 2, pos: { x: 10, y: 400, z: 5 } });
    expect(m.mobs[0].yaw).toBeCloseTo(1, 4);
    expect(decodeClient(buf.slice(0, buf.byteLength - 1))).toBeNull();
  });

  it('správce je nejdéle připojený; tvory od něj ostatní vidí s interpolací, od jiných ne', () => {
    const net = new FakeNet(new Rng(4));
    const a = net.connect('A'), b = net.connect('B');
    let worst = 0, seen = 0;
    net.run(6000, (now) => {
      a.update(st0(), [mob(now)]);
      // B posílá tvory taky, ale není správce: místnost je zahodí
      b.update(st0(1), [{ ...mob(now), id: 99 }]);
      const list = b.sampleMobs();
      if (now < 1_003_000 || !list.length) return;
      expect(list.map((m) => m.id)).toEqual([7]);
      // kreslí se čas místnosti − zpoždění
      const want = (b.clock.toRoom(now) - b.delay - 1_000_000) / 100;
      worst = Math.max(worst, Math.abs(list[0].pos.x - want));
      seen++;
    });
    expect(a.manager).toBe(true);
    expect(b.manager).toBe(false);
    expect(seen).toBeGreaterThan(100);
    expect(worst).toBeLessThan(1); // 10 m/s, chyba hodin pár ms
    expect(a.sampleMobs()).toEqual([]);
    // správce odejde: převezme to další
    net.disconnect(a);
    net.run(1000, () => {});
    expect(b.manager).toBe(true);
  });

  it('závod: start všem ve stejný čas, druhý hned po něm ne, výsledek dojde ostatním', () => {
    const net = new FakeNet(new Rng(6));
    const a = net.connect('A'), b = net.connect('B');
    net.run(1000, () => {});
    a.events.length = 0; b.events.length = 0;
    const start = { x: 1, y: 300, z: 2, hx: 0, hz: 1, salt: 77 };
    a.race(start);
    b.race({ ...start, salt: 5 });
    net.run(1000, () => {});
    const ra = a.events.filter((e) => e.type === 'race'), rb = b.events.filter((e) => e.type === 'race');
    expect(ra).toHaveLength(1);
    expect(rb).toEqual(ra);
    expect(ra[0]).toMatchObject({ from: a.id, start });
    b.result(61.5, 4, 4);
    net.run(1000, () => {});
    expect(a.events.filter((e) => e.type === 'result')).toEqual([{ type: 'result', id: b.id, time: 61.5, cp: 4, cpTotal: 4 }]);
  });

  it('tvorové: správce je rodí i u ostatních hráčů, ze sítě se jen kreslí', () => {
    const far = { x: HOME.x + 3000, y: HOME.y, z: HOME.z + 3000 };
    const solo = new Creatures(() => false, 42), both = new Creatures(() => false, 42);
    for (let i = 0; i < 200; i++) { solo.step(1 / 20, far); both.step(1 / 20, far, [{ x: HOME.x, y: HOME.y + 50, z: HOME.z }]); }
    const nearHome = (c: Creatures): number => c.list.filter((m) => Math.hypot(m.pos.x - HOME.x, m.pos.z - HOME.z) < 400).length;
    expect(nearHome(solo)).toBe(0);
    expect(nearHome(both)).toBeGreaterThan(0);

    const r = new Creatures(() => false, 42);
    r.syncRemote([{ id: 5, species: SPECIES_NAMES.indexOf('dragon_fire'), pos: { x: 0, y: 400, z: 0 }, yaw: 0, pitch: 0, roll: 0 }]);
    for (let i = 0; i < 40; i++) {
      r.syncRemote([{ id: 5, species: SPECIES_NAMES.indexOf('dragon_fire'), pos: { x: i, y: 400, z: 0 }, yaw: 0, pitch: 0, roll: 0 }]);
      r.stepRemote(1 / 20);
    }
    expect(r.list).toHaveLength(1);
    expect(r.list[0].segs[0].pos.x).toBeLessThan(39); // články se táhnou za hlavou
    expect(r.fx.length).toBeGreaterThan(0);
    r.syncRemote([]);
    expect(r.list).toHaveLength(0);
  });
});

describe('M3: nečinní, šetření zpráv, povely a značky', () => {
  const moving = (ms: number): NetState => st(Math.sin(ms / 1000) * 50, 300, 0);
  const still = st(10, 300, 10);

  it('stojící hráč posílá jen udržovací stav a po 2 minutách ho místnost vyřadí', () => {
    const net = new FakeNet(new Rng(5));
    const a = net.connect('Ana'), b = net.connect('Bo');
    net.run(NET.IDLE_KICK_MS + 5000, (now) => { a.update(moving(now)); b.update(still); });
    expect(a.events.some((e) => e.type === 'left' && e.id === b.id)).toBe(true);
    expect(b.events.some((e) => e.type === 'error' && e.code === 'idle')).toBe(true);
    expect(a.events.some((e) => e.type === 'error')).toBe(false);
    // 10 Hz jen při pohybu: stojící ~1 stav za KEEPALIVE_MS
    expect(a.stats.states).toBeGreaterThan(1000);
    expect(b.stats.states).toBeLessThan(NET.IDLE_KICK_MS / NET.KEEPALIVE_MS + 5);
  });

  it('sám v místnosti: pohyb hlásí „here“ a zůstane, kdo stojí, je vyřazen', () => {
    const net = new FakeNet(new Rng(6));
    const a = net.connect('Ana');
    net.run(NET.IDLE_KICK_MS * 2, (now) => a.update(moving(now)));
    expect(a.events.some((e) => e.type === 'error')).toBe(false);
    expect(a.stats.states).toBe(0); // není komu posílat stav
    const net3 = new FakeNet(new Rng(8));
    const c = net3.connect('Cyd');
    net3.run(NET.IDLE_KICK_MS + 5000, () => c.update(still));
    // místnost bez zpráv vyřazuje z alarmu objektu (tady sweep ručně)
    net3.room.sweep();
    net3.run(500, () => {});
    expect(c.events.some((e) => e.type === 'error' && e.code === 'idle')).toBe(true);
  });

  it('povel a značka dojdou ostatním; spam a nesmysly ne', () => {
    const net = new FakeNet(new Rng(9));
    const a = net.connect('Ana'), b = net.connect('Bo');
    net.run(1500, (now) => { a.update(moving(now)); b.update(moving(now + 500)); });
    expect(a.say(2)).toBe(true);
    expect(a.say(3)).toBe(false); // moc brzy
    net.run(1000, () => {});
    expect(a.mark(1, 2, 3)).toBe(true);
    net.run(500, () => {});
    const got = b.events.filter((e) => e.type === 'say' || e.type === 'mark');
    expect(got).toEqual([{ type: 'say', id: a.id, k: 2 }, { type: 'mark', id: a.id, x: 1, y: 2, z: 3 }]);
    expect(a.events.some((e) => e.type === 'say' || e.type === 'mark')).toBe(false);
    // místnost sama zahodí neplatný povel (upravený klient)
    const before = b.events.length;
    net.room.message(1, JSON.stringify({ t: 'say', k: 99 }));
    net.room.message(1, JSON.stringify({ t: 'mark', x: 'x', y: 0, z: 0 }));
    net.run(500, () => {});
    expect(b.events.length).toBe(before);
  });
});

describe('M4: Přestřelka (životy a zásahy v místnosti)', () => {
  // obě lodě 100 m od sebe, hýbou se (místnost zná jejich polohu ze stavů)
  const near = (k: number, ms: number, flags = 0): NetState => { const s = st(k * 100 + Math.sin(ms / 500), 300, 0); s.flags = flags; return s; };
  const setup = (seed: number): { net: FakeNet; a: RoomClient; b: RoomClient } => {
    const net = new FakeNet(new Rng(seed));
    const a = net.connect('Ana'), b = net.connect('Bo');
    net.run(1500, (now) => { a.update(near(0, now)); b.update(near(1, now)); });
    return { net, a, b };
  };
  const of = <T extends RoomClient['events'][number]['type']>(c: RoomClient, type: T) =>
    c.events.filter((e): e is Extract<RoomClient['events'][number], { type: T }> => e.type === type);

  it('zápas: týmy střídavě, zásahy ubírají životy, sestřel do skóre, návrat ve vlně', () => {
    const { net, a, b } = setup(21);
    b.role(2);                                            // ženista (6DoF): trup 100
    a.fight();
    net.run(500, (now) => { a.update(near(0, now)); b.update(near(1, now)); });
    const f = of(b, 'fight')[0].fight!;
    expect(f.players.map((p) => [p.id, p.team])).toEqual([[a.id, 1], [b.id, 2]]);
    // před začátkem a během ochrany po spawnu zásahy neplatí
    a.hit(b.id, false);
    net.run(f.at + NET.PROTECT_MS - net.now + 200, (now) => { a.update(near(0, now)); b.update(near(1, now)); });
    expect(of(b, 'hp')).toHaveLength(0);
    // 13 × 8 = 104 ≥ 100: sestřel
    let shots = 0, last = 0;
    net.run(4000, (now) => {
      a.update(near(0, now)); b.update(near(1, now));
      if (shots < 13 && now - last >= 160) { last = now; shots++; a.hit(b.id, false); }
    });
    const hps = of(b, 'hp').map((e) => e.hp);
    expect(hps.slice(0, 3)).toEqual([92, 84, 76]);           // ženista: 100 − 8 …
    const kill = of(a, 'kill')[0];
    expect(kill).toMatchObject({ id: b.id, by: a.id, score: [1, 0] });
    // vlna: násobek WAVE_MS od začátku, nejdřív WAVE_MIN_MS po sestřelu
    expect((kill.back - f.at) % NET.WAVE_MS).toBe(0);
    // mrtvý nejde zasáhnout ani střílet
    const before = of(b, 'hp').length;
    a.hit(b.id, false); b.hit(a.id, false);
    net.run(300, () => {});
    expect(of(b, 'hp').length).toBe(before);
    // po návratu (a ochraně) jde zase zasáhnout, s plným trupem nově zvolené role
    b.role(0);                                            // stavitel (ponorka)
    net.run(kill.back + NET.PROTECT_MS + 200 - net.now, (now) => { a.update(near(0, now)); b.update(near(1, now)); });
    a.hit(b.id, true);
    net.run(300, (now) => { a.update(near(0, now)); b.update(near(1, now)); });
    expect(of(b, 'hp').at(-1)).toMatchObject({ id: b.id, hp: CLASSES.sub.hull - NET.DRILL_DAMAGE, by: a.id });
  });

  it('místnost zahodí podezřelé zásahy: vlastní tým, dostřel, výkrut, kadence', () => {
    const { net, a, b } = setup(22);
    const c = net.connect('Cyd');
    net.run(1000, (now) => { a.update(near(0, now)); b.update(near(1, now)); c.update(near(2, now)); });
    a.fight();
    let flagsB = 0, far = false;
    const step = (now: number): void => { a.update(near(0, now)); b.update(near(far ? 10 : 1, now, flagsB)); c.update(near(2, now)); };
    net.run(NET.FIGHT_DELAY + NET.PROTECT_MS + 500, step);
    // a, c tým 1; b tým 2
    expect(of(c, 'fight')[0].fight!.players.find((p) => p.id === c.id)!.team).toBe(1);
    a.hit(c.id, false);                                   // vlastní tým
    flagsB = 16;                                          // výkrut (FLAG_IFRAME)
    net.run(300, step);
    a.hit(b.id, false);
    net.run(300, step);
    flagsB = 0; far = true;                               // 1000 m daleko
    net.run(300, step);
    a.hit(b.id, false);
    net.run(300, step);
    expect(of(a, 'hp')).toHaveLength(0);
    far = false;
    net.run(300, step);
    for (let i = 0; i < 20; i++) a.hit(b.id, false);      // dávka naráz: jen HIT_BURST
    net.run(500, step);
    expect(of(a, 'hp')).toHaveLength(NET.HIT_BURST);
  });

  it('náraz bere životy (bez bodu), pozdní příchozí do menšího týmu, konec všem', () => {
    const { net, a, b } = setup(23);
    a.fight();
    const step = (now: number): void => { a.update(near(0, now)); b.update(near(1, now)); };
    net.run(NET.FIGHT_DELAY + NET.PROTECT_MS + 500, step);
    b.hurt(500); // nesmysl
    b.hurt(60); b.hurt(60);
    net.run(500, step);
    expect(of(a, 'kill')[0]).toMatchObject({ id: b.id, by: 0, score: [0, 0] });
    const c = net.connect('Cyd');
    net.run(1000, (now) => { step(now); c.update(near(2, now)); });
    const fc = of(c, 'fight').at(-1)!.fight!;
    expect(fc.players.find((p) => p.id === c.id)!.team).toBe(1);
    expect(of(a, 'fight').at(-1)!.fight!.players).toHaveLength(3);
    net.run(NET.FIGHT_MS, (now) => { step(now); c.update(near(2, now)); });
    for (const x of [a, b, c]) expect(of(x, 'end')).toHaveLength(1);
    expect(of(a, 'end')[0].players.find((p) => p.id === b.id)).toMatchObject({ deaths: 1, kills: 0 });
    // po konci zásahy neplatí; nová přestřelka až po FIGHT_COOLDOWN
    const n = of(a, 'fight').length;
    a.fight();
    net.run(500, step);
    expect(of(a, 'fight')).toHaveLength(n);
    net.run(NET.FIGHT_COOLDOWN, step);
    a.fight();
    net.run(500, step);
    expect(of(a, 'fight')).toHaveLength(n + 1);
  });
});
