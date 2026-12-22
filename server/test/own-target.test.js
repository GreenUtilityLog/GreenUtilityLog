// The household's own target (grant review, 11 December 2026). A flat 8 kWh a day
// let a one-person flat earn for doing nothing. Now each household earns, per day,
// for every kWh it stays below 90% of its own daily average of the last 30 days;
// the first 7 measured days keep the flat 8 (14 until 22 December). The average is capped at 20 kWh a day,
// and a sudden fall right after a week of unusually high use is flagged.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { targetFor, computeReward } from "../config.js";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const DAY = 86400000;
// `n` one-day readings of `perDay` kWh each, the newest `endDaysAgo` days ago.
const days = (n, perDay, endDaysAgo = 1, now = Date.now()) =>
  Array.from({ length: n }, (_, i) => ({ t: now - (endDaysAgo + i) * DAY, usage: perDay, days: 1 }));

describe("targetFor", () => {
  const now = Date.now();
  test("fewer than 7 measured days: the flat 8 kWh", () => {
    assert.deepEqual(targetFor("electric", days(6, 5, 1, now), now), { perDay: 8, personal: false, measuredDays: 6, avg: 5 });
  });
  // The owner, 22 December: a household above 8 kWh a day earned nothing for two
  // weeks and could give up before its own target came. Seven days now.
  test("7 measured days: its own target already (a heat pump at 15 a day gets 13.5)", () => {
    const t = targetFor("electric", days(7, 15, 1, now), now);
    assert.equal(t.personal, true);
    assert.equal(t.perDay, 13.5);
    assert.equal(t.measuredDays, 7);
  });
  test("14 days or more: 90% of the own average", () => {
    const t = targetFor("electric", days(20, 5, 1, now), now);
    assert.equal(t.personal, true);
    assert.equal(t.perDay, 4.5);
  });
  test("only the last 30 days count", () => {
    const t = targetFor("electric", [...days(20, 5, 1, now), ...days(10, 50, 35, now)], now);
    assert.equal(t.perDay, 4.5);
    assert.equal(t.measuredDays, 20);
  });
  test("the average is capped at 20 kWh a day", () => {
    assert.equal(targetFor("electric", days(20, 30, 1, now), now).perDay, 18);
  });
  test("the reward follows the target it is given", () => {
    assert.equal(computeReward("electric", 3, 1, 4.5), +((4.5 - 3) * 0.61).toFixed(2));
    assert.equal(computeReward("electric", 4, 1, 4.5), +((0.5) * 0.61).toFixed(2));
    assert.equal(computeReward("electric", 5, 1, 4.5), 0);
    assert.equal(computeReward("electric", 3, 1), +((8 - 3) * 0.61).toFixed(2), "the flat 8 without a target");
  });
});

const PHONE = { id: "ab".repeat(16) };
function stateWith(hist) {
  const s = stateWithBaseline({ agoMs: DAY });
  s.usageHist = { "electric:e1000": hist };
  return s;
}
const submit = (srv, reading, tag) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000, reading,
  photo: photo(tag), photoMime: "image/jpeg", device: PHONE,
});

describe("a small household (5 kWh a day) that changes nothing earns nothing", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(20, 5)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("5 kWh in a day: recorded, no reward (it was 3 × 0.61 with the flat 8)", async () => {
    const r = await submit(srv, 1005, "s1");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount ?? r.body.amount, 0);
  });
});

describe("a household that uses clearly less than its own average", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(20, 5)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("3 kWh in a day against 4.5: paid for 1.5 kWh, and the chain says so", async () => {
    const r = await submit(srv, 1003, "s2");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount, +((4.5 - 3) * 0.61).toFixed(2));
    assert.equal(r.body.savedKwh, 1.5);
    assert.equal(r.body.target, 4.5);
  });
  test("the reading goes into the household's average", async () => {
    const st = await srv.waitForState((s) => (s.usageHist?.["electric:e1000"] || []).length === 21);
    const last = st.usageHist["electric:e1000"].at(-1);
    assert.equal(last.usage, 3);
    assert.ok(Math.abs(last.days - 1) < 0.01);
  });
  test("the app is told the meter's own target", async () => {
    const r = await srv.post("/wallet/seen", { address: WALLET, device: PHONE });
    const m = r.body.lastReadings.find((x) => x.meterNo === "e1000");
    assert.equal(m.target.personal, true);
    assert.equal(m.target.minDays, 7);
    // Where the target comes from, for Home: the average it is 90% of, and its cap.
    assert.ok(m.target.avg > 4.5 && m.target.avg < 5, `own average: ${m.target.avg}`);
    assert.ok(Math.abs(m.target.avg * 0.9 - m.target.perDay) < 0.01, "the target is 90% of the average sent (avg rounded to 0.01)");
    assert.equal(m.target.capPerDay, 20);
    assert.ok(m.target.perDay > 4 && m.target.perDay < 4.5, `own average fell a little: ${m.target.perDay}`);
  });
});

describe("a new household: the flat 8 kWh for its first 7 days, no waiting", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(5, 5)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("5 kWh in a day: paid against 8", async () => {
    const r = await submit(srv, 1005, "s3");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount, +((8 - 5) * 0.61).toFixed(2));
    assert.equal(r.body.target, 8);
  });
});

describe("a sudden fall right after a week of unusually high use", () => {
  let srv;
  // Days 8–25 ago: 5 a day; the last 7 days: 10 a day (raising the average).
  const hist = [...days(7, 10, 1), ...days(18, 5, 8)];
  before(async () => { srv = await startServer({ state: stateWith(hist), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("paid as usual, and flagged for the admin", async () => {
    const r = await submit(srv, 1001, "s4");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.fullAmount > 0);
    const st = await srv.waitForState((s) => Object.values(s.flags || {}).some((f) => /sudden fall/.test(f.reason)));
    assert.ok(Object.values(st.flags || {}).some((f) => /sudden fall/.test(f.reason)), "flagged as a sudden fall");
  });
});

describe("a steady household that saves a little: no sudden-fall flag", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(25, 5)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("not flagged", async () => {
    assert.equal((await submit(srv, 1003, "s5")).status, 200);
    await new Promise((r) => setTimeout(r, 1500));
    const st = await srv.waitForState(() => true);
    assert.ok(!Object.values(st.flags || {}).some((f) => /sudden fall/.test(f.reason)));
  });
});

describe("a sudden drop far below the own average, without a high week before it", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(25, 5)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("1 kWh in a day against an average of 5: paid, and flagged", async () => {
    const r = await submit(srv, 1001, "d1");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.fullAmount > 0);
    const hit = (s) => Object.values(s.flags || {}).some((f) => /sudden drop: 1 kWh\/day against its own average of 5\/day/.test(f.reason));
    const st = await srv.waitForState(hit);
    assert.ok(hit(st), "flagged as a sudden drop");
  });
});

describe("a low reading over a few hours (a night) is no sudden drop", () => {
  let srv;
  before(async () => {
    const s = stateWithBaseline({ agoMs: 3 * 3600e3 });
    s.usageHist = { "electric:e1000": days(25, 5) };
    srv = await startServer({ state: s, env: { COOLDOWN_MS: "0" } });
  });
  after(async () => { await srv.stop(); });
  test("0.2 kWh in 3 hours: not flagged", async () => {
    assert.equal((await submit(srv, 1000.2, "d2")).status, 200);
    await new Promise((r) => setTimeout(r, 1500));
    const st = await srv.waitForState(() => true);
    assert.ok(!Object.values(st.flags || {}).some((f) => /sudden (drop|fall)/.test(f.reason)));
  });
});
