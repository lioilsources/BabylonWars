// Binární stav lodi. Tělo (STATE_BODY bajtů):
//   pos f32×3 · vel f32×3 · att i16×4 (×32767) · mode u8 · flags u8 · hp u8
// Klient → místnost: [u8 MSG_STATE][f64 čas][tělo] — čas = odesílatelův odhad
//   hodin místnosti (kolísání sítě se tak nepropíše do pozice)
//   + volitelně blok úprav (viz níže), ať úpravy nestojí zprávu navíc
// Místnost → klient: [u8 MSG_SNAP][f64 čas místnosti][u8 n] + n × [u16 id][f64 čas stavu][tělo]
//
// Úpravy světa (edits.ts):
//   blok úprav od klienta: [u8 n] + n × ([u32 cid][operace]); cid = pořadí u autora
//   klient → místnost: MSG_STATE + blok, nebo [u8 MSG_EDIT] + blok (když stav nejde)
//   místnost → klient: [u8 MSG_EDITS][u32 první seq][u16 n] + n × záznam,
//     záznam = [u16 autor][u32 cid][operace] (stejný tvar jako v logu místnosti)
//
// Monstra (řídí je správce = nejdéle připojený hráč):
//   za blokem úprav ve stavu správce: [u8 n] + n × tvor (MOB bajtů)
//   tvor = [u16 id][u8 druh][f32×3 pozice][i16×3 yaw, pitch, roll (rad·10⁴)]
//   místnost → ostatní: [u8 MSG_MOBS][f64 čas stavu správce][u8 n] + n × tvor
//   Obrana ostrova: monstra počítá místnost a posílá stejnou zprávu (čas místnosti)
import { CLASSES } from '../sim/classes';
import type { MobSample } from '../sim/creatures';
import type { Quat, Vec3 } from '../sim/math';
import { opLength, opSize, readOp, writeOp, type EditOp } from './edits';

export const MSG_STATE = 1;
export const MSG_SNAP = 2;
export const MSG_EDIT = 3;
export const MSG_EDITS = 4;
export const MSG_MOBS = 5;
export const MOB = 21;
const MOBS_HEAD = 10;
export const STATE_BODY = 35;
export const STATE_SIZE = 1 + 8 + STATE_BODY;
const ENTRY = 2 + 8 + STATE_BODY;
const SNAP_HEAD = 1 + 8 + 1;

export const FLAG_DEAD = 1, FLAG_BOOST = 2;
/** drží spoušť (kanón / vrták) — ostatní kreslí střely; výkrut = nezranitelnost */
export const FLAG_FIRE = 4, FLAG_DRILL = 8, FLAG_IFRAME = 16;
export const MODES = ['sub', 'fighter', 'space'] as const;
/** trup role (index do MODES) v týmovém zápase; neznámá role = stíhačka */
export const hullOf = (role: number): number => CLASSES[MODES[role] ?? 'fighter'].hull;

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

export interface OutEdit { cid: number; op: EditOp }

const blockSize = (edits: readonly OutEdit[]): number => edits.reduce((n, e) => n + 4 + opSize(e.op), 1);

function writeBlock(dv: DataView, o: number, edits: readonly OutEdit[]): void {
  dv.setUint8(o++, edits.length);
  for (const e of edits) { dv.setUint32(o, e.cid, true); o = writeOp(dv, o + 4, e.op); }
}

const qa = (a: number): number => Math.max(-32767, Math.min(32767, Math.round(a * 1e4)));

function writeMobs(dv: DataView, o: number, mobs: readonly MobSample[]): void {
  for (const m of mobs) {
    dv.setUint16(o, m.id & 0xffff, true); dv.setUint8(o + 2, m.species);
    dv.setFloat32(o + 3, m.pos.x, true); dv.setFloat32(o + 7, m.pos.y, true); dv.setFloat32(o + 11, m.pos.z, true);
    dv.setInt16(o + 15, qa(m.yaw), true); dv.setInt16(o + 17, qa(m.pitch), true); dv.setInt16(o + 19, qa(m.roll), true);
    o += MOB;
  }
}

/** Stav lodi, případně s blokem úprav (nejvýš 255) a tvory správce (nejvýš 255) */
export function encodeState(s: NetState, t: number, edits: readonly OutEdit[] = [], mobs: readonly MobSample[] | null = null): ArrayBuffer {
  const m = mobs ? mobs.slice(0, 255) : null;
  const out = new ArrayBuffer(STATE_SIZE + (edits.length || m ? blockSize(edits) : 0) + (m ? 1 + m.length * MOB : 0));
  const dv = new DataView(out);
  dv.setUint8(0, MSG_STATE);
  dv.setFloat64(1, t, true);
  writeBody(dv, 9, s);
  if (edits.length || m) writeBlock(dv, STATE_SIZE, edits);
  if (m) {
    const o = STATE_SIZE + blockSize(edits);
    dv.setUint8(o, m.length);
    writeMobs(dv, o + 1, m);
  }
  return out;
}

/** Samotné úpravy (když se stav neposílá, např. hráč je v místnosti sám) */
export function encodeEdit(edits: readonly OutEdit[]): ArrayBuffer {
  const out = new ArrayBuffer(1 + blockSize(edits));
  const dv = new DataView(out);
  dv.setUint8(0, MSG_EDIT);
  writeBlock(dv, 1, edits);
  return out;
}

export interface InEdit { cid: number; op: Uint8Array }

/** Blok úprav (prázdné pole = žádný); null = poškozený (celou zprávu zahoď) */
export function decodeEditBlock(buf: ArrayBuffer): InEdit[] | null {
  return decodeClient(buf)?.edits ?? null;
}

/**
 * Co klient přibalil: úpravy (za stavem nebo za MSG_EDIT) a tvory správce
 * (jen za stavem, jako tvory: [u8 n] + n × MOB). null = poškozené.
 */
export function decodeClient(buf: ArrayBuffer): { edits: InEdit[]; mobs: Uint8Array | null } | null {
  const dv = new DataView(buf);
  const type = buf.byteLength ? dv.getUint8(0) : 0;
  let o = type === MSG_STATE ? STATE_SIZE : type === MSG_EDIT ? 1 : -1;
  if (o < 0) return null;
  if (o === buf.byteLength) return type === MSG_STATE ? { edits: [], mobs: null } : null;
  const n = dv.getUint8(o++);
  const out: InEdit[] = [];
  for (let i = 0; i < n; i++) {
    if (o + 4 > buf.byteLength) return null;
    const len = opLength(dv, o + 4);
    if (len < 0) return null;
    out.push({ cid: dv.getUint32(o, true), op: new Uint8Array(buf.slice(o + 4, o + 4 + len)) });
    o += 4 + len;
  }
  if (o === buf.byteLength) return { edits: out, mobs: null };
  if (type !== MSG_STATE) return null;
  const m = dv.getUint8(o);
  if (o + 1 + m * MOB !== buf.byteLength) return null;
  return { edits: out, mobs: new Uint8Array(buf.slice(o, buf.byteLength)) };
}

/** Tvory správce pro ostatní; `block` = [u8 n] + tvory, jak přišly */
export function encodeMobs(t: number, block: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(9 + block.length);
  new DataView(buf).setUint8(0, MSG_MOBS);
  new DataView(buf).setFloat64(1, t, true);
  new Uint8Array(buf).set(block, 9);
  return buf;
}

/** Monstra místnosti (Obrana ostrova): stejná zpráva jako tvory správce, nejvýš 255 */
export function encodeMobList(t: number, mobs: readonly MobSample[]): ArrayBuffer {
  const m = mobs.slice(0, 255);
  const buf = new ArrayBuffer(MOBS_HEAD + m.length * MOB);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_MOBS);
  dv.setFloat64(1, t, true);
  dv.setUint8(9, m.length);
  writeMobs(dv, MOBS_HEAD, m);
  return buf;
}

export function decodeMobs(buf: ArrayBuffer): { t: number; mobs: MobSample[] } | null {
  if (buf.byteLength < MOBS_HEAD) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_MOBS) return null;
  const n = dv.getUint8(9);
  if (buf.byteLength !== MOBS_HEAD + n * MOB) return null;
  const mobs: MobSample[] = [];
  for (let i = 0, o = MOBS_HEAD; i < n; i++, o += MOB) {
    const pos = { x: dv.getFloat32(o + 3, true), y: dv.getFloat32(o + 7, true), z: dv.getFloat32(o + 11, true) };
    if (![pos.x, pos.y, pos.z].every(Number.isFinite)) continue;
    mobs.push({
      id: dv.getUint16(o, true), species: dv.getUint8(o + 2), pos,
      yaw: dv.getInt16(o + 15, true) / 1e4, pitch: dv.getInt16(o + 17, true) / 1e4, roll: dv.getInt16(o + 19, true) / 1e4,
    });
  }
  const t = dv.getFloat64(1, true);
  return Number.isFinite(t) ? { t, mobs } : null;
}

/** Záznam logu místnosti: [u16 autor][u32 cid][operace] */
export function logEntry(author: number, cid: number, op: Uint8Array): Uint8Array {
  const e = new Uint8Array(6 + op.length);
  const dv = new DataView(e.buffer);
  dv.setUint16(0, author, true); dv.setUint32(2, cid, true);
  e.set(op, 6);
  return e;
}

/** Spojené záznamy (z úložiště) zpět na jednotlivé; null = poškozené */
export function splitEntries(bytes: Uint8Array): Uint8Array[] | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Uint8Array[] = [];
  let o = 0;
  while (o < bytes.byteLength) {
    const len = opLength(dv, o + 6);
    if (len < 0) return null;
    out.push(bytes.slice(o, o + 6 + len));
    o += 6 + len;
  }
  return out;
}

export function encodeEdits(first: number, entries: readonly Uint8Array[]): ArrayBuffer {
  const size = entries.reduce((n, e) => n + e.length, 7);
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  dv.setUint8(0, MSG_EDITS); dv.setUint32(1, first, true); dv.setUint16(5, entries.length, true);
  let o = 7;
  for (const e of entries) { u8.set(e, o); o += e.length; }
  return buf;
}

export interface Edits { first: number; list: { author: number; cid: number; op: EditOp }[] }

export function decodeEdits(buf: ArrayBuffer): Edits | null {
  if (buf.byteLength < 7) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_EDITS) return null;
  const n = dv.getUint16(5, true);
  const list: Edits['list'] = [];
  let o = 7;
  for (let i = 0; i < n; i++) {
    if (o + 6 > buf.byteLength) return null;
    const op = readOp(dv, o + 6);
    if (!op) return null;
    list.push({ author: dv.getUint16(o, true), cid: dv.getUint32(o + 2, true), op });
    o += 6 + opSize(op);
  }
  return o === buf.byteLength ? { first: dv.getUint32(1, true), list } : null;
}

/** Stav od klienta (blok úprav za ním přečte decodeEditBlock); null = špatná délka, typ nebo nekonečná čísla */
export function decodeState(buf: ArrayBuffer, out: NetState = newNetState()): { t: number; s: NetState } | null {
  if (buf.byteLength < STATE_SIZE) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== MSG_STATE) return null;
  const t = dv.getFloat64(1, true);
  readBody(dv, 9, out);
  return Number.isFinite(t) && finite(out) ? { t, s: out } : null;
}

/** Z těla stavu jen pozice a příznaky (kontrola zásahu v místnosti) */
export function bodyPos(body: Uint8Array, out: Vec3): number {
  const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
  out.x = dv.getFloat32(0, true); out.y = dv.getFloat32(4, true); out.z = dv.getFloat32(8, true);
  return dv.getUint8(33);
}

/** Tělo (bez typu a času) pro snímek */
export const stateBody = (buf: ArrayBuffer): Uint8Array => new Uint8Array(buf.slice(9, STATE_SIZE));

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
