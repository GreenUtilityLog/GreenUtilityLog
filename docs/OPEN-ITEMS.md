# Openstaande punten

De vaste lijst van wat nog moet, uit de audits (code, ontwerp, server) en uit
gesprekken. Bijgewerkt bij elke PR die een punt afrondt: afgevinkt = klaar, met
het PR-nummer erbij. Nieuwe punten komen onderaan hun groep.

Laatst bijgewerkt: 2026-12-22.

## Ronde 1 — vóór mainnet (veiligheid en geld) ✅
- [x] Opslag in delen, zodat één grote waarde niet alle uitbetalingen stillegt; invoer begrensd (#144)
- [x] Decimale komma; dubbeltarief offline en fotocontrole per telwerk (#145)
- [x] Mainnet start niet zonder AI-fotocontrole en `CERT_DOMAINS`; geen uitbetaling vóór bevestigde chain (#146)
- [x] `npm audit fix` server, logregel per uitbetaling, watchdog elk uur, Dockerfile (#147)

## Ronde 2 — eerste indruk ✅
- [x] Deelafbeelding (`docs/og-image.png`): kaart met logo, naam en slogan (#148)
- [x] Connect Wallet-knop: lichte knop op de donkere schermen, ook in de intro (#148)
- [x] Donkere modus: tutorialtitels, tekst op groene vlakken, kalender (`bgAlt`), logotegel (#148)
- [x] Bijsnijdscherm boven de menubalk (portal naar `document.body`, ondoorzichtig) (#148)
- [x] Eerste gebruik: "Log your first reading" op Home; registratietekst kort; "baseline" → startpunt (#148)

## Media voor X ✅
- [x] Acht bewegende banners (MP4 + GIF): meter, kiemplant, week, P1-landen, DACH, Noorden, VS/Canada, zondagsvraag (#149)
- [x] Deellinks met elk een eigen voorbeeldkaart: `…/GreenUtilityLog/share/<naam>.html` (#149)
- [x] Opnieuw maken of een nieuwe zondagsvraag: `node brand/animated/render.cjs sunday --q="…"` (#149)
- [x] Stemdag-banner (`vote`): een vinkje op een stembriefje, het briefje valt in de stembus, dan "Vote for Green Utility Log"; deellink `…/share/vote.html` (6 december, #257)

## Ronde 3 — afwerking ontwerp
- [x] Knoppen minimaal 44 px (wallet-knop, help, dubbeltarief-vinkje, Sluiten, Retake); taalkeuze 36 px (#150)
- [x] Invoervelden 16 px (iPhone zoomt nu in) en zichtbare focusrand (`:focus-visible`) (#148, #150)
- [x] Formuliercontrast: randen, placeholders, foutkleur, "pending"-label (#150)
- [ ] Vaste lettergroottes (12/14/16/20/28/40) en kleuren als tokens — kleinste tekst (9–9,5 px) al naar 10,5 px (#153)
- [x] Datums overal hetzelfde (`Intl.DateTimeFormat`, `fmtDay`) (#150)
- [x] Geschiedenis: beloning als hoofdgetal, verbruik in de titel, meternummer kort (#153)
- [x] Offline-melding als balk met uitleg in plaats van een rood stipje (#150)
- [x] Computer: QR-code naar de app i.p.v. een actieve fotoknop die niets kan (#151)
- [x] Klassement (top 3 + jouw plek) bovenaan Voortgang; vergrendelde badges met slotje (#151)
- [x] Intro: één voortgangsindicator (stippen, nu knoppen); `prefers-reduced-motion` (#150, #151)
- [x] Uitleg welke wallet-optie te kiezen; meldingen onderaan i.p.v. over de kopknoppen (#151)
- [x] `apple-touch-icon` en manifest (#151)
- [x] Handleiding met logo, terugknop en inhoudsopgave (#153)
- [x] Hele app vertalen (NL, DE, FR, ES) — `src/i18n.js` + taalkeuze in Instellingen:
  - [x] Stap 1: intro, tutorial, verbinden, registratie, Home, menu, kopbalk, banners (#154)
  - [x] Stap 2: meterscherm (foto, stand, insturen, meldingen) (#155)
  - [x] Stap 3: Voortgang, Geschiedenis, Profiel, Instellingen, Feedback (#156)
  - [x] Stap 4: automatisch uitlezen; Help-teksten naar de vertaalde knopnamen (#157)
  - [x] Foutmeldingen van de server (#168)
  - Bewust Engels: de Home Assistant-stappen (volgen HA's eigen menu's) en het beheerscherm (alleen eigenaar)
- [x] Toegankelijkheid: dialogen met `role="dialog"`, focus erin, Tab blijft binnen, Escape sluit (#153)
- [ ] Bijsnijden met het toetsenbord (pijltjestoetsen)
- [x] Echte meervouden in 20 talen ("1 dag" / "6 dagen", Kroatisch/Roemeens met eigen vormen) via `{n:one=…|other=…}` en `Intl.PluralRules`; `check-langs` keurt "dag(en)"-teksten af. Home "Vandaag" toont 0.00 B3TR in plaats van een streepje (#233)
- [ ] Menubalk onderin: lijn-iconen in plaats van emoji (voorstel 28-11-2026)
- [ ] Bovenbalk rustiger: donkere modus en help naar Profiel/Instellingen (voorstel 28-11-2026, keuze eigenaar)

## App — code
- [x] Voortgang en PDF tellen mislukte uitbetalingen mee; "bespaard" rekent met één dag i.p.v. de periode (#158)
- [x] Offline foto's: verstuurde, geweigerde en te oude (>14 dagen) worden opgeruimd; één databaseverbinding (#161)
- [x] Content-Security-Policy in `index.html` (alleen eigen scripts, inline-scripts per hash, jsPDF en captcha) (#161)
- [x] Bundel: bibliotheken in een eigen bestand (1,8 MB), app-code 396 KB — na een update alleen dat laatste opnieuw (#161)
- [x] Beheerscherm (`src/admin.jsx`, 50 KB) en koppelschermen (`src/reader.jsx`, 37 KB) laden pas als ze geopend worden; Help is klein (73 regels) en blijft (#164)
- [x] Geschiedenis van de chain samenvoegen met wat nu op het scherm staat (inzending tijdens laden verdwijnt) (#158)
- [x] "Pending" wordt nooit "failed" als de chain niets teruggeeft (#158)
- [x] Afteller van de cooldown loopt niet door (#158)
- [x] Klassement 2 min gedeeld tussen schermen; lezen tot een vast blok, dus geen dubbele telling meer (#161)
- [x] Standen zonder beloning staan alleen op het eigen toestel: laatste stand per meter van de server halen (#158)
- [x] `App.jsx` 7.200 → 5.140 regels: dode code eruit, beheerscherm en koppelschermen in eigen bestanden (#162, #164)
- [x] De schermen staan in eigen bestanden in `src/screens/` (9 bestanden; `App.jsx` 6.200 → 3.700 regels), zonder gedragsverandering (#301)
- [x] Pure logica naar `src/lib/` (beloning en regels, datums, stand uit de foto, wachttijd, offline-wachtrij; `App.jsx` 3.700 → 3.070 regels). Die bestanden hangen niet van `App.jsx` af; een test houdt de rekenregels van app en server naast elkaar (`server/test/app-parity.test.js`) (#302)
- [x] Dode code opruimen: `sendAndEarn`, `Toggle`, `B3TR_USD`, ongebruikt beheeronderdeel, `!REWARD_API`-takken en het directe on-chain-pad, 4 ongebruikte vertalingen; server: ongebruikte imports en sleutels (#162)
- [x] Privacy: nieuwe vraag "Wat bewaren jullie over mij?" in Help (5 talen): blockchain, server, apparaatkenmerk, logins; Tesseract-taaldata komt van de eigen site, een scan praat met niemand anders (#166)
- [x] Afhankelijkheden app: Vite 8 (bouwen 3 s i.p.v. 20 s), plugin-react 6, React 19; `ws` en `zod` via `overrides` (#163)
- [x] `decode-uri-component` via WalletConnect: WalletConnect 2.23.10 via `overrides` gebruikt `query-string` niet meer; `npm audit` voor de app 8 hoog → 0 (#218, verving #133)
- [x] WalletConnect-QR na #218 getest door de eigenaar (29-11): verbinden en ondertekenen werken; #218 blijft
- [ ] De WalletConnect-`overrides` in `package.json` weghalen zodra dapp-kit zelf een nieuwere WalletConnect meebrengt (2.3.3 zit nog op 2.19.2)
- [ ] `elliptic` in de Node-polyfills (6× laag, alleen tijdens het bouwen, niet in de app)

## Server en koppelingen
- [x] Transactie zonder ontvangstbewijs: elke minuut opnieuw gecontroleerd; na 15 min weg → melding voor de beheerder (#159)
- [x] `/health`: chain-gegevens 30 s gedeeld, één ronde aanroepen per keer (#160)
- [x] Tibber koppelen: thuis 2 min gereserveerd in de gedeelde opslag (twee processen tijdens een deploy) (#159)
- [x] `/reward-from-meter` zegt "niets gebruikt" als de boekhouding na een uitbetaling faalt (#159)
- [x] Time-outs op Enode (15 s) en R2 (30 s); Google Vision-sleutel in een header. Roboflow neemt zijn sleutel alleen in de URL: die URL wordt nergens gelogd (#160)
- [x] Snelheidslimiet per IPv6-/64 in plaats van per adres (#160)
- [ ] `index.js` (2.400 regels) opsplitsen in routegroepen (beheer, koppelingen, uitbetaling); eco-resten zijn weg (alleen `/eco-action` → 410). Bewust nog niet gedaan: veel gedeelde toestand, eerst tests voor de admin-routes
- [x] Tests voor: afsluiten met uitbetaling onderweg, `/admin/photo`, `/admin/move-rewards-pool` (#166)
- [x] Servertests hingen in CI na een poortbotsing; nu opnieuw starten en `--test-force-exit` (#159)
- [x] gul.js: versie in de `User-Agent` (server bewaart hem bij de stand), antwoorden max. 1 MB; een nu opgegeven `--ip` wint van een opgeslagen Tasmota/URL; add-on 1.5.3 (#160)
- [x] HA-add-on: instellingen en log in `/data` (`GUL_DATA_DIR`), versie 1.5.2 (#159)
- [x] Afhankelijkheden server: Express 5, @anthropic-ai/sdk 1.3 (API-versie 2026-10-21, sleutel als Bearer), @vechain/sdk 2.1, ws 8.22 (#163)

## Volledige controle (november) — #167
- [x] Server: zelfde meter met andere schrijfwijze betaalde dagen dubbel; >7 dagen tussen standen blokkeerde een meter voor altijd; Tibber/Powerfox ontkoppelen wiste een P1-token; opnieuw koppelen vergat de laatste uitbetaling; koppelen zonder meternummer gaf een fout; `fix-basis` zonder vergrendeling; drie verkeerde foutcodes
- [x] App: voorbeeldbeloning rekende met de verkeerde periode; grafiek vergeleek meerdaagse standen met één dag; restanten van een vorige wallet; toetsenbordval achter de intro; verstuurknop bleef hangen na offline opslaan; OCR bleef uit na één mislukte laadpoging; ~45 Engelse teksten vertaald
- [x] Koppelscherm/beheer: PowerShell-commando op Windows, Home Assistant-YAML in één keer plakbaar, Tibber/Powerfox als automatisch herkend in beheer, hernoemde meter direct zichtbaar
- [x] Bridge 1.5.4 / add-on / HA-integratie: `--install` opnieuw vergat de uitlezer; instellingen via omgevingsvariabelen gingen niet mee naar de planning; `forget_last` in de add-on; 6 uur wachten na een geweigerd token; `http://` in `--ip`; HA: standaardserver niet vastgezet, Wh-sensoren toegestaan, token getrimd
- [x] Norm naar rato: een stand na 20 uur telt als 20/24 dag (6,7 kWh), niet als een hele dag; server en app rekenen hetzelfde (#168)
- [x] Foutmeldingen van de server in 5 talen: de app stuurt `X-GUL-Lang`, de server vertaalt centraal (`server/messages.js`); een test eist een vertaling voor elke nieuwe melding (#168)

## Controle na #167 (november, voor mainnet)
- [x] Server: geen uitbetaling om de GM + Passport-toegang heen (elk pad gecontroleerd); Passport onleesbaar → "probeer opnieuw" i.p.v. "telt je niet"; een stand die niets uitbetaalt meldt 0 kWh bespaard (ook bij de walletcheck); eerste stand zonder `days`; "in 1 uur" i.p.v. "0 dag(en)"; ~25 meldingen vertaald (o.a. foto-daglimiet, telefooncontrole, budget op, Tibber, Powerfox) en de vertaaltest vangt nu ook `publicError`/`fail`
- [x] App: eerste stand niet meer als enorm dagverbruik; mislukte uitbetaling telt niet mee in kWh/CO₂; GM-badge hangt niet meer op een trage afbeelding; toegang wordt eerst gecontroleerd (met de laatste uitkomst onthouden) i.p.v. eerst open; kalender toont een onderweg zijnde uitbetaling als uitbetaald; niveaubalk pas 100% bij het niveau

## Voor mainnet: uitleg
- [x] Fototips stonden achter de menubalk (te weinig ruimte onderaan de pagina) (#186)
- [x] Intro vernieuwd: automatisch uitlezen, rekenvoorbeeld (8 kWh-norm, 6 gebruikt → 2 bespaard), niveaus; mainnet-versie krijgt een 5e dia "Voor leden van VeBetterDAO" (GM NFT + Passport). Tutorial noemt de niveaus. FAQ: drie nieuwe vragen (wie mag de app gebruiken, niveaus, GM-kaart), in 5 talen

## Kwaliteitsbewaking
- [x] Volledige browsertest in CI (`e2e/journey.mjs`, workflow "End-to-end"): echte app-build + echte server + ondertekenende nep-wallet; registreren, uitbetaling, Home/Geschiedenis/Voortgang, uitlezer, offline-wachtrij, Nederlands met servermelding. Faalt bij elke mislukte stap, paginafout of CSP-schending — gecontroleerd door de app en de server opzettelijk te breken (#169)
- [x] E2e-test los van middernacht (de eigenaar, 20-12: een run van za 19 op zo 20 december over middernacht UTC faalde op het klassement en de uitnodigingslink, de herhaling slaagde). Het klassement zette "vandaag" een minuut vóór de klok, net na middernacht dus op gisteren; nu houdt de stap de klok van de pagina vast op één moment (`page.clock`) en legt "vandaag" en "gisteren" op die kalenderdagen. `E2E_BOARD_AT=<tijd>` probeert een dag- of weekgrens met opzet (za 23:59:30, zo en ma 00:00:30 nagelopen). De uitnodigingsstap faalde niet op de datum maar op een 429 (30 verzoeken per minuut van één adres): de stap ervoor brak vroeg af, en dan blijft de code terecht op de telefoon. De stap wacht nu op een antwoord van de server en controleert dat de code bij een 429 blijft (#290)

## Functies
- [x] VeBetterDAO GM NFT op Profiel, als badge onderin de accountkaart (naast de rol): plaatje, niveau (Earth … Galaxy), "niveau n van max" (max uit het contract) en tokennummer, rechtstreeks van de blockchain; zonder NFT een link naar VeBetterDAO, bij een onbereikbare node een melding in plaats van "geen NFT". Leest altijd van mainnet, ook in de testnet-versie, want daar staan de NFT's van gebruikers. Niveaunamen (Aarde … Melkweg) staan in de taal van de app. Op mainnet gecontroleerd door de eigenaar (Mercurius, niveau 3, #827, met plaatje).
- [x] Eigen app-niveaus (Maan, Zon, Ster, Goud, Platina) weggehaald: ze stonden naast de GM-niveaus met deels dezelfde namen. Voortgang toont nu je plek en je totaal Contractadressen en functies gecontroleerd tegen `@vechain/vebetterdao-contracts` 10.0.0 en `@vechain/vechain-kit`; in de browsertest

## Product en organisatie
- [ ] Antwoord aan VeBetterDAO (beoordeling) versturen en opvolgen
- [x] Creator NFT ontvangen; app-aanvraag op mainnet ingediend (17-11-2026)
- [x] Endorsement gehaald: 110/110 punten, 10 ondersteuners; op VeBetterDAO mainnet "Ondersteund en actief", doet mee aan de komende allocatierondes (27-11-2026)
- [x] De server houdt zichzelf wakker: elke 11 min zijn eigen `/cron/tick` (`RENDER_EXTERNAL_URL`), geen aparte dienst (keuze eigenaar). De GitHub-wekker draaide maar ± 3 keer per dag. Bij de livegang `KEEP_AWAKE=off` op testnet (750 gratis uren)
- [x] Elke wekbeurt betaalt ook standen die nog openstaan (een gemiste automatische uitbetaling wachtte tot de volgende push, een halve dag later)
- [x] Livegang mainnet (28-11-2026, #226): server op mainnet (`chainConfirmed`, distributor-rol, pool uit, toegang GM NFT + Passport, `CERT_DOMAINS`, max 1 B3TR, testgegevens overgenomen), app op mainnet, geen testversie meer
- [x] Telefoon kwijt wat hij wist (bij de livegang: dezelfde telefoon en VeWorld, toch niets overgenomen van de testnet-app): het registratiescherm biedt "Herstel mijn instellingen" aan zodra de server een meter van de wallet kent. Eén handtekening haalt meternummer, laatste stand als beginstand en het uitlezer-token terug (`/wallet/restore`; alleen voor de wallet die tekent). De app vraagt `/meter/registered` opnieuw bij 429/5xx; meternummers in hoofdletters (#229)
- [x] Tijdlijn van de uitlezer zei "Volgende beloning mogelijk — nu" terwijl de stand wachtte op een nieuwere (20-uurgrens): de server geeft `waitsUntil`, de app toont dat tijdstip (#230)
- [x] Pot gevuld: 500 B3TR (28-11); Render Auto-Deploy op "After CI Checks Pass"; server draait de restore- en tijdlijn-fix (e6b8eda)
- [x] Eerste echte uitbetaling op mainnet (29-11, eigen wallet, via de uitlezer): gelukt. 's Nachts stond de pc uit, dus de helper stuurde pas bij het aanzetten; de stand van 28-11 17:44 wachtte terecht (20-uurgrens)
- [x] Mainnet-stappen uit `docs/MAINNET.md` (serverwissel in Render, sleutels, `CERT_DOMAINS`, eerste week `MAX_PAYOUT_PER_SUBMISSION=1`). Route 28-11 (keuze eigenaar): geen testnet meer, geen testversie, één Upstash-database met eigen `STATE_KEY` (#226)
- [x] Maandag 7-12, na de stemronde: de eerste allocatie is binnen (beloningspot van 483 naar 3.171 B3TR, ±2.688 erbij); `MAX_PAYOUT_PER_SUBMISSION` staat in Render op `4` (keuze eigenaar, 7-12). De watchdog toont de waarde nu als `maxPayout` (#261). De dagelijkse ochtendcheck is na de eerste week gestopt, zoals afgesproken; sinds 12-12 weer elke ochtend om 08:41 (keuze eigenaar): watchdog starten, stand vergelijken met de vorige ochtend, mislukte runs en open PR's nalopen, op maandag de allocatie en het teamdeel
- [x] Teamdeel (team allocation): **blijft 0%** (keuze eigenaar, 14-12-2026; eerder 20% gepland, zo stond het in de grant-aanvraag). Alles gaat naar de beloningspot. Mocht het later toch nodig zijn: adminpaneel → Settings & checks → Setup & diagnostics → Team share, met de beheerwallet (#270)
- [x] VeWorld app-hub: ingediend als vechain/app-hub#520 (28-11-2026, manifest + logo uit `brand/app-hub/`). Tot de merge blokkeert VeWorld de app op mainnet als "niet geverifieerd" (gemeld 3 december). Afgesloten door de eigenaar op 3 december: niet nodig, geen verdere actie (#245) — **Op 16-12 alsnog goedgekeurd en gemerged** door VeChain: de app staat in de VeWorld App Hub (vindbaar in VeWorld, en de melding "niet geverifieerd" hoort te verdwijnen zodra VeWorld de lijst ophaalt). De beschrijving in het manifest klopt nog
- [x] README en `docs/TESTING.md` (nu "Aan de slag") naar mainnet: toegangsregel, max 1 de eerste week, herstel-knop, geen testnet meer (#232)
- [x] Testers hoeven bij de livegang niets opnieuw te doen (keuze eigenaar, 20-11-2026): de huidige server wordt mainnet (uitlezers blijven daarheen sturen), testnet krijgt een nieuwe server. De mainnet-server neemt bij de eerste start meters, beginstanden, uitlezer-tokens en cloudkoppelingen over (`CARRY_OVER_KEY`); de mainnet-app neemt op de telefoon meternummer, beginstand, token, telefoon-ID en taal over. Getest op de server (met tegenproef) en in de browser (testnet → zelfde telefoon op mainnet)
- [x] Grant-aanvraag VeBetter Grants (x2earn-spoor): ingediend op 4 december 2026. $15.000 in drie tranches van $5.000: bij goedkeuring (M1 mainnet is af), bij 250 actieve gebruikers (M2, Q2 2027) en na Q4 2027 als gas, water (M3) en zon (M4) live zijn. Budget: Claude Code $3.000, marketing $4.250, Claude API fotocheck $2.000, extra beloningen $2.000, beveiligingsreview $2.000, VTHO $750 (gerekend op een koers 90% boven die van nu), hosting $1.000. Contact via greenutilitylog@gmail.com
- [ ] Grant: reactie van VeBetter afwachten. De aanvraag van 4-12 kwam bij VeChain niet aan; op 7-12 opnieuw gestuurd per e-mail aan support@vechain.org, met de volledige aanvraag en de pitch deck als PDF (traction bijgewerkt: 24 wallets, eerste allocatie ≈2.690 B3TR, 430+ tests). Op 11-12 kwam de reactie: zie "Grant-review VeChain" hieronder (geen externe review meer, dus geen offerte nodig)
- [x] Groeiplan naar 250 gebruikers (4 december), eerste bouwstenen (#253):
  - **Wat heb je nodig, vóór het verbinden**: het verbindscherm (mainnet) noemt de drie eisen van VeBetterDAO (GM NFT niveau 2+, gestemd vorige ronde, Passport als persoon) met de link naar VeBetterDAO. Van de 23 verbonden wallets kwamen er 13 niet verder, 4 tegengehouden door die regel
  - **Uitnodigingslink**: Profiel → "Nodig iemand uit" deelt `?ref=<code>` (10 tekens, afgeleid van het adres, niet het adres zelf). De server noteert wiens link een wallet bracht, alleen bij de eerste keer dat hij die wallet ziet; het adminpaneel toont "Invited by" en per wallet hoeveel hij uitnodigde en hoeveel daarvan betaald kregen; `/health` → `funnel.invited` (aantallen). Een bonus voor aanbrengers wordt met de hand betaald (uit de post extra beloningen), alleen voor uitgenodigde wallets met een betaalde stand
  - **Impactpagina** (`?impact`, ook via Profiel en het verbindscherm, zonder wallet): huishoudens beloond, uitbetalingen, B3TR en kWh bespaard, rechtstreeks van VeChain (de kWh uit de metadata van elke uitbetaling). Om te delen, en het bewijs voor M2
- [x] Intro zakelijker (keuze eigenaar, 4 december: "niet professioneel genoeg"): drie rustige dia's in plaats van vijf: wat het is (gemeten op je eigen meter, uitbetaald in je eigen wallet), hoe het werkt (drie stappen en een rekenvoorbeeld dat klopt: 6 van 8 kWh = 2 kWh bespaard) en, op mainnet, wat je nodig hebt. Geen emoji, blaadjes, confetti of "Dia 1 van 5"; Overslaan rechtsboven; alleen een korte overgang (geen bij "minder beweging"). Het logo op het verbindscherm stuitert niet meer. 20 talen (#254)
- [x] Zakelijke stijl in de hele app, stap 1 (keuze eigenaar, 4 december, met kleur "anders wordt het te eentonig"): lijniconen in menubalk en kop (neutraal), en met een eigen zachte kleur in de tegels van Voortgang (CO₂ groen, kWh amber, reeks oranje), de doelen en de rijen van Profiel en Instellingen; kopjes en labels in gewone schrijfwijze in plaats van HOOFDLETTERS; bedragen en kWh in de schrijfwijze van de taal (0,00 in het Nederlands) (#255)
- [x] Zakelijke stijl, stap 2: niveaus (Druppel blauw, Vonk amber, Vlam oranje, Zonnestraal amber, Groene centrale groen) en badges met gekleurde lijniconen; een verdiende badge krijgt een rand in zijn eigen kleur, een nog niet verdiende is grijs (geen 🔒 meer); het potlood op Profiel is een lijnicoon; de menubalk heeft een vaste kleur per tab (Home groen, Meter blauw, Voortgang amber, Profiel paars; keuze eigenaar: optie C "voor nu"). De afbeelding van de GM NFT en de zelfgekozen avatar blijven (#256)
- [x] Admin: **↺ Reset wallet** in het walletscherm (keuze eigenaar, 6 december). Vraagt eerst, dan één handtekening. De server vergeet de meters van die wallet (startpunt en alles per meter), de uitlezer- en cloudkoppelingen, de standen van de uitlezer, de wachttijd, de voortgang, de ingetypte meters en de eco-acties; de meter is daarna vrij voor een nieuwe eigenaar. Blijven staan: uitbetalingen op de chain, het betaallogboek, flags, blokkades, passen, foto's, gebruikte handtekeningen, de telefoons (één wallet per telefoon) en wie hem uitnodigde. Geweigerd zolang een uitbetaling aan die wallet nog niet is vastgelegd (#258)
- [x] Twee valse meldingen weg (6 december, #259): (1) een telwerk dat vorige keer met minder decimalen is ingevuld (151,85) en nu precies (151,848) gold als "ging omlaag" en werd geweigerd; nu mag een telwerk minder dan een halve eenheid van het laatste cijfer lager zijn, echt lager blijft geweigerd. (2) De melding van de app "reading_not_in_photo" / "photo_unreadable" (de tekstherkenning op de telefoon vond een flets scherm niet) vervalt als de server het getal zelf wél op de foto vond; andere redenen van de app (zoals hoog verbruik) blijven
- [x] Fototip voor een donkere meterkast (keuze eigenaar, 6 december, optie 1): flitser of zaklamp aan, telefoon licht schuin tegen spiegeling, en eerst op de knop van de meter drukken zodat het scherm oplicht. De app gebruikt de camera van de telefoon en kan de flitser niet zelf aanzetten; een eigen camera met zaklampknop werkt alleen op Android en is daarom niet gebouwd. 20 talen (#260)
- [x] Drie kleine dingen uit de app van de eigenaar (8 december, #263): (1) de knoppen bovenin in kleur, zoals de menubalk: licht/donker amber, hulp blauw; (2) tijdens de wachttijd na een uitbetaling zei de knop onderaan nog "Maak de meterfoto" en scrolde hij naar een fotovak dat op ⏳ stond, alsof hij niet werkte: hij is nu grijs en zegt "Volgende inzending over …", en komt vanzelf terug als de wachttijd voorbij is; (3) "laag en normaal tarief" heet in het Nederlands nu "laag- en hoogtarief" (niet "verbruik": het zijn tarieven)
- [x] Minder ruis in de meldingen (keuze eigenaar, 8 december: "zo min mogelijk ruis"): een stand van een meter met twee telwerken geeft alleen nog een melding als de server geen van beide telwerken op de foto vond. De regels voor het telwerk dat niet op de foto staat, blijven bij elke stand gelden: alleen omhoog, en om de beurt op de foto ("register N was due" blijft een melding) (#264)
- [ ] Groeiplan: X-posts (reeks van twee weken), contact met VeBetterDAO voor een repost/spotlight, AMA; maandelijks impactrapport; "breng een buur"-actie aankondigen zodra de eigenaar de bonus kiest; afspreken wat "actief" is voor M2 (voorstel: minstens één stand in de laatste 30 dagen)
- [x] Toegang mainnet volgens de regel van VeBetterDAO (morbidejs, 17-11-2026): hoofdwallet van het Passport (geen gekoppelde), geen signaleringen, gestemd in de vorige ronde met een GM NFT van niveau 2+ die nog in de wallet staat, plus Passport "is persoon". Elke regel apart getest; de app toont per regel wat ontbreekt (20 talen)
- [x] Wallets waarvan de signaleringen na KYC door de Foundation zijn teruggezet (`UserSignalsReset` op VeBetterPassport, verstuurd door `0x12A7…B259`, reden "Resetting signal counter for KYC'ed wallet"): **toegelaten, wel gemarkeerd** (keuze eigenaar, 18-11-2026; morbidejs waarschuwde dat blokkeren bekende mensen uit de community raakt). De admin ziet een markering bij de wallet en een regel in het rollenpaneel, en kan zelf blokkeren
- [ ] Extra beloning voor X-node-houders: later (keuze eigenaar)
- [x] Herhaalfoto (elke 90 dagen, was 30; sinds 11-12 weer elke 30 dagen, zie "Grant-review VeChain") alleen nog voor uitlezers die zelf standen sturen (P1, Home Assistant, script); Powerfox, Tibber en MojElektro hoeven geen herhaalfoto (keuze eigenaar, 18-11-2026). De eerste foto (startpunt) blijft voor iedereen. Uitlezerkaart: bij een pauze zegt de tijdlijn "eerst een foto" en is er geen claimknop; een stand zonder besparing toont geen "Paid +0.00"; tijden niet meer half afgebroken; resterende Engelse zinnen vertaald (20 talen)
- [x] (eerder) Mainnet alleen voor wallets met een GM NFT (elk niveau) én een VeBetterDAO Passport dat ze als persoon telt; de server controleert het op de blockchain bij openen en bij elke uitbetaling; admins altijd; een rol telt dan niet. Derde stand in het adminpaneel (*GM NFT + Passport*), standaard op mainnet
- [x] Licentie van MIT naar AGPL-3.0-only: openbaar blijven (HACS, add-on, Pages, CI), maar wie de code als dienst draait moet zijn aanpassingen ook openbaar maken. Versies t/m `85d062e` blijven MIT
- [ ] Naam "Green Utility Log" als merk vastleggen (BOIP, Benelux) — overwegen; eventueel met een jurist
- [x] Normen per land: niet meer nodig, elk huishouden heeft nu een eigen norm (90% van zijn eigen 30-daags gemiddelde; zie "Grant-review VeChain", #266)
- [ ] Idee (eigenaar, 28-11-2026: voorlopig niet): beloning per dag i.p.v. per periode — (8 − verbruik per dag) × 0,61 × hele dagen (afgerond, min. 1). Dan hangt een uitbetaling niet meer af van hoe lang de periode toevallig was (27 nov ± 28 u: 4,00; 28 nov ± 24 u: 3,34 bij minder verbruik), en een gemiste dag telt nog mee tot het plafond van 4. Op de chain moet `savedKwh` dan meeveranderen
- [x] Eigen app-niveaus terug, op aantal inzendingen (niet op B3TR): Druppel 💧 (0), Vonk ⚡ (50), Vlam 🔥 (200), Zonnestraal ☀️ (500), Groene centrale 🌍 (1000), geteld in dagen met een stand (meer meters gaat niet sneller); één ladder met water, stroom, gas en zon; eerst planten, op verzoek energie en strenger; op Home, Voortgang (met balk naar het volgende niveau) en Profiel
- [x] Voortgang: bespaarde energie per week/maand (met gemiddeld verbruik per dag t.o.v. de norm), inzendkalender van 12 weken, en een vooruitblik per jaar op basis van de laatste 30 dagen (na minstens een week)
- [x] Voortgang rekent met de besparing waarop de server uitbetaalde (ook als de telefoon de vorige stand niet kent) (#175)
- [x] Voortgang: volgend GM-niveau en hoeveel B3TR er nog nodig is (`getB3TRtoUpgrade` uit het GalaxyMember-contract, gecontroleerd tegen de broncode in `@vechain/vebetterdao-contracts`), met een link om op VeBetterDAO te upgraden
- [ ] Roadmap: gas en water, daarna zonnepanelen (staat in de server, uitgeschakeld) — eerst de focus op elektriciteit; bij het toevoegen de niveaus (namen, grenzen, tellen per dag) opnieuw bekijken
- [x] Enode verwijderd: nooit ingeschakeld, betaald, en P1/Home Assistant/Powerfox/Tibber dekken het (#165)

## Grant-review VeChain (11 december)
VeChain reageerde op 11-12 met vragen en wijzigingen; het antwoord is dezelfde dag verstuurd (keuzes eigenaar). Afgesproken: $15.000 in vier tranches: T1 $4.000 bij goedkeuring (M1 en eigen basislijn geleverd), T2 $4.000 bij 100 actieve gebruikers + eerste basislijnrapport + interne audit 1, T3 $4.000 bij 250 actieve gebruikers + impactrapport + interne audit 2, T4 $3.000 na gas en water (M3) en lezers voor meer landen (M4). Budget: Claude Code $4.000 (ook de interne audits), marketing $3.000, Claude API fotocheck $2.500, extra beloningen $2.750, VTHO $1.000, hosting $1.000, testapparatuur $750. Geen externe beveiligingsreview (gebruikersgroep nog klein; na T4 opnieuw bekijken); opwek belonen (zon) geschrapt; de audits in de aanvraag heetten ten onrechte "independent", rechtgezet. Discourse zo snel als VeChain akkoord is, stemming rond 11 januari.
- [x] Antwoord aan VeChain verstuurd (11-12)
- [x] Zelfgebouwde uitlezers (P1, Home Assistant, Tasmota, script): herhaalfoto elke **30** dagen (was 90); elke foto wordt vergeleken met de laatste stand van de uitlezer. Staat de echte meter verder voor dan een huishouden sinds die stand kan verbruiken (de helft van het plausibele dagmaximum, plus 1), dan komt er een flag en stoppen de automatische uitbetalingen van die meter tot de flag is afgehandeld; de app zegt het op de uitlezerkaart (20 talen); `/health` → `rules.autoPhotoDays` (#265)
- [x] Eigen norm per huishouden: beloning per kWh onder 90% van het eigen daggemiddelde van de laatste 30 dagen; zolang er minder dan 7 dagen gemeten zijn 8 kWh per dag (was 14, zie #304) (geen wachttijd); het gemiddelde telt hooguit 20 kWh per dag; een plotselinge daling na een week ongewoon hoog verbruik krijgt een flag (uitbetaling gaat door). De server houdt per meter 45 dagen verbruik bij (`usageHist`; alleen standen met bekende periode, niet "bijna niets"); bestaande meters beginnen bij de livegang met hun 14 dagen. Op de chain staan `savedKwh` en `target` (de norm per dag) bij elke uitbetaling; het insturen-scherm zegt welke norm geldt en hoeveel dagen nog tot de eigen norm; intro, Help en FAQ in 20 talen (#266)
- [x] Startperiode met de vaste 8 kWh van 14 naar 7 gemeten dagen (keuze eigenaar, 22-12). De 8 kWh verhogen naar 12 is niet gedaan: dan krijgt een zuinig huishouden het maximum zonder te besparen, precies het punt van de grant-review. Een huishouden boven 8 kWh per dag (warmtepomp, auto, winter) kreeg twee weken niets en haakte misschien af; nu na een week een eigen norm. Helpteksten in 22 talen, `ownMinDays` in `/health` en in de watchdog-SNAPSHOT (#304)
- [x] Home: kaart "Je norm" met de norm per dag, waar hij vandaan komt ("90% van je eigen gemiddelde: 10,0 kWh per dag", of in de startperiode "eerst voor iedereen gelijk, je eigen norm begint na nog N gemeten dagen") en wat hij oplevert (0,61 B3TR per kWh eronder). Stond eerst alleen achter "Hoe wordt dit berekend?" bij insturen; mensen snapten het gemiddelde niet (eigenaar, 22-12). De server stuurt het gemiddelde en het plafond mee (`/wallet/seen` → `target.avg`, `target.capPerDay`); 22 talen (#305)
- [x] Metingen voor de mijlpalen: actieve gebruikers (een wallet met een geverifieerde stand in de laatste 30 dagen), retentie na 30 en 90 dagen (van de wallets die minstens zo lang geleden begonnen, het deel dat daarna nog standen stuurt) en de netto besparing tegenover de norm over elke stand met bekende periode (een stand boven de norm telt negatief mee). In `/health` (`activity`, `netSaving`), in het adminpaneel onder de funnel en in de watchdog-snapshot. De netto teller begint bij de livegang (#267)
- [x] Eén leesbaar rapport van de twee AI-audits (`docs/AUDITS.md`: hoe ze gedaan zijn, de belangrijkste bevindingen en oplossingen, wat toen niet te testen was, en de volgende audits) en `SECURITY.md` (melden via greenutilitylog@gmail.com, niet openbaar; geen bounty). README verwijst ernaar. Bovenaan PR #211 staat nu dat "independent reviewers" losse AI-rondes waren, geen mensen van buiten (#268)
- [x] Laatste twee toezeggingen uit het antwoord aan VeChain: (1) een flag bij een plotselinge daling ver onder het eigen patroon (onder 40% van het eigen gemiddelde, over minstens 18 uur), ook zonder een week hoog verbruik ervoor; de uitbetaling gaat door. (2) De impactpagina toont kWh bespaard per uitbetaalde B3TR (20 talen). Daarbij bleek dat vier servertests de opgeslagen flag niet echt controleerden (`waitForState` geeft na de wachttijd gewoon de laatste stand terug); die controleren het nu wel (#269)
- [x] Twee telwerken (de eigenaar, 13-12, 20 talen, #275): de vakken heten Laag en Hoog in plaats van 1.8.1 en 1.8.2; het vak eronder is hun som en heet "Totale stand" met "Laag + Hoog" als hint (was "Huidige stand" met "boven …"); de uitleg zegt welke code op het display waar hoort (1.8.1 laag, 1.8.2 hoog, of T1 en T2)
- [x] Foto: onder het fotovak "Opent de camera niet? Kies hier je foto" (de eigenaar kon de camera in VeWorld niet openen, 13-12): dezelfde invoer zonder `capture`, zodat Android zelf Camera of Bestanden aanbiedt; de controle op de fotodatum blijft. De e2e-test tikt nu echt op het fotovak en de reserveknop (#275)
- [x] Adminpaneel (en de twee andere schermvullende panelen): onderaan ruimte voor de knoppenbalk van Android, die in VeWorld over de pagina valt; "Setup & diagnostics" (met het teamdeel) zat eronder (screenshot eigenaar, 14-12, #276)
- [x] Stemherinnering op Home (keuze eigenaar, 14-12, na een lage allocatie van ±1.050 B3TR): verschijnt als er een nieuwe stemronde open is en deze wallet daarin nog niet stemde (de server leest `hasVoted` voor de lopende ronde, `/wallet/seen` → `vote`); "Nu stemmen" opent VeBetterDAO, "Later" verbergt hem tot de volgende ronde; op mainnet erbij dat stemmen ook volgende week beloningen houdt. 20 talen (#277)
- [x] Geplande social posts naar Telegram, Discord en X (keuze eigenaar, 16-12): de wachtrij is `social/posts.json`; alleen posts met `approved: true` gaan uit, op hun tijdstip (tot 6 uur te laat). De workflow `social.yml` draait elk kwartier en onthoudt per kanaal wat er al uitging (Actions-cache), dus niets gaat dubbel en een mislukt kanaal wordt opnieuw geprobeerd; een mislukking is een waarschuwing, geen rode run (dat zou elk kwartier een mail zijn). X krijgt alleen tekst (afbeeldingen alleen naar Telegram en Discord). Uitleg en sleutels: `social/README.md` (#281)
- [ ] Sleutels voor de social posts als repository secrets instellen (eigenaar): Telegram-bot (BotFather, admin in de groep), het chat-id (de workflow toont het), een Discord-webhook (vereist "Manage Webhooks" in die server; in de VeBetterDAO-Discord heeft de eigenaar dat waarschijnlijk niet), X-app met Read and write en de vier sleutels. Daarna één testpost
- [ ] Interne audit 1 (vóór de groei naar 100 gebruikers), rapport in `docs/AUDITS.md`
- [ ] Interne audit 2 (vóór de groei naar 250 gebruikers), rapport in `docs/AUDITS.md`
- [ ] Later (na de dagregel): extra beloning als boost op de besparing, per GM NFT-niveau (keuze eigenaar, 11-12), uit de post extra beloningen
- [ ] Voorstel op Discourse zetten zodra VeChain akkoord is; stemming rond 11 januari

## Later, als de app loopt (ideeën uit HangnDry, november)
- [x] Klassement met "Deze week / Altijd" (standaard deze week, vanaf maandag 00:00) en per wallet de reeks (🔥 dagen op rij met een uitbetaling), uit de chain; in 20 talen
- [ ] Live teller "Net uitbetaald +x B3TR · 1 min geleden" uit de chain
- [ ] Eenmalige B3TR-bonus per niveau (Vonk, Vlam, Zonnestraal, Groene centrale), met plafond, via de bestaande uitbetaling; bedragen nog kiezen
- [ ] Reeksbonus per week (bijv. +5–10%), binnen het weekbudget; anti-farming (één wallet per telefoon, meter, foto) moet overeind blijven
- [ ] Teller "x van y inzendingen deze week" / wachttijd zichtbaar op Home
- [ ] Mijlpaal-NFT's met eigen artwork (eigen contract + gas): pas na de B3TR-bonus
- [ ] Beloningsvermenigvuldiger op basis van VOT3-stemmen: eerst bij VeBetterDAO navragen of dat mag
- [ ] Spel **Stroomwachters** (idee eigenaar, 15-12, "misschien voor later"): samen tegen de blackout. Elke week een "storm" (Koudegolf, Feestdagenpiek…) met een gezamenlijk doel, bijv. samen 500 kWh netto onder ieders eigen gemiddelde (`netSaving`); een netbalk die vult, een stadskaart waarvan elke gehaalde storm een wijk verlicht, zeldzame badges, top-wachters en een knop om wachters uit te nodigen. Geen extra B3TR: alleen de gemeten besparing betaalt. Voorbeeldschermen: https://claude.ai/artifact/2zVk1SAyNfQD9P8sshMT87
- [ ] Spel **Sluipverbruik-detective** (idee eigenaar, 15-12, "misschien voor later"): elke week een zaak uit je eigen meterdata (bijv. 140 W die 's nachts doorloopt), met aanwijzingen en verdachten; zet de dader uit en de P1-lezer meet of het nachtverbruik zakt. Zaak opgelost: badge en dossier, de besparing levert gewoon B3TR op. Vooral voor uitlezers (uurstanden nodig). Voorbeeldschermen: zelfde canvas

## Meer landen en meters (uitgezocht in november)
Met een foto kan elk land al meedoen. Voor elk nieuw land geldt eerst: de taal, en op mainnet GM NFT + Passport (een norm per land is sinds de eigen norm per huishouden niet meer nodig, #266).
- [x] Talen als losse bestanden: een extra taal is één bestand in `src/lang/` (app, Help, FAQ) en één in `server/lang/` (meldingen), alleen geladen als iemand hem kiest; `scripts/check-langs.mjs` (in CI) en de servertest eisen elke tekst, dezelfde {plekken}, links en ⚠️/❌ aan het begin. Help kiest de taal nu met een keuzelijst
- [x] 7 talen erbij: Italiaans, Grieks, Turks, Sloveens, Kroatisch, Roemeens, Bulgaars (app, Help/FAQ, servermeldingen). Machinaal vertaald en automatisch gecontroleerd; nog niet nagelezen door iemand die de taal spreekt
- [ ] Vertalingen laten nalezen door een moedertaalspreker (per taal)
- [x] 8 talen erbij: Zweeds, Deens, Noors, Fins, Hongaars (daar werken meters al), Pools, Portugees, Tsjechisch — 20 talen in totaal; ook nog niet nagelezen
- [x] Japans erbij (keuze eigenaar, 18 december, #285): de 21e taal, de eerste buiten Europa — app, Help/FAQ, servermeldingen en handleiding. Machinaal vertaald en automatisch gecontroleerd, nog niet nagelezen. In Japan werkt de app alleen met foto's: daar zijn geen P1/HAN-uitlezers die we ondersteunen
- [x] Koreaans erbij (keuze eigenaar, 19 december, #289): de 22e taal — app, Help/FAQ, servermeldingen en handleiding. Machinaal vertaald en automatisch gecontroleerd, nog niet nagelezen. Ook in Korea werkt de app alleen met foto's: de slimme meters daar hebben geen P1/HAN-poort die we ondersteunen
- [x] Handleiding: schermnamen komen uit de app zelf (klopten in het Nederlands, Duits, Frans en Spaans niet: stonden in het Engels); fotoregel bijgewerkt (90 dagen, niet voor Powerfox/Tibber/MojElektro); extra talen als `docs/guide_lang/<code>.json`, door het script gecontroleerd op opbouw, opdrachten, links en HTML; taalkeuze als keuzelijst
- [x] FAQ "Welke meters werken?" en de landentabel in de handleiding: Slovenië (P1, nog niet getest), Griekenland, Kroatië, Turkije, Roemenië, Bulgarije en de rest van de Balkan (voorlopig foto's), in 5 talen
- [ ] Norm per land, vastgesteld door de beheerder of aan de hand van de meter (niet door de gebruiker zelf te kiezen)
- [x] 🇸🇮 MojElektro-koppeling gebouwd, **uitgeschakeld** tot een Sloveense tester hem probeert (aanzetten: `MOJELEKTRO=on` op Render, naast `POWERFOX_SECRET`). Gebruiker vult token (Moj profil → Kreiraj žeton) en meetpunt (EIMM) in; de server haalt elke 6 uur de dagstand A+ (`32.0.4.1.1.2.12.0.0.0.0.0.0.0.0.3.72.0`, anders VT+MT). Omdat de stand een dag later komt, rekent de uitbetaling de periode tot het tijdstip van de meter zelf, en een stand die niet nieuwer is dan de laatste wordt nooit betaald. Getest tegen een nagebootste API (servertests + browserreis), niet tegen de echte
- [ ] MojElektro met een echte Sloveense meter proberen; de officiële Swagger (`docs.informatika.si/mojelektro/api`) nalezen op veldnamen en datumnotatie
- Bronnen: foto, P1-meter en de bestaande koppelingen zijn genoeg — geen nieuwe bronnen of landkoppelingen bouwen (keuze eigenaar, 20-11-2026: eerst niet te moeilijk)
- Niet doen: tussenmeters zoals Shelly EM of stroomtangen (meten niet de officiële meter)

## Volledige controle (19 november) — 4 reviewers, elke bevinding nagelopen
- [x] Geld: MojElektro-standen die meer dan een dag laat binnenkomen werden automatisch overgeslagen (vergeleken met het moment van uitbetalen i.p.v. de metertijd)
- [x] Geld: na een startpunt-herstel of een startpunt van de beheerder is eerst een foto nodig, ook voor Powerfox/Tibber/MojElektro — anders kon een cloud-account van een andere meter worden uitbetaald
- [x] Toegang: één keer de blockchain lezen voor antwoord én reden (een haperende eerste lezing gaf "telt je niet als persoon"); een node-storing bij `ownerOf` is "probeer opnieuw", geen "nee"; het onthouden antwoord geldt alleen voor de ronde waarin het gegeven is; ongeldig adres → 400 i.p.v. "geen toegang"
- [x] KYC-markering alleen bij een wallet die echt wordt toegelaten, en ook bij automatisch uitbetalen (niet alleen bij openen)
- [x] Privacy: `/wallet/seen` geeft de laatste standen alleen nog aan een telefoon waarmee de wallet al eens instuurde
- [x] Koppelingen: Powerfox-reservering 2 minuten vast (als Tibber); Tibber neemt geen huis over dat al aan een andere wallet hangt; koppelpogingen ook per netwerkadres beperkt (20/uur); `/health`-domeinlijst niet meer vol te spammen
- [x] App: toetsenbord/schermlezer bleef vastzitten achter het walletscherm; offline wachtrij verloor een vastgelegde stand bij een verbindingswissel en probeerde "nog niet"-items nooit op tijd opnieuw; door de beheerder toegewezen meternummer verscheen niet in het formulier; taalwissel kon in de verkeerde taal eindigen; testnet-balk volgde de taal niet; weken/dagen rond zomer-/wintertijd; streak, kalender en "100 standen" tellen nu dezelfde standen; "eerste stand"-tekst gebruikt ook de stand van de server
- [x] Uitlezerkaart: "Verbonden" alleen bij een verse stand (met datum); geen valse "startpunt klopt niet"-kaart zonder fotostand; geen claimknop tijdens wachttijd of bij een te oude stand; "laat de computer aan" niet bij Powerfox/Tibber/MojElektro; resterende Engelse zinnen vertaald (20 talen)
- [x] Beheer: leeg veld zette een startpunt op 0; BLOCKED ook bij wallets van de blockchain; waarschuwing als de lijst afgekapt is
- [x] gul.js: één tarief alleen is geen stand meer; Mac weigert installeren vanuit Bureaublad/Documenten/Downloads (cron mag daar niet lezen) met de juiste opdracht; waarschuwing bij nvm/snap-node; Windows `--uninstall` verwijdert alle eigen taken; add-on 1.5.5
- Bewust zo gelaten: het maandrapport (PDF) blijft Engels — het PDF-lettertype heeft geen Griekse/Cyrillische letters. Een wallet-wissel stuurt heel even de oude meterlijst mee; die wordt direct overschreven

## Buitenstaander-audit (22 november) — 4 reviewers, elke bevinding gereproduceerd en nagelopen
- [x] Geld: een automatische stand werd gemeten tot het moment van uitbetalen i.p.v. het moment van meten (0,5 kWh in 1 uur leverde ±3,9 B3TR op); nu tot de tijd van de stand zelf
- [x] Geld: betalingslogboek — een uitbetaling wordt vóór het versturen vastgelegd; stopt de server halverwege, dan wordt hij na de herstart vanuit de chain afgerond (geen dubbele betaling meer; niet aangekomen → meter weer vrij); verloren/teruggedraaide uitbetalingen worden ook na een herstart gemeld
- [x] Geld: het slot "kort geleden al uitbetaald" kon 20 uur blijven staan zonder betaling (verloren antwoord van Upstash, stoppen tijdens het nemen); nu kort slot (15 min) dat pas na de uitbetaling wordt verlengd, en wordt teruggegeven als het antwoord zoekraakt; afsluiten wacht ook daarop
- [x] Overzetten testnet→mainnet: geen oude automatische standen, geen cloud-account dat al aan een andere wallet hangt, geen overlappend meternummer
- [x] Server: 6 trage uploads blokkeerden alle foto-uitbetalingen; open `/wallet/seen` kon de opslag laten groeien; wegwerpwallets lieten gebruikte handtekeningen groeien; handtekening wordt nu eerst gecontroleerd, pas na de toegangscheck verbruikt, met plafond
- [x] App: geen crash meer op oudere iPhones/Android (AbortSignal.timeout) of als een onderdeel niet laadt; crashscherm vertaald met herlaadknop; tijdlijn en Home-tegel van de uitlezer eerlijk; wisselen van wallet bewaart ieders meter; offline-wachtrij vraagt geen handtekeningen meer binnen de wachttijd; PDF via het deelmenu en jsPDF in de app zelf (cdnjs uit het beveiligingsbeleid); "Vergeet deze telefoon" voor iedereen; geen inzoomen op iOS; grotere tikvlakken; privacytekst noemt het walletadres
- [x] Bridge: één foute meting legde de bridge voorgoed stil; logbestand nu privé zonder wachtwoorden; cron op een eigen minuut; waarschuwing bij fnm; `iwr -UseBasicParsing` voor Windows; versie 1.5.6
- [x] CI: de add-on-controle kon nooit falen; nu vóór het buildscript, plus versieophoging verplicht bij een gewijzigde helper, standaardserver overal gelijk, testnet-build en gepubliceerde bestanden al bij de PR; `gul.js` wordt gepubliceerd vanuit een stap zonder npm; bridge-tests ook op Windows en macOS (sinds #215 alleen bij PR's die de bridge raken); sharp vastgepind
- [ ] Bewust niet gedaan / restpunten: `/ocr` zonder handtekening (max 300 per dag, schade beperkt); foto's: meten tot de EXIF-tijd (te omzeilen door EXIF te strippen); negatieve besparing doorrekenen (keuze eigenaar: beloningsregel); overgezette meters een mainnet-foto laten maken (botst met "testers hoeven niets opnieuw"); domeinlijst op testnet-`/health` kan vervuild worden (alleen informatief); HA-YAML in de handleiding met `!secret` (20 talen); `/wallet/seen` wordt bij het laden twee keer aangeroepen; meterLinks-plafond alleen relevant in de stand "iedereen"
- [x] Op een echte telefoon nagelopen door de eigenaar (27 november): maandrapport als pdf delen in VeWorld, en het bevestigingsvenster van "Vergeet deze telefoon" (Annuleren wist niets)
- [x] Windows-installatie van `gul.js` met `iwr -UseBasicParsing` (Windows 10, build 19045): door de eigenaar gedaan op 27 november. Zijn oude taak (van vóór 30 oktober) startte node zonder `conhost --headless` en opende elk uur een venster; opnieuw `--install` gaf de verborgen taak en stuurde meteen een stand
- [x] Verouderde helper: de app zegt het nu zelf, met de regel die hem bijwerkt (alleen die voor het eigen systeem als dat bekend is), bij een `gul.js` ouder dan 1.5.6 of zonder versie (vóór 1.5.3). Wie vóór 16 oktober installeerde had zijn meteradres (`--ip`/`--url`/`--tasmota`) alleen in de geplande taak; `--install` neemt het daar nu uit over (helper 1.5.7, add-on 1.5.7) (#222)

## Uitbetaling over te korte periodes (25 november)
- [x] De wekbeurt betaalde bij het einde van de wachttijd de stand die klaarlag, vaak een paar uur na de vorige opgenomen, terwijl de verse stand minuten later kwam: 0,36 en 0,16 B3TR voor 5 en 1 uur, en daartussen een afgetopte 4,00 over anderhalve dag. Een automatische uitbetaling wacht nu op een stand die minstens de wachttijd (20 uur, keuze eigenaar) na de vorige is opgenomen; de app zegt dan "betaald zodra de volgende stand binnenkomt" en toont geen claimknop (`AUTO_MIN_SPAN_MS`)

## Failmails en werkwijze (25 november)
- [x] Server tests faalde één keer op main: twee testbestanden kregen dezelfde vrije poort en een test sprak de nep-Redis van een ander aan. Ook de server zelf meldde bij een bezette poort "listening" en stopte stil (Express 5); nu stopt hij met een foutcode, en de tests wachten op hun eigen server (#213)
- [x] De branch werd tegelijk met een mislukte merge teruggezet, waardoor GitHub de PR sloot. Nu: `scripts/sync-after-merge.sh` weigert zolang de PR niet gemerged is, een hook blokkeert elke andere force-push, en `CLAUDE.md` legt de volgorde vast (#214)
- [x] Geen macOS-machine vrij bij GitHub: de job werd na 15 minuten afgebroken en Server tests (waar Render op wacht) faalde op een commit zonder bridge-wijziging. De Windows/macOS-tests draaien nu alleen bij PR's die de bridge raken (`bridge-desktop.yml`); Linux test de bridge nog bij elke commit (#215)
- [x] Eindcontrole vóór elk "klaar", ongevraagd: open punten, docs, nieuwe onderdelen echt gedraaid, geen mislukte runs, geen open PR's, alle talen, wat nog bij de eigenaar ligt (`CLAUDE.md`)

## Functies (25 november)
- [x] Badges: van 6 naar 12 (Op gang, Jaarrond, Alleskunner, Klimaatheld, Eerste tientje, Podium erbij); een vergrendelde badge toont hoe ver je bent ("23 / 100"), bovenaan "5 van 12 verdiend"; Klimaatheld gebruikt hetzelfde CO₂-getal als de tegel op Voortgang (#215)

## Afhakers na het registreren (2 december)
- [x] Veel wallets registreerden een meter en deden daarna niets. Het adminpaneel zei alleen "No rewards yet". Nu per wallet de stap waar hij staat: app geopend · meter alleen ingetypt (eerste foto niet gestuurd) · startpunt gezet, geen stand meer · standen maar boven de dagnorm · betaald; plus de laatste weigering (ook een automatische stand die niet betaald werd, bijvoorbeeld zonder stem vorige ronde). Bovenaan de tellingen; in `/health` en de watchdog-SNAPSHOT als `funnel` (alleen aantallen). Standen en weigeringen worden geteld vanaf 2 december (#238)
- [x] Adminpaneel: één keer ondertekenen per telefoon, daarna laden de lijsten (wallets, meldingen, rollen, meters) 30 dagen zonder handtekening (`ADMIN_SESSION_DAYS`). Elke wijziging vraagt nog steeds een eigen handtekening; "Sign out" beëindigt de sessie. Een wallet die de server als admin kent (`ADMIN_WALLETS`) ziet het paneel ook zonder nieuwe app-build (#238)
- [x] Registreren: de ingetypte stand heette "je startpunt", maar pas de eerste foto zet dat. Tekst in 20 talen aangepast (ook de help), Home zegt "Nog één stap: je eerste meterfoto", en na een eerste registratie opent de app meteen het fotoscherm (#238)
- [x] Waarom de toegangscheck een wallet tegenhield (geen GM NFT, niet gestemd, …) staat nu bij die wallet, bijgehouden bij het openen van de app en weer weg zodra hij erin mag; in `/health` als `funnel.blocked`. Bovenaan het adminpaneel het totaal aantal wallets; een tik op een wallet klapt een dropdown open met alles wat de server weet en een knop naar het walletscherm (#239)
- [x] Alle meldingen op één plek: "⚑ N flags to look at" bovenaan het adminpaneel (wanneer, welke wallet, wat), een tik opent die wallet; ⚑ op de regel en de meldingen in de dropdown. Het overzicht (totaal, stappen, meldingen) staat nu bovenaan, boven de toegangsinstellingen (#240)
- [x] Adminpaneel opnieuw ingedeeld: bovenaan één regel of uitbetalingen kunnen (pot, gas, of wat er mis is), dan het overzicht (totaal, stappen, meldingen), dan de wallets. Een tik op een stap toont alleen die wallets (met een knopje om terug te gaan). Wat op de keten staat in één regel in plaats van drie tegels. Toegang, systeemcontrole, pot en noodstop samen ingeklapt onderaan onder "Settings & checks" (#241)
- [x] Admin-wallet zonder meter: het registratiescherm biedt "Admin: open the admin panel without a meter" (#242)
- [x] Taalkeuze in Instellingen was groter dan de rest van de rij (16 px tegen inzoomen op iPhone); nu op rijformaat, de echte keuzelijst houdt 16 px (#242)
- [x] Intro spannender en speelser (keuze eigenaar 3 december, uit voorbeelden): dia's om door te vegen, elk met een eigen beweging — een plantje dat uit het logo groeit met live cijfers van mainnet (wallets, uitbetaalde B3TR), een meterfoto die gescand wordt, een meter die tot 6 van 8 kWh loopt met munten die je wallet in stuiteren, een druppeltje dat de levels op huppelt, en drie vinkjes met confetti. Nieuwe koppen in 20 talen; stil bij "minder beweging". Ook de bolletjes onderaan waren te dik (#246)
- [x] Meldingen afhandelen: "✓ Done" per melding en "✓ All done" in het adminpaneel, sinds #251 met de admin-sessie zonder handtekening (andere wijzigingen blijven ondertekend). Een afgehandelde melding verdwijnt uit de lijst en uit de telling (`/health` flaggedCount, watchdog "flagged"), maar blijft bewaard, zodat bijvoorbeeld een KYC-melding niet terugkomt. Lange transactiecodes lopen niet meer buiten beeld. "Uitleg" in Instellingen toont nu de nieuwe intro; de oude uitleg is weg (#247)
- [x] Na wisselen naar de admin-wallet en terug vroeg de app op de telefoon van de eigenaar opnieuw om de meter van zijn gewone wallet (alleen "Herstel mijn instellingen" hielp; 3 december; de taal bleef staan, dus de opslag was niet gewist). De app zette de meter van een wallet pas apart op het moment van wisselen. Nu bij elke opslag (registreren, herstellen, aanvullen) ook onder de wallet zelf; bij openen of terugwisselen pakt de app die kopie als de gewone opslag leeg is; en een lege meter overschrijft bij het wegwisselen nooit een goede kopie. Bewaakt door de end-to-end-test (#248, #249). Op de telefoon van de eigenaar nog één keer "Herstel", daarna houdt hij zijn kopie
- [x] Foto's in het adminpaneel (de eigenaar, 3 december): "📷 Photo" bij elke melding met een foto, en in de dropdown van een wallet "📷 Show photos" met zijn bewaarde foto's (nieuwste eerst, gemelde met een oranje rand en de reden). Bekijken gaat met de admin-sessie, zonder handtekening; verwijderen vraagt er nog wel een. Foto's worden op mainnet 7 dagen bewaard (`PHOTO_RETENTION_DAYS`) (#250)
- [x] VeDelegate: wie zijn GM NFT bij VeDelegate heeft staan, valt af (de NFT zit niet in de eigen wallet). Keuze eigenaar 3 december: niet nodig, blijft zo (#244, #245)

## Meterkaart en volgende beloning (12 december)
- [x] Doorlopende bridge (Docker, Home Assistant-add-on): na een stand in de wachttijd stuurt hij de volgende op het moment dat de server zegt dat hij betaald kan worden (`nextAt`), niet pas 12 uur later. Helper en add-on 1.5.8 (#272)
- [x] Menubalk: Androids knoppenbalk (48 px) bedekte de labels in een in-app-browser die tot onderaan tekent; tot 56 px telt nu mee (#272)
- [x] Meterkaart: de titel noemt Home Assistant net als de instellink; knop "📸 Maak nu de foto" onder de fotomelding; "nu" in de tijdlijn in dezelfde stijl als GISTEREN/VANDAAG (#272)
- [x] "Volledig klassement ↓" op Voortgang opende de lijst ver onder beeld, zodat het leek alsof de knop niets deed; hij scrolt er nu ook heen (#274)
- [ ] De Home Assistant-integratie (HACS, Python) kijkt nog niet naar `nextAt`: na een stand in de wachttijd komt de volgende pas na het ingestelde interval (standaard 12 uur)

## Walletcheck (17 december)
- [x] `WALLET_CHECK=flag` in Render (keuze eigenaar, 17-12): een wallet die uit dezelfde bron gevuld is als 3 andere (vaak een beurs) krijgt nu gewoon zijn beloning en komt alleen bij de meldingen. De watchdog toont de instelling (`walletCheck`) (#282)
- [x] Afgevinkte walletcheck-flags kwamen elke week terug (de controle draait elke 7 dagen opnieuw); nu geeft alleen een nieuwe bevinding weer een flag, dezelfde niet (#283)
- [x] Admin: de melding zei "funded by 0xff5b…1406" en het volledige adres stond nergens (de eigenaar, 19-12, bij de derde wallet uit die bron). De uitklapkaart van een wallet toont nu "Funded by" met het volledige bronadres, een explorer-link en "N other wallets here from this source"; een tik daarop toont die wallets in de lijst, en het zoekveld vindt wallets ook op bronadres (#286)
- [x] Admin: knop "✓ Bekende afzender" bij het bronadres in de uitklapkaart van een wallet (de eigenaar, 19-12; 0xff5b…1406 is volgens een gebruiker Coinbase). Vraagt een naam, één handtekening; daarna telt die bron niet meer mee in de walletcheck, en de open meldingen die alleen "gevuld door" die bron zeggen worden afgehandeld. Een melding met nog iets anders erin (signaleringen, nieuwe wallet) blijft staan. "niet meer bekend" draait het terug (#288)
- [x] Adminpaneel in het Nederlands (de eigenaar, 19-12: "geen Engels"): alle schermteksten, de meldingen (de server bewaart ze in het Engels; `src/adminFlags.js` vertaalt de bekende zinnen bij het tonen, onbekende tekst blijft zoals hij is), de redenen waarom een wallet geweigerd werd (de server stuurt ze via `/admin/wallets` in het Nederlands mee), de bevestigingen en meldingen van admin-acties, en de knop in Instellingen. Datums als "19 dec" (#287)
- [x] Nog Engels in het adminpaneel (de eigenaar, 20-12, schermafbeelding): een geweigerde automatische stand stond er als "automatic reading not paid: automatic payouts are paused…". De server zet dat voorvoegsel ervoor, en daardoor herkende de vertaaltabel de zin niet. Nu: "automatische stand niet betaald: " + de vertaalde reden (#292)

## Controlefoto (18 december)
- [x] Een zelfgebouwde lezer stuurt zijn stand precies als de wachttijd afloopt, dus een foto viel altijd in de wachttijd en werd geweigerd ("er is al een stand verstuurd"). Een foto van de meter van je eigen lezer telt tijdens de wachttijd nu als controlefoto: geen beloning, de 30-dagenklok begint opnieuw en de foto wordt met de lezer vergeleken. Alle fotocontroles gelden gewoon; een stand onder de laatst betaalde blijft geweigerd. Powerfox, Tibber en MojElektro hebben geen herhaalfoto nodig en houden de wachttijd. De knop "📸 Maak nu de foto" op de meterkaart opent nu de fotostap. FAQ in 20 talen (#284)
- [x] Dubbele fotoknop (screenshot eigenaar, 20-12): de grote knop "Maak de meterfoto" onderaan opende niets, hij scrolde alleen naar het fotovak; weg. De link "Opent de camera niet? Kies hier je foto" is nu de volle knop "📸 Maak de meterfoto" onder het fotovak (telefoon biedt Camera of Bestanden; foto's ouder dan een paar minuten blijven geweigerd) (#298)
- [x] Fotoknop alleen camera (keuze eigenaar, 21-12): "📸 Maak de meterfoto" vraagt nu net als het fotovak de achtercamera (`capture`), geen bestand kiezen. Een browser die toch bestanden aanbiedt: een foto ouder dan 15 minuten wordt geweigerd (#300)
- [x] Twee standen op één dag (vraag eigenaar, 20-12; keuze 21-12: "dat kan nooit"): naast de 20 uur wachttijd nu ook hooguit één stand per kalenderdag, Nederlandse tijd, voor foto's en automatische meters. De app telt af tot dat moment (`ONE_READING_PER_DAY`, `DAY_TZ`) (#299)

## Audit (20 december) — techniek, ontwerp, toegankelijkheid
Code gelezen, alle 56 schermen van de browsertest bekeken, een toegankelijkheidsscan (axe, WCAG 2.1 AA) op elk scherm, npm audit, de grootte van de app gemeten. Niets kritieks; contrast overal in orde.
- [x] "Stel er een in — geen foto's nodig" (Home) en "geen foto's, niets te typen" (uitlezer) klopten niet: een uitlezer heeft één foto per 30 dagen nodig. Nu "één foto per maand is genoeg", in alle 22 talen (#293)
- [x] Serverpakketten bijgewerkt zonder grote versiesprong (`ws`, `ethers`, `viem`, `semver`): npm audit op de server nu 0 meldingen (#293)
- [x] Toegankelijkheid: de schermtitel is een `h1`, de inhoud staat in een `<main>`, de online/offline-stip heeft een rol, het introscherm en de tokenvakken zijn met het toetsenbord te bereiken (#293)
- [x] Admin: per wallet hoe vaak hij geweigerd is, en bij "geen eerste foto" hoeveel het probeerden en werden geweigerd tegenover nooit verstuurd; `/health` telt `registeredOnlyTried` (#293)
- [x] "Laatst geweigerd" bleef staan nadat de wallet het opnieuw probeerde en wel werd goedgekeurd (vraag eigenaar, 21-12, wallet 0xe6b6…d26d: geweigerd voor 12540, op de foto stond 125480; wel 4 B3TR uitbetaald). Een geweigerde inzending betaalt nooit (op mainnet start de server alleen met de strenge fotocontrole); die 4 B3TR hoort bij een andere stand die wel door de controle kwam. Nu wist een goedgekeurde stand of controlefoto de laatste weigering; het aantal weigeringen blijft. Oude weigeringen van vóór een latere stand worden niet meer getoond en tellen niet mee in `refused` (#303)
- [x] Meter-scherm: de gekozen knop (Foto/Automatisch) is nu gevuld en zegt dat hij gekozen is; de kop van het instelblok herhaalt de lijst niet meer ("Uitlezer instellen of wijzigen") (#294)
- [x] "Verwachte beloning": groter lettertype, bij bijna geen verbruik één regel in plaats van twee, en de uitleg over de norm achter "Hoe wordt dit berekend?" (#294)
- [x] Toegangsscherm: bovenaan "Je volgende stap" met één zin (in de volgorde NFT → hoofdwallet → schoon Passport → niveau → stemmen → persoon) en één knop, in 22 talen (#294)
- [x] De walletkoppeling laadt pas na het eerste scherm (op de achtergrond, of meteen bij "Verbinden"); wie al verbonden is krijgt hem direct, zoals eerst. Bij openen 407 KB in plaats van 847 KB (gzip) (#296)
- [ ] App-pakketten: 7 meldingen via `@vechain/dapp-kit`; vraagt een grotere update, apart testen met VeWorld
- [x] Klein: twee standen op één dag krijgen elk hun tijd als label; "— production" vertaald; voorbeeldtekst cursief en grijs, zodat hij niet ingevuld lijkt, en de knop "Instellen afronden" duidelijk uit tot alles is ingevuld; "Top 3 —" zegt nu "nog geen ranglijst"; foutscherm in de taal van de telefoon; `check-langs` vindt nu ook dubbele sleutels (#297)
- [x] Om te weten: `/wallet/seen` telt per adres hooguit 20 nieuwe wallets per dag mee in de trechter (`SEEN_NEW_PER_DAY`); lezen (GET) heeft een eigen ruimte van 120 per minuut per adres (`READ_RATE_PER_MIN`), insturen blijft 30, zodat een gedeeld mobiel adres (CGNAT) niet zo snel vastloopt (#297)
- [x] Teamdeel op 20% gaf alleen "execution reverted" (screenshot eigenaar, 20-12): het contract weigert omdat de verbonden wallet niet de app-admin is (de 20% zelf mag; pas boven 100% weigert het). De app noemt die reden nu, en het adminpaneel zegt vooraf wie de app-admin is als je verbonden wallet dat niet is. "Afmelden" kreeg een uitleg: het stopt alleen de admin-sessie op die telefoon (#297)
- [x] `src/App.jsx` opgesplitst: de schermen in `src/screens/` (opdracht eigenaar, 21-12) (#301)

## "Failed to fetch" bij insturen (20 december)
Een gebruiker (wallet 0x9ac7…f9e2) zag "❌ Submission failed: Failed to fetch": de telefoon kreeg geen antwoord van de server. De server draaide daarna gewoon, er was niets uitbetaald; de oorzaak zelf (verbinding weg, herstart of een te trage uitbetaling achter Cloudflare) is vanaf hier niet te zien.
- [x] De weigering tijdens een herstart ("de server start opnieuw") kwam vóór CORS en was daardoor voor de app onleesbaar; nu erna, met test (#295)
- [x] Geen antwoord van de server: de app zegt het in de eigen taal ("geen antwoord van de server … kijk eerst in je geschiedenis"), niet meer "Failed to fetch", in 22 talen, met browsertest (#295)
- [x] Een foto telde als "gebruikt" zodra de app hem had gecontroleerd, nog vóór het insturen: na zo'n mislukte inzending werd dezelfde foto daarna geweigerd als dubbel. Nu pas als de server hem heeft aangenomen (of hij offline in de wachtrij staat), met browsertest beide kanten op (#295)
- [ ] Als het terugkomt: Render-logboek rond dat tijdstip bekijken (eigenaar); een uitbetaling die langer dan 100 s duurt, kan Cloudflare afbreken zonder leesbaar antwoord

## Bewust zo gelaten
- Tijdverschuiving bij automatische standen: geaccepteerd risico (zie `docs/MAINNET.md`)
- Captcha staat uit
- Twee app-versies delen één domein
- Gekleurde emoji in menu, intro en badges: keuze van de eigenaar (2026-11-01), lijn-iconen voelden te eentonig
