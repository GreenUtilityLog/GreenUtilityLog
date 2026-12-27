// ── Which wallets are signalled, and by which app ────────────────────────────
// The owner, 27 December: see at once which wallets are signalled, check them all
// together, and see in which app. One call for every known wallet: the number that
// counts today from the Passport, and per app when and why from its events.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { ABIEvent, ABIFunction } from "@vechain/sdk-core";
import { startServer, adminSigner } from "./helpers.mjs";
import { APP_ID } from "../config.js";

const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const bytes = (s) => { const b = Buffer.from(s, "utf8"); return word(b.length) + b.toString("hex").padEnd(Math.ceil(b.length / 32) * 64, "0"); };
const topicOf = (name, inputs) => new ABIEvent({ type: "event", name, anonymous: false, inputs: inputs.map(([n, type, indexed]) => ({ name: n, type, indexed })) }).signatureHash;
const T = {
  signaled: topicOf("UserSignaled", [["user", "address", true], ["signaler", "address", true], ["app", "bytes32", true], ["reason", "string", false]]),
  reset: topicOf("UserSignalsReset", [["user", "address", true], ["reason", "string", false]]),
  resetApp: topicOf("UserSignalsResetForApp", [["user", "address", true], ["app", "bytes32", true], ["reason", "string", false]]),
};
const COUNTER = new ABIFunction({ name: "signaledCounter", type: "function", stateMutability: "view", inputs: [{ name: "u", type: "address" }], outputs: [] }).signatureHash.slice(0, 10);
const HAS_ROLE = new ABIFunction({ name: "hasRole", type: "function", stateMutability: "view", inputs: [{ name: "r", type: "bytes32" }, { name: "u", type: "address" }], outputs: [] }).signatureHash.slice(0, 10);
const w = (b) => "0x" + b.repeat(20), app = (b) => "0x" + b.repeat(32);
const TWO = w("a1"), OURS = w("a2"), RESET = w("a3"), CLEAN = w("a4"), DARK = w("a5"), NAMELESS = w("a6");
const NAMES = { [app("e1")]: "Cleanify", [app("e2")]: "Mugshot", [APP_ID.toLowerCase()]: "Green Utility Log" };
const NOW = Math.floor(Date.now() / 1000);
const log = (topics, reason, ago) => ({ topics, data: "0x" + word(32) + bytes(reason), meta: { blockTimestamp: NOW - ago, txID: "0x" + word(ago) } });
const pad = (a) => "0x" + a.slice(2).padStart(64, "0");
const sig = (user, id, reason, ago) => log([T.signaled, pad(user), pad(w("ff")), id], reason, ago);
const EVENTS = { // newest first, as the node gives them
  [TWO]: [sig(TWO, app("e1"), "many accounts, one phone", 100), sig(TWO, app("e2"), "", 200), sig(TWO, app("e1"), "older", 300)],
  [OURS]: [sig(OURS, APP_ID.toLowerCase(), "photo of a screen", 50)],
  // Mugshot's signal was taken back; everything before the full reset is gone too.
  [RESET]: [log([T.resetApp, pad(RESET), app("e2")], "appeal", 10), sig(RESET, app("e1"), "again", 20), sig(RESET, app("e2"), "wrong", 30), log([T.reset, pad(RESET)], "KYC", 40), sig(RESET, app("e1"), "before", 50)],
  [NAMELESS]: [sig(NAMELESS, app("e9"), "x", 5)],
};
const COUNT = { [TWO]: 3, [OURS]: 1, [RESET]: 1, [NAMELESS]: 1 };

function chain() {
  const f = { inspect: 0, logs: 0, down: false, role: false };
  f.srv = createServer((req, res) => {
    let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const send = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
      if (f.down) { res.statusCode = 503; return res.end(); }
      if (req.url === "/accounts/*") {
        if (!body.clauses?.every((c) => c.data.startsWith(COUNTER))) return send([]);
        f.inspect++;
        return send(body.clauses.map((c) => { const a = "0x" + c.data.slice(-40); return a === DARK ? { reverted: true, data: "0x" } : { reverted: false, data: "0x" + word(COUNT[a] || 0) }; }));
      }
      if (req.url.startsWith("/logs/event")) {
        const c = (body.criteriaSet || []).find((x) => x.topic0 === T.signaled);
        if (!c) return send([]);
        f.logs++;
        assert.equal(body.order, "desc");
        return send(EVENTS["0x" + c.topic1.slice(-40)] || []);
      }
      if (String(body.data || "").startsWith(HAS_ROLE)) return send({ reverted: false, data: "0x" + word(f.role ? 1 : 0) });
      const name = NAMES["0x" + String(body.data || "").slice(10)];
      if (req.url.startsWith("/accounts/0x") && name) return send({ reverted: false, data: "0x" + word(32) + word(1) + word(2) + word(192) + word(192 + 64) + word(3) + word(1) + bytes(name).padEnd(128, "0") + word(0) });
      return send({ reverted: true, data: "0x" });
    });
  });
  return new Promise((r) => f.srv.listen(0, "127.0.0.1", () => { f.url = `http://127.0.0.1:${f.srv.address().port}`; r(f); }));
}

describe("the signals of every known wallet at once", () => {
  let srv, node, admin, session;
  const ask = (body = {}) => srv.post("/admin/signals", { address: admin.address, session, ...body });
  before(async () => {
    node = await chain(); admin = await adminSigner();
    const seen = Object.fromEntries([TWO, OURS, RESET, CLEAN, DARK, NAMELESS].map((a) => [a, { firstSeen: Date.now(), lastSeen: Date.now(), meters: [] }]));
    for (let i = 0; i < 95; i++) seen["0x" + word(0xb000 + i).slice(-40)] = { firstSeen: Date.now(), lastSeen: Date.now(), meters: [] };
    srv = await startServer({ state: { seen }, env: { NODE_URL: node.url, ADMIN_WALLETS: admin.address.toLowerCase(), DISTRIBUTOR_PRIVATE_KEY: "7".repeat(64) } });
    session = (await admin.call(srv, "/admin/session", {})).body.session;
  });
  after(async () => { await srv.stop(); node.srv.close(); });

  test("only the signalled wallets, with the apps by name, when and why", async () => {
    const r = await ask();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { signals, checked, unread } = r.body;
    assert.deepEqual(Object.keys(signals).sort(), [TWO, OURS, RESET, NAMELESS].sort());
    assert.equal(signals[TWO].n, 3);
    assert.deepEqual(signals[TWO].by.map((s) => [s.name, s.n, s.reason, s.own]), [["Cleanify", 2, "many accounts, one phone", false], ["Mugshot", 1, "", false]]);
    assert.equal(signals[TWO].by[0].at, (NOW - 100) * 1000, "the newest one's date");
    assert.equal(signals[OURS].by[0].own, true, "our own signal is marked as ours");
    assert.equal(signals[NAMELESS].by[0].name, null, "an app without a readable name still shows");
    assert.equal(unread, 1, "a wallet the node didn't answer for is counted, not called clean");
    assert.equal(checked, 100);
  });

  test("a signal that was taken back isn't shown", async () => {
    const { signals } = (await ask()).body;
    assert.deepEqual(signals[RESET].by.map((s) => [s.name, s.reason]), [["Cleanify", "again"]]);
  });

  test("101 wallets cost three calls, and a second look none for the ones just read", async () => {
    const before = node.inspect, logs = node.logs;
    await ask({ fresh: true });
    assert.equal(node.inspect - before, 3);
    assert.equal(node.logs - logs, 4, "events only for the signalled ones");
    const again = node.inspect, l2 = node.logs;
    await ask();
    assert.equal(node.inspect - again, 1, "only the unread and the nameless one");
    assert.equal(node.logs - l2, 1);
  });

  // The panel offers the form on every wallet (the owner, 27 December), or the switch
  // while the app admin hasn't given the server the right yet. No signature to know it.
  test("says whether the server may signal yet, and for which contract", async () => {
    const off = (await ask()).body.signaling;
    assert.equal(off.authorized, false);
    assert.match(off.contract, /^0x[0-9a-fA-F]{40}$/);
    assert.match(off.signaler, /^0x[0-9a-fA-F]{40}$/);
    node.role = true;
    assert.equal((await ask()).body.signaling.authorized, true);
  });

  test("the node down: nothing is called clean", async () => {
    node.down = true;
    const r = (await ask({ fresh: true })).body;
    node.down = false;
    assert.deepEqual([r.checked, r.unread, Object.keys(r.signals).length], [0, 101, 0]);
  });
});
