// The grant milestones (VeBetter review, 11 December): an active user is a wallet
// with at least one verified reading in the last 30 days; retention at N days is,
// of the wallets that started at least N days ago, the share still sending readings
// N days or more after their first; the net saving counts a reading above the
// target against the total.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const DAY = 86400000;
const w = (n) => `0x${String(n).repeat(40)}`;

describe("active wallets and retention", () => {
  let srv;
  before(async () => {
    const s = stateWithBaseline();
    const now = Date.now();
    s.progress = {
      [w(3)]: { start: now - 40 * DAY, last: now - 2 * DAY, n: 20 },   // active, kept 30 days
      [w(4)]: { start: now - 40 * DAY, last: now - 35 * DAY, n: 2 },   // gone after 5 days
      [w(5)]: { start: now - 10 * DAY, last: now - 1 * DAY, n: 8 },    // active, too new to count
      [w(6)]: { firstPhoto: now - 100 * DAY, last: now - 5 * DAY, n: 60 }, // active, kept 30 and 90 days
    };
    srv = await startServer({ state: s });
  });
  after(async () => { await srv.stop(); });

  test("/health counts them", async () => {
    const h = (await srv.get("/health")).body;
    assert.equal(h.activity.active30, 3);
    assert.deepEqual(h.activity.retention30, { cohort: 3, kept: 2, rate: 0.667 });
    assert.deepEqual(h.activity.retention90, { cohort: 1, kept: 1, rate: 1 });
  });
});

describe("net saving: a reading above the target counts against the total", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline({ agoMs: 24 * 3600e3 }), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });

  const submit = (reading, tag) => srv.post("/reward", {
    utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000, reading,
    photo: photo(tag), photoMime: "image/jpeg",
  });

  test("10 kWh in a day against 8: recorded without a reward, −2 kWh net", async () => {
    const r = await submit(1010, "n1");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const h = (await srv.get("/health")).body;
    assert.equal(h.netSaving.electric.readings, 1);
    assert.ok(Math.abs(h.netSaving.electric.net - -2) < 0.05, `net ${h.netSaving.electric.net}`);
  });
  test("the wallet counts as active, with its start recorded", async () => {
    const h = (await srv.get("/health")).body;
    assert.equal(h.activity.active30, 1);
    const st = await srv.waitForState((s) => s.progress?.[WALLET.toLowerCase()]?.start);
    assert.ok(Date.now() - st.progress[WALLET.toLowerCase()].start < 60000);
  });
});
