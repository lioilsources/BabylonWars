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
