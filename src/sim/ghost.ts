// Duch závodu (plán 01, M7 část 3): záznam jízdy jako vzorky pozice po
// GHOST.STEP s, uložené komprimovaně — první bod jako float32, dál rozdíly
// v decimetrech (int16). Rozdíl se počítá od už zakódovaného bodu, takže se
// chyba nesčítá. Přehrává se podle času závodu (Race.time), lineárně mezi
// vzorky. 20 minut jízdy = 4800 vzorků ≈ 28 kB.
import type { Vec3 } from './math';

export const GHOST = {
  STEP: 0.25,        // s mezi vzorky
  Q: 0.1,            // m: rozlišení rozdílů
  MAX_SAMPLES: 4800, // 20 min (DAILY.MAX_TIME); delší jízda se dál nezaznamenává
  VERSION: 1,
} as const;

const HEAD = 1 + 2 + 12; // verze, počet vzorků, start

/** Záznam jízdy: volej sample() každý tik s časem závodu */
export class GhostRecorder {
  readonly pts: number[] = [];

  /** Přidá vzorek, když čas závodu došel k dalšímu kroku */
  sample(time: number, p: Vec3): void {
    const n = this.pts.length / 3;
    if (n >= GHOST.MAX_SAMPLES || time < n * GHOST.STEP - 1e-9) return;
    this.pts.push(p.x, p.y, p.z);
  }

  get count(): number { return this.pts.length / 3; }

  encode(): Uint8Array { return encodeGhost(this.pts); }
}

/** [x,y,z,…] → bajty (viz hlavička souboru) */
export function encodeGhost(pts: readonly number[]): Uint8Array {
  const n = Math.min(Math.floor(pts.length / 3), GHOST.MAX_SAMPLES);
  const buf = new ArrayBuffer(HEAD + Math.max(0, n - 1) * 6);
  const dv = new DataView(buf);
  dv.setUint8(0, GHOST.VERSION);
  dv.setUint16(1, n, true);
  if (!n) return new Uint8Array(buf);
  const cur = [Math.fround(pts[0]), Math.fround(pts[1]), Math.fround(pts[2])];
  for (let k = 0; k < 3; k++) dv.setFloat32(3 + k * 4, cur[k], true);
  let o = HEAD;
  for (let i = 1; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const d = Math.max(-32768, Math.min(32767, Math.round((pts[i * 3 + k] - cur[k]) / GHOST.Q)));
      dv.setInt16(o, d, true);
      o += 2;
      cur[k] += d * GHOST.Q;
    }
  }
  return new Uint8Array(buf);
}

/** Bajty → [x,y,z,…]; null = poškozené nebo jiná verze */
export function decodeGhost(bytes: Uint8Array): Float32Array | null {
  if (bytes.length < 3) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint8(0) !== GHOST.VERSION) return null;
  const n = dv.getUint16(1, true);
  if (n === 0) return bytes.length === HEAD ? new Float32Array(0) : null;
  if (n > GHOST.MAX_SAMPLES || bytes.length !== HEAD + (n - 1) * 6) return null;
  const out = new Float32Array(n * 3);
  const cur = [dv.getFloat32(3, true), dv.getFloat32(7, true), dv.getFloat32(11, true)];
  if (!cur.every(Number.isFinite)) return null;
  out.set(cur);
  let o = HEAD;
  for (let i = 1; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      cur[k] += dv.getInt16(o, true) * GHOST.Q;
      o += 2;
      out[i * 3 + k] = cur[k];
    }
  }
  return out;
}

/** Délka jízdy ducha v sekundách */
export const ghostDuration = (pts: Float32Array): number => Math.max(0, pts.length / 3 - 1) * GHOST.STEP;

/** Poloha ducha v čase t (za koncem zůstane v cíli); vrací false bez vzorků */
export function ghostAt(pts: Float32Array, t: number, out: Vec3): boolean {
  const n = pts.length / 3;
  if (!n) return false;
  const f = Math.max(0, Math.min(t / GHOST.STEP, n - 1));
  const i = Math.min(Math.floor(f), Math.max(n - 2, 0)), j = Math.min(i + 1, n - 1), a = f - i;
  out.x = pts[i * 3] + (pts[j * 3] - pts[i * 3]) * a;
  out.y = pts[i * 3 + 1] + (pts[j * 3 + 1] - pts[i * 3 + 1]) * a;
  out.z = pts[i * 3 + 2] + (pts[j * 3 + 2] - pts[i * 3 + 2]) * a;
  return true;
}

/** Bajty ↔ base64 (JSON těla požadavků; btoa/atob mají prohlížeč i Worker) */
export function toB64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}
