// Odkazy mezi webem, aplikacemi a obchody (plán 01, M8).
// Odkaz do místnosti sdílíme vždy jako webovou adresu (?room=KÓD), ta funguje
// všude. Nainstalovaná aplikace se otevře vlastním schématem
// doggiowars://room/KÓD (tlačítko „Otevřít v aplikaci“ na webu v mobilu);
// Universal Links / App Links by potřebovaly /.well-known na kořeni domény,
// což GitHub Pages projektu neumí (docs/release.md).
import { parseRoomCode } from '../net/protocol';

export const APP_ID = 'com.ol1n.doggiowars';
/** Android balíček v Google Play: původní com.ol1n.doggiowars zůstal v Play zamčený na uzavřený test */
export const PLAY_PACKAGE = 'com.ol1n.doggiowarsgame';
export const APP_SCHEME = 'doggiowars';
/** Veřejná webová verze; sem vedou sdílené odkazy i z aplikace */
export const PUBLIC_URL = 'https://lioilsources.github.io/BabylonWars/';
/** Apple ID aplikace (App Store Connect → App Information, číslo); '' = ještě není v obchodě */
export const APP_STORE_ID = '6845300426';
/** Aplikace jsou v obchodech: web v mobilu nabídne „Otevřít v aplikaci“ */
export const APPS_LIVE = false;
const MARKETING_URL = 'https://olin.now/doggiowars';

export type Platform = 'ios' | 'android' | 'web';

/** Stránka hry v obchodě dané platformy; bez známého Apple ID marketingová stránka */
export function storeUrl(p: Platform): string {
  if (p === 'android') return `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`;
  if (p === 'ios' && APP_STORE_ID) return `https://apps.apple.com/app/id${APP_STORE_ID}`;
  return MARKETING_URL;
}

/**
 * Kód místnosti z odkazu, kterým se aplikace otevřela:
 * doggiowars://room/KÓD, doggiowars://?room=KÓD i https://…?room=KÓD.
 */
export function roomFromUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = new RegExp(`^${APP_SCHEME}://room/([^/?#]+)`, 'i').exec(raw);
  if (m) return parseRoomCode(m[1]);
  const q = /[?&]room=([^&#]+)/.exec(raw);
  return q ? parseRoomCode(decodeURIComponent(q[1])) : null;
}

/** Mobilní web: iOS (i iPad, který se hlásí jako Mac s dotykem), Android, jinak web */
export function mobilePlatform(ua: string, touchPoints: number): Platform {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 'ios';
  return 'web';
}

/**
 * Adresa, která z mobilního prohlížeče otevře nainstalovanou hru v místnosti.
 * Android: intent:// (bez aplikace Chrome otevře její stránku v Google Play);
 * iOS: vlastní schéma (bez aplikace Safari jen ohlásí neplatnou adresu).
 */
export function openInAppUrl(code: string, p: Platform): string | null {
  if (p === 'android') return `intent://room/${code}#Intent;scheme=${APP_SCHEME};package=${PLAY_PACKAGE};end`;
  if (p === 'ios') return `${APP_SCHEME}://room/${code}`;
  return null;
}

/** Kdo má starší protokol: klient (aktualizovat), nebo server (ještě se nasazuje) */
export function versionVerdict(serverProto: number | null, clientProto: number): 'client-old' | 'server-old' {
  return serverProto !== null && serverProto < clientProto ? 'server-old' : 'client-old';
}
