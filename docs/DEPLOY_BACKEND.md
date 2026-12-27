# De server opnieuw opzetten

De server (`server/`) controleert elke meterstand en betaalt de B3TR uit. Hij draait op
Render, service `greenutilitylog-rewards`, en rolt vanzelf uit na elke wijziging in
`server/` op `main`, zodra de tests in GitHub groen zijn. Dit document is er voor als hij
ooit opnieuw moet worden opgezet. Hoe hij live is gegaan en de noodstop staan in
[`MAINNET.md`](MAINNET.md).

> ⚠️ De sleutel van de distributor-wallet staat **alleen** in Render → Environment. Nooit in
> git, een chat of een mail. Gebruik een aparte wallet met alleen wat VTHO, nooit je eigen.

## 1. Op VeBetterDAO (https://governance.vebetterdao.org)
1. De app is geregistreerd; de App ID staat in `src/App.jsx` (`VEBETTER_APP_ID`) en is op de
   server hetzelfde.
2. De server-wallet heeft de rol **reward distributor** voor de app.
3. Er zit B3TR in de beloningspot, en de server-wallet heeft VTHO voor de transactiekosten.

## 2. Op Render
1. **New → Blueprint** en kies deze repo; Render leest `server/render.yaml`.
2. Vul onder **Environment** de sleutels in. De tabel met alle waarden voor mainnet staat in
   [`MAINNET.md`](MAINNET.md) (stap 5b); elke instelling met uitleg en standaardwaarde in
   [`server/env.example`](../server/env.example). Zonder `ANTHROPIC_API_KEY` (de fotocontrole)
   en `CERT_DOMAINS` start de server op mainnet niet.
3. Zet `UPSTASH_REDIS_REST_URL` en `UPSTASH_REDIS_REST_TOKEN`. Zonder die twee is alles wat de
   server onthoudt (meters, startpunten, wachttijden) weg bij elke nieuwe uitrol.
4. Laat **Auto-Deploy** op "After CI Checks Pass" staan.

Een andere host kan ook: `server/Dockerfile`, met dezelfde instellingen.

## 3. De app naar de server laten wijzen
Het netwerk en het adres van de server zijn instellingen van de build, in
`.github/workflows/deploy.yml` (`VITE_NETWORK`, `VITE_REWARD_API`). In de code zelf staat niets
om aan te passen.

## 4. Controleren
1. Open `<server-adres>/health`: `network` is `mainnet`, `distributor` is de server-wallet.
2. Start in GitHub → Actions de workflow **watchdog**: geen fouten of waarschuwingen.
3. Stuur een stand in; de transactie staat op https://explore.vechain.org.
