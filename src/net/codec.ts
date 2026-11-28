// Binární stav lodi. Tělo (STATE_BODY bajtů):
//   pos f32×3 · vel f32×3 · att i16×4 (×32767) · mode u8 · flags u8 · hp u8
// Klient → místnost: [u8 MSG_STATE][f64 čas][tělo] — čas = odesílatelův odhad
//   hodin místnosti (kolísání sítě se tak nepropíše do pozice)
// Místnost → klient: [u8 MSG_SNAP][f64 čas místnosti][u8 n] + n × [u16 id][f64 čas stavu][tělo]
import type { Quat, Vec3 } from '../sim/math';

export const MSG_STATE = 1;
export const MSG_SNAP = 2;
export const STATE_BODY = 35;
export const STATE_SIZE = 1 + 8 + STATE_BODY;
const ENTRY = 2 + 8 + STATE_BODY;
const SNAP_HEAD = 1 + 8 + 1;

export const FLAG_DEAD = 1, FLAG_BOOST = 2;
export const MODES = ['sub', 'fighter', 'space'] as const;

export interface NetState {
  pos: Vec3; vel: Vec3; att: Quat;
  /** index do MODES */
  mode: number;
  flags: number;
  hp: number;
}

export const newNetState = (): NetState => ({
  pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, att: { x: 0, y: 0, z: 0, w: 1 }, mode: 0, flags: 0, hp: 100,
});

const q16 = (v: number): number => Math.max(-32767, Math.min(32767, Math.round(v * 32767)));

function writeBody(dv: DataView, o: number, s: NetState): void {
  dv.setFloat32(o, s.pos.x, true); dv.setFloat32(o + 4, s.pos.y, true); dv.setFloat32(o + 8, s.pos.z, true);
  dv.setFloat32(o + 12, s.vel.x, true); dv.setFloat32(o + 16, s.vel.y, true); dv.setFloat32(o + 20, s.vel.z, true);
  dv.setInt16(o + 24, q16(s.att.x), true); dv.setInt16(o + 26, q16(s.att.y), true);
  dv.setInt16(o + 28, q16(s.att.z), true); dv.setInt16(o + 30, q16(s.att.w), true);
  dv.setUint8(o + 32, s.mode); dv.setUint8(o + 33, s.flags);
  dv.setUint8(o + 34, Math.max(0, Math.min(255, Math.round(s.hp))));
}

function readBody(dv: DataView, o: number, s: NetState): NetState {
  s.pos.x = dv.getFloat32(o, true); s.pos.y = dv.getFloat32(o + 4, true); s.pos.z = dv.getFloat32(o + 8, true);
  s.vel.x = dv.getFloat32(o + 12, true); s.vel.y = dv.getFloat32(o + 16, true); s.vel.z = dv.getFloat32(o + 20, true);
  const x = dv.getInt16(o + 24, true), y = dv.getInt16(o + 26, true), z = dv.getInt16(o + 28, true), w = dv.getInt16(o + 30, true);
  const l = Math.hypot(x, y, z, w) || 1;
  s.att.x = x / l; s.att.y = y / l; s.att.z = z / l; s.att.w = w / l;
  s.mode = Math.min(dv.getUint8(o + 32), MODES.length - 1);
  s.flags = dv.getUint8(o + 33);
  s.hp = dv.getUint8(o + 34);
  return s;
}

const finite = (s: NetState): boolean =>
  [s.pos.x, s.pos.y, s.pos.z, s.vel.x, s.vel.y, s.vel.z].every(Number.isFinite);

export function encodeState(s: NetState, t: number, out = new ArrayBuffer(STATE_SIZE)): ArrayBuffer {
  const dv = new DataView(out);
  dv.setUint8(0, MSG_STATE);
  dv.setFloat64(1, t, true);
  writeBody(dv, 9, s);
  return out;
}

/** Stav od klienta; null = špatná délka, typ nebo nekonečná čísla */
export function decodeState(buf: ArrayBuffer, out: NetState = newNetState()): { t: number; s: NetState } | null {
  if (buf.byteLength !== STATE_SIZE) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_STATE) return null;
  const t = dv.getFloat64(1, true);
  readBody(dv, 9, out);
  return Number.isFinite(t) && finite(out) ? { t, s: out } : null;
}

/** Tělo (bez typu a času) pro snímek */
export const stateBody = (buf: ArrayBuffer): Uint8Array => new Uint8Array(buf.slice(9));

export interface SnapEntry { id: number; t: number; body: Uint8Array }

/** Snímek z posledních stavů hráčů (tělo se kopíruje beze změny) */
export function encodeSnap(now: number, entries: readonly SnapEntry[]): ArrayBuffer {
  const n = Math.min(entries.length, 255);
  const buf = new ArrayBuffer(SNAP_HEAD + n * ENTRY);
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  dv.setUint8(0, MSG_SNAP); dv.setFloat64(1, now, true); dv.setUint8(9, n);
  for (let i = 0; i < n; i++) {
    const o = SNAP_HEAD + i * ENTRY, e = entries[i];
    dv.setUint16(o, e.id, true); dv.setFloat64(o + 2, e.t, true);
    u8.set(e.body, o + 10);
  }
  return buf;
}

export interface Snap { now: number; players: { id: number; t: number; s: NetState }[] }

export function decodeSnap(buf: ArrayBuffer): Snap | null {
  if (buf.byteLength < SNAP_HEAD) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_SNAP) return null;
  const n = dv.getUint8(9);
  if (buf.byteLength !== SNAP_HEAD + n * ENTRY) return null;
  const players: Snap['players'] = [];
  for (let i = 0; i < n; i++) {
    const o = SNAP_HEAD + i * ENTRY;
    players.push({ id: dv.getUint16(o, true), t: dv.getFloat64(o + 2, true), s: readBody(dv, o + 10, newNetState()) });
  }
  return { now: dv.getFloat64(1, true), players };
}
