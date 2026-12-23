// ── What the app is told before anyone takes a photo ─────────────────────────
// The app used to find out about the cooldown only after the photo, the crop, the
// OCR and the signature, and promised its own built-in 4 B3TR whatever the server
// was set to pay.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

describe("rules and the next allowed submission", () => {
  let srv;
  before(async () => {
    srv = await startServer({ state: stateWithBaseline(), env: { COOLDOWN_MS: "72000000", MAX_PAYOUT_PER_SUBMISSION: "1" } });
  });
  after(async () => { await srv.stop(); });

  test("/health carries this deployment's rules", async () => {
    const h = await srv.get("/health");
    assert.deepEqual(h.body.rules, {
      cooldownMs: 72000000, maxPayout: 1, utilities: ["electric"], autoPhotoDays: 30,
      // Off in the tests unless one is about it (helpers.mjs, one-a-day.test.js).
      oneReadingPerDay: 0, dayTz: "Europe/Amsterdam",
      ownMinDays: 7,
      frugalKwhPerDay: 5, frugalPerDay: 1,
    });
  });

  test("a wallet that hasn't been paid may submit now", async () => {
    const r = await srv.post("/wallet/seen", { address: WALLET });
    assert.equal(r.body.nextAt.electric, 0);
  });

  test("after a payout, /wallet/seen says when the next one is allowed", async () => {
    const pay = await srv.post("/reward", {
      utility: "electric", meterNo: "E1000", address: WALLET, reading: 1008, prevRead: 1000,
      photo: photo("rules"), photoMime: "image/jpeg",
    });
    assert.equal(pay.status, 200, JSON.stringify(pay.body));
    const r = await srv.post("/wallet/seen", { address: WALLET });
    const left = r.body.nextAt.electric - Date.now();
    assert.ok(left > 71000000 && left <= 72000000, `about 20h left, got ${left}`);
  });
});

describe("the last recorded reading per meter", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline() }); });
  after(async () => { await srv.stop(); });

  // The endpoint takes no signature: the readings go only to a phone this wallet
  // submitted from (its install id), not to anyone who knows the address.
  const PHONE = { id: "ab".repeat(16) }, OTHER_PHONE = { id: "cd".repeat(16) };
  test("/wallet/seen gives nothing to a phone the wallet never submitted from", async () => {
    const r = await srv.post("/wallet/seen", { address: WALLET });
    assert.deepEqual(r.body.lastReadings, []);
    const o = await srv.post("/wallet/seen", { address: WALLET, device: OTHER_PHONE });
    assert.deepEqual(o.body.lastReadings, []);
  });
  test("…and returns it to the phone the wallet submitted from, the server-only reading included", async () => {
    // A reading that saves nothing is recorded without a payout — and only the
    // server knows it then.
    const pay = await srv.post("/reward", { utility: "electric", meterNo: "E1000", address: WALLET, reading: 1009, prevRead: 1000, photo: photo("last"), photoMime: "image/jpeg", device: PHONE });
    assert.equal(pay.body.recorded, true, JSON.stringify(pay.body));
    const r = await srv.post("/wallet/seen", { address: WALLET, device: PHONE });
    assert.deepEqual(r.body.lastReadings.map((x) => [x.utility, x.meterNo, x.reading]), [["electric", "e1000", 1009]]);
    assert.ok(r.body.lastReadings[0].at > Date.now() - 60000);
    assert.deepEqual((await srv.post("/wallet/seen", { address: WALLET, device: OTHER_PHONE })).body.lastReadings, [], "still nothing for another phone");
  });
});
