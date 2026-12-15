// Dotazy na lobby (plán 01, M3): živá čísla, seznam her, „Hrát spolu“.
// Každé volání je požadavek Workeru (100 000 denně zdarma), proto se ptá
// jen úvodní obrazovka a jen každých LOBBY_POLL_MS. Nedostupné lobby
// = null; hra přes odkaz (?room=) jde i bez něj.
import type { LobbyInfo } from '../../net/lobby-core';
import { parseRoomCode } from '../../net/protocol';

const TIMEOUT_MS = 5000;

/** wss://… → https://… (lobby běží na stejném Workeru jako místnosti) */
export const httpOf = (roomsUrl: string): string => roomsUrl.replace(/^ws/, 'http');

async function call(url: string, init?: RequestInit): Promise<unknown> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

export async function lobbyInfo(roomsUrl: string): Promise<LobbyInfo | null> {
  const d = await call(`${httpOf(roomsUrl)}/lobby`) as LobbyInfo | null;
  return d && typeof d.online === 'number' && Array.isArray(d.games) ? d : null;
}

/** Kód místnosti od lobby pro „Hrát spolu“; null = lobby nedostupné */
export async function quickCode(roomsUrl: string): Promise<string | null> {
  const d = await call(`${httpOf(roomsUrl)}/quick`, { method: 'POST' }) as { code?: string } | null;
  return parseRoomCode(d?.code);
}

export interface Ident { pid: string; tok: string }

/**
 * Identita hráče pro výsledky v D1 (plán 01, §4.5): jednou POST /hello,
 * pak z localStorage (pro každý server zvlášť, token podepisuje jeho klíč).
 * Žádné účty ani e-maily; null = hraje se bez zápisu.
 */
export async function identity(roomsUrl: string): Promise<Ident | null> {
  const key = `bw.ident:${httpOf(roomsUrl)}`;
  const ok = (d: unknown): d is Ident => !!d && typeof (d as Ident).pid === 'string' && typeof (d as Ident).tok === 'string';
  try { const d: unknown = JSON.parse(localStorage.getItem(key) ?? 'null'); if (ok(d)) return d; } catch { /* poškozené: nová */ }
  const d = await call(`${httpOf(roomsUrl)}/hello`, { method: 'POST' });
  if (!ok(d)) return null;
  try { localStorage.setItem(key, JSON.stringify({ pid: d.pid, tok: d.tok })); } catch { /* soukromé okno */ }
  return { pid: d.pid, tok: d.tok };
}

// --- denní výzva a žebříčky (M7 část 3) --------------------------------------

export interface DailyRow { nick: string; time: number; tries: number }
export interface TopRow { nick: string; pts: number; games: number; caps: number }
export type DailyPost = { ok: true; best: number; rank: number; improved: boolean } | { ok: false; err: string };

/** Výsledek denní výzvy (+ duch v base64); text/plain = bez CORS preflightu */
export async function postDaily(roomsUrl: string, body: { pid: string; tok: string; nick: string; day: string; time: number; cp: number; cpTotal: number; ghost?: string }): Promise<DailyPost | null> {
  try {
    const r = await fetch(`${httpOf(roomsUrl)}/daily`, {
      method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS * 2),
    });
    const d = await r.json() as DailyPost;
    return d && typeof d.ok === 'boolean' ? d : null;
  } catch { return null; }
}

/** Duch nejlepší jízdy dne; null = žádný nebo nedostupné */
export async function dailyGhost(roomsUrl: string, day: string): Promise<{ nick: string; time: number; ghost: string } | null> {
  const d = await call(`${httpOf(roomsUrl)}/ghost?day=${day}`) as { nick?: unknown; time?: unknown; ghost?: unknown } | null;
  return d && typeof d.ghost === 'string' && typeof d.time === 'number' ? { nick: String(d.nick ?? ''), time: d.time, ghost: d.ghost } : null;
}

/**
 * Žebříčky pro obrazovku žebříčků: každý dotaz je požadavek Workeru, proto
 * odpověď drží klient LEADER_CACHE_MS v paměti (server navíc 60 s a limit
 * na adresu). null = nedostupné nebo vyčerpaný limit.
 */
const LEADER_CACHE_MS = 60_000;
const leaderCache = new Map<string, { at: number; data: unknown }>();
async function cached(url: string): Promise<unknown> {
  const hit = leaderCache.get(url), now = Date.now();
  if (hit && now - hit.at < LEADER_CACHE_MS) return hit.data;
  const d = await call(url);
  if (d !== null) leaderCache.set(url, { at: now, data: d });
  return d;
}
export function forgetLeaders(): void { leaderCache.clear(); }

export async function dailyTop(roomsUrl: string, day: string): Promise<DailyRow[] | null> {
  const d = await cached(`${httpOf(roomsUrl)}/daily?day=${day}`) as { rows?: DailyRow[] } | null;
  return Array.isArray(d?.rows) ? d.rows : null;
}

export async function modeTop(roomsUrl: string, mode: string, week: boolean): Promise<TopRow[] | null> {
  const d = await cached(`${httpOf(roomsUrl)}/top?mode=${mode}${week ? '&week=1' : ''}`);
  return Array.isArray(d) ? d as TopRow[] : null;
}
