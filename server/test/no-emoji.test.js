// The app draws its own icons (ICONS in src/App.jsx); a loose emoji looks different on
// every phone and off next to them. Only two places keep one: a message that pops up
// starts with a sign that says what kind it is (showToast draws the icon for it), and the
// picture someone picks for their profile. The admin panel follows the same rule (26
// December); its actions return their pop-up message (run(…, () => "✅ …")).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { EXTRA_LANGS, CORE_LANGS, TEXTS, langPack, loadLang } from "../../src/i18n.js";
import { HELP_I18N, HELP_MAINNET } from "../../src/help.js";

// ✓ ✕ ↗ › are plain signs, not emoji.
const EMOJI = /[\u{1F000}-\u{1FAFF}\u2600-\u2712\u2714\u2716-\u27BF\u2B00-\u2BFF\u23E9-\u23FF\u2139]\uFE0F?/u;
const MESSAGE = /^(s\.|reg\.restore\.(ok|fail)|set\.(langFail|report)|noacc\.copied|f\.(writeFirst|opening|noMail|copied|copyFail)|fix\.done|auto\.otherWallet|p\.(photoBad|saveBlocked)|r\.held)/;
const wrong = (key, v) => EMOJI.test(MESSAGE.test(key) ? v.replace(new RegExp(`^${EMOJI.source}`, "u"), "") : v);

test("no emoji in the app's texts, in any language", async () => {
  const bad = [];
  for (const [k, row] of Object.entries(TEXTS)) for (const l of Object.keys(CORE_LANGS)) {
    const v = Array.isArray(row) ? row[Object.keys(CORE_LANGS).indexOf(l)] : row[l];
    assert.equal(typeof v, "string", `${k} in ${l}`);
    if (wrong(k, v)) bad.push(`${l} ${k}: ${v.slice(0, 60)}`);
  }
  for (const l of EXTRA_LANGS) {
    await loadLang(l);
    const pack = langPack(l);
    assert.ok(Object.keys(pack.texts).length > 500, l);
    for (const [k, v] of Object.entries(pack.texts)) if (wrong(k, v)) bad.push(`${l} ${k}: ${v.slice(0, 60)}`);
    if (EMOJI.test(JSON.stringify({ ...pack, texts: null }))) bad.push(`${l} help`);
  }
  if (EMOJI.test(JSON.stringify([HELP_I18N, HELP_MAINNET]))) bad.push("help");
  assert.deepEqual(bad, []);
});

// The start of a message an admin action returns: that one may keep its sign.
const popUp = (l) => l.replace(new RegExp(`(=> |return )(["\`])${EMOJI.source}`, "gu"), "$1$2");

test("no emoji in the screens themselves", () => {
  const SRC = new URL("../../src/", import.meta.url);
  const files = readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith(".jsx"));
  const bad = files.flatMap((f) => readFileSync(new URL(f, SRC), "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).split("\n")
    .map((l, i) => [i + 1, l.replace(/(^|\s)\/\/.*/, "")])
    .filter(([, l]) => EMOJI.test(popUp(l)) && !/showToast\(|onToast\?\.\(|\.test\(raw\)|AVATARS =/.test(l))
    .map(([n, l]) => `${f}:${n} ${l.trim().slice(0, 100)}`));
  assert.deepEqual(bad, []);
});
