// Headless Obléhání bot proti botům (akceptace M6 plánu 01): RoomCore s falešnými
// hodinami, bez hráčů; boti doplní oba týmy (BOTS.TEAM na tým) a místnost
// tiká po BOTS.TICK_MS. Vypíše, v kolika kolech a zápasech útočníci vlajku
// donesli. `npx tsx scripts/bot-siege.ts [zápasů] [první seed] [ctf]` (ctf = CTF pro srovnání).
// Měří mozek botů stejně jako pravidla: výsledek je jen tak dobrý jako boti.
import { pathToFileURL } from 'node:url';
import { Rng } from '../src/gen/features';
import type { FlagEvent, ServerMsg } from '../src/net/protocol';
import { BOTS } from '../src/net/room-bots';
import { RoomCore } from '../src/net/room-core';

export interface SiegeRun {
  seed: number;
  /** donesení v kole 1 a 2 (útočníci = tým 2, pak tým 1) a čas od začátku útoku (ms, −1 = ne) */
  caps: [number, number]; capMs: [number, number];
  /** sebrání vlajky, průrazy pevnosti, sestřely, plátů postaveno (log) */
  takes: number; breaches: number; kills: number; edits: number;
  ms: number;
}

export function playSiege(seed: number): SiegeRun { return playMatch(seed, 'siege'); }

/** Jeden zápas jen s boty (Obléhání, nebo CTF pro srovnání: caps = body týmů 1 a 2) */
export function playMatch(seed: number, mode: 'siege' | 'ctf'): SiegeRun {
  const clock = { t: 1_000_000 };
  const rng = new Rng(seed * 7919 + 1);
  let done = false;
  const run: SiegeRun = { seed, caps: [0, 0], capMs: [-1, -1], takes: 0, breaches: 0, kills: 0, edits: 0, ms: 0 };
  let round = 0, play = 0;
  const core = new RoomCore({
    send: () => {}, close: () => {},
    spectate: (m: ServerMsg) => {
      if (m.t === 'end') { done = true; run.kills = m.players.reduce((n, p) => n + p.kills, 0); return; }
      if (m.t !== 'fight') return;
      // událost patří ke kolu před touto zprávou (donesení už přepnulo na další kolo)
      const ev: FlagEvent | undefined = m.ev;
      if (ev?.k === 'take') run.takes++;
      if (ev?.k === 'breach') run.breaches++;
      if (ev?.k === 'cap') {
        const i = mode === 'ctf' ? 2 - (ev.f ?? 1) : round;   // CTF: f = čí vlajka, bod má soupeř
        run.caps[i]++; run.capMs[i] = clock.t - play;
      }
      if (m.fight?.game) { round = m.fight.game.round; play = m.fight.game.play; }
    },
  }, () => clock.t, { load: () => ({ seed, epoch: 1, log: [] }), reset: () => {}, append: () => {} }, () => rng.next());
  const t0 = performance.now();
  core.startFight(mode, true);
  for (let i = 0; i < 20_000 && !done; i++) { clock.t += BOTS.TICK_MS; core.tick(); }
  run.edits = core.edits;
  run.ms = performance.now() - t0;
  return run;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const n = Number(process.argv[2] ?? 10), first = Number(process.argv[3] ?? 1);
  if (process.argv[4] === 'ctf') {
    for (let i = 0; i < n; i++) { const r = playMatch(first + i, 'ctf'); console.log(`CTF seed ${r.seed}: body ${r.caps.join(':')} · sebrání ${r.takes} · průrazy ${r.breaches} · sestřely ${r.kills}`); }
    process.exit(0);
  }
  let rounds = 0, matches = 0;
  for (let i = 0; i < n; i++) {
    const r = playSiege(first + i);
    const c = r.caps[0] + r.caps[1];
    rounds += c; if (c) matches++;
    console.log(`seed ${r.seed}: donesení ${r.caps.join('/')} (${r.capMs.map((t) => (t < 0 ? '–' : `${(t / 1000).toFixed(0)} s`)).join(', ')}) · sebrání ${r.takes} · průrazy ${r.breaches} · sestřely ${r.kills} · úpravy ${r.edits} · ${(r.ms / 1000).toFixed(1)} s CPU`);
  }
  console.log(`útočníci donesli vlajku v ${rounds} z ${2 * n} kol, aspoň jednou v ${matches} z ${n} zápasů`);
}
