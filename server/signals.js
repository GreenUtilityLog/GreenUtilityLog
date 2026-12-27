// ── Who is signalled, and by which app ───────────────────────────────────────
// VeBetterPassport keeps a number per wallet (signaledCounter) and writes an event
// for each signal: UserSignaled(user, signaler, app, reason). The number says who
// counts as signalled today; the events say by which app, when and why. The admin
// panel shows it for every wallet at once (the owner, 27 December: signals were only
// in one wallet's details, behind a signature, and without the app).
//
// Cheap on the node: the numbers go fifty to a call, and only a wallet that has any
// costs a look at the events. Event signatures from @vechain/vebetterdao-contracts
// 10.0.0 (VeBetterPassport, X2EarnApps).

import { ABIEvent, ABIFunction } from "@vechain/sdk-core";
import { APP_ID, CONTRACTS, NODE_URL } from "./config.js";
import { callView } from "./reward.js";

const event = (name, inputs) => new ABIEvent({ type: "event", name, anonymous: false, inputs });
const USER = { name: "user", type: "address", indexed: true };
const APP = { name: "app", type: "bytes32", indexed: true };
const REASON = { name: "reason", type: "string", indexed: false };
const SIGNALED = event("UserSignaled", [USER, { name: "signaler", type: "address", indexed: true }, APP, REASON]);
const RESET = event("UserSignalsReset", [USER, REASON]);
const RESET_FOR_APP = event("UserSignalsResetForApp", [USER, APP, REASON]);
const COUNTER = new ABIFunction({ name: "signaledCounter", type: "function", stateMutability: "view", inputs: [{ name: "_user", type: "address" }], outputs: [{ name: "", type: "uint256" }] });
const APP_ABI = {
  name: "app", type: "function", stateMutability: "view", inputs: [{ name: "appId", type: "bytes32" }],
  outputs: [{ name: "", type: "tuple", components: [
    { name: "id", type: "bytes32" }, { name: "teamWalletAddress", type: "address" }, { name: "name", type: "string" },
    { name: "metadataURI", type: "string" }, { name: "createdAtTimestamp", type: "uint256" }, { name: "appAvailableForAllocationVoting", type: "bool" },
  ] }],
};

const BATCH = 50, KEEP_MS = 10 * 60 * 1000;

async function post(path, body) {
  const res = await fetch(`${NODE_URL}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json();
}

// Fifty wallets' numbers in one call. → a number per wallet, null where unread.
async function counters(wallets) {
  try {
    const out = await post("/accounts/*", { clauses: wallets.map((w) => ({ to: CONTRACTS.VeBetterPassport, value: "0x0", data: COUNTER.encodeData([w]).toString() })) });
    return wallets.map((_, i) => {
      const r = Array.isArray(out) ? out[i] : null;
      return r && !r.reverted && /^0x[0-9a-f]{64}$/i.test(r.data || "") ? Number(BigInt(r.data)) : null;
    });
  } catch { return wallets.map(() => null); }
}

// An app's own name, from the VeBetterDAO app register. Kept: names hardly change.
const names = new Map();
async function appName(id) {
  if (names.has(id)) return names.get(id);
  let name = null;
  try {
    const out = await callView(CONTRACTS.X2EarnApps, APP_ABI, [id]);
    const rec = Array.isArray(out) ? out[0] : out;
    name = String((Array.isArray(rec) ? rec[2] : rec?.name) || "").trim().slice(0, 60) || null;
  } catch { return null; } // the node didn't answer: ask again next time
  if (name) names.set(id, name);
  return name;
}

// The signals that count today, per app, newest first; null when they can't be read.
async function signalledBy(wallet) {
  let logs;
  try {
    const at = (e) => ({ address: CONTRACTS.VeBetterPassport, topic0: e.signatureHash, topic1: "0x" + wallet.slice(2).padStart(64, "0") });
    logs = await post("/logs/event", { criteriaSet: [at(SIGNALED), at(RESET), at(RESET_FOR_APP)], options: { offset: 0, limit: 200 }, order: "desc" });
    if (!Array.isArray(logs)) return null;
  } catch { return null; }
  const by = new Map(), cleared = new Set();
  for (const log of logs) {
    const topic = String(log?.topics?.[0] || "").toLowerCase();
    // Newest first: whatever comes after a reset was wiped by it.
    if (topic === RESET.signatureHash.toLowerCase()) break;
    if (topic === RESET_FOR_APP.signatureHash.toLowerCase()) { cleared.add(String(log.topics[2]).toLowerCase()); continue; }
    if (topic !== SIGNALED.signatureHash.toLowerCase()) continue;
    const app = String(log.topics[3] || "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(app) || cleared.has(app)) continue;
    const seen = by.get(app);
    if (seen) { seen.n++; continue; }
    let reason = "";
    try { reason = String(SIGNALED.decodeEventLog({ topics: log.topics, data: log.data }).args?.reason ?? "").trim().slice(0, 200); } catch { /* shown without */ }
    by.set(app, { app, n: 1, at: (Number(log.meta?.blockTimestamp) || 0) * 1000 || null, reason, txid: log.meta?.txID || null });
  }
  const list = [...by.values()];
  await Promise.all(list.map(async (s) => { s.own = s.app === String(APP_ID).toLowerCase(); s.name = await appName(s.app); }));
  return list;
}

const cache = new Map();
// → { signals: { wallet: { n, by } } (only the signalled ones), checked, unread }
export async function walletSignals(addresses, { fresh = false } = {}) {
  const wallets = [...new Set((addresses || []).map((a) => String(a || "").toLowerCase()).filter((a) => /^0x[0-9a-f]{40}$/.test(a)))];
  const signals = {};
  let checked = 0, unread = 0;
  const now = Date.now(), ask = [];
  for (const w of wallets) { const c = cache.get(w); if (fresh || !c || now - c.at > KEEP_MS) ask.push(w); }
  for (let i = 0; i < ask.length; i += BATCH) {
    const part = ask.slice(i, i + BATCH), n = await counters(part);
    for (let j = 0; j < part.length; j += 5) {
      await Promise.all(part.slice(j, j + 5).map(async (w, k) => {
        const count = n[j + k];
        if (count == null) { cache.delete(w); return; }
        const by = count > 0 ? await signalledBy(w) : [];
        cache.set(w, { at: by === null || by.some((s) => !s.name) ? 0 : now, n: count, by });
      }));
    }
  }
  for (const w of wallets) {
    const c = cache.get(w);
    if (!c) { unread++; continue; }
    checked++;
    if (c.n > 0) signals[w] = { n: c.n, by: c.by };
  }
  if (cache.size > 5000) for (const k of [...cache.keys()].slice(0, cache.size - 5000)) cache.delete(k);
  return { signals, checked, unread };
}
