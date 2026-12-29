// ── Flag reasons in Dutch, for the admin panel ──────────────────────────────────
// The server stores each flag's reason as English text (server/index.js addFlag,
// walletcheck.js, verify.js), and old flags keep the words they were stored with.
// The owner reads the admin panel in Dutch (19 December: "zet het adminpaneel in
// het Nederlands"), so the known phrases are translated when shown. A reason is
// often several findings joined with " · ", "; " or ","; each rule rewrites one
// phrase in place, so a mix of known and unknown text stays readable. Text no
// rule knows (an AI verdict, a new phrase) is shown as it came.

const U = "(kWh|m³|L|l)";
const RULES = [
  // Wallet check (walletcheck.js)
  [/^wallet check: /, "walletcheck: "],
  [/blacklisted by VeBetterDAO/g, "op de zwarte lijst van VeBetterDAO"],
  [/signalled (\d+)x by VeBetterDAO apps/g, "$1× gesignaleerd door VeBetterDAO-apps"],
  [/funded by (0x[0-9a-f]+…[0-9a-f]+), like (\d+) other wallets? here/gi, (_, f, n) => `gevuld door ${f}, net als ${n} andere wallet${n === "1" ? "" : "s"} hier`],
  [/new wallet, no history on chain, not a person to the VeBetterDAO passport/g, "nieuwe wallet, geen geschiedenis op de chain, geen persoon volgens het VeBetterDAO-paspoort"],
  [/new wallet, no history on chain/g, "nieuwe wallet, geen geschiedenis op de chain"],
  [/wallet first seen (\d+) day\(s\) ago/g, (_, n) => `wallet ${n} dag${n === "1" ? "" : "en"} geleden voor het eerst gezien`],
  [/ — meter readings recorded without a reward/g, " — meterstanden vastgelegd zonder beloning"],
  // Payouts (index.js)
  [/payout reverted on-chain: /g, "uitbetaling op de chain teruggedraaid: "],
  [/payout never landed \(expired\): /g, "uitbetaling nooit aangekomen (verlopen): "],
  [/B3TR not received \(tx (0x[0-9a-f]+)\) — the reading was used up; compensate or reset this meter's cooldown/g, "B3TR niet ontvangen (tx $1) — de stand is opgebruikt; compenseer of zet de wachttijd van deze meter terug"],
  [/payout of ([\d.]+) B3TR \(tx (0x[0-9a-f]+)\) was sent but not recorded when the server stopped — recorded afterwards from the chain/g, "uitbetaling van $1 B3TR (tx $2) was verstuurd maar niet vastgelegd toen de server stopte — achteraf vastgelegd vanaf de chain"],
  [/signals reset by the VeBetterDAO Foundation after KYC/g, "signaleringen gewist door de VeBetterDAO Foundation na KYC"],
  [/ — allowed in, review if needed/g, " — toegelaten, bekijk het zo nodig"],
  // Phones and devices
  [/refused: this phone was already used by /g, "geweigerd: deze telefoon werd al gebruikt door "],
  [/phone shared with /g, "telefoon gedeeld met "],
  [/same device fingerprint as (\d+) other wallets/g, "zelfde apparaatkenmerk als $1 andere wallets"],
  [/the app sent no device id/g, "de app stuurde geen apparaat-id"],
  // Photos
  [/^check photo: /, "controlefoto: "],
  [/refused: photo nearly identical \((\d+)\/64\) to one paid to (\S+) — same meter, another wallet\?/g, "geweigerd: foto bijna gelijk ($1/64) aan een uitbetaalde foto van $2 — zelfde meter, andere wallet?"],
  [/photo resembles one paid to (\S+) \((\d+)\/64\)/g, "foto lijkt op een uitbetaalde foto van $1 ($2/64)"],
  [/server OCR did not find (\S+) on the photo \(read nothing\)/g, "de server vond $1 niet op de foto (niets gelezen)"],
  [/server OCR did not find (\S+) on the photo \(read ([^)]*)\)/g, "de server vond $1 niet op de foto (gelezen: $2)"],
  [/meter number (\S+) not found on the photo/g, "meternummer $1 niet gevonden op de foto"],
  [/says the meter has one reading, but the photo shows (\S+)/g, "zegt dat de meter één stand heeft, maar op de foto staat $1"],
  [/tariff register (\d+) was due on the photo but not shown/g, "telwerk $1 moest op de foto, maar stond er niet op"],
  [/photo carried no EXIF capture date/g, "foto zonder EXIF-opnamedatum"],
  [/client checks were inconclusive/g, "controles in de app waren niet eenduidig"],
  [/\breading_not_in_photo\b/g, "stand niet op de foto (app)"],
  [/\bphoto_unreadable\b/g, "foto onleesbaar (app)"],
  [/\bmeter_not_confirmed\b/g, "meternummer niet bevestigd (app)"],
  [/\bhigh_usage\b/g, "hoog verbruik (app)"],
  [/total of (\d+) tariff registers \(([^)]*)\), photo matched (\S+)/g, "totaal van $1 telwerken ($2), foto kwam overeen met $3"],
  [/total of (\d+) tariff registers \(([^)]*)\)/g, "totaal van $1 telwerken ($2)"],
  // Usage (verify.js)
  [new RegExp(`almost no usage: ([\\d.]+) ${U} over ([\\d.]+) day\\(s\\) — recorded without a reward`, "g"), "bijna geen verbruik: $1 $2 in $3 dag(en) — vastgelegd zonder beloning"],
  [new RegExp(`sudden fall: ([\\d.]+) ${U}/day after a week of ([\\d.]+)/day \\(before that ([\\d.]+)/day\\)`, "g"), "plotselinge daling: $1 $2/dag na een week van $3/dag (daarvoor $4/dag)"],
  [new RegExp(`sudden drop: ([\\d.]+) ${U}/day against its own average of ([\\d.]+)/day`, "g"), "plotselinge daling: $1 $2/dag tegen het eigen gemiddelde van $3/dag"],
  [/ \(reader\)/g, " (uitlezer)"],
  // Readers and starting points
  [/photo (\S+) is (\S+) (\S*) ?ahead of the reader's last reading (\S+) \(([^;]*); more than (\S+) could be used since\) — automatic payouts paused until this flag is resolved/g,
    (_, p, a, u, r, src, n) => `foto ${p} staat ${a}${u ? ` ${u}` : ""} voor op de laatste stand van de uitlezer ${r} (${src}; sindsdien kan niet meer dan ${n} verbruikt zijn) — automatische uitbetalingen staan stil tot deze melding is afgehandeld`],
  [/starting point moved (\S+) → (\S+) (\S*) ?\(([^,]+), meter ([^)]+)\) at the owner's request/g,
    (_, a, b, u, util, m) => `startpunt verplaatst ${a} → ${b}${u ? ` ${u}` : ""} (${util}, meter ${m}) op verzoek van de eigenaar`],
  [/tariff registers reconciled /g, "telwerken rechtgezet "],
  [/, electric, meter /g, ", stroom, meter "],
  [/\(electric, meter /g, "(stroom, meter "],
  [/ \(app\),/g, " (app), "],
];

export function flagNl(reason) {
  let s = String(reason ?? "");
  for (const [re, to] of RULES) s = s.replace(re, to);
  return s;
}
