// Help answers "Do I have to use less every day?" (asked on X, 26 December: people read
// the target as "less than yesterday" and 5 kWh as a limit). In every language, and with
// the numbers the server really uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXTRA_LANGS, langPack, loadLang } from "../../src/i18n.js";
import { HELP_I18N } from "../../src/help.js";
import { FRUGAL_B3TR_PER_DAY, FRUGAL_FLOOR_PER_DAY, FRUGAL_PER_DAY, OWN_MARGIN, OWN_MIN_DAYS, OWN_WINDOW_DAYS, computeReward, frugalBonus, targetFor } from "../config.js";

test("Help says how the target moves, in every language, with the server's own numbers", async () => {
  const at = HELP_I18N.en.faqs.findIndex((f) => f.q === "Do I have to use less every day?");
  assert.ok(at >= 0, "the question is in Help");
  const all = { ...HELP_I18N };
  for (const l of EXTRA_LANGS) { await loadLang(l); all[l] = langPack(l).help; }
  assert.equal(Object.keys(all).length, 22);
  const wants = [Math.round(OWN_MARGIN * 100), OWN_WINDOW_DAYS, OWN_MIN_DAYS, `${FRUGAL_PER_DAY.electric} kWh`, `${FRUGAL_FLOOR_PER_DAY.electric} kWh`, `${FRUGAL_B3TR_PER_DAY} B3TR`];
  for (const [l, h] of Object.entries(all)) {
    for (const w of wants) assert.match(h.faqs[at].a, new RegExp(`(?<!\\d)${w}`), `${l}: ${w}`);
    assert.equal(h.faqs[at].a.split("\n").length, 2, `${l}: two paragraphs`);
  }
});

test("the example in that answer is what the server pays", () => {
  const now = Date.now(), day = 86400000;
  const month = Array.from({ length: 30 }, (_, i) => ({ t: now - (i + 0.5) * day, usage: 10, days: 1 }));
  const target = targetFor("electric", month, now).perDay;
  assert.equal(target, 9, "10 kWh a day on average: a target of 9");
  assert.equal(computeReward("electric", 8, 1, target), computeReward("electric", 0.9, 1, 1.9), "8 used: paid for 1 kWh");
  const next = targetFor("electric", [{ t: now, usage: 8, days: 1 }, ...month.slice(0, 29)], now).perDay;
  assert.ok(next > 8.9 && next < 9, `the next day still about 9 (${next})`);
  assert.equal(computeReward("electric", 12, 1, target), 0, "a day above it: nothing, and nothing taken");
  assert.equal(frugalBonus("electric", 5, 1), 2);
  assert.equal(frugalBonus("electric", 0.9, 1), 0, "not under 1 kWh a day");
});
