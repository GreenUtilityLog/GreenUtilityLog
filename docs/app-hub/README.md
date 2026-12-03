# Aanmelding bij de VeChain App Hub

VeWorld blokkeert op mainnet apps die niet in de [VeChain App Hub](https://github.com/vechain/app-hub)
staan ("Aplicación no verificada", met een knop om naar testnet te wisselen; gemeld op 3 december 2026).
De aanmelding gaat via een pull request in `vechain/app-hub`, vanaf het GitHub-account van de eigenaar.

Klaar in deze map, precies zoals de App Hub het wil (één app per aanmelding, logo 512×512 PNG zonder
reclame, app draait op mainnet):

```
apps/io.github.greenutilitylog/
  manifest.json
  logo.png
```

## Indienen (in de browser)

1. Open https://github.com/vechain/app-hub en klik **Fork** → **Create fork**.
2. In je fork: **Add file → Upload files**. Sleep de map `apps/io.github.greenutilitylog`
   (met `manifest.json` en `logo.png`) erin, zodat de bestanden in `apps/io.github.greenutilitylog/` komen.
3. Kies onderaan **Create a new branch** (bijvoorbeeld `add-green-utility-log`) en **Propose changes**.
4. **Create pull request** naar `vechain/app-hub` (`master`). Titel: `Add Green Utility Log`.
   In de beschrijving: wat de app doet, de VeBetterDAO-app-ID uit `manifest.json`, en dat hij live is op mainnet.
5. De beheerders kunnen om aanpassingen vragen in de pull request.

Velden in `manifest.json` (uit de App Hub-README): `name`, `href`, `desc`, `category` (één van
collectibles, defi, games, marketplaces, sustainability, utilities), `tags`, `isVeWorldSupported`,
en optioneel `repo`, `contracts` (kleine letters) en `veBetterDaoId`. Geen veld leeg laten.
