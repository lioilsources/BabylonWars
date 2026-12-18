// Odkazy do aplikace, obchody a kontrola verze (plán 01, M8)
import { describe, expect, it } from 'vitest';
import { mobilePlatform, openInAppUrl, roomFromUrl, storeUrl, versionVerdict } from '../src/game/app-links';

describe('odkazy do aplikace', () => {
  it('kód místnosti z vlastního schématu i z webové adresy', () => {
    expect(roomFromUrl('doggiowars://room/abcde')).toBe('ABCDE');
    expect(roomFromUrl('doggiowars://room/ABCDE/')).toBe('ABCDE');
    expect(roomFromUrl('doggiowars://?room=K7M2Q')).toBe('K7M2Q');
    expect(roomFromUrl('https://lioilsources.github.io/BabylonWars/?seed=4&room=K7M2Q')).toBe('K7M2Q');
    expect(roomFromUrl('doggiowars://room/O0I1L')).toBeNull();
    expect(roomFromUrl('doggiowars://daily')).toBeNull();
    expect(roomFromUrl(undefined)).toBeNull();
  });

  it('platforma mobilního prohlížeče a adresa pro otevření aplikace', () => {
    expect(mobilePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe('android');
    expect(mobilePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe('ios');
    expect(mobilePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(mobilePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('web');
    expect(openInAppUrl('K7M2Q', 'android')).toBe('intent://room/K7M2Q#Intent;scheme=doggiowars;package=com.ol1n.doggiowarsgame;end');
    expect(openInAppUrl('K7M2Q', 'ios')).toBe('doggiowars://room/K7M2Q');
    expect(openInAppUrl('K7M2Q', 'web')).toBeNull();
  });

  it('obchod podle platformy a kdo je starší', () => {
    expect(storeUrl('android')).toBe('https://play.google.com/store/apps/details?id=com.ol1n.doggiowarsgame');
    expect(storeUrl('ios')).toMatch(/^https:\/\//);
    expect(versionVerdict(16, 15)).toBe('client-old');
    expect(versionVerdict(null, 15)).toBe('client-old');
    expect(versionVerdict(14, 15)).toBe('server-old');
  });
});
