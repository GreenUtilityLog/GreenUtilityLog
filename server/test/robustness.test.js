// ── Malformed requests must fail on their own, not take the server down ─────

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

describe("names every JavaScript object inherits", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline() }); });
  after(async () => { await srv.stop(); });

  for (const utility of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    test(`utility "${utility}" is refused, and the server stays up`, async () => {
      const r = await srv.post("/reward", { utility, meterNo: "E1000", address: WALLET, reading: 1008, prevRead: 1000, photo: photo(utility), photoMime: "image/jpeg" });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal((await srv.get("/health")).status, 200);
    });
  }

  test("odd types where a string is expected don't crash it either", async () => {
    for (const body of [
      { utility: ["electric"], meterNo: { a: 1 }, address: WALLET, reading: [1008], photo: 5 },
      { utility: null, meterNo: null, address: null, reading: null },
      { address: WALLET, utility: "electric", meterNo: "E1000", reading: "1008x", prevRead: 1000, photo: photo("x") },
    ]) {
      const r = await srv.post("/reward", body);
      assert.ok(r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.body)}`);
    }
    for (const path of ["/meter/pair", "/meter-ingest", "/reward-from-meter", "/eco-action", "/meter/rebaseline", "/wallet/seen"]) {
      const r = await srv.post(path, { address: { $ne: 1 }, token: ["x"], reading: { a: 1 }, utility: "constructor", meterNo: [1] });
      assert.ok(r.status < 500 || r.status === 503, `${path}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.equal((await srv.get("/health")).status, 200);
  });
});

describe("utilities the app doesn't offer", () => {
  let srv;
  before(async () => { srv = await startServer({ state: stateWithBaseline() }); });
  after(async () => { await srv.stop(); });

  test("are refused — one meter can't be claimed once per utility per day", async () => {
    for (const utility of ["solar", "gas", "water"]) {
      const r = await srv.post("/reward", { utility, meterNo: "E1000", address: WALLET, reading: 1008, prevRead: 1000, photo: photo(utility), photoMime: "image/jpeg" });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.match(r.body.error, /isn't available/);
    }
  });
});

// The rate limit counts per real client. Behind Cloudflare that is CF-Connecting-IP;
// without it every user behind one edge would share one bucket.
test("the rate limit is per client address, from CF-Connecting-IP", async () => {
  const srv = await startServer({});
  const post = (ip) => fetch(srv.base + "/meter/pair", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify({ address: "nope" }) });
  try {
    let last;
    for (let i = 0; i < 31; i++) last = await post("203.0.113.7");
    assert.equal(last.status, 429, "the 31st send from one client in a minute is refused");
    assert.equal((await post("203.0.113.8")).status, 400, "another client is not affected");
  } finally { await srv.stop(); }
});

// Reading has its own, larger bucket: phones behind one carrier address poll their
// reader card, and that must not use up the sends (nor the other way round).
test("reads have their own bucket of 120 a minute, apart from sends", async () => {
  const srv = await startServer({});
  const ip = { "CF-Connecting-IP": "203.0.113.9" };
  try {
    for (let i = 0; i < 30; i++) await fetch(srv.base + "/meter/pair", { method: "POST", headers: { "Content-Type": "application/json", ...ip }, body: "{}" });
    let last;
    for (let i = 0; i < 120; i++) { last = await srv.get("/livez", ip); if (last.status !== 200) break; }
    assert.equal(last.status, 200, "120 reads go through after the sends were used up");
    assert.equal((await srv.get("/livez", ip)).status, 429, "the 121st read is refused");
  } finally { await srv.stop(); }
});

// /wallet/seen takes no signature: one caller can't fill the funnel with made-up wallets.
test("one caller adds at most 20 new wallets a day to the funnel; known ones still count", async () => {
  const srv = await startServer({});
  const seen = (address, ip) => fetch(srv.base + "/wallet/seen", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify({ address }) });
  const addr = (i) => "0x" + (0xabc000 + i).toString(16).padStart(40, "0");
  try {
    for (let i = 0; i < 25; i++) assert.equal((await seen(addr(i), "198.51.100.1")).status, 200, "it still answers");
    const h = await srv.get("/health");
    assert.equal(h.body.funnel.connected, 20, `connected: ${h.body.funnel.connected}`);
    assert.equal((await seen(addr(0), "198.51.100.1")).status, 200);
    assert.equal((await seen(addr(99), "198.51.100.2")).status, 200);
    assert.equal((await srv.get("/health")).body.funnel.connected, 21, "another caller still adds its wallet");
  } finally { await srv.stop(); }
});

describe("input that would grow the stored state", () => {
  let srv, token;
  before(async () => {
    srv = await startServer({ state: stateWithBaseline(), env: { INGEST_MIN_INTERVAL_MS: "15000" } });
    token = (await srv.post("/meter/pair", { address: WALLET, meterNo: "E1000" })).body.token;
  });
  after(async () => { await srv.stop(); });

  test("a meter number of kilobytes is refused on every route", async () => {
    const huge = "9".repeat(5000);
    for (const [path, body] of [
      ["/reward", { utility: "electric", meterNo: huge, address: WALLET, reading: 1004, prevRead: 1000, photo: photo("huge"), photoMime: "image/jpeg" }],
      ["/meter/pair", { address: WALLET, meterNo: huge }],
      ["/reward-from-meter", { address: WALLET, meterNo: huge }],
    ]) {
      const r = await srv.post(path, body);
      assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.body)}`);
      assert.match(r.body.error, /invalid meter number/);
    }
  });

  test("a normal meter number still works", async () => {
    const r = await srv.post("/meter/pair", { address: WALLET, meterNo: "E0031400012345678" });
    assert.notEqual(r.status, 400, JSON.stringify(r.body));
  });

  test("the open seen-roster keeps a few short meter labels, not what was sent", async () => {
    const r = await srv.post("/wallet/seen", { address: WALLET, meters: Array.from({ length: 50 }, () => "x".repeat(500)) });
    assert.equal(r.status, 200);
    const st = await srv.waitForState((s) => s.seen?.[WALLET.toLowerCase()]);
    const m = st.seen[WALLET.toLowerCase()].meters;
    assert.equal(m.length, 4);
    assert.ok(m.every((x) => x.length === 40));
  });

  test("a device pushing faster than every 15 seconds is told to wait", async () => {
    const first = await srv.post("/meter-ingest", { token, reading: 1001 });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const second = await srv.post("/meter-ingest", { token, reading: 1002 });
    assert.equal(second.status, 429);
    assert.match(second.body.error, /too fast/);
  });
});
