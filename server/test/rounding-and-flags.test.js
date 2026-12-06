// ── Two false alarms (the owner, 6 December) ─────────────────────────────────
// 1. A tariff register typed with fewer decimals last time (151.85) and exactly
//    this time (151.848) was refused as "went down", though the meter stood still.
//    A register may now be lower by less than half of the last value's last digit.
// 2. The app's own text recognition couldn't find a faint reading on an Italian
//    meter, and flagged "reading_not_in_photo" — while the server's check had
//    found it. That part of the app's flag is now dropped when the server found it.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const submitRegs = (srv, registers, tag) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000,
  reading: +registers.reduce((a, b) => a + b, 0).toFixed(3), registers,
  photo: photo(tag), photoMime: "image/jpeg",
});

describe("a register typed with fewer decimals last time", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline(), env: { COOLDOWN_MS: "0" } }); });
  after(async () => { await srv.stop(); });

  test("151.85 then 151.848 (the same, rounded) is not 'went down'", async () => {
    assert.equal((await submitRegs(srv, [612.85, 408], "r1")).status, 200);
    const r = await submitRegs(srv, [612.848, 412], "r2");
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test("really lower is still refused", async () => {
    const r = await submitRegs(srv, [612.84, 416], "r3");
    assert.equal(r.status, 400);
    assert.match(r.body.error, /register 1 went down/);
  });

  test("with three decimals last time, a lower third decimal is refused", async () => {
    // The last paid registers were [612.848, 412]: exact to three decimals.
    const r = await submitRegs(srv, [612.846, 418], "r4");
    assert.equal(r.status, 400);
    assert.match(r.body.error, /register 1 went down/);
  });
});

function fakeOcr() {
  const o = { reads: [] };
  o.srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end(JSON.stringify({ numbers: o.reads, text: o.reads.join(" "), reading: String(o.reads[0] ?? "") })));
  });
  return new Promise((r) => o.srv.listen(0, "127.0.0.1", () => { o.url = `http://127.0.0.1:${o.srv.address().port}/ocr`; r(o); }));
}
const submitFlagged = (srv, reading, flagReason, tag) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, reading, prevRead: 1000,
  photo: photo(tag), photoMime: "image/jpeg", clientFlagged: true, flagReason,
});
const flagsOf = (st) => Object.values(st.flags || {}).map((f) => String(f.reason || ""));

describe("the app's photo flag, when the server read the photo itself", () => {
  let srv, ocr;
  before(async () => {
    ocr = await fakeOcr();
    srv = await startServer({ state: stateWithBaseline(), env: { CUSTOM_OCR_URL: ocr.url, OCR_PROVIDER_ORDER: "custom", READING_CHECK: "flag", COOLDOWN_MS: "0" } });
  });
  after(async () => { await srv.stop(); ocr.srv.close(); });

  test("the server found the reading: the app's 'reading_not_in_photo' is not recorded", async () => {
    ocr.reads = [1004];
    const r = await submitFlagged(srv, 1004, "reading_not_in_photo", "f1");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Other reasons are always there in this setup (no EXIF date): wait for the flag.
    const st = await srv.waitForState((s) => flagsOf(s).some((f) => /EXIF/.test(f)));
    assert.ok(!flagsOf(st).some((f) => /reading_not_in_photo/.test(f)), `flags: ${flagsOf(st).join(" | ")}`);
  });

  test("the app's other reasons stay (high usage)", async () => {
    ocr.reads = [1010];
    const r = await submitFlagged(srv, 1010, "reading_not_in_photo,high_usage", "f2");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const st = await srv.waitForState((s) => flagsOf(s).some((f) => /high_usage/.test(f)));
    const f = flagsOf(st).find((x) => /high_usage/.test(x));
    assert.doesNotMatch(f, /reading_not_in_photo/);
  });

  test("the server did not find it either: both say so", async () => {
    ocr.reads = [77];
    const r = await submitFlagged(srv, 1016, "reading_not_in_photo", "f3");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const st = await srv.waitForState((s) => flagsOf(s).some((f) => /reading_not_in_photo/.test(f)));
    const f = flagsOf(st).find((x) => /reading_not_in_photo/.test(x));
    assert.match(f, /server OCR did not find 1016/);
  });
});
