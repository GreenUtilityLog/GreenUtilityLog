// ── Endorsement points on VeBetterDAO ────────────────────────────────────────
// 28 December: the score had dropped to 97 of 100 and nobody was told. Below the
// threshold for two weeks, the app is out of the weekly rounds.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ABIFunction } from "@vechain/sdk-core";
import { fakeNode, startServer } from "./helpers.mjs";
import { endorsementLow } from "../../src/lib/endorsement.js";
import { judge } from "../../scripts/endorsement-check.mjs";

const sel = (name, ...types) => new ABIFunction({ name, type: "function", stateMutability: "view", inputs: types.map((type, i) => ({ name: `a${i}`, type })), outputs: [] }).signatureHash.slice(0, 10);
const word = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
const health = (endorsement, network = "mainnet") => ({ network, endorsement });
const NOW = Date.parse("2026-12-28T09:11:00Z"), ago = (h) => new Date(NOW - h * 3600000).toISOString();

describe("/health carries the endorsement", () => {
  const ask = async (answers) => {
    const node = await fakeNode("ok", { onCall: (_to, data) => answers[data.slice(0, 10)] ?? null });
    const srv = await startServer({ env: { NODE_URL: node.url } });
    try { return (await srv.get("/health")).body.endorsement; }
    finally { await srv.stop(); node.srv.close(); }
  };
  test("the score, what is needed, and whether it is in the rounds", async () => {
    assert.deepEqual(await ask({ [sel("getScore", "bytes32")]: word(97), [sel("endorsementScoreThreshold")]: word(100), [sel("isEligibleNow", "bytes32")]: word(1) }), { score: 97, needed: 100, eligible: true });
  });
  test("unread is null, not zero", async () => { assert.equal(await ask({}), null); });
});

describe("too low?", () => {
  test("below the threshold, or out of the rounds; unread and testnet are not", () => {
    assert.deepEqual(endorsementLow(health({ score: 97, needed: 100, eligible: true })), { score: 97, needed: 100, out: false });
    assert.equal(endorsementLow(health({ score: 100, needed: 100, eligible: true })), null);
    assert.equal(endorsementLow(health({ score: 90, needed: 100, eligible: false })).out, true);
    assert.equal(endorsementLow(health({ score: null, needed: 100, eligible: null })), null);
    assert.equal(endorsementLow(health(null)), null);
    assert.equal(endorsementLow({}), null);
    assert.equal(endorsementLow(health({ score: 0, needed: 100, eligible: false }, "testnet")), null);
  });
});

describe("the daily check mails (= fails) when it should", () => {
  const low = health({ score: 97, needed: 100, eligible: true });
  test("at once, then not for three days, then again", () => {
    const first = judge(low, { now: NOW });
    assert.equal(first.fail, true);
    assert.match(first.lines[0], /^::error::Endorsement is 97 points and 100 are needed: find 3 more/);
    assert.equal(judge(low, { lastAlert: ago(24), now: NOW }).fail, false);
    assert.equal(judge(low, { lastAlert: ago(48), now: NOW }).fail, false);
    assert.equal(judge(low, { lastAlert: ago(71), now: NOW }).fail, true, "a run that starts a bit early still counts as day three");
  });
  test("never when it is fine, unread, or started by hand", () => {
    assert.equal(judge(health({ score: 110, needed: 100, eligible: true }), { now: NOW }).fail, false);
    assert.equal(judge(health(null), { now: NOW }).fail, false);
    assert.match(judge(health(null), { now: NOW }).lines[0], /could not read/);
    const hand = judge(low, { manual: true, now: NOW });
    assert.equal(hand.fail, false);
    assert.match(hand.lines[0], /^::warning::Endorsement is 97/);
  });
  test("out of the rounds says so", () => {
    assert.match(judge(health({ score: 97, needed: 100, eligible: false }), { now: NOW }).lines[0], /NOT in the VeBetterDAO rounds/);
  });
});
