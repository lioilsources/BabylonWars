// Pancíř (M6 plánu 01): node ve třech úrovních poškození (armor_3 → _2 → _1 → vzduch).
// Vzniká a mění se jen operacemi pancíře v logu úprav (net/edits.ts); kopání
// ho obchází (carve.ts). Plát přepíše cokoli kromě pancíře, takže stavba
// a kopání na pořadí nezávisí; operace pancíře mezi sebou jdou v pořadí logu.
import { AIR, nodeId } from './registry';

export const ARMOR_3 = nodeId('dw:armor_3');
export const ARMOR_2 = nodeId('dw:armor_2');
export const ARMOR_1 = nodeId('dw:armor_1');
const IDS = [AIR, ARMOR_1, ARMOR_2, ARMOR_3];

/** úroveň pancíře 1…3, 0 = není pancíř */
export const armorLevel = (id: number): number => (id === ARMOR_3 ? 3 : id === ARMOR_2 ? 2 : id === ARMOR_1 ? 1 : 0);
export const isArmor = (id: number): boolean => armorLevel(id) > 0;
/** id nodu pro úroveň (0 a méně = vzduch) */
export const armorId = (l: number): number => IDS[Math.max(0, Math.min(3, l))];

/** Plát 3×3×1 kolmo na osu `axis` (0 = x, 1 = y, 2 = z) se středem v buňce c; [x,y,z,…] */
export function plateCells(cx: number, cy: number, cz: number, axis: number, out: number[] = []): number[] {
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    if (axis === 0) out.push(cx, cy + a, cz + b);
    else if (axis === 1) out.push(cx + a, cy, cz + b);
    else out.push(cx + a, cy + b, cz);
  }
  return out;
}

/** Buňky, jejichž střed (celé souřadnice) leží do r od bodu p */
export function sphereCells(px: number, py: number, pz: number, r: number, fn: (x: number, y: number, z: number) => void): void {
  const r2 = r * r;
  for (let z = Math.ceil(pz - r); z <= Math.floor(pz + r); z++)
    for (let y = Math.ceil(py - r); y <= Math.floor(py + r); y++)
      for (let x = Math.ceil(px - r); x <= Math.floor(px + r); x++) {
        const dx = x - px, dy = y - py, dz = z - pz;
        if (dx * dx + dy * dy + dz * dz <= r2) fn(x, y, z);
      }
}
