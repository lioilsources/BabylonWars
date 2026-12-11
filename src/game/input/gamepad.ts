// Gamepad API: tenká vrstva nad gamepad-map.ts (tam je mapování).
// Každý frame opíše stav ovladače do předalokovaných polí, spočítá hrany
// tlačítek a ohlásí je; osy přičítá do InputFrame po ticích.
import type { InputFrame } from '../../sim/input';
import type { Settings } from '../settings';
import { fillFromPad, padBusy, padEdges, padReleases, type PadState } from './gamepad-map';
import type { InputDevice } from './input-manager';

const BUTTONS = 17;

export class GamepadInput implements InputDevice {
  connected = false;
  /** poslední vstup přišel z ovladače (do dotyku / klávesy) */
  active = false;
  id = '';
  mapping = '';
  /** čas posledního pohybu na ovladači (performance.now) */
  lastBusy = -Infinity;
  /** hrana stisku (index standardního rozložení), i na úvodní obrazovce */
  onPress: (index: number) => void = () => {};
  /** puštění tlačítka po `heldMs` (ťuknutí vs. držení, plán 03) */
  onRelease: (index: number, heldMs: number) => void = () => {};
  /** ovladač se z klidu pohnul (probuzení, přepnutí HUDu) */
  onBusy: () => void = () => {};
  /** otevřený panel zachytil vstup: do letu nic */
  captured: () => boolean = () => false;
  /** A potvrzuje (lišta povelů), neboostuje */
  maskA: () => boolean = () => false;

  private prev = 0;
  private wasBusy = false;
  private edges: number[] = [];
  private releases: number[] = [];
  private pressT = new Array<number>(BUTTONS).fill(0);
  private state: PadState & { axes: number[]; buttons: number[] } = { axes: [0, 0, 0, 0], buttons: new Array<number>(BUTTONS).fill(0) };

  constructor(private settings: Settings) {}

  poll(): void {
    let pad: Gamepad | null = null;
    for (const p of navigator.getGamepads?.() ?? []) {
      if (!p || !p.connected) continue;
      if (p.mapping === 'standard') { pad = p; break; }
      pad ??= p;
    }
    const s = this.state;
    this.connected = !!pad;
    if (!pad) {
      // odpojení za letu: nic nesmí zůstat viset
      s.axes.fill(0); s.buttons.fill(0); this.releases.length = 0;
      this.prev = 0; this.wasBusy = false; this.active = false;
      return;
    }
    this.id = pad.id; this.mapping = pad.mapping;
    for (let i = 0; i < 4; i++) s.axes[i] = pad.axes[i] ?? 0;
    for (let i = 0; i < BUTTONS; i++) s.buttons[i] = pad.buttons[i]?.value ?? 0;
    const was = this.prev, now = performance.now();
    this.prev = padEdges(was, s, this.edges);
    padReleases(was, this.prev, this.releases);
    const busy = padBusy(s);
    if (busy) { this.lastBusy = performance.now(); this.active = true; }
    if (busy && !this.wasBusy) this.onBusy();
    this.wasBusy = busy;
    for (const i of this.edges) { this.pressT[i] = now; this.onPress(i); }
    for (const i of this.releases) this.onRelease(i, now - (this.pressT[i] ?? now));
  }

  /** Drží se tlačítko (> 0,5)? */
  held(index: number): boolean { return this.connected && (this.state.buttons[index] ?? 0) > 0.5; }

  fill(f: InputFrame, dt: number): void {
    if (!this.connected || this.captured()) return;
    const st = this.settings;
    fillFromPad(f, this.state, {
      rateStick: st.control === 'stick' && st.mode !== 'sub',
      invertY: st.invertY, sens: st.padSens, dt, maskA: this.maskA(),
    });
  }

  /** Živý výpis pro /gp */
  debug(): string {
    if (!this.connected) return 'gamepad: —';
    const s = this.state, f = (v: number): string => (v >= 0 ? '+' : '') + v.toFixed(2);
    const on: number[] = [];
    for (let i = 0; i < BUTTONS; i++) if (s.buttons[i] > 0.5) on.push(i);
    return `${this.id}\nmapping: ${this.mapping || '(none)'}\n`
      + `L(${f(s.axes[0])},${f(s.axes[1])})  R(${f(s.axes[2])},${f(s.axes[3])})\n`
      + `L2 ${s.buttons[6].toFixed(2)}  R2 ${s.buttons[7].toFixed(2)}\n`
      + `buttons: ${on.join(' ') || '—'}`;
  }
}
