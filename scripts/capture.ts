// Natáčení záběrů (plán 04): spustí Vite a Chrome, hru v režimu ?capture
// krokuje snímek po snímku a ukládá PNG do run/capture/<záběr>-<hud>-<lang>/.
//
//   npx tsx scripts/capture.ts <záběr> [--size 2868x1320] [--dpr 3] [--hud pad|touch|off]
//        [--lang cs|en] [--stills 0.5,2,3.2] [--every 1] [--video out.mp4] [--headed]
//
// Bez --stills ukládá každý snímek (--every N = každý N-tý); s --video je
// posílá rovnou do ffmpeg (H.264, 60 fps) bez PNG na disku.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const argv = process.argv.slice(2);
const opt = (name: string, def: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const shot = argv[0];
if (!shot || shot.startsWith('--')) { console.error('použití: capture.ts <záběr> [--size WxH] [--dpr N] [--hud pad|touch|off] [--lang cs|en] [--stills s,s] [--every N]'); process.exit(1); }
const [W, H] = opt('size', '2868x1320').split('x').map(Number);
const dpr = Number(opt('dpr', '3'));
const hud = opt('hud', 'pad');
const lang = opt('lang', 'en');
const every = Math.max(1, Number(opt('every', '1')));
const stills = argv.includes('--stills') ? opt('stills', '').split(',').map(Number).filter(Number.isFinite) : null;
const video = argv.includes('--video') ? opt('video', '') : null;
const outDir = join('run', 'capture', `${shot}-${hud}-${lang}-${W}x${H}`);

if (!video) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
}
const ff = video ? spawn('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', '60', '-i', '-',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', video], { stdio: ['pipe', 'inherit', 'inherit'] }) : null;
const ffDone = ff ? new Promise<void>((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg ${c}`))))) : null;

const server = await createServer({ server: { port: 5198, strictPort: false, host: '127.0.0.1' }, logLevel: 'warn' });
await server.listen();
const base = server.resolvedUrls?.local[0] ?? 'http://127.0.0.1:5198/';

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !argv.includes('--headed'),
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const touch = hud === 'touch';
  const ctx = await browser.newContext({
    viewport: { width: Math.round(W / dpr), height: Math.round(H / dpr) },
    deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch,
  });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
  page.on('pageerror', (e) => console.error('[page]', e.message));
  await page.goto(`${base}?capture&shot=${encodeURIComponent(shot)}&hud=${hud}&lang=${lang}`);
  await page.waitForFunction(() => '__cap' in window, null, { timeout: 60_000 });
  const frames = await page.evaluate(() => (window as unknown as { __cap: { frames: number } }).__cap.frames);
  await page.evaluate(() => (window as unknown as { __cap: { settle(): Promise<void> } }).__cap.settle());

  const want = stills ? new Set(stills.map((s) => Math.round(s * 60))) : null;
  let n = 0, saved = 0;
  const t0 = Date.now();
  for (;;) {
    const rec = await page.evaluate(() => (window as unknown as { __cap: { step(): Promise<boolean> } }).__cap.step());
    if (!rec) continue;
    const keep = want ? want.has(n) : n % every === 0;
    if (ff) {
      const buf = await page.screenshot({ type: 'jpeg', quality: 95 });
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
      saved++;
    } else if (keep) {
      const name = want ? `t${(n / 60).toFixed(2)}.png` : `f${String(saved).padStart(5, '0')}.png`;
      await page.screenshot({ path: join(outDir, name) });
      saved++;
    }
    n++;
    if (n >= frames) break;
    if (n % 60 === 0) process.stdout.write(`\r${shot}: ${n}/${frames} snímků · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  if (ff) { ff.stdin.end(); await ffDone; console.log(`\n${shot}: ${saved} snímků → ${video}`); }
  else console.log(`\n${shot}: ${saved} PNG → ${outDir}`);
} finally {
  await browser.close();
  await server.close();
}
