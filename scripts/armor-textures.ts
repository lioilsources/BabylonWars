// Textury pancíře (M6): ocelový plát 16×16 s nýty, úroveň 2 a 1 s přibývajícími
// prasklinami. Vlastní tvorba, deterministicky; po změně `npm run textures`.
// Použití: npx tsx scripts/armor-textures.ts
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';

const S = 16;
let seed = 7;
const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

// praskliny: lomené čáry [x,y,…]; úroveň 2 má první, úroveň 1 všechny
const CRACKS = [
  [3, 2, 5, 5, 4, 8, 6, 11],
  [12, 3, 10, 6, 11, 9],
  [8, 13, 9, 10, 7, 8, 9, 6],
  [2, 12, 5, 13, 6, 15],
];

function line(px: Set<number>, x0: number, y0: number, x1: number, y1: number): void {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let i = 0; i <= n; i++) {
    const x = Math.round(x0 + (x1 - x0) * i / n), y = Math.round(y0 + (y1 - y0) * i / n);
    px.add(y * S + x);
  }
}

for (const level of [3, 2, 1]) {
  seed = 7;
  const png = new PNG({ width: S, height: S });
  const crack = new Set<number>();
  for (const c of CRACKS.slice(0, level === 3 ? 0 : level === 2 ? 1 : CRACKS.length))
    for (let i = 0; i + 3 < c.length; i += 2) line(crack, c[i], c[i + 1], c[i + 2], c[i + 3]);
  const wear = 3 - level; // tmavší a rezavější s poškozením
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let v = 128 + Math.floor(rnd() * 14) - wear * 14;
    // zkosený okraj: světlo zleva shora
    if (x === 0 || y === 0) v += 38; else if (x === S - 1 || y === S - 1) v -= 42;
    else if (x === 1 || y === 1) v += 14; else if (x === S - 2 || y === S - 2) v -= 16;
    // nýty v rozích
    const rivet = (x === 3 || x === S - 4) && (y === 3 || y === S - 4);
    if (rivet) v += 50;
    if ((x === 4 || x === S - 3) && (y === 4 || y === S - 3)) v -= 20;
    let r = v - 6, g = v + 2, b = v + 14;
    if (wear && rnd() < 0.12 * wear) { r += 28; g += 6; b -= 22; } // rez
    if (crack.has(y * S + x)) { r = g = b = 34; }
    const o = (y * S + x) * 4;
    png.data[o] = Math.max(0, Math.min(255, r));
    png.data[o + 1] = Math.max(0, Math.min(255, g));
    png.data[o + 2] = Math.max(0, Math.min(255, b));
    png.data[o + 3] = 255;
  }
  writeFileSync(resolve(`public/assets/textures/dw_armor_${level}.png`), PNG.sync.write(png));
}
console.log('dw_armor_3/2/1.png');
