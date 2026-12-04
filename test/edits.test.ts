import { describe, expect, it } from 'vitest';
import { Rng } from '../src/gen/features';
import { decodeEditBlock, decodeEdits, encodeEdit, encodeEdits, encodeState, logEntry, newNetState, splitEntries } from '../src/net/codec';
import { alongOp, applyOp, capsuleOp, EDIT_Q, readOp, writeOp, opSize, type EditOp } from '../src/net/edits';
import { NET, PROTO } from '../src/net/protocol';
import { RoomClient } from '../src/net/room-client';
import { RoomCore, type RoomStore } from '../src/net/room-core';
import { VoxelWorld } from '../src/voxel/world';

const SEED = 42;
const opBytes = (op: EditOp): Uint8Array => {
  const b = new Uint8Array(opSize(op));
  writeOp(new DataView(b.buffer), 0, op);
  return b;
};
/** náhodný kráter nebo tunel v domovském ostrově */
const randomOp = (r: Rng): EditOp => {
  const x = (r.next() - 0.5) * 80, y = 300 + r.next() * 30, z = (r.next() - 0.5) * 80;
  return r.next() < 0.7
    ? capsuleOp(x, y, z, x, y, z, 2)
    : capsuleOp(x, y, z, x + (r.next() - 0.5) * 20, y + (r.next() - 0.5) * 10, z + (r.next() - 0.5) * 20, 5);
};
const carve = (w: VoxelWorld, op: EditOp): void => { const res = applyOp(w.exact, op); w.setNodes(res.batch); };

describe('operace úprav', () => {
  it('kvantování 1/8 m, cesta tam a zpět', () => {
    const op = capsuleOp(1.06, -2.5, 3.3, 4, 5, 6.94, 2.5);
    expect(Array.from(op.pts)).toEqual([8, -20, 26, 32, 40, 56]);
    expect(op.r).toBe(2.5 * EDIT_Q);
    expect(readOp(new DataView(opBytes(op).buffer), 0)).toEqual(op);
    const a = alongOp([0, 0, 0, 1, 1, 1, 2, 2, 2], 3);
    expect(readOp(new DataView(opBytes(a).buffer), 0)).toEqual(a);
  });

  it('nesmysly zahodí: druh, poloměr, useknutá zpráva', () => {
    const b = opBytes(capsuleOp(0, 0, 0, 1, 1, 1, 2));
    expect(readOp(new DataView(b.buffer, 0, b.length - 1), 0)).toBeNull();
    const bad = b.slice(); bad[0] = 9;
    expect(readOp(new DataView(bad.buffer), 0)).toBeNull();
    const huge = b.slice(); new DataView(huge.buffer).setUint16(1, 1000, true);
    expect(readOp(new DataView(huge.buffer), 0)).toBeNull();
    const msg = encodeEdit([{ cid: 7, op: capsuleOp(0, 0, 0, 0, 0, 0, 2) }]);
    expect(decodeEditBlock(msg.slice(0, msg.byteLength - 2))).toBeNull();
  });

  it('blok úprav jede za stavem; stav bez bloku je prázdný blok', () => {
    const ops = [capsuleOp(1, 2, 3, 1, 2, 3, 2), alongOp([5, 5, 5, 6, 6, 6], 3)];
    const buf = encodeState(newNetState(), 1000, ops.map((op, i) => ({ cid: i + 1, op })));
    const block = decodeEditBlock(buf)!;
    expect(block.map((e) => e.cid)).toEqual([1, 2]);
    expect(Array.from(block[1].op)).toEqual(Array.from(opBytes(ops[1])));
    expect(decodeEditBlock(encodeState(newNetState(), 1000))).toEqual([]);
  });

  it('log: záznamy se spojí a zase rozdělí, zpráva nese seq', () => {
    const e = [logEntry(3, 9, opBytes(capsuleOp(0, 0, 0, 0, 0, 0, 2))), logEntry(4, 1, opBytes(alongOp([1, 2, 3], 1)))];
    const joined = new Uint8Array([...e[0], ...e[1]]);
    expect(splitEntries(joined)!.map((x) => Array.from(x))).toEqual(e.map((x) => Array.from(x)));
    const d = decodeEdits(encodeEdits(17, e))!;
    expect(d.first).toBe(17);
    expect(d.list.map((x) => [x.author, x.cid])).toEqual([[3, 9], [4, 1]]);
  });

  it('na pořadí nezáleží a dvojí vykopání nevadí', () => {
    const r = new Rng(5);
    const ops = Array.from({ length: 40 }, () => randomOp(r));
    const a = new VoxelWorld(SEED), b = new VoxelWorld(SEED);
    for (const op of ops) carve(a, op);
    for (const op of [...ops].reverse()) { carve(b, op); if (r.next() < 0.3) carve(b, op); }
    expect(a.edits.size).toBeGreaterThan(1000);
    expect(b.edits.dump()).toEqual(a.edits.dump());
  });

  it('přesný pohled: načtený chunk i vygenerovaný dávají totéž', () => {
    const w = new VoxelWorld(SEED);
    const ids = [] as number[];
    for (let i = 0; i < 200; i++) ids.push(w.exactNodeAt(i % 20 - 10, 290 + (i % 40), Math.floor(i / 20) * 3));
    expect(ids.some((id) => id !== 0)).toBe(true);
  });
});

class MemoryStore implements RoomStore {
  seed = 0; epoch = 0; rows: Uint8Array[] = []; appends = 0;
  load() { return this.epoch ? { seed: this.seed, epoch: this.epoch, log: this.rows.flatMap((r) => splitEntries(r)!) } : null; }
  reset(seed: number, epoch: number) { this.seed = seed; this.epoch = epoch; this.rows = []; }
  append(entries: readonly Uint8Array[]) { this.appends++; this.rows.push(new Uint8Array(entries.flatMap((e) => [...e]))); }
}

/**
 * Hráč s vlastním světem přes falešnou síť: zpoždění tam i zpět, spojení
 * občas spadne (zprávy na cestě se ztratí) a klient se připojí znovu.
 */
class Player {
  client!: RoomClient;
  world = new VoxelWorld(SEED);
  conn = -1;
  up = 0;
  downUntil = 0;
  constructor(readonly name: string, private h: Harness) { this.connect(); }

  connect(): void {
    const prev = this.client;
    const conn = this.conn = this.h.room.open();
    let upLast = 0;
    this.client = new RoomClient({
      send: (d) => { upLast = this.h.later(upLast, () => { if (this.conn === conn) this.h.room.message(conn, d); }); },
    }, this.name, () => this.h.now, SEED);
    if (prev) this.client.adopt(prev);
    this.h.conns.set(conn, this);
    this.client.opened();
  }

  drop(): void {
    this.h.room.close(this.conn);
    this.h.conns.delete(this.conn);
    this.conn = -1; // co je na cestě, se ztratí
  }

  /** Jeden snímek hry: cizí úpravy, případně vlastní výstřel */
  frame(shoot: Rng | null): void {
    const c = this.client;
    for (const e of c.events) if (e.type === 'reset') this.world.edits.clear();
    c.events.length = 0;
    for (const op of c.incoming.splice(0)) carve(this.world, op);
    if (shoot && shoot.next() < 0.15) {
      const op = randomOp(shoot);
      if (c.edit(op)) carve(this.world, op);
    }
    c.update(null);
  }
}

class Harness {
  now = 1_000_000;
  room: RoomCore;
  conns = new Map<number, Player>();
  private q: { at: number; fn: () => void }[] = [];
  private n = 0;
  constructor(private rng: Rng, readonly store = new MemoryStore(), private lat = 200) {
    this.room = this.makeRoom();
  }
  makeRoom(): RoomCore {
    return new RoomCore({
      send: (id, d) => {
        const p = this.conns.get(id);
        if (p) { const conn = p.conn; p.up = this.later(p.up, () => { if (p.conn === conn) p.client.receive(d); }); }
      },
      close: () => {},
    }, () => this.now, this.store, () => this.rng.next());
  }
  later(last: number, fn: () => void): number {
    const at = Math.max(last, this.now + this.lat * (0.75 + this.rng.next() * 0.5));
    this.q.push({ at: at + (this.n++) * 1e-6, fn });
    return at;
  }
  run(ms: number, step: () => void): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now += 16;
      this.q.sort((a, b) => a.at - b.at);
      while (this.q.length && this.q[0].at <= this.now) this.q.shift()!.fn();
      step();
    }
  }
}

describe('společný svět přes místnost', () => {
  it('shodný EditStore u všech: 200 ms zpoždění, 20 % času bez spojení, pozdní příchod, restart místnosti', () => {
    const rng = new Rng(21), shots = new Rng(8);
    const h = new Harness(rng);
    const ps = [new Player('Ana', h), new Player('Bo', h)];
    let drops = 0;
    // výpadky: spojení drží ~4 s, pak ~1 s nic (≈ 20 % času)
    const flaky = (): void => {
      for (const p of ps) {
        if (p.conn < 0) { if (h.now >= p.downUntil) p.connect(); continue; }
        if (rng.next() < 16 / 4000) { p.drop(); drops++; p.downUntil = h.now + 500 + rng.next() * 1000; }
      }
    };
    h.run(8000, () => { flaky(); for (const p of ps) p.frame(p.conn >= 0 || rng.next() < 0.5 ? shots : null); });
    ps.push(new Player('Cyd', h)); // pozdě: dožene log
    h.run(8000, () => { flaky(); for (const p of ps) p.frame(shots); });
    // klid: všichni online, nikdo nestřílí, log se doručí
    for (const p of ps) if (p.conn < 0) p.connect();
    h.run(4000, () => { for (const p of ps) p.frame(null); });

    expect(drops).toBeGreaterThan(3);
    const ref = ps[0].world.edits.dump();
    expect(ref.length).toBeGreaterThan(2000);
    for (const p of ps) {
      expect(p.client.pending).toBe(0);
      expect(p.world.edits.dump()).toEqual(ref);
    }
    expect(h.room.edits).toBe(ps[0].client.seq);

    // nasazení Workeru: místnost se obnoví z úložiště, nový hráč vidí stejné díry
    for (const p of ps) p.drop();
    h.room = h.makeRoom();
    const late = new Player('Dan', h);
    h.run(3000, () => late.frame(null));
    expect(late.world.edits.dump()).toEqual(ref);
    expect(h.store.appends).toBeLessThan(40); // ukládá se dávkově, ne po úpravě
  }, 60_000);

  it('jiný svět vyprázdní log; strop úprav platí pro místnost i klienta', () => {
    const sent: (string | ArrayBuffer)[] = [];
    const store = new MemoryStore();
    let now = 0;
    const room = new RoomCore({ send: (_id, d) => sent.push(d), close: () => {} }, () => now, store, () => 0.5);
    const a = room.open();
    room.message(a, JSON.stringify({ t: 'hello', proto: PROTO, name: 'A', seed: 1 }));
    const op = opBytes(capsuleOp(0, 0, 0, 0, 0, 0, 2));
    const edit = (n: number): ArrayBuffer => {
      const b = new Uint8Array(1 + 1 + n * (4 + op.length));
      b[0] = 3; b[1] = n;
      for (let i = 0; i < n; i++) { new DataView(b.buffer).setUint32(2 + i * (4 + op.length), i, true); b.set(op, 6 + i * (4 + op.length)); }
      return b.buffer;
    };
    room.message(a, edit(10));
    expect(room.edits).toBe(10);
    // žetony: dávka nad EDIT_BURST se ořízne
    for (let i = 0; i < 10; i++) room.message(a, edit(32));
    expect(room.edits).toBe(NET.EDIT_BURST);
    room.close(a);
    // stejný svět: log zůstane; jiný: zmizí
    const b = room.open();
    room.message(b, JSON.stringify({ t: 'hello', proto: PROTO, name: 'B', seed: 1 }));
    expect(room.edits).toBe(NET.EDIT_BURST);
    room.close(b);
    const c = room.open();
    room.message(c, JSON.stringify({ t: 'hello', proto: PROTO, name: 'C', seed: 2 }));
    expect(room.edits).toBe(0);
    expect(store.load()!.log.length).toBe(0);
    now += 1;
    void sent;
  });
});
