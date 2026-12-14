// The app's vote reminder (14 December): /wallet/seen says which round is open and
// whether this wallet voted in it, read from XAllocationVoting.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { ABIFunction } from "@vechain/sdk-core";
import { startServer, fakeNode } from "./helpers.mjs";

const VOTING = "0x8800592c463f0b21ae08732559ee8e146db1d7b2"; // testnet (config.js)
const sel = (name, inputs) => new ABIFunction({ name, type: "function", stateMutability: "view", inputs: inputs.map((t, i) => ({ name: `a${i}`, type: t })), outputs: [] }).signatureHash.slice(0, 10);
const S = { currentRoundId: sel("currentRoundId", []), roundSnapshot: sel("roundSnapshot", ["uint256"]), hasVoted: sel("hasVoted", ["uint256", "address"]) };
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const hex = (n) => "0x" + word(n);
const addr = (b) => "0x" + b.repeat(20);
const VOTED = addr("c1"), NOT_YET = addr("c2"), UNREAD = addr("c3");
const ROUND = 50n;

function onCall(to, data) {
  const s = data.slice(0, 10);
  const a = (data.slice(10).match(/.{64}/g) || []).map((w) => BigInt("0x" + w));
  if (to !== VOTING) return null;
  if (s === S.currentRoundId) return hex(ROUND);
  if (s === S.roundSnapshot) return hex(1000);
  if (s === S.hasVoted) {
    const who = "0x" + a[1].toString(16).padStart(40, "0");
    if (who === UNREAD) return null;
    if (a[0] !== ROUND) return hex(1); // everyone voted last round
    return hex(who === VOTED ? 1 : 0);
  }
  return null;
}

describe("vote status for the reminder", () => {
  let srv, node, n = 0;
  const seen = (address) => fetch(srv.base + "/wallet/seen", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": `10.9.0.${++n}` }, body: JSON.stringify({ address }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  before(async () => {
    node = await fakeNode("ok", { onCall });
    srv = await startServer({ state: { settings: { access: "everyone" } }, env: { NODE_URL: node.url } });
  });
  after(async () => { await srv.stop(); node.srv.close(); });

  test("voted in the round that is open now", async () => {
    const r = await seen(VOTED);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.vote, { round: "50", voted: true });
  });
  test("not yet: the app reminds", async () => {
    assert.deepEqual((await seen(NOT_YET)).body.vote, { round: "50", voted: false });
  });
  test("couldn't be read: nothing to say", async () => {
    assert.equal((await seen(UNREAD)).body.vote, null);
  });
});
