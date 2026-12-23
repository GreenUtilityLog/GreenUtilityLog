// ── Spreading the weekly allocation ──────────────────────────────────────────
// Every payout is scaled by min(1, daily budget / daily demand), where the daily
// budget is the pot divided over the days left in the round. The chain is stubbed,
// so the pot and the days left are fixed through BUDGET_POOL_B3TR/BUDGET_DAYS_LEFT.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const DAY = 86400000;
// 4 kWh in a day: 4 kWh below the benchmark, 2.44 B3TR at full rates.
const submit = (srv, tag, reading = 1004) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET,
  reading, prevRead: 1000, photo: photo(tag), photoMime: "image/jpeg",
});
// A week of history: 7 days × 10 B3TR a day at full rates.
const busyWeek = () => Array.from({ length: 70 }, (_, i) => ({ t: Date.now() - 6.9 * DAY + i * (6.8 * DAY / 70), full: 1 }));

describe("a quiet week: the pot covers full rates", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline(), env: { BUDGET_POOL_B3TR: "1000", BUDGET_DAYS_LEFT: "7" } }); });
  after(async () => { await srv.stop(); });

  test("pays the full amount", async () => {
    const r = await submit(srv, "quiet");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // 4 kWh saved × 0.61, and 1 for staying at or under 5 kWh a day (config.js frugalBonus).
    assert.equal(r.body.amount, 3.44);
    assert.equal(r.body.factor, 1);
  });
});

describe("a busy week: everyone gets the same smaller share", () => {
  let srv;
  before(async () => {
    const state = { ...stateWithBaseline(), payLog: busyWeek() };
    // Pot 35 over 7 days = 5 a day, demand ≈ 10 a day → factor ≈ 0.5.
    srv = await startServer({ state, env: { BUDGET_POOL_B3TR: "35", BUDGET_DAYS_LEFT: "6.5" } });
  });
  after(async () => { await srv.stop(); });

  test("scales the payout, and says by how much", async () => {
    const h = await srv.get("/health");
    const f = h.body.rewardBudget.factor;
    assert.ok(f > 0.45 && f < 0.55, `factor ${f}`);
    const r = await submit(srv, "busy");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount, 3.44);
    assert.equal(r.body.amount, Math.floor(3.44 * r.body.factor * 100 + 1e-6) / 100);
  });

  test("and records the full-rate amount as demand, not the scaled one", async () => {
    // New payouts are summed per day (payDays) instead of one row each.
    const sum = (s) => Object.values(s.payDays || {}).reduce((a, n) => a + n, 0);
    const st = await srv.waitForState((s) => sum(s) > 0);
    assert.equal(Math.round(sum(st) * 100) / 100, 3.44);
  });
});

describe("an empty pot", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline(), env: { BUDGET_POOL_B3TR: "0", BUDGET_DAYS_LEFT: "3" } }); });
  after(async () => { await srv.stop(); });

  test("pays nothing, uses nothing up, and says when it comes back", async () => {
    const r = await submit(srv, "empty");
    assert.equal(r.status, 503);
    assert.match(r.body.error, /budget is used up.*next VeBetterDAO round/);
    const st = srv.readState();
    assert.equal(st.readings["electric:e1000"], 1000, "baseline untouched");
    assert.equal(Object.keys(st.cooldowns || {}).length, 0, "no cooldown started");
  });
});

describe("a reading that saves nothing needs no budget", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline(), env: { BUDGET_POOL_B3TR: "0", BUDGET_DAYS_LEFT: "3" } }); });
  after(async () => { await srv.stop(); });

  test("it is recorded even when the pot is empty, and counts as no demand", async () => {
    const r = await submit(srv, "nothing-saved", 1008);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.recorded, true);
    const st = srv.readState();
    assert.equal(st.readings["electric:e1000"], 1008);
    assert.equal(Object.values(st.payDays || {}).reduce((a, n) => a + n, 0), 0);
  });
});

describe("a round whose deadline has passed and no new one has started", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline(), env: { BUDGET_POOL_B3TR: "70", BUDGET_DAYS_LEFT: "-5" } }); });
  after(async () => { await srv.stop(); });

  test("spreads the pot over a week, not over the half day it used to assume", async () => {
    const h = await srv.get("/health");
    assert.equal(h.body.rewardBudget.daysLeft, 7);
    assert.equal(h.body.rewardBudget.dailyBudget, 10);
  });
});
