import { describe, expect, it } from 'vitest';
import { Clock } from '../src/net/clock';
import { decodeSnap, decodeState, encodeSnap, encodeState, newNetState, STATE_SIZE, type NetState } from '../src/net/codec';
import { Track } from '../src/net/interp';
import { NET, parseRoomCode, PROTO, roomCode } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { RoomCore } from '../src/net/room-core';
import { Rng } from '../src/gen/features';
import { quat, vec3 } from '../src/sim/math';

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
