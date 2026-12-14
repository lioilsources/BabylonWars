// Screenshoty pro obchody (plán 04 §7): natočí potřebné snímky
// (scripts/capture.ts) a složí je do rámu media/frame.html s titulky
// z media/captions.json. Výstup: run/store/<obchod>/<jazyk>/NN-<id>.png.
//
//   npx tsx scripts/store-shots.ts [--lang cs,en] [--store ios,ipad,play] [--only fighter,drill]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

type Frame = 'pad' | 'bare' | 'gyro';
interface Slide {
  id: string;
  /** záběr a čas snímku (s); víc záběrů = mřížka 2×2 */
  shots: { shot: string; t: number }[];
  hud: 'pad' | 'touch' | 'off';
  frame: Frame;
}

const SLIDES: Slide[] = [
  { id: 'fighter', shots: [{ shot: 'fighter', t: 2.5 }], hud: 'pad', frame: 'pad' },
  { id: 'space', shots: [{ shot: 'space', t: 2.5 }], hud: 'pad', frame: 'pad' },
  { id: 'drill', shots: [{ shot: 'drill', t: 4.5 }], hud: 'pad', frame: 'pad' },
  { id: 'monsters', shots: [{ shot: 'monsters', t: 1 }], hud: 'pad', frame: 'pad' },
  { id: 'dogfight', shots: [{ shot: 'dogfight', t: 2.5 }], hud: 'pad', frame: 'pad' },
  { id: 'biomes', shots: ['verdant', 'glacial', 'volcanic', 'crystal'].map((b) => ({ shot: `biome-${b}`, t: 1.5 })), hud: 'off', frame: 'pad' },
  { id: 'touch', shots: [{ shot: 'fighter', t: 0.5 }], hud: 'touch', frame: 'bare' },
  { id: 'gyro', shots: [{ shot: 'fighter', t: 5 }], hud: 'pad', frame: 'gyro' },
];

const STORES: Record<string, [number, number]> = {
  ios: [2868, 1320],   // iPhone 6,9"
  ipad: [2752, 2064],  // iPad 13"
  play: [2560, 1440],  // Google Play telefon 16:9
};
// snímek hry jako na telefonu (iPhone 6,1" na šířku, 3×)
const CAP_W = 2556, CAP_H = 1179;

const argv = process.argv.slice(2);
const list = (name: string): string[] | null => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1].split(',') : null;
};
const captions = JSON.parse(readFileSync('media/captions.json', 'utf8')) as Record<string, Record<string, string>>;
const langs = list('lang') ?? Object.keys(captions);
const stores = list('store') ?? Object.keys(STORES);
const only = list('only');
const slides = SLIDES.filter((s) => !only || only.includes(s.id));
const template = readFileSync('media/frame.html', 'utf8');

/** hra umí cs a en; ostatní jazyky obchodu dostanou anglické UI */
const gameLang = (l: string): string => (l === 'cs' ? 'cs' : 'en');

function still(shot: string, t: number, hud: string, gl: string): string {
  const dir = join('run', 'capture', `${shot}-${hud}-${gl}-${CAP_W}x${CAP_H}`);
  const file = join(dir, `t${t.toFixed(2)}.png`);
  if (!existsSync(file)) {
    // všechny časy záběru najednou: záběr se projede jen jednou
    const times = [...new Set(SLIDES.flatMap((s) => s.shots.filter((x) => x.shot === shot && s.hud === hud).map((x) => x.t)))];
    execFileSync('npx', ['tsx', 'scripts/capture.ts', shot, '--size', `${CAP_W}x${CAP_H}`, '--dpr', '3', '--hud', hud, '--lang', gl, '--stills', times.join(',')], { stdio: 'inherit' });
  }
  return file;
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  for (const lang of langs) {
    const cap = captions[lang];
    if (!cap) { console.error(`chybí titulky pro ${lang}`); continue; }
    const gl = gameLang(lang);
    const imgs = new Map<Slide, string[]>();
    for (const s of slides) imgs.set(s, s.shots.map((x) => still(x.shot, x.t, s.hud, gl)));
    for (const store of stores) {
      const [W, H] = STORES[store];
      const sw = Math.round(Math.min(0.66 * W, 1.34 * H) * (store === 'ipad' ? 0.97 : 1));
      const sh = Math.round(sw * CAP_H / CAP_W);
      const out = join('run', 'store', store, lang);
      mkdirSync(out, { recursive: true });
      await page.setViewportSize({ width: W, height: H });
      for (const [i, s] of slides.entries()) {
        const tags = imgs.get(s)!.map((f) => `<img src="data:image/png;base64,${readFileSync(f).toString('base64')}">`).join('');
        const html = template
          .replace(':root { --W: 2868px; --H: 1320px; --sw: 1700px; --sh: 782px; }', `:root { --W: ${W}px; --H: ${H}px; --sw: ${sw}px; --sh: ${sh}px; }`)
          .replace('{{CLASS}}', s.frame === 'pad' ? '' : s.frame)
          .replace('{{CAPTION}}', cap[s.id])
          .replace('{{SUB}}', i === 0 ? cap.pad : '')
          .replace('{{GRID}}', s.shots.length > 1 ? 'grid' : '')
          .replace('{{IMAGES}}', tags);
        await page.setContent(html, { waitUntil: 'load' });
        await page.screenshot({ path: join(out, `${String(i + 1).padStart(2, '0')}-${s.id}.png`) });
      }
      console.log(`${store}/${lang}: ${slides.length} PNG`);
    }
  }
} finally {
  await browser.close();
}
