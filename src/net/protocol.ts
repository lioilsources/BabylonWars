// Síťový protokol místnosti (M1 plánu 01). Řídké zprávy jsou JSON text,
// stav lodí binárně (codec.ts). Stav nese čas odesílatele v hodinách
// místnosti; místnost ho hned přepošle ostatním (odchozí zprávy Cloudflare
// neúčtuje, slučování by jen přidalo zpoždění) a klient interpoluje se
// zpožděním, které se přizpůsobí síti (INTERP_MIN…INTERP_MAX).
// Čisté: bez DOM, WebSocketu a Babylonu — běží v prohlížeči i ve Workeru.
import { WEAPON } from '../sim/weapons';
import type { Arena } from '../sim/arena';

/** Zvyš při každé nekompatibilní změně zpráv; starší klient dostane chybu `proto` */
export const PROTO = 15;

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
  EDIT_CAP: 30_000,      // úprav světa na místnost (~1 MB logu); pak terén „ztvrdne“
  EDIT_BURST: 64,        // úprav najednou (start závodu vykope víc tunelů)…
  EDIT_REFILL_MS: 50,    // …dlouhodobě nejvýš 20 za sekundu (vrták ~9, kanón ~7)
  EDIT_SAVE_MS: 5000,    // log se ukládá nejpozději po tolika ms (a při odchodu posledního)
  EDIT_REPLAY: 1000,     // úprav v jedné zprávě při dohánění logu
  MOBS_EVERY: 2,         // správce monster je přibalí ke každému 2. stavu (5× za sekundu)
  RACE_DELAY: 3000,      // ms od /race do startu společného závodu (odpočet)
  RACE_COOLDOWN: 10_000, // nový společný závod nejdřív po tolika ms
  NAME_MAX: 24,
  LOBBY_REPORT_MS: 30_000, // místnost se hlásí lobby nejméně tak často (alarm)…
  LOBBY_TTL_MS: 75_000,    // …a po tolika ms bez hlášení z lobby zmizí
  LOBBY_HOLD_MS: 60_000,   // rezervace místa po „Hrát spolu“, než hráč dorazí
  LOBBY_LIST: 12,          // nejvýš tolik otevřených her v seznamu
  LOBBY_POLL_MS: 15_000,   // klient se ptá lobby jen při viditelném seznamu her
  SAYS: 6,                 // rychlých povelů (texty v i18n `say.0`…; žádný volný text)
  SAY_GAP_MS: 800,         // povel nebo značka nejvýš jednou za tolik ms od hráče
  MARK_TTL_MS: 10_000,     // jak dlouho značka svítí
  IDLE_KICK_MS: 120_000,   // místnost vyřadí hráče, který se tak dlouho nepohnul
  KEEPALIVE_MS: 5_000,     // stojící klient pošle stejný stav nejvýš jednou za tolik ms…
  HERE_MS: 30_000,         // …a sám v místnosti hlásí pohyb jen „here“ zprávou
  FIGHT_MS: 600_000,       // Přestřelka (M4): 10 minut
  FIGHT_DELAY: 5_000,      // ms od /fight do začátku (odpočet, rozlet k týmům)
  FIGHT_COOLDOWN: 15_000,  // nová Přestřelka nejdřív po tolika ms od konce předchozí
  GUN_DAMAGE: WEAPON.GUN_DAMAGE,     // kanón a vrták proti lodím (zdroj: sim/weapons.ts)
  DRILL_DAMAGE: WEAPON.DRILL_DAMAGE,
  WAVE_MS: 10_000,         // respawn ve vlnách po 10 s od začátku zápasu…
  WAVE_MIN_MS: 3_000,      // …ale nejdřív tolik ms po sestřelu
  PROTECT_MS: 3_000,       // nezranitelnost po spawnu
  HIT_RANGE: 380,          // m: dostřel 300 + rozptyl zpoždění pozic
  HIT_BURST: 4,            // zásahy od střelce: krátká dávka…
  HIT_REFILL_MS: 100,      // …dlouhodobě nejvýš 10 za sekundu (kadence kanónu 0,15 s)
  HURT_MAX: 255,           // vlastní poškození (náraz) v jedné zprávě
  FEED: 5,                 // řádků v přehledu sestřelů
  SIEGE_PREP_MS: 45_000,   // Obléhání (M5): obránci se 45 s chystají…
  SIEGE_ROUND_MS: 240_000, // …útočníci mají 4 minuty na odnesení vlajky
  SIEGE_SWAP_MS: 8_000,    // přestávka před druhým kolem (strany se prohodí)
  FLAG_TAKE_R: 5,          // m: sebrání (i vrácení) průletem kolem vlajky
  FLAG_CAP_R: 30,          // m: donesení k vlastní vlajkové tyči
  FLAG_RETURN_MS: 20_000,  // upuštěná vlajka se sama vrátí domů
  FLAG_PASS_MS: 1_000,     // kdo vlajku odhodil, nesebere ji hned zpátky
  CTF_MS: 600_000,         // CTF: 10 minut…
  CTF_CAPS: 3,             // …nebo do 3 bodů
  OT_MS: 120_000,          // prodloužení při remíze (CTF): 2 minuty, první bod vyhrává
  ASSIST_R: 30,            // m: asistence při donesení (spoluhráč tak blízko nosiče)
  PASS_WINDOW_MS: 30_000,  // přihrávka se počítá, když do tolika ms padne bod
  DMG_ASSIST_MS: 10_000,   // asistence u sestřelu: zásah cíle nejdéle před tolika ms
  NEAR_FLAG_R: 80,         // m: sestřel u vlastní vlajky (bonus) a obránce při výdrži
  HOLD_MS: 30_000,         // výdrž: každých 30 s, kdy je vlajka doma…
  HOLD_ENEMY_R: 100,       // …a soupeř do 100 m od ní
  RANKED_MIN: 4,           // do žebříčku jdou zápasy s aspoň tolika hráči
  TOP_CACHE_MS: 60_000,    // žebříček drží lobby v paměti
  TOP_ROWS: 20,
  READS_PER_MIN: 30,       // dotazů na žebříčky a ducha z jedné adresy za minutu (lobby)
} as const;

/** Body hráče (plán 01, §8); triky v PvP body nedávají */
export const PTS = {
  CAP: 100,          // donesení vlajky
  ASSIST: 40,        // nesl ji dřív, nebo byl do ASSIST_R při donesení
  TAKE: 20,          // sebrání (jednou za cestu vlajky od domova)
  PASS: 30,          // přihrávka, po které do PASS_WINDOW_MS padne bod
  RETURN: 20,        // návrat vlastní vlajky
  KILL: 10,
  KILL_ASSIST: 5,
  KILL_CARRIER: 30,  // sestřel nosiče (místo KILL)
  KILL_NEAR_FLAG: 10, // navíc: cíl do NEAR_FLAG_R od vlastní vlajky
  HOLD: 5,           // výdrž obránce
  ARMOR: 5,          // pancíř: každých ARMOR_HITS zásahů vrtáku, které tvoje pláty pohltily…
  ARMOR_HITS: 10,
  ARMOR_CAP: 150,    // …nejvýš tolik za zápas
  REPAIR: 2,         // oprava: za každých 9 obnovených úrovní pancíře (1 plát)
  PLATE_KILL: 4,     // zničený plát soupeře (za každých 9 rozbitých buněk)
  HEAL: 1,           // léčení: za každých 10 bodů trupu spoluhráče
  TOWER_KILL: 20,    // zničená radarová věž soupeře
  BREACH: 25,        // první průraz pevnosti soupeře v kole (první rozbitá buňka jeho pancíře)
  WAVE: 20,          // Obrana ostrova: odražená vlna (každému obránci); sestřel monstra podle druhu (MOB_KINDS)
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
  /**
   * seed = svět klienta; první hráč určí svět místnosti. epoch + since =
   * kterou verzi logu úprav klient zná a kolik z ní už má (po výpadku spojení
   * dostane jen zbytek). pub = přišel přes „Hrát spolu“: první hráč tím
   * místnost zveřejní v lobby (pozvánka odkazem ji nechá soukromou).
   * pid + tok = identita z POST /hello (výsledky v D1; bez ní hra jde, jen se nezapíše)
   */
  | { t: 'hello'; proto: number; name: string; seed: number; epoch?: number; since?: number; pub?: boolean; pid?: string; tok?: string }
  | { t: 'ping'; c: number }
  /** společný závod: start a kurz trati (trať z nich spočítá každý stejně) */
  | { t: 'race'; x: number; y: number; z: number; hx: number; hz: number; salt: number }
  /** dojel jsem závod */
  | { t: 'result'; time: number; cp: number; cpTotal: number }
  /** rychlý povel (index do NET.SAYS) a značka v prostoru */
  | { t: 'say'; k: number }
  | { t: 'mark'; x: number; y: number; z: number }
  /** sám v místnosti: pohnul jsem se (stavy neposílám, není komu) */
  | { t: 'here' }
  /** Přestřelka: založ zápas (bots = prázdná místa doplní boti místnosti); zásah cizí lodi (w: 0 kanón, 1 vrták); vlastní poškození (náraz) */
  | { t: 'fight'; bots?: boolean }
  | { t: 'hit'; id: number; w: number }
  | { t: 'hurt'; d: number }
  /** role = režim lodi (index do codec.MODES); místnost ji použije při dalším návratu do hry */
  | { t: 'role'; m: number }
  /** Obléhání / CTF: založ zápas; nosič vlajku odhodí (přihrávka) */
  | { t: 'siege'; bots?: boolean }
  | { t: 'ctf'; bots?: boolean }
  | { t: 'drop' }
  /** Obrana ostrova (PvE, coop): založ zápas; zásah monstra `id` (w jako u hit) */
  | { t: 'defense'; bots?: boolean }
  | { t: 'mhit'; id: number; w: number }
  /** po konci zápasu: hlas pro odvetu (stejný mód, stejné týmy) */
  | { t: 'rematch' }
  /** stavitel staví radarovou věž svého týmu (pata věže); zásah věže týmu `team` (w jako u hit) */
  | { t: 'tower'; x: number; y: number; z: number }
  | { t: 'thit'; team: number; w: number }
  /** zveřejni místnost v seznamu her lobby (!join na Twitchi: diváci ji najdou přes „Hrát spolu“) */
  | { t: 'open' };

/** Hráč v zápase: tým, skóre, body, role (index do MODES) a kdy se vrátí do hry (0 = žije) */
export interface FighterInfo { id: number; team: 1 | 2; kills: number; deaths: number; hp: number; back: number; pts: number; caps: number; role: number }

/** Stav Přestřelky: začátek, konec (čas místnosti), skóre týmů, hráči */
export interface FightInfo {
  at: number; end: number; score: [number, number]; players: FighterInfo[];
  /** Obléhání nebo CTF (bez něj Přestřelka) */
  game?: FlagGame;
  /** Obrana ostrova (všichni v týmu 1; score = [odražené vlny, sestřelená monstra]) */
  def?: DefenseInfo;
}

/**
 * Obrana ostrova: jádro na vrcholu ostrova týmu 1 v aréně, jeho trup, vlna
 * (0 = ještě nezačala), kdy začne další (čas místnosti, 0 = vlna běží),
 * kolik monster vlny zbývá (i nenarozených)
 */
export interface DefenseInfo { arena: Arena; core: { x: number; y: number; z: number }; hp: number; max: number; wave: number; next: number; left: number }

export type MatchMode = FlagMode | 'defense';

/** Vlajka týmu `team` (stojí na arena.spot[team − 1]): s 0 doma, 1 nese ji `by`, 2 leží (vrátí se v `until`) */
export interface FlagInfo { team: 1 | 2; s: 0 | 1 | 2; by: number; x: number; y: number; z: number; until: number }

export type FlagMode = 'siege' | 'ctf';

/**
 * Zápas o vlajku. Obléhání: dvě kola, v každém brání tým `def` jedinou vlajku
 * na svém ostrově. CTF: každý tým má vlajku doma (def = 0), jedno kolo.
 * start = začátek kola (obránci ve hře), play = útočníci ve hře, rend = konec kola
 * (v CTF start = play). caps = body týmů, best = nejrychlejší donesení
 * (ms od play, −1 žádné), near = nejmenší vzdálenost vlajky od cíle útočníků
 * (m, −1 nikdy nehnuli; jen Obléhání), ot = běží prodloužení (první bod vyhrává).
 */
export interface FlagGame {
  mode: FlagMode; arena: Arena; round: 0 | 1; def: 0 | 1 | 2; start: number; play: number; rend: number;
  flags: FlagInfo[]; caps: [number, number]; best: [number, number]; near: [number, number]; ot: boolean;
  /** radarová věž týmu 1 a 2 (M6), null = žádná */
  towers: [TowerInfo | null, TowerInfo | null];
}

/** Radarová věž: pata (x,y,z), trup a kdo ji postavil */
export interface TowerInfo { x: number; y: number; z: number; hp: number; by: number }

/**
 * Událost vlajky pro hlášky (id = hráč, f = tým, jehož vlajka, věž nebo pevnost to je;
 * ot = začalo prodloužení; breach = první průraz pancíře soupeře v kole;
 * Obrana ostrova: wave = začala vlna, cleared = vlna odražena, coreDown = jádro zničeno)
 */
export type FlagEvent = { k: 'take' | 'drop' | 'pass' | 'return' | 'cap' | 'round' | 'ot' | 'tower' | 'towerDown' | 'breach' | 'wave' | 'cleared' | 'coreDown'; id: number; f?: 1 | 2 };

/** Nejlepší hráč každé role (index do MODES: stavitel, běžec, ženista podle lodi); 0 = nikdo */
export type BestRoles = [number, number, number];

export interface RaceStart { x: number; y: number; z: number; hx: number; hz: number; salt: number }

export type ServerMsg =
  /** edits = délka logu úprav; epoch se mění se světem (jiný seed → nový log) */
  | { t: 'welcome'; id: number; proto: number; seed: number; epoch: number; edits: number; players: { id: number; name: string }[] }
  /** bot = bot místnosti (doplňuje tým, nemá spojení) */
  | { t: 'join'; id: number; name: string; bot?: boolean }
  | { t: 'leave'; id: number }
  | { t: 'pong'; c: number; s: number }
  /** závod začne v čase místnosti `at`; všem včetně zakladatele */
  | { t: 'race'; from: number; at: number; start: RaceStart }
  | { t: 'result'; id: number; time: number; cp: number; cpTotal: number }
  | { t: 'say'; id: number; k: number }
  | { t: 'mark'; id: number; x: number; y: number; z: number }
  /** Přestřelka: celý stav (začátek, příchod hráče); null = žádná neběží */
  | { t: 'fight'; fight: FightInfo | null; ev?: FlagEvent }
  /** nové životy po zásahu nebo nárazu (by = střelec, 0 = náraz) */
  | { t: 'hp'; id: number; hp: number; by: number }
  /** sestřel (by = 0: náraz); `back` = čas místnosti, kdy se vrátí (vlna) */
  | { t: 'kill'; id: number; by: number; back: number; score: [number, number] }
  /** konec Přestřelky s konečným skóre */
  | { t: 'end'; score: [number, number]; players: FighterInfo[]; game?: FlagGame; win?: 0 | 1 | 2; best?: BestRoles; def?: DefenseInfo }
  /** Obrana ostrova: životy monstra po zásahu (0 = sestřel; by = střelec) a trup jádra */
  | { t: 'mhp'; id: number; hp: number; by: number }
  | { t: 'core'; hp: number }
  /** odveta: kolik hráčů hlasovalo a kolik je potřeba (pak zápas hned začne) */
  | { t: 'vote'; n: number; need: number }
  /** idle = vyřazen pro nečinnost (připojí se znovu, až se hráč pohne);
   *  u `proto` i verze místnosti (klient pozná, kdo je starší: on, nebo server) */
  | { t: 'error'; code: 'proto' | 'full' | 'hello' | 'idle'; proto?: number };

/**
 * Jméno hráče: jen vygenerované „Pilot 10“–„Pilot 99“ (klient ho losuje sám).
 * Žádný volný text od hráčů = nic k moderování, zásady soukromí a věkové
 * hodnocení s tím počítají (plán 01 §10 bod 8, M8). Cokoli jiného → „Pilot“.
 */
export const NAME_RE = /^Pilot \d{1,3}$/;
export const cleanName = (n: unknown): string =>
  typeof n === 'string' && NAME_RE.test(n.trim()) ? n.trim() : 'Pilot';
