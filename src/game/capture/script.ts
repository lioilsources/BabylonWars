// Režim natáčení (plán 04): skript záběru = klíčové body v čase simulace.
// Čistý modul bez DOM a Babylonu: přehrává se tick po ticku, takže stejný
// skript dá na každém stroji stejný let (sim je deterministická).
import type { InputFrame } from '../../sim/input';

/** Spojité ovládání, které platí od klíče do dalšího klíče, který ho přepíše. */
export interface Hold {
  thrust?: number; strafe?: number; vertical?: number; roll?: number;
  padX?: number; padY?: number;
  fire?: boolean; boost?: boolean;
  /** rychlost míření v rad/s (kladné yaw = doprava, pitch = nahoru) */
  yaw?: number; pitch?: number;
  /** tlačítka BTN.* (triky: dvojťuk, držení) */
  buttons?: number;
  /**
   * Autopilot: míří na bod v rámci ostrova z posledního `island` příkazu.
   * [x, y, z]: x a z v násobcích poloměru ostrova od jeho středu (+z = směr
   * příletu, +x = vpravo); y 1 = vrchol, 0 = střed, −1 = spodek. null = vypnout.
   */
  to?: readonly [number, number, number] | null;
  /** autopilot pronásleduje nejbližšího: `bot`, nebo monstrum podle začátku jména druhu (`dragon`, `whale`); má přednost před `to` */
  chase?: string | null;
}

/** Jednorázové akce hry (jako tlačítka v HUDu). */
export type Tap = 'weapon' | 'view' | 'mode' | 'headlight';

export interface Key {
  /** čas od začátku záběru v sekundách */
  t: number;
  /** řádky konzole bez lomítka, např. `island volcanic`, `monster whale` */
  cmd?: string[];
  hold?: Hold;
  tap?: Tap[];
}

export interface Shot {
  name: string;
  /** délka záběru v sekundách */
  dur: number;
  /** předehra bez snímků: svět se načte, loď se rozletí */
  warmup?: number;
  keys: Key[];
}

const ZERO: Required<Hold> = {
  thrust: 0, strafe: 0, vertical: 0, roll: 0, padX: 0, padY: 0,
  fire: false, boost: false, yaw: 0, pitch: 0, buttons: 0, to: null, chase: null,
};

export interface TickOut {
  cmd: string[];
  tap: Tap[];
}

/** Přehrává skript po ticích. Čas běží od začátku předehry (záporný čas = předehra). */
export class ShotPlayer {
  readonly hold: Required<Hold> = { ...ZERO };
  private next = 0;
  private tick = 0;
  private readonly keys: Key[];
  private readonly t0: number;

  constructor(readonly shot: Shot, private readonly dt: number) {
    this.keys = [...shot.keys].sort((a, b) => a.t - b.t);
    this.t0 = -(shot.warmup ?? 0);
  }

  /** čas příštího ticku v sekundách záběru (záporný v předehře) */
  get time(): number { return this.t0 + this.tick * this.dt; }
  /** naposledy odehraný tick patří do záběru */
  get recording(): boolean { return this.tick > 0 && this.time - this.dt > -this.dt * 0.5; }
  /** odehrán poslední snímek záběru */
  get done(): boolean { return this.time > this.shot.dur - this.dt * 0.5; }
  /** počet snímků záběru (bez předehry) */
  get frames(): number { return Math.round(this.shot.dur / this.dt); }

  /** posune o jeden tick, vrátí jednorázové akce, které na něj připadly */
  advance(): TickOut {
    const out: TickOut = { cmd: [], tap: [] };
    const now = this.time + this.dt * 0.5;
    while (this.next < this.keys.length && this.keys[this.next].t <= now) {
      const k = this.keys[this.next++];
      if (k.hold) Object.assign(this.hold, k.hold);
      if (k.cmd) out.cmd.push(...k.cmd);
      if (k.tap) out.tap.push(...k.tap);
    }
    this.tick++;
    return out;
  }

  /** zapíše spojité ovládání do framu (osy přičte, jako ostatní zařízení) */
  fill(f: InputFrame, dt: number): void {
    const h = this.hold;
    f.thrust += h.thrust; f.strafe += h.strafe; f.vertical += h.vertical; f.roll += h.roll;
    f.padX += h.padX; f.padY += h.padY;
    f.fire ||= h.fire; f.boost ||= h.boost;
    f.buttons |= h.buttons;
    f.aimDX += h.yaw * dt; f.aimDY += h.pitch * dt;
    f.stickThrottle = true;
  }
}
