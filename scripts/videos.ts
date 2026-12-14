// Videa (plán 04 §7): natočí záběry (scripts/capture.ts --video) a složí
//  - app preview pro App Store (1920×886, 30 fps, bez rámu, ≤ 30 s),
//  - trailer na YouTube (1920×1080, telefon v ovladači, titulky),
//  - krátká videa na TikTok / Shorts (1080×1920, telefon v ovladači, titulky).
// Hudba ze hry. Výstup run/video/out/<jazyk>/.
//
//   npx tsx scripts/videos.ts [--lang en,cs] [--only preview,trailer,shorts]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';

const CAP_W = 1920, CAP_H = 886;
const RAW = join('run', 'video', 'raw');
const TMP = join('run', 'video', 'tmp');
const OUT = join('run', 'video', 'out');
const MUSIC = 'public/assets/sounds/dw_music_sky.m4a';
const BIOMES = ['verdant', 'glacial', 'volcanic', 'atoll', 'mycelial', 'barren', 'jungle', 'desert', 'crystal', 'ashen', 'savanna', 'swamp'];

interface Seg { shot: string; from: number; to: number; cap?: string }

const argv = process.argv.slice(2);
const list = (name: string): string[] | null => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1].split(',') : null;
};
const langs = list('lang') ?? ['en', 'cs'];
const only = list('only') ?? ['preview', 'trailer', 'shorts'];
const captions = JSON.parse(readFileSync('media/captions.json', 'utf8')) as Record<string, Record<string, string>>;
const template = readFileSync('media/frame.html', 'utf8');
for (const d of [RAW, TMP, OUT]) mkdirSync(d, { recursive: true });

const ff = (args: string[]): void => { execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args], { stdio: 'inherit' }); };

/** surový záběr (60 fps, HUD ovladače; biomy bez HUDu) */
function raw(shot: string, lang: string): string {
  const hud = shot.startsWith('biome-') ? 'off' : 'pad';
  const gl = lang === 'cs' ? 'cs' : 'en';
  const file = join(RAW, `${shot}-${hud}-${gl}.mp4`);
  if (!existsSync(file)) {
    execFileSync('npx', ['tsx', 'scripts/capture.ts', shot, '--size', `${CAP_W}x${CAP_H}`, '--dpr', '2', '--hud', hud, '--lang', gl, '--video', file], { stdio: 'inherit' });
  }
  return file;
}

/** výřez záběru jako samostatný klip (přesný střih, 60 fps) */
function cut(seg: Seg, lang: string, name: string): string {
  const file = join(TMP, `${name}.mp4`);
  ff(['-ss', String(seg.from), '-to', String(seg.to), '-i', raw(seg.shot, lang), '-an', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', '60', file]);
  return file;
}

/** stroboskop: rychlé střihy přes biomy v rytmu hudby */
function strobe(lang: string, beat: number): string {
  const parts = BIOMES.map((b, i) => cut({ shot: `biome-${b}`, from: 0.6, to: 0.6 + beat }, lang, `strobe-${lang}-${i}`));
  return concat(parts, join(TMP, `strobe-${lang}.mp4`));
}

function concat(parts: string[], file: string): string {
  const listFile = `${file}.txt`;
  writeFileSync(listFile, parts.map((p) => `file '${join(process.cwd(), p)}'`).join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', file]);
  return file;
}

const dur = (f: string): number => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

/** rám (pozadí s titulkem) a maska displeje; vrátí polohu displeje */
async function frameLayer(page: Page, W: number, H: number, caption: string, sub: string, name: string): Promise<{ bg: string; mask: string; x: number; y: number; w: number; h: number }> {
  const tall = H > W;
  const sw = Math.round(tall ? W * 0.7 : Math.min(0.66 * W, 1.34 * H));
  const sh = Math.round(sw * CAP_H / CAP_W);
  const html = template
    .replace(':root { --W: 2868px; --H: 1320px; --sw: 1700px; --sh: 782px; }', `:root { --W: ${W}px; --H: ${H}px; --sw: ${sw}px; --sh: ${sh}px; }`)
    .replace('{{CLASS}}', tall ? 'tall' : '')
    .replace('{{CAPTION}}', caption).replace('{{SUB}}', sub).replace('{{GRID}}', '').replace('{{IMAGES}}', '');
  await page.setViewportSize({ width: W, height: H });
  await page.setContent(html, { waitUntil: 'load' });
  const bg = join(TMP, `${name}-bg.png`), mask = join(TMP, `${name}-mask.png`);
  await page.screenshot({ path: bg });
  const r = await page.evaluate(() => { const b = document.querySelector('.screen')!.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  await page.setViewportSize({ width: Math.round(r.w), height: Math.round(r.h) });
  await page.setContent(`<body style="margin:0;background:#000"><div style="width:100vw;height:100vh;background:#fff;border-radius:${Math.round(sh * 0.075)}px"></div></body>`);
  await page.screenshot({ path: mask });
  return { bg, mask, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
}

/** klip vsazený do rámu */
function framed(clip: string, f: { bg: string; mask: string; x: number; y: number; w: number; h: number }, file: string): string {
  // pozadí a maska jsou nekonečná smyčka: alphamerge musí skončit s klipem (jinak opakuje poslední snímek),
  // -t navíc ořízne výstup na délku klipu jako pojistka

  ff(['-i', clip, '-loop', '1', '-i', f.bg, '-loop', '1', '-i', f.mask, '-filter_complex',
    `[0]scale=${f.w}:${f.h}[g];[2]format=gray,scale=${f.w}:${f.h}[m];[g][m]alphamerge=shortest=1[ga];[1][ga]overlay=${f.x}:${f.y}:shortest=1,format=yuv420p`,
    '-t', String(dur(clip)), '-r', '60', '-c:v', 'libx264', '-crf', '17', file]);
  return file;
}

/** hudba pod video, na konci dozní */
function withMusic(video: string, file: string, fps?: number): string {
  const d = dur(video);
  ff(['-i', video, '-i', MUSIC, '-filter_complex', `[1]atrim=0:${d},afade=t=in:d=0.5,afade=t=out:st=${Math.max(0, d - 1.5)}:d=1.5[a]`,
    '-map', '0:v', '-map', '[a]', ...(fps ? ['-r', String(fps)] : []), '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', file]);
  return file;
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  for (const lang of langs) {
    const cap = captions[lang];
    const out = join(OUT, lang);
    mkdirSync(out, { recursive: true });

    if (only.includes('preview')) {
      // App Store: jen záběry z aplikace, bez rámu a titulků, 15–30 s
      const segs: Seg[] = [
        { shot: 'fighter', from: 0, to: 5 }, { shot: 'space', from: 0.5, to: 6 }, { shot: 'drill', from: 1, to: 6 },
        { shot: 'monsters', from: 0, to: 5 }, { shot: 'dogfight', from: 0, to: 5 },
      ];
      const parts = segs.map((s, i) => cut(s, lang, `pv-${lang}-${i}`));
      withMusic(concat(parts, join(TMP, `preview-${lang}.mp4`)), join(out, 'app-preview-1920x886.mp4'), 30);
      console.log(`${lang}: app preview`);
    }

    // trailer a shorts: telefon v ovladači s titulkem nad ním
    const story: Seg[] = [
      { shot: 'fighter', from: 0, to: 6, cap: 'fighter' },
      { shot: 'space', from: 0, to: 7, cap: 'space' },
      { shot: 'drill', from: 0.5, to: 6.5, cap: 'drill' },
      { shot: 'strobe', from: 0, to: 0, cap: 'biomes' },
      { shot: 'monsters', from: 0, to: 6, cap: 'monsters' },
      { shot: 'dogfight', from: 0, to: 6, cap: 'dogfight' },
    ];
    const clipOf = (s: Seg, i: number, tag: string): string => (s.shot === 'strobe' ? strobe(lang, 0.5) : cut(s, lang, `${tag}-${lang}-${i}`));

    if (only.includes('trailer')) {
      const parts: string[] = [];
      for (const [i, s] of story.entries()) {
        const f = await frameLayer(page, 1920, 1080, cap[s.cap!], i === 0 ? cap.pad : '', `tr-${lang}-${i}`);
        parts.push(framed(clipOf(s, i, 'tr'), f, join(TMP, `tr-${lang}-${i}-f.mp4`)));
      }
      withMusic(concat(parts, join(TMP, `trailer-${lang}.mp4`)), join(out, 'trailer-1920x1080.mp4'));
      console.log(`${lang}: trailer`);
    }

    if (only.includes('shorts')) {
      for (const [i, s] of story.entries()) {
        const f = await frameLayer(page, 1080, 1920, cap[s.cap!], cap.pad, `sh-${lang}-${i}`);
        const v = framed(clipOf(s, i, 'sh'), f, join(TMP, `sh-${lang}-${i}-f.mp4`));
        withMusic(v, join(out, `short-${s.cap}-1080x1920.mp4`));
      }
      console.log(`${lang}: shorts`);
    }
  }
} finally {
  await browser.close();
}
