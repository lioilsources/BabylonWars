# Screenshoty a videa pro obchody a sítě

Plán a rozhodnutí: `Prompts/04-PLAN-store-media.md`. Všechno se generuje z běžící hry,
výstupy jsou v gitignorovaném `run/`.

## Příkazy

| Co | Příkaz | Výstup |
|---|---|---|
| Screenshoty (iPhone 6,9", iPad 13", Google Play 16:9, 14 jazyků) | `npx tsx scripts/store-shots.ts [--lang cs,en] [--store ios,ipad,play] [--only drill]` | `run/store/<obchod>/<jazyk>/NN-<id>.png` |
| Videa (app preview, trailer, shorts) | `npx tsx scripts/videos.ts [--lang en,cs] [--only preview,trailer,shorts]` | `run/video/out/<jazyk>/` |
| Jeden záběr | `npx tsx scripts/capture.ts <záběr> [--size 1920x886 --dpr 2] [--hud pad\|touch\|off] [--lang cs] [--stills 1,2.5 \| --video x.mp4]` | `run/capture/…` |

Videa trvají desítky minut: spouštěj přes `nohup … > run/videos.log 2>&1 & disown`.
Natočené záběry se cachují (`run/capture`, `run/video/raw`); po změně záběru smaž jeho soubory.

## Jak to funguje

- `?capture&shot=<jméno>&hud=pad|touch|off&lang=cs` přepne hru do režimu natáčení
  (`src/game/capture/`): žádná smyčka v reálném čase, nástroj volá `window.__cap.step()`
  a každý krok je jeden tick simulace (60 fps). Před každým snímkem se počká na
  načtený svět, takže záběr je deterministický a stejný v každém rozlišení.
- Záběry jsou v `src/game/capture/shots.ts`: klíče v čase, příkazy konzole
  (`island volcanic`, `monster dragon_fire`, `bot 3`, `mode space`), ovládání a autopilot
  (`to: [x, y, z]` = bod u ostrova, `chase: 'bot' | 'dragon' | 'whale'`).
- Rám s obecným ovladačem je `media/frame.html` (bez loga a tvaru konkrétní značky:
  obchody cizí ochranné známky odmítají). Titulky `media/captions.json`.
- App Store app preview je bez rámu a titulků (Apple chce jen záběry z aplikace).

## Pasti

- Chrome se spouští jako systémový (`channel: 'chrome'`, `--use-angle=metal`); bez GPU je WebGL pomalé.
- Dotykový HUD (`--hud touch`) potřebuje emulaci mobilu (`isMobile`, `hasTouch`) kvůli `pointer: coarse`.
- Hláška režimu („STÍHAČKA“) svítí pár sekund po `mode …`: příkaz dej do předehry.

## Texty do obchodů

`media/store-listing.json`: pro každý jazyk název, podtitul (iOS, max. 30 znaků), propagační
text (iOS, 170), klíčová slova (iOS, 100), krátký popis (Play, 80) a popis (4000).
Hra sama umí jen češtinu a angličtinu, ostatní popisy to uvádějí na konci.

Texty ani popisky v `captions.json` nesmí slibovat víc, než umí build v obchodě. Bez
proměnné `ROOMS_URL` nemá build multiplayer, proto popisky mluví jen o botech.

Nahrání do obchodů: `scripts/store-upload.ts ios|android` (fastlane deliver / supply, texty
a screenshoty; build ani odeslání k review ne). iOS potřebuje klíč s rolí App Manager
(`ASO App Manager`, viz Distribution `docs/ucty.md`), Play publisher účet. Na Play musí být
appka nejdřív ručně založená, jinak API hlásí „Package not found“.
