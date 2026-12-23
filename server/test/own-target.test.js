// The household's own target (grant review, 11 December 2026). A flat 8 kWh a day
// let a one-person flat earn for doing nothing. Now each household earns, per day,
// for every kWh it stays below 90% of its own daily average of the last 30 days;
// the first 7 measured days keep the flat 8 (14 until 22 December). The average is capped at 20 kWh a day,
// and a sudden fall right after a week of unusually high use is flagged.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { targetFor, computeReward, frugalBonus, MAX_SPAN_DAYS } from "../config.js";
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
    // Plus 1 a day for staying at or under 5 kWh a day (frugalBonus, below).
    assert.equal(computeReward("electric", 3, 1, 4.5), +((4.5 - 3) * 0.61 + 1).toFixed(2));
    assert.equal(computeReward("electric", 4, 1, 4.5), +((0.5) * 0.61 + 1).toFixed(2));
    assert.equal(computeReward("electric", 5, 1, 4.5), 1);
    assert.equal(computeReward("electric", 5.5, 1, 4.5), 0);
    assert.equal(computeReward("electric", 6, 1, 6.3), +((0.3) * 0.61).toFixed(2));
    assert.equal(computeReward("electric", 3, 1), 4, "the flat 8 without a target: 3.05 + 1, capped at 4");
  });
});

// Staying frugal counts too (the owner, 23 December): a household at 3 kWh a day has
// a target of 2.7 and nothing left to save, so the own target alone paid it nothing.
describe("staying frugal counts too", () => {
  test("at or under 5 kWh a day: 1 B3TR a day on top of the saving", () => {
    assert.equal(frugalBonus("electric", 3.3, 1), 1);
    assert.equal(frugalBonus("electric", 5, 1), 1, "5 itself counts");
    assert.equal(frugalBonus("electric", 1, 1), 1, "a fridge's worth counts");
  });
  test("under 1 kWh a day: an empty house, not a frugal one", () => {
    assert.equal(frugalBonus("electric", 0, 1), 0);
    assert.equal(frugalBonus("electric", 0.3, 1), 0);
    assert.equal(frugalBonus("electric", 0.99, 1), 0);
    assert.equal(frugalBonus("electric", 6.9, 7), 0, "per day the reading covers");
    assert.equal(frugalBonus("electric", 7, 7), 7);
    assert.equal(computeReward("electric", 0.3, 1, 0.3), 0, "nor through the reward");
  });
  test("over 5 kWh a day: nothing", () => {
    assert.equal(frugalBonus("electric", 5.01, 1), 0);
    assert.equal(frugalBonus("electric", 36, 7), 0, "36 over 7 days is over 5 a day");
  });
  test("per day the reading covers, the limit too", () => {
    assert.equal(frugalBonus("electric", 9, 2), 2);
    assert.equal(frugalBonus("electric", 11, 2), 0);
    assert.equal(frugalBonus("electric", 34, 7), 7);
    assert.equal(frugalBonus("electric", 3, 1.5), 1.5);
  });
  test("not over a few hours: a night alone uses far less than a day", () => {
    assert.equal(frugalBonus("electric", 0.2, 1 / 24), 0);
    assert.equal(frugalBonus("electric", 1, 0.5), 0);
    assert.equal(frugalBonus("electric", 1, 0.74), 0);
    assert.equal(frugalBonus("electric", 1, 0.75), 0.75);
    assert.equal(frugalBonus("electric", 0.7, 0.75), 0, "the floor scales with the span too");
  });
  test("past the longest span, no more than the longest span", () => {
    assert.equal(frugalBonus("electric", 10, 30), MAX_SPAN_DAYS);
  });
  test("only electricity; nonsense pays nothing", () => {
    for (const u of ["gas", "water", "solar", "nope"]) assert.equal(frugalBonus(u, 2, 1), 0, u);
    for (const v of [-1, NaN, "x", null, undefined, Infinity]) assert.equal(frugalBonus("electric", v, 1), 0, String(v));
    for (const d of [0, -1, NaN, null]) assert.equal(frugalBonus("electric", 2, d), 0, String(d));
    assert.equal(frugalBonus("electric", 2), 1, "no span given: one day, as in computeReward");
  });
  test("the household at 3.3 kWh a day earns, inside the ceiling per reading", () => {
    // Its own target: 90% of 3.3 = 2.97, nothing saved at 3.3 — the bonus alone.
    assert.equal(computeReward("electric", 3.3, 1, 2.97), 1);
    // A day under it: the saving and the bonus.
    assert.equal(computeReward("electric", 2.5, 1, 2.97), +((2.97 - 2.5) * 0.61 + 1).toFixed(2));
    // A week: 7 × 1 is over the ceiling of 4 per reading.
    assert.equal(computeReward("electric", 23, 7, 2.97), 4);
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

describe("a household (6 kWh a day) that changes nothing earns nothing", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(20, 6)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("6 kWh in a day: recorded, no reward (it was 2 × 0.61 with the flat 8)", async () => {
    const r = await submit(srv, 1006, "s1");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount ?? r.body.amount, 0);
    assert.equal(r.body.frugalB3tr, undefined);
  });
});

describe("a frugal household (3.3 kWh a day) that stays frugal", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(20, 3.3)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("3.3 kWh in a day: nothing saved against its 2.97, but 1 for staying frugal", async () => {
    const r = await submit(srv, 1003.3, "s4");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount, 1);
    assert.equal(r.body.savedKwh, 0);
    assert.equal(r.body.frugalB3tr, 1);
    assert.equal(r.body.target, 2.97);
  });
});

describe("staying frugal can be switched off", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(20, 3.3)), env: { COOLDOWN_MS: "0", FRUGAL_B3TR_PER_DAY: "0" } }); });
  after(async () => { await srv.stop(); });
  test("FRUGAL_B3TR_PER_DAY=0: the frugal household earns nothing again", async () => {
    const r = await submit(srv, 1003.3, "s5");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount ?? r.body.amount, 0);
    const h = await srv.get("/health");
    assert.equal(h.body.rules.frugalPerDay, 0);
  });
});

describe("a household that uses clearly less than its own average", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWith(days(20, 5)), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });
  test("3 kWh in a day against 4.5: paid for 1.5 kWh, and the chain says so", async () => {
    const r = await submit(srv, 1003, "s2");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fullAmount, +((4.5 - 3) * 0.61 + 1).toFixed(2));
    assert.equal(r.body.savedKwh, 1.5);
    assert.equal(r.body.frugalB3tr, 1);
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
    assert.equal(r.body.fullAmount, +((8 - 5) * 0.61 + 1).toFixed(2));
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
