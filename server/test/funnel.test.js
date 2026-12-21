// ── How far wallets get, and an admin list readable without a signature each time ──
// The owner, 2 December: many wallets registered a meter and then seemed to do
// nothing, and the admin list said only "No rewards yet". The server now keeps per
// wallet whether the first photo came in, how many readings followed, how many were
// paid and the last refusal a signed submission got; /health counts the steps. And
// one signed request opens an admin read session, so the lists load without
// signing again — while every change still needs its own signature.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { Certificate, Secp256k1, Address } from "@vechain/sdk-core";
import { startServer, photo, stateWithBaseline, WALLET, OTHER } from "./helpers.mjs";
import { translateMessage } from "../messages.js";

let ADMIN_PRIV, ADMIN;
async function adminCert(path, body, network = "testnet") {
  const extra = { ...body };
  const content = `Green Utility Log — admin\nAction: ${path}|${JSON.stringify(extra, Object.keys(extra).sort())}\nNetwork: ${network}\nTime: ${new Date().toISOString()}`;
  const base = { purpose: "identification", payload: { type: "text", content }, domain: "test.local", timestamp: Math.floor(Date.now() / 1000), signer: ADMIN };
  const c = Certificate.of(base); c.sign(ADMIN_PRIV);
  const signature = typeof c.signature === "string" ? c.signature : Buffer.from(c.signature).toString("hex");
  return { ...base, signature };
}
const signed = async (srv, path, body = {}) => srv.post(path, { ...body, address: ADMIN, certificate: await adminCert(path, body) });
const submit = (srv, address, { meterNo = "E1000", reading, prevRead = 0, tag }) => srv.post("/reward", {
  utility: "electric", meterNo, address, reading, prevRead, photo: photo(tag), photoMime: "image/jpeg",
});
const line = (wallets, addr) => wallets.find((w) => w.address === addr.toLowerCase());

describe("how far each wallet got", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    srv = await startServer({
      state: stateWithBaseline(),
      env: { REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase(), COOLDOWN_MS: "0" },
    });
    // OTHER typed a meter number in the app and never sent a photo.
    await srv.post("/wallet/seen", { address: OTHER, meters: ["E2000"] });
  });
  after(async () => { await srv.stop(); });

  test("/health counts a wallet that only typed its meter in as registered, not started", async () => {
    const f = (await srv.get("/health")).body.funnel;
    assert.ok(f, "no funnel in /health");
    assert.equal(f.connected, 1);
    assert.equal(f.registered, 1);
    assert.equal(f.registeredOnly, 1);
    assert.equal(f.firstPhoto, 1, "WALLET owns a meter from its starting point");
    assert.equal(f.reading, 0);
    assert.equal(f.paid, 0);
  });

  test("a paid reading counts as a reading and as paid, on the wallet's line and in /health", async () => {
    const r = await submit(srv, WALLET, { reading: 1004, tag: "funnel-paid" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.amount > 0, JSON.stringify(r.body));
    const f = (await srv.get("/health")).body.funnel;
    assert.equal(f.reading, 1);
    assert.equal(f.paid, 1);
    assert.ok(f.since > 0);
    const w = (await signed(srv, "/admin/wallets")).body.wallets;
    const p = line(w, WALLET).progress;
    assert.equal(p.n, 1);
    assert.equal(p.paid, 1);
    assert.ok(p.lastPaid > 0);
    assert.ok(line(w, WALLET).lastReadingAt > 0, "when the meter last had a reading");
  });

  test("the first photo of a new meter is the starting point: noted, not counted as a reading", async () => {
    const r = await submit(srv, OTHER, { meterNo: "E2000", reading: 500, prevRead: 500, tag: "funnel-first" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.amount, 0);
    const f = (await srv.get("/health")).body.funnel;
    assert.equal(f.registeredOnly, 0, "OTHER has started now");
    assert.equal(f.firstPhoto, 2);
    assert.equal(f.reading, 1, "only WALLET's reading after a starting point");
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, OTHER).progress;
    assert.ok(p.firstPhoto > 0);
    assert.equal(p.n, 0);
    assert.equal(p.paid, 0);
  });

  test("a refused submission is kept on the wallet's line, with the message the app showed", async () => {
    const r = await submit(srv, WALLET, { reading: 900, tag: "funnel-backwards" });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET).progress;
    assert.equal(p.refusal?.msg, translateMessage(r.body.error, "nl"), "in Dutch, for the admin panel");
    assert.notEqual(p.refusal.msg, r.body.error, "a message the table knows");
    assert.ok(p.refusal.at > 0);
    assert.equal(p.n, 1, "a refusal is not a reading");
    assert.equal((await srv.get("/health")).body.funnel.refused, 1);
  });

  // The owner, 21 December: a wallet refused for a mistyped reading and then paid
  // for the right one still showed "Laatst geweigerd" — a message it had already
  // acted on. A reading that gets through ends it; the count of refusals stays.
  test("a reading that gets through after a refusal clears it, and keeps the count", async () => {
    const r = await submit(srv, WALLET, { reading: 1007, tag: "funnel-retry" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET).progress;
    assert.equal(p.refusal, null, "no longer the last word");
    assert.equal(p.refusals, 1, "still counted as one attempt turned away");
    assert.equal(p.n, 2);
    assert.equal((await srv.get("/health")).body.funnel.refused, 0);
  });

  test("a later refusal shows again", async () => {
    const r = await submit(srv, WALLET, { reading: 900, tag: "funnel-backwards-2" });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET).progress;
    assert.ok(p.refusal?.msg);
    assert.equal(p.refusals, 2);
    assert.equal((await srv.get("/health")).body.funnel.refused, 1);
  });
});

describe("a refusal stored before a later reading (state from before the fix)", () => {
  let srv;
  // Half an hour ago, so the same message again falls inside its hour.
  const t0 = Date.now() - 1800000;
  const BACKWARDS = "current reading (900) can't be lower than the last recorded reading (1000)";
  const THIRD = "0x" + "3".repeat(40);
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const state = stateWithBaseline();
    state.progress = {
      [WALLET.toLowerCase()]: { n: 1, paid: 1, last: t0 + 60000, lastPaid: t0 + 60000, refusals: 1, refusal: { msg: BACKWARDS, at: t0 } },
      [OTHER.toLowerCase()]: { n: 1, paid: 1, last: t0, lastPaid: t0, refusals: 1, refusal: { msg: "meter reading not found in photo", at: t0 + 60000 } },
      // From before the count was kept (#293): a refusal, no `refusals`.
      [THIRD]: { start: t0 - 86400000, firstPhoto: t0 - 86400000, last: t0 - 86400000, refusal: { msg: "meter reading not found in photo", at: t0 } },
    };
    state.readings["electric:e3000"] = 500;
    state.meterOwners["electric:e3000"] = THIRD;
    srv = await startServer({
      state,
      env: { REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase(), COOLDOWN_MS: "0" },
    });
  });
  after(async () => { await srv.stop(); });

  test("is not shown when a reading came after it; one that came after the reading is", async () => {
    const w = (await signed(srv, "/admin/wallets")).body.wallets;
    assert.equal(line(w, WALLET).progress.refusal, null, "refused, then paid: history");
    assert.equal(line(w, WALLET).progress.refusals, 1);
    assert.ok(line(w, OTHER).progress.refusal?.msg, "paid, then refused: still the last word");
    assert.ok(line(w, THIRD).progress.refusal?.msg, "refused after its first photo: still the last word");
    assert.equal((await srv.get("/health")).body.funnel.refused, 2, "OTHER and THIRD");
  });

  test("the same message again within the hour starts a new refusal, not the old one", async () => {
    const r = await submit(srv, WALLET, { reading: 900, tag: "funnel-legacy-again" });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET).progress;
    assert.equal(p.refusal?.msg, translateMessage(BACKWARDS, "nl"), "the message it got");
    assert.ok(p.refusal.at > t0 + 60000, "dated now, after the last reading, so it shows");
    assert.equal(p.refusals, 2);
  });

  test("an entry from before the count was kept still counts its one refusal once cleared", async () => {
    const r = await submit(srv, THIRD, { meterNo: "E3000", reading: 503, prevRead: 500, tag: "funnel-legacy-third" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, THIRD).progress;
    assert.equal(p.refusal, null);
    assert.equal(p.refusals, 1);
  });
});

describe("a refusal is only kept for a request whose signature checked out", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    srv = await startServer({
      state: stateWithBaseline(),
      env: { REQUIRE_CERT: "true", REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase(), COOLDOWN_MS: "0" },
    });
  });
  after(async () => { await srv.stop(); });

  test("an unsigned submission in someone else's name leaves nothing on their line", async () => {
    const r = await submit(srv, WALLET, { reading: 900, tag: "funnel-unsigned" });
    assert.equal(r.status, 401, JSON.stringify(r.body));
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET);
    assert.equal(w?.progress?.refusal ?? null, null);
    assert.equal((await srv.get("/health")).body.funnel.refused, 0);
  });
});

describe("admin read session", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    srv = await startServer({
      state: stateWithBaseline(),
      env: { REQUIRE_PASS: "false", ADMIN_WALLETS: ADMIN.toLowerCase() },
    });
  });
  after(async () => { await srv.stop(); });

  test("without a signature or a session the lists stay closed", async () => {
    const r = await srv.post("/admin/wallets", { address: ADMIN });
    assert.equal(r.status, 401, JSON.stringify(r.body));
  });

  test("one signature opens a session; the read lists then answer without signing", async () => {
    const open = await signed(srv, "/admin/session");
    assert.equal(open.status, 200, JSON.stringify(open.body));
    assert.match(open.body.session, /^[0-9a-f]{64}$/);
    assert.ok(open.body.expiresAt > Date.now() + 29 * 86400000);
    const session = open.body.session;
    for (const [path, body] of [["/admin/wallets", {}], ["/admin/flags", {}], ["/admin/passes", {}], ["/admin/lookup", { targetWallet: WALLET }]]) {
      const r = await srv.post(path, { ...body, address: ADMIN, session });
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    }
    // Used again: a session is not single-use like a signature.
    assert.equal((await srv.post("/admin/wallets", { address: ADMIN, session })).status, 200);
  });

  test("a session never authorises a change", async () => {
    const session = (await signed(srv, "/admin/session")).body.session;
    const r = await srv.post("/admin/access", { mode: "everyone", address: ADMIN, session });
    assert.equal(r.status, 401, JSON.stringify(r.body));
  });

  test("a session belongs to the admin who opened it; a made-up token gets nowhere", async () => {
    const session = (await signed(srv, "/admin/session")).body.session;
    const other = await srv.post("/admin/wallets", { address: OTHER, session });
    assert.notEqual(other.status, 200);
    const fake = await srv.post("/admin/wallets", { address: ADMIN, session: "ab".repeat(32) });
    assert.equal(fake.status, 401);
    assert.equal(fake.body.session, false, "the app is told to sign in again");
    const junk = await srv.post("/admin/wallets", { address: ADMIN, session: "not-a-token" });
    assert.equal(junk.status, 401);
  });

  test("ending a session closes it", async () => {
    const session = (await signed(srv, "/admin/session")).body.session;
    const end = await srv.post("/admin/session/end", { session });
    assert.equal(end.status, 200);
    assert.equal(end.body.ended, true);
    const r = await srv.post("/admin/wallets", { address: ADMIN, session });
    assert.equal(r.status, 401);
    assert.equal(r.body.session, false);
  });
});

describe("admin read session ends when the wallet stops being an admin", () => {
  test("a session opened by an admin wallet stops working once it is taken off the list", async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const first = await startServer({ state: stateWithBaseline(), env: { ADMIN_WALLETS: ADMIN.toLowerCase() } });
    let session;
    try {
      session = (await signed(first, "/admin/session")).body.session;
      assert.ok(session);
    } finally { await first.stop({ keepDir: true }); }
    // The same stored state, now with ADMIN off the admin list.
    const state = first.readState();
    assert.ok(Object.keys(state.adminSessions || {}).length > 0, "the session was saved");
    const second = await startServer({ state, env: { ADMIN_WALLETS: OTHER.toLowerCase() } });
    try {
      const r = await second.post("/admin/wallets", { address: ADMIN, session });
      assert.notEqual(r.status, 200, JSON.stringify(r.body));
    } finally { await second.stop(); }
  });
});

describe("an automatic reading turned away is kept on the wallet's line", () => {
  // A reader keeps sending while its wallet no longer qualifies (here: no role in
  // "roles" mode; on mainnet: no vote last round). That used to be skipped without
  // a trace, every hour: the wallet just looked like it did nothing.
  const H = 3600e3, TOKEN = "d".repeat(48);
  const withReader = () => {
    const st = stateWithBaseline({ agoMs: 25 * H });
    st.meterLinks = { [TOKEN]: { address: WALLET.toLowerCase(), meterNo: "E1000", utility: "electric", source: "bridge", createdAt: Date.now() - 30 * 86400000 } };
    st.photoAts = { "electric:e1000": Date.now() - 10 * 86400000 };
    return st;
  };
  const run = async (env) => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const srv = await startServer({ state: withReader(), env: { AUTO_CLAIM_ON_PUSH: "off", ADMIN_WALLETS: ADMIN.toLowerCase(), PASSPORT_GRANTS_ACCESS: "false", ...env } });
    try {
      assert.equal((await srv.post("/meter-ingest", { token: TOKEN, reading: 1004 })).status, 200);
      await srv.get("/cron/tick");
      await new Promise((r) => setTimeout(r, 300));
      return { line: line((await signed(srv, "/admin/wallets")).body.wallets, WALLET), state: srv.readState() };
    } finally { await srv.stop(); }
  };

  test("refused: not paid, and the reason is on its line", async () => {
    const { line: w, state } = await run({ REQUIRE_PASS: "true" });
    assert.equal(state.readings["electric:e1000"], 1000, "not paid");
    // In Dutch, like the rest of the admin panel: the prefix too (the owner, 20
    // December: "automatic reading not paid: automatic payouts are paused…" in English).
    assert.match(w?.progress?.refusal?.msg || "", /^automatische stand niet betaald: .*geen toegangspas/);
  });

  test("allowed: paid, counted, and no refusal", async () => {
    const { line: w, state } = await run({ REQUIRE_PASS: "false" });
    assert.equal(state.readings["electric:e1000"], 1004, "paid");
    assert.equal(w.progress.n, 1);
    assert.equal(w.progress.paid, 1);
    assert.equal(w.progress.refusal ?? null, null);
  });
});

describe("why the access check turned a wallet away", () => {
  // The owner, 2 December: half the wallets never got past opening the app. When a
  // wallet opens it, the reason the check gives is kept on its line in the admin
  // list (here: no role in "roles" mode; on mainnet: no GM NFT, no vote, …), and
  // cleared once it gets in.
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    srv = await startServer({
      state: stateWithBaseline(),
      env: { REQUIRE_PASS: "true", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase() },
    });
  });
  after(async () => { await srv.stop(); });

  test("turned away: the reason is on its line, and counted in /health", async () => {
    const seen = await srv.post("/wallet/seen", { address: OTHER });
    assert.equal(seen.body.hasPass, false);
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, OTHER);
    assert.match(w.gate?.msg || "", /geen toegangspas/);
    assert.ok(w.gate.at > 0);
    assert.equal((await srv.get("/health")).body.funnel.blocked, 1);
  });

  test("let in later: the reason is gone", async () => {
    const ok = await signed(srv, "/admin/pass", { targetWallet: OTHER, tier: "user" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const seen = await srv.post("/wallet/seen", { address: OTHER });
    assert.equal(seen.body.hasPass, true);
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, OTHER);
    assert.equal(w.gate ?? null, null);
    assert.equal((await srv.get("/health")).body.funnel.blocked, 0);
  });

  test("the reason survives the wallet opening the app again with its meters", async () => {
    await srv.post("/wallet/seen", { address: WALLET });
    await srv.post("/wallet/seen", { address: WALLET, meters: ["E1000"] });
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET);
    assert.match(w.gate?.msg || "", /geen toegangspas/);
    assert.deepEqual(w.meters, ["E1000"]);
  });

  test("an admin is never listed as turned away", async () => {
    await srv.post("/wallet/seen", { address: ADMIN });
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, ADMIN);
    assert.equal(w.gate ?? null, null);
  });
});

// The owner, 19 December: a flag said "funded by 0xff5b…1406, like 3 other wallets
// here" and the full address was nowhere in the admin panel. The wallet list now
// carries it, with how many other wallets here share that source.
describe("the wallet list shows who funded a wallet", () => {
  let srv;
  const SOURCE = "0x" + "ab".repeat(20), ELSE = "0x" + "cd".repeat(20), THIRD = "0x" + "33".repeat(20), FOURTH = "0x" + "44".repeat(20);
  const VOTE_MSG = "this version needs a vote in the last VeBetterDAO allocation round — vote with your GM NFT this round, and you're in from the next one";
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const s = stateWithBaseline();
    s.walletChecks = {
      [WALLET.toLowerCase()]: { at: Date.now(), f: SOURCE, s: 0, k: [] },
      [OTHER.toLowerCase()]: { at: Date.now(), f: SOURCE, s: 0, k: [] },
      [THIRD]: { at: Date.now(), f: ELSE, s: 0, k: [] },
    };
    s.seen = { ...(s.seen || {}), [FOURTH]: { firstSeen: Date.now(), lastSeen: Date.now(), meters: [], gate: { msg: VOTE_MSG, at: Date.now() } } };
    srv = await startServer({ state: s, env: { REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase() } });
    for (const a of [OTHER, THIRD]) await srv.post("/wallet/seen", { address: a, meters: [] });
  });
  after(async () => { await srv.stop(); });

  test("the full funder address, and the other wallets from that source", async () => {
    const w = (await signed(srv, "/admin/wallets")).body.wallets;
    assert.equal(line(w, WALLET).funder, SOURCE);
    assert.equal(line(w, WALLET).sameFunder, 1);
    assert.equal(line(w, OTHER).funder, SOURCE);
    assert.equal(line(w, THIRD).funder, ELSE);
    assert.equal(line(w, THIRD).sameFunder, 0);
  });

  // The admin panel is Dutch (the owner, 19 December): why a wallet was turned away
  // comes in Dutch, from the users' messages table.
  test("why a wallet was turned away, in Dutch", async () => {
    const w = (await signed(srv, "/admin/wallets")).body.wallets;
    assert.match(line(w, FOURTH).gate.msg, /^deze versie vraagt een stem in de vorige stemronde van VeBetterDAO/);
  });
});

describe("no first photo yet: tried and turned away, or never tried", () => {
  // The audit, 20 December: of 35 registered wallets only 12 sent a first photo. Did
  // the rest try and get turned away, or never try? The server keeps the last
  // refusal per wallet; it now also counts them, and /health splits the wallets
  // that only typed their meter in by whether they ever got one.
  let srv;
  const THIRD = "0x" + "3".repeat(40);
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    srv = await startServer({
      state: stateWithBaseline(),
      env: { REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase(), COOLDOWN_MS: "0" },
    });
    await srv.post("/wallet/seen", { address: OTHER, meters: ["E2000"] });
    await srv.post("/wallet/seen", { address: THIRD, meters: ["E3000"] });
  });
  after(async () => { await srv.stop(); });

  test("each refusal is counted on the wallet's line, the same message twice included", async () => {
    for (const tag of ["tried-1", "tried-2"]) {
      const r = await submit(srv, OTHER, { meterNo: "E1000", reading: 500, prevRead: 500, tag });
      assert.ok(r.status >= 400, JSON.stringify(r.body));
    }
    const p = line((await signed(srv, "/admin/wallets")).body.wallets, OTHER).progress;
    assert.equal(p.refusals, 2, "two attempts turned away");
    assert.ok(p.refusal?.msg);
  });

  test("/health: of the wallets without a first photo, how many tried", async () => {
    const f = (await srv.get("/health")).body.funnel;
    assert.equal(f.registeredOnly, 2);
    assert.equal(f.registeredOnlyTried, 1, "OTHER tried and was turned away; THIRD never tried");
  });
});
