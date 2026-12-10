// Mapování ovladače (Backbone a jiné se standardním rozložením Gamepad API).
// Jediný zdroj pravdy pro tlačítka (plán 02, §3). Bez DOM a `navigator`,
// testuje se headless: stav ovladače se skládá ručně jako PadState.
//
// Držené: levá páčka pohyb, pravá páčka pohled, L1/L2 nahoru/dolů,
// R1 + pravá páčka ↔ výkrut, R2 střelba, A / L3 boost.
// Jednorázové: viz PAD_TAPS.
import { BTN, type InputFrame } from '../../sim/input';
import { TUNING } from '../settings';

/** Indexy tlačítek standardního rozložení (A dole, B vpravo, X vlevo, Y nahoře) */
export const PAD = {
  A: 0, B: 1, X: 2, Y: 3, L1: 4, R1: 5, L2: 6, R2: 7,
  OPTIONS: 8, MENU: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15,
} as const;

/** Hodnoty os (−1…1) a tlačítek (0…1) jednoho snímku */
export interface PadState { axes: ArrayLike<number>; buttons: ArrayLike<number> }

export type PadAction =
  | 'confirm' | 'back' | 'headlight' | 'weapon' | 'map' | 'settings' | 'view'
  | 'mode' | 'mark' | 'says' | 'fight';

/** Jednorázové akce na hranu stisku (§3.2) */
export const PAD_TAPS: Readonly<Partial<Record<number, PadAction>>> = {
  [PAD.A]: 'confirm',
  [PAD.B]: 'back',
  [PAD.X]: 'headlight',
  [PAD.Y]: 'weapon',
  [PAD.OPTIONS]: 'map',
  [PAD.MENU]: 'settings',
  [PAD.R3]: 'view',
  [PAD.UP]: 'mode',
  [PAD.DOWN]: 'mark',
  [PAD.LEFT]: 'says',
  [PAD.RIGHT]: 'fight',
};

/** Držení zastaví gyro (plán 03, §3); krátký stisk dál přepíná pohled */
export const PAD_GYRO_HOLD = PAD.R3;
/** ms: kratší stisk PAD_GYRO_HOLD je ťuknutí, delší držení */
export const PAD_HOLD_MS = 400;

/** Přepnout pohled už na hranu stisku? (při zapnutém gyru až při puštění) */
export const viewOnPress = (gyroOn: boolean): boolean => !gyroOn;
/** Přepnout pohled při puštění PAD_GYRO_HOLD po `heldMs`? */
export const viewOnRelease = (gyroOn: boolean, heldMs: number): boolean => gyroOn && heldMs < PAD_HOLD_MS;

/** Tlačítka, která se drží (osy a stavy); A je výjimka: boost i potvrzení */
export const PAD_HELD: readonly number[] = [PAD.L1, PAD.L2, PAD.R1, PAD.R2, PAD.A, PAD.L3];

export interface PadOpts {
  /** řízení `stick` mimo ponorku: pravá páčka je knipl (padX/padY) */
  rateStick: boolean;
  invertY: boolean;
  /** citlivost míření pravou páčkou (nastavení padSens) */
  sens: number;
  dt: number;
  /** A neboostuje (otevřená lišta povelů: A potvrzuje) */
  maskA: boolean;
}

const btn = (p: PadState, i: number): number => p.buttons[i] ?? 0;
const ax = (p: PadState, i: number): number => p.axes[i] ?? 0;
/** analogová spoušť: šum u nuly zahoď */
const trig = (v: number): number => (v < 0.05 ? 0 : v);

/** Výsledek páčky (předalokovaný, bez alokace za tik) */
export interface Stick { x: number; y: number }

/**
 * Radiální mrtvá zóna s přeškálováním: délka 0 u okraje zóny, nejvýš 1
 * (úhlopříčka čtvercové brány nepřeteče). Y zůstává v konvenci API (dolů +).
 */
export function stickRadial(out: Stick, x: number, y: number, deadzone: number): Stick {
  const l = Math.hypot(x, y);
  if (l <= deadzone) { out.x = 0; out.y = 0; return out; }
  const k = Math.min(1, (l - deadzone) / (1 - deadzone)) / l;
  out.x = x * k; out.y = y * k;
  return out;
}

const left: Stick = { x: 0, y: 0 }, right: Stick = { x: 0, y: 0 };

/** Přičte držené vstupy ovladače do InputFrame (§3.1) */
export function fillFromPad(f: InputFrame, p: PadState, o: PadOpts): void {
  const dz = TUNING.gamepadDeadzone;
  stickRadial(left, ax(p, 0), ax(p, 1), dz);
  const lx = left.x, ly = -left.y;
  f.strafe += lx;
  f.thrust += ly;
  f.stickThrottle ||= ly !== 0;

  stickRadial(right, ax(p, 2), ax(p, 3), dz);
  let rx = right.x;
  const ry = -right.y * (o.invertY ? -1 : 1);
  // R1 drží výkrut: pravá páčka ↔ točí kolem podélné osy místo kurzu
  if (btn(p, PAD.R1) > 0.5) { f.roll += rx; rx = 0; }
  if (o.rateStick) {
    // páčka je sama knipl: výchylka = rychlost otáčení
    f.padX += rx; f.padY += ry;
  } else {
    // radiální kvadratická křivka = jemné míření u středu
    const k = Math.hypot(rx, ry) * TUNING.gamepadAimRate * o.sens * o.dt;
    f.aimDX += rx * k;
    f.aimDY += ry * k;
  }

  const up = btn(p, PAD.L1), down = trig(btn(p, PAD.L2));
  f.vertical += up - down;
  const fire = btn(p, PAD.R2) > TUNING.gamepadTriggerOn;
  const boost = (!o.maskA && btn(p, PAD.A) > 0.5) || btn(p, PAD.L3) > 0.5;
  f.fire ||= fire;
  f.boost ||= boost;
  f.buttons |= (ly > 0.5 ? BTN.UP : 0) | (ly < -0.5 ? BTN.DOWN : 0) | (lx < -0.5 ? BTN.LEFT : 0) | (lx > 0.5 ? BTN.RIGHT : 0)
    | (up > 0.5 ? BTN.JUMP : 0) | (down > 0.5 ? BTN.SNEAK : 0) | (boost ? BTN.PLACE : 0) | (fire ? BTN.FIRE : 0);
}

/** Maska stisknutých tlačítek (> 0,5) */
export function padMask(p: PadState): number {
  let m = 0;
  const n = Math.min(p.buttons.length, 31);
  for (let i = 0; i < n; i++) if ((p.buttons[i] ?? 0) > 0.5) m |= 1 << i;
  return m;
}

/** Hrany stisku proti minulé masce do `out` (indexy); vrací novou masku */
export function padEdges(prev: number, p: PadState, out: number[]): number {
  out.length = 0;
  const now = padMask(p);
  const e = now & ~prev;
  if (e) for (let i = 0; i < 31; i++) if (e & (1 << i)) out.push(i);
  return now;
}

/** Hrany puštění proti minulé masce do `out` (indexy) */
export function padReleases(prev: number, now: number, out: number[]): void {
  out.length = 0;
  const e = prev & ~now;
  if (e) for (let i = 0; i < 31; i++) if (e & (1 << i)) out.push(i);
}

/** Děje se na ovladači něco? (přepnutí „poslední zařízení“, probuzení) */
export function padBusy(p: PadState): boolean {
  if (padMask(p) !== 0) return true;
  const dz = TUNING.gamepadDeadzone;
  return Math.hypot(ax(p, 0), ax(p, 1)) > dz || Math.hypot(ax(p, 2), ax(p, 3)) > dz
    || btn(p, PAD.L2) > TUNING.gamepadTriggerOn || btn(p, PAD.R2) > TUNING.gamepadTriggerOn;
}
