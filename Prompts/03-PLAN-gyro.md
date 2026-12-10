# DoggioWars Web — míření gyroskopem (s ovladačem Backbone)
### Plán pro Opus (Claude Code) · `Prompts/03-PLAN-gyro.md`

Stav k 10. 12. 2026, proti větvi `gamepad-backbone@bd41860` (PR #23, plán 02).
Staví na kódu ovladače z plánu 02; začni až po jeho merge, nebo větev odboč
z `gamepad-backbone`. Chování senzorů ve WebView ověřené **není**, proto práce
končí kontrolou na zařízení (§6). **Rozhodnuto 10. 12.** (§9): gyro míří
(přičítá se k pravé páčce), je aktivní pořád, zesílení 2×. Plán je tím celý
k implementaci.

---

## 0. Zadání v jedné větě

Když je telefon v ovladači Backbone a hráč si to zapne, **natočením telefonu
se míří**: gyroskop se přičítá k pravé páčce. Páčka dělá velké otočky, gyro
jemné domíření. Platí všechno z plánů 00 a 02: vrstvy, gate, komentáře česky,
žádný framework, akceptace hraním.

Kamera se nemění, zůstává svázaná s lodí. Rozhlížení kamerou bez změny kurzu
bylo zamítnuto (§9 bod 1).

---

## 1. Fakta

### 1.1 Kód

- Míření myší a dotykem jde přes `InputManager.addAim(dx, dy)`
  (`src/game/input/input-manager.ts`): radiány, `dx` kladné = doprava, `dy`
  kladné = nahoru. Manažer nasbíranou deltu rozdělí mezi ticky snímku do
  `aimDX` / `aimDY`. **Gyro půjde stejnou cestou, chová se jako myš.**
- Co delta dělá, určuje simulace (`src/sim/flight.ts`): ponorka a `classic`
  posouvají `lookH` / `lookV`, stíhačka ve `free` posouvá zaměřovač `aim`,
  6DoF a `direct` ji berou jako úhlovou rychlost (`aimDX / dt`), `stick`
  mimo ponorku jí vychyluje virtuální knipl (`STICK.RANGE` = 0,45 rad na
  plnou výchylku). **Simulace, `InputFrame` ani síť se nemění.**
- Pravá páčka ovladače (`fillFromPad`) přičítá do `aimDX` / `aimDY`, ve
  `stick` do `padX` / `padY`. Gyro se k ní jen sečte, nic se nepřepíná.
- `GamepadInput`: `active` (poslední vstup z ovladače), `captured()` (otevřený
  panel, pozvánka, konzole), hrany tlačítek přes `onPress`. Všechna tlačítka
  jsou obsazená; R3 na hranu stisku přepíná pohled (`PAD_TAPS`).
- `invertY` platí pro myš a pravou páčku.
- Orientace obrazovky je zamčená na šířku (obě strany) v iOS i Androidu.

### 1.2 Web a systém

- Senzor: událost `deviceorientation` (`alpha`, `beta`, `gamma` ve stupních,
  fúze gyra a akcelerometru, svislá osa podle gravitace). Jen v zabezpečeném
  kontextu (https, localhost, `capacitor://`). Dev server na LAN přes http ji
  na telefonu **nedostane**.
- iOS Safari: nejdřív `DeviceOrientationEvent.requestPermission()`, a to
  z uživatelského gesta (dotyk). Souhlas platí do zavření stránky.
- Aplikace iOS: Capacitor 8 v `WebViewDelegationHandler` na
  `requestDeviceOrientationAndMotionPermissionFor` odpovídá `.grant`, takže
  systémový dotaz nevyskočí. `requestPermission()` se ale volat musí dál.
- Android (Chrome i WebView): bez dotazu.
- `alpha` na iOS není kompas a pomalu ujíždí. Nevadí: pracuje se jen
  s **rozdílem dvou po sobě jdoucích vzorků**, žádná reference se nedrží.

### 1.3 Předpoklady, které ověří až zařízení

1. Stisk tlačítka ovladače se na iOS **nepočítá** jako gesto pro
   `requestPermission()` (proto se povolení bere z dotyku, §4.3).
2. V aplikaci iOS `requestPermission()` projde bez dialogu.
3. Události chodí kolem 60× za sekundu a míření se nezadrhává ani nezpožďuje.
4. V obou polohách na šířku (`screen.orientation.angle` 90 a 270) sedí směry.

---

## 2. Zafixovaná rozhodnutí

- Gyro dává **delty míření** (kurz a sklon), ne polohu. Posílá je do
  `input.addAim`, stejně jako myš. Ve všech režimech a řízeních stejně.
- **Kurz** = otočení telefonu kolem svislice (podle gravitace), ať ho hráč
  drží nastojato nebo položený. **Sklon** = otočení kolem vodorovné osy
  obrazovky. Otočení „jako volantem“ se při držení nastojato ignoruje.
- Výchozí stav je **vypnuto**. Zapíná se v nastavení (`gyroAim`).
- Působí jen, když `gyroAim && gamepad.active`, není otevřený panel
  (`gamepad.captured()`), není úvodní obrazovka a nedrží se R3 (§3).
  Mimo to se vzorky zahazují (po návratu nesmí přijít dávka).
- Zesílení `gyroSens` (výchozí 2): 30° telefonu = 60° míření.
- `invertY` na gyro **neplatí**: zvednutí horní hrany telefonu míří nahoru.
- Malé pohyby se tlumí (třes rukou, ujíždění senzoru): pod prahem úhlové
  rychlosti `TUNING.gyroTighten` se delta násobí `rychlost / práh`. Žádné
  jiné vyhlazování, aby míření nemělo zpoždění.
- Matematika je v čistém modulu bez DOM a Babylonu, testuje se headless
  (stejný vzor jako `gamepad-map.ts`).
- Žádný Capacitor plugin, žádná nativní změna, pokud to §6 nevynutí.

---

## 3. Ovládání

| Vstup | Akce |
|---|---|
| natočení telefonu | míření, přičítá se k pravé páčce |
| pravá páčka | míření jako dosud (velké otočky) |
| R3 krátce | pohled z kokpitu / zezadu |
| **R3 držet** | gyro stojí: telefon jde srovnat, aniž se pohne zaměřovač |
| nastavení → „Míření gyroskopem“ | zap / vyp (dotykem), k tomu citlivost |

Držení R3 je u míření totéž co „vystředit“ z rozhodnutí §9 bod 2: gyro dává
jen rozdíly, takže není co nulovat, ale hráč potřebuje vrátit ruce do
pohodlné polohy (jako zvednutí myši z podložky).

R3 při zapnutém gyru: gyro se zastaví hned při stisku. Pohled se přepne až
při puštění, a jen když držení trvalo méně než `PAD_HOLD_MS` (400 ms). Při
vypnutém gyru zůstává R3 beze změny: pohled hned na hranu stisku.

---

## 4. Implementace

### 4.1 `src/game/input/gyro-aim.ts` (nový, bez DOM)

- `orientationQuat(out, alpha, beta, gamma, screenAngle)`: převod úhlů
  události na kvaternion zařízení v souřadnicích obrazovky (známý postup
  z W3C / three.js `DeviceOrientationControls`: Euler `YXZ` z `beta, alpha,
  −gamma`, otočení o −90° kolem X, korekce o úhel obrazovky kolem Z).
- `GyroAim` (stav): minulý kvaternion a čas, nasbíraný kurz a sklon, `rate`
  (poslední úhlová rychlost pro `/gp`).
  - `sample(q, tMs)`: z rozdílu proti minulému vzorku spočítá otočení
    kolem svislice (kurz) a kolem vodorovné osy obrazovky (sklon), použije
    tlumení malých pohybů a přičte do nasbíraných hodnot.
  - Vzorek zahodí a jen ho uloží jako minulý, když je první, když od
    minulého uplynulo víc než 100 ms, nebo když je rozdíl větší než
    `TUNING.gyroMaxStep` (nesmysl ze senzoru, probuzení).
  - `take(out, sens)`: vrátí nasbírané `dx`, `dy` × `sens` a vynuluje je.
  - `reset()`: zapomene minulý vzorek i nasbírané hodnoty.
- Bez alokací za vzorek: předalokované kvaterniony a vektory, pomocné
  funkce ze `src/sim/math` (`qmul`, `qconj`, `qrotate`, `qfromAxisAngle`,
  `qnormalize`). Nové pomocné funkce do `sim/math` nepřidávej, když stačí
  tyhle.

### 4.2 `src/game/input/gyro.ts` (tenká DOM vrstva)

- `GyroInput implements InputDevice`: `supported`, `granted`, `needsTap`,
  callback `live: () => boolean`.
- `enable()`: když existuje `DeviceOrientationEvent.requestPermission`,
  zavolá ji; při odmítnutí nebo chybě (není gesto) nastaví `needsTap`.
  Pak zaregistruje `deviceorientation` a vzorky posílá do `GyroAim.sample`
  s `screen.orientation?.angle ?? 0` a `event.timeStamp`.
- `disable()`: odregistruje posluchač (šetří baterii) a zavolá `reset()`.
- `poll()` (jednou za snímek): `take(...)`; když `live()`, pošle výsledek
  do `mgr.addAim(dx, dy)`, jinak ho zahodí. `fill()` nedělá nic.
- Vzorky s `null` hodnotami zahazuj (desktop posílá prázdnou událost).
- `visibilitychange` na skryto → `reset()`.

### 4.3 `src/game/main.ts` a ovladač

- Vytvořit `gyro` vedle `gamepad` a přidat ho mezi zařízení `InputManager`.
  `gyro.live = () => settings.gyroAim && gamepad.active && !gamepad.captured()
  && start.classList.contains('hidden') && !gamepad.held(PAD_GYRO_HOLD)`
  (`start` je úvodní obrazovka, stejný test už používá `gamepad.onBusy`).
- Zapnutí v nastavení je dotyk, takže `gyro.enable()` volat přímo z obsluhy
  přepínače (gesto). Vypnutí → `gyro.disable()`.
- Po novém načtení stránky s `gyroAim = true`: zkusit `enable()` při
  odklepnutí úvodní obrazovky. Když start přišel z ovladače a iOS odmítne,
  vypsat jednou do konzole hry `gyro.tap` („ťukni na obraz pro gyroskop“)
  a zkusit to znovu při prvním `pointerdown`.
- `GamepadInput`: přidat `held(index): boolean` a `onRelease(index, heldMs)`.
  Do `gamepad-map.ts` přidat `PAD_HOLD_MS = 400` a `PAD_GYRO_HOLD = PAD.R3`
  (mapování zůstává na jednom místě).
- Rozdělovač `gamepad.onPress`: akci `view` při zapnutém gyru přeskočit
  a přepnout pohled v `onRelease`, když `heldMs < PAD_HOLD_MS`. Ostatní
  kontexty (start, panely, lišta povelů) beze změny.
- `/gp` rozšířit o řádek `gyro: live / hold / needsTap / off, rychlost °/s`.

### 4.4 Nastavení, texty, dokumentace

- `Settings`: `gyroAim: boolean` (false), `gyroSens: number` (2).
  `TUNING`: `gyroTighten` (výchozí kolem 2°/s, v rad/s), `gyroMaxStep`.
- `settings-panel.ts`: přepínač a posuvník citlivosti (0,5–4, krok 0,25);
  řádky skrýt, když `!gyro.supported`.
- `i18n.ts` (cs/en): `set.gyroAim`, `set.gyroSens`, `gyro.tap`, `help.gyro`
  („telefonem míříš · držet R3 = gyro stojí“). `help.gyro` vypsat do konzole
  hry při zapnutí v nastavení a jednou za spuštění spolu s `help.pad`, když
  je gyro zapnuté. `help.pad2` neměň.
- `docs/gamepad.md`: oddíl „Míření gyroskopem“ (ovládání, pasti z §8,
  tabulka výsledků ze zařízení). README: jeden řádek v tabulce ovládání.

---

## 5. Testy (`test/gyro.test.ts`, headless)

Vzorky skládej z úhlů `alpha, beta, gamma` přes `orientationQuat`, ne ručně
psanými kvaterniony, ať test hlídá i převod.

- První vzorek nedá nic; dva stejné vzorky dají nulu.
- Telefon na šířku nastojato, otočení kolem svislice doprava o 10° →
  `dx` = +10° × sens, `dy` = 0. Totéž s telefonem zakloněným o 45°
  a položeným naplocho.
- Zvednutí horní hrany obrazovky o 10° → `dy` = +10° × sens, `dx` = 0.
- Obojí při `screenAngle` 90 i 270 se stejným výsledkem (obě šířky).
- Otočení „volantem“ při držení nastojato nedá kurz ani sklon.
- Součet mnoha malých kroků = jeden velký krok (nic se neztrácí nad prahem
  tlumení); pod prahem je výstup menší než vstup a klid dá přesně nulu.
- Přechod `alpha` přes 0/360 neudělá skok.
- Mezera delší než 100 ms a krok nad `gyroMaxStep` se zahodí, další vzorek
  už počítá normálně.
- `take()` nuluje; `reset()` zapomene minulý vzorek.
- `GyroInput.poll()` s `live() === false` do `addAim` nic nepošle a po
  návratu nepřijde nasbíraná dávka.
- R3: při zapnutém gyru stisk kratší než `PAD_HOLD_MS` přepne pohled při
  puštění, delší ne; při vypnutém gyru pohled hned na hranu stisku.
- Stávající `test/gamepad.test.ts` musí projít beze změny významu.

---

## 6. Fáze

Jeden PR `gyro-aim` (S–M), končí akceptací hraním.

**Akceptace (Olin, Backbone; web na Pages i aplikace z TestFlightu):**

- Nastavení → zapnout: iOS Safari se jednou zeptá, aplikace ne.
- Natočení telefonu doprava = zaměřovač doprava, zvednutí horní hrany =
  nahoru, v obou polohách na šířku, nastojato i vleže na gauči.
- Telefon v klidu: zaměřovač stojí, neujíždí a netřese se.
- Pravá páčka a gyro se sčítají: otočka páčkou, domíření telefonem.
- Držení R3: zaměřovač stojí, telefon jde srovnat. Krátké R3 přepne pohled.
- **Ponorka, 6DoF, stíhačka** v řízení `free` a `direct`: míření sedí,
  střelba trefuje, kam ukazuje zaměřovač.
- Řízení `stick` a `classic`: zkusit a zapsat dojem do `docs/gamepad.md`
  (viz §8 bod 3).
- Dotyk na displej nebo otevřený panel: gyro nemíří. Po zamčení a odemčení
  telefonu zaměřovač neskočí.
- Vypnuto v nastavení = hra se chová přesně jako před plánem, R3 bez zpoždění.

**Brána:** když aplikace iOS události nedostává (nebo `requestPermission`
bez gesta nejde ani po ťuknutí), zastav a nahlas verzi iOS a řádek z `/gp`.
Náhradní cesta (nativní most z CoreMotion) je samostatné rozhodnutí.

### Později, mimo plán

Rozhlížení kamerou bez změny kurzu (zamítnuto 10. 12.), náklon telefonu
„volantem“ jako výkrut, gyro bez ovladače (jen dotyk), gyro z ovladače
samotného (DualSense; Gamepad API ho nedává), kalibrace v nastavení.

---

## 7. Pořadí práce

1. `gyro-aim.ts` + testy.
2. `gyro.ts`, zapojení do `InputManager` a `main.ts`, nastavení, texty.
3. Držení R3 (`held`, `onRelease`), `/gp`.
4. Dokumentace, gate, PR s akceptačním seznamem ze §6.

---

## 8. Rizika a pasti

1. **http na LAN:** senzory jen přes https. Testuj na Pages, v aplikaci,
   nebo na desktopu v Chrome DevTools (Sensors → Orientation).
2. **Gimbal:** telefon na šířku má `beta` kolem ±90°, kde se úhly Eulera
   lámou. Proto vždy přes kvaternion a rozdíl dvou vzorků, nikdy
   odečítáním `alpha` a `beta` přímo.
3. **Řízení `stick`:** delta vychyluje virtuální knipl, který drží polohu.
   Telefon se tak chová jako knipl a plná výchylka je při 2× už kolem 13°.
   Když to při hraní nejde, vypni gyro pro `stick` mimo ponorku (jedna
   podmínka v `gyro.live`) a zapiš to do dokumentace. Simulaci neměň.
4. **Zpoždění nebo trhání:** `deviceorientation` je vyhlazená fúze. Když je
   míření znát opožděné, náhradní zdroj je `devicemotion.rotationRate`
   (syrové gyro). Pozor: prohlížeče se liší v pojmenování os a ve znaménku
   `accelerationIncludingGravity`. Je to samostatné rozhodnutí, ne součást PR.
5. **Práh tlumení:** moc vysoký dusí pomalé domíření, moc nízký pustí třes.
   Dolaď `TUNING.gyroTighten` podle `/gp` na zařízení.
6. **Souhlas na iOS zmizí po zavření stránky:** proto pokus při startu
   a hláška `gyro.tap`.
7. **Střelba při držení R3** chce palec na páčce a ukazovák na R2. Když to
   vadí, náhradní tlačítko je rozhodnutí vlastníka; bez pokynu neměň.

---

## 9. Rozhodnutí vlastníka

Vše rozhodnuto 10. 12. 2026, nic nezůstává otevřené:

1. **Co gyro dělá:** míření, přičítá se k pravé páčce. Rozhlížení kamerou
   bez změny kurzu zamítnuto.
2. **Kdy je aktivní:** pořád, když je zapnuté v nastavení a hraje se
   ovladačem. Gyro jen při držení tlačítka zamítnuto. Držení R3 gyro
   zastaví (u míření obdoba vystředění, §3).
3. **Zesílení:** výchozí 2×, nastavitelné posuvníkem.

---

## 10. Zdroje

- W3C Device Orientation and Motion: https://www.w3.org/TR/orientation-event/
- WebKit, souhlas se senzory od iOS 13:
  https://webkit.org/blog/9674/new-webkit-features-in-safari-13/
- Capacitor iOS, `WebViewDelegationHandler.swift`
  (`requestDeviceOrientationAndMotionPermissionFor` → `.grant`).
- three.js `DeviceOrientationControls` (převod úhlů na kvaternion).
- GyroWiki (Jibb Smart), míření gyroskopem, „player space“ a tlumení
  malých pohybů: http://gyrowiki.jibbsmart.com/
