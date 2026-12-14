// Režim natáčení (plán 04): `?capture&shot=<jméno>`. Hra neběží v reálném
// čase, ale snímek po snímku na povel nástroje `scripts/capture.ts`
// (window.__cap.step). Každý snímek = jeden tick simulace (60 fps) a svět
// je před vykreslením celý načtený, takže video nemá zásek ani díry.
import type { Island } from '../../gen/islands';
import type { ShipState } from '../../sim/flight';
import { vec3, type Vec3 } from '../../sim/math';
import type { InputManager } from '../input/input-manager';
import type { SolidFn } from '../../voxel/raycast';
import { Autopilot, framePoint, islandFrame, type IslandFrame } from './autopilot';
import { ShotPlayer, type Shot, type Tap } from './script';
import { SHOTS } from './shots';

export interface CaptureHooks {
  input: InputManager;
  dt: number;
  /** jeden snímek hry (tick simulace + vykreslení) */
  frame(): void;
  /** řádek konzole bez lomítka */
  run(line: string): void;
  tap(t: Tap): void;
  /** posune načítání světa, vrátí true, dokud se něco počítá */
  settle(): boolean;
  render(): void;
  ship(): ShipState;
  /** ostrov, kam vede příkaz `island <biom>` z místa lodi */
  islandOf(biome: string): Island | null;
  /** nejbližší cíl: `bot` = cizí loď, jinak monstrum, jehož druh tak začíná */
  prey(kind: string): Vec3 | null;
  solid: SolidFn;
}

export interface CaptureApi {
  shot: string;
  frames: number;
  /** jeden snímek; true = snímek patří do záběru (konec předehry) */
  step(): Promise<boolean>;
  done(): boolean;
  /** počká na načtený svět (před prvním snímkem) */
  settle(): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function findShot(name: string | null): Shot | null {
  return SHOTS.find((s) => s.name === name) ?? null;
}

export function startCapture(shot: Shot, h: CaptureHooks): CaptureApi {
  const player = new ShotPlayer(shot, h.dt);
  let frame: IslandFrame | null = null;
  const goal = vec3();
  const pilot = new Autopilot(h.solid);
  h.input.devices.push({
    fill: (f, dt) => {
      player.fill(f, dt);
      const { to, chase } = player.hold;
      const prey = chase ? h.prey(chase) : null;
      if (prey) {
        pilot.steer(h.ship(), prey, f, dt);
        // u bota drž odstup: dožeň a pak leť jeho rychlostí
        if (chase === 'bot') {
          const p = h.ship().pos, d = Math.hypot(prey.x - p.x, prey.y - p.y, prey.z - p.z);
          f.thrust = d > 30 ? 1 : 0.6; f.boost = d > 90;
        }
      }
      else if (to && frame) pilot.steer(h.ship(), framePoint(frame, to, goal), f, dt);
    },
  });

  const settle = async (): Promise<void> => {
    // strop ~10 s: svět, který se nenačte, nesmí zablokovat nahrávání
    for (let i = 0; i < 1200 && h.settle(); i++) await sleep(8);
    h.render();
  };

  const api: CaptureApi = {
    shot: shot.name,
    frames: player.frames,
    async step() {
      const out = player.advance();
      for (const c of out.cmd) {
        const [name, arg] = c.split(/\s+/);
        const isl = name === 'island' && arg ? h.islandOf(arg) : null;
        h.run(c);
        if (isl) { const p = h.ship().pos; frame = islandFrame(isl, p.x, p.z); }
      }
      for (const t of out.tap) h.tap(t);
      h.frame();
      // svět načtený i v předehře: kolize a vrták závisí na načtených
      // chuncích, bez čekání by let závisel na rychlosti stroje
      await settle();
      return player.recording;
    },
    done: () => player.done,
    settle,
  };
  (window as unknown as { __cap: CaptureApi }).__cap = api;
  return api;
}
