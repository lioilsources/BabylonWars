# Hra pro víc hráčů — server místností

Plán: [`Prompts/01-PLAN-multiplayer.md`](../Prompts/01-PLAN-multiplayer.md). Tady je provoz.

## Jak to funguje

- Místnost = Cloudflare Durable Object `Room` (jeden na kód místnosti), WebSocket,
  Hibernation API. Kód je v `server/`, pravidla v `src/net/room-core.ts`.
- Klient posílá stav lodi 10× za sekundu (44 B), jen když v místnosti není sám.
  Místnost ho hned přepošle ostatním (odchozí zprávy se neúčtují).
- Cizí lodě se kreslí s malým zpožděním (60–400 ms podle sítě) a interpolují.
- Hra: `/room` založí místnost a vypíše odkaz, `/room KÓD` se připojí,
  `/room off` odejde. Odkaz `…/?room=KÓD` připojí rovnou. Místnost drží svět
  (seed) prvního hráče; kdo přijde s jiným, hra se načte znovu s jejím.

## Společný svět (M2)

- Díry v terénu (kráter, tunel vrtáku, výbuch lodi, tunely závodu) jsou
  operace s kvantovanými souřadnicemi (1/8 m, `src/net/edits.ts`).
- Autor díru vykope hned a operaci pošle se stavem lodi. Místnost ji očísluje
  do logu a pošle všem, autorovi jako potvrzení.
- Kopání jen maže nody, takže na pořadí nezáleží a dvojí vykopání nevadí.
  Proto autor nemusí čekat na potvrzení a nepotvrzené operace se po výpadku
  spojení pošlou znovu.
- Díra se počítá z přesného pohledu na svět (`VoxelWorld.exact`): nenačtený
  chunk se vygeneruje na místě stejně jako ve workeru, takže výsledek nezávisí
  na tom, co má hráč načtené.
- Pozdní příchozí (a hráč po výpadku) dostane log od místa, kde skončil
  (`epoch` + `since` v `hello`). Hra ho dohání po 200 operacích za snímek.
- Log se ukládá do SQLite objektu místnosti nejpozději po 5 s a při odchodu
  hráče, jeden řádek na uložení. Přežije nasazení Workeru.
- Se stejným seedem log zůstává i v prázdné místnosti; první hráč s jiným
  seedem začne nový svět. Při vstupu do místnosti hra zahodí díry vykopané
  o samotě.
- Strop 30 000 operací na místnost; pak terén „ztvrdne“ (`/room` ukáže
  „plno“ v přehledu výkonu). Místnost pustí nejvýš 20 operací za sekundu
  na hráče (dávka 64).

## Monstra a společný závod (M2)

- **Monstra** počítá jeden hráč, správce = nejdéle připojený (nejnižší id).
  - Rodí je u všech hráčů v místnosti a hlavy posílá 5× za sekundu ve stejné
    zprávě jako svůj stav (21 B na tvora).
  - Ostatní je kreslí se stejným zpožděním jako lodě. Mezi snímky interpolují
    lineárně, za posledním nejdéle 250 ms extrapolují. Články těla
    a efekty si dopočítají sami.
  - Místnost bere tvory jen od správce. Když odejde, převezme to další;
    tvorové se při tom narodí znovu.
  - `/monster` mimo správce vydrží jen do dalšího snímku od správce.
- **Společný závod:** `/race` v místnosti pošle start a kurz trati místnosti.
  - Ta všem určí stejný čas startu za 3 s a další závod pustí nejdřív po 10 s.
  - Každý spočítá stejnou trať (seed + sůl), přeletí na startovní čáru
    (střídavě vlevo a vpravo po 12 m) a letí za svým zajícem.
  - Ostatní jsou na trati vidět jako soupeři. Kdo dojede, oznámí čas a ostatní
    vidí pořadí.

## Potkávání: lobby, „Hrát spolu“ a pozvánka (M3)

- **Úvodní obrazovka** (když build zná server místností a adresa nemá
  `?room=`): „Letět sám“, „Hrát spolu“, živá čísla („Online 7 · otevřené
  hry: 2“) a tlačítka otevřených her. Klepnutí mimo tlačítka = letět sám
  jako dřív.
- **Hrát spolu** = `POST /quick`: lobby vrátí nejplnější veřejnou místnost
  s volným místem; když žádná není, vymyslí nový kód a na 60 s ho drží jako
  rezervovaný. Dva cizí lidé, kteří kliknou zároveň, tak skončí spolu.
  Nikdy se nečeká na hráče, hráč rovnou létá.
- **Veřejná × soukromá:** místnost je v seznamu her, jen když do ní první
  hráč přišel přes „Hrát spolu“ (`pub` v `hello`). Místnost z pozvánky nebo
  `/room` je soukromá; online čísla ji ale počítají.
- **Pozvat** (tlačítko v menu): bez místnosti založí soukromou, ukáže kód,
  QR kód odkazu, systémové sdílení a kopírování. V aplikaci z obchodu odkaz
  vede na webovou verzi (`PUBLIC_URL` v `main.ts`).
- **Lobby nedostupné:** úvodní obrazovka to napíše a „Hrát spolu“ založí
  vlastní místnost a otevře pozvánku. Hra přes odkaz se lobby vůbec neptá.
- **Kontrola verze:** `GET /lobby` vrací `proto`; nesedí-li, „Hrát spolu“
  se vypne a hra napíše „Vyšla nová verze“.
- **Server:** objekt `Lobby` (jeden, `idFromName('main')`), pravidla
  v `src/net/lobby-core.ts`. Drží jen paměť: místnost se mu hlásí při změně
  počtu hráčů a alarmem každých 30 s, po 75 s bez hlášení zmizí. Když objekt
  usne, do 30 s se seznam znovu naplní.
- **Rozpočet:** klient se ptá `GET /lobby` jen při viditelné úvodní obrazovce
  a jen každých 15 s; hlášení místností je ~2 požadavky za minutu na živou
  místnost.

## Povely, značky a nečinní (M3)

- **Rychlé povely** (žádný volný text, nic k moderování): `H` nebo tlačítko
  „Povely“ otevře lištu, `1`–`6` nebo klepnutí vybere (Ke mně!, Pomoc!,
  Útok!, Letím tam, Díky!, Super!). Ovladač: d-pad ← otevře lištu, ←/→ výběr,
  A odešle, B zavře.
- **Značka:** `G` (gamepad d-pad ↓) dá značku tam, kam míří zaměřovač (první
  skála do 800 m, jinak 300 m před lodí). Všichni ji vidí 10 s se jménem
  a vzdáleností, i na radaru. Jedna na hráče.
- Místnost povely a značky jen přepošle (JSON `say`/`mark`), nejvýš jeden
  za 0,8 s od hráče, neplatné zahodí.
- **Šetření zpráv:** stojící loď posílá stav jen jednou za 5 s místo 10×
  za sekundu. Sám v místnosti hráč stav neposílá vůbec, jen jednou za 30 s
  `here`, když se hýbe.
- **Vyřazení nečinných:** kdo se 2 minuty nepohnul (nebo má hru na pozadí
  a neposílá nic), toho místnost vyřadí (zavře spojení kódem 4001; kontrola
  při každé zprávě a z alarmu objektu). Hra napíše proč a první klávesa,
  dotyk, gamepad nebo návrat na kartu ji připojí zpět, i s logem úprav.

## Přestřelka: životy, zásahy, týmy (M4)

- **Začátek:** `/fight`, tlačítko „Přestřelka“ nebo gamepad d-pad →. Zápas
  je pro celou místnost, začne za 5 s a trvá 10 minut; vyhrává tým s víc
  sestřely. Týmy (modří, červení) se rozdělí střídavě podle pořadí příchodu,
  pozdní příchozí jde do menšího týmu a hned do hry. Další zápas nejdřív
  15 s po konci předchozího.
- **Autorita:** životy, sestřely a skóre drží místnost. Klient své poškození
  nepočítá (`Sim.roomHp`): náraz do terénu pošle jako `hurt`, zásah cizí lodi
  jako `hit` (kanón 8, vrták 4; o poškození rozhoduje místnost, ne klient).
- **Kontrola zásahu:** zápas běží, střelec i cíl žijí, jiný tým, cíl není
  3 s po spawnu ani ve výkrutu (příznak `FLAG_IFRAME` ve stavu), vzdálenost
  podle posledních stavů nejvýš 380 m (dostřel 300 m + zpoždění), nejvýš
  4 zásahy naráz a dlouhodobě 10 za sekundu. Neplatný zásah místnost tiše
  zahodí. Zásahový kříž zaměřovače se rozsvítí až po potvrzení z místnosti
  (zpráva `hp`), takže „trefil jsem a nic“ je vidět hned.
- **Respawn ve vlnách:** sestřelený se vrátí v nejbližší vlně (každých 10 s
  od začátku zápasu, nejdřív 3 s po sestřelu) u svého týmu: modří západně,
  červení východně od domovského ostrova, v řadě po 15 m. Pak má 3 s
  nezranitelnost.
- **Střely ostatních:** stav nese příznak spouště (`FLAG_FIRE`, `FLAG_DRILL`)
  a klient podle něj kreslí cizí střely. Ty nikoho nezasáhnou a díry od nich
  přijdou logem úprav od střelce.
- **HUD:** skóre týmů a zbývající čas nahoře, „Návrat za N s“, přehled
  sestřelů vlevo, tabulka skóre na `Tab` (tlačítko „Přestřelka“ za zápasu),
  na konci sama s výsledkem.
- Stav zápasu žije jen v paměti objektu. Při hře objekt nespí; kdyby se
  konec ztratil (výpadek), klient zápas ukončí sám 5 s po jeho čase.
- **Role = režim lodi** (`src/sim/classes.ts`, jediný zdroj; místnost z něj
  bere trup). Platí jen v zápase, mimo něj mají všechny lodě trup 100.

  | | Stavitel (ponorka) | Ženista (6DoF) | Běžec (stíhačka) |
  |---|---|---|---|
  | Trup | 160 | 100 | 70 |
  | Rychlost | 20, vis | 30, úkrok 22, vis, bez boostu | 15–40, boost 60 |

  Volí se klávesou `M` (tlačítko režimu): během odpočtu a když jsi sestřelený
  hned, za letu jen jako „Po návratu: …“ — platí od příštího spawnu. Klient
  pošle místnosti `{t:'role', m}` (index režimu) a místnost dá při návratu do
  hry trup zvolené role, takže trup nejde změnit za letu.
- **Ochrana po spawnu** se na klientu počítá od času vlny (hodiny místnosti),
  ne od chvíle, kdy si jí klient všiml — trvá stejně dlouho jako v místnosti.

## Obléhání: jedna vlajka, dvě kola (M5, část 1)

- **Začátek:** `/siege` nebo tlačítko „Obléhání“. Týmy jako v Přestřelce
  (střídavě, pozdní příchozí do menšího), trup podle role, vlny respawnu,
  zásahy kontroluje místnost stejně.
- **Aréna** (`src/sim/arena.ts`, čistá funkce seedu, místnost ji spočítá
  a pošle): dva ostrovy podobné velikosti 680–1 020 m od sebe, aspoň jeden
  ostrov mezi nimi, nejblíž domovu. Vlajka stojí 3 m nad nejvyšší skálou
  ve sloupci nad středem ostrova. Tým 1 má první ostrov, tým 2 druhý.
- **Kolo:** v prvním brání tým 1 vlajku na svém ostrově, ve druhém tým 2.
  Obránci jsou ve hře hned, útočníci až po 45 s přípravy (do té doby čekají
  bez lodi). Útočníci mají 4 minuty. Mezi koly je 8 s přestávka.
- **Vlajka** (automat v `RoomCore`, posílá se ve zprávě `fight` s událostí):
  - útočník ji sebere průletem do 5 m (místnost měří úsečku mezi dvěma
    stavy, takže ji neprolétne ani rychlá stíhačka);
  - donese ji do 30 m od vlastní tyče → bod a konec kola;
  - sestřelený nosič ji upustí; vrátí ji dotek obránce, nebo sama po 20 s;
  - **přihrávka:** `X`, `/drop` nebo tlačítko ⚑ — vlajka padne na místě
    a odhazující ji 1 s nesebere, spoluhráč ano.
- **Nosič** letí rychlostí s vlajkou (ponorka 15, 6DoF 22, stíhačka 40) a
  neboostuje (`CLASSES[...].carry`).
- **Vítěz:** víc donesených vlajek; při shodě rychlejší donesení (od začátku
  hry kola), pak nejmenší vzdálenost, na kterou se vlajka dostala k cíli.
- **HUD:** lišta „vlajky modří : červení · Kolo 1/2 · BRÁNÍTE/ÚTOČÍTE ·
  příprava nebo zbývající čas“, značka VLAJKA (u nosiče jeho loď), značka
  CÍL pro útočníky, vlajka na radaru, hlášky vlajky v přehledu vlevo,
  na konci tabulka s vlajkami a nejlepšími časy.

## CTF, body hráčů a výsledky v D1 (M5, část 2)

- **CTF:** `/ctf` nebo tlačítko „CTF“. Stejná aréna, každý tým má vlajku
  na svém ostrově (tým 1 první, tým 2 druhý). Bez přípravy a bez kol;
  do 3 bodů nebo 10 minut. Automat vlajky je společný s Obléháním
  (`flags[]`, každá vlajka patří týmu): soupeř ji sebere průletem, vlastní
  tým ji dotykem vrátí, nosič nese nejvýš jednu. **Bod se počítá, i když
  vlastní vlajka není doma** (plán §6, malé týmy). Po bodu jde vlajka domů.
- **Prodloužení:** remíza v čase → 2 minuty, první bod vyhrává; pak remíza.
  Jen CTF (Obléhání rozhodne čas a vzdálenost). Vypnutí stavby a rozpad
  pancíře přijdou s opevněním (M6).
- **Body hráče** (`PTS` v `src/net/protocol.ts`, počítá místnost): donesení 100,
  asistence 40 (nesl ji na téže cestě od domova, nebo byl do 30 m od nosiče),
  sebrání 20 (jednou za cestu), přihrávka 30 (bod do 30 s), návrat vlastní
  vlajky 20, sestřel 10 / nosiče 30, +10 do 80 m od vlastní vlajky, asistence
  u sestřelu 5 (zásah cíle v posledních 10 s), výdrž 5 obráncům do 80 m každých
  30 s, kdy je vlajka doma a soupeř do 100 m. Body za pancíř, opravy, pláty
  a průraz přijdou s M6. Body platí i v Přestřelce (sestřely).
- **Tabulka** řadí podle bodů (sloupce Body, Vlajky, Sestřely, Smrti), na konci
  zápasu i **nejlepší stavitel, ženista a běžec** = hráč s nejvíc body v roli
  (ponorka, 6DoF, stíhačka), ve které naposled vzlétl.
- **Identita:** `POST /hello` vrátí `{pid, tok}`: UUID a HMAC-SHA256 tokenu
  klíčem serveru (`src/net/identity.ts`). Klíč vznikne při prvním volání
  v úložišti objektu `Lobby`, žádný ruční secret. Klient si identitu uloží
  do localStorage (zvlášť pro každý server) a posílá ji v `hello`. Žádné účty.
- **Výsledky:** na konci zápasu místnost pošle lobby `MatchResult` (jen hráči
  s identitou). Lobby ověří tokeny (podvržené zahodí) a jednou dávkou zapíše
  do D1 `matches`, `players`, `match_players` (tabulky z plánu §4.5, vzniknou
  samy při prvním zápisu). Klient do D1 nikdy nepíše. Bez vazby `DB` nebo při
  chybě D1 se hraje dál, výsledek se jen nezapíše.
- **Žebříček:** `GET /top?mode=ctf|siege|fight&week=1` — součet bodů ze zápasů
  s aspoň 4 hráči (celkově, nebo za 7 dní), 20 řádků, lobby ho drží 60 s
  v paměti. Obrazovka žebříčků ve hře viz M7, část 3.
- **Databáze:** vazba `DB` v `server/wrangler.jsonc` bez `database_id`; wrangler
  ji při prvním nasazení založí sám (jméno `babylonwars`). Token proto
  potřebuje i oprávnění **D1: Edit**. Lokálně (`wrangler dev`) je D1 v souboru.

## Opevnění: pancíř a stavěč (M6, část 1)

- **Pancíř** je node ve třech úrovních (`dw:armor_3` → `_2` → `_1` → vzduch),
  textury dělá `scripts/armor-textures.ts` (pak `npm run textures`). Kanón ho
  neprostřelí (jen jiskry) a krátery ho obcházejí.
- **Nástroje podle role** v zápase o vlajku: stavitel (ponorka) kanón + stavěč,
  ženista (6DoF) kanón + vrták, běžec (stíhačka) jen kanón. Mimo něj mají
  všichni kanón a vrták, ponorka bez místnosti i stavěč.
- **Stavěč:** plát 3×3×1 kolmo na převažující osu pohledu, v buňce před
  zasaženou plochou terénu nebo celého pancíře (do 14 m, jinak „není k čemu
  přichytit“). Mířením na poškozený pancíř (do 2 m od zásahu) ho opraví (půl
  plátu); na celý pancíř přidá další plát (druhá vrstva, záplata přes díru).
  Zásobník 12, +1 za 2,5 s.
- **Pravidla stavby** (klient hlásí, místnost rozhoduje): do 80 m od vlastní
  vlajky, ne blíž než 5 m k ní a 12 m ke spawnu, 400 plátů na tým a kolo,
  v prodloužení se nestaví. Hodnoty mají jediný zdroj `BUILD` v `src/sim/build.ts`.
- **Vrták** do pancíře nedělá tunel, jen sníží úroveň buněk do 1,5 m.
  V zápase o vlajku smí jen ženista a vlastní pancíř nerozbije.
- **Log úprav:** nové operace `PLATE`, `DEGRADE`, `REPAIR` a `DECAY`
  (`src/net/edits.ts`). Na jejich pořadí záleží, proto je i autor použije až
  v pořadí logu (čeká na potvrzení, ~1 RTT). Kopání pancíř obchází a plát
  přepíše cokoli kromě pancíře, takže kopání dál nezávisí na pořadí.
- **Rozpad:** místnost (autor 0) smaže pancíř na začátku zápasu o vlajku
  a ve druhém kole Obléhání; v prodloužení CTF ho každých 20 s oslabí o úroveň.
- **Body** (`PTS`): pohlcené zásahy vrtáku 5 za každých 10 (strop 150),
  oprava 2 za plát (9 úrovní), zničený plát soupeře 4 (9 buněk). Místnost
  drží vlastní mapu pancíře zápasu, ze které body počítá.
- **Protokol** 9 (nové druhy operací).

## Radar, věž a léčení (M6, část 2)

- **Radar na dohled:** v zápase o vlajku je soupeř na radaru a mapě, jen když
  je do 250 m od živé lodi mého týmu nebo do 300 m od naší radarové věže
  (`inSight` v `src/sim/build.ts`). Počítá to klient, místnost pozice dál
  posílá všem (jako ostatní meze, viz podvádění v plánu §10).
- **Radarová věž:** třetí nástroj stavitele. Jedna na tým, stojí 4 pláty,
  platí pro ni pravidla stavby, v prodloužení se nestaví. Trup 60, zásahy
  hlásí střelec (`thit`, kontrola dostřelu a kadence jako u lodí), za zničení
  20 bodů. Druhé kolo Obléhání věže smaže. Věž nemá kolizi.
- **Léčení:** stavitel každou sekundu léčí živé spoluhráče do 15 m o 5 bodů
  trupu, nejvýš do plného trupu role; 1 bod za každých 10 bodů trupu.
- **Náhled stavby:** průhledný kvádr plátu nebo věže tam, kam stavěč míří,
  zelený, když stavět smí, červený, když ne.
- **Protokol** 10 (`tower`, `thit`, věže v `FlagGame`).

## Průraz a měření opevnění (M6, část 3)

- **Body za průraz** (náhrada „prvního průrazu do komnaty s vlajkou“ z plánu
  §8; aréna komnatu nemá): ženista, který jako první v kole rozbije buňku
  pancíře soupeře až na vzduch, dostane `PTS.BREACH` = 25 a všichni hlášku
  „X prorazil pevnost“ (událost `breach`). Každý tým má jednu pevnost (všechen
  jeho pancíř leží do 80 m od jeho vlajky), takže v Obléhání je průraz jeden
  za kolo, v CTF jeden na každou pevnost za zápas. Druhé kolo počítá znovu.
- **Protokol** 11 (událost `breach`).
- **Měření** (`scripts/fortify-bench.ts`, meze hlídá `test/fortify.test.ts`):
  stěna 9×9 ze dvou vrstev pancíře na skále, ženista 20 m před ní drží
  spoušť, dokud je co pálit, a míří s rozptylem (náhodný bod v kruhu kolem
  středu díry), stavitel 8 m před ní volí zásah, který nejvíc doplní chybějící
  pancíř. Kód hry: `Weapons`, `degradeOp`, `aimBuild`, `plateOp`, `repairOp`,
  průlet lodi tažená koule `SHIP_RADIUS`. Výsledky (medián z 20 běhů, souboje
  z 10; cooldown stavěče už 1 s):

  | Měření | Rozptyl 1,5 m | Rozptyl 2,5 m |
  |---|---|---|
  | Průraz 1 vrstvy (výstřelů; nádrž = 20) | 29 | 19 |
  | Průraz 2 vrstev (výstřelů / čas s nabíjením) | 27 / 12,7 s | 27 / 12,7 s |
  | Oprava díry, plný zásobník (zavřeno / 2 plné vrstvy) | 2,1 / 8,0 s | 2,1 / 11,0 s |
  | Oprava díry, prázdný zásobník | 8,3 / 16,5 s | 10,8 / 27,8 s |
  | 1 ženista proti staviteli, průraz do 60 s | 1/10 | 0/10 |
  | 2 ženisté proti staviteli | 7/10 | 8/10 |
  | 3 ženisté proti staviteli | 10/10 | 10/10 |

  S rozptylem pod 1 m díra zůstane úzká (kulky proletí otvorem) a průraz
  trvá 3–4 nádrže; ženista musí nosem kroužit.

- **Co z toho plyne:** jedna vrstva padne do jedné nádrže (při rozptylu 2–2,5 m), dvě potřebují
  o čtvrtinu až třetinu víc, takže průraz osamělého ženisty trvá i s
  nabíjením ~12 s; dva ženisté to stihnou v jedné dávce. Díru zacelí stavitel
  s plným zásobníkem za 8–11 s, s prázdným za 16–28 s (cíl ~15 s leží mezi).
  Jeden ženista proti staviteli skoro nikdy neprorazí, dva většinou ano, tři
  vždy: cíl „obrana vyhraje jeden na jednoho, útok ve dvou ne“ platí.
  **Změna konstanty:** `BUILD.COOLDOWN` 0,35 → 1 s. S 0,35 s zacelil stavitel
  díru za 3 s a proti dvěma ženistům držel v 7–8 z 10 soubojů. Trvalé tempo
  stavby se nemění (dává ho zásobník, +1 plát za 2,5 s), jen dávka 12 plátů
  trvá 12 s místo 4 s. Stavitel v měření je dokonalý (vidí celou stěnu, nikdo
  na něj nestřílí), ve hře bude slabší.
- **Co měření nepokrývá:** deset zápasů Obléhání. Bot proti botům je
  v M7 (níže, „Obléhání bot proti botům“): útočníci nedonesli ani jednou,
  takže akceptaci „útočníci donesou vlajku aspoň ve 3 a nejvýš v 7 z 10“
  je dál nutné ověřit hraním (stačí 2 na 2, `/siege nobots`).

## Boti, odveta a hra proti botům (M7, část 1)

- **Kde běží:** v místnosti (`RoomCore`, mozek v `src/net/room-bots.ts`), ne
  u klienta. Vidí je všichni stejně, i pozdní příchozí, a nestojí žádnou
  příchozí zprávu: stav botů místnost rozesílá 10× za sekundu jako snímek
  (odchozí zprávy se neúčtují). Dokud v místnosti hrají boti, objekt tiká
  `setInterval` po 100 ms (při zápasu nespí ani bez nich); bez botů žádný časovač.
  Hráč v místnosti s boty posílá stav jako s lidmi (10 zpráv/s), rozpočet
  z §2.2 se nemění: boti jsou „zdarma“, platí se jen za hráče.
- **Doplnění týmů:** tlačítka Přestřelka, Obléhání a CTF a příkazy `/fight`,
  `/siege`, `/ctf` zakládají zápas s boty (`bots: true` ve zprávě); `/siege
  nobots` (stejně `fight`, `ctf`) bez nich. Boti doplní oba týmy do 3 lodí
  (víc hráčů → víc míst, nejvýš polovina hráčů na tým). Pozdní příchozí
  vezme místo botovi (z týmu s víc boty, ne nosiči vlajky), odchozího hráče
  nahradí bot. Když odejde poslední hráč, zápas s boty zmizí bez výsledku.
  Boti nejsou v `count` (lobby, strop 8 hráčů), nejsou správci monster,
  nevyřazují se jako nečinní a nejdou do výsledků v D1 ani do počtu hráčů
  zápasu pro žebříček. Id botů od 1000, jména „Bot Rex“ atd.
- **Hra sám:** bez místnosti tlačítko zápasu založí soukromou místnost
  (odkaz v adrese jako u pozvánky) a zápas pustí po připojení. První zápas
  proti botům tedy nepotřebuje kamaráda, jen server místností.
- **Role** podle úlohy týmu (`lineup`), bot bere místa, která nemají hráči
  (platí od dalšího návratu do hry jako u hráčů):
  - obránci Obléhání: stavitel, běžec, ženista; útočníci: dva ženisté a běžec;
    CTF: ženista, stavitel, běžec; Přestřelka: stíhačky a 6DoF.
  - **stavitel** staví krychli z plátů 5 buněk kolem vlastní vlajky (strana
    k soupeři první, pak vrch, boky, zadní strana, nakonec druhá vrstva
    na straně k soupeři; stěny dolů k terénu), pláty jen podle `buildRule`,
    zásobník a cooldown jako hráč; chybějící pancíř nahradí plátem, poškozený
    opraví. Léčí spoluhráče do 15 m (stejné pravidlo místnosti).
  - **ženista** útočí: sraz 220 m před pevností (počká na živé spoluhráče,
    nejdéle 15 s), pak vrtá stěnu k soupeři s rozptylem 2 m (nádrž a nabíjení
    jako `Weapons`), ale jen když u vlajky je nejvýš jeden obránce nebo víc
    útočníků než obránců; jinak střílí. Volnou cestou (díra, nedostavěná
    strana) vletí pro vlajku, ven stejnou cestou (zavřenou si najde jinou nebo
    provrtá) a venku přihraje vlajku stíhačce do 45 m.
  - **běžec** (stíhačka) loví obránce u pevnosti, sbírá upuštěnou vlajku,
    letí k nosiči (chytá přihrávku); do uzavřené pevnosti nevlétá.
  - **obránci** krouží kolem vlajky, střílí útočníky do 160 m, honí nosiče
    a dotekem vracejí upuštěnou vlajku.
- **Zjednodušení** (místnost nemá voxelový svět): let je bod s rychlostí role
  (`CLASSES`, s vlajkou `carry`, bez boostu) a omezenou rychlostí otáčení;
  terén jen z profilu ostrovů (`islandColumnTop`, bez děr po palbě), přes
  terén přelétá s výhledem dopředu. Pancíř zná z mapy pancíře zápasu:
  neproletí ho (koule 2 m), pevnost obletí shora. Kanón: soupeř v kuželu
  ±13° do 220 m, zásah s pravděpodobností 0,4 z blízka až 0,08 na hranici
  (×0,6 proti lodi nad 30 m/s); pancíř mezi nimi střelu zastaví, terén ne.
  Zásahy jdou stejnou kontrolou jako od hráčů (`hit`: dostřel, kadence,
  ochrana po spawnu, výkrut). Kanón botů nekope krátery.
- **Odveta:** po konci zápasu má tabulka tlačítko „Ještě jednou“ (a `/again`).
  Místnost počítá hlasy (`vote`, n z potřeby) a při nadpoloviční většině
  hráčů hned (bez 15s pauzy) pustí stejný mód, stejné týmy hráčů (noví
  do menšího) a znovu boty, pokud byli. Tabulka vydrží 20 s, při hlasování déle.
- **Protokol** 12 (`bots` ve `fight`/`siege`/`ctf`, `rematch`, `vote`, `bot` v `join`).

### Obléhání bot proti botům (akceptace M6)

`npx tsx scripts/bot-siege.ts [zápasů] [první seed]` odehraje Obléhání 3 na 3
jen s boty v `RoomCore` s falešnými hodinami (zápas ~1 s CPU) a vypíše
donesení, sebrání, průrazy a sestřely. Kouřový test je v `test/bots.test.ts`.

Výsledek (seedy 1–10, 3 na 3): **útočníci nedonesli vlajku ani jednou
(0 z 20 kol)**. Každé kolo stavitel postaví pevnost z desítek plátů, ženisté ji
prorazí (průraz v 19 z 20 kol), vlajku seberou 0–5× za zápas, ale nosič
(6DoF s vlajkou 22 m/s) padne do pár sekund, dřív než přihraje nebo doletí
(700–1 000 m domů). Útočníci umírají 1,7–3× častěji než obránci: obránci mají
spawn ~250 m od vlajky (útočníci ~1 000 m), léčení stavitele a kryt pancíře.
Kontroly: bez střelby (zásah 0) útočníci donesou ve 4 z 8 kol, takže cesta
pro vlajku a domů funguje; v CTF (stejní boti) padají body v 4 z 5 zápasů.

**Co z toho plyne:** boti akceptaci M6 nenahrazují. Ukazují, že se stejně
šikovnými hráči na obou stranách obrana Obléhání vyhrává přestřelku, ne že
je pevnost neprorazitelná (průraz je skoro vždy). Jestli tomu tak je i mezi
lidmi, musí ukázat hraní; kdyby ano, kandidáti na úpravu jsou spawn útočníků
blíž, delší vlny obránců nebo slabší léčení, ne pancíř. Mozek botů je
jednoduchý (žádný boost, uhýbání ani krytí za terénem), proto čísla ber jako
odhad, ne měření pravidel.

## Obrana ostrova: monstra s životy (M7, část 2)

- **Mód** (plán §6, PvE, 1–4 hráči, coop): všichni v týmu 1 brání **jádro
  ostrova** = místo vlajky týmu 1 v aréně (`pickArena`, vrchol ostrova). Monstra
  přilétají ve vlnách z okraje (550 m od jádra, oblouk ±63° kolem směru
  k ostrovu týmu 2) a útočí na jádro. Konec, když jádro padne (trup 600), nebo
  po 40 minutách. Skóre zápasu = `[odražené vlny, sestřelená monstra]`.
  Začátek `{t:'defense', bots}` jako u ostatních módů; s boty je tým doplněn
  do 3 lodí (sestava stíhačka, 6DoF, stavitel, stíhačka).
- **Monstra počítá místnost** (`src/net/room-mobs.ts`, krok v `RoomCore.tick`):
  životy, let (bod s rychlostí nad profilem terénu jako boti) a útok. Klientům
  je posílá 5× za sekundu jako `MSG_MOBS` (stejný formát jako monstra správce;
  i prázdný snímek, ať zmizelá zmizí). Tvory správce místnost během Obrany
  nepřeposílá. Objekt při Obraně tiká i bez botů.
- **Druhy** (`MOB_KINDS`, vzhled z `creatures.ts`):

  | Druh | Vzhled | Životy | Rychlost | Jádro /s | Lodě /s (dosah, doslech) | Body |
  |---|---|---|---|---|---|---|
  | medúza | jelly | 16 | 9 | 3 | – | 5 |
  | drak | 5 živlů | 40 | 15 | 5 | 8 (30 m, 80 m) | 10 |
  | červ | worm | 70 | 10 | 10 | – | 15 |
  | boss | kamenný strážce | 400 | 6 | 25 | 12 (40 m, 60 m) | 60 |

- **Vlny** (`waveList`, `DEF`): první 15 s po začátku, další 12 s po odražení
  předchozí; monstra se rodí po 1,2 s, nejvýš 40 naráz. Vlna 1 má 4 monstra
  (medúzy a drak), každá další o 2 víc (víc obránců než 3 → úměrně víc), od 3.
  červi, od 4. víc draků, v každé 5. boss. S vlnou rostou životy (+12 %),
  poškození (+8 %) a rychlost (+3 %, nejvýš ×1,5).
- **Útok:** monstrum do 18 m od jádra mu ubírá trup; drak a boss se cestou
  pustí do nejbližší lodi v doslechu (mimo ochranu po spawnu) a pronásledují
  ji do dvojnásobku doslechu. Poškození lodí jde stejnou cestou jako náraz
  (`hp`, `kill` s `by: 0`), respawn ve vlnách jako v ostatních módech.
- **Zásahy:** střelec hlásí `{t:'mhit', id, w}`, místnost ověří jako u lodí:
  Obrana běží, střelec žije, monstrum existuje, vzdálenost od posledního stavu
  střelce nejvýš 380 m, kadence (žetony zásahů). Výsledek `{t:'mhp', id, hp, by}`
  všem (0 = sestřel). Body: sestřel podle druhu, asistence 5 (zásah do 10 s),
  odražená vlna 20 každému obránci (`PTS.WAVE`). Trup jádra chodí `{t:'core', hp}`
  nejvýš 2× za sekundu, události vlny ve `fight` (`wave`, `cleared`, `coreDown`).
- **Hráč sám v místnosti** posílá při Obraně stav jako s ostatními
  (`RoomClient.roomMobs`): bez něj by místnost nevěděla, kde je (útok monster,
  kontrola zásahů).
- **Výsledky** jdou do D1 s módem `defense` (žebříček `GET /top?mode=defense`).
- **Protokol** 13 (`defense`, `mhit`, `mhp`, `core`, `def` ve `fight` a `end`).
- **Ve hře:** tlačítko „Obrana“ nebo `/defense` (`/defense nobots` bez botů);
  bez místnosti založí soukromou jako ostatní módy, takže jde hrát i sám.
  Spawn u ostrova týmu 1 na odvrácené straně. Monstra se kreslí ze snímků
  místnosti (i u správce, `NetSession.localMonsters`), vlastní střely proti
  nim (hlava a články, úsečka letu za snímek) hlásí `mhit`, potvrzený zásah
  rozsvítí zaměřovač, sestřel = výbuch a řádek v přehledu.
- **HUD:** lišta „Obrana ostrova · Vlna N · monster K · jádro hp/600“ (mezi
  vlnami odpočet další), značka JÁDRO s procenty trupu a jádro na radaru,
  hlášky vlny („Vlna N — monstra letí!“, „odražena“, „Jádro padlo!“) a nejvýš
  jednou za 10 s „Monstra útočí na jádro!“. Na konci tabulka „Vydrželi jste
  N vln“ s body, sestřely a smrtmi a tlačítko odvety.
- **Monstra ve volném letu** zůstávají kulisy (počítá je správce, ne místnost).

### Obrana ostrova bot proti monstrům

`npx tsx scripts/bot-defense.ts [zápasů] [první seed] [max vln]` odehraje Obranu
se 3 boty obránci v `RoomCore` s falešnými hodinami (zápas ~0,2 s CPU) a vypíše
pro každou vlnu počet monster, jejich životy, dobu, ztrátu trupu jádra a smrti.
Mez hlídá `test/defense.test.ts` (aspoň 3 vlny, životy vln rostou).

Výsledek (seedy 1–10): boti odrazí **7–9 vln (medián 8)**, zápas trvá ~8 minut.
Vlny 1–4 (4–10 monster) odrazí za 37–50 s bez ztráty trupu jádra, boss ve
vlně 5 zdrží na 64–86 s. Od vlny 8–10 (18+ monster, ~1 300 životů) monstra
dolétnou k jádru rychleji, než je boti sestřelí, a jádro padne během jedné
vlny. Obtížnost tedy roste plynule a zlom je kolem 8. vlny pro 3 lodě.

## Denní výzva a duchové (M7, část 3)

- **Výzva dne** (`src/net/daily.ts`): den = datum UTC. Z data plyne seed světa,
  sůl trati a směr startu od domovského ostrova, takže všichni létají stejný
  svět i stejnou trať se zajícem. Tlačítko „Denní výzva“ na úvodní obrazovce
  nebo `/daily`: hra se znovu načte do světa dne (`?seed=…&daily=YYYY-MM-DD`,
  bez místnosti) a jízda začne prvním gestem. Výzva je sólo; `/daily` = další
  pokus, `/race stop` ji zruší.
- **Výsledek:** `POST /daily` (identita z `/hello`, jméno, den, čas,
  checkpointy, duch). Server hrubě kontroluje (celá trať, 20 s – 20 min, den
  dnes nebo včera do 15 min po půlnoci) a zapíše **jeden řádek na hráče a den**
  do D1 `daily_results`: nejlepší čas, počet pokusů a ducha nejlepší jízdy.
  Horší pokus jen zvýší počet pokusů. Odpověď: nejlepší čas a pořadí dne.
  Zápisy hlídá limit 20 za hodinu na hráče.
- **Žebříček dne:** `GET /daily?day=` — 20 nejrychlejších (jméno, čas, pokusy),
  lobby ho drží 60 s v paměti, lepší čas ho zneplatní.
- **Duch** (`src/sim/ghost.ts`): pozice lodi každých 0,25 s, první bod jako
  float32, dál rozdíly v decimetrech (int16); 20 min ≈ 28 kB, minuta ≈ 1,5 kB.
  `GET /ghost?day=` vrátí ducha nejlepší jízdy dne a hra ho přehraje podle
  času závodu jako průhlednou modrou stíhačku. Server ducha uloží, jen když jde
  přečíst a délkou sedí k času; jinak uloží jen čas.
- **Proč D1 a ne R2:** plán počítal s R2, ale R2 potřebuje bucket založený
  v účtu (a zapnutí R2 v dashboardu). Duch je malý, proto leží v D1 vedle
  výsledku (sloupec `ghost`, base64) a nic se ručně nezakládá. Kdyby duchů
  bylo moc (5 GB D1), přesun do R2 = binding `GHOSTS` a klíč `day/pid`.
- **Limit dotazů:** `/top`, `/daily` a `/ghost` mají v lobby limit 30 dotazů
  za minutu na IP adresu (`NET.READS_PER_MIN`, `src/net/limits.ts`; pak 429).
  Klient se ptá jen při otevřeném žebříčku nebo startu výzvy.
- **Tabulky D1** vznikají samy (`SCHEMA` v `server/src/index.ts`, `CREATE …
  IF NOT EXISTS` při prvním dotazu lobby), stejně jako u M5; ruční migrace
  nejsou potřeba.

## Obrazovka žebříčků a `!join` na Twitchi (M7, část 3)

- **Žebříčky:** tlačítko „Žebříčky“ na úvodní obrazovce, „Top“ v menu nebo
  `/top`. Záložky Denní (dnes / včera, `GET /daily`), Přestřelka, Obléhání,
  CTF, Obrana (7 dní / celkem, `GET /top`). Klient drží každou odpověď minutu
  v paměti a ptá se jen při otevřené obrazovce; server má cache 60 s a limit
  30 dotazů za minutu na adresu. Žebříček společného `/race` v místnosti
  v D1 není (trať je pokaždé jiná); časy závodu se porovnávají v denní výzvě.
- **`!join`:** `chatbridge` čte chat Twitche anonymně a do chatu psát neumí,
  takže hra odkaz do chatu neposílá. Místo toho, když divák napíše `!join`,
  hra (s nastaveným `/bridge`) otevře místnost pro diváky: bez místnosti
  založí veřejnou, v soukromé místnosti ji zveřejní zprávou `open` (protokol 14).
  Zároveň v rohu obrazovky na 60 s ukáže **kód, odkaz a QR**, které diváci
  vidí ve streamu. Místnost je pak i v seznamu her a v „Hrát spolu“.
  Víc `!join` naráz = jedna pozvánka (20 s), `/chatoff` vypne i `!join`.
- **Nastavení u streamera** (jen konfigurace chatbridge, žádný kód ani token):
  do `actions` v jeho configu přidat

  ```yaml
  - name: join
    aliases: ["!join", "!hraj"]
    type: effect
    params: { effect: "join" }
    ttl: 0
    weight: 0
  ```

- **Odkaz přímo do chatu** by potřeboval účet bota na Twitchi a jeho OAuth
  token v chatbridge (zápis přes IRC). To je rozhodnutí vlastníka; hra se
  kvůli tomu měnit nemusí.

## Data v EU a doba uchování (M8)

- **Durable Objects** (místnosti i lobby) běží v jurisdikci **EU**:
  `env.ROOMS.jurisdiction('eu').idFromName(kód)` v `server/src/index.ts`, řídí
  to proměnná `DO_JURISDICTION` = `eu` ve `wrangler.jsonc`. Jurisdikce mění id
  objektu, takže ji za provozu neměň (místnosti by začaly znovu a lobby by
  ztratilo klíč identit = všem hráčům neplatné tokeny). Lokální workerd
  jurisdikce neumí, proto `npm run dev` spouští `--var DO_JURISDICTION:off`.
- **D1** má jurisdikci **EU** (`"jurisdiction": "eu"` u `d1_databases`). Jde
  nastavit **jen při založení databáze** a později změnit nejde; wrangler ji
  při prvním nasazení založí sám právě s ní. Kdybys ji zakládal ručně:
  `npx wrangler d1 create babylonwars --jurisdiction=eu` a vrácené
  `database_id` doplň do `wrangler.jsonc`. Kontrola po založení: dashboard →
  D1 → `babylonwars` → Jurisdiction `eu`. Location hint (`weur`) je jen
  přání, ne záruka, a vedle jurisdikce se ignoruje.
- Samotný Worker (příjem spojení) běží na celé síti Cloudflare; jurisdikce
  hlídá, kde objekty a databáze běží a ukládají data.
- **Doba uchování** (`RETAIN` v `server/src/index.ts`, slibují ji
  [zásady soukromí](../public/privacy.html)): zápasy, výsledky denní výzvy
  a hráči 12 měsíců od posledního zápisu, duchové 30 dní. Úklid spustí lobby
  nejvýš jednou denně po zápisu výsledku.
- **Jméno hráče** je jen vygenerované „Pilot NN“ (`cleanName` v
  `src/net/protocol.ts`, jiné místnost i D1 nahradí „Pilot“): žádný volný text
  od hráčů, na tom stojí zásady soukromí i věkové hodnocení (`docs/release.md`).

## První nasazení (ruční kroky v účtu)

1. Účet Cloudflare (free plán stačí). V dashboardu **Workers & Pages** jednou
   otevři přehled, ať se založí subdoména `<něco>.workers.dev`.
2. **API token:** My Profile → API Tokens → Create Token → šablona
   **Edit Cloudflare Workers** → přidej oprávnění **Account · D1 · Edit**
   (výsledky zápasů) → účet vyber svůj → vytvořit.
3. **Account ID:** dashboard → Workers & Pages → pravý sloupec.
4. Secrets do repa (hodnoty zadáš sám, do chatu je nepiš):

   ```sh
   gh secret set CLOUDFLARE_API_TOKEN
   gh secret set CLOUDFLARE_ACCOUNT_ID
   ```

5. Nasazení: Actions → **Rooms** → Run workflow (dál se nasazuje samo při změně
   `server/` nebo `src/net/` na `main`). První nasazení založí D1 `babylonwars`
   v jurisdikci EU ([Data v EU](#data-v-eu-a-doba-uchování-m8)); zkontroluj
   v dashboardu, že má Jurisdiction `eu`. Na konci logu je adresa
   `https://babylonwars-rooms.<subdoména>.workers.dev`; `…/health` vrací `ok`.
6. Adresu dej hře jako repo variable (veřejná, není to tajemství) a znovu
   pusť Pages:

   ```sh
   gh variable set ROOMS_URL --body wss://babylonwars-rooms.<subdoména>.workers.dev
   gh workflow run Pages
   ```

Bez kroků 4–6 hra běží jako dosud a `/room` napíše, že server chybí.

Ručně z vlastního počítače (místo GitHub Actions): `cd server && npm ci &&
npx wrangler login && npm run deploy`.

## Vývoj

```sh
cd server && npm ci && npm run dev        # ws://127.0.0.1:8787
# hra: npm run dev, pak http://localhost:5173/?rooms=ws://127.0.0.1:8787&room=ABCDE
```

Povolené originy (odkud se smí hra připojit) jsou v `server/wrangler.jsonc`
(`ALLOWED_ORIGINS`): Pages, Capacitor iOS a Android, vývojové porty.

## Limity a brána M1

Free plán Durable Objects: 100 000 požadavků denně (20 příchozích zpráv =
1 požadavek, odchozí zdarma), 13 000 GB-s denně; reset o půlnoci UTC. Odhad:
~55 hráčo-hodin denně. Po vyčerpání místnosti do půlnoci nefungují, hra pro
jednoho ano. Brána M1: 4 zařízení 10 minut, pak porovnat počet požadavků
v dashboardu (Workers & Pages → babylonwars-rooms → Metrics) s odhadem
(4 hráči × 10 zpráv/s × 600 s ÷ 20 ≈ 1 200 požadavků + připojení a pingy).
V přehledu výkonu ve hře (nastavení → statistiky) je řádek místnosti:
odezva, zpoždění kreslení a přenesená data.
