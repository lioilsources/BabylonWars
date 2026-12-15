import { describe, expect, it } from 'vitest';
import { Clock } from '../src/net/clock';
import { decodeSnap, decodeState, encodeSnap, encodeState, newNetState, STATE_SIZE, type NetState } from '../src/net/codec';
import { Track } from '../src/net/interp';
import { NET, parseRoomCode, PROTO, PTS, roomCode } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { RoomCore, type MatchResult } from '../src/net/room-core';
import { hmacKey, signId, verifyId } from '../src/net/identity';
import { Rng } from '../src/gen/features';
import { decodeClient, decodeMobs, encodeMobs } from '../src/net/codec';
import { Creatures, SPECIES_NAMES, type MobSample } from '../src/sim/creatures';
import { HOME } from '../src/gen/islands';
import { quat, vec3 } from '../src/sim/math';
import { CLASSES } from '../src/sim/classes';
import { ARENA, pickArena } from '../src/sim/arena';
import { solidAtWorld } from '../src/gen/generator';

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
  results: MatchResult[] = [];

  constructor(private rng: Rng, private lat = [40, 120]) {
    this.room = new RoomCore({
      send: (id, d) => {
        const c = this.conns.get(id);
        if (c) c.downLast = this.later(c.downLast, () => c.client.receive(d));
      },
      close: (id) => { this.closed.push(id); this.conns.delete(id); },
      result: (r) => { this.results.push(r); },
    }, () => this.now);
  }

  private later(last: number, fn: () => void): number {
    const at = Math.max(last, this.now + this.lat[0] + this.rng.next() * (this.lat[1] - this.lat[0]));
    this.q.push({ at: at + (this.seq++) * 1e-6, fn });
    return at;
  }

  connect(name: string, proto = PROTO, ident: RoomClient['ident'] = null): RoomClient {
    const id = this.room.open();
    const conn = { client: null as unknown as RoomClient, upLast: 0, downLast: 0 };
    conn.client = new RoomClient({
      send: (d) => {
        if (proto !== PROTO && typeof d === 'string') d = d.replace(`"proto":${PROTO}`, `"proto":${proto}`);
        conn.upLast = this.later(conn.upLast, () => this.room.message(id, d));
      },
    }, name, () => this.now);
    this.conns.set(id, conn);
    conn.client.ident = ident;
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
    const cs = [net.connect('Pilot 11'), net.connect('Pilot 22'), net.connect('Pilot 33')];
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
    expect(cs.map((c) => [...c.peers.values()].map((x) => x.name).sort())).toEqual([['Pilot 22', 'Pilot 33'], ['Pilot 11', 'Pilot 33'], ['Pilot 11', 'Pilot 22']]);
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
    expect(old.events).toEqual([{ type: 'error', code: 'proto', proto: PROTO }]);
    expect(net.closed.length).toBe(2);
    expect(net.room.count).toBe(NET.MAX_PLAYERS);
  });

  it('jméno se očistí, víc než 25 stavů/s se zahodí', () => {
    const sent: (string | ArrayBuffer)[] = [];
    let now = 0;
    const room = new RoomCore({ send: (_id, d) => sent.push(d), close: () => {} }, () => now);
    const a = room.open(), b = room.open();
    room.message(a, JSON.stringify({ t: 'hello', proto: PROTO, name: '<script>Evil\u0007' + 'x'.repeat(50) }));
    room.message(b, JSON.stringify({ t: 'hello', proto: PROTO, name: ' Pilot 42 ' }));
    // jen vygenerované jméno (žádný volný text od hráčů, M8)
    expect(room.attachment(a)!.name).toBe('Pilot');
    expect(room.attachment(b)!.name).toBe('Pilot 42');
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
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22');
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
    const a = net.connect('Pilot 11');
    net.run(NET.IDLE_KICK_MS * 2, (now) => a.update(moving(now)));
    expect(a.events.some((e) => e.type === 'error')).toBe(false);
    expect(a.stats.states).toBe(0); // není komu posílat stav
    const net3 = new FakeNet(new Rng(8));
    const c = net3.connect('Pilot 33');
    net3.run(NET.IDLE_KICK_MS + 5000, () => c.update(still));
    // místnost bez zpráv vyřazuje z alarmu objektu (tady sweep ručně)
    net3.room.sweep();
    net3.run(500, () => {});
    expect(c.events.some((e) => e.type === 'error' && e.code === 'idle')).toBe(true);
  });

  it('povel a značka dojdou ostatním; spam a nesmysly ne', () => {
    const net = new FakeNet(new Rng(9));
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22');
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
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22');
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
    const c = net.connect('Pilot 33');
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
    const c = net.connect('Pilot 33');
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

describe('M5: Obléhání (vlajka v místnosti)', () => {
  type P = { x: number; y: number; z: number };
  const of = <T extends RoomClient['events'][number]['type']>(c: RoomClient, type: T) =>
    c.events.filter((e): e is Extract<RoomClient['events'][number], { type: T }> => e.type === type);
  const lastFight = (c: RoomClient) => of(c, 'fight').at(-1)!;
  const evs = (c: RoomClient) => of(c, 'fight').map((e) => e.ev?.k).filter(Boolean);

  it('kolo: příprava, sebrání průletem, upuštění sestřelem, vrácení, donesení, výměna stran, vítěz', () => {
    const net = new FakeNet(new Rng(51));
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22');
    // každý letí k cíli rychlostí 30 m/s
    const pos: P[] = [{ x: 0, y: 300, z: 0 }, { x: 50, y: 300, z: 0 }];
    const goal: P[] = [{ ...pos[0] }, { ...pos[1] }];
    const step = (): void => {
      [a, b].forEach((c, k) => {
        const p = pos[k], g = goal[k], d = Math.hypot(g.x - p.x, g.y - p.y, g.z - p.z), v = 30 * 0.016;
        if (d > v) { p.x += (g.x - p.x) / d * v; p.y += (g.y - p.y) / d * v; p.z += (g.z - p.z) / d * v; } else Object.assign(p, g);
        // drobné kolébání: stojící hráč by místnost po IDLE_KICK_MS vyřadila
        c.update(st(p.x, p.y + Math.sin(net.now / 400) * 0.3, p.z));
      });
    };
    net.run(1500, step);
    a.siege();
    net.run(500, step);
    const g0 = lastFight(b).fight!.game!;
    expect(g0.def).toBe(1);                                // a (tým 1) brání ostrov 1
    const flag = g0.arena.spot[0], home = g0.arena.spot[1];
    expect(lastFight(b).fight!.players.find((p) => p.id === b.id)!.team).toBe(2);
    // během přípravy útočník vlajku nesebere
    Object.assign(pos[1], { x: flag.x - 40, y: flag.y, z: flag.z }); Object.assign(goal[1], { x: flag.x + 40, y: flag.y, z: flag.z });
    Object.assign(pos[0], { x: flag.x, y: flag.y + 60, z: flag.z }); Object.assign(goal[0], pos[0]);
    net.run(g0.start + 3000 - net.now, step);
    expect(evs(b)).not.toContain('take');
    // po začátku hry (a skončené ochraně) průlet kolem vlajky ji sebere
    net.run(g0.play + NET.PROTECT_MS + 200 - net.now, step);
    Object.assign(pos[1], { x: flag.x - 40, y: flag.y + 2, z: flag.z }); Object.assign(goal[1], { x: flag.x + 40, y: flag.y + 2, z: flag.z });
    net.run(4000, step);
    expect(lastFight(a).ev).toMatchObject({ k: 'take', id: b.id });
    expect(lastFight(a).fight!.game!.flags[0]).toMatchObject({ s: 1, by: b.id });
    // obránce nosiče sestřelí: vlajka leží
    let shots = 0;
    net.run(3000, (now) => { step(); if (shots < 12 && now % 160 < 16) { shots++; a.hit(b.id, false); } });
    expect(evs(a)).toContain('drop');
    const dropped = lastFight(a).fight!.game!.flags[0];
    expect(dropped.s).toBe(2);
    // obránce se jí dotkne: vrátí se domů
    Object.assign(goal[0], { x: dropped.x, y: dropped.y, z: dropped.z });
    net.run(5000, step);
    expect(lastFight(a).ev).toMatchObject({ k: 'return', id: a.id });
    expect(lastFight(a).fight!.game!.flags[0].s).toBe(0);
    // útočník po návratu ve vlně vlajku sebere znovu a donese ji ke své tyči
    Object.assign(goal[0], { x: flag.x, y: flag.y + 200, z: flag.z });
    net.run(12_000, step);
    Object.assign(pos[1], { x: flag.x - 20, y: flag.y, z: flag.z }); Object.assign(goal[1], { x: flag.x + 20, y: flag.y, z: flag.z });
    net.run(3000, step);
    expect(lastFight(a).fight!.game!.flags[0]).toMatchObject({ s: 1, by: b.id });
    Object.assign(goal[1], home);
    const far = Math.hypot(home.x - flag.x, home.y - flag.y, home.z - flag.z);
    net.run((far / 30) * 1000 + 2000, step);
    const r1 = lastFight(a);
    expect(r1.ev).toMatchObject({ k: 'cap', id: b.id });
    expect(r1.fight!.game!).toMatchObject({ round: 1, def: 2, caps: [0, 1] });
    expect(r1.fight!.game!.best[1]).toBeGreaterThan(0);
    // druhé kolo bez donesení: vyhraje tým 2
    net.run(r1.fight!.game!.rend - net.now + NET.KEEPALIVE_MS + 500, step);
    const end = of(a, 'end').at(-1)!;
    expect(end.win).toBe(2);
    expect(end.game!.caps).toEqual([0, 1]);
    expect(of(b, 'end')).toHaveLength(1);
    // body (§8): b dvakrát sebral a jednou donesl; a sestřelil nosiče u vlastní vlajky a vrátil ji
    const pb = end.players.find((p) => p.id === b.id)!, pa = end.players.find((p) => p.id === a.id)!;
    expect(pb).toMatchObject({ caps: 1 });
    expect(pb.pts).toBe(2 * PTS.TAKE + PTS.CAP);
    expect(pa.pts).toBeGreaterThanOrEqual(PTS.KILL_CARRIER + PTS.KILL_NEAR_FLAG + PTS.RETURN);
    // oba hrají stíhačku (role 1): nejlepší běžec je b
    expect(end.best).toEqual([0, b.id, 0]);
    // bez identity se nic nezapisuje
    expect(net.results).toHaveLength(0);
  });

  it('přihrávka: odhozenou vlajku nesebere hned zase nosič, ale spoluhráč; sama se vrátí po 20 s', () => {
    const net = new FakeNet(new Rng(52));
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22'), c = net.connect('Pilot 33');
    const pos: P[] = [{ x: 0, y: 300, z: 0 }, { x: 50, y: 300, z: 0 }, { x: 100, y: 300, z: 0 }];
    const step = (): void => { [a, b, c].forEach((cl, k) => cl.update(st(pos[k].x, pos[k].y, pos[k].z))); };
    net.run(1500, step);
    a.siege();
    net.run(500, step);
    const g = lastFight(a).fight!.game!, flag = g.arena.spot[0];
    // a, c tým 1 (obránci); b tým 2 — v tomhle testu útočí jen b; pro přihrávku druhé kolo nepotřebujeme
    expect(lastFight(a).fight!.players.map((p) => p.team)).toEqual([1, 2, 1]);
    pos[0] = { x: flag.x + 300, y: flag.y, z: flag.z }; pos[2] = { x: flag.x - 300, y: flag.y, z: flag.z };
    net.run(g.play + NET.PROTECT_MS + 200 - net.now, step);
    // b proletí vlajkou (dva stavy po obou stranách)
    pos[1] = { x: flag.x - 3, y: flag.y, z: flag.z };
    net.run(200, step);
    pos[1] = { x: flag.x + 3, y: flag.y, z: flag.z };
    net.run(300, step);
    expect(lastFight(a).fight!.game!.flags[0].s).toBe(1);
    b.drop();
    net.run(300, step);
    expect(lastFight(a).ev).toMatchObject({ k: 'pass', id: b.id });
    // hned zpátky ji nesebere
    pos[1] = { x: flag.x + 1, y: flag.y, z: flag.z };
    net.run(300, step);
    expect(lastFight(a).fight!.game!.flags[0].s).toBe(2);
    // nikdo se jí nedotkne: vrátí se sama
    pos[1] = { x: flag.x + 200, y: flag.y, z: flag.z };
    net.run(NET.FLAG_RETURN_MS + NET.KEEPALIVE_MS + 500, step);   // stojící klienti posílají stav jen občas
    expect(lastFight(a).ev).toMatchObject({ k: 'return', id: 0 });
  });
});

describe('M5: CTF, body a výsledek zápasu', () => {
  type P = { x: number; y: number; z: number };
  const of = <T extends RoomClient['events'][number]['type']>(c: RoomClient, type: T) =>
    c.events.filter((e): e is Extract<RoomClient['events'][number], { type: T }> => e.type === type);
  const lastFight = (c: RoomClient) => of(c, 'fight').at(-1)!;
  /** klienti letí k cílům rychlostí v (m/s) a lehce se kolébají (jinak je místnost vyřadí) */
  const flyer = (net: FakeNet, cl: RoomClient[], pos: P[], v: number) => {
    const goal = pos.map((p) => ({ ...p }));
    const step = (): void => {
      cl.forEach((c, k) => {
        const p = pos[k], g = goal[k], d = Math.hypot(g.x - p.x, g.y - p.y, g.z - p.z), dv = v * 0.016;
        if (d > dv) { p.x += (g.x - p.x) / d * dv; p.y += (g.y - p.y) / d * dv; p.z += (g.z - p.z) / d * dv; } else Object.assign(p, g);
        c.update(st(p.x, p.y + Math.sin(net.now / 400) * 0.3, p.z));
      });
    };
    return { goal, step };
  };

  it('dvě vlajky; bod platí, i když vlastní vlajka není doma; přihrávka a asistence; do 3 bodů; zápis výsledku', async () => {
    const net = new FakeNet(new Rng(61));
    const key = await hmacKey(new Uint8Array(32).fill(7));
    const id = async (pid: string) => ({ pid, tok: await signId(key, pid) });
    const pidB = '00000000-0000-4000-8000-00000000000b', pidD = '00000000-0000-4000-8000-00000000000d';
    // a bez identity, c s podvrženým tokenem (místnost ho jen předá, ověří lobby)
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22', PROTO, await id(pidB));
    const c = net.connect('Pilot 33', PROTO, { pid: '00000000-0000-4000-8000-00000000000c', tok: 'AAAA' }), d = net.connect('Pilot 44', PROTO, await id(pidD));
    const pos: P[] = [0, 1, 2, 3].map((k) => ({ x: k * 40, y: 600, z: 0 }));
    const { goal, step } = flyer(net, [a, b, c, d], pos, 120);
    net.run(1500, step);
    d.ctf();
    net.run(500, step);
    const f0 = lastFight(a).fight!, g0 = f0.game!;
    expect(g0).toMatchObject({ mode: 'ctf', def: 0, ot: false });
    expect(g0.flags.map((f) => f.team)).toEqual([1, 2]);
    expect(f0.players.map((p) => p.team)).toEqual([1, 2, 1, 2]);
    const [S1, S2] = g0.arena.spot;
    const up = (p: P, h: number): P => ({ x: p.x, y: p.y + h, z: p.z });
    const fly = (k: number, p: P): void => { Object.assign(goal[k], p); };
    const arrive = (k: number, extra = 500): void => {
      const dd = Math.hypot(goal[k].x - pos[k].x, goal[k].y - pos[k].y, goal[k].z - pos[k].z);
      net.run((dd / 120) * 1000 + extra, step);
    };
    // rozestavění: a, c nad vlastní vlajkou (mimo dosah), b, d nad soupeřovou
    Object.assign(pos[0], up(S2, 40)); Object.assign(pos[2], up(S1, 150));
    Object.assign(pos[1], up(S1, 40)); Object.assign(pos[3], up(S2, 150));
    goal.forEach((g, k) => Object.assign(g, pos[k]));
    net.run(f0.at + NET.PROTECT_MS + 300 - net.now, step);
    // a sebere vlajku týmu 2 a drží ji vysoko nad svou tyčí (mimo dosah donesení)
    fly(0, up(S2, -40)); arrive(0);
    expect(lastFight(a).fight!.game!.flags[1]).toMatchObject({ s: 1, by: a.id });
    fly(0, up(S1, 150)); arrive(0);
    // b sebere vlajku týmu 1, uprostřed cesty ji přihraje d
    fly(1, up(S1, -40)); arrive(1);
    expect(lastFight(a).fight!.game!.flags[0]).toMatchObject({ s: 1, by: b.id });
    const mid = { x: (S1.x + S2.x) / 2, y: S1.y + 200, z: (S1.z + S2.z) / 2 };
    fly(1, mid); fly(3, up(mid, 60)); arrive(1, 1500);
    b.drop();
    net.run(400, step);
    const lying = lastFight(a).fight!.game!.flags[0];
    expect(lying.s).toBe(2);
    fly(3, up(lying, -30)); arrive(3);
    expect(lastFight(a).fight!.game!.flags[0]).toMatchObject({ s: 1, by: d.id });
    // d donese, i když vlajka týmu 2 není doma (nese ji a)
    fly(3, S2); arrive(3);
    const f1 = lastFight(a);
    expect(f1.ev).toMatchObject({ k: 'cap', id: d.id, f: 1 });
    expect(f1.fight!.game!.caps).toEqual([0, 1]);
    expect(f1.fight!.game!.flags[0].s).toBe(0);
    expect(f1.fight!.game!.flags[1]).toMatchObject({ s: 1, by: a.id });
    // d ještě dvakrát: třetí bod ukončí zápas
    for (let i = 0; i < 2; i++) { fly(3, up(S1, 30)); arrive(3); fly(3, up(S1, -30)); arrive(3); fly(3, S2); arrive(3); }
    const end = of(a, 'end').at(-1)!;
    expect(end).toMatchObject({ win: 2 });
    expect(end.game!.caps).toEqual([0, 3]);
    const pts = (cl: RoomClient) => end.players.find((p) => p.id === cl.id)!;
    expect(pts(b).pts).toBe(PTS.TAKE + PTS.ASSIST + PTS.PASS);
    expect(pts(d)).toMatchObject({ caps: 3, pts: 3 * (PTS.TAKE + PTS.CAP) });
    expect(pts(a).pts).toBe(PTS.TAKE);
    // výsledek pro D1: jen hráči s identitou, token ověří lobby
    expect(net.results).toHaveLength(1);
    const r = net.results[0];
    expect(r).toMatchObject({ mode: 'ctf', players: 4, score: [0, 3] });
    expect(r.rows.map((x) => x.nick).sort()).toEqual(['Pilot 22', 'Pilot 33', 'Pilot 44']);
    const ok = await Promise.all(r.rows.map((x) => verifyId(key, x.pid, x.tok)));
    expect(r.rows.filter((_, i) => ok[i]).map((x) => x.nick).sort()).toEqual(['Pilot 22', 'Pilot 44']);
  });

  it('remíza v čase: prodloužení 2 min, pak remíza', () => {
    const net = new FakeNet(new Rng(62));
    const a = net.connect('Pilot 11'), b = net.connect('Pilot 22');
    const pos: P[] = [{ x: 0, y: 600, z: 0 }, { x: 40, y: 600, z: 0 }];
    const { step } = flyer(net, [a, b], pos, 0);
    net.run(1500, step);
    a.ctf();
    net.run(500, step);
    const g = lastFight(a).fight!.game!;
    net.run(g.rend - net.now + 500, step);
    expect(lastFight(a).ev).toMatchObject({ k: 'ot' });
    expect(lastFight(a).fight!.game!).toMatchObject({ ot: true, rend: g.rend + NET.OT_MS });
    expect(of(a, 'end')).toHaveLength(0);
    net.run(NET.OT_MS + 500, step);
    expect(of(a, 'end').at(-1)).toMatchObject({ win: 0 });
  });
});

describe('identita hráče', () => {
  it('token patří jen k id, které podepsal tenhle klíč', async () => {
    const k1 = await hmacKey(new Uint8Array(32).fill(1)), k2 = await hmacKey(new Uint8Array(32).fill(2));
    const pid = crypto.randomUUID(), tok = await signId(k1, pid);
    expect(await verifyId(k1, pid, tok)).toBe(true);
    expect(await verifyId(k2, pid, tok)).toBe(false);
    expect(await verifyId(k1, crypto.randomUUID(), tok)).toBe(false);
    expect(await verifyId(k1, pid, tok.slice(0, -2) + (tok.endsWith('A') ? 'BB' : 'AA'))).toBe(false);
    expect(await verifyId(k1, 'ne-uuid', tok)).toBe(false);
    expect(await verifyId(k1, pid, '!!')).toBe(false);
  });
});

describe('aréna ze seedu', () => {
  it('dva ostrovy v rozsahu, deterministicky, vlajka nad skálou', () => {
    for (const seed of [0, 1, 42, 12345, 987654321]) {
      const a = pickArena(seed), b = pickArena(seed);
      expect(a).toEqual(b);
      const d = Math.hypot(a.isl[0].x - a.isl[1].x, a.isl[0].z - a.isl[1].z);
      expect(d).toBeGreaterThanOrEqual(ARENA.DIST_MIN);
      expect(d).toBeLessThanOrEqual(ARENA.DIST_MAX);
      for (const s of a.spot) {
        expect(solidAtWorld(s.x, s.y - 1 - ARENA.FLAG_LIFT, s.z, seed)).toBe(true);
        expect(solidAtWorld(s.x, s.y, s.z, seed)).toBe(false);
      }
    }
  });
});
