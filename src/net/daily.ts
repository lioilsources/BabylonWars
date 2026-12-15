// Denní výzva (plán 01, M7 část 3, §5.8): jeden závod denně se stejným světem
// a stejnou tratí pro všechny. Den = datum UTC (půlnoc UTC je i reset limitů
// Cloudflare). Seed světa i sůl trati plynou z data, start je u domovského
// ostrova ve směru z data. Do D1 jde jeden řádek na hráče a den (nejlepší čas
// a počet pokusů), k němu duch nejlepší jízdy (src/sim/ghost.ts).
// Čisté: běží v prohlížeči, ve Workeru i v testech.
import { frameSpawn, islandForCell } from '../gen/islands';

export const DAILY = {
  MIN_TIME: 20,           // s: rychleji trať dolétnout nejde (hrubá kontrola)
  MAX_TIME: 20 * 60,      // s: delší jízdy se nepočítají (a duch by byl moc velký)
  GRACE_MS: 15 * 60_000,  // jízda začatá před půlnocí UTC se počítá ještě 15 min do dalšího dne
  ROWS: 20,               // řádků žebříčku dne
  CACHE_MS: 60_000,       // žebříček dne v paměti lobby (zneplatní ho lepší čas)
  POSTS_PER_HOUR: 20,     // zápisů výsledku na hráče za hodinu
} as const;

/** Den v UTC jako 'YYYY-MM-DD' */
export function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** FNV-1a (32 bitů) přes znaky textu */
function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export interface DailySpec {
  day: string;
  /** seed světa (1 … 2^31 − 1, jako parseSeed) */
  seed: number;
  /** sůl trati (startRace) */
  salt: number;
  /** start: pozice a kurz trati (od ostrova ven) */
  x: number; y: number; z: number; hx: number; hz: number;
}

/** Výzva dne: stejná pro všechny (jen z data) */
export function dailySpec(day: string): DailySpec {
  const seed = fnv(`daily:${day}`) % 2147483647 + 1;
  const salt = fnv(`race:${day}`);
  const a = (fnv(`dir:${day}`) / 4294967296) * Math.PI * 2;
  const hx = Math.sin(a), hz = Math.cos(a);
  const home = islandForCell(0, 0, seed)!;
  // spawn na straně ostrova ve směru a; frameSpawn se dívá na ostrov, trať vede ven
  const s = frameSpawn(home, home.x + hx * 1000, home.z + hz * 1000);
  return { day, seed, salt, x: s.x, y: s.y, z: s.z, hx, hz };
}

export interface DailyResult { day: string; time: number; cp: number; cpTotal: number }

/**
 * Hrubá kontrola výsledku od klienta (pohyb počítá klient, plán §10.3):
 * den dnes (nebo včera těsně po půlnoci), trať celá, čas v mezích.
 */
export function checkDaily(r: Partial<DailyResult>, now: number): r is DailyResult {
  if (typeof r.day !== 'string' || !DAY_RE.test(r.day)) return false;
  if (r.day !== dayKey(now) && r.day !== dayKey(now - DAILY.GRACE_MS)) return false;
  const { time, cp, cpTotal } = r;
  if (typeof time !== 'number' || !Number.isFinite(time) || time < DAILY.MIN_TIME || time > DAILY.MAX_TIME) return false;
  return Number.isInteger(cpTotal) && cpTotal! > 0 && cp === cpTotal;
}
