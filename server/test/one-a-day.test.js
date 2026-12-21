// One reading per calendar day (the owner, 21 December: "two readings on one day
// can never happen"). The 20-hour wait alone let a reading in at 00:30 and the next
// at 21:00 the same day, and a reader sending the moment the wait ended did so every
// five days. Now the next reading also waits for the next calendar day (Dutch time).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { dayKeyAt, nextDayStartAfter } from "../config.js";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const iso = (ms) => new Date(ms).toISOString();

describe("the calendar day is the Dutch one", () => {
  test("a minute before and after midnight in winter (UTC+1)", () => {
    assert.equal(dayKeyAt(Date.parse("2026-12-21T22:59:00Z")), "2026-12-21");
    assert.equal(dayKeyAt(Date.parse("2026-12-21T23:01:00Z")), "2026-12-22");
    assert.equal(iso(nextDayStartAfter(Date.parse("2026-12-21T22:59:00Z"))), "2026-12-21T23:00:00.000Z");
    assert.equal(iso(nextDayStartAfter(Date.parse("2026-12-21T23:01:00Z"))), "2026-12-22T23:00:00.000Z");
  });
  test("across the change to summer time and back, midnight stays midnight", () => {
    // 28 March 2027: clocks go forward at 02:00; the next midnight is 22:00 UTC.
    assert.equal(iso(nextDayStartAfter(Date.parse("2027-03-28T00:30:00Z"))), "2027-03-28T22:00:00.000Z");
    // 31 October 2027: back at 03:00; the next midnight is 23:00 UTC again.
    assert.equal(iso(nextDayStartAfter(Date.parse("2027-10-31T00:30:00Z"))), "2027-10-31T23:00:00.000Z");
  });
});

// A time zone where it is around noon now, so the test's two readings fall on one
// day whatever hour it runs (Etc/GMT-N is UTC+N).
function noonZone() {
  const h = new Date().getUTCHours();
  let n = 12 - h;
  if (n > 14) n -= 24;
  if (n < -12) n += 24;
  return n === 0 ? "Etc/UTC" : `Etc/GMT${n > 0 ? "-" : "+"}${Math.abs(n)}`;
}

const PHONE = { id: "cd".repeat(16) };
const submit = (srv, reading, tag) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000, reading,
  photo: photo(tag), photoMime: "image/jpeg", device: PHONE,
});

for (const on of [true, false]) {
  describe(on ? "with the rule on: a second reading the same day is refused" : "with the rule off (and no wait): a second reading the same day goes in", () => {
    let srv;
    const tz = noonZone();
    before(async () => {
      srv = await startServer({ state: stateWithBaseline({ agoMs: 2 * 86400000 }), env: { COOLDOWN_MS: on ? "1" : "0", ONE_READING_PER_DAY: on ? "on" : "off", DAY_TZ: tz } });
    });
    after(async () => { await srv.stop(); });

    test("the first reading of the day goes in", async () => {
      const r = await submit(srv, 1006, "day-1");
      assert.equal(r.status, 200, JSON.stringify(r.body));
    });
    test(on ? "the second waits for the next day" : "the second goes in too", async () => {
      await new Promise((r) => setTimeout(r, 50));
      const r = await submit(srv, 1009, "day-2");
      if (on) {
        assert.equal(r.status, 400, JSON.stringify(r.body));
        assert.match(r.body.error, /cooldown active — try again in ~\d+ min/);
        const mins = Number(/~(\d+) min/.exec(r.body.error)[1]);
        assert.ok(mins >= 60, `until the next day, not one millisecond: ${mins} min`);
      } else {
        assert.equal(r.status, 200, JSON.stringify(r.body));
      }
    });
    test(on ? "the app is told: from the next midnight" : "the app is told: now", async () => {
      const r = await srv.post("/wallet/seen", { address: WALLET });
      assert.equal(r.status, 200);
      if (on) {
        const at = r.body.nextAt.electric;
        assert.ok(at > Date.now() + 3600e3, `next at ${iso(at)}`);
        assert.notEqual(new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at), new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(Date.now()), "on another day");
        assert.equal(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at), "00:00", "at midnight there");
      } else {
        assert.equal(r.body.nextAt.electric, 0);
      }
    });
    test("/health tells the app the rule and the time zone", async () => {
      const r = await srv.get("/health");
      assert.equal(r.body.rules.oneReadingPerDay, on ? 1 : 0);
      assert.equal(r.body.rules.dayTz, tz);
    });
  });
}
