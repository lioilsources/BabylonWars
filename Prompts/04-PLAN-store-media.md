# 04 — Screenshoty a videa pro obchody a sociální sítě

Stav: rozhodnuto 11. 12. 2026 (§9), implementováno: režim `?capture`, autopilot, `scripts/capture.ts`, `scripts/store-shots.ts`, `scripts/videos.ts`. Návod `docs/media.md`. Navazuje na F7 (obchody), 02 (ovladač) a 03 (gyro).

## 1. Cíl

Jedna sada záběrů pro:

| Kanál | Co | Formát |
|---|---|---|
| App Store | screenshoty iPhone 6,9" (povinné), iPad 13" (appka iPad podporuje) | 2868×1320 / 2752×2064 landscape, PNG |
| App Store | app preview video, 15–30 s, jen záběry z appky | 1920×886 landscape, H.264 30 fps |
| Google Play | 4–8 screenshotů telefon, feature graphic | 16:9 (1920×1080 až 3840×2160), feature 1024×500 |
| Google Play | promo video | YouTube odkaz (stejné jako YT níže) |
| TikTok / YT Shorts | 3–5 klipů po 15–45 s | 1080×1920 na výšku |
| YouTube | trailer 60–90 s | 1920×1080 (nebo 4K) |

Divák má poznat dvě věci: jde to hrát telefonem v ovladači (Backbone a podobné) a jde to hrát dotykem.

## 2. Co ukázat (scénář záběrů)

| # | Záběr | Plavidlo | Jak se ve hře nastaví |
|---|---|---|---|
| A | Výkrut a náklon horizontu, průlet mezi ostrovy | stíhačka | `/mode fighter`, horizonTilt 1, trik výkrut |
| B | 6DoF: svět se otočí o 360°, let hlavou dolů pod ostrovem | 6DoF (`space`) | `/mode space`, řízení výkrutem (R1 + pravá páčka) |
| C | Vrták: provrtání skály a průlet jeskyní / tunelem | ponorka | `/island <biom>` s `tunnels`, zbraň vrták (Y), světlomet (X) |
| D | Přehlídka biomů: ostrovy různých typů ve sledu | stíhačka | `/island verdant`, `glacial`, `volcanic`, `crystal`, `desert`, `mycelial`… |
| E | Monstra: drak, červ, strážce, velryba | libovolné | `/monster <druh>` |
| F | Souboj: střelba, boti, zásahy, respawn | stíhačka | `/bot 3`, Přestřelka |
| G | Gyro míření (jen video s ovladačem) | stíhačka | gyro zapnuté, pohyb telefonu v rámu |
| H | Dotyk na výšku (jen web / TikTok) | ponorka | dotykový HUD |

„Stroboskop“ = rychlé střihy přes všech 12 biomů v rytmu hudby (§9 ot. 2 → b).

## 3. Režim natáčení (`?capture`)

Nový přepínač v URL, jen na webu (do buildu pro obchody nejde):

- Skryje ladicí a síťové prvky (FPS, `/gp`, chat, toasty, pozvánku). HUD podle záběru: `hud=pad` (ovladačový HUD), `hud=touch` (dotykový joystick a tlačítka), `hud=off` (čistý obraz).
- Pevné rozlišení plátna (`w=2868&h=1320` atd.), `devicePixelRatio` přebitý, nejvyšší kvalita a dohled.
- **Snímkování podle simulace:** sim je deterministická 60 Hz. V capture režimu se nevolá `requestAnimationFrame` v reálném čase, ale krok sim + render + `canvas.toBlob()` pro každý snímek. Video tak má plných 60 fps bez zasekávání i na pomalém stroji a záběr jde zopakovat 1:1.
- **Skript záběru** (`capture/shots/*.ts`): seznam kroků — příkazy konzole (`/island`, `/monster`, `/bot`, `/mode`), nastavení, a vstup pro sim po časech (páčky, tlačítka, `addAim` pro „gyro“). Vstup je `InputFrame`, stejná cesta jako hráč, takže fyzika a triky jsou pravé.
- Pomocné nahrávání ruční hry: `R` v capture režimu zapíše `InputFrame` po ticích do JSON (replay). Dobrý let se pak přehraje deterministicky ve vysokém rozlišení. Tohle je hlavní způsob, jak dostat „lidské“ záběry.

Hranice vrstev: `capture/` je v `src/game/capture/`, sim zůstává čistá.

**Autopilot (místo replaye):** skript neříká páčky naslepo, ale body dráhy v rámci ostrova (`to: [x, y, z]`, x/z v poloměrech od středu, +z = směr příletu, y 1 = vrchol, −1 = spodek) nebo cíl k pronásledování (`chase: 'bot' | 'dragon' | 'whale' …`). Tykadlo (paprsek 80 m dopředu) zvedne loď nad terén. Na každý snímek se čeká na načtený svět i v předehře — kolize a vrták závisí na načtených chuncích, jinak by let závisel na rychlosti stroje.

## 4. Nástroje (`scripts/`, Node + tsx, jako ostatní nástroje repa)

- `scripts/capture.ts <shot> [--size] [--dpr] [--hud] [--lang] [--stills s,s | --video out.mp4]` — Vite + systémový Chrome přes `playwright-core`, krokuje záběr, PNG do `run/capture/…`, nebo snímky rovnou do ffmpeg.
- `scripts/store-shots.ts` — snímky do rámu `media/frame.html` (HTML/CSS, vykreslí Chrome), titulky `media/captions.json`. Výstup `run/store/<obchod>/<jazyk>/`.
- `scripts/videos.ts` — app preview, trailer, shorts; rám jako vrstva (pozadí + maska displeje) přes ffmpeg `alphamerge` + `overlay`, hudba `dw_music_sky`. Výstup `run/video/out/<jazyk>/`.
- Výstupy jsou velké (stovky MB), proto v gitignorovaném `run/`, ne v repu.
- Zvuk efektů ve videích zatím ne, jen hudba (§9 ot. 5 → a).

## 5. Rám „telefon v ovladači“

- Vlastní vektorový rám: telefon na šířku sevřený v obecném ovladači (dva gripy, páčky, tlačítka ABXY, L/R). Na rámu **žádné logo ani tvar Backbone** — Apple i Google odmítají cizí ochranné známky ve screenshotech a Backbone je známka. Text „Hraj s herním ovladačem“ / „Works with game controllers“ stačí.
- Do rámu se vkládá skutečný snímek z capture (pevné rozlišení displeje rámu). Volitelně jemný stín a pozadí v barvě biomu.
- Video s rámem: stejné, snímek po snímku. U záběru G se rám (telefon) pootáčí s gyrem, aby bylo vidět, že pohyb telefonu míří.
- App Store app preview **nesmí mít rám ani ruce** (pravidla Apple: jen záběry z appky). Preview = čisté záběry s ovladačovým HUDem. Rám jen ve screenshotech a v TikTok/YT.
- Reálné natáčení telefonu v Backbone (ruce, pohyb) je volitelné, točí Olin (§9 otázka 1); na sítě je nejpřesvědčivější.

## 6. Na výšku a dotyk

- Appka v obchodech je jen na šířku (`Info.plist`, `sensorLandscape`). Screenshoty pro obchody proto na šířku, dotykový HUD jako 1–2 z nich.
- Na výšku jen web/PWA a sociální sítě: capture s `w=1080&h=1920&hud=touch`. Ověřit, že HUD na výšku vypadá dobře; pokud ne, na TikTok výřez z landscape záběru.

## 7. Sada (návrh)

**Screenshoty (6–8, cs + en):**
1. Stíhačka v náklonu mezi ostrovy, rám ovladače — „Letecké souboje nad létajícími ostrovy“
2. 6DoF hlavou dolů pod ostrovem — „Plná volnost: otoč svět o 360°“
3. Vrták v jeskyni se světlometem — „Provrtej se skrz“
4. Drak u vulkanického ostrova — „Potkej draky, červy a nebeské velryby“
5. Souboj s boty, zásahy — „Přestřelka proti botům i přátelům“
6. Přehlídka biomů (koláž 4 ostrovů) — „12 typů ostrovů“
7. Dotykový HUD — „Hraj i dotykem“
8. Ovladač + gyro — „Míř natočením telefonu“

**Videa:** app preview 25 s (A→B→C→E→F), YT trailer 75 s (vše), 4 shorts (B 360°, C jeskyně, E monstra, G gyro v rámu).

## 8. Implementace — kroky

1. `?capture` režim: skrytí UI, pevné rozlišení, snímkování podle sim (vlastní smyčka).
2. Replay: záznam a přehrání `InputFrame` (JSON v `media/replays/`).
3. `bin/capture.ts` (Playwright) + `bin/encode.ts` (ffmpeg) + `bin/frame.ts` (sharp).
4. Rámy SVG (ovladač na šířku, telefon pro TikTok), titulky cs/en.
5. Natočit replaye A–H (Olin hraje nebo skript), vyrenderovat, složit.
6. Kontrola rozměrů proti požadavkům obchodů, nahrání (Olin nebo Claude přes Chrome po souhlasu).

Testy: replay determinismus (stejný JSON → stejná poloha po N ticích), rozměry výstupů. Gate beze změny.

## 9. Rozhodnutí vlastníka (11. 12. 2026): 1a, 2b, 3 všechny jazyky, 4b, 5a

Jazyky: titulky v `media/captions.json` pro 14 jazyků (en, cs, sk, de, fr, es, it, pt-BR, pl, nl, tr, ja, ko, zh-Hans); hra má UI cs a en, ostatní jazyky dostanou anglické UI. Přidat jazyk = přidat řádek titulků.

Původní otázky:

1. Ovladač ve screenshotech a videích: a) vlastní obecný rám bez loga (doporučeno), b) navíc reálné záběry telefonu v Backbone (točí Olin), c) rám s Backbone (riziko zamítnutí).
2. „Stroboskop“ znamená: a) světlomet (X) v jeskyni/ve tmě, b) rychlé střihy přes biomy v rytmu hudby, c) něco jiného.
3. Jazyky obchodu: a) cs + en, b) jen en.
4. Kdo letí záběry: a) Olin nahraje replaye hraním, Claude je vyrenderuje, b) Claude naskriptuje vše.
5. Hudba ve videích: a) herní hudba, b) jiná (dodá Olin).
