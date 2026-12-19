// ── The wallet check: history on chain, who funded it, the passport ──────────
// A fake VeChain node answers the log queries. Wallets topped up from one source
// are recorded for the admin; in "base" mode a meter payout to such a wallet is
// held to the base amount, which is 0: the reading is recorded, not rewarded. A
// node that can't be read never blocks a payout.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startServer, photo, stateWithBaseline, adminSigner } from "./helpers.mjs";

const FUNDER = "0x" + "f".repeat(40);
const W = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222",
  "0x3333333333333333333333333333333333333333", "0x4444444444444444444444444444444444444444"];

// Every wallet got its first VET from FUNDER yesterday and never sent anything.
async function fakeNode({ broken = false } = {}) {
  const srv = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (broken) { res.statusCode = 500; return res.end("{}"); }
      if (req.url.startsWith("/logs/transfer")) {
        const c = JSON.parse(b || "{}").criteriaSet?.[0] || {};
        if (c.recipient) return res.end(JSON.stringify([{ sender: FUNDER, recipient: c.recipient, meta: { blockTimestamp: Math.floor(Date.now() / 1000) - 86400 } }]));
        return res.end("[]");
      }
      if (req.url.startsWith("/logs/event")) return res.end("[]");
      res.end(JSON.stringify({ data: "0x", reverted: false }));   // passport reads: nothing
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}

function state() {
  const s = stateWithBaseline({ wallet: W[0], meterNo: "E1" });
  W.forEach((w, i) => { const k = `electric:e${i + 1}`; s.meterOwners[k] = w; s.readings[k] = 1000; s.readingAts[k] = Date.now() - 86400000; });
  return s;
}
const submit = (srv, i) => srv.post("/reward", {
  utility: "electric", meterNo: `E${i + 1}`, address: W[i], reading: 1001, prevRead: 1000, photo: photo(`wc${i}`), photoMime: "image/jpeg",
});
const flagsOf = (srv, addr) => Object.values(srv.readState().flags || {}).filter((f) => f.addr === addr).map((f) => f.reason).join(" | ");

describe("wallet check, base mode", () => {
  let srv, node;
  before(async () => {
    node = await fakeNode();
    srv = await startServer({ state: state(), env: { WALLET_CHECK: "base", WALLET_FUNDER_FLAG: "3", NODE_URL: node.url } });
  });
  after(async () => { await srv.stop(); node.srv.close(); });

  test("the first wallets from one source are paid in full, and the funder is recorded", async () => {
    for (const i of [0, 1]) {
      const r = await submit(srv, i);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.amount > 1, `full amount, got ${r.body.amount}`);
    }
    assert.equal(srv.readState().walletChecks[W[1]].f, FUNDER);
  });

  test("the third wallet from that source gets its reading recorded, not rewarded, and is flagged for the admin", async () => {
    const r = await submit(srv, 2);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.amount, 0);
    assert.equal(r.body.recorded, true);
    await srv.waitForState((s) => Object.values(s.flags || {}).some((f) => f.addr === W[2]));
    assert.match(flagsOf(srv, W[2]), /funded by 0xffff…ffff, like 2 other wallets here/);
    assert.match(flagsOf(srv, W[2]), /recorded without a reward/);
  });

  test("is in /health", async () => {
    assert.equal((await srv.get("/health")).body.walletCheck, "base");
  });
});

describe("wallet check, node unreadable", () => {
  let srv, node;
  before(async () => {
    node = await fakeNode({ broken: true });
    srv = await startServer({ state: state(), env: { WALLET_CHECK: "base", NODE_URL: node.url } });
  });
  after(async () => { await srv.stop(); node.srv.close(); });

  test("never blocks or shrinks a payout, and tries again next time", async () => {
    const r = await submit(srv, 3);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.amount > 1);
    assert.equal(srv.readState().walletChecks?.[W[3]], undefined);
  });
});

// The owner, 17 December: flags ticked off came back. The check runs again every
// WALLET_CHECK_DAYS; a finding the admin has already seen is not flagged again,
// a new one is.
describe("wallet check, the weekly re-check", () => {
  let srv, node;
  const old = Date.now() - 8 * 86400000;
  const F = FUNDER.toLowerCase();
  before(async () => {
    node = await fakeNode();
    const s = state();
    s.walletChecks = {
      [W[0]]: { at: Date.now(), f: F, s: 0 },
      [W[1]]: { at: Date.now(), f: F, s: 0 },
      // Checked 8 days ago with the same findings: funded from FUNDER, a young wallet.
      [W[2]]: { at: old, f: F, s: 1, k: [`funder:${F}`, "young"] },
      // Checked 8 days ago when only its age stood out.
      [W[3]]: { at: old, f: F, s: 0, k: ["young"] },
    };
    srv = await startServer({ state: s, env: { WALLET_CHECK: "flag", WALLET_FUNDER_FLAG: "3", NODE_URL: node.url } });
  });
  after(async () => { await srv.stop(); node.srv.close(); });

  test("the same findings again: checked anew, no new flag", async () => {
    const r = await submit(srv, 2);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const st = await srv.waitForState((s) => (s.walletChecks?.[W[2]]?.at || 0) > old);
    assert.ok((st.walletChecks[W[2]].at || 0) > old, "the wallet was checked again");
    assert.deepEqual(st.walletChecks[W[2]].k, [`funder:${F}`, "young"]);
    assert.equal(flagsOf(srv, W[2]), "");
  });

  test("a new finding (now funded like 3 others) is flagged", async () => {
    const r = await submit(srv, 3);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await srv.waitForState((s) => Object.values(s.flags || {}).some((f) => f.addr === W[3]));
    assert.match(flagsOf(srv, W[3]), /funded by 0xffff…ffff, like 3 other wallets here/);
  });
});

// The owner, 19 December: one source funded four wallets here, and it was Coinbase.
// Marked as a known sender, it no longer counts, and its open "funded by" flags are
// done; a flag with another finding in it stays.
describe("wallet check, a known sender", () => {
  let srv, node, admin;
  const F = FUNDER.toLowerCase();
  before(async () => {
    node = await fakeNode();
    admin = await adminSigner();
    const s = state();
    s.walletChecks = { [W[0]]: { at: Date.now(), f: F, s: 1, k: [`funder:${F}`] }, [W[1]]: { at: Date.now(), f: F, s: 1, k: [`funder:${F}`, "young"] } };
    s.flags = {
      "wallet-only": { at: Date.now(), addr: W[0], reason: "wallet check: funded by 0xffff…ffff, like 2 other wallets here" },
      "wallet-mixed": { at: Date.now(), addr: W[1], reason: "wallet check: funded by 0xffff…ffff, like 2 other wallets here; wallet first seen 1 day(s) ago" },
    };
    srv = await startServer({ state: s, env: { WALLET_CHECK: "flag", WALLET_FUNDER_FLAG: "3", NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase() } });
  });
  after(async () => { await srv.stop(); node.srv.close(); });

  test("marking it needs the admin's signature", async () => {
    const r = await srv.post("/admin/known-funder", { address: W[0], funder: F, label: "Coinbase" });
    assert.notEqual(r.status, 200);
  });

  test("marked: its funder-only flags are done, a flag with more in it stays", async () => {
    const r = await admin.call(srv, "/admin/known-funder", { funder: F, known: true, label: "Coinbase" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.resolved, 1);
    const flags = srv.readState().flags;
    assert.ok(flags["wallet-only"].resolved, "the funder-only flag is done");
    assert.ok(!flags["wallet-mixed"].resolved, "the one that also says the wallet is young stays");
    const w = (await admin.call(srv, "/admin/wallets", {})).body.wallets.find((x) => x.address === W[0]);
    assert.equal(w.funderKnown, "Coinbase");
  });

  test("a new wallet from it is not flagged for its source", async () => {
    const r = await submit(srv, 2);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.amount > 1, "paid in full");
    const st = await srv.waitForState((s) => !!s.walletChecks?.[W[2]]);
    assert.ok(!(st.walletChecks[W[2]].k || []).some((k) => k.startsWith("funder:")), "no funder finding");
    assert.doesNotMatch(flagsOf(srv, W[2]), /funded by/);
  });

  test("undone: no longer known", async () => {
    const r = await admin.call(srv, "/admin/known-funder", { funder: F, known: false });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.knownFunders, []);
  });
});
