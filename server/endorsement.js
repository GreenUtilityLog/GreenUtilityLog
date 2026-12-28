// ── Endorsement on VeBetterDAO ───────────────────────────────────────────────
// Holders of a VeChain node back an app with points. Below the threshold an app gets
// two weeks' grace and is then left out of the weekly rounds, so no more B3TR comes in.
// On 28 December the score turned out to be 97 of 100, seen by the owner by chance:
// /health carries it now, for the admin panel, the watchdog's snapshot and the daily
// check that mails (.github/workflows/endorsement.yml).

import { APP_ID, CONTRACTS } from "./config.js";
import { callView } from "./reward.js";

const view = (name, inputs, type) => ({ name, type: "function", stateMutability: "view", inputs, outputs: [{ name: "", type }] });
const ID = [{ name: "appId", type: "bytes32" }];
const SCORE = view("getScore", ID, "uint256");
const NEEDED = view("endorsementScoreThreshold", [], "uint256");
const ELIGIBLE = view("isEligibleNow", ID, "bool");

const read = async (abi, args) => {
  try {
    const out = await callView(CONTRACTS.X2EarnApps, abi, args);
    return Array.isArray(out) ? out[0] : out && typeof out === "object" ? Object.values(out)[0] : out;
  } catch { return null; }
};
const num = (v) => { try { return v == null ? null : Number(BigInt(v)); } catch { return null; } };

const KEEP_MS = 10 * 60 * 1000;
let kept = { at: 0, value: null }, asking = null;
// → { score, needed, eligible }, each null when unread; null when nothing could be read.
// eligible: takes part in the rounds now (true during the two weeks' grace).
export function endorsement() {
  if (kept.value && Date.now() - kept.at < KEEP_MS) return Promise.resolve(kept.value);
  asking ||= Promise.all([read(SCORE, [APP_ID]), read(NEEDED, []), read(ELIGIBLE, [APP_ID])])
    .then(([score, needed, eligible]) => {
      const v = { score: num(score), needed: num(needed), eligible: typeof eligible === "boolean" ? eligible : null };
      if (v.score == null && v.needed == null) return null;
      if (v.score != null && v.needed != null && v.eligible != null) kept = { at: Date.now(), value: v };
      return v;
    })
    .finally(() => { asking = null; });
  return asking;
}
