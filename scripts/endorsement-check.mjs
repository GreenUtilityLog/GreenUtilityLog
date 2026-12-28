// Is Green Utility Log still endorsed on VeBetterDAO? Run once a day by
// .github/workflows/endorsement.yml. A failed run is what mails the owner, so it fails
// only when the score is too low, and then at most once every three days: enough
// reminders in the two weeks' grace, no mail every day.
import { readFileSync } from "node:fs";
import { endorsementLow } from "../src/lib/endorsement.js";

// A bit under three days: the daily run doesn't start at the same minute every day.
export const REMIND_MS = 3 * 86400000 - 6 * 3600000;

// → { lines, fail }. lastAlert: when a scheduled run last failed (ISO), or "".
export function judge(health, { lastAlert = "", manual = false, now = Date.now() } = {}) {
  const e = health?.endorsement;
  if (!e || (e.score == null && e.eligible == null)) return { fail: false, lines: ["::warning::could not read the endorsement score"] };
  const low = endorsementLow(health);
  if (!low) return { fail: false, lines: [`::notice title=ENDORSEMENT::${e.score} of ${e.needed} points`] };
  const text = low.out
    ? `Green Utility Log is NOT in the VeBetterDAO rounds any more (endorsement ${low.score} of ${low.needed} points): no new B3TR comes in until it is endorsed again`
    : `Endorsement is ${low.score} points and ${low.needed} are needed: find ${low.needed - low.score} more within the two weeks' grace, or the weekly B3TR stops`;
  const last = Date.parse(lastAlert) || 0;
  const fail = !manual && now - last >= REMIND_MS;
  return { fail, lines: [`::${fail ? "error" : "warning"}::${text}`] };
}

if (process.argv[1]?.endsWith("endorsement-check.mjs")) {
  const r = judge(JSON.parse(readFileSync(process.argv[2], "utf8")), { lastAlert: process.env.LAST_ALERT, manual: process.env.MANUAL === "true" });
  for (const l of r.lines) console.log(l);
  process.exit(r.fail ? 1 : 0);
}
