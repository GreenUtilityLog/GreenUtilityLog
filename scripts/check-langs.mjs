// ── Checks the app's languages (run in CI, next to the build) ─────────────────
// A text that is missing, lost a {placeholder} or a link, or dropped the ⚠️/❌ at
// its start (the app uses that to keep an error on screen) shows up wrong in the
// app without failing the build. This checks the five built-in languages and every
// extra one in src/lang/, and the Help and FAQ in each.
//   node scripts/check-langs.mjs
import { readdirSync, readFileSync } from "node:fs";
import { TEXTS, CORE_LANGS, EXTRA_LANGS, LANGS, loadLang, langPack, plural } from "../src/i18n.js";
import { HELP_I18N, HELP_MAINNET } from "../src/help.js";

const problems = [];
const bad = (msg) => problems.push(msg);
const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
const urls = (s) => [...s.matchAll(/https?:\/\/[^\s)"'”]+/g)].map((m) => m[0].replace(/[.,;:]+$/, "")).sort();
// The emoji a text starts with, if any.
const lead = (s) => (/^(\p{Extended_Pictographic}️?)/u.exec(s) || [])[1] || "";
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

// Plural forms: "{n:one=day|other=days}" needs an "other" and a {n} that is a real
// placeholder of the text; "day(s)" / "dag(en)" is what they replace and reads
// unfinished on screen.
function checkPlurals(where, s, en) {
  for (const m of s.matchAll(/\{(\w+):([^{}]*)\}/g)) {
    const [, k, forms] = m;
    if (!ph(en).split(",").includes(k)) bad(`${where}: plural {${k}:…} has no {${k}} in the English text`);
    const cats = forms.split("|").map((f) => f.split("=")[0]);
    if (!cats.includes("other")) bad(`${where}: plural {${k}:…} has no "other=" form`);
    for (const c of cats) if (!["zero", "one", "two", "few", "many", "other"].includes(c)) bad(`${where}: plural form "${c}" is not a plural category`);
  }
  if (/[\p{L}]\((s|e|en|er|ar|a|le|es|ken)\)/u.test(s.replace(/\{\w+:[^{}]*\}/g, ""))) bad(`${where}: "(s)"-style plural; use {n:one=…|other=…}`);
}

// One translated text against its English source.
function compare(where, en, tr) {
  if (!nonEmpty(tr)) return bad(`${where}: missing`);
  checkPlurals(where, tr, en);
  if (ph(tr) !== ph(en)) bad(`${where}: placeholders {${ph(tr)}} instead of {${ph(en)}}`);
  const ue = urls(en), ut = urls(tr);
  for (const u of ue) if (!ut.includes(u)) bad(`${where}: link ${u} is missing`);
  if (lead(en) !== lead(tr)) bad(`${where}: starts with "${lead(tr)}" instead of "${lead(en)}"`);
  // **bold** marks (the reader setup steps render them): as many as in English.
  const stars = (s) => (s.match(/\*\*/g) || []).length;
  if (stars(tr) !== stars(en)) bad(`${where}: ${stars(tr)} ** marks instead of ${stars(en)}`);
}

// Help: the same steps and answers as the English, in the same order.
const HELP_FIELDS = ["subtitle", "quick", "faqLabel", "close", "feedback"];
const MAINNET_FIELDS = ["connect", "earn", "real", "wallet"];
const atTestnet = (list, f) => list.map((x, i) => (/testnet/i.test(x[f]) ? i : -1)).filter((i) => i >= 0).join(",");
function checkHelp(code, L, mainnet) {
  const E = HELP_I18N.en;
  if (!L) return bad(`${code} help: missing`);
  for (const f of HELP_FIELDS) compare(`${code} help.${f}`, E[f], L[f]);
  if (L.steps?.length !== E.steps.length) bad(`${code} help: ${L.steps?.length} steps instead of ${E.steps.length}`);
  if (L.faqs?.length !== E.faqs.length) bad(`${code} help: ${L.faqs?.length} answers instead of ${E.faqs.length}`);
  E.steps.forEach((s, i) => { compare(`${code} help step ${i + 1} title`, s.t, L.steps?.[i]?.t); compare(`${code} help step ${i + 1}`, s.d, L.steps?.[i]?.d); });
  E.faqs.forEach((f, i) => { compare(`${code} help question ${i + 1}`, f.q, L.faqs?.[i]?.q); compare(`${code} help answer ${i + 1} ("${f.q}")`, f.a, L.faqs?.[i]?.a); });
  // The mainnet build swaps the parts that mention testnet, by position (src/App.jsx helpFor).
  if (code !== "en" && L.steps && L.faqs) {
    if (atTestnet(L.steps, "d") !== atTestnet(E.steps, "d")) bad(`${code} help: the testnet steps sit elsewhere than in English`);
    if (atTestnet(L.faqs, "a") !== atTestnet(E.faqs, "a")) bad(`${code} help: the testnet answers sit elsewhere than in English`);
  }
  if (!mainnet) return bad(`${code} helpMainnet: missing`);
  for (const f of MAINNET_FIELDS) compare(`${code} helpMainnet.${f}`, HELP_MAINNET.en[f], mainnet[f]);
}

// A key written twice: the later row silently replaces the earlier one, so one of
// the two texts is never shown (p.noRank once had two meanings this way).
{
  const dupes = (src, re) => { const seen = new Set(), out = new Set(); for (const m of src.matchAll(re)) (seen.has(m[1]) ? out : seen).add(m[1]); return [...out]; };
  const core = readFileSync(new URL("../src/i18n.js", import.meta.url), "utf8");
  for (const k of dupes(core, /^\s*\["([\w.:-]+)",/gm)) bad(`src/i18n.js: "${k}" is there twice`);
  for (const f of readdirSync(new URL("../src/lang/", import.meta.url)).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(new URL(`../src/lang/${f}`, import.meta.url), "utf8");
    for (const k of dupes(src, /^\s*"([\w-]+\.[\w.:-]+)":/gm)) bad(`src/lang/${f}: "${k}" is there twice`);
  }
}

// The built-in languages.
for (const [key, row] of Object.entries(TEXTS)) {
  if (!nonEmpty(row.en)) bad(`${key}: no English`);
  else checkPlurals(`en ${key}`, row.en, row.en);
  for (const code of Object.keys(CORE_LANGS)) if (code !== "en") compare(`${code} ${key}`, row.en, row[code]);
}
for (const code of Object.keys(CORE_LANGS)) checkHelp(code, HELP_I18N[code], HELP_MAINNET[code]);

// The extra languages: each file listed in i18n.js, and each listed one a file.
const files = readdirSync(new URL("../src/lang/", import.meta.url)).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
for (const f of files) if (!EXTRA_LANGS.includes(f) && f !== ".gitkeep") bad(`src/lang/${f}.js is not listed in EXTRA in src/i18n.js`);
// `node scripts/check-langs.mjs it el` checks only those extra languages.
const only = process.argv.slice(2);
for (const code of EXTRA_LANGS) {
  if (only.length && !only.includes(code)) continue;
  if (CORE_LANGS[code]) { bad(`${code} is built in and listed as extra`); continue; }
  try { await loadLang(code); } catch (e) { bad(`${code}: can't load (${e.message})`); continue; }
  const pack = langPack(code);
  if (pack.name !== LANGS[code]) bad(`${code}: name "${pack.name}" differs from "${LANGS[code]}" in i18n.js`);
  const texts = pack.texts || {};
  for (const k of Object.keys(texts)) if (!TEXTS[k]) bad(`${code}: "${k}" is not a key (any more)`);
  for (const [key, row] of Object.entries(TEXTS)) compare(`${code} ${key}`, row.en, texts[key]);
  checkHelp(code, pack.help, pack.helpMainnet);
}

// plural() itself: the language's own rule picks the form, "other" when a form is missing.
const P = "one=day|few=dana|other=days";
for (const [lang, n, want] of [["en", 1, "day"], ["en", 0, "days"], ["en", 2, "days"], ["hr", 3, "dana"], ["hr", 5, "days"], ["ro", 2, "dana"], ["ro", 20, "days"], ["xx-unknown", 1, "day"]])
  if (plural(lang, n, P) !== want) bad(`plural("${lang}", ${n}) gave "${plural(lang, n, P)}" instead of "${want}"`);
if (plural("en", 1, "other=days") !== "days") bad(`plural without "one=" should fall back to "other"`);

// A reader sends readings by itself, but the server wants a photo of the meter every so
// many days. Help and the guide said "you never photograph again" in every language until
// 27 December; both now name the number of days, and it has to be the server's.
const photoDays = /AUTO_PHOTO_EVERY_DAYS \|\| (\d+)/.exec(readFileSync(new URL("../server/config.js", import.meta.url), "utf8"))?.[1];
const saysDays = (s) => new RegExp(`(?<!\\d)${photoDays}(?!\\d)`).test(s || "");
if (!photoDays) bad("server/config.js: AUTO_PHOTO_EVERY_DAYS not found");
const reader = HELP_I18N.en.faqs.findIndex((f) => f.q.startsWith("Automatic reading"));
for (const code of Object.keys(LANGS)) {
  const help = HELP_I18N[code] || langPack(code)?.help;
  if (help && !saysDays(help.faqs?.[reader]?.a?.split("\n")[0])) bad(`${code} help "Automatic reading": doesn't say a photo is needed every ${photoDays} days`);
}
const intros = [...readFileSync(new URL("../docs/guide.html", import.meta.url), "utf8").matchAll(/<header class="hero">.*?<p class="lede">(.*?)<\/p>/gs)].map((m) => m[1]);
if (intros.length !== Object.keys(LANGS).length) bad(`docs/guide.html: ${intros.length} introductions instead of ${Object.keys(LANGS).length}`);
for (const t of intros) if (!saysDays(t)) bad(`docs/guide.html: an introduction doesn't say a photo is needed every ${photoDays} days: "${t.slice(0, 60)}…"`);

if (problems.length) {
  console.error(`${problems.length} problem(s) in the app's languages:\n  ` + problems.slice(0, 200).join("\n  "));
  process.exit(1);
}
console.log(`languages ok: ${Object.keys(TEXTS).length} texts in ${Object.keys(LANGS).length} languages (${Object.keys(LANGS).join(", ")}), with Help`);
