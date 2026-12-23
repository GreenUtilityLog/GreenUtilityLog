// The wallet's signature has a deadline (src/lib/sign.js). Without one a signing
// request that never reached VeWorld left the submit button spinning for good
// (a user in Japan, 23 December).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SIGN_MS, SignTimeout, signWithin } from "../../src/lib/sign.js";

test("a wallet that never answers: refused after the deadline, as a SignTimeout", async () => {
  const never = new Promise(() => {});
  const t0 = Date.now();
  await assert.rejects(signWithin(never, 50), (e) => e instanceof SignTimeout);
  assert.ok(Date.now() - t0 >= 45, "not before the deadline");
});

test("a wallet that signs in time: its answer comes through", async () => {
  const cert = { signature: "0xabc", annex: {} };
  assert.deepEqual(await signWithin(Promise.resolve(cert), 50), cert);
});

test("a wallet that refuses: its own error, not a timeout", async () => {
  await assert.rejects(signWithin(Promise.reject(new Error("user rejected")), 50), (e) => !(e instanceof SignTimeout) && /user rejected/.test(e.message));
});

test("two minutes by default: long enough to read and sign", () => {
  assert.equal(SIGN_MS, 120000);
});
