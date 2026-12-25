// The "just paid to a household" line on Home (src/lib/format.js): when it shows,
// when it says "just", and how long ago it says it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtAgo, payoutLine } from "../../src/lib/format.js";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const paid = (ago, b3tr = 0.61) => ({ b3tr, at: NOW - ago });

test("just paid: within the hour, with the amount and the minutes", () => {
  assert.deepEqual(payoutLine(paid(MIN), NOW), { fresh: true, amount: "0.61", ago: "1 min. ago" });
  assert.equal(payoutLine(paid(HOUR - 1), NOW).fresh, true);
  assert.equal(payoutLine(paid(HOUR - 1), NOW).ago, "59 min. ago");
});

test("an hour or more ago is the latest payout, not a just-paid one", () => {
  assert.deepEqual(payoutLine(paid(HOUR), NOW), { fresh: false, amount: "0.61", ago: "1 hr. ago" });
  assert.equal(payoutLine(paid(DAY - 1), NOW).ago, "23 hr. ago");
  assert.equal(payoutLine(paid(DAY), NOW).ago, "yesterday");
});

test("two days old, nothing paid yet, or no usable event: no line", () => {
  assert.ok(payoutLine(paid(2 * DAY - 1), NOW));
  assert.equal(payoutLine(paid(2 * DAY), NOW), null);
  assert.equal(payoutLine(null, NOW), null);
  assert.equal(payoutLine(paid(MIN, 0), NOW), null);
  assert.equal(payoutLine({ b3tr: 1, at: 0 }, NOW), null);
});

test("a phone whose clock runs behind the chain says now, not in the future", () => {
  assert.equal(payoutLine(paid(-5 * MIN), NOW).ago, "now");
  assert.equal(payoutLine(paid(-5 * MIN), NOW).fresh, true);
  assert.equal(fmtAgo(NOW - 59999, NOW), "now");
});
