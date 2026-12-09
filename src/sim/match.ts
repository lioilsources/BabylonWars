// Víc lodí v jednom světě (M0 plánu 01): místní loď hráče + boti, později
// hráči ze sítě. Každá loď je vlastní Sim; Match je kroky a řeší, co Sim
// sám neví — zásahy střel do cizích lodí, týmy, sestřely.
// Místní Sim tiká stejně jako ve hře pro jednoho a jeho události zůstávají
// v `local.events`; události ostatních lodí jdou do `events` s id lodi.
import type { Island } from '../gen/islands';
import { frameSpawn } from '../gen/islands';
import { Bot } from './bot';
import type { ControlPreset, ShipMode } from './flight';
import { emptyInput, type InputFrame } from './input';
import { Sim } from './sim';
import type { SimEvent } from './tricks';
import { WEAPON } from './weapons';
import type { WorldQuery } from './world-query';

/** 0 = bez týmu (každý proti každému) */
export type Team = 0 | 1 | 2;

export interface MatchShip {
  readonly id: number;
  name: string;
  team: Team;
  readonly sim: Sim;
  readonly bot: Bot | null;
  /** loď hráče ze sítě: stav nastavuje síť, simulace ji netiká a zásahy zatím neřeší (M4) */
  readonly remote: boolean;
  kills: number;
  deaths: number;
  /** loď ze sítě drží spoušť (jen kreslení střel): 0 ne, 1 kanón, 2 vrták */
  firing: 0 | 1 | 2;
}

export type MatchEvent =
  /** událost Simu jiné lodi než místní (výstřel, díra, výbuch …) */
  | { type: 'ship'; id: number; e: SimEvent }
  /** remote = cíl je hráč ze sítě: poškození neplatí tady, zásah se hlásí místnosti */
  | { type: 'hit'; by: number; target: number; damage: number; x: number; y: number; z: number; remote: boolean; drill: boolean }
  | { type: 'kill'; by: number; target: number }
  | { type: 'joined'; id: number }
  | { type: 'left'; id: number };

export const MAX_SHIPS = 9;
/** hráči ze sítě mají místo navíc vedle botů (místnost jich pustí nejvýš 8) */
const NET_PLAYERS = 7;
export const KILL_POINTS = 100;

export class Match {
  readonly ships = new Map<number, MatchShip>();
  readonly events: MatchEvent[] = [];
  readonly localId = 1;
  private nextId = 2;
  private botInput = emptyInput();
  /** Přestřelka v místnosti: místní střely zasahují hráče ze sítě jiného týmu */
  pvp = false;

  constructor(private world: WorldQuery, readonly local: Sim, name = 'YOU', team: Team = 1) {
    this.ships.set(this.localId, { id: this.localId, name, team, sim: local, bot: null, remote: false, kills: 0, deaths: 0, firing: 0 });
  }

  get localShip(): MatchShip { return this.ships.get(this.localId)!; }

  get remoteCount(): number { let n = 0; for (const s of this.ships.values()) if (s.remote) n++; return n; }

  /** Bot kroužící kolem ostrova; null = plno */
  addBot(isl: Island, team: Team, mode: ShipMode = 'space', control: ControlPreset = 'direct'): MatchShip | null {
    if (this.ships.size - this.remoteCount >= MAX_SHIPS) return null;
    const id = this.nextId++;
    // každý bot jinde na kružnici a střídavě oběma směry
    const a = id * 2.399;
    const sp = frameSpawn(isl, isl.x + Math.sin(a) * 1000, isl.z + Math.cos(a) * 1000);
    const sim = new Sim(this.world, sp, mode, control, this.local.seed);
    const ship: MatchShip = { id, name: `BOT ${id - 1}`, team, sim, bot: new Bot(isl, this.local.seed, id % 2 ? 1 : -1), remote: false, kills: 0, deaths: 0, firing: 0 };
    this.ships.set(id, ship);
    this.events.push({ type: 'joined', id });
    return ship;
  }

  /** Loď hráče ze sítě (pozici a natočení nastavuje NetSession) */
  addRemote(name: string, team: Team = 1): MatchShip | null {
    if (this.ships.size >= MAX_SHIPS + NET_PLAYERS) return null;
    const id = this.nextId++;
    const sim = new Sim(this.world, { x: 0, y: 0, z: 0, yaw: 0 }, 'fighter', 'direct', this.local.seed);
    const ship: MatchShip = { id, name, team, sim, bot: null, remote: true, kills: 0, deaths: 0, firing: 0 };
    this.ships.set(id, ship);
    this.events.push({ type: 'joined', id });
    return ship;
  }

  remove(id: number): boolean {
    if (id === this.localId || !this.ships.delete(id)) return false;
    this.events.push({ type: 'left', id });
    return true;
  }

  clearBots(): number {
    let n = 0;
    for (const s of [...this.ships.values()]) if (s.bot && this.remove(s.id)) n++;
    return n;
  }

  /** Jeden tick všech lodí, pak zásahy střel do lodí */
  tick(inp: InputFrame, horizonTilt: number, dt: number): void {
    this.local.tick(inp, horizonTilt, dt);
    for (const s of this.ships.values()) {
      if (s.id === this.localId) continue;
      if (s.remote) {
        // cizí střely jen pro oko: o zásazích rozhoduje jejich střelec a místnost
        const w = s.sim.weapons;
        w.weapon = s.firing === 2 ? 'drill' : 'gun';
        w.step(dt, this.world.isSolid, s.sim.events);
        w.trigger(s.firing !== 0 && !s.sim.dead, s.sim.ship, dt, s.sim.events);
        continue;
      }
      const f = this.botInput;
      if (s.bot && !s.sim.dead) s.bot.think(s.sim.ship, f, dt, this.world.isSolid);
      else { f.aimDX = 0; f.aimDY = 0; f.thrust = 0; f.roll = 0; f.fire = false; }
      s.sim.tick(f, 1, dt);
    }
    this.bulletHits(dt);
    // až po zásazích: výbuch sestřelené lodi patří do téhož ticku
    for (const s of this.ships.values()) {
      if (s.id === this.localId) continue;
      for (const e of s.sim.events) this.events.push({ type: 'ship', id: s.id, e });
      s.sim.events.length = 0;
    }
  }

  /**
   * Nepřátelé si navzájem ublíží; vlastní tým a vlastní loď ne. Hráče ze sítě
   * zasáhne jen místní loď v Přestřelce (zásah pak ověří místnost).
   */
  private hostile(a: MatchShip, b: MatchShip): boolean {
    if (a.id === b.id || a.remote) return false;
    if (b.remote) return this.pvp && a.id === this.localId && b.team !== 0 && a.team !== b.team;
    return a.team === 0 || a.team !== b.team;
  }

  private bulletHits(dt: number): void {
    const R = WEAPON.HIT_RADIUS, R2 = R * R;
    for (const shooter of this.ships.values()) {
      for (const b of shooter.sim.weapons.bullets) {
        if (!b.alive) continue;
        // úsečka, kterou kulka uletěla za tento tick
        const ax = b.x - b.vx * dt, ay = b.y - b.vy * dt, az = b.z - b.vz * dt;
        const dx = b.vx * dt, dy = b.vy * dt, dz = b.vz * dt, dd = dx * dx + dy * dy + dz * dz;
        for (const target of this.ships.values()) {
          if (target.sim.dead || !this.hostile(shooter, target)) continue;
          const p = target.sim.ship.pos;
          let k = dd > 0 ? ((p.x - ax) * dx + (p.y - ay) * dy + (p.z - az) * dz) / dd : 0;
          k = k < 0 ? 0 : k > 1 ? 1 : k;
          const ex = ax + dx * k - p.x, ey = ay + dy * k - p.y, ez = az + dz * k - p.z;
          if (ex * ex + ey * ey + ez * ez > R2) continue;
          b.alive = false;
          const damage = b.drill ? WEAPON.DRILL_DAMAGE : WEAPON.GUN_DAMAGE;
          const hx = ax + dx * k, hy = ay + dy * k, hz = az + dz * k;
          if (target.remote) {
            this.events.push({ type: 'hit', by: shooter.id, target: target.id, damage, x: hx, y: hy, z: hz, remote: true, drill: b.drill });
            break;
          }
          const hpBefore = target.sim.ship.hp;
          target.sim.damage(damage);
          if (target.sim.ship.hp < hpBefore) {
            this.events.push({ type: 'hit', by: shooter.id, target: target.id, damage, x: hx, y: hy, z: hz, remote: false, drill: b.drill });
          }
          if (target.sim.dead) this.killed(shooter, target);
          break;
        }
      }
    }
  }

  private killed(by: MatchShip, target: MatchShip): void {
    by.kills++; target.deaths++;
    this.events.push({ type: 'kill', by: by.id, target: target.id });
    if (by.id === this.localId) this.local.award(`KILL! ${target.name}`, KILL_POINTS, 10);
  }
}
