// ── Admin: reset a wallet ────────────────────────────────────────────────────
// The owner, 6 December: "can I reset wallets as admin?". One signed action makes
// the server forget a wallet's meters, starting points, reader links, cooldowns
// and progress, so it starts again as new; payouts on chain, flags and bans stay.
// Not while a payout to it is still being settled.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { Certificate, Secp256k1, Address } from "@vechain/sdk-core";
import { startServer, photo, stateWithBaseline, WALLET, OTHER } from "./helpers.mjs";

let ADMIN_PRIV, ADMIN;
async function adminCert(path, body) {
  const content = `Green Utility Log — admin\nAction: ${path}|${JSON.stringify(body, Object.keys(body).sort())}\nNetwork: testnet\nTime: ${new Date().toISOString()}`;
  const base = { purpose: "identification", payload: { type: "text", content }, domain: "test.local", timestamp: Math.floor(Date.now() / 1000), signer: ADMIN };
  const c = Certificate.of(base); c.sign(ADMIN_PRIV);
  const signature = typeof c.signature === "string" ? c.signature : Buffer.from(c.signature).toString("hex");
  return { ...base, signature };
}
const signed = async (srv, path, body = {}) => srv.post(path, { ...body, address: ADMIN, certificate: await adminCert(path, body) });
const submit = (srv, address, { meterNo = "E1000", reading, prevRead = 0, tag }) => srv.post("/reward", {
  utility: "electric", meterNo, address, reading, prevRead, photo: photo(tag), photoMime: "image/jpeg",
});
const line = (list, addr) => list.find((w) => w.address === addr.toLowerCase());
const THIRD = "0x3333333333333333333333333333333333333333";

describe("admin: reset a wallet", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const state = stateWithBaseline();
    // A payout to THIRD signed just now, not yet recorded (the journal).
    state.payouts = { ["0x" + "ab".repeat(32)]: { addr: THIRD, utility: "electric", meterKey: "e3000", reading: 3004, signedAt: Date.now(), pid: "other", applied: false } };
    srv = await startServer({
      state,
      env: { REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase(), JOURNAL_SETTLE_AFTER_MS: String(60 * 60 * 1000) },
    });
  });
  after(async () => { await srv.stop(); });

  test("before: the meter is WALLET's, and another wallet can't take it", async () => {
    const r = await submit(srv, WALLET, { reading: 1004, tag: "reset-paid" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const other = await submit(srv, OTHER, { reading: 1006, tag: "reset-other-before" });
    assert.notEqual(other.status, 200, "the meter is registered to another wallet");
    assert.match(JSON.stringify(other.body), /another wallet/i);
  });

  test("only an admin's signature resets", async () => {
    const r = await srv.post("/admin/reset-wallet", { targetWallet: WALLET, address: OTHER });
    assert.ok(r.status === 401 || r.status === 403, `status ${r.status}`);
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET);
    assert.equal(w.hasMeter, true, "nothing changed");
  });

  test("a reset forgets the wallet's meter, progress and cooldown", async () => {
    const r = await signed(srv, "/admin/reset-wallet", { targetWallet: WALLET });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.meters, ["electric:e1000"]);
    const w = line((await signed(srv, "/admin/wallets")).body.wallets, WALLET);
    assert.ok(!w?.hasMeter, "no meter");
    assert.ok(!w?.progress, "no progress");
    assert.deepEqual(w?.meters || [], [], "no meter typed in");
    const seen = (await srv.post("/wallet/seen", { address: WALLET })).body;
    assert.equal(seen.nextAt.electric, 0, "may submit again now");
    assert.equal((await srv.get(`/meter/registered?address=${WALLET}`)).body.meters?.length ?? 0, 0, "no registered meter");
  });

  test("after: the meter is free — another wallet's first photo sets its starting point", async () => {
    // A new owner types the meter's last reading as the starting point.
    const r = await submit(srv, OTHER, { reading: 1010, prevRead: 1008, tag: "reset-other-after" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.doesNotMatch(JSON.stringify(r.body), /another wallet/i);
  });

  test("not while a payout to the wallet is still being settled", async () => {
    const r = await signed(srv, "/admin/reset-wallet", { targetWallet: THIRD });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /still being settled/);
  });

  test("a malformed wallet is refused", async () => {
    const r = await signed(srv, "/admin/reset-wallet", { targetWallet: "0x123" });
    assert.equal(r.status, 400);
  });
});
