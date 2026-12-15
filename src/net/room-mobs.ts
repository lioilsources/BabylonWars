// Monstra Obrany ostrova (M7 plánu 01, část 2). Běží v RoomCore jako boti:
// místnost je autorita (životy, poloha, útok), klienti je kreslí podle snímků
// MSG_MOBS stejně jako monstra od správce ve volném letu. Zásahy hlásí střelec
// a místnost je ověří stejně jako zásahy lodí (dostřel, kadence).
//
// Vlna = seznam druhů (waveList); s každou vlnou víc monster, víc životů,
// větší poškození a o kus rychlejší, každá 5. vlna má bosse (kamenný strážce).
// Monstra letí z dálky (ze strany ostrova soupeře v aréně) k jádru ostrova
// a útočí na něj; draci a strážce se cestou pustí do lodí v doslechu.
// Let je zjednodušený jako u botů: bod s rychlostí, nad profilem terénu.
import { SPECIES_NAMES, type MobSample, type Species } from '../sim/creatures';
import type { BotTerrain } from './room-bots';

/** Laditelné konstanty Obrany ostrova (jediný zdroj) */
export const DEF = {
  CORE_HP: 600,          // trup jádra ostrova
  CORE_R: 14,            // m: monstrum u jádra na něj útočí
  PREP_MS: 15_000,       // ms od začátku zápasu do první vlny (rozlet k jádru)
  WAVE_GAP: 12_000,      // ms pauza mezi vlnami
  MAX_MS: 40 * 60_000,   // horní mez zápasu (konec bez zničení jádra)
  SPAWN_R: 550,          // m od jádra: odkud monstra přilétají…
  SPAWN_ARC: 1.1,        // …v oblouku ±rad kolem směru k ostrovu soupeře
  SPAWN_EVERY: 1200,     // ms mezi dvěma monstry vlny
  MAX_ALIVE: 40,         // nejvýš tolik monster naráz (snímek ≤ 255)
  BASE: 4,               // monster ve vlně 1 (pro 3 lodě obránců)…
  PER_WAVE: 2,           // …a o tolik víc s každou další vlnou
  HP_GROWTH: 0.12,       // +12 % životů monster za vlnu
  DMG_GROWTH: 0.08,      // +8 % poškození za vlnu
  SPEED_GROWTH: 0.03,    // +3 % rychlosti za vlnu…
  SPEED_MAX: 1.5,        // …nejvýš ×1,5
  BOSS_EVERY: 5,         // boss v každé 5. vlně
  ACCEL: 20,             // m/s²
  CLEAR: 10,             // m nad terénem na cestě
  BITE_MS: 500,          // útok na loď a jádro se počítá po půl sekundách
  SEND_EVERY: 2,         // snímek monster každý 2. krok místnosti (5× za sekundu)
  CORE_SEND_MS: 500,     // trup jádra klientům nejvýš 2× za sekundu
  ID0: 100_000,          // id monster mezi loďmi pro boty (lodě hráčů a botů jsou pod ním)
  ENGAGE_R: 260,         // m od jádra: boti obránci se pustí do monstra
} as const;

/** Druh monstra: vzhled (druhy z creatures.ts), životy, rychlost, útok (za sekundu), body za sestřel */
export interface MobKind {
  species: readonly Species[];
  hp: number; speed: number;
  /** poškození jádra a lodí za sekundu; lodě jen do `reach`, pronásleduje je do `aggro` */
  core: number; bite: number; reach: number; aggro: number;
  pts: number;
}

export const MOB_KINDS = {
  jelly: { species: ['jelly', 'jelly_glow'], hp: 16, speed: 9, core: 3, bite: 0, reach: 0, aggro: 0, pts: 5 },
  dragon: {
    species: ['dragon_fire', 'dragon_ice', 'dragon_water', 'dragon_mud', 'dragon_electric'],
    hp: 40, speed: 15, core: 5, bite: 8, reach: 30, aggro: 80, pts: 10,
  },
  worm: { species: ['worm'], hp: 70, speed: 10, core: 10, bite: 0, reach: 0, aggro: 0, pts: 15 },
  boss: { species: ['guardian'], hp: 400, speed: 6, core: 25, bite: 12, reach: 40, aggro: 60, pts: 60 },
} as const satisfies Record<string, MobKind>;
export type MobKindName = keyof typeof MOB_KINDS;

type P3 = { x: number; y: number; z: number };

export interface Mob {
  id: number; kind: MobKindName; species: number;
  pos: P3; vel: P3; yaw: number; pitch: number;
  hp: number; max: number; speed: number; core: number; bite: number;
  /** loď, kterou pronásleduje (0 = jádro) */
  target: number;
  /** nastřádaný čas útoku (BITE_MS); úhel kroužení kolem jádra */
  biteT: number; orbit: number;
  /** kdo ho kdy naposled zasáhl (asistence) */
  dmg: Map<number, number>;
}

/** Loď, jak ji vidí monstra (jen živé a mimo ochranu po spawnu jdou napadnout) */
export interface MobShip { id: number; pos: P3; open: boolean }

export interface MobActs {
  /** útok na loď (poškození rozhodne místnost: ochrana, smrt) */
  bite(target: number, dmg: number): void;
  core(dmg: number): void;
}

/** Násobky síly monster ve vlně n (od 1) */
export function waveScale(n: number): { hp: number; dmg: number; speed: number } {
  const k = Math.max(0, n - 1);
  return { hp: 1 + DEF.HP_GROWTH * k, dmg: 1 + DEF.DMG_GROWTH * k, speed: Math.min(DEF.SPEED_MAX, 1 + DEF.SPEED_GROWTH * k) };
}

/**
 * Seznam monster vlny n pro `ships` lodí obránců (3 lodě = základ; víc obránců → víc
 * monster). Vlna 1 medúzy a pár draků, od 3. červi, od 4. víc draků, boss v každé 5.
 */
export function waveList(n: number, ships: number): MobKindName[] {
  const scale = 0.5 + Math.min(Math.max(ships, 1), 6) / 6;
  const total = Math.max(2, Math.round((DEF.BASE + DEF.PER_WAVE * (n - 1)) * scale));
  const out: MobKindName[] = [];
  if (n % DEF.BOSS_EVERY === 0) out.push('boss');
  for (let i = 0; i < total; i++)
    out.push(n >= 3 && i % 5 === 4 ? 'worm' : i % 3 === 2 || (n >= 4 && i % 3 === 1) ? 'dragon' : 'jelly');
  return out;
}

/** Kolik životů má vlna celkem (měřítko obtížnosti v testu a skriptu) */
export const waveHp = (n: number, ships: number): number =>
  waveList(n, ships).reduce((s, k) => s + Math.round(MOB_KINDS[k].hp * waveScale(n).hp), 0);

const dist = (a: P3, b: P3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Monstra jednoho zápasu Obrany: rození, let, útok, snímek pro klienty */
export class Swarm {
  readonly mobs = new Map<number, Mob>();
  private nextId = 1;

  /** core = jádro ostrova; dir = směr (x, z), odkud monstra přilétají */
  constructor(readonly core: P3, private dir: { x: number; z: number }, private rand: () => number) {}

  /** Nové monstrum vlny n na okraji (SPAWN_R, oblouk kolem dir) */
  spawn(kind: MobKindName, n: number, t: BotTerrain): Mob {
    const k: MobKind = MOB_KINDS[kind], s = waveScale(n);
    const base = Math.atan2(this.dir.x, this.dir.z), a = base + (this.rand() * 2 - 1) * DEF.SPAWN_ARC;
    const x = this.core.x + Math.sin(a) * DEF.SPAWN_R, z = this.core.z + Math.cos(a) * DEF.SPAWN_R;
    const y = Math.max(this.core.y + 20 + this.rand() * 40, t.ground(x, z) + DEF.CLEAR);
    let id = this.nextId;
    while (this.mobs.has(id)) id = id % 0xffff + 1;
    this.nextId = id % 0xffff + 1;
    const hp = Math.round(k.hp * s.hp);
    const m: Mob = {
      id, kind, species: SPECIES_NAMES.indexOf(k.species[Math.floor(this.rand() * k.species.length)]),
      pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: a + Math.PI, pitch: 0,
      hp, max: hp, speed: k.speed * s.speed, core: k.core * s.dmg, bite: k.bite * s.dmg,
      target: 0, biteT: 0, orbit: a, dmg: new Map(),
    };
    this.mobs.set(id, m);
    return m;
  }

  /** Krok: cíl (loď v doslechu, jinak jádro), let nad terénem, útok po BITE_MS */
  step(dt: number, ships: readonly MobShip[], t: BotTerrain, acts: MobActs): void {
    let coreDmg = 0;
    for (const m of this.mobs.values()) {
      const k: MobKind = MOB_KINDS[m.kind];
      // cíl: draci a boss se pustí do nejbližší lodi v doslechu; uteče-li daleko, zpět k jádru
      let tgt = m.target ? ships.find((s) => s.id === m.target && s.open) ?? null : null;
      if (tgt && dist(tgt.pos, m.pos) > k.aggro * 2) tgt = null;
      if (!tgt && k.bite > 0) {
        let bd: number = k.aggro;
        for (const s of ships) { const d = dist(s.pos, m.pos); if (s.open && d < bd) { bd = d; tgt = s; } }
      }
      m.target = tgt?.id ?? 0;
      const atCore = dist(m.pos, this.core) <= DEF.CORE_R + 4;
      let goal: P3;
      if (tgt) goal = tgt.pos;
      else {
        // u jádra krouží (útočí), jinak letí k němu
        m.orbit += dt * 0.6;
        const r = DEF.CORE_R * 0.7;
        goal = { x: this.core.x + Math.sin(m.orbit) * r, y: this.core.y + 4, z: this.core.z + Math.cos(m.orbit) * r };
      }
      this.fly(m, goal, t, dt);
      m.biteT += dt * 1000;
      if (m.biteT < DEF.BITE_MS) continue;
      const sec = m.biteT / 1000;
      m.biteT = 0;
      if (tgt && dist(tgt.pos, m.pos) <= k.reach) acts.bite(tgt.id, Math.max(1, Math.round(m.bite * sec)));
      else if (!tgt && (atCore || dist(m.pos, this.core) <= DEF.CORE_R + 4)) coreDmg += m.core * sec;
    }
    if (coreDmg > 0) acts.core(coreDmg);
  }

  private fly(m: Mob, goal: P3, t: BotTerrain, dt: number): void {
    const p = m.pos;
    const dx = goal.x - p.x, dz = goal.z - p.z, hd = Math.hypot(dx, dz);
    let gy = goal.y;
    if (hd > 40) {
      // na cestě nad terénem (výhled dopředu)
      let need = t.ground(p.x, p.z) + DEF.CLEAR;
      for (const L of [15, 40, 70]) if (L < hd) need = Math.max(need, t.ground(p.x + dx / hd * L, p.z + dz / hd * L) + DEF.CLEAR);
      gy = Math.max(gy, need);
    }
    const dy = gy - p.y, d = Math.hypot(dx, dy, dz) || 1;
    const want = Math.min(m.speed, d * 1.5);
    const tx = dx / d * want - m.vel.x, ty = dy / d * want - m.vel.y, tz = dz / d * want - m.vel.z, tl = Math.hypot(tx, ty, tz);
    const acc = DEF.ACCEL * dt, kk = tl > acc ? acc / tl : 1;
    m.vel.x += tx * kk; m.vel.y += ty * kk; m.vel.z += tz * kk;
    p.x += m.vel.x * dt; p.z += m.vel.z * dt;
    p.y = Math.max(p.y + m.vel.y * dt, t.ground(p.x, p.z) + 2);
    const hl = Math.hypot(m.vel.x, m.vel.z);
    if (hl > 0.3) { m.yaw = Math.atan2(m.vel.x, m.vel.z); m.pitch = Math.atan2(m.vel.y, hl); }
  }

  /** Hlavy monster pro snímek (stejný formát jako monstra správce) */
  samples(): MobSample[] {
    return [...this.mobs.values()].map((m) => ({ id: m.id, species: m.species, pos: m.pos, yaw: m.yaw, pitch: m.pitch, roll: 0 }));
  }
}
