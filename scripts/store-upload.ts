// Nahrání textů a screenshotů do obchodů přes fastlane (deliver / supply).
// Zdroj: media/store-listing.json + run/store/<ios|ipad|play>/<jazyk>/NN-*.png.
// Výstup layoutu pro fastlane: run/fastlane/. Build ani odeslání k review neřeší.
//
//   npx tsx scripts/store-upload.ts ios       # env ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH
//   npx tsx scripts/store-upload.ts android   # env PLAY_JSON_KEY, volitelně PLAY_AAB
//   … --dry                                   # jen připraví run/fastlane/
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

type Listing = { name: string; subtitle: string; promo: string; keywords: string; short: string; description: string };
const listing = JSON.parse(readFileSync('media/store-listing.json', 'utf8')) as Record<string, Listing>;

// Jazyk v repu -> locale App Store Connect / Google Play.
const LOCALES: Record<string, [string, string]> = {
  en: ['en-US', 'en-US'], cs: ['cs', 'cs-CZ'], sk: ['sk', 'sk'], de: ['de-DE', 'de-DE'], fr: ['fr-FR', 'fr-FR'],
  es: ['es-ES', 'es-ES'], it: ['it', 'it-IT'], 'pt-BR': ['pt-BR', 'pt-BR'], pl: ['pl', 'pl-PL'], nl: ['nl-NL', 'nl-NL'],
  tr: ['tr', 'tr-TR'], ja: ['ja', 'ja-JP'], ko: ['ko', 'ko-KR'], 'zh-Hans': ['zh-Hans', 'zh-CN'],
};
const BUNDLE = 'com.ol1n.doggiowars';
/** Android balíček v Google Play (liší se od iOS bundle id, viz docs/release.md) */
const PLAY_PACKAGE = 'com.ol1n.doggiowarsgame';
const URLS = {
  privacy: 'https://lioilsources.github.io/BabylonWars/privacy.html',
  support: 'https://lioilsources.github.io/BabylonWars/support.html',
  marketing: 'https://olin.now/doggiowars',
};
const OUT = join('run', 'fastlane');
const STORE = join('run', 'store');

const [platform] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dry = process.argv.includes('--dry');

function write(file: string, text: string): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text.trim() + '\n');
}

function pngs(store: string, lang: string): string[] {
  const dir = join(STORE, store, lang);
  if (!existsSync(dir)) throw new Error(`chybí screenshoty ${dir} (npm run … store-shots)`);
  return readdirSync(dir).filter((f) => f.endsWith('.png')).sort().map((f) => join(dir, f));
}

/** Verze v ASC = poslední tag v* (CI z něj staví MARKETING_VERSION), jinak APP_VERSION. */
function appVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  return execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*'], { encoding: 'utf8' }).trim().replace(/^v/, '');
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`chybí proměnná ${name}`);
  return v;
}

function ios(): void {
  const md = join(OUT, 'ios', 'metadata');
  const shots = join(OUT, 'ios', 'screenshots');
  rmSync(join(OUT, 'ios'), { recursive: true, force: true });
  write(join(md, 'copyright.txt'), `${new Date().getFullYear()} ol1n`);
  write(join(md, 'primary_category.txt'), 'GAMES');
  // Druhou podkategorii ASC API odmítá (invalid primarySubcategoryTwo).
  write(join(md, 'primary_first_sub_category.txt'), 'GAMES_ACTION');
  // Bez údajů pro App Review deliver padá („No data“ u review detailu nové verze).
  const review: Record<string, string> = {
    first_name: 'Oldrich', last_name: 'Vorechovsky', email_address: 'business@olin.now', demo_required: 'false',
    phone_number: env('ASC_REVIEW_PHONE'), // telefon je povinný; jen v .env, ne v repu
    // Odpovědi na App Review 2.1 (Information Needed, 17. 12. 2026), body 2–7; ASC je chce v Notes.
    notes: [
      'PURPOSE AND AUDIENCE: DoggioWars is an arcade flying shooter for players 13+. You pilot a small flying ship over floating '
        + 'voxel islands, fight fantasy monsters (dragons) and other players\' ships with a cannon, and defend your island. '
        + 'It offers quick, free, account-free action sessions on phone, tablet or with a gamepad.',
      'HOW TO USE: No login, account or sample files are needed. Launch the app and tap Fly solo for single-player '
        + '(works offline). Left stick or drag = fly, right side = aim, fire button = cannon; a gamepad also works. '
        + 'Online play: Play together on the start screen (join or open a public room), or Invite in the menu (QR code or link). Players get '
        + 'generated names (Pilot 42) and can send only six predefined quick messages; there is no free chat and no '
        + 'user-generated content, so no reporting or blocking is needed.',
      'EXTERNAL SERVICES: Only our own multiplayer and leaderboard server on Cloudflare Workers (Durable Objects, D1 '
        + 'database in the EU). It stores an anonymous random player id and scores. No third-party SDKs, no analytics, '
        + 'no ads, no authentication or payment providers, no AI services.',
      'REGIONS: The app works the same in all regions; only the UI language follows the device.',
      'REGULATED OR THIRD-PARTY MATERIAL: None. Art and sounds are our own or licensed under CC BY-SA 4.0; authors are '
        + 'credited in Settings > About and licenses.',
      'IN-APP PURCHASES: None. The app is free, with no purchases and no ads.',
    ].join('\n\n'),
  };
  for (const [k, v] of Object.entries(review)) write(join(md, 'review_information', `${k}.txt`), v);
  for (const [lang, [loc]] of Object.entries(LOCALES)) {
    const l = listing[lang];
    const d = join(md, loc);
    write(join(d, 'name.txt'), l.name);
    write(join(d, 'subtitle.txt'), l.subtitle);
    write(join(d, 'promotional_text.txt'), l.promo);
    write(join(d, 'keywords.txt'), l.keywords);
    write(join(d, 'description.txt'), l.description);
    write(join(d, 'privacy_url.txt'), URLS.privacy);
    write(join(d, 'support_url.txt'), URLS.support);
    write(join(d, 'marketing_url.txt'), URLS.marketing);
    // deliver pozná typ zařízení z rozlišení; pořadí podle názvu souboru.
    mkdirSync(join(shots, loc), { recursive: true });
    for (const store of ['ios', 'ipad']) {
      for (const f of pngs(store, lang)) copyFileSync(f, join(shots, loc, `${store}-${f.split('/').pop()}`));
    }
  }
  if (dry) return;
  // Klíč jde přes JSON s obsahem .p8 (--api_key_path); deliver ho nevypisuje, na rozdíl od
  // hodnot z Deliverfile. JSON se po běhu maže. Prázdný Deliverfile v cwd jen potlačí
  // interaktivní dotaz na setup, který v neinteraktivním režimu spadne.
  const keyJson = resolve(OUT, 'asc-key.json');
  writeFileSync(keyJson, JSON.stringify({
    key_id: env('ASC_KEY_ID'), issuer_id: env('ASC_ISSUER_ID'), key: readFileSync(env('ASC_KEY_PATH'), 'utf8'),
  }), { mode: 0o600 });
  const cwd = join(OUT, 'ios');
  writeFileSync(join(cwd, 'Deliverfile'), '# parametry jdou z příkazové řádky (scripts/store-upload.ts)\n');
  try {
    execFileSync('fastlane', ['deliver', '--api_key_path', keyJson, '--app_identifier', BUNDLE, '--app_version', appVersion(),
      '--metadata_path', resolve(md), '--screenshots_path', resolve(shots), '--skip_binary_upload', 'true',
      '--overwrite_screenshots', 'true', '--submit_for_review', 'false', '--automatic_release', 'false',
      '--run_precheck_before_submit', 'false', '--force', 'true'], { stdio: 'inherit', cwd });
  } finally {
    rmSync(keyJson, { force: true });
  }
}

/** Play: ikona 512 z PWA ikon a feature grafika 1024×500 ze záběru biomu (bez HUDu). */
async function playGraphics(): Promise<void> {
  const icon = join('public', 'icons', 'icon-512.png');
  copyFileSync(icon, join(STORE, 'play-icon.png'));
  const clip = join('run', 'video', 'raw', 'biome-verdant-off-en.mp4');
  if (!existsSync(clip)) throw new Error(`chybí ${clip} (npx tsx scripts/videos.ts)`);
  const bg = join(OUT, 'feature-bg.jpg');
  mkdirSync(OUT, { recursive: true });
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '1.5', '-i', clip,
    '-vf', 'scale=1024:500:force_original_aspect_ratio=increase,crop=1024:500', '-frames:v', '1', bg]);
  const uri = (f: string, mime: string): string => `data:${mime};base64,${readFileSync(f).toString('base64')}`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1024, height: 500 } });
  await page.setContent(`<body style="margin:0;width:1024px;height:500px;display:flex;align-items:center;gap:36px;
    padding-left:72px;box-sizing:border-box;background:url(${uri(bg, 'image/jpeg')}) center/cover;
    font:800 104px -apple-system,Helvetica,sans-serif;color:#fff;text-shadow:0 4px 18px #000a">
    <img src="${uri(icon, 'image/png')}" style="width:180px;height:180px;image-rendering:pixelated;border-radius:36px;
    box-shadow:0 6px 24px #0008">DoggioWars</body>`, { waitUntil: 'load' });
  await page.screenshot({ path: join(STORE, 'play-feature.png') });
  await browser.close();
}

async function android(): Promise<void> {
  await playGraphics();
  const md = join(OUT, 'android', 'metadata');
  rmSync(join(OUT, 'android'), { recursive: true, force: true });
  for (const [lang, [, loc]] of Object.entries(LOCALES)) {
    const l = listing[lang];
    const d = join(md, loc);
    write(join(d, 'title.txt'), l.name);
    write(join(d, 'short_description.txt'), l.short);
    write(join(d, 'full_description.txt'), l.description);
    pngs('play', lang).forEach((f, i) => {
      mkdirSync(join(d, 'images', 'phoneScreenshots'), { recursive: true });
      copyFileSync(f, join(d, 'images', 'phoneScreenshots', `${i + 1}.png`));
    });
    for (const [src, dst] of [['play-icon.png', 'icon.png'], ['play-feature.png', 'featureGraphic.png']]) {
      const f = join(STORE, src);
      if (existsSync(f)) copyFileSync(f, join(d, 'images', dst));
    }
    if (process.env.PLAY_VIDEO_URL) write(join(d, 'video.txt'), process.env.PLAY_VIDEO_URL);
  }
  if (dry) return;
  // supply bez existujícího vydání padá („Could not find release for version code“):
  // s PLAY_AAB nahraje build jako koncept vydání (PLAY_TRACK, výchozí internal: produkce u nové appky hlásí „Precondition check failed“) (nic se nezveřejní).
  const aab = process.env.PLAY_AAB;
  execFileSync('fastlane', ['supply', '--json_key', env('PLAY_JSON_KEY'), '--package_name', PLAY_PACKAGE,
    '--metadata_path', md, '--skip_upload_apk', 'true', '--skip_upload_changelogs', 'true',
    '--track', process.env.PLAY_TRACK ?? 'internal',
    ...(aab ? ['--aab', aab, '--release_status', 'draft'] : ['--skip_upload_aab', 'true'])],
  { stdio: 'inherit' });
}

if (platform === 'ios') ios();
else if (platform === 'android') await android();
else throw new Error('použití: store-upload.ts ios|android [--dry]');
