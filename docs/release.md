# Vydání do App Store a Google Play (F7)

Obálka je [Capacitor 8](https://capacitorjs.com): web build (`dist/`, base `./`) se
zkopíruje do `ios/App/App/public` a `android/app/src/main/assets/public`
(oba gitignore). Nativní projekty `ios/` a `android/` jsou v repu.

| | |
|---|---|
| Název | DoggioWars |
| iOS bundle id | `com.ol1n.doggiowars` |
| Android applicationId (Play) | `com.ol1n.doggiowarsgame`: balíček `com.ol1n.doggiowars` vznikl v osobním Play účtu a i po převodu do Ol1n zůstal zamčený na uzavřený test (12 testerů, 14 dní) |
| Cena | zdarma, bez nákupů a reklam |
| Kategorie | Hry → Akční |
| Privacy URL | https://lioilsources.github.io/BabylonWars/privacy.html |
| Support URL | https://lioilsources.github.io/BabylonWars/support.html |
| Marketing URL | https://olin.now/doggiowars |

## Lokálně

```sh
npm run cap:sync        # build + cap sync (obě platformy)
npx cap open ios        # Xcode (Debug = automatický podpis)
npx cap open android    # Android Studio
npm run icons           # ikony a splash (PWA, iOS, Android) z pixel-art 16×16
```

## CI

- `ci.yml`: gate + Android debug build na každé větvi a PR.
- `release-ios.yml`, `release-android.yml`: na tag `v*` (nebo ručně). Verze = tag
  (`v1.2.3` → 1.2.3), build number = číslo běhu. Kostra je z Distribution golden;
  místo Flutteru `npm run build && npx cap sync`.
  - iOS: archiv s ručním podpisem (Release, `CI_PROFILE_NAME` → UUID profilu),
    export `ios/App/ExportOptions.plist`, upload do TestFlight, IPA do GitHub Release.
  - Android: `bundleRelease` + `assembleRelease`, podpis z `key.properties`
    (CI ho skládá ze secrets), AAB+APK do GitHub Release, APK do Firebase (skupina `alfa`).
    AAB se do Google Play nahrává ručně, z firemního účtu rovnou do produkce.

## Ruční kroky v účtech (jednou)

1. **Apple Developer → Identifiers:** App ID `com.ol1n.doggiowars` (Explicit), bez capabilities.
2. **Apple Developer → Profiles:** Distribution → App Store, App ID výše,
   název `DoggioWars AppStore` → stáhnout do `Distribution/Apple/DoggioWars/`.
3. **App Store Connect → New App:** iOS, název DoggioWars, bundle `com.ol1n.doggiowars`,
   SKU `ol1ndoggiowars`, cena zdarma. App Privacy a věkové hodnocení podle tabulek
   v [Dotazníky obchodů](#dotazníky-obchodů-m8) (od M8 hra online sbírá id hráče a výsledky).
   Apple ID aplikace (číslo z App Information) zapiš do `APP_STORE_ID` v `src/game/app-links.ts`.
4. **Firebase:** Add app → Android → `com.ol1n.doggiowars`, `google-services.json` do
   `Distribution/Android/DoggioWars/` (do repa ne, appka Firebase SDK nepoužívá).
5. **Android keystore:** `setup-gh-secrets.sh` ho najde nebo vytvoří v
   `Distribution/Android/DoggioWars/` (alias `upload`). Keystore nikdy nemazat.
6. **Secrets:** v Distribution
   `./scripts/setup-gh-secrets.sh --repo lioilsources/BabylonWars --app DoggioWars --bundle-id com.ol1n.doggiowars`.
7. **Google Play Console** (firemní účet): nová aplikace DoggioWars, hra, zdarma;
   Data safety a obsahové hodnocení (IARC) podle [Dotazníky obchodů](#dotazníky-obchodů-m8);
   cílová skupina 13+; první AAB z GitHub Release → Produkce.
8. Tag `v0.1.0` → workflowy postaví a nahrají build.
9. Až jsou appky v obou obchodech: `APPS_LIVE = true` v `src/game/app-links.ts`
   (web v mobilu pak u odkazu `?room=` nabídne „Otevřít v aplikaci“).

## Pasti

- iOS ATS a Android blokují nešifrované `http://`: Twitch chatbridge v aplikaci
  funguje jen přes HTTPS. Na webu (Pages) beze změny.
- Service worker se v aplikaci neregistruje (`isNativeApp()` v `src/game/pwa.ts`),
  soubory jsou v balíčku.
- Celá obrazovka: `plugins.SystemBars.hidden` v `capacitor.config.ts` (iOS stavový
  řádek + indikátor plochy), Android navíc imerzivní režim v `MainActivity.java`.
  Gesta od okraje odkládá `GameViewController` (`ios/App/App/SceneDelegate.swift`).
- Ikona pro App Store musí být bez alfa kanálu (`build-icons.ts` ji ukládá jako RGB).
- Licence médií CC BY-SA 4.0 → autoři a licence v nastavení hry („O hře a licence“).

## Dotazníky obchodů (M8)

Stav hry, ze kterého odpovědi vychází: hra online s cizími lidmi (místnosti,
„Hrát spolu“, žebříčky), **jméno jen vygenerované** („Pilot 42“, server jiné
nepřijme, `cleanName` v `src/net/protocol.ts`), **žádný volný chat** (jen 6
předdefinovaných zpráv a značky), žádné účty, reklamy, nákupy ani analytika.
Střílí se kanónem na lodě ostatních hráčů a na fantasy monstra (draci), bez
krve a bez lidských postav. Ukládá se anonymní id hráče a výsledky (D1 v EU,
12 měsíců, duchové 30 dní), viz [zásady soukromí](../public/privacy.html).
Když se něco z toho změní (volný chat, vlastní jména, nákupy), dotazníky vyplň znovu.

### Google Play: obsahové hodnocení (IARC)

Kategorie: **Hra**. Znění otázek se v Play Console může lišit; drž se smyslu.

| Otázka | Odpověď |
|---|---|
| Násilí: obsahuje aplikace násilí? | **Ano** |
| … je násilí realistické? | Ne (kreslené / fantasy, pixel-art) |
| … násilí vůči postavám, které vypadají jako lidé? | Ne (lodě a fantasy monstra) |
| … krev, zranění, usmrcení lidí, mučení? | Ne |
| … násilí vůči zvířatům (skutečným)? | Ne (draci a fantasy tvorové) |
| Strach: obsah, který může vyděsit děti? | Ne |
| Sexualita, nahota | Ne |
| Hazard: skutečný nebo simulovaný hazard | Ne |
| Jazyk: vulgarity, sprostá slova | Ne |
| Návykové látky (alkohol, tabák, drogy) | Ne |
| Hrubý humor | Ne |
| Umožňuje aplikace uživatelům komunikovat nebo si vyměňovat obsah (hlas, text, obrázky, zvuk)? | **Ne** (jen 6 předdefinovaných zpráv a značky, žádný text ani hlas od hráčů); kdyby recenzent trval na „Ano“, je to jen popisek „Users Interact“ |
| Sdílí aplikace aktuální fyzickou polohu uživatele s ostatními? | Ne (jen polohu lodi ve hře) |
| Umožňuje nákup digitálního zboží? | Ne |
| Náhodné předměty za peníze (loot boxy) | Ne |
| Nacistické symboly | Ne |
| Je to webový prohlížeč nebo vyhledávač? | Ne |
| Je to hlavně zpravodajská / vzdělávací aplikace? | Ne |

Čekej zhruba PEGI 7 / ESRB Everyone 10+ (fantasy násilí). Cílová skupina: **13+**
(hra s cizími lidmi online), aplikace není určená dětem.

### Google Play: Data safety

| Otázka | Odpověď |
|---|---|
| Sbírá nebo sdílí aplikace některý z požadovaných typů dat? | **Ano** |
| Jsou všechna data šifrovaná při přenosu? | Ano (HTTPS / WSS) |
| Způsob vytvoření účtu | Aplikace neumožňuje vytvořit účet |
| Mohou uživatelé požádat o smazání dat? | Ano, e-mailem `business@olin.now` (postup v zásadách soukromí, oddíl „Your rights“) |
| **Device or other IDs** (anonymní id hráče) | Sbíráno: ano · sdíleno: ne · zpracováno jen dočasně: ne · povinné: ne (jen online funkce) · účel: funkce aplikace |
| **App activity → Other actions** (výsledky zápasů, časy denní výzvy, dráha nejlepší jízdy) | Sbíráno: ano · sdíleno: ne · dočasně: ne · povinné: ne · účel: funkce aplikace |
| Osobní údaje (jméno, e-mail, adresa, telefon) | Ne (jméno pilota je vygenerované, ne skutečné) |
| Poloha, kontakty, fotky, zdraví, finance, zprávy, soubory, kalendář | Ne |
| App info and performance (pády, diagnostika) | Ne |
| Polohy lodí a povely během zápasu | Nedeklaruje se: jen se přeposílají a neukládají (dočasné zpracování) |
| Privacy policy URL | https://lioilsources.github.io/BabylonWars/privacy.html |

„Sdílení“ podle Google nezahrnuje zpracovatele (Cloudflare), proto „sdíleno: ne“.

### App Store Connect: Age Rating

| Oddíl → položka | Odpověď |
|---|---|
| In-App Controls → Parental Controls | No |
| In-App Controls → Age Assurance | No |
| Capabilities → Unrestricted Web Access | No |
| Capabilities → User-Generated Content | No (jména jsou generovaná, žádný text ani obrázky od hráčů) |
| Capabilities → Social Media | No |
| Capabilities → Messaging and Chat | **Yes** (jen předdefinované zprávy hráčům v místnosti; na hodnocení 4+ nemá vliv, jen popisek) |
| Capabilities → Shared Location | No (fyzická poloha se nesdílí) |
| Capabilities → Advertising | No |
| Mature Themes → Profanity or Crude Humor | None |
| Mature Themes → Horror/Fear Themes | None |
| Mature Themes → Alcohol, Tobacco, or Drug Use or References | None |
| Mature Themes → Dating and Relationships | No |
| Medical or Wellness → oba | None / No |
| Sexuality or Nudity → všechny | None |
| Violence → Cartoon or Fantasy Violence | **Frequent** (střelba na lodě a monstra je jádro hry) |
| Violence → Realistic Violence | None |
| Violence → Prolonged Graphic or Sadistic Realistic Violence | None |
| Violence → Guns or Other Weapons | **Frequent** (kanón lodi) |
| Chance-Based → Gambling | No |
| Chance-Based → Simulated Gambling | None |
| Chance-Based → Contests | None (žebříčky bez cen) |
| Chance-Based → Loot Boxes | No |

Výsledek **13+** (časté kreslené násilí a zbraně), sedí k cílové skupině na Google Play.

### App Store Connect: App Privacy

| Otázka | Odpověď |
|---|---|
| Do you or your third-party partners collect data from this app? | **Yes** |
| Identifiers → **User ID** (anonymní id hráče, jméno pilota) | Collected · Linked to the user: Yes · Used for tracking: No · Purpose: App Functionality |
| User Content → **Gameplay Content** (výsledky, časy, dráha nejlepší jízdy, živá data v místnosti) | Collected · Linked to the user: Yes · Used for tracking: No · Purpose: App Functionality |
| Contact Info, Health, Financial, Location, Sensitive, Contacts, Browsing/Search History, Purchases | Not collected |
| Usage Data, Diagnostics | Not collected |
| Identifiers → Device ID | Not collected (id je náhodné od serveru, ne IDFV/IDFA) |
| Privacy Policy URL | https://lioilsources.github.io/BabylonWars/privacy.html |

„Tracking“ = propojení s daty jiných firem kvůli reklamě; to hra nedělá, App
Tracking Transparency proto není potřeba.

## Odkazy do aplikace (M8)

- Sdílí se vždy webová adresa `https://lioilsources.github.io/BabylonWars/?room=KÓD`
  (funguje bez instalace, i z aplikace).
- Aplikace má vlastní schéma **`doggiowars://room/KÓD`** (iOS `CFBundleURLTypes`
  v `Info.plist`, Android `intent-filter` v `AndroidManifest.xml`). Capacitor
  plugin `@capacitor/app`: `getLaunchUrl()` při spuštění odkazem a `appUrlOpen`
  za běhu → připojení do místnosti (`src/game/main.ts`, `roomFromUrl` v `app-links.ts`).
- Web v mobilu s `?room=` ukáže „Otevřít v aplikaci“ (až `APPS_LIVE = true`):
  Android přes `intent://…;package=com.ol1n.doggiowars` (bez aplikace Chrome
  otevře Google Play), iOS přes `doggiowars://` (bez aplikace Safari ohlásí
  neplatnou adresu, proto je to jen tlačítko, ne automatické přesměrování).
- Ruční zkouška: `xcrun simctl openurl booted doggiowars://room/ABCDE`,
  `adb shell am start -a android.intent.action.VIEW -d doggiowars://room/ABCDE`.

**Universal Links / App Links teď nejdou:** iOS i Android čtou
`/.well-known/apple-app-site-association` a `/.well-known/assetlinks.json`
z **kořene domény**, ale hra běží na `lioilsources.github.io/BabylonWars/`
a kořen `lioilsources.github.io` patří repu `lioilsources.github.io`, které
neexistuje. Co by bylo potřeba (rozhoduje vlastník):

1. Doména pro hru: buď repo `lioilsources.github.io` (jen kvůli `.well-known`),
   nebo vlastní doména (např. subdoména `olin.now`) jako custom domain Pages.
   Pozor: změna domény mění origin webu (localStorage, `ALLOWED_ORIGINS`, `PUBLIC_URL`).
2. `apple-app-site-association` s `<TeamID>.com.ol1n.doggiowars` a cestou `/?room=*`
   (Team ID je ve veřejném souboru na webu, ne v tomto repu).
3. Apple Developer: App ID → capability **Associated Domains**, nový profil
   `DoggioWars AppStore`; v Xcode entitlement `applinks:<doména>`.
4. `assetlinks.json` se SHA-256 otiskem podpisového klíče **z Play App Signing**
   (Play Console → Integrita aplikace) a `intent-filter android:autoVerify="true"`
   pro `https://<doména>`.

## Kontrola verze (M8)

- Klient posílá `PROTO` (`src/net/protocol.ts`) v `hello`; jiná verze dostane
  `error proto` **s verzí místnosti**, lobby ji vrací v `GET /lobby`.
- Starší klient: v aplikaci hláška s tlačítkem **Aktualizovat** → Google Play /
  App Store (`storeUrl` v `app-links.ts`; bez `APP_STORE_ID` marketingová stránka),
  na webu **Načíst znovu**. Starší server (web nebo obchod je napřed před
  nasazením Workeru): „server se aktualizuje“. Hláška jde zavřít, hra pro jednoho
  běží dál (`src/game/hud/outdated.ts`).
- Při změně protokolu nasaď nejdřív server, pak tag pro obchody; než schválí
  nové buildy, hrají staré aplikace jen samy (dostanou odkaz na aktualizaci).
- Bez `VITE_ROOMS_URL` (build bez serveru) se tlačítka pro víc hráčů vůbec
  neukážou; nedostupný server = „Lobby je nedostupné“ a hra pro jednoho.
