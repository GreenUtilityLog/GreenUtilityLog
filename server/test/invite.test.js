// ── Invite links ("bring a neighbour") ───────────────────────────────────────
// The owner, 4 December: to grow towards 250 households, a wallet can share an
// invite link (?ref=<code>). The server records which wallet's link brought a new
// wallet — only when it sees that wallet for the first time — and counts how far
// invited wallets get, so a referral bonus can be paid by hand to the ones that
// reached a paid reading.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { Certificate, Secp256k1, Address } from "@vechain/sdk-core";
import { startServer, stateWithBaseline, WALLET, OTHER } from "./helpers.mjs";
import { refCodeOf } from "../store.js";

const NEW1 = "0x3333333333333333333333333333333333333333";
const NEW2 = "0x4444444444444444444444444444444444444444";
const NEW3 = "0x5555555555555555555555555555555555555555";

let ADMIN_PRIV, ADMIN;
async function adminCert(path, body) {
  const content = `Green Utility Log — admin\nAction: ${path}|${JSON.stringify(body, Object.keys(body).sort())}\nNetwork: testnet\nTime: ${new Date().toISOString()}`;
  const base = { purpose: "identification", payload: { type: "text", content }, domain: "test.local", timestamp: Math.floor(Date.now() / 1000), signer: ADMIN };
  const c = Certificate.of(base); c.sign(ADMIN_PRIV);
  const signature = typeof c.signature === "string" ? c.signature : Buffer.from(c.signature).toString("hex");
  return { ...base, signature };
}
const wallets = async (srv) => (await srv.post("/admin/wallets", { address: ADMIN, certificate: await adminCert("/admin/wallets", {}) })).body.wallets;
const line = (list, addr) => list.find((w) => w.address === addr.toLowerCase());

describe("invite links", () => {
  let srv;
  before(async () => {
    ADMIN_PRIV = await Secp256k1.generatePrivateKey();
    ADMIN = Address.ofPrivateKey(ADMIN_PRIV).toString();
    srv = await startServer({
      state: stateWithBaseline(),
      env: { REQUIRE_PASS: "false", PASSPORT_GRANTS_ACCESS: "false", ADMIN_WALLETS: ADMIN.toLowerCase(), COOLDOWN_MS: "0" },
    });
  });
  after(async () => { await srv.stop(); });

  test("a wallet gets its own invite code back, the same every time", async () => {
    const r = await srv.post("/wallet/seen", { address: WALLET });
    assert.equal(r.status, 200);
    assert.match(r.body.refCode, /^[0-9a-f]{10}$/);
    assert.equal(r.body.refCode, refCodeOf(WALLET));
    assert.equal(refCodeOf(WALLET.toUpperCase().replace("0X", "0x")), r.body.refCode, "case doesn't matter");
    assert.notEqual(refCodeOf(OTHER), r.body.refCode, "another wallet, another code");
  });

  test("a new wallet that comes in through the link is recorded as invited by its owner", async () => {
    const r = await srv.post("/wallet/seen", { address: NEW1, ref: refCodeOf(WALLET), meters: ["E5000"] });
    assert.equal(r.status, 200);
    assert.equal(line(await wallets(srv), NEW1).ref, WALLET.toLowerCase());
    const inv = (await srv.get("/health")).body.funnel.invited;
    assert.deepEqual(inv, { connected: 1, registered: 1, firstPhoto: 0, paid: 0 });
  });

  test("the invite is kept on later visits, and a later link can't take it over", async () => {
    await srv.post("/wallet/seen", { address: OTHER });
    await srv.post("/wallet/seen", { address: NEW1, ref: refCodeOf(OTHER) });
    await srv.post("/wallet/seen", { address: NEW1 });
    assert.equal(line(await wallets(srv), NEW1).ref, WALLET.toLowerCase());
  });

  test("a wallet that used the app before doesn't count as invited", async () => {
    await srv.post("/wallet/seen", { address: OTHER, ref: refCodeOf(WALLET) });
    assert.equal(line(await wallets(srv), OTHER).ref, null);
  });

  test("an unknown or malformed code, or a wallet's own code, records nothing", async () => {
    await srv.post("/wallet/seen", { address: NEW2, ref: "0123456789" });
    await srv.post("/wallet/seen", { address: NEW3, ref: refCodeOf(NEW3) });
    await srv.post("/wallet/seen", { address: "0x6666666666666666666666666666666666666666", ref: { $gt: "" } });
    const list = await wallets(srv);
    assert.equal(line(list, NEW2).ref, null, "unknown code");
    assert.equal(line(list, NEW3).ref, null, "own code (not seen before, so unknown)");
    assert.equal(line(list, "0x6666666666666666666666666666666666666666").ref, null, "not a string");
    assert.equal((await srv.get("/health")).body.funnel.invited.connected, 1);
  });
});
