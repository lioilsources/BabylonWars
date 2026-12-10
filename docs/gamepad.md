# Ovladač (gamepad, Backbone)

Hra jde odlétat celá na ovladači se standardním rozložením Gamepad API. Cílem
je Backbone s telefonem (web, PWA i aplikace z obchodu), ale stejně funguje
Xbox, DualShock nebo DualSense na počítači. Plán: `Prompts/02-PLAN-gamepad.md`.

Mapování je jen v `src/game/input/gamepad-map.ts`. Rozdělení akcí podle toho,
co je zrovna otevřené, dělá `main.ts` (`gamepad.onPress`).

## Mapování

Jedno pro všechna tři plavidla. Liší se jen to, co osa v simulaci dělá.

| Ovladač | Ponorka | Stíhačka 6DoF | Stíhačka |
|---|---|---|---|
| Levá páčka ↕ | vpřed / vzad | vpřed / vzad | plyn / brzda |
| Levá páčka ↔ | úkrok | úkrok | náklon do zatáčky |
| Pravá páčka | kurz a sklon | kurz a sklon | zaměřovač (ve `stick` knipl) |
| L1 / L2 | nahoru / dolů | nahoru / dolů | nos nahoru / dolů |
| držet R1 + pravá páčka ↔ | výkrut (řízení `direct`) | výkrut | výkrut |
| R2 | střelba | střelba | střelba |
| A, L3 | — | boost | boost |

Triky v řízení `classic`: 2× švih levé páčky do strany výkrut, držet L1
0,8 s looping, 2× dozadu Immelmann, dozadu + do strany drift.

| Tlačítko | Akce |
|---|---|
| Y | zbraň kanón / vrták |
| X | světlomet |
| R3 | pohled z kokpitu / zezadu |
| D-pad ↑ / ↓ | režim / značka na zaměřovač |
| D-pad ← / → | lišta povelů / Přestřelka (tabulka) |
| ⋯ (Options, View) | mapa |
| ≡ (Menu) | nastavení |
| B | zpět: zavře mapu, nastavení, pozvánku, konzoli, lištu povelů, tabulku |

- **Úvodní obrazovka:** jakékoli tlačítko = letět. Y = „Hrát spolu“, když je
  lobby vidět.
- **Lišta povelů:** d-pad ←/→ výběr (žlutý rámeček), A odešle, B zavře. Letí
  se dál, jen A neboostuje (L3 ano).
- **Panely** (nastavení, pozvánka, konzole) se ovládají dotykem nebo myší.
  Ovladač je jen otevírá (≡, ⋯) a zavírá (B). Mezitím do letu neposílá nic.
- Bez ovladače zůstává: řízení (C), náklon horizontu (T), kvalita (O) jsou
  v nastavení, domů (R), příkazy (/) a pozvánka v horní liště.
- **Nastavení:** „Citlivost páčky“ násobí míření pravou páčkou (ne knipl
  v řízení `stick`). „Obrátit osu Y“ platí pro myš i pravou páčku.

## Telefon v ovladači

- Pohyb nebo stisk na ovladači přepne HUD na ovladač: zmizí dotyková tlačítka
  a joystick, štítek režimu ukáže „D-pad ↑ přepne“, nápověda při přepnutí
  režimu je pro ovladač. Dotyk nebo klávesa vrátí dotykové ovládání.
- První vstup z ovladače vypíše nahoře celé mapování.
- Úvodní obrazovka zmizí prvním stiskem tlačítka a zkusí odemknout zvuk.
  Když to prohlížeč z ovladače nedovolí, zvuk naskočí prvním dotykem.
- Displej nezhasíná: aplikace iOS `isIdleTimerDisabled` (SceneDelegate),
  Android `FLAG_KEEP_SCREEN_ON` (MainActivity), web a PWA Screen Wake Lock.

## Míření gyroskopem

Plán: `Prompts/03-PLAN-gyro.md`. Nastavení → „Míření gyroskopem (ovladač)“,
výchozí stav vypnuto. Natočení telefonu se přičítá k pravé páčce stejnou
cestou jako myš (`InputManager.addAim`): páčkou velké otočky, telefonem
domíření. Simulace ani síť o gyru nevědí.

- **Kurz:** otočení telefonu kolem svislice (podle gravitace), ať ho držíš
  nastojato, zakloněný, nebo leží naplocho. Otočení „volantem“ při držení
  nastojato nedělá nic.
- **Sklon:** jako fotoaparát. Zadní strana telefonu výš (horní hrana k sobě)
  = míření nahoru. „Obrátit osu Y“ na gyro neplatí.
- **Citlivost:** výchozí 2 (30° telefonu = 60° míření), posuvník 0,5–4.
  Pomalé pohyby pod `TUNING.gyroTighten` (2°/s) se úměrně tlumí (třes, šum).
- **Aktivní,** jen když se hraje ovladačem a není otevřený panel ani úvodní
  obrazovka. Dotyk na displej gyro vypne, další vstup z ovladače ho zapne.
- **R3:** držení gyro zastaví (srovnej ruce, zaměřovač stojí), krátké ťuknutí
  (do 400 ms) přepne pohled až při puštění. S vypnutým gyrem přepíná R3 hned.
- **Souhlas:** iOS Safari se ptá při zapnutí v nastavení; po novém načtení
  stránky ho chce znovu z dotyku (hláška „Ťukni na obraz…“). Aplikace iOS
  souhlas uděluje sama (Capacitor), Android se neptá.
- Mapování R3 je v `gamepad-map.ts` (`PAD_GYRO_HOLD`, `PAD_HOLD_MS`),
  matematika v `gyro-aim.ts`, DOM v `gyro.ts`.

Pasti:

- **Jen https:** přes `npm run dev` na LAN senzory nechodí. Na desktopu jde
  zkoušet v Chrome DevTools → Sensors → Orientation.
- **Řízení `stick`:** delta vychyluje virtuální knipl, telefon se chová jako
  knipl a plná výchylka je při citlivosti 2 kolem 13°. Když se to nedá hrát,
  vypnout gyro pro `stick` mimo ponorku jednou podmínkou v `gyro.live`.
- **Zpoždění:** `deviceorientation` je vyhlazená fúze senzorů. Kdyby míření
  plavalo, náhradní zdroj je `devicemotion.rotationRate` (samostatné
  rozhodnutí).

## Diagnostika `/gp`

Příkaz `/gp` zapne a vypne živý výpis uprostřed obrazovky: id ovladače,
`mapping`, obě páčky, spouště L2/R2 a indexy stisknutých tlačítek. Poslední
řádek je gyro: stav (`off`, `—` bez souhlasu, `needsTap`, `idle`, `hold`
při držení R3, `live`), úhlová rychlost a počet událostí za sekundu. Ve výpisu
výkonu (nastavení → Výkon) je zkrácené id ovladače.

Kontrola na novém ovladači nebo systému:

1. `mapping: standard`.
2. Indexy: A 0, B 1, X 2, Y 3, L1 4, R1 5, L2 6, R2 7, ⋯ 8, ≡ 9, L3 10,
   R3 11, d-pad ↑ 12, ↓ 13, ← 14, → 15.
3. L2 a R2 se mění plynule 0–1. Páčky v klidu do ±0,12 (mrtvá zóna).

## Pasti

- **WKWebView (aplikace iOS):** Gamepad API chodí jen, když je web view first
  responder ([WebKit 269292](https://bugs.webkit.org/show_bug.cgi?id=269292)).
  `GameViewController.viewDidAppear` to zařídí. Když aplikace ovladač nevidí
  a Safari ano, nahlas verzi iOS a výpis `/gp`; další krok by byl nativní most
  z `GCController`.
- **Fullscreen na iOS 26:** v režimu fullscreen stránky přestávají chodit
  tlačítka 4–7, tedy všechna horní
  ([WebKit 311151](https://bugs.webkit.org/show_bug.cgi?id=311151)).
  Fullscreen API proto hra nepoužívá.
- **Ovladač se stránce ukáže až po prvním stisku tlačítka** (pravidlo
  prohlížečů). Samotný pohyb páčkou na začátku nestačí.
- **Zabezpečený kontext:** přes `npm run dev` na LAN (`http://…`) prohlížeč
  ovladač vidět nemusí. Zkoušej na Pages nebo v aplikaci; debug APK z větve je
  artefakt běhu CI (`doggiowars-debug-apk`).
- **Android WebView:** kdyby B zavíralo aplikaci, A klikalo na tlačítko
  s fokusem nebo d-pad hýbal lodí (šipky jsou na klávesnici plyn a úkrok),
  zahazuj v `MainActivity.dispatchKeyEvent` jen události s
  `KeyEvent.FLAG_FALLBACK` ze zdroje ovladače. Původní události musí do
  WebView dojít, jinak Gamepad API oslepne. Tlačítka horní lišty po kliknutí
  ztrácí fokus, klávesa hned po pohybu ovladače dotykový režim nevrací.
- **Jiné indexy:** když `/gp` ukáže `mapping: (none)` a jiné pořadí, přidej
  převod podle `id` do `gamepad.ts`; tabulku v `gamepad-map.ts` neměň.
- **Drift páček:** mrtvá zóna `TUNING.gamepadDeadzone` (0,12) je radiální;
  práh střelby `TUNING.gamepadTriggerOn` (0,35).

## Výsledky na zařízeních

| Datum | Zařízení, systém | Kde | id ovladače | mapping | Poznámka |
|---|---|---|---|---|---|
| — | — | — | — | — | čeká na akceptaci hraním |

Gyro (plán 03, §6):

| Datum | Zařízení, systém | Kde | Hz ve `/gp` | Souhlas | Řízení `stick` / `classic` | Poznámka |
|---|---|---|---|---|---|---|
| — | — | — | — | — | — | čeká na akceptaci hraním |
