// Too few endorsement points on VeBetterDAO? (server/endorsement.js reads them into
// /health.) One rule for the admin panel and the daily check that mails.
// → { score, needed, out } while too low, else null. Unread is not low.
export function endorsementLow(health) {
  const e = health?.endorsement;
  if (health?.network !== "mainnet" || !e) return null; // testnet has no rounds that matter
  const out = e.eligible === false;
  const under = Number.isFinite(e.score) && Number.isFinite(e.needed) && e.score < e.needed;
  return under || out ? { score: e.score ?? null, needed: e.needed ?? null, out } : null;
}
