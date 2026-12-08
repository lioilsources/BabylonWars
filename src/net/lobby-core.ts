// Lobby bez sítě (plán 01, M3, §4.5): seznam místností a „Hrát spolu“.
// Místnost se hlásí při změně počtu hráčů a jednou za LOBBY_REPORT_MS;
// co se dlouho neohlásí, zmizí. „Hrát spolu“ vybere nejplnější veřejnou
// místnost s volným místem, jinak založí novou a podrží ji chvíli jako
// rezervovanou — dva cizí lidé, kteří kliknou zároveň, skončí spolu.
// Worker (server/) ji obaluje objektem `Lobby`; testy ji volají přímo.
import { NET, PROTO, roomCode } from './protocol';

interface Entry {
  players: number;
  pub: boolean;
  /** poslední hlášení místnosti (-Infinity = zatím jen rezervace) */
  at: number;
  /** hráči poslaní sem „Hrát spolu“, kteří ještě nedorazili */
  pending: number;
  /** do kdy platí rezervace */
  until: number;
}

export interface LobbyGame { code: string; players: number }
export interface LobbyInfo { proto: number; online: number; games: LobbyGame[] }

export class LobbyCore {
  private rooms = new Map<string, Entry>();

  constructor(private now: () => number, private rand: () => number = Math.random) {}

  /** Hlášení místnosti; 0 hráčů = místnost je prázdná a zmizí */
  report(code: string, players: number, pub: boolean): void {
    if (!(players > 0)) { this.rooms.delete(code); return; }
    // kdo byl rezervovaný a teď je v místnosti, už je v `players`
    this.rooms.set(code, { players: Math.min(players, NET.MAX_PLAYERS), pub, at: this.now(), pending: 0, until: 0 });
  }

  /** Hrát spolu: kód místnosti, kam se hráč má připojit */
  quick(): string {
    this.prune();
    const now = this.now();
    let best: [string, Entry] | null = null;
    for (const [code, e] of this.rooms) {
      if (!e.pub || e.players + e.pending >= NET.MAX_PLAYERS) continue;
      if (!best || e.players + e.pending > best[1].players + best[1].pending) best = [code, e];
    }
    if (best) {
      best[1].pending++;
      best[1].until = now + NET.LOBBY_HOLD_MS;
      return best[0];
    }
    let code = roomCode(this.rand);
    while (this.rooms.has(code)) code = roomCode(this.rand);
    this.rooms.set(code, { players: 0, pub: true, at: -Infinity, pending: 1, until: now + NET.LOBBY_HOLD_MS });
    return code;
  }

  /** Živá čísla a otevřené veřejné hry (nejplnější první) */
  info(): LobbyInfo {
    this.prune();
    let online = 0;
    const games: LobbyGame[] = [];
    for (const [code, e] of this.rooms) {
      online += e.players;
      if (e.pub && e.players > 0 && e.players < NET.MAX_PLAYERS) games.push({ code, players: e.players });
    }
    games.sort((a, b) => b.players - a.players || (a.code < b.code ? -1 : 1));
    return { proto: PROTO, online, games: games.slice(0, NET.LOBBY_LIST) };
  }

  /** Zahodí místnosti, které se dlouho neohlásily, a prošlé rezervace */
  private prune(): void {
    const now = this.now();
    for (const [code, e] of this.rooms) {
      if (e.until && now > e.until) { e.pending = 0; e.until = 0; }
      const dead = e.at === -Infinity ? !e.pending : now - e.at > NET.LOBBY_TTL_MS;
      if (dead) this.rooms.delete(code);
    }
  }
}
