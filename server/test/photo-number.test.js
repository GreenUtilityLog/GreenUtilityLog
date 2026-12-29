// ── What has to be on the photo: the meter number, and both tariffs ──────────
// The owner, 29 December: "often there is no meter number on the photo; it is a
// requirement for a proper check", and a wallet that was paid 4 B3TR for 0.76 kWh a
// day, because its photo showed 1.8.1 and the other tariff was never entered.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startServer, photo, stateWithBaseline, adminSigner, WALLET } from "./helpers.mjs";
import { meterNoOnPhoto, meterNoCheckMode, oneOfTwoCode } from "../media.js";
import { meterNoMatches } from "../../src/lib/reading.js";
import { EXTRA_LANGS, CORE_LANGS, TEXTS, langPack, loadLang } from "../../src/i18n.js";

const EAN = "541448860001234567";
async function fakeOcr() {
  const o = { answer: {} };
  o.srv = createServer((req, res) => { req.resume(); req.on("end", () => res.end(JSON.stringify(o.answer))); });
  await new Promise((r) => o.srv.listen(0, "127.0.0.1", r));
  o.url = `http://127.0.0.1:${o.srv.address().port}/`;
  // What the server's reader says: the reading, the code on the display, all the text.
  o.shows = (reading, { code = "", text = "E1000" } = {}) => { o.answer = { reading: String(reading), code, text: `${reading} ${text}`, numbers: [Number(reading)] }; };
  return o;
}
// METER_NO_CHECK empty: as in production, where it isn't set.
const env = (ocr, more = {}) => ({ CUSTOM_OCR_URL: ocr.url, OCR_PROVIDER_ORDER: "custom", COOLDOWN_MS: "0", METER_NO_CHECK: "", ...more });
let shot = 0;
const send = (srv, reading, more = {}) => srv.post("/reward", { utility: "electric", meterNo: "E1000", address: WALLET, prevRead: 1000, reading, photo: photo(`pn-${++shot}`), photoMime: "image/jpeg", ...more });
const flags = (srv) => Object.values(srv.readState().flags || {}).map((f) => f.reason).join(" | ");

describe("the rule: is this number on the photo", () => {
  const cases = [
    ["E0012345678901234", "kWh E0012345678901234 230 V", true, "the whole number"],
    ["E0012345678901234", "E 0012 3456 7890 1234", true, "written with spaces"],
    ["E0012345678901234", "kWh 230 V 50 Hz 1541.410", false, "not there"],
    ["1SAG1105327799", "ISAG11O5327799", true, "letters read as digits that look the same"],
    ["1SAG1105327799", "1SAG1105377799", true, "one character misread"],
    ["1SAG1105327799", "1SAG9905377799", false, "another meter of the same make"],
    [EAN, `EAN ${EAN}`, true, "an EAN"],
    [EAN, "EAN 541448860009876543", false, "an EAN of a neighbour: only country and grid operator are the same"],
    [EAN, "8860001234567", true, "the end of the EAN"],
    ["E10", "E10", false, "too short to tell"],
  ];
  for (const [no, text, want, why] of cases) test(`${why}: ${want}`, () => {
    assert.equal(meterNoOnPhoto(no, text), want, "the server");
    assert.equal(meterNoMatches(no, text), want, "the app says the same");
  });
  test("required unless set otherwise", () => {
    const was = process.env.METER_NO_CHECK;
    try {
      delete process.env.METER_NO_CHECK; assert.equal(meterNoCheckMode(), "strict");
      process.env.METER_NO_CHECK = "flag"; assert.equal(meterNoCheckMode(), "flag");
      process.env.METER_NO_CHECK = "off"; assert.equal(meterNoCheckMode(), "off");
    } finally { if (was == null) delete process.env.METER_NO_CHECK; else process.env.METER_NO_CHECK = was; }
  });
});

// The number has to be the one on the meter itself, so no text may send someone to the
// energy bill for it (Help warns against that one; it is not among these texts).
test("no text in the app says the number is on the energy bill", async () => {
  const BILL = /energy bill|rekening|rechnung|factur|сметка|vyúčtov|regning|λογαριασμό ρεύματος|sähkölasku|račun|számlá|bolletta|請求書|明細|고지서|rachun|fatura|räkning/i;
  const bad = [];
  for (const k of ["why.start", "why.number", "reg.sub.new", "reg.meterNo", "v.meter", "v.meterTip"]) {
    const row = TEXTS[k];
    Object.keys(CORE_LANGS).forEach((l, i) => { if (BILL.test(Array.isArray(row) ? row[i] : row[l])) bad.push(`${l} ${k}`); });
    for (const l of EXTRA_LANGS) { await loadLang(l); if (BILL.test(langPack(l).texts[k])) bad.push(`${l} ${k}`); }
  }
  assert.deepEqual(bad, []);
});

describe("the rule: one of two tariffs", () => {
  for (const [r, want, why] of [
    [{ code: "1.8.1" }, "1.8.1", "the display says 1.8.1"],
    [{ code: "1-0:1.8.2" }, "1.8.2", "the long form of the code"],
    [{ code: "t1" }, "T1", "T1"],
    [{ code: "1.8.0", text: "1.8.1 1.8.2" }, "", "the display shows the total, the codes are on the housing"],
    [{ code: "", text: "1541.41 1.8.1 1.8.2 2.8.1" }, "1.8.1", "no code read, both on the housing"],
    [{ code: "", text: "1541.41 1.8.0 1.8.1" }, "", "the total is among them"],
    [{ code: "", text: "1541.41 kWh 230 V" }, "", "an ordinary meter"],
    [{ code: "", text: "21.8.1 1.8.15" }, "", "part of another number"],
    [{}, "", "nothing read"],
  ]) test(`${why}: ${want || "no"}`, () => assert.equal(oneOfTwoCode(r), want));
});

describe("a photo without the meter number", () => {
  let srv, ocr, admin;
  before(async () => {
    ocr = await fakeOcr(); admin = await adminSigner();
    srv = await startServer({ state: stateWithBaseline(), env: env(ocr, { ADMIN_WALLETS: admin.address.toLowerCase() }) });
  });
  after(async () => { await srv.stop(); ocr.srv.close(); });

  test("/health says the number is required", async () => {
    assert.equal((await srv.get("/health")).body.meterNoCheck, "strict");
  });

  test("is refused, and nothing is used up", async () => {
    ocr.shows(1006, { text: "kWh 230 V" });
    const p = photo("pn-same");
    const no = await send(srv, 1006, { photo: p });
    assert.equal(no.status, 400, JSON.stringify(no.body));
    assert.match(no.body.error, /meter number E1000 is not visible/);
    ocr.shows(1006);
    const yes = await send(srv, 1006, { photo: p });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
  });

  test("the app's own 'not confirmed' is dropped when the server read the number", async () => {
    ocr.shows(1012);
    const r = await send(srv, 1012, { clientFlagged: true, flagReason: "meter_not_confirmed" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.doesNotMatch(flags(srv), /meter_not_confirmed/);
  });

  test("an admin lets one meter through, and takes it back", async () => {
    ocr.shows(1018, { text: "kWh" });
    assert.equal((await send(srv, 1018)).status, 400);
    const gone = await admin.call(srv, "/admin/number-ok", { utility: "electric", meterNo: "E9999" });
    assert.equal(gone.status, 404, "a meter nobody has");
    const on = await admin.call(srv, "/admin/number-ok", { utility: "electric", meterNo: "E1000", ok: true });
    assert.equal(on.body.numberOk, true, JSON.stringify(on.body));
    const paid = await send(srv, 1018);
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const off = await admin.call(srv, "/admin/number-ok", { utility: "electric", meterNo: "E1000", ok: false });
    assert.equal(off.body.numberOk, false);
    ocr.shows(1024, { text: "kWh" });
    assert.equal((await send(srv, 1024)).status, 400);
  });
});

describe("one of two tariffs filled in", () => {
  let srv, ocr;
  before(async () => {
    ocr = await fakeOcr();
    const s = stateWithBaseline();
    // Ten days measured on one register: about 1 kWh a day.
    s.usageHist = { "electric:e1000": Array.from({ length: 10 }, (_, i) => ({ t: Date.now() - (i + 1) * 86400000, usage: 1, days: 1 })) };
    srv = await startServer({ state: s, env: env(ocr) });
  });
  after(async () => { await srv.stop(); ocr.srv.close(); });

  test("the other one is asked for, nothing is paid", async () => {
    ocr.shows(1000.76, { code: "1.8.1" });
    const r = await send(srv, 1000.76);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.needRegisters, "1.8.1");
    assert.match(r.body.error, /fill in both/);
    assert.equal(srv.readState().readings["electric:e1000"], 1000, "the reading isn't recorded");
  });

  test("with both, the starting point is set again without the number missing", async () => {
    const both = { registers: [1000.76, 1600], reading: 2600.76 };
    ocr.shows(1000.76, { code: "1.8.1" });
    const r = await send(srv, 2600.76, both);
    assert.match(r.body.error, /outside the plausible range/);
    const fix = () => srv.post("/meter/fix-basis", { address: WALLET, utility: "electric", meterNo: "E1000", registers: both.registers, photo: photo(`fix-${++shot}`), photoMime: "image/jpeg" });
    ocr.shows(1000.76, { code: "1.8.1", text: "kWh" });
    const no = await fix();
    assert.equal(no.status, 400);
    assert.match(no.body.error, /meter number E1000 is not visible/);
    ocr.shows(1000.76, { code: "1.8.1" });
    const ok = await fix();
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const st = await srv.waitForState((s) => s.readings["electric:e1000"] === 2600.76);
    assert.equal(st.readings["electric:e1000"], 2600.76);
    assert.equal(st.usageHist?.["electric:e1000"], undefined, "what one register measured no longer sets the target");
  });

  test("the next reading counts both, against the flat target again", async () => {
    ocr.shows(1604, { code: "1.8.2" });
    const r = await send(srv, 2606.76, { registers: [1002.76, 1604] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.usage, 6);
    assert.equal(r.body.target, 8, "not 90% of the 1 kWh a day one register had measured");
  });
});

describe("a meter that really has one reading", () => {
  let srv, ocr;
  before(async () => { ocr = await fakeOcr(); srv = await startServer({ state: stateWithBaseline(), env: env(ocr) }); });
  after(async () => { await srv.stop(); ocr.srv.close(); });

  test("its owner says so once: paid, and flagged once", async () => {
    ocr.shows(1006, { code: "1.8.1" });
    assert.equal((await send(srv, 1006)).body.needRegisters, "1.8.1");
    const r = await send(srv, 1006, { oneRegister: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.flagged, true);
    await srv.waitForState((s) => Object.keys(s.flags || {}).length > 0);
    assert.match(flags(srv), /says the meter has one reading, but the photo shows 1\.8\.1/);
    ocr.shows(1012, { code: "1.8.1" });
    const next = await send(srv, 1012);
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.equal(Object.keys(srv.readState().flags).length, 1, "not flagged again");
  });
});
