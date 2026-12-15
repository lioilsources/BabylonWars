// Headless Obrana ostrova (M7 plánu 01, část 2): RoomCore s falešnými hodinami,
// bez hráčů; boti obránci (BOTS.TEAM lodí) brání jádro proti vlnám monster,
// dokud jádro nepadne (nebo do `maxWaves` odražených vln). Vypíše odražené
// vlny, sílu vln (monstra, životy), trup jádra a sestřely.
// `npx tsx scripts/bot-defense.ts [zápasů] [první seed] [max vln]`
// Měří mozek botů stejně jako pravidla: výsledek je jen tak dobrý jako boti.
import { pathToFileURL } from 'node:url';
import { Rng } from '../src/gen/features';
import type { ServerMsg } from '../src/net/protocol';
import { BOTS } from '../src/net/room-bots';
import { RoomCore } from '../src/net/room-core';
import { DEF, waveHp, waveList } from '../src/net/room-mobs';

export interface WaveRow { wave: number; mobs: number; hp: number; ms: number; coreLost: number; deaths: number }

export interface DefenseRun {
  seed: number;
  /** odražené vlny; vlna, ve které jádro padlo (0 = nepadlo) */
  cleared: number; fell: number;
  kills: number; deaths: number; core: number;
  waves: WaveRow[];
  ms: number;
}

export function playDefense(seed: number, maxWaves = 100): DefenseRun {
  const clock = { t: 1_000_000 };
  const rng = new Rng(seed * 7919 + 3);
  let done = false;
  const run: DefenseRun = { seed, cleared: 0, fell: 0, kills: 0, deaths: 0, core: DEF.CORE_HP as number, waves: [], ms: 0 };
  let cur: WaveRow | null = null, waveAt = 0, coreAt: number = DEF.CORE_HP, deathsAt = 0;
  const deaths = (m: Extract<ServerMsg, { t: 'fight' }>): number => m.fight?.players.reduce((n, p) => n + p.deaths, 0) ?? 0;
  const core = new RoomCore({
    send: () => {}, close: () => {},
    spectate: (m: ServerMsg) => {
      if (m.t === 'end') {
        done = true;
        run.kills = m.players.reduce((n, p) => n + p.kills, 0);
        run.deaths = m.players.reduce((n, p) => n + p.deaths, 0);
        run.core = m.def?.hp ?? 0;
        if (cur && run.core <= 0) run.fell = cur.wave;
        return;
      }
      if (m.t !== 'fight' || !m.fight?.def) return;
      run.kills = m.fight.players.reduce((n, p) => n + p.kills, 0);
      run.deaths = deaths(m);
      run.core = m.fight.def.hp;
      const d = m.fight.def, ev = m.ev?.k;
      if (ev === 'wave') {
        const ships = m.fight.players.length;
        cur = { wave: d.wave, mobs: waveList(d.wave, ships).length, hp: waveHp(d.wave, ships), ms: 0, coreLost: 0, deaths: 0 };
        waveAt = clock.t; coreAt = d.hp; deathsAt = deaths(m);
      } else if (ev === 'cleared' && cur) {
        cur.ms = clock.t - waveAt; cur.coreLost = coreAt - d.hp; cur.deaths = deaths(m) - deathsAt;
        run.waves.push(cur);
        run.cleared = d.wave;
        cur = null;
        if (run.cleared >= maxWaves) done = true;
      }
    },
  }, () => clock.t, { load: () => ({ seed, epoch: 1, log: [] }), reset: () => {}, append: () => {} }, () => rng.next());
  const t0 = performance.now();
  core.startFight('defense', true);
  const limit = (DEF.MAX_MS + 10_000) / BOTS.TICK_MS;
  for (let i = 0; i < limit && !done; i++) { clock.t += BOTS.TICK_MS; core.tick(); }
  run.ms = performance.now() - t0;
  return run;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const n = Number(process.argv[2] ?? 5), first = Number(process.argv[3] ?? 1), max = Number(process.argv[4] ?? 100);
  const all: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = playDefense(first + i, max);
    all.push(r.cleared);
    console.log(`seed ${r.seed}: odraženo ${r.cleared} vln${r.fell ? `, jádro padlo ve vlně ${r.fell}` : ''} · sestřely ${r.kills} · smrti obránců ${r.deaths} · ${(r.ms / 1000).toFixed(1)} s CPU`);
    for (const w of r.waves)
      console.log(`  vlna ${w.wave}: ${w.mobs} monster, ${w.hp} životů · ${(w.ms / 1000).toFixed(0)} s · jádro −${Math.round(w.coreLost)} · smrti ${w.deaths}`);
  }
  console.log(`odražené vlny: ${all.join(', ')} (medián ${[...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]})`);
}
