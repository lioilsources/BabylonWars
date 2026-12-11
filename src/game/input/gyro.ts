// Gyroskop telefonu: tenká vrstva nad gyro-aim.ts (plán 03).
// Vzorky `deviceorientation` převede na kvaternion, jednou za snímek pošle
// nasbírané míření do InputManager.addAim (jako myš). Když `live()` neplatí,
// nasbírané se zahodí: po návratu nesmí přijít dávka.
import { quat } from '../../sim/math';
import type { Settings } from '../settings';
import { GyroAim, orientationQuat, type Aim } from './gyro-aim';
import type { InputDevice } from './input-manager';

type PermissionFn = () => Promise<'granted' | 'denied'>;

export class GyroInput implements InputDevice {
  readonly supported = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  /** senzor povolen a posluchač běží */
  granted = false;
  /** iOS odmítl bez gesta: povolit znovu při ťuknutí */
  needsTap = false;
  /** smí teď gyro mířit? (zapnuto, hraje se ovladačem, nic není otevřené) */
  live: () => boolean = () => false;

  readonly aim = new GyroAim();
  private q = quat();
  private out: Aim = { x: 0, y: 0 };
  private listening = false;
  private wasLive = false;
  /** počet událostí za poslední sekundu (/gp) */
  hz = 0;
  private count = 0;
  private countT = 0;

  constructor(private mgr: { addAim(dx: number, dy: number): void }, private settings: Settings) {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') this.aim.reset(); });
    }
  }

  /**
   * Zapne senzor. Na iOS se musí volat z gesta (dotyk): requestPermission
   * se volá synchronně ještě před prvním await.
   */
  async enable(): Promise<boolean> {
    if (!this.supported) return false;
    const req = (window.DeviceOrientationEvent as unknown as { requestPermission?: PermissionFn }).requestPermission;
    if (req) {
      let ok = false;
      try { ok = (await req.call(window.DeviceOrientationEvent)) === 'granted'; } catch { /* bez gesta */ }
      this.needsTap = !ok;
      if (!ok) return false;
    }
    this.granted = true;
    this.needsTap = false;
    if (!this.listening) { addEventListener('deviceorientation', this.onEvent); this.listening = true; }
    return true;
  }

  disable(): void {
    if (this.listening) removeEventListener('deviceorientation', this.onEvent);
    this.listening = false;
    this.granted = false;
    this.needsTap = false;
    this.aim.reset();
  }

  private onEvent = (e: DeviceOrientationEvent): void => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    this.sample(e.alpha, e.beta, e.gamma, screen.orientation?.angle ?? 0, e.timeStamp);
  };

  /** Jeden vzorek senzoru (stupně, úhel obrazovky, ms) */
  sample(alpha: number, beta: number, gamma: number, screenAngle: number, tMs: number): void {
    this.aim.sample(orientationQuat(this.q, alpha, beta, gamma, screenAngle), tMs);
    this.count++;
    if (tMs - this.countT >= 1000) { this.hz = this.count; this.count = 0; this.countT = tMs; }
  }

  poll(): void {
    const a = this.aim.take(this.out, this.settings.gyroSens);
    this.wasLive = this.live();
    if (this.wasLive && (a.x !== 0 || a.y !== 0)) this.mgr.addAim(a.x, a.y);
  }

  /** míření jde přes addAim v poll() */
  fill(): void { /* nic */ }

  /** Řádek pro /gp */
  debug(hold: boolean): string {
    const st = !this.settings.gyroAim ? 'off' : this.needsTap ? 'needsTap' : !this.granted ? '—' : hold ? 'hold' : this.wasLive ? 'live' : 'idle';
    return `gyro: ${st}  ${(this.aim.rate * 180 / Math.PI).toFixed(1)}°/s  ${this.hz} Hz`;
  }
}
