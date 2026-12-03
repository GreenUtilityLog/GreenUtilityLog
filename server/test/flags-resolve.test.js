// ── Dealing with flags ───────────────────────────────────────────────────────
// The owner, 3 December: "a way to clear flags like these". A flag the admin has
// dealt with is marked resolved: it leaves the admin lists and the count in /health,
// but is not deleted (the KYC-reset flag is only raised when none exists for the
// wallet; deleting it would bring it back). Resolving is a change, so it needs a
// signature of its own; the admin read session does not do it.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { Certificate, Secp256k1, Address } from "@vechain/sdk-core";
import { startServer, stateWithBaseline, WALLET, OTHER } from "./helpers.mjs";

let ADMIN_PRIV, ADMIN;
async function adminCert(path, body) {
  const extra = { ...body };
  const content = `Green Utility Log — admin\nAction: ${path}|${JSON.stringify(extra, Object.keys(extra).sort())}\nNetwork: testnet\nTime: ${new Date().toISOString()}`;
  const base = { purpose: "identification", payload: { type: "text", content }, domain: "test.local", timestamp: Math.floor(Date.now() / 1000), signer: ADMIN };
  const c = Certificate.of(base); c.sign(ADMIN_PRIV);
  const signature = typeof c.signature === "string" ? c.signature : Buffer.from(c.signature).toString("hex");
  return { ...base, signature };
}
const signed = async (srv, path, body = {}) => srv.post(path, { ...body, address: ADMIN, certificate: await adminCert(path, body) });
const ids = (flags) => flags.map((f) => f.txid).sort();

describe("resolving flags", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const now = Date.now();
    const st = stateWithBaseline();
    st.flags = {
      "rec-a": { at: now - 3000, addr: WALLET.toLowerCase(), reason: "almost no usage: 0 kWh over 1 day(s)" },
      "rec-b": { at: now - 2000, addr: WALLET.toLowerCase(), reason: "meter number not found on the photo" },
      [`kyc-reset:${OTHER.toLowerCase()}`]: { at: now - 1000, addr: OTHER.toLowerCase(), reason: "signals reset by the VeBetterDAO Foundation after KYC" },
    };
    srv = await startServer({ state: st, env: { ADMIN_WALLETS: ADMIN.toLowerCase() } });
  });
  after(async () => { await srv.stop(); });

  test("all three are open at first", async () => {
    assert.equal((await srv.get("/health")).body.flaggedCount, 3);
    assert.equal((await signed(srv, "/admin/flags")).body.total, 3);
  });

  test("one resolved: gone from the list and the count, still on record", async () => {
    const r = await signed(srv, "/admin/flags/resolve", { txids: ["rec-a"] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.resolved, 1);
    assert.equal(r.body.open, 2);
    const list = (await signed(srv, "/admin/flags")).body;
    assert.deepEqual(ids(list.flags), ["kyc-reset:" + OTHER.toLowerCase(), "rec-b"].sort());
    assert.equal(list.total, 2);
    assert.equal((await srv.get("/health")).body.flaggedCount, 2);
    const withResolved = (await signed(srv, "/admin/flags", { resolved: true })).body.flags;
    const a = withResolved.find((f) => f.txid === "rec-a");
    assert.ok(a?.resolved > 0, "kept, marked resolved");
    assert.equal(a.resolvedBy, ADMIN.toLowerCase());
  });

  test("resolving it again changes nothing", async () => {
    const r = await signed(srv, "/admin/flags/resolve", { txids: ["rec-a"] });
    assert.equal(r.body.resolved, 0);
    assert.equal(r.body.open, 2);
  });

  test("all at once, the KYC flag included: it stays on record, so it is not raised again", async () => {
    const r = await signed(srv, "/admin/flags/resolve", { txids: ["rec-b", `kyc-reset:${OTHER.toLowerCase()}`] });
    assert.equal(r.body.resolved, 2);
    assert.equal(r.body.open, 0);
    assert.equal((await srv.get("/health")).body.flaggedCount, 0);
    await srv.stop({ keepDir: true });
    const flags = srv.readState().flags;
    assert.ok(flags[`kyc-reset:${OTHER.toLowerCase()}`]?.resolved > 0, "still stored");
    srv = await startServer({ state: srv.readState(), env: { ADMIN_WALLETS: ADMIN.toLowerCase() } });
    assert.equal((await srv.get("/health")).body.flaggedCount, 0, "and still resolved after a restart");
  });
});

describe("resolving flags: a signature or the admin session", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    const st = stateWithBaseline();
    st.flags = { "rec-x": { at: Date.now(), addr: WALLET.toLowerCase(), reason: "x" } };
    srv = await startServer({ state: st, env: { ADMIN_WALLETS: ADMIN.toLowerCase() } });
  });
  after(async () => { await srv.stop(); });

  test("without either, nothing changes; another wallet's session doesn't do", async () => {
    assert.equal((await srv.post("/admin/flags/resolve", { address: ADMIN, txids: ["rec-x"] })).status, 401);
    const session = (await signed(srv, "/admin/session")).body.session;
    assert.notEqual((await srv.post("/admin/flags/resolve", { address: WALLET, session, txids: ["rec-x"] })).status, 200);
    assert.equal((await srv.get("/health")).body.flaggedCount, 1);
  });

  test("the admin session ticks a flag off, no signature (the owner, 3 December)", async () => {
    const session = (await signed(srv, "/admin/session")).body.session;
    const r = await srv.post("/admin/flags/resolve", { address: ADMIN, session, txids: ["rec-x"] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.resolved, 1);
    assert.equal((await srv.get("/health")).body.flaggedCount, 0);
  });

  test("other changes still need a signature, even with the session", async () => {
    const session = (await signed(srv, "/admin/session")).body.session;
    for (const [path, body] of [["/admin/ban", { targetWallet: WALLET, ban: true }], ["/admin/access", { mode: "everyone" }], ["/admin/photo-delete", { txid: "rec-x" }]]) {
      assert.equal((await srv.post(path, { ...body, address: ADMIN, session })).status, 401, path);
    }
  });

  test("no ids, or too many, is refused", async () => {
    assert.equal((await signed(srv, "/admin/flags/resolve", { txids: [] })).status, 400);
    assert.equal((await signed(srv, "/admin/flags/resolve", { txids: Array.from({ length: 201 }, (_, i) => `r${i}`) })).status, 400);
  });
});
