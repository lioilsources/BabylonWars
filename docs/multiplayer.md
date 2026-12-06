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

## První nasazení (ruční kroky v účtu)

1. Účet Cloudflare (free plán stačí). V dashboardu **Workers & Pages** jednou
   otevři přehled, ať se založí subdoména `<něco>.workers.dev`.
2. **API token:** My Profile → API Tokens → Create Token → šablona
   **Edit Cloudflare Workers** → účet vyber svůj → vytvořit.
3. **Account ID:** dashboard → Workers & Pages → pravý sloupec.
4. Secrets do repa (hodnoty zadáš sám, do chatu je nepiš):

   ```sh
   gh secret set CLOUDFLARE_API_TOKEN
   gh secret set CLOUDFLARE_ACCOUNT_ID
   ```

5. Nasazení: Actions → **Rooms** → Run workflow (dál se nasazuje samo při změně
   `server/` nebo `src/net/` na `main`). Na konci logu je adresa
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
