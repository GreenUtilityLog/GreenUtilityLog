// ── Admin routes: who may call them, and the four that had no test ──────────
// Every /admin/* route has to be held by a test, or a route that loses its
// signature check (in a move between files, say) goes unnoticed. So: every route
// found in index.js and routes/ is called without a wallet, by a wallet that
// is not an admin, and by the admin with a signature for another action, and none
// of them may change anything. Then rename-meter, reset-cooldown, signal and
// passport, which had no test at all, are tested for what they do.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ABIFunction } from "@vechain/sdk-core";
import { startServer, photo, stateWithBaseline, fakeNode, adminSigner, WALLET, OTHER } from "./helpers.mjs";

// index.js and every route file under routes/.
const SOURCE = [new URL("../index.js", import.meta.url), ...readdirSync(new URL("../routes/", import.meta.url)).filter((f) => f.endsWith(".js")).map((f) => new URL(`../routes/${f}`, import.meta.url))]
  .map((u) => readFileSync(u, "utf8")).join("\n");
const ROUTES = [...new Set([...SOURCE.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*"(\/admin[^"]*)"/g)].map((m) => m[1]))];
// Ending a session needs only its token, by design: ending one harms no one.
const OPEN = new Set(["/admin/session/end"]);
const DISTRIBUTOR = { DISTRIBUTOR_DRY_RUN: "", DISTRIBUTOR_PRIVATE_KEY: randomBytes(32).toString("hex"), RECEIPT_WAIT_MS: "2000", BROADCAST_RETRY_MS: "50" };
const THIRD = "0x3333333333333333333333333333333333333333";

describe("every admin route refuses anyone but an admin, signed for that action", () => {
  let srv, admin;
  before(async () => {
    admin = await adminSigner();
    srv = await startServer({ state: stateWithBaseline(), env: { ADMIN_WALLETS: admin.address.toLowerCase() } });
  });
  after(async () => { await srv.stop(); });

  test("the routes are found in index.js", () => {
    // A rename of the route table (or a split into files this doesn't read) must
    // not leave this test checking nothing.
    assert.ok(ROUTES.length >= 20, `found ${ROUTES.length}: ${ROUTES.join(" ")}`);
    for (const r of ["/admin/ban", "/admin/reset-wallet", "/admin/move-rewards-pool", "/admin/signal", "/admin/rename-meter"]) {
      assert.ok(ROUTES.includes(r), `${r} is among them`);
    }
    assert.ok(!SOURCE.match(/app\.(?:get|put|patch|delete)\(\s*"\/admin/), "every admin route is a POST (its body carries the signature)");
  });

  test("nothing changes for any of them", async () => {
    const before = JSON.stringify(srv.readState());
    const body = { targetWallet: WALLET, ban: true, amount: 5, oldMeterNo: "E1000", newMeterNo: "E2000", utility: "electric", reason: "bot farm", wallets: [WALLET], id: "x", txid: "0x" + "ab".repeat(32), meterNo: "E1000", reading: 1, wallet: WALLET };
    let n = 0;
    for (const path of ROUTES.filter((p) => !OPEN.has(p))) {
      // Its own client address per route: the server allows 30 sends a minute from one.
      const from = { "cf-connecting-ip": `10.9.${++n}.1` };
      const none = await srv.post(path, body, from);
      assert.equal(none.status, 403, `${path} without a wallet: ${none.status} ${JSON.stringify(none.body)}`);
      const stranger = await srv.post(path, { ...body, address: OTHER }, from);
      assert.equal(stranger.status, 403, `${path} for a wallet that is not an admin: ${stranger.status}`);
      const noCert = await srv.post(path, { ...body, address: admin.address }, from);
      assert.equal(noCert.status, 401, `${path} for the admin without a signature: ${noCert.status} ${JSON.stringify(noCert.body)}`);
      const otherAction = await srv.post(path, { ...body, address: admin.address, certificate: await admin.cert("/admin/session", {}) }, from);
      assert.equal(otherAction.status, 401, `${path} with a signature for another action: ${otherAction.status} ${JSON.stringify(otherAction.body)}`);
      const forgedSession = await srv.post(path, { ...body, address: admin.address, session: "f".repeat(64) }, from);
      assert.ok([401, 403].includes(forgedSession.status), `${path} with a made-up session: ${forgedSession.status}`);
    }
    await new Promise((r) => setTimeout(r, 600)); // let any (wrong) write reach the file
    const st = srv.readState();
    assert.equal(st.bans?.[WALLET.toLowerCase()], undefined, "no wallet was banned");
    assert.equal(st.meterOwners["electric:e1000"], WALLET.toLowerCase(), "no meter was renamed or reset");
    assert.equal(JSON.stringify({ ...st, usedCerts: undefined, seen: undefined, flags: undefined }), JSON.stringify({ ...JSON.parse(before), usedCerts: undefined, seen: undefined, flags: undefined }), "the state is as it was");
  });

  test("a signature is used once", async () => {
    const cert = await admin.cert("/admin/ban", { targetWallet: THIRD, ban: true });
    const from = { "cf-connecting-ip": "10.8.0.1" };
    const first = await srv.post("/admin/ban", { targetWallet: THIRD, ban: true, address: admin.address, certificate: cert }, from);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const again = await srv.post("/admin/ban", { targetWallet: THIRD, ban: true, address: admin.address, certificate: cert }, from);
    assert.equal(again.status, 401, "the same signature can't be played back");
    assert.match(again.body.error, /already used/);
    await admin.call(srv, "/admin/ban", { targetWallet: THIRD, ban: false });
  });
});

// ── /admin/rename-meter ──────────────────────────────────────────────────────
describe("/admin/rename-meter", () => {
  let srv, admin;
  before(async () => {
    admin = await adminSigner();
    const state = stateWithBaseline();
    const k = "electric:e1000";
    state.photoAts = { [k]: Date.now() - 3 * 86400000 };
    state.basisFixed = { [k]: Date.now() - 86400000 };
    state.meterOwners["electric:e9000"] = OTHER.toLowerCase();
    state.readings["electric:e9000"] = 500;
    srv = await startServer({ state, env: { ADMIN_WALLETS: admin.address.toLowerCase() } });
  });
  after(async () => { await srv.stop(); });

  test("refuses what can't be right", async () => {
    const cases = [
      [{ oldMeterNo: "", newMeterNo: "E2000", targetWallet: WALLET }, 400, /required/],
      [{ oldMeterNo: "E1000", newMeterNo: " e1000 ", targetWallet: WALLET }, 400, /same/],
      [{ oldMeterNo: "E1000", newMeterNo: "E2000", targetWallet: "nope" }, 400, /target wallet/],
      [{ oldMeterNo: "E1000", newMeterNo: "E9000", targetWallet: WALLET }, 409, /another wallet/],
    ];
    for (const [body, code, msg] of cases) {
      const r = await admin.call(srv, "/admin/rename-meter", { utility: "electric", ...body });
      assert.equal(r.status, code, `${JSON.stringify(body)}: ${JSON.stringify(r.body)}`);
      assert.match(r.body.error, msg);
    }
    await new Promise((r) => setTimeout(r, 600));
    const st = srv.readState();
    assert.equal(st.meterOwners["electric:e1000"], WALLET.toLowerCase());
    assert.equal(st.meterOwners["electric:e9000"], OTHER.toLowerCase(), "another wallet's meter is untouched");
  });

  test("moves the owner, the starting point and what is known about the meter", async () => {
    const r = await admin.call(srv, "/admin/rename-meter", { utility: "electric", oldMeterNo: "E1000", newMeterNo: "E2000", targetWallet: WALLET });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.meterNo, "e2000");
    assert.equal(r.body.owner, WALLET.toLowerCase());
    assert.equal(r.body.lastReading, 1000);
    const st = await srv.waitForState((s) => s.meterOwners?.["electric:e2000"]);
    assert.equal(st.meterOwners["electric:e2000"], WALLET.toLowerCase());
    assert.equal(st.readings["electric:e2000"], 1000);
    assert.ok(st.readingAts["electric:e2000"] > 0, "when the starting point was read moves too, or the next usage counts as one day");
    assert.ok(st.photoAts?.["electric:e2000"] > 0, "the photo clock moves too");
    assert.ok(st.basisFixed?.["electric:e2000"] > 0, "a one-time correction stays used");
    for (const f of ["meterOwners", "readings", "readingAts", "photoAts", "basisFixed"]) {
      assert.equal(st[f]?.["electric:e1000"], undefined, `nothing of the old number is left in ${f}`);
    }
  });

  test("the user's next reading on the new number is measured from the carried starting point", async () => {
    const r = await srv.post("/reward", { utility: "electric", meterNo: "E2000", address: WALLET, reading: 1004, prevRead: 1000, photo: photo("rename-next"), photoMime: "image/jpeg" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await srv.waitForState((s) => s.readings?.["electric:e2000"] === 1004)).readings["electric:e2000"], 1004);
  });
});

// ── /admin/reset-cooldown ────────────────────────────────────────────────────
describe("/admin/reset-cooldown", () => {
  let srv, admin;
  before(async () => {
    admin = await adminSigner();
    srv = await startServer({ state: stateWithBaseline(), env: { ADMIN_WALLETS: admin.address.toLowerCase() } });
  });
  after(async () => { await srv.stop(); });

  test("lets a wallet in the wait submit again at once", async () => {
    const send = (reading, tag) => srv.post("/reward", { utility: "electric", meterNo: "E1000", address: WALLET, reading, prevRead: 1000, photo: photo(tag), photoMime: "image/jpeg" });
    const paid = await send(1004, "cool-1");
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const key = `${WALLET.toLowerCase()}:electric`;
    assert.ok((await srv.waitForState((s) => s.cooldowns?.[key] > 0)).cooldowns[key] > 0, "the payout started a wait");
    const waiting = await send(1005, "cool-2");
    assert.notEqual(waiting.status, 200, `in the wait: ${JSON.stringify(waiting.body)}`);
    assert.equal(waiting.body.txid, undefined, "nothing paid in the wait");
    assert.equal(waiting.body.recorded, undefined, "not even taken in");

    assert.equal((await admin.call(srv, "/admin/reset-cooldown", { targetWallet: "0x123" })).status, 400, "a wallet address is required");
    const r = await admin.call(srv, "/admin/reset-cooldown", { targetWallet: WALLET });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { ok: true, targetWallet: WALLET.toLowerCase(), utility: "electric" });
    assert.equal((await srv.waitForState((s) => !s.cooldowns?.[key])).cooldowns[key], undefined, "the wait is gone");

    // The shared guard key held the wait too: clearing only the state let the next
    // claim pass every check and then fail at the guard.
    // (Over an hour it isn't a saving, so it pays nothing; what matters is that the
    // wait no longer holds it.)
    const again = await send(1006, "cool-3");
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.recorded, true, "taken in, not turned away for the wait");
    assert.doesNotMatch(JSON.stringify(again.body), /wait|already|next reading/i);
  });
});

// ── /admin/signal and /admin/passport ────────────────────────────────────────
const SIGNAL = { name: "signalUserWithReason", type: "function", stateMutability: "nonpayable", inputs: [{ name: "_user", type: "address" }, { name: "reason", type: "string" }], outputs: [] };
const signalSelector = new ABIFunction(SIGNAL).encodeData([WALLET, "x"]).toString().slice(0, 10);

describe("/admin/signal", () => {
  let admin;
  before(async () => { admin = await adminSigner(); });

  test("refuses a bad target, an admin wallet and no reason; sends nothing then", async () => {
    const node = await fakeNode("ok");
    const srv = await startServer({ state: stateWithBaseline(), env: { ...DISTRIBUTOR, NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase() } });
    try {
      for (const [body, msg] of [
        [{ targetWallet: "0xnope", reason: "bot farm" }, /invalid target/],
        [{ targetWallet: admin.address, reason: "bot farm" }, /admin wallet/],
        [{ targetWallet: WALLET, reason: "  x " }, /reason is required/],
        [{ targetWallet: WALLET }, /reason is required/],
      ]) {
        const r = await admin.call(srv, "/admin/signal", body);
        assert.equal(r.status, 400, `${JSON.stringify(body)}: ${JSON.stringify(r.body)}`);
        assert.match(r.body.error, msg);
      }
      assert.equal(node.raws.length, 0, "nothing was sent");
    } finally { await srv.stop(); node.srv.close(); }
  });

  test("a signal the contract would refuse is not sent, and says why", async () => {
    const node = await fakeNode("ok", { revertSelector: signalSelector });
    const srv = await startServer({ state: stateWithBaseline(), env: { ...DISTRIBUTOR, NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase() } });
    try {
      const r = await admin.call(srv, "/admin/signal", { targetWallet: WALLET, reason: "bot farm" });
      assert.equal(r.status, 502, JSON.stringify(r.body));
      assert.match(r.body.error, /signal would revert/);
      assert.equal(node.raws.length, 0, "no gas spent on a doomed signal");
    } finally { await srv.stop(); node.srv.close(); }
  });

  test("a signal that can go is sent once", async () => {
    const node = await fakeNode("ok");
    const srv = await startServer({ state: stateWithBaseline(), env: { ...DISTRIBUTOR, NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase() } });
    try {
      const r = await admin.call(srv, "/admin/signal", { targetWallet: WALLET, reason: "bot farm" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.match(r.body.txid, /^0x[0-9a-f]{64}$/);
      assert.equal(r.body.targetWallet, WALLET.toLowerCase());
      assert.equal(node.raws.length, 1, "one transaction");
    } finally { await srv.stop(); node.srv.close(); }
  });
});

// A signal is permanent. The app gave up after 30 seconds while the server could still be
// waiting for the block, so "try again" would have signalled the wallet twice.
describe("/admin/signal: never two by accident", () => {
  const ownCount = new ABIFunction({ name: "appSignalsCounter", type: "function", stateMutability: "view", inputs: [{ name: "_app", type: "bytes32" }, { name: "_user", type: "address" }], outputs: [] }).signatureHash.slice(0, 10);
  const run = async (opts, mode, fn) => {
    const admin = await adminSigner(), node = await fakeNode(mode, opts);
    const srv = await startServer({ state: stateWithBaseline(), env: { ...DISTRIBUTOR, NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase(), RECEIPT_WAIT_MS: "300", BROADCAST_RETRY_MS: "20" } });
    try { await fn((body = {}) => admin.call(srv, "/admin/signal", { targetWallet: WALLET, reason: "bot farm", ...body }), node); }
    finally { await srv.stop(); node.srv.close(); }
  };

  test("two at once, and one right after: one transaction", () => run({}, "no-receipt", async (signal, node) => {
    // Other words each time: the same signature twice is refused before this.
    const both = await Promise.all([signal(), signal({ reason: "bot farm, again" })]);
    const sent = both.find((r) => r.status === 200 && !r.body.already);
    assert.ok(sent, JSON.stringify(both.map((r) => r.body)));
    const other = both.find((r) => r !== sent);
    assert.ok(other.status === 409 || other.body.already === true, JSON.stringify(other.body));
    const after = await signal({ reason: "bot farm, once more" });
    assert.deepEqual([after.status, after.body.already, after.body.txid], [200, true, sent.body.txid], "the first one's answer");
    assert.equal(node.raws.length, 1, "one transaction");
  }));

  test("signalled by this app before: refused, unless asked for again", () => run(
    { onCall: (_to, data) => (data.startsWith(ownCount) ? "0x" + "1".padStart(64, "0") : null) }, "ok", async (signal, node) => {
      const no = await signal();
      assert.equal(no.status, 409);
      assert.match(no.body.error, /already signalled/);
      assert.equal(node.raws.length, 0, "nothing sent");
      const yes = await signal({ again: true });
      assert.equal(yes.status, 200, JSON.stringify(yes.body));
      assert.equal(node.raws.length, 1);
    }));

  test("a refused broadcast keeps the wallet on hold: it could still land", () => run({}, "refused", async (signal, node) => {
    assert.equal((await signal()).status, 502);
    const r = await signal({ reason: "bot farm, again" });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /still being sent/);
    assert.equal(node.raws.length, 0);
  }));
});

describe("/admin/passport", () => {
  test("reads at most 25 wallets, and only real addresses", async () => {
    const admin = await adminSigner();
    const asked = new Set();
    const node = await fakeNode("ok", { onCall: (_to, data) => { const m = data.match(/0{24}([0-9a-f]{40})/); if (m) asked.add(m[1]); return null; } });
    const srv = await startServer({ state: stateWithBaseline(), env: { NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase() } });
    try {
      const wallets = Array.from({ length: 30 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0"));
      const r = await admin.call(srv, "/admin/passport", { wallets: ["not a wallet", ...wallets] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true);
      assert.ok(r.body.status && "authorized" in r.body.status, "says whether this app may signal");
      const keys = Object.keys(r.body.passports);
      assert.equal(keys.length, 24, "the first 25 entries, of which one is not an address");
      assert.ok(keys.every((k) => /^0x[0-9a-f]{40}$/.test(k)));
      assert.ok(!keys.includes(wallets[24]), "the 26th entry (25th wallet) is not read");
      assert.ok(asked.size <= 24 + 1, `the node was asked about ${asked.size} addresses`);
    } finally { await srv.stop(); node.srv.close(); }
  });
});
