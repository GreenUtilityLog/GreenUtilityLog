// ── Less noise in the admin's flags (the owner, 8 December) ──────────────────
// Every reading of a double-tariff meter was flagged "total of 2 tariff registers".
// Now only when the server's photo check did not find a register on the photo; the
// register rules themselves (count up, take turns) still run on every reading.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

function fakeOcr() {
  const o = { reads: [] };
  o.srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end(JSON.stringify({ numbers: o.reads, text: o.reads.join(" "), reading: String(o.reads[0] ?? "") })));
  });
  return new Promise((r) => o.srv.listen(0, "127.0.0.1", () => { o.url = `http://127.0.0.1:${o.srv.address().port}/ocr`; r(o); }));
}
const submit = (srv, registers, tag) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000,
  reading: +registers.reduce((a, b) => a + b, 0).toFixed(3), registers,
  photo: photo(tag), photoMime: "image/jpeg",
});
const flagsOf = (st) => Object.values(st.flags || {}).map((f) => String(f.reason || ""));

describe("double-tariff readings: flagged only when the photo didn't back them", () => {
  let srv, ocr;
  before(async () => {
    ocr = await fakeOcr();
    srv = await startServer({ state: stateWithBaseline(), env: { CUSTOM_OCR_URL: ocr.url, OCR_PROVIDER_ORDER: "custom", READING_CHECK: "flag", COOLDOWN_MS: "0" } });
  });
  after(async () => { await srv.stop(); ocr.srv.close(); });

  test("the photo shows a register: no 'total of 2 tariff registers' flag", async () => {
    ocr.reads = [612];
    const r = await submit(srv, [612, 408], "seen");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // This setup always records other reasons (no EXIF date): wait for that flag.
    const st = await srv.waitForState((s) => flagsOf(s).length >= 1);
    assert.ok(!flagsOf(st).some((f) => /tariff registers/.test(f)), flagsOf(st).join(" | "));
  });

  test("the photo shows neither register: still flagged", async () => {
    ocr.reads = [77];
    const r = await submit(srv, [614, 410], "unseen");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const st = await srv.waitForState((s) => flagsOf(s).some((f) => /tariff registers/.test(f)));
    assert.ok(flagsOf(st).some((f) => /total of 2 tariff registers \(614 \+ 410\)/.test(f)));
  });
});
