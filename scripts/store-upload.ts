// Nahrání textů a screenshotů do obchodů přes fastlane (deliver / supply).
// Zdroj: media/store-listing.json + run/store/<ios|ipad|play>/<jazyk>/NN-*.png.
// Výstup layoutu pro fastlane: run/fastlane/. Build ani odeslání k review neřeší.
//
//   npx tsx scripts/store-upload.ts ios       # env ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH
//   npx tsx scripts/store-upload.ts android   # env PLAY_JSON_KEY
//   … --dry                                   # jen připraví run/fastlane/
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Listing = { name: string; subtitle: string; promo: string; keywords: string; short: string; description: string };
const listing = JSON.parse(readFileSync('media/store-listing.json', 'utf8')) as Record<string, Listing>;

// Jazyk v repu -> locale App Store Connect / Google Play.
const LOCALES: Record<string, [string, string]> = {
  en: ['en-US', 'en-US'], cs: ['cs', 'cs-CZ'], sk: ['sk', 'sk'], de: ['de-DE', 'de-DE'], fr: ['fr-FR', 'fr-FR'],
  es: ['es-ES', 'es-ES'], it: ['it', 'it-IT'], 'pt-BR': ['pt-BR', 'pt-BR'], pl: ['pl', 'pl-PL'], nl: ['nl-NL', 'nl-NL'],
  tr: ['tr', 'tr-TR'], ja: ['ja', 'ja-JP'], ko: ['ko', 'ko-KR'], 'zh-Hans': ['zh-Hans', 'zh-CN'],
};
const BUNDLE = 'com.ol1n.doggiowars';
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
  write(join(md, 'primary_first_sub_category.txt'), 'GAMES_ACTION');
  write(join(md, 'primary_second_sub_category.txt'), 'GAMES_ARCADE');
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
  const keyJson = join(OUT, 'asc-key.json');
  writeFileSync(keyJson, JSON.stringify({ key_id: env('ASC_KEY_ID'), issuer_id: env('ASC_ISSUER_ID'), key_filepath: env('ASC_KEY_PATH') }));
  try {
    execFileSync('fastlane', ['deliver', '--api_key_path', keyJson, '--app_identifier', BUNDLE, '--app_version', '1.0',
      '--metadata_path', md, '--screenshots_path', shots, '--skip_binary_upload', 'true', '--overwrite_screenshots', 'true',
      '--submit_for_review', 'false', '--automatic_release', 'false', '--run_precheck_before_submit', 'false',
      '--force', 'true'], { stdio: 'inherit' });
  } finally {
    rmSync(keyJson, { force: true });
  }
}

function android(): void {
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
  execFileSync('fastlane', ['supply', '--json_key', env('PLAY_JSON_KEY'), '--package_name', BUNDLE,
    '--metadata_path', md, '--skip_upload_apk', 'true', '--skip_upload_aab', 'true', '--skip_upload_changelogs', 'true'],
  { stdio: 'inherit' });
}

if (platform === 'ios') ios();
else if (platform === 'android') android();
else throw new Error('použití: store-upload.ts ios|android [--dry]');
