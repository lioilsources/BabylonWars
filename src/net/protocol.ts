// Síťový protokol místnosti (M1 plánu 01). Řídké zprávy jsou JSON text,
// stav lodí binárně (codec.ts). Stav nese čas odesílatele v hodinách
// místnosti; místnost ho hned přepošle ostatním (odchozí zprávy Cloudflare
// neúčtuje, slučování by jen přidalo zpoždění) a klient interpoluje se
// zpožděním, které se přizpůsobí síti (INTERP_MIN…INTERP_MAX).
// Čisté: bez DOM, WebSocketu a Babylonu — běží v prohlížeči i ve Workeru.

/** Zvyš při každé nekompatibilní změně zpráv; starší klient dostane chybu `proto` */
export const PROTO = 1;

export const NET = {
  SEND_MS: 100,          // klient posílá stav 10× za sekundu
  STATE_BURST: 5,        // místnost pustí krátkou dávku stavů (síť je občas zdrží)…
  STATE_REFILL_MS: 40,   // …ale dlouhodobě nejvýš 25 za sekundu (ochrana rozpočtu)
  TIME_SLACK: 1000,      // ms: čas stavu od klienta smí být nejvýš o tolik starý…
  TIME_AHEAD: 250,       // …a o tolik napřed (chyba odhadu hodin klienta)
  INTERP_DELAY: 150,     // ms: výchozí zpoždění kreslení cizích lodí…
  INTERP_MIN: 60,        // …přizpůsobí se naměřenému zpoždění stavů
  INTERP_MAX: 400,
  INTERP_MARGIN: 25,     // ms nad špičkou zpoždění
  LAG_DECAY: 0.02,       // špička klesá o 20 ms za sekundu
  EXTRAPOLATE_MAX: 250,  // ms: při výpadku nejdéle tak dlouho dopředu
  PING_MS: 2000,
  MAX_PLAYERS: 8,
  NAME_MAX: 24,
} as const;

/** Kód místnosti: 5 znaků bez zaměnitelných (0/O, 1/I/L) */
export const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;

export function roomCode(rand: () => number): string {
  let s = '';
  for (let i = 0; i < 5; i++) s += ROOM_ALPHABET[Math.floor(rand() * ROOM_ALPHABET.length)];
  return s;
}

/** Normalizace kódu z adresy nebo konzole; null = neplatný */
export function parseRoomCode(raw: string | null | undefined): string | null {
  const c = (raw ?? '').trim().toUpperCase();
  return ROOM_CODE_RE.test(c) ? c : null;
}

export type ClientMsg =
  /** seed = svět klienta; první hráč určí svět místnosti */
  | { t: 'hello'; proto: number; name: string; seed: number }
  | { t: 'ping'; c: number };

export type ServerMsg =
  | { t: 'welcome'; id: number; proto: number; seed: number; players: { id: number; name: string }[] }
  | { t: 'join'; id: number; name: string }
  | { t: 'leave'; id: number }
  | { t: 'pong'; c: number; s: number }
  | { t: 'error'; code: 'proto' | 'full' | 'hello' };

export const cleanName = (n: unknown): string =>
  (typeof n === 'string' ? n : '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, NET.NAME_MAX) || 'Pilot';
