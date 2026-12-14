// Úpravy světa po síti (M2 plánu 01). Operace = kapsle (kráter, tunel) nebo
// řada koulí (tunel závodu), souřadnice kvantované na 1/8 m (int32). Všichni
// včetně autora kopou z kvantovaných hodnot a z přesného pohledu na svět
// (VoxelWorld.exact), takže díry vyjdou všude stejně. Kopání jen maže nody,
// proto na pořadí nezáleží a dvojí použití nevadí: autor díru vykope hned
// a místnost ji jen očísluje do logu pro ostatní a pro pozdní příchozí.
//
// Pancíř (M6) má vlastní operace: plát, poškození vrtákem, oprava a rozpad
// (ten posílá jen místnost). Ty na pořadí záleží, proto je všichni včetně
// autora použijí až v pořadí logu (autor čeká na potvrzení); s kopáním se
// nepletou (kopání pancíř obchází, plát přepíše cokoli kromě pancíře).
//
// Binárně: [u8 druh][u16 r·8][u16 n][i32×3 × n]
import { armorId, armorLevel, ARMOR_3, plateCells, sphereCells } from '../voxel/armor';
import { carveAlong, carveCapsule, type CarveResult, type NodeAccess } from '../voxel/carve';

export const EDIT_Q = 8;
export const OP_CAPSULE = 1, OP_ALONG = 2;
/**
 * Pancíř, vždy jeden bod. PLATE: střed plátu v celých buňkách, r = osa + 1
 * (1…3, kolmice plátu). DEGRADE: bod zásahu vrtáku, r = poloměr; sníží úroveň
 * pancíře. REPAIR: bod a poloměr; pancíř zpět na plnou úroveň. DECAY: jen od
 * místnosti, bod se nepoužije, r = o kolik úrovní zeslábne všechen pancíř.
 */
export const OP_PLATE = 3, OP_DEGRADE = 4, OP_REPAIR = 5, OP_DECAY = 6;
const OP_HEAD = 5;
/** nejvýš bodů v jedné operaci a největší poloměr (m) — co je víc, je nesmysl */
export const OP_MAX_PTS = 512;
export const OP_MAX_R = 16;

export interface EditOp {
  kind: number;
  /** poloměr v 1/8 m */
  r: number;
  /** body v 1/8 m, trojice */
  pts: Int32Array;
}

const q = (v: number): number => Math.round(v * EDIT_Q);

export function capsuleOp(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): EditOp {
  return { kind: OP_CAPSULE, r: q(r), pts: Int32Array.of(q(ax), q(ay), q(az), q(bx), q(by), q(bz)) };
}

export function alongOp(pts: ArrayLike<number>, r: number): EditOp {
  const n = Math.min(Math.floor(pts.length / 3), OP_MAX_PTS);
  const out = new Int32Array(n * 3);
  for (let i = 0; i < n * 3; i++) out[i] = q(pts[i]);
  return { kind: OP_ALONG, r: q(r), pts: out };
}

export const plateOp = (cx: number, cy: number, cz: number, axis: number): EditOp =>
  ({ kind: OP_PLATE, r: axis + 1, pts: Int32Array.of(cx * EDIT_Q, cy * EDIT_Q, cz * EDIT_Q) });
export const degradeOp = (x: number, y: number, z: number, r: number): EditOp => ({ kind: OP_DEGRADE, r: q(r), pts: Int32Array.of(q(x), q(y), q(z)) });
export const repairOp = (x: number, y: number, z: number, r: number): EditOp => ({ kind: OP_REPAIR, r: q(r), pts: Int32Array.of(q(x), q(y), q(z)) });
/** rozpad všeho pancíře o `levels` úrovní (posílá jen místnost) */
export const decayOp = (levels: number): EditOp => ({ kind: OP_DECAY, r: levels, pts: new Int32Array(3) });

/** operace pancíře: na pořadí záleží, použije se až v pořadí logu */
export const isOrdered = (kind: number): boolean => kind >= OP_PLATE;

/** Pohled na svět pro operace: rozpad potřebuje seznam všech buněk pancíře [x,y,z,…] */
export interface OpAccess extends NodeAccess { armorCells?(): number[] }

/** Použije operaci (z kvantovaných hodnot): vykope díru nebo změní pancíř */
export function applyOp(w: OpAccess, op: EditOp): CarveResult {
  if (isOrdered(op.kind)) return applyArmor(w, op);
  const r = op.r / EDIT_Q, p = op.pts;
  if (op.kind === OP_CAPSULE)
    return carveCapsule(w, p[0] / EDIT_Q, p[1] / EDIT_Q, p[2] / EDIT_Q, p[3] / EDIT_Q, p[4] / EDIT_Q, p[5] / EDIT_Q, r);
  const f = new Float64Array(p.length);
  for (let i = 0; i < p.length; i++) f[i] = p[i] / EDIT_Q;
  return carveAlong(w, f, r);
}

function applyArmor(w: OpAccess, op: EditOp): CarveResult {
  const out: CarveResult = { batch: [], removed: [] };
  const p = op.pts, x0 = p[0] / EDIT_Q, y0 = p[1] / EDIT_Q, z0 = p[2] / EDIT_Q;
  // úroveň buňky dolů o n; co zmizí, jde do sutiny
  const lower = (x: number, y: number, z: number, n: number): void => {
    const id = w.nodeAt(x, y, z), l = armorLevel(id);
    if (!l) return;
    out.batch.push(x, y, z, armorId(l - n));
    if (l <= n) out.removed.push(x, y, z, id);
  };
  if (op.kind === OP_PLATE) {
    const c = plateCells(Math.round(x0), Math.round(y0), Math.round(z0), op.r - 1);
    for (let i = 0; i < c.length; i += 3) out.batch.push(c[i], c[i + 1], c[i + 2], ARMOR_3);
  } else if (op.kind === OP_DEGRADE) {
    sphereCells(x0, y0, z0, op.r / EDIT_Q, (x, y, z) => lower(x, y, z, 1));
  } else if (op.kind === OP_REPAIR) {
    sphereCells(x0, y0, z0, op.r / EDIT_Q, (x, y, z) => {
      const l = armorLevel(w.nodeAt(x, y, z));
      if (l && l < 3) out.batch.push(x, y, z, ARMOR_3);
    });
  } else if (op.kind === OP_DECAY) {
    const c = w.armorCells?.() ?? [];
    for (let i = 0; i < c.length; i += 3) lower(c[i], c[i + 1], c[i + 2], op.r);
  }
  return out;
}

export const opSize = (op: EditOp): number => OP_HEAD + op.pts.length * 4;

export function writeOp(dv: DataView, o: number, op: EditOp): number {
  dv.setUint8(o, op.kind);
  dv.setUint16(o + 1, op.r, true);
  dv.setUint16(o + 3, op.pts.length / 3, true);
  for (let i = 0; i < op.pts.length; i++) dv.setInt32(o + OP_HEAD + i * 4, op.pts[i], true);
  return o + opSize(op);
}

/** Délka operace na `o`, nebo -1, když je nesmyslná nebo nedokončená */
export function opLength(dv: DataView, o: number): number {
  if (o + OP_HEAD > dv.byteLength) return -1;
  const kind = dv.getUint8(o), r = dv.getUint16(o + 1, true), n = dv.getUint16(o + 3, true);
  if (kind === OP_CAPSULE ? n !== 2 : kind === OP_ALONG ? n < 1 || n > OP_MAX_PTS : !isOrdered(kind) || kind > OP_DECAY || n !== 1) return -1;
  if (r < 1 || r > OP_MAX_R * EDIT_Q) return -1;
  if ((kind === OP_PLATE || kind === OP_DECAY) && r > 3) return -1;
  const len = OP_HEAD + n * 12;
  return o + len <= dv.byteLength ? len : -1;
}

export function readOp(dv: DataView, o: number): EditOp | null {
  const len = opLength(dv, o);
  if (len < 0) return null;
  const n = dv.getUint16(o + 3, true);
  const pts = new Int32Array(n * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = dv.getInt32(o + OP_HEAD + i * 4, true);
  return { kind: dv.getUint8(o), r: dv.getUint16(o + 1, true), pts };
}
