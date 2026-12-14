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
