// The app and the server must reckon the same way: the app previews a reward and
// counts down to the next reading, the server pays and refuses. Both carry a copy of
// the rules (the comments say "MUST match"); since the app's rules moved into
// src/lib/rules.js, away from the screens, this test holds the two copies side by
// side instead of trusting the comments.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as server from "../config.js";
import * as app from "../../src/lib/rules.js";
import { savingOf } from "../reward.js";

const UTILS = ["electric", "gas", "water", "solar"];

test("rates of the meters the app offers, targets, base and which meters save", () => {
  for (const u of app.UTILS) assert.equal(u.rate, server.RATES[u.id], `rate of ${u.id}`);
  assert.deepEqual(app.USAGE_BENCHMARK, server.USAGE_BENCHMARK);
  assert.deepEqual(app.REWARD_BASE, server.REWARD_BASE);
  assert.deepEqual([...app.SAVING_UTILS].sort(), [...server.SAVING_UTILS].sort());
});

test("the plausible usage per day", () => {
  for (const u of UTILS) assert.deepEqual([app.USAGE_RANGES[u].min, app.USAGE_RANGES[u].max], server.USAGE_BOUNDS[u], u);
});

test("the span of a reading", () => {
  assert.equal(app.MAX_SPAN_DAYS, server.MAX_SPAN_DAYS);
  assert.equal(app.MIN_SPAN_DAYS, server.MIN_SPAN_DAYS);
  for (const h of [0, 0.5, 1, 6, 20, 24, 30, 72, 24 * 7, 24 * 30, NaN]) {
    assert.equal(app.spanDays(h * 3600e3), server.spanDays(h * 3600e3), `${h} h`);
  }
});

test("the reward for the same reading is the same, to the cent", () => {
  app.RULES.maxPayout = server.MAX_PAYOUT_PER_SUBMISSION;
  let n = 0;
  for (const u of app.UTILS.map((x) => x.id)) {
    for (const usage of [0, 0.5, 2, 3.3, 5, 7.9, 8, 12, 40]) {
      for (const days of [1 / 24, 0.4, 1, 1.5, 3, 7, 10]) {
        for (const perDay of [8, 4.5, 2.25, 11]) {
          assert.equal(app.computeReward(u, usage, days, perDay), server.computeReward(u, usage, days, perDay), `${u} ${usage} over ${days} d against ${perDay}`);
          n++;
        }
      }
    }
  }
  assert.ok(n > 200);
});

test("staying frugal: the same limit, amount and bonus", () => {
  assert.equal(app.RULES.frugalKwhPerDay, server.FRUGAL_PER_DAY.electric);
  assert.equal(app.RULES.frugalPerDay, server.FRUGAL_B3TR_PER_DAY);
  assert.equal(app.FRUGAL_MIN_SPAN_DAYS, server.FRUGAL_MIN_SPAN_DAYS);
  assert.deepEqual(app.FRUGAL_FLOOR_PER_DAY, server.FRUGAL_FLOOR_PER_DAY);
  for (const u of UTILS) {
    for (const usage of [0, 0.5, 0.99, 1, 3.3, 4.99, 5, 5.01, 6.9, 7, 9, 10, 11, 34, 36]) {
      for (const days of [1 / 24, 0.5, 0.74, 0.75, 1, 2, 7, 10]) {
        assert.equal(app.frugalBonus(u, usage, days), server.frugalBonus(u, usage, days), `${u} ${usage} over ${days} d`);
      }
    }
  }
});

test("one reading a day: the next calendar day starts at the same moment", () => {
  // Every hour across a year, both summer-time changes included.
  const from = Date.parse("2026-12-01T00:00:00Z");
  for (let t = from; t < from + 400 * 86400e3; t += 3600e3 + 17e3) {
    assert.equal(app.nextDayStartAfter(t), server.nextDayStartAfter(t), new Date(t).toISOString());
  }
});

test("and the next reading may come at the same moment", () => {
  app.RULES.cooldownMs = server.COOLDOWN_MS;
  app.RULES.oneReadingPerDay = server.ONE_READING_PER_DAY ? 1 : 0;
  assert.equal(app.RULES.oneReadingPerDay, 1, "on by default, as in production");
  for (const iso of ["2026-12-21T06:00:00Z", "2026-12-21T22:59:00Z", "2026-12-21T23:30:00Z", "2027-03-27T23:30:00Z", "2027-10-31T00:30:00Z"]) {
    const t = Date.parse(iso);
    assert.equal(app.nextReadingAt(t), server.nextReadingAt(t), iso);
  }
  assert.equal(app.nextReadingAt(0), server.nextReadingAt(0));
});

test("the submit screen's saving: from the same target as the reward, to the cent", () => {
  // Discord, 23 December: a target of 0.93 kWh read as 0.9, so 0.88 kWh used showed
  // "0.0 kWh saved" next to +0.03 B3TR.
  const pv = app.previewSaving(0.93, 1, 0.88);
  assert.ok(Math.abs(pv.saved - 0.05) < 1e-9, `saved ${pv.saved}`);
  assert.equal(pv.savedDigits, 2);
  assert.equal(pv.targetDigits, 2, "0.93, not 0.9");
  assert.equal(app.previewSaving(8, 1, 3).targetDigits, 1);
  // The saving shown is the one the server writes on chain and pays on (savedKwh).
  for (const perDay of [0.93, 2.25, 4.5, 8]) {
    for (const span of [0.75, 1, 2.5, 7]) {
      for (const usage of [0.2, 0.5, 0.88, 0.92, 0.95, 2, 7, 8.04, 30]) {
        const { savedKwh } = savingOf({ utility: "electric", usage, days: span, perDay });
        const { saved } = app.previewSaving(perDay, span, usage);
        assert.ok(Math.abs(saved - savedKwh) < 0.001, `${usage} over ${span} d against ${perDay}: screen ${saved}, chain ${savedKwh}`);
      }
    }
  }
});

test("a meter far too low for a home: asked whether it shows two registers", () => {
  assert.equal(app.oneRegisterSuspect({ avg: 0.95, measuredDays: 10 }), true, "about 1 kWh a day");
  assert.equal(app.oneRegisterSuspect({ avg: 1.49, measuredDays: 3 }), true);
  assert.equal(app.oneRegisterSuspect({ avg: 0, measuredDays: 5 }), true, "nothing at all, too");
  assert.equal(app.oneRegisterSuspect({ avg: 1.5, measuredDays: 10 }), false, "1.5 itself is a small flat");
  assert.equal(app.oneRegisterSuspect({ avg: 3.3, measuredDays: 20 }), false, "a frugal home");
  assert.equal(app.oneRegisterSuspect({ avg: 0.9, measuredDays: 2 }), false, "not on two days of data");
  for (const t of [null, undefined, {}, { avg: null, measuredDays: 9 }, { avg: "", measuredDays: 9 }, { avg: "x", measuredDays: 9 }, { avg: -1, measuredDays: 9 }]) {
    assert.equal(app.oneRegisterSuspect(t), false, JSON.stringify(t));
  }
});
