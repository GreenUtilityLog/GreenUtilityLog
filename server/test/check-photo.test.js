// A check photo (the owner, 18 December): a self-built reader sends the moment the
// cooldown ends, so a photo always fell inside the cooldown and was refused —
// "every time I try, a reading was already sent". A photo of the meter the
// wallet's own reader reports for is now taken during the cooldown as a check
// photo: no reward, the photo clock starts again, and it is held against the
// reader as the monthly photo is. Everything else keeps the cooldown.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const TOKEN = "c".repeat(48);
const W = WALLET.toLowerCase();
const OLD_SHOT = Date.now() - 10 * 86400000;
function state({ source = "push", link = true } = {}) {
  const s = stateWithBaseline({ agoMs: 3 * 3600e3 });
  // Paid by the reader three hours ago: the cooldown runs.
  s.cooldowns = { [`${W}:electric`]: Date.now() - 3 * 3600e3 };
  if (link) {
    s.meterLinks = { [TOKEN]: { address: W, meterNo: "E1000", utility: "electric", createdAt: Date.now() } };
    s.linkReadings = { [W]: { reading: 1000, meterNo: "E1000", at: Date.now() - 3 * 3600e3, source } };
  }
  s.photoAts = { "electric:e1000": OLD_SHOT };
  return s;
}
const send = (srv, reading, tag, img = photo(tag)) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000, reading,
  photo: img, photoMime: "image/jpeg",
});
const FIRST = photo("cp1");
const holds = (st) => Object.values(st.flags || {}).filter((f) => f.hold && !f.resolved);

describe("a photo during the cooldown, of the meter the wallet's own reader reports for", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state() }); });
  after(async () => { await srv.stop(); });

  test("the app is told a check photo can be taken", async () => {
    const r = await srv.post("/wallet/seen", { address: WALLET });
    assert.equal(r.status, 200);
    assert.equal(r.body.checkPhoto?.electric, true);
    assert.ok(r.body.nextAt.electric > Date.now(), "the cooldown still runs");
  });

  test("is accepted as a check photo: nothing paid, and the next photo is due in 30 days", async () => {
    const r = await send(srv, 1001.5, "cp1", FIRST);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.checkPhoto, true);
    assert.equal(r.body.amount, 0);
    assert.equal(r.body.txid, null);
    assert.equal(r.body.held, false);
    assert.ok(Math.abs(r.body.photoDueAt - (Date.now() + 30 * 86400000)) < 120000);
  });

  test("the photo clock starts again; the reading, its time and the cooldown stay the reader's", async () => {
    const st = await srv.waitForState((s) => (s.photoAts?.["electric:e1000"] || 0) > OLD_SHOT);
    assert.ok(st.photoAts["electric:e1000"] > Date.now() - 120000, "photo clock restarted");
    assert.equal(st.readings["electric:e1000"], 1000);
    assert.ok(st.cooldowns[`${W}:electric`] < Date.now() - 2 * 3600e3, "cooldown not restarted");
    assert.equal(holds(st).length, 0);
  });

  test("the same photo can't be sent again", async () => {
    const r = await send(srv, 1001.5, "cp1", FIRST);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /duplicate photo/);
  });

  test("a reading below the last one paid is refused, as ever", async () => {
    const r = await send(srv, 999, "cp2");
    assert.equal(r.status, 400);
    assert.match(r.body.error, /can't be lower than the last recorded reading/);
  });
});

describe("a check photo far ahead of what the reader reported", () => {
  let srv;
  before(async () => { srv = await startServer({ state: state() }); });
  after(async () => { await srv.stop(); });
  test("is accepted, and holds the reader's automatic payouts", async () => {
    const r = await send(srv, 1040, "cp3");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.checkPhoto, true);
    assert.equal(r.body.held, true);
    const st = await srv.waitForState((s) => holds(s).length > 0);
    assert.match(holds(st)[0].reason, /photo 1040 is 40 kWh ahead of the reader's last reading 1000/);
  });
});

// The owner, 21 December: a refusal the wallet has since put right is history.
describe("a check photo that gets through after a refusal", () => {
  let srv;
  before(async () => {
    const s = state();
    s.progress = { [W]: { n: 1, paid: 1, last: Date.now() - 3 * 3600e3, refusals: 1, refusal: { msg: "meter reading not found in photo", at: Date.now() - 3600e3 } } };
    srv = await startServer({ state: s });
  });
  after(async () => { await srv.stop(); });
  test("clears the refusal and keeps the count", async () => {
    const r = await send(srv, 1001.5, "cp-refused-before");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.checkPhoto, true);
    const st = await srv.waitForState((x) => !x.progress?.[W]?.refusal);
    assert.equal(st.progress[W].refusal, undefined, "the refusal is history");
    assert.equal(st.progress[W].refusals, 1);
    assert.equal(st.progress[W].n, 1, "a check photo is not a reading");
  });
});

describe("the cooldown still holds for every other photo", () => {
  test("a wallet without a reader", async () => {
    const srv = await startServer({ state: state({ link: false }) });
    try {
      assert.equal((await srv.post("/wallet/seen", { address: WALLET })).body.checkPhoto?.electric, undefined);
      const r = await send(srv, 1001.5, "cp4");
      assert.equal(r.status, 400);
      assert.match(r.body.error, /cooldown active/);
    } finally { await srv.stop(); }
  });
  test("a company's own system (Tibber), which needs no repeat photo", async () => {
    const srv = await startServer({ state: state({ source: "tibber" }) });
    try {
      const r = await send(srv, 1001.5, "cp5");
      assert.equal(r.status, 400);
      assert.match(r.body.error, /cooldown active/);
    } finally { await srv.stop(); }
  });
});
