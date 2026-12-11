// A self-built reader (P1, Home Assistant, Tasmota, a script) is software the user
// controls. A repeat photo catches one that reported too MUCH (the photo can't be
// lower than what was paid), but not one that reported too little. So every photo
// is held against the reader's last reading: when the real meter is further ahead
// than a household could have used since, the meter is flagged and its automatic
// payouts stop until an admin resolves the flag (grant review, 11 December).

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const TOKEN = "a".repeat(48);
function state({ readerAt = Date.now(), readerValue = 1005, source = "push", flags = {} } = {}) {
  const s = stateWithBaseline({ agoMs: 25 * 3600e3 });
  s.meterLinks = { [TOKEN]: { address: WALLET.toLowerCase(), meterNo: "E1000", utility: "electric", createdAt: Date.now() } };
  s.linkReadings = { [WALLET.toLowerCase()]: { reading: readerValue, meterNo: "E1000", at: readerAt, source } };
  s.photoAts = { "electric:e1000": Date.now() - 5 * 86400000 };
  s.flags = flags;
  return s;
}
const ENV = { COOLDOWN_MS: "0", AUTO_CLAIM_ON_PUSH: "off" };
const submitPhoto = (srv, reading, tag) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000, reading,
  photo: photo(tag), photoMime: "image/jpeg",
});
const claim = (srv) => srv.post("/reward-from-meter", { address: WALLET, utility: "electric", meterNo: "E1000" });
const holds = (st) => Object.values(st.flags || {}).filter((f) => f.hold && !f.resolved);

describe("a photo far ahead of what the reader reported just now", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state({ readerValue: 1005 }), env: ENV }); });
  after(async () => { await srv.stop(); });

  test("the photo itself is accepted", async () => {
    const r = await submitPhoto(srv, 1050, "g1");
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
  test("the meter is flagged with a hold, and the flag says why", async () => {
    const st = await srv.waitForState((s) => holds(s).length > 0);
    const [f] = holds(st);
    assert.deepEqual(f.hold, { utility: "electric", meterNo: "e1000" });
    assert.match(f.reason, /photo 1050 is 45 kWh ahead of the reader's last reading 1005 \(push/);
  });
  test("automatic payouts are refused while the flag is open", async () => {
    const r = await claim(srv);
    assert.equal(r.status, 400);
    assert.equal(r.body.held, true);
    assert.match(r.body.error, /paused while we check your meter/);
  });
  test("the app is told", async () => {
    const r = await srv.get(`/meter/latest?address=${WALLET}`, { "x-device-token": TOKEN });
    assert.equal(r.body.heldForReview, true);
  });
});

describe("a photo that matches the reader", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state({ readerValue: 1005 }), env: ENV }); });
  after(async () => { await srv.stop(); });
  test("no hold", async () => {
    assert.equal((await submitPhoto(srv, 1005.5, "g2")).status, 200);
    const st = await srv.waitForState((s) => s.photoAts && s.photoAts["electric:e1000"] > Date.now() - 60000);
    assert.equal(holds(st).length, 0);
    const r = await srv.get(`/meter/latest?address=${WALLET}`, { "x-device-token": TOKEN });
    assert.equal(r.body.heldForReview, false);
  });
});

describe("the reader's last reading is three days old: the meter may have moved on", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state({ readerValue: 1005, readerAt: Date.now() - 3 * 86400000 }), env: ENV }); });
  after(async () => { await srv.stop(); });
  test("45 kWh in three days is no reason to hold", async () => {
    assert.equal((await submitPhoto(srv, 1050, "g3")).status, 200);
    const st = await srv.waitForState((s) => s.photoAts && s.photoAts["electric:e1000"] > Date.now() - 60000);
    assert.equal(holds(st).length, 0);
  });
});

describe("a company's own system (Tibber) is not held to the photo", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state({ readerValue: 1005, source: "tibber" }), env: ENV }); });
  after(async () => { await srv.stop(); });
  test("no hold", async () => {
    assert.equal((await submitPhoto(srv, 1050, "g4")).status, 200);
    const st = await srv.waitForState((s) => s.photoAts && s.photoAts["electric:e1000"] > Date.now() - 60000);
    assert.equal(holds(st).length, 0);
  });
});

describe("once the admin resolves the flag, automatic payouts go on", () => {
  const hold = { utility: "electric", meterNo: "e1000" };
  let open, done;
  before(async () => {
    open = await startServer({ state: state({ flags: { "reader-gap-x": { at: Date.now(), addr: WALLET.toLowerCase(), reason: "gap", hold } } }), env: ENV });
    done = await startServer({ state: state({ flags: { "reader-gap-x": { at: Date.now(), addr: WALLET.toLowerCase(), reason: "gap", hold, resolved: Date.now() } } }), env: ENV });
  });
  after(async () => { await open.stop(); await done.stop(); });
  test("open flag: refused", async () => {
    const r = await claim(open);
    assert.equal(r.status, 400);
    assert.equal(r.body.held, true);
  });
  test("resolved flag: paid", async () => {
    const r = await claim(done);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
});

describe("the rule's period is public", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state(), env: ENV }); });
  after(async () => { await srv.stop(); });
  test("/health says 30 days", async () => {
    const r = await srv.get("/health");
    assert.equal(r.body.rules.autoPhotoDays, 30);
  });
});
