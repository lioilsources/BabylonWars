# DoggioWars Web — ovladač Backbone (gamepad)
### Plán pro Opus (Claude Code) · `Prompts/02-PLAN-gamepad.md`

Stav k 9. 12. 2026, proti `main@3af3f29`. Fakta o WebKitu ověřena týž den
(odkazy v §10). Chování Backbone ve WebView ověřené **není**, proto práce
končí kontrolou na zařízení (§6). **Rozhodnuto 9. 12.** (§9): výkrut přes
R1 + pravou páčku, nahoru/dolů na L1/L2 a boost na A/L3, panely jen dotykem.
Plán je tím celý k implementaci.

---

## 0. Zadání v jedné větě

Hra se má dát celá odlétat na ovladači Backbone (telefon v ovladači, web i
aplikace z obchodu): **levá páčka pohyb, pravá páčka pohled** a tlačítka,
D-pad a horní tlačítka namapovaná tak, aby **v ponorce, v 6DoF ani ve stíhačce
nechyběl žádný vstup, který má klávesnice**.

„Ponorka 6DoF“ ze zadání je režim `space` (v UI „stíhačka 6DoF“: úkrok,
nahoru/dolů a výkrut). Ponorku s řízením `direct` (výkrut navíc) kryje totéž
mapování.

Gamepad ve hře už je (`src/game/input/gamepad.ts`), tohle je **přemapování
a doplnění mezer**, ne stavba od nuly. Platí všechno z plánu 00: vrstvy, gate,
komentáře česky, žádný framework, akceptace hraním.

---

## 1. Fakta

### 1.1 Kód (stav `main`)

- Jediný vstup simulace je `InputFrame` (`src/sim/input.ts`): `thrust`,
  `strafe`, `vertical`, `roll`, `aimDX/aimDY`, `padX/padY`, `fire`, `boost`,
  `stickThrottle` a bity `BTN.*`. **Simulace se v tomhle plánu nemění.**
- Dnešní mapování: levá páčka plyn/úkrok, pravá páčka míření, RT střelba,
  A/LB boost, **RB nahoru, LT dolů**, **D-pad ←/→ výkrut**, D-pad ↑ zbraň,
  D-pad ↓ značka, Y povel „Ke mně!“, Back mapa, Start nastavení.
- **Chyba:** D-pad → je zároveň výkrut vpravo (`fill`) a Přestřelka
  (`onPress` 15 → `fightButton`). Každý výkrut vpravo zakládá zápas.
- **Mezera 1:** výkrut je na D-padu, tedy pod levým palcem. V 6DoF a v ponorce
  `direct` nejde točit a zároveň letět (puštěná páčka = asistence zabrzdí).
- **Mezera 2:** nahoru/dolů je RB/LT, úhlopříčně přes ovladač.
- **Mezera 3:** z ovladače nejde režim (M), pohled (V), světlomet (L) a lišta
  povelů (H). Tlačítka B, X, L3, R3 jsou volná.
- **Mezera 4:** `invertY` platí jen pro myš, citlivost páčky je pevná
  (`TUNING.gamepadAimRate`), mrtvá zóna je po osách (čtvercová), ne radiální.
- **Mezera 5 (telefon v Backbone):** `isTouch` je pravda, takže přes obraz
  zůstávají dotyková tlačítka a virtuální joystick. Úvodní obrazovka mizí jen
  na `pointerdown`/`keydown`, ovladačem ji neodklepneš. Zvuk se odemyká jen
  dotykem nebo klávesou (`audio.ts`).
- Nápověda (`help.keys`, `mode.*Help`, `hud.modeKey`) mluví jen o klávesnici.
- Stíhačka: náklon je `strafe + roll` (ve `free`, `direct`, `stick`), takže
  levá páčka ↔ už dnes kloní i točí. Samotný `roll` potřebuje jen `free`
  hlavou dolů (`steerFree`, `gain === 0`), 6DoF a ponorka `direct`.
- Triky `classic` jedou z bitů `BTN.*` odvozených z páčky (práh 0,5):
  2× švih do strany výkrut, držet `JUMP` 0,8 s looping, 2× dozadu Immelmann,
  dozadu + do strany drift. Dvojí přitlačení páčky dopředu neboostuje
  (`stickThrottle`, test „boost omylem“).
- Nečinnost v místnosti se měří pohybem lodi, ne stisky, takže let na páčkách
  hráče nevyřadí. `net.wake()` po vyřazení dnes volá jen hrana tlačítka.
- Android manifest má `configChanges` s `keyboard|keyboardHidden|navigation`,
  připojení ovladače aktivitu nerestartuje. Hra je zamčená na šířku.
- Fullscreen API hra nepoužívá (viz 1.2).

### 1.2 Web a systém (ověřeno v §10)

- **WKWebView a Gamepad API:** web view musí být first responder, jinak
  `getGamepads()` vrací prázdno (WebKit 269292, opraveno 22. 5. 2024, verze
  iOS v hlášení není). Cíl buildu je iOS 15, starší systémy opravu nemají.
- **iOS 26, Fullscreen:** ve fullscreenu stránky přestávají chodit tlačítka
  4–7, tedy všechna horní (WebKit 311151, otevřené). **Kvůli ovladači
  nepřidávej Fullscreen API.**
- **Zhasínání displeje:** Apple v kontrolním seznamu pro ovladače žádá, aby
  hra řízená ovladačem vypnula časovač nečinnosti; jinak displej při hře bez
  dotyků zhasne.
- Ovladač se stránce ukáže až po prvním stisku tlačítka (pravidlo prohlížečů).
- Android: když aplikace Gamepad API nepoužívá, padají tlačítka ovladače do
  náhradních kláves Zpět a Menu (dokumentace Fire TV). U nás ho používá, ale
  viz předpoklady.

### 1.3 Předpoklady, které ověří až zařízení

1. Backbone hlásí `mapping: "standard"` na iOS i Androidu a indexy sedí
   s tabulkou v §3. Spouště L2/R2 jsou analogové `buttons[6/7].value`.
2. Tlačítka ⋯ (Options) a ≡ (Menu) chodí jako 8 a 9. Oranžové tlačítko
   Backbone a tlačítko snímku si bere systém, hra je nedostane.
3. Android WebView: B nespustí Zpět (aplikace se nezavře), A neklikne na
   tlačítko s fokusem, D-pad nepošle šipky (ty jsou v `keyboard-mouse.ts`
   plyn a úkrok).
4. Gamepad API má být podle specifikace jen v zabezpečeném kontextu.
   `npm run dev` přes LAN (`http://…`) proto ovladač vidět nemusí; zkoušej
   na Pages nebo v aplikaci.

---

## 2. Zafixovaná rozhodnutí

| Oblast | Rozhodnutí | Proč |
|---|---|---|
| Rozsah | jen vrstva `src/game/` a dvě drobnosti v nativních obálkách | `sim/` je deterministická a hotová |
| Mapování | **jedno pro všechna tři plavidla**, bez přepínání rolí tlačítek podle režimu | jedna svalová paměť; liší se jen to, co osa v simulaci dělá |
| Zdroj pravdy | tabulka v novém `src/game/input/gamepad-map.ts`, čistý modul bez DOM | testy, jediné místo pro změnu po hraní |
| Střelba | R2 | zvyk z Luanti i z dnešního webu |
| Nahoru/dolů | L1 / L2 (levý ukazovák, horní = nahoru) | palce zůstanou na páčkách, jde to spolu se střelbou |
| Výkrut | **držet R1 + pravá páčka ↔** (analogově) | na šest os a střelbu je horních tlačítek o jedno míň; výkrut je ze všech nejméně souběžný se střelbou |
| Boost | A a L3 | A je dnešní zvyk, L3 jde bez puštění pravé páčky |
| D-pad | jen jednorázové akce, žádné držené osy | levý palec patří na páčku |
| Menu | horní lišta a panely zůstávají na dotyk a myš; ovladač umí otevřít a zavřít | displej je u Backbone na dosah; ovládání panelů ovladačem se nedělá (§9) |
| Přemapování v nastavení | ne | jedno ověřené rozložení, změna je řádek v tabulce |
| Vibrace | ne | Backbone One motory podle všeho nemá; případně později |

---

## 3. Mapování

Indexy jsou standardní rozložení Gamepad API. A dole, B vpravo, X vlevo,
Y nahoře (na Backbone PlayStation Edition ✕ ○ □ △).

### 3.1 Držené vstupy (letí se jimi)

| Ovladač | Index | `InputFrame` | Ponorka | 6DoF (`space`) | Stíhačka |
|---|---|---|---|---|---|
| Levá páčka ↕ | osa 1 | `thrust`, `UP`/`DOWN` | vpřed / vzad | vpřed / vzad | plyn / brzda |
| Levá páčka ↔ | osa 0 | `strafe`, `LEFT`/`RIGHT` | úkrok | úkrok | náklon do zatáčky |
| Pravá páčka | osy 2, 3 | `aimDX/DY` (v řízení `stick` `padX/padY`) | kurz a sklon | kurz a sklon | zaměřovač (ve `stick` knipl) |
| L1 | 4 | `vertical +`, `JUMP` | nahoru | nahoru po ose trupu | nos nahoru |
| L2 (analog) | 6 | `vertical −`, `SNEAK` | dolů | dolů | nos dolů |
| R1 držet + pravá páčka ↔ | 5 | `roll` | výkrut (jen `direct`) | výkrut | výkrut (hlavně `free` hlavou dolů) |
| R2 | 7 | `fire`, `FIRE` | střelba | střelba | střelba |
| A, L3 | 0, 10 | `boost`, `PLACE` | nic (ponorka boost nemá) | boost | boost |

- Při drženém R1 jde pravá páčka ↔ do `roll` a **ne** do kurzu; ↕ zůstává
  sklon. Pravá páčka se tím chová jako knipl letadla (sklon + výkrut).
- Triky `classic` beze změny: 2× švih levé páčky do strany výkrut, držet L1
  0,8 s looping, 2× dozadu Immelmann, dozadu + do strany drift.
- Šest os najednou: levá páčka (2) + pravá páčka (2) + L1/L2 + R1. Střelba
  jde spolu se vším kromě držení R1 jedním prstem.

### 3.2 Jednorázové akce (hrana stisku)

| Tlačítko | Index | Akce | Klávesa |
|---|---|---|---|
| Y | 3 | zbraň kanón / vrták | kolečko, 1, 2 |
| X | 2 | světlomet | L |
| B | 1 | zpět: zavře mapu, nastavení, lištu povelů, tabulku; za letu nic | Esc |
| A | 0 | v liště povelů a na startu potvrdit (jinak boost, viz 3.1) | — |
| R3 | 11 | pohled z kokpitu / zezadu | V |
| D-pad ↑ | 12 | režim ponorka → stíhačka → 6DoF | M |
| D-pad ↓ | 13 | značka na zaměřovač | G |
| D-pad ← | 14 | lišta povelů (otevře; v otevřené výběr vlevo) | H |
| D-pad → | 15 | Přestřelka / tabulka (v otevřené liště výběr vpravo) | Tab |
| ⋯ Options | 8 | mapa | Z |
| ≡ Menu | 9 | nastavení | Esc |

### 3.3 Co zůstává mimo ovladač

| Akce | Klávesa | Kde je |
|---|---|---|
| řízení `free`/`direct`/`stick`/`classic` | C | panel nastavení |
| náklon horizontu | T | panel nastavení |
| kvalita | O | panel nastavení |
| domů | R | tlačítko „Domů“ v horní liště |
| příkazy | / | tlačítko „/“ v horní liště |
| pozvánka | — | tlačítko „Pozvat“ |

Panely se ovladačem neovládají (§9), jen otevírají a zavírají.

### 3.4 Kontexty (kdo dostane hranu tlačítka), v tomhle pořadí

1. **Úvodní obrazovka:** jakékoli tlačítko = letět. Y = „Hrát spolu“, když je
   lobby vidět a tlačítko není vypnuté.
2. **Nastavení, pozvánka, konzole:** B zavře (≡ zavře i nastavení). Ovladač
   do `InputFrame` nepřispívá ničím, stejně jako klávesnice, kterou panel
   zachytí.
3. **Lišta povelů:** D-pad ←/→ výběr, A odešle, B zavře. Letí se dál,
   jen A neboostuje.
4. **Mapa, tabulka Přestřelky:** B zavře, letí se dál.
5. **Let:** tabulky 3.1 a 3.2.

---

## 4. Implementace

### 4.1 `src/game/input/gamepad-map.ts` (nový, bez DOM a `navigator`)

- `PAD` — jména indexů (`A`, `B`, `X`, `Y`, `L1`, `R1`, `L2`, `R2`,
  `OPTIONS`, `MENU`, `L3`, `R3`, `UP`, `DOWN`, `LEFT`, `RIGHT`).
- `PadState { axes: ArrayLike<number>; buttons: ArrayLike<number> }` —
  hodnoty tlačítek 0…1. Testy ho skládají ručně.
- `PadAction` a tabulka `PAD_TAPS: Record<index, PadAction>` podle 3.2.
- `stickRadial(x, y, deadzone)` — radiální mrtvá zóna s přeškálováním,
  délka nejvýš 1 (úhlopříčka na čtvercové bráně nepřeteče).
- `fillFromPad(f, pad, opts)` — tabulka 3.1. `opts`: `rateStick`
  (řízení `stick` mimo ponorku, jako dnes), `invertY`, `sens`, `dt`,
  `maskA`. Míření: radiální kvadratická křivka × `TUNING.gamepadAimRate`
  × `sens` × `dt`. Výkrut lineárně. Bity `BTN.*` s prahem 0,5 jako dnes.
- `padEdges(prevMask, pad)` — maska stisknutých (> 0,5) a seznam hran.
  První snímek se stisknutým tlačítkem hranu dá (start prvním stiskem).
- `padBusy(pad, deadzone)` — pravda, když se na ovladači něco děje (pro
  přepnutí „poslední zařízení“).
- Nové konstanty do `TUNING` (`settings.ts`): práh spouště střelby
  (`gamepadTriggerOn`, návrh 0,35). `gamepadDeadzone` 0,12 zůstává.
- Žádné alokace za tik: výsledky do předalokovaných objektů.

### 4.2 `src/game/input/gamepad.ts` (tenká DOM vrstva)

- `poll()`: vybere ovladač (první připojený se `mapping === 'standard'`,
  jinak první připojený), opíše osy a tlačítka do předalokovaných polí,
  spočítá hrany a zavolá `onAction(action)` (nahrazuje `onPress(button)`).
- `fill()`: zavolá `fillFromPad`; při zachycení panelem (3.4 bod 2) nic.
- Ven: `connected`, `active` (poslední vstup přišel z ovladače), `debug()`
  pro `/gp` (id, mapping, osy na dvě desetinná místa, stisknuté indexy).
- Odpojení za letu: žádný vstup nesmí zůstat viset, `active` spadne.

### 4.3 `src/game/main.ts`

- Rozdělovač akcí podle kontextů 3.4. Každá hrana volá `net.wake()`; stejně
  tak přechod ovladače z klidu do pohybu.
- `hideStart()` z ovladače zkusí odemknout zvuk (`AudioSys.unlock()` udělat
  veřejné). Když prohlížeč kontext neprobudí, zvuk naskočí prvním dotykem;
  nic nesmí spadnout.
- „Poslední zařízení“: vstup z ovladače nastaví `#hud.pad`, dotyk do
  `#touch-zone`, klávesa nebo myš ho zruší.
- `setMode` při aktivním ovladači vypíše nápovědu pro ovladač.
- Při prvním vstupu z ovladače za spuštění vypiš do konzole `help.pad`
  a `help.pad2`.
- Tlačítka horní lišty po kliknutí `blur()` (pojistka proti „A klikne na
  tlačítko s fokusem“ na Androidu).
- Řádek výkonu: místo ` · gamepad` krátké id ovladače.

### 4.4 HUD, CSS, texty

- `hud.css`: `#hud.pad .btn`, `#hud.pad .stick-base` skryté. Horní lišta
  zůstává. Na startu se při `#hud.pad` ukáže nápověda pro ovladač (dnes je
  na dotyku nápověda skrytá celá).
- `Hud.update`: při aktivním ovladači `hud.modePad` („D-pad ↑ přepne“)
  místo `hud.modeKey`.
- `i18n.ts`, cs i en: `hud.modePad`, `start.pad` („Stiskni A a leť“),
  `mode.subHelpPad`, `mode.fighterHelpPad`, `mode.spaceHelpPad`, `help.pad`,
  `help.pad2`, `set.padSens`, `cmd.gp`. Znění cs:
  - `help.pad`: „Ovladač: levá páčka pohyb · pravá páčka pohled · L1 / L2
    nahoru / dolů · R1 + pravá páčka výkrut · R2 střelba · A / L3 boost ·
    Y zbraň · X světlomet · R3 pohled“
  - `help.pad2`: „D-pad ↑ režim · ↓ značka · ← povely · → přestřelka ·
    ⋯ mapa · ≡ nastavení · B zpět“
- Panel nastavení: řádek „Citlivost páčky“ (`padSens`, 0,4–2,5, krok 0,1,
  výchozí 1) a pod nápovědou kláves i nápověda ovladače. `invertY` nově
  platí i pro pravou páčku ↕ (popisek zůstává).
- `settings.ts`: `padSens` do `Settings` a `defaults()`. Klíč úložiště se
  nemění, chybějící hodnotu doplní `defaults()`.

### 4.5 Diagnostika `/gp`

Příkaz v `commands.ts` (jako `/gp` v Luanti) zapne a vypne živý výpis
uprostřed obrazovky: id, `mapping`, obě páčky, spouště, stisknuté indexy.
`CommandContext` dostane `toggleGp()`. Slouží kontrole v G0 a hlášení chyb.

### 4.6 Nativní obálky a web (pojistky, všechny malé)

- **iOS** `ios/App/App/SceneDelegate.swift`: `GameViewController` po zobrazení
  udělá z web view first responder (WebKit 269292). `SceneDelegate` při
  aktivaci scény nastaví `UIApplication.shared.isIdleTimerDisabled = true`
  (u scén to v app delegate nedrží).
- **Android** `MainActivity.java`: `FLAG_KEEP_SCREEN_ON` v `onCreate`.
- **Web a PWA:** `navigator.wakeLock?.request('screen')` po startu a znovu
  po návratu na kartu (zámek při skrytí padá). Chyba se ignoruje.
- `ci.yml`: debug APK z větve nahrát jako artefakt běhu, ať jde zkoušet na
  telefonu bez tagu.

### 4.7 Dokumentace

- `README.md`: sloupec Gamepad v tabulce ovládání podle §3.
- `docs/multiplayer.md`: povely (lišta na D-pad ←, ne Y), značka, Přestřelka.
- Nový `docs/gamepad.md`: mapování, `/gp`, pasti z §8 a výsledky G0
  (zařízení, systém, id ovladače, `mapping`). Jeden řádek s odkazem
  do `CLAUDE.md`.

---

## 5. Testy (`test/gamepad.test.ts`, headless)

Pomocník složí `PadState`, prožene ho `fillFromPad` a `Sim.tick`.

1. **Ponorka:** levá páčka ↑ posun po kurzu, → úkrok bez změny kurzu,
   L1 `vel.y > 0`, L2 `vel.y < 0`, pravá páčka → kurz, ↑ sklon, R2 střelba.
2. **Ponorka `direct`:** R1 + pravá páčka → točí výkrut a kurz stojí;
   bez R1 výkrut nula.
3. **6DoF:** šest os každá zvlášť, tři posuvy najednou, boost z A i z L3,
   střelba spolu s L1.
4. **Stíhačka `free`, `direct`, `stick`:** plyn, náklon, nos nahoru na L1,
   boost; ve `stick` jde pravá páčka do `padX/padY` a s R1 do `roll`.
5. **Stíhačka `classic`:** výkrut dvojím švihem, looping držením L1,
   Immelmann, drift.
6. Dvojí přitlačení levé páčky dopředu neboostuje.
7. Radiální mrtvá zóna: drift 0,1 dá nulu, plná úhlopříčka délku 1.
8. `invertY` obrátí jen pravou páčku ↕; `padSens` násobí míření, ne knipl
   ve `stick`.
9. **Nic nechybí:** každé pole `InputFrame` a každý bit `BTN` jde z ovladače
   vyvolat; každá `PadAction` má tlačítko.
10. **Nic se nepere:** žádný index není zároveň držený vstup a akce
    (výjimka A: boost + potvrdit, hlídá `maskA`). Tohle by chytilo dnešní
    D-pad →.
11. Hrany: držené tlačítko dá akci jednou, první snímek hranu dá.

Podle `git.md` se gate (`npm run gate`) pouští jednou před pushem.

---

## 6. Fáze

Jedna dávka, končí akceptací hraním na Backbone.

### G0–G2 — jeden PR `gamepad-backbone` (M)

- **G0 Diagnostika a pojistky:** §4.5, §4.6.
- **G1 Mapování:** §4.1, §4.2, §5.
- **G2 Hra kolem:** §4.3, §4.4, §4.7.

**Akceptace (Olin, Backbone, web na Pages i aplikace):**

- `/gp` ukáže `standard` a indexy podle §3; spouště plynule 0–1.
- Start prvním stiskem A, zvuk hraje, dotyková tlačítka zmizí; po vytažení
  telefonu z ovladače se vrátí.
- **Ponorka:** vpřed, úkrok, nahoru a dolů, otáčení, střelba při stoupání.
- **6DoF:** tři posuvy a tři otáčení, výkrut za letu vpřed, boost.
- **Stíhačka:** plyn, zatáčka náklonem, looping tahem pravé páčky, srovnání
  z polohy hlavou dolů přes R1, boost; v `classic` triky.
- D-pad: režim, značka, povely, Přestřelka. Y zbraň, X světlomet, R3 pohled,
  ⋯ mapa, ≡ nastavení, B zavírá.
- D-pad → nezačne Přestřelku při výkrutu (stará chyba).
- Android: B aplikaci nezavře, A nekliká na lištu, D-pad nehýbe lodí.
- Deset minut hry jen ovladačem: displej nezhasne.

**Brána:** když aplikace na iOS ovladač nevidí ani s first responderem
a Safari ano, zastav a nahlas verzi iOS a výpis `/gp`. Web verze tím hotová
je; náhradní cesta (nativní most z `GCController`) je samostatné rozhodnutí.

### Později, mimo plán

Ovládání panelu nastavení, pozvánky a tabulky ovladačem (zamítnuto 9. 12.,
stačí dotyk), druhý ovladač a rozdělená obrazovka (plán 01, M2b), přemapování
v nastavení, vibrace na ovladačích, které je mají.

---

## 7. Pořadí práce

1. `gamepad-map.ts` + testy (bez DOM, jde napsat a ověřit hned).
2. `gamepad.ts`, rozdělovač v `main.ts`, oprava D-padu →.
3. `#hud.pad`, start, zvuk, texty, nastavení.
4. `/gp`, nativní pojistky, artefakt APK.
5. README, `docs/`, gate, PR s akceptačním seznamem ze §6.

---

## 8. Rizika a pasti

1. **Android: náhradní klávesy.** Když předpoklad 3 neplatí, zahazuj v
   `MainActivity.dispatchKeyEvent` jen události s `KeyEvent.FLAG_FALLBACK`
   ze zdroje ovladače. Původní události musí do WebView dojít, jinak
   Gamepad API oslepne.
2. **Jiné indexy na Androidu.** Když `/gp` ukáže `mapping: ""` a jiné
   pořadí, přidej v `gamepad.ts` převod podle `id`; tabulku v §3 neměň.
3. **R1 spolu se střelbou** chce dva prsty pravé ruky. Když to při hraní
   vadí, náhradní cesta je držení L3 / R3 (řádek v tabulce `gamepad-map.ts`,
   boost pak zůstane jen na A). Bez pokynu vlastníka to neměň.
4. **L2 jako „dolů“** ruší zvyk z Luanti (tam L2 boostoval). Vědomé
   rozhodnutí (§9); nápověda při přepnutí režimu to hráči připomene.
5. **Zvuk bez dotyku** na webu záleží na prohlížeči; v aplikaci by měl
   hrát. Když ne, zůstane ticho do prvního dotyku, nic horšího.
6. **Drift páček** Backbone: mrtvá zóna 0,12 je odhad, dolaď v `TUNING`
   podle `/gp`.

---

## 9. Rozhodnutí vlastníka

Vše rozhodnuto 9. 12. 2026, nic nezůstává otevřené:

1. **Výkrut:** držet R1 + pravá páčka ↔ (analogově). Držení L3 / R3 zamítnuto.
2. **Horní tlačítka:** L1 nahoru, L2 dolů, boost na A a L3. Rozložení z Luanti
   (L2 boost, nahoru / dolů na R1 / L1) zamítnuto.
3. **Panely ovladačem:** ne, stačí dotyk. Ovladač panely jen otevírá (≡, ⋯)
   a zavírá (B). Původní fáze G3 se nedělá.

---

## 10. Zdroje

- WebKit 269292, Gamepad API ve WKWebView a first responder:
  https://bugs.webkit.org/show_bug.cgi?id=269292
- WebKit 311151, tlačítka 4–7 ve fullscreenu na iOS 26:
  https://bugs.webkit.org/show_bug.cgi?id=311151
- Apple, kontrolní seznam pro ovladače (časovač nečinnosti):
  https://developer.apple.com/library/archive/documentation/ServicesDiscovery/Conceptual/GameControllerPG/Appendix/Appendix.html
- Fire TV, ovladače ve webových aplikacích (náhradní klávesy):
  https://developer.amazon.com/docs/fire-tv/supporting-controllers-in-web-apps.html
- Zvyky z Luanti: `GAMEPAD.md` v repu DoggioWars (`DOGGIOWARS_DIR`).
