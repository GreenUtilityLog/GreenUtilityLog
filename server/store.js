// ── Durable state (cooldowns, used photo hashes, meter ownership, baselines) ──
// Anti-farming state that MUST survive restarts. Pluggable backend:
//   • Set UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN → state is stored in
//     Upstash Redis (free, REST over fetch). Survives every deploy/restart and is
//     the right choice on hosts with ephemeral disk (e.g. Render free plan).
//   • Otherwise → a local JSON file (STATE_FILE, default ./state.json). Fine for
//     local dev, but on an ephemeral-disk host it is wiped on every redeploy.
// The whole state is a single JSON blob (one key) — mirrors the file approach, so
// reads stay synchronous from an in-memory cache and writes are debounced. This is
// a single-instance design; for horizontal scale move to per-key atomic ops.
//
// Two processes do overlap during every deploy, though, so a Redis write is not
// "replace the blob with my copy" (the older process would put back yesterday's
// baseline for a meter the newer one had just paid). Each process records which
// entries IT changed, and a write reads the stored blob, applies only those, and
// stores the result — atomically, compare-and-set on a version key. It then takes
// over everything else from the stored blob, and a pull every 30 s keeps it current
// between writes. See mergedWrite().

import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { createHash } from "node:crypto";

const FILE  = process.env.STATE_FILE || "./state.json";
const R_URL = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/$/, "");
const R_TOK = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
const USE_REDIS = !!(R_URL && R_TOK);
const REDIS_KEY = process.env.STATE_KEY || "greenutilitylog:state";

// `passes` is the access-pass registry (address → pass); `passesInit` records that the
// one-time grandfathering has run, so turning REQUIRE_PASS on can't silently cut off
// every existing tester — and can't re-grant a pass an admin has since revoked.
const EMPTY = { cooldowns: {}, hashes: {}, meterOwners: {}, readings: {}, ecoClaims: {}, meterLinks: {}, linkReadings: {}, bans: {}, photos: {}, usedCerts: {}, seen: {}, passes: {}, passesInit: 0, passSeq: 0, flags: {}, readingAts: {}, basisFixed: {}, rebased: {}, autoPaid: {}, payLog: [], prints: [], payDays: {}, meterRegs: {}, settings: {}, powerfox: {}, tibber: {}, mojelektro: {}, photoOwed: {}, readDevices: {}, devices: {}, photoAts: {}, walletChecks: {}, knownFunders: {}, payouts: {}, progress: {}, adminSessions: {}, usageHist: {}, meterMarks: {} };
// A fresh copy each time. Spreading EMPTY copies only its top level: every
// "empty" state then shared EMPTY's own maps, so writing to one wrote to all of
// them — and to the next "empty" state read from Redis.
const fresh = (over = {}) => ({ ...JSON.parse(JSON.stringify(EMPTY)), ...over });

// Cap the "seen wallets" roster so an open endpoint can't grow state without bound.
// When exceeded we drop the least-recently-seen entries.
const SEEN_MAX = 2000;

// A wallet's invite code (the owner, 4 December: "bring a neighbour"): ten hex
// characters derived from the address, so an invite link doesn't carry the address
// itself, and the server can find the wallet back without storing a code per wallet.
export function refCodeOf(addr) {
  const a = String(addr || "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) return null;
  return createHash("sha256").update(`gul-ref:${a}`).digest("hex").slice(0, 10);
}
// The progress per wallet (noteReading) is bounded the same way: the wallets
// quiet the longest go first.
function boundProgress() {
  const keys = Object.keys(state.progress);
  if (keys.length <= SEEN_MAX) return;
  const when = (k) => Math.max(state.progress[k]?.last || 0, state.progress[k]?.refusal?.at || 0);
  keys.sort((x, y) => when(x) - when(y));
  for (const k of keys.slice(0, keys.length - SEEN_MAX)) delete state.progress[k];
}
// Certificates remembered as spent (about 80 bytes each), for half an hour.
const USED_CERTS_MAX = Number(process.env.USED_CERTS_MAX || 8000);

// Same reasoning for the flagged-submission log: one entry per flagged payout,
// forever, would grow state without bound.
const FLAG_MAX = 2000;
// Device keys (see device.js): bounded like the seen-roster, least recently used
// first out, and a key never lists more wallets than DEVICE_KEY_WALLETS.
const DEVICE_MAX = 5000;
const DEVICE_KEY_WALLETS = 16;

// Every Upstash call has a deadline. Without one a stalled answer held the save
// queue for minutes (fetch waits ~300 s for headers) while payouts kept going out
// on-chain and nothing about them was stored.
const REDIS_TIMEOUT_MS = Number(process.env.REDIS_TIMEOUT_MS || 8000);
async function redisCmd(cmd) {
  const res = await fetch(R_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${R_TOK}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });
  if (!res.ok) {
    // The reason matters (writeOnce tells "no scripting" from "too large" by it).
    const why = await res.text().catch(() => "");
    throw new Error(`upstash ${res.status}${why ? `: ${why.slice(0, 200)}` : ""}`);
  }
  const j = await res.json();
  return j.result;
}

// True when the durable (Redis) state could not be read at boot. While set, the
// store is NOT ready: payouts must be refused and we must NEVER write, or the first
// SET would overwrite the real (unread) key and wipe all cooldowns/hashes/baselines.
let loadError = false;

// ── Parts: the fields that grow with use each have their own key ─────────────
// The state used to be ONE value, read and written in full on every save. Photo
// hashes, photo prints, flags, the seen-roster and device keys grow with every
// payout, and past the storage's per-request limit (about 1 MB on Upstash's free
// plan) every save fails and all payouts stop — reachable by normal growth, and by
// anyone filling the open roster. So with Redis each of those fields lives under a
// key of its own, `${STATE_KEY}:part:<field>` holding `{ <field>: value }`, with
// its own version for compare-and-set; the rest (cooldowns, baselines, owners, …)
// stays in STATE_KEY. A save writes only the parts it changed. The file backend
// keeps one file: there is no request limit there.
//
// Moving over: a field still in the old single value is read from there until its
// part has been written once (the first save that touches it), and only then is it
// dropped from STATE_KEY. During a deploy an older process may still write such a
// field into STATE_KEY; those entries are taken over into the part (takeStrays).
const PART_FIELDS = ["hashes", "prints", "photos", "flags", "seen", "devices", "walletChecks", "usedCerts", "payLog", "progress"];
const CORE = "core";
const isPart = (f) => PART_FIELDS.includes(f);
const keyOf = (part) => (part === CORE ? REDIS_KEY : `${REDIS_KEY}:part:${part}`);
const verKeyOf = (part) => `${keyOf(part)}:version`;
// Parts whose own key exists: only those are dropped from STATE_KEY.
const partStored = new Set();
// Bytes of each stored value as last read or written: the largest is what has to
// stay under the storage's request limit (/health stateBytes).
const blobBytes = new Map();
// The version of each part this process last wrote or took over (see newer()).
const lastVer = new Map();
const emptyOf = (f) => JSON.parse(JSON.stringify(EMPTY[f] ?? {}));

// Add what `src` holds for field f and `dst` lacks (map entries, list items).
// Returns the keys added ("*" for a list), or null when nothing was.
function unionInto(dst, f, src) {
  if (Array.isArray(src)) {
    const cur = Array.isArray(dst[f]) ? dst[f] : [];
    const ids = new Set(cur.map((e) => JSON.stringify(e)));
    const add = src.filter((e) => !ids.has(JSON.stringify(e)));
    if (!add.length) return null;
    dst[f] = [...cur, ...add].sort((a, b) => (a?.t || 0) - (b?.t || 0));
    return "*";
  }
  if (!isMap(src)) return null;
  if (!isMap(dst[f])) dst[f] = {};
  const keys = Object.keys(src).filter((k) => !Object.prototype.hasOwnProperty.call(dst[f], k));
  for (const k of keys) dst[f][k] = src[k];
  return keys.length ? new Set(keys) : null;
}
const hasContent = (v) => (Array.isArray(v) ? v.length > 0 : isMap(v) && Object.keys(v).length > 0);

// Fields to write to their own part at the next save (still only in STATE_KEY).
let toMigrate = [];

async function loadState() {
  if (USE_REDIS) {
    try {
      const parts = [CORE, ...PART_FIELDS];
      const got = await redisCmd(["MGET", ...parts.map(keyOf), ...parts.map(verKeyOf)]);
      const blobs = got.slice(0, parts.length), vers = got.slice(parts.length);
      loadError = false;
      partStored.clear(); toMigrate = [];
      const core = blobs[0] ? JSON.parse(blobs[0]) : {};
      const out = fresh(core);
      parts.forEach((part, i) => {
        blobBytes.set(part, blobs[i] ? Buffer.byteLength(blobs[i]) : 0);
        lastVer.set(part, vers[i] == null ? "0" : String(vers[i]));
      });
      PART_FIELDS.forEach((f, i) => {
        const b = blobs[i + 1];
        if (b) {
          const own = JSON.parse(b)?.[f] ?? emptyOf(f);
          // Anything an older process left in STATE_KEY is added, not lost.
          const tmp = { [f]: own };
          if (hasContent(core[f]) && unionInto(tmp, f, core[f])) toMigrate.push(f);
          out[f] = tmp[f];
          partStored.add(f);
        } else if (hasContent(core[f])) {
          toMigrate.push(f);   // still only in STATE_KEY: moved at the first save
        }
      });
      if (!blobs.some(Boolean)) console.log("[store] Redis backend ready (empty — fresh state).");
      return out;
    } catch (e) {
      // Fail CLOSED: mark not-ready. Do not disable anti-farming with an empty slate,
      // and do not let a later write clobber the unread key.
      loadError = true;
      console.error("[store] Redis load FAILED — store NOT ready; payouts refused and no writes until it loads:", e?.message || e);
      return fresh();
    }
  }
  try {
    return fresh(JSON.parse(readFileSync(FILE, "utf8")));
  } catch {
    return fresh();
  }
}

// ── Knowing what THIS process changed ────────────────────────────────────────
// Every top-level map is wrapped so that `state.x[k] = v` and `delete state.x[k]`
// note (x, k); assigning a whole field (`state.payLog = …`) notes the field. At
// write time the CURRENT local value of each noted entry is what gets applied, so
// an in-place change after the noted assignment (push onto a list just assigned)
// travels with it.
const dirty = new Map();          // field -> Set of keys, or "*" for the whole field
const PROCESS_ID = Math.random().toString(36).slice(2, 10);
const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);
// A wallet's last refusal, while it is still the last word: a reading recorded
// after it (it tried again and got through) makes it history. The owner, 21
// December: a wallet refused for a mistyped reading, then paid for the right one,
// still showed "Laatst geweigerd". New readings clear it (noteReading); this also
// hides the ones stored before that.
// Drops it, and keeps the count: an entry from before `refusals` was kept (#293)
// counts its one refusal.
const withoutRefusal = (p) => {
  const { refusal, ...kept } = p;
  return refusal && !(Number(kept.refusals) > 0) ? { ...kept, refusals: 1 } : kept;
};
const openRefusal = (p) => (isMap(p) && p.refusal && (Number(p.refusal.at) || 0) > (Number(p.last) || 0) ? p.refusal : null);
// A meter number as the photo check reads it: letters and digits only, one case.
const canonicalMeter = (m) => String(m ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const note = (field, key) => {
  if (dirty.get(field) === "*") return;
  if (key === "*") { dirty.set(field, "*"); return; }
  if (!dirty.has(field)) dirty.set(field, new Set());
  dirty.get(field).add(key);
};
const rawOf = new WeakMap();      // proxy -> the plain object underneath
function mapProxy(field, obj) {
  const p = new Proxy(obj, {
    set(t, k, v) { t[k] = v; note(field, k); return true; },
    deleteProperty(t, k) { delete t[k]; note(field, k); return true; },
  });
  rawOf.set(p, obj);
  return p;
}
function track(raw) {
  for (const f of Object.keys(raw)) if (isMap(raw[f])) raw[f] = mapProxy(f, raw[f]);
  const p = new Proxy(raw, {
    set(t, f, v) { t[f] = isMap(v) ? mapProxy(f, v) : v; note(f, "*"); return true; },
  });
  rawOf.set(p, raw);
  return p;
}

// Load once at boot (top-level await — importers wait for this to resolve).
let state = track(await loadState());
for (const f of toMigrate) note(f, "*");
console.log(`[store] backend: ${USE_REDIS ? "Upstash Redis (durable)" : `file ${FILE} (ephemeral on free hosts)`}`);

// If the durable store couldn't be read at boot, keep retrying so the service
// self-heals when Redis returns — without ever overwriting the unread key meanwhile.
if (USE_REDIS && loadError) {
  // One attempt at a time: a slow attempt overlapping the next could land late and
  // replace the newer state with an older copy.
  let busy = false;
  const retry = setInterval(async () => {
    if (busy || !loadError) return;
    busy = true;
    try {
      const fresh = await loadState();
      if (!loadError) { state = track(fresh); dirty.clear(); for (const f of toMigrate) note(f, "*"); clearInterval(retry); console.log("[store] Redis recovered — state loaded, payouts enabled."); }
    } finally { busy = false; }
  }, 10000);
}

// ── Once-only guards shared by every server process ──────────────────────────
// The state is one JSON blob per process, loaded at boot. During a deploy Render
// runs the old and the new process side by side for a while, each with its own
// copy: one pays a reading, the other never hears of it, and pays it again — which
// happened. So the checks that stop a double payout are ALSO taken as atomic keys
// in Redis (SET NX), which both processes see at once. Without Redis there is one
// process, and a Map does the same job.
const localOnce = new Map();
let onceSeq = 0;
async function takeOnce(key, ttlMs) {
  const ms = Math.max(1000, Math.floor(ttlMs));
  if (USE_REDIS) {
    // Each take writes its own value. When the answer is lost (a timeout, a 5xx after
    // Redis ran the SET), the key may be ours although we were told nothing; it used
    // to stay taken for the whole TTL — a wallet refused "already paid recently" for
    // 20 hours with nothing paid. Now it is read back, and removed if it is ours.
    const mine = `${PROCESS_ID}:${Date.now()}:${++onceSeq}`;
    const k = `${REDIS_KEY}:once:${key}`;
    try { return (await redisCmd(["SET", k, mine, "NX", "PX", String(ms)])) === "OK"; }
    catch (e) {
      console.error("[store] once-guard unavailable:", e?.message || e);
      try { if ((await redisCmd(["GET", k])) === mine) await redisCmd(["DEL", k]); }
      catch { /* the attempt TTL (index.js guardPayout) bounds it */ }
      return null; // unknown: caller refuses
    }
  }
  const now = Date.now();
  const until = localOnce.get(key);
  if (until && until > now) return false;
  localOnce.set(key, now + ms);
  if (localOnce.size > 20000) for (const [k, t] of localOnce) if (t <= now) localOnce.delete(k);
  return true;
}
// Lengthen a guard that was taken for a short attempt, once what it guards is done.
async function extendOnce(key, ttlMs) {
  const ms = Math.max(1000, Math.floor(ttlMs));
  if (USE_REDIS) {
    try { await redisCmd(["PEXPIRE", `${REDIS_KEY}:once:${key}`, String(ms)]); return true; }
    catch (e) { console.error(`[store] could not extend guard "${key}":`, e?.message || e); return false; }
  }
  if (localOnce.has(key)) localOnce.set(key, Date.now() + ms);
  return true;
}
// A release that fails leaves an honest user blocked (20 h cooldown, 60 days on a
// reading) after being told nothing was used up — so it is tried twice, and a key
// that still could not be released is logged for an admin to clear.
async function releaseOnce(key) {
  if (USE_REDIS) {
    for (let i = 0; i < 2; i++) {
      try { await redisCmd(["DEL", `${REDIS_KEY}:once:${key}`]); return; }
      catch (e) { if (i) console.error(`[store] could not release guard "${key}":`, e?.message || e); }
    }
    return;
  }
  localOnce.delete(key);
}

let saveError = false;
// Size of the last state written. The whole state is one value, read and written
// in full on every save: past the storage's request limit or its time limit every
// save fails and payouts pause. Shown in /health so the daily check sees it grow.
let lastBlobBytes = 0;
let saveRetry = null;
let hashAdds = 0;

// ── Merging with what another process stored ─────────────────────────────────
// Set only if the version is still the one read; bumps it. One round trip, atomic.
const CAS_SCRIPT = "if (redis.call('GET', KEYS[2]) or '0') == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2]); return redis.call('INCR', KEYS[2]) else return 0 end";
let casSupported = true;
// lastVer (per part, above) is the version this process last wrote or took over.
// A pull that comes back with an older one (it was sent before our own write
// landed) is ignored, or it would put back the values we just replaced, in memory,
// until the next pull.
const APPEND_LOGS = new Set(["payLog", "prints"]);   // merged as a union, not replaced
const COUNTERS = new Set(["passSeq", "passesInit"]); // merged as the larger

function applyMine(remote, changes) {
  for (const [field, keys] of changes) {
    const mine = state[field];
    if (APPEND_LOGS.has(field)) {
      const seen = new Set(), all = [];
      for (const e of [...(Array.isArray(remote[field]) ? remote[field] : []), ...(Array.isArray(mine) ? mine : [])]) {
        const id = JSON.stringify(e);
        if (!seen.has(id)) { seen.add(id); all.push(e); }
      }
      const maxAge = (field === "payLog" ? 14 : 60) * 86400000, now = Date.now();
      remote[field] = all.filter((e) => now - (e.t || 0) < maxAge).sort((a, b) => (a.t || 0) - (b.t || 0)).slice(field === "payLog" ? -5000 : -8000);
    } else if (COUNTERS.has(field)) {
      remote[field] = Math.max(Number(remote[field]) || 0, Number(mine) || 0);
    } else if (keys === "*" || !isMap(mine)) {
      remote[field] = isMap(mine) ? { ...mine } : mine;
    } else {
      if (!isMap(remote[field])) remote[field] = {};
      for (const k of keys) {
        if (Object.prototype.hasOwnProperty.call(mine, k)) remote[field][k] = mine[k];
        else delete remote[field][k];
      }
    }
  }
}
// Take over what's stored, except entries changed here since (they win at the next
// write). Written to the plain objects underneath, so nothing is noted as changed.
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// Changes on their way to Redis right now. They are no longer "dirty", but until
// the write lands they are this process's newest values: adopt() must not undo
// them. (It did: a pull or a second write landing in that window put the stored,
// older value back, and the retry then wrote that.)
let inflight = null; // Map field -> Set | "*"
function protectedKeys(f) {
  const d = dirty.get(f), w = inflight?.get(f);
  if (d === "*" || w === "*") return "*";
  if (!d && !w) return null;
  return new Set([...(d || []), ...(w || [])]);
}
function adopt(remote) {
  const root = rawOf.get(state);
  for (const f of Object.keys(remote)) {
    const d = protectedKeys(f);
    if (d === "*") continue;
    const cur = root[f];
    if (!isMap(remote[f]) || !isMap(cur)) {        // lists, counters, a field new here
      if (!d) root[f] = isMap(remote[f]) ? mapProxy(f, remote[f]) : remote[f];
      continue;
    }
    const raw = rawOf.get(cur) || cur;
    for (const k of Object.keys(remote[f])) if (!d || !d.has(k)) raw[k] = remote[f][k];
    for (const k of Object.keys(raw)) if (!has(remote[f], k) && (!d || !d.has(k))) delete raw[k];
  }
}

// Read one part: { remote, ver }. For the core part, `strays` holds what an older
// process wrote into STATE_KEY for fields that have their own part now; `remote`
// never carries those fields (adopt() would otherwise replace the part's data).
async function readPart(part) {
  const [blob, ver] = await redisCmd(["MGET", keyOf(part), verKeyOf(part)]);
  blobBytes.set(part, blob ? Buffer.byteLength(blob) : 0);
  const v = ver == null ? "0" : String(ver);
  if (part !== CORE) {
    const parsed = blob ? JSON.parse(blob) : {};
    return { remote: { [part]: parsed?.[part] ?? emptyOf(part) }, ver: v };
  }
  const parsed = blob ? JSON.parse(blob) : {};
  const strays = {};
  for (const f of PART_FIELDS) if (hasContent(parsed[f])) strays[f] = parsed[f];
  const remote = fresh(parsed);
  for (const f of PART_FIELDS) delete remote[f];
  return { remote, ver: v, strays };
}
const newer = (part, ver) => !lastVer.has(part) || Number(ver) >= Number(lastVer.get(part));

// Take over entries an older process left in STATE_KEY for a field that has its
// own part: added to memory (never replacing what is here) and returned as changes,
// so they are written to the part.
function takeStrays(strays) {
  const out = [];
  const root = rawOf.get(state);
  for (const [f, v] of Object.entries(strays || {})) {
    const d = protectedKeys(f);
    if (d === "*") continue;
    const cur = root[f];
    const plain = { [f]: Array.isArray(cur) ? cur : (rawOf.get(cur) || cur || {}) };
    let src = v;
    if (isMap(v) && d) src = Object.fromEntries(Object.entries(v).filter(([k]) => !d.has(k)));
    const added = unionInto(plain, f, src);
    if (!added) continue;
    if (Array.isArray(plain[f])) root[f] = plain[f];   // lists are replaced whole
    else if (!isMap(cur)) root[f] = mapProxy(f, plain[f]);
    out.push([f, added]);
  }
  return out;
}
function addChange(changes, f, keys) {
  const cur = changes.get(f);
  if (keys === "*" || cur === "*") changes.set(f, "*");
  else changes.set(f, new Set([...(cur || []), ...keys]));
  if (inflight) inflight.set(f, changes.get(f));
}

// Compare-and-set one value: true written, false someone else wrote in between.
async function casSet(part, ver, blob) {
  if (casSupported) {
    let r;
    try { r = await redisCmd(["EVAL", CAS_SCRIPT, "2", keyOf(part), verKeyOf(part), ver, blob]); }
    catch (e) {
      // Only a Redis without scripting falls back. A refused write for another
      // reason (too large, over quota) is a failed save, not a reason to drop
      // compare-and-set for the rest of this process's life.
      if (!/upstash 4\d\d/.test(String(e?.message)) || !/unknown command|script|eval|not allowed|disabled|NOPERM/i.test(String(e?.message))) throw e;
      casSupported = false; // no scripting on this Redis: a plain merged SET still
      console.warn("[store] EVAL not available — merged writes without compare-and-set");
    }
    if (casSupported) {
      if (!r) return false;
      lastVer.set(part, String(r));
      blobBytes.set(part, Buffer.byteLength(blob));
      return true;
    }
  }
  await redisCmd(["SET", keyOf(part), blob]);
  lastVer.delete(part);
  blobBytes.set(part, Buffer.byteLength(blob));
  return true;
}

// Write one field's part: read it, apply this process's changes, compare-and-set.
async function writePart(f, keys) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { remote, ver } = await readPart(f);
    applyMine(remote, [[f, keys]]);
    if (await casSet(f, ver, JSON.stringify(remote))) { partStored.add(f); adopt(remote); return; }
  }
  throw new Error(`state part "${f}" kept changing under us — will retry`);
}

async function mergedWrite() {
  // What changed here up to now; anything changed during the round trips stays
  // noted for the next write.
  const changes = new Map([...dirty.entries()].map(([f, k]) => [f, k === "*" ? "*" : new Set(k)]));
  dirty.clear();
  inflight = new Map(changes);
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      // The core first, read only: what an older process put in it for a part's
      // field is taken over before the parts are written.
      const core = await readPart(CORE);
      for (const [f, k] of takeStrays(core.strays)) addChange(changes, f, k);
      for (const [f, k] of changes) if (isPart(f)) await writePart(f, k);
      // The core: its own changes, without the fields whose part is stored. It is
      // written when it changed, or when it still carries such a field.
      const coreChanges = [...changes].filter(([f]) => !isPart(f));
      const stale = Object.keys(core.strays).some((f) => partStored.has(f));
      if (!coreChanges.length && !stale) { adopt(core.remote); if (newer(CORE, core.ver)) lastVer.set(CORE, core.ver); return; }
      const out = { ...core.remote };
      for (const [f, v] of Object.entries(core.strays)) if (!partStored.has(f)) out[f] = v;   // not moved yet: kept
      applyMine(out, coreChanges);
      if (await casSet(CORE, core.ver, JSON.stringify(out))) {
        const view = { ...out };
        for (const f of PART_FIELDS) delete view[f];
        adopt(view);
        return;
      }
    }
    throw new Error("state kept changing under us — will retry");
  } catch (e) {
    // Not written: note the changes again so the retry carries them.
    for (const [f, k] of changes) { if (k === "*") note(f, "*"); else for (const x of k) note(f, x); }
    throw e;
  } finally {
    inflight = null;
  }
}

// Pick up other processes' writes between our own (a deploy's overlap, mostly).
if (USE_REDIS) {
  const parts = [CORE, ...PART_FIELDS];
  const pull = setInterval(async () => {
    if (loadError || writing) return; // a write is about to adopt the newest anyway
    try {
      // The versions first: a value only when someone else wrote it.
      const vers = await redisCmd(["MGET", ...parts.map(verKeyOf)]);
      let strayFound = false;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (lastVer.has(part) && String(vers[i] ?? "0") === lastVer.get(part)) continue;
        const got = await readPart(part);
        if (writing || !newer(part, got.ver)) continue;
        if (part === CORE) for (const [f, k] of takeStrays(got.strays)) { strayFound = true; if (k === "*") note(f, "*"); else for (const x of k) note(f, x); }
        adopt(got.remote); lastVer.set(part, got.ver);
      }
      if (strayFound) persist();
    } catch { /* next time */ }
  }, 30000);
  pull.unref?.();
}

// Writes run one at a time: two overlapping merged writes (a payout's flush and
// the debounce timer, say) each read, merged and stored, and the second could
// take the first's in-flight changes for "someone else's" values.
let writing = false;
let writeQueue = Promise.resolve();
let writingSince = 0;
function writeNow() {
  const run = writeQueue.then(() => { writing = true; writingSince = Date.now(); return writeOnce(); }).finally(() => { writing = false; });
  writeQueue = run.catch(() => {});
  return run;
}

// Write the current state out now. Async so a graceful shutdown can await it.
async function writeOnce() {
  // Never overwrite a key we couldn't read at boot — that would wipe it durably.
  if (USE_REDIS && loadError) {
    console.warn("[store] skip save — store not ready (won't overwrite unread key).");
    return;
  }
  if (USE_REDIS) {
    try {
      await mergedWrite();
      if (saveError) console.log("[store] Redis save recovered — payouts enabled again.");
      saveError = false;
    } catch (e) {
      // A lost write is a payout that can be claimed again after the next restart
      // (the cooldown, the burnt photo and the new baseline all lived in it). So a
      // failing save makes the store NOT ready — no new payouts — and keeps trying
      // until one lands. It used to log and carry on as if saved.
      saveError = true;
      console.error("[store] Redis save FAILED — payouts paused until a save succeeds:", e?.message || e);
      if (!saveRetry) {
        saveRetry = setTimeout(() => { saveRetry = null; writeNow(); }, 5000);
        saveRetry.unref?.();
      }
    }
    return;
  }
  const blob = JSON.stringify(state);
  lastBlobBytes = Buffer.byteLength(blob);
  try {
    // Atomic-ish: write a temp file then rename, so a crash mid-write can't
    // corrupt the live state file (the old boot loader silently started fresh).
    const tmp = `${FILE}.tmp`;
    writeFileSync(tmp, blob);
    renameSync(tmp, FILE);
  } catch (e) {
    console.error("[store] save failed:", e?.message || e);
  }
}

// Debounced persist WITH a hard max-wait, so anti-farming writes (cooldowns, burnt
// photo hashes, baselines) can't be starved indefinitely by a steady write stream —
// a pure trailing debounce never flushes under sustained load. First pending write
// starts the clock; we flush at the latest MAX_WAIT_MS after it.
let timer = null;
let firstPendingAt = 0;
const MAX_WAIT_MS = 2000;
function persist() {
  if (!firstPendingAt) firstPendingAt = Date.now();
  clearTimeout(timer);
  const waited = Date.now() - firstPendingAt;
  const delay = waited >= MAX_WAIT_MS ? 0 : Math.min(500, MAX_WAIT_MS - waited);
  timer = setTimeout(() => { timer = null; firstPendingAt = 0; writeNow(); }, delay);
}
// Flush any pending write immediately and await it. Called on graceful shutdown
// (SIGTERM/SIGINT) so a redeploy can't drop a just-committed payout's state.
async function flush() {
  clearTimeout(timer); timer = null; firstPendingAt = 0;
  await writeNow();
}

// Meter owner/baseline key, namespaced by utility. Legacy keys were the bare meter
// number (electric-only in practice), so only electric reads fall back to them.
const mKey = (utility, meterNo) => `${utility}:${meterNo}`;
const mFallback = (utility) => utility === "electric";

export const store = {
  // cooldown per `${address}:${utility}` -> last-paid epoch ms
  getCooldown: (key) => state.cooldowns[key] || 0,
  setCooldown: (key, ts) => { state.cooldowns[key] = ts; persist(); },

  // used photo hashes (one photo can only ever earn once). addHash reserves a hash
  // synchronously at verify time; delHash rolls that reservation back if the payout
  // it was reserved for never completes.
  hasHash: (h) => Object.prototype.hasOwnProperty.call(state.hashes, h),
  addHash: (h) => {
    state.hashes[h] = Date.now();
    // Kept 180 days, then dropped: the state is one blob, and a photo that old is
    // refused anyway (EXIF age, the per-reading guard keys).
    if (++hashAdds % 50 === 0) {
      const cutoff = Date.now() - 180 * 86400000;
      for (const [k, t] of Object.entries(state.hashes)) if (typeof t === "number" && t < cutoff) delete state.hashes[k];
    }
    persist();
  },
  delHash: (h) => { if (Object.prototype.hasOwnProperty.call(state.hashes, h)) { delete state.hashes[h]; persist(); } },

  // Meter owner + baseline are keyed by `${utility}:${meterNo}` so the SAME meter
  // number used for two utilities (e.g. electric "5" and water "5") keeps separate
  // ownership/baselines instead of one clobbering the other. Legacy rows were keyed
  // by the bare meter number and were always electric in practice, so they're read
  // back only for electric (mFallback) and migrated to the namespaced key on the
  // next electric write — existing baselines are never lost.
  meterOwner: (utility, meterNo) => {
    const k = mKey(utility, meterNo);
    if (Object.prototype.hasOwnProperty.call(state.meterOwners, k)) return state.meterOwners[k];
    if (mFallback(utility) && Object.prototype.hasOwnProperty.call(state.meterOwners, meterNo)) return state.meterOwners[meterNo];
    // The same number spelled differently: "E0012345", "E-0012345" and "e 0012345"
    // are one meter (the photo check ignores everything but letters and digits),
    // so a spelling nobody owns yet still belongs to whoever owns its twin.
    const canon = canonicalMeter(meterNo);
    if (!canon) return null;
    for (const [key, owner] of Object.entries(state.meterOwners)) {
      const i = key.indexOf(":");
      const u = i < 0 ? "electric" : key.slice(0, i);
      if (u === utility && canonicalMeter(i < 0 ? key : key.slice(i + 1)) === canon) return owner;
    }
    return null;
  },
  // How this wallet's meter is spelled where its state is kept: "E-1000" typed at
  // pairing while the photo set up "E1000". Everything per meter (baseline, photo
  // date, markers) is stored under the exact spelling, so pairing under the other
  // one found no baseline and every automatic payout was refused.
  ownedSpelling: (utility, meterNo, addr) => {
    const canon = canonicalMeter(meterNo);
    const me = String(addr || "").toLowerCase();
    if (!canon) return meterNo;
    for (const [key, owner] of Object.entries(state.meterOwners)) {
      if (String(owner).toLowerCase() !== me) continue;
      const i = key.indexOf(":");
      if ((i < 0 ? "electric" : key.slice(0, i)) !== utility) continue;
      const spelled = i < 0 ? key : key.slice(i + 1);
      if (canonicalMeter(spelled) === canon) return spelled;
    }
    return meterNo;
  },
  // Another wallet's meter whose number contains this one or is contained in it
  // ("2345678" inside "E12345678", or a look-alike letter stripped away). Such a
  // number passes the meter-number-on-photo check against the other wallet's
  // sticker, while ownership treats it as a different meter. Returns that owner.
  meterOverlapOwner: (utility, meterNo, addr) => {
    const canon = canonicalMeter(meterNo);
    if (canon.length < 4) return null;
    const me = String(addr || "").toLowerCase();
    for (const [key, owner] of Object.entries(state.meterOwners)) {
      if (String(owner).toLowerCase() === me) continue;
      const i = key.indexOf(":");
      if ((i < 0 ? "electric" : key.slice(0, i)) !== utility) continue;
      const other = canonicalMeter(i < 0 ? key : key.slice(i + 1));
      if (other.length >= 4 && other !== canon && (other.includes(canon) || canon.includes(other))) return owner;
    }
    return null;
  },
  // The tariff registers a double-tariff meter was last paid on, and when each was
  // last seen on a photo (ms, 0 = never). See "tariff registers" in /reward.
  getMeterRegs: (utility, meterNo) => {
    const v = isMap(state.meterRegs) ? state.meterRegs[mKey(utility, meterNo)] : null;
    if (!v || !Array.isArray(v.regs)) return null;
    const seen = Array.isArray(v.seen) && v.seen.length === v.regs.length ? v.seen.map((n) => Number(n) || 0) : v.regs.map(() => 0);
    return { regs: v.regs.map(Number), seen, at: v.at || 0 };
  },
  setMeterRegs: (utility, meterNo, regs, seen) => {
    if (!isMap(state.meterRegs)) state.meterRegs = {};
    state.meterRegs[mKey(utility, meterNo)] = { regs: regs.map(Number), seen: seen.map((n) => Number(n) || 0), at: Date.now() };
    persist();
  },
  // What was settled about a meter, once: `single` — its owner says it has one
  // reading, though the photo shows a tariff code; `numberOk` — an admin lets its
  // photos through without the meter number (it can't be photographed). → ms, or null.
  meterMark: (utility, meterNo, what) => {
    const v = isMap(state.meterMarks) ? state.meterMarks[mKey(utility, meterNo)] : null;
    return isMap(v) && Number(v[what]) > 0 ? Number(v[what]) : null;
  },
  setMeterMark: (utility, meterNo, what, on = true) => {
    if (!isMap(state.meterMarks)) state.meterMarks = {};
    const k = mKey(utility, meterNo), v = { ...(isMap(state.meterMarks[k]) ? state.meterMarks[k] : {}) };
    if (on) v[what] = Date.now(); else delete v[what];
    if (Object.keys(v).length) state.meterMarks[k] = v; else delete state.meterMarks[k];
    persist();
  },
  bindMeter: (utility, meterNo, addr) => {
    state.meterOwners[mKey(utility, meterNo)] = addr;
    if (mFallback(utility)) delete state.meterOwners[meterNo]; // migrate legacy electric
    persist();
  },

  // last paid reading per meter -> the server computes usage from THIS, not the
  // client-sent prevRead, so a baseline can't be lowered to inflate a delta.
  lastReading: (utility, meterNo) => {
    const k = mKey(utility, meterNo);
    if (Object.prototype.hasOwnProperty.call(state.readings, k)) return state.readings[k];
    if (mFallback(utility) && Object.prototype.hasOwnProperty.call(state.readings, meterNo)) return state.readings[meterNo];
    return null;
  },
  // When this meter's reading was last proven by a photo (a paid photo submission
  // or a fix-basis). Automatic payouts need one every AUTO_PHOTO_EVERY_DAYS.
  // A starting point set without a photo (the user's one-time rebaseline from a
  // reader, or an admin's set-baseline) owes one: automatic payouts wait for a photo
  // whatever the source — also Powerfox/Tibber/MojElektro, which otherwise need no
  // repeat photo. A photo of the real meter below that starting point is refused,
  // so a starting point taken from someone else's meter can't be paid on. → the time
  // it became owed, or null.
  photoOwed: (utility, meterNo) => (isMap(state.photoOwed) && Object.prototype.hasOwnProperty.call(state.photoOwed, mKey(utility, meterNo)) ? state.photoOwed[mKey(utility, meterNo)] : null),
  owePhoto: (utility, meterNo) => { if (!isMap(state.photoOwed)) state.photoOwed = {}; state.photoOwed[mKey(utility, meterNo)] = Date.now(); persist(); },
  photoAt: (utility, meterNo) => {
    const k = mKey(utility, meterNo);
    return isMap(state.photoAts) && Object.prototype.hasOwnProperty.call(state.photoAts, k) ? state.photoAts[k] : null;
  },
  // Each meter's recent readings as usage over a span — { t, usage, days } — for the
  // household's own target (config.js targetFor). 45 days kept, 150 entries at most.
  usageSamples: (utility, meterNo) => {
    const v = isMap(state.usageHist) ? state.usageHist[mKey(utility, meterNo)] : null;
    return Array.isArray(v) ? v : [];
  },
  addUsageSample: (utility, meterNo, sample) => {
    const usage = Number(sample?.usage), days = Number(sample?.days), t = Number(sample?.t);
    if (!(Number.isFinite(usage) && usage >= 0 && Number.isFinite(days) && days > 0 && Number.isFinite(t))) return;
    if (!isMap(state.usageHist)) state.usageHist = {};
    const k = mKey(utility, meterNo), keepFrom = Date.now() - 45 * 86400000;
    const list = (Array.isArray(state.usageHist[k]) ? state.usageHist[k] : []).filter((x) => x && x.t >= keepFrom);
    list.push({ t, usage: +usage.toFixed(3), days: +days.toFixed(4) });
    state.usageHist[k] = list.slice(-150);
    persist();
  },
  // Usage measured on one of two tariff registers says nothing about the household.
  clearUsage: (utility, meterNo) => {
    if (isMap(state.usageHist)) delete state.usageHist[mKey(utility, meterNo)];
    persist();
  },
  setPhotoAt: (utility, meterNo, at = Date.now()) => {
    if (!isMap(state.photoAts)) state.photoAts = {};
    state.photoAts[mKey(utility, meterNo)] = at;
    // A real photo settles a photo that was owed (photoOwed below).
    if (isMap(state.photoOwed)) delete state.photoOwed[mKey(utility, meterNo)];
    persist();
  },
  // `at`: when the meter showed this value. Now, except for a source that reports
  // its readings late (MojElektro gives yesterday's total), which passes the meter's
  // own time.
  setLastReading: (utility, meterNo, val, at = Date.now()) => {
    const k = mKey(utility, meterNo);
    state.readings[k] = val;
    // When this reading was taken, so the next submission knows how many days it
    // covers. Kept in its own map rather than nested in `readings`, so existing
    // stored baselines keep their shape and nothing needs migrating.
    state.readingAts[k] = at;
    if (mFallback(utility)) { delete state.readings[meterNo]; delete state.readingAts[meterNo]; }
    persist();
  },
  // Timestamp of the last paid reading for this meter, or null when we've never
  // recorded one — which is also the case for meters that last submitted before
  // this map existed. Callers treat null as "assume a single day".
  lastReadingAt: (utility, meterNo) => {
    const k = mKey(utility, meterNo);
    if (Object.prototype.hasOwnProperty.call(state.readingAts, k)) return state.readingAts[k];
    if (mFallback(utility) && Object.prototype.hasOwnProperty.call(state.readingAts, meterNo)) return state.readingAts[meterNo];
    return null;
  },
  // A meter whose baseline was set from ONE tariff register cannot be reconciled with
  // a total that covers both: the step between them is thousands of kWh and every
  // claim is refused as implausible. Correcting it is allowed once per meter, and
  // that is recorded here — a bounded map keyed by meter, not a flag, because flags
  // are evicted when they get old and a gate that forgets is not a gate.
  // Same idea for /meter/rebaseline: once per meter, remembered by the meter and not
  // by the pairing, so unpairing and pairing again does not reopen it.
  rebasedAt: (utility, meterNo) => state.rebased[mKey(utility, meterNo)] || null,
  // A reader's reading has been paid on this meter, so its baseline and the
  // reader's numbers are on one scale: /meter/rebaseline is closed for good. Kept
  // per meter — on the pairing it was lost by unpairing and pairing again.
  autoPaidAt: (utility, meterNo) => state.autoPaid[mKey(utility, meterNo)] || null,
  markAutoPaid: (utility, meterNo) => { state.autoPaid[mKey(utility, meterNo)] = Date.now(); persist(); },
  markRebased: (utility, meterNo, info) => {
    state.rebased[mKey(utility, meterNo)] = { at: Date.now(), ...info };
    persist();
  },
  basisFixedAt: (utility, meterNo) => state.basisFixed[mKey(utility, meterNo)] || null,
  markBasisFixed: (utility, meterNo, info) => {
    state.basisFixed[mKey(utility, meterNo)] = { at: Date.now(), ...info };
    persist();
  },

  // ── Seen wallets ────────────────────────────────────────────────────────────
  // The admin participant list is built from on-chain rewards, so a tester who has
  // connected (and maybe registered a meter locally) but not yet earned is invisible.
  // The app reports its wallet here on connect so admin can see them without anyone
  // adding them by hand. Minimal data: address + first/last seen + the meter numbers
  // the app has registered locally.
  // `ref`: the wallet whose invite link brought this one (refByCode). Recorded only
  // when the backend sees this wallet for the first time, so an invite never takes
  // credit for a wallet that already used the app, and never changes afterwards.
  hasSeen: (addr) => !!isMap(state.seen[String(addr || "").toLowerCase()]),
  seenWallet: (addr, meters, ref = null) => {
    const a = String(addr).toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) return;
    const now = Date.now();
    const prev = state.seen[a];
    const r = String(ref || "").toLowerCase();
    const invitedBy = prev ? (prev.ref || null) : (/^0x[0-9a-f]{40}$/.test(r) && r !== a ? r : null);
    state.seen[a] = {
      ...(prev?.gate ? { gate: prev.gate } : {}),
      ...(invitedBy ? { ref: invitedBy } : {}),
      firstSeen: prev?.firstSeen || now,
      lastSeen: now,
      // From an open endpoint, so kept small: a few short labels, nothing else.
      meters: Array.isArray(meters)
        // Meter numbers only: letters, digits and the few separators they are written
        // with. Any other character (a "€" is 3 bytes) let one call store 600 bytes,
        // and 2000 wallets of that grew the roster past what one save may carry.
        ? meters.slice(0, 4).map((m) => String(m ?? "").replace(/[^A-Za-z0-9 .\-_/]/g, "").trim().slice(0, 40)).filter(Boolean)
        : (prev?.meters || []),
    };
    // Bound the roster: drop the least-recently-seen beyond SEEN_MAX.
    const keys = Object.keys(state.seen);
    if (keys.length > SEEN_MAX) {
      keys.sort((x, y) => (state.seen[x]?.lastSeen || 0) - (state.seen[y]?.lastSeen || 0));
      for (const k of keys.slice(0, keys.length - SEEN_MAX)) delete state.seen[k];
    }
    persist();
  },
  // The wallet an invite code belongs to, among the wallets that used the app (an
  // invite only counts from someone who did). null for an unknown code.
  refByCode: (code) => {
    const c = String(code || "").toLowerCase();
    if (!/^[0-9a-f]{10}$/.test(c)) return null;
    for (const a of Object.keys(state.seen)) if (refCodeOf(a) === c) return a;
    return null;
  },
  // ── How far each wallet got ─────────────────────────────────────────────────
  // The owner, 2 December: many wallets registered a meter and then seemed to do
  // nothing. "No rewards yet" hid three different groups: never sent the first
  // photo, sent it and never came back, or kept sending readings above the daily
  // target (recorded, not paid, so nothing on chain). Kept per wallet from the
  // moment this was added (`since`): readings recorded, how many were paid, and the
  // last refusal a signed submission got. Bounded like the seen-roster.
  // `first`: the reading that set a meter's starting point (pays nothing); `n`
  // counts the readings after one, the ones that can earn.
  noteReading: (addr, { paid = false, first = false, at = Date.now() } = {}) => {
    const a = String(addr || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) return;
    const prev = isMap(state.progress[a]) ? state.progress[a] : {};
    // `start`: this wallet's first verified reading here, for retention (statsOf).
    const start = Math.min(Number(prev.start) || at, Number(prev.firstPhoto) || at, at);
    // The last refusal goes (openRefusal); the count of them stays.
    const kept = withoutRefusal(prev);
    state.progress[a] = first
      ? { ...kept, start, firstPhoto: prev.firstPhoto || at, last: at }
      : { ...kept, start, last: at, n: (Number(prev.n) || 0) + 1, paid: (Number(prev.paid) || 0) + (paid ? 1 : 0), lastPaid: paid ? at : (prev.lastPaid || null) };
    if (!isMap(state.settings)) state.settings = {};
    if (!state.settings.progressSince) state.settings.progressSince = at;
    boundProgress();
    persist();
  },
  // Only for a wallet that signed the request (the caller makes sure), so nobody
  // can write refusals on someone else's line. The message is the one the app showed.
  noteRefusal: (addr, msg, at = Date.now()) => {
    const a = String(addr || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) return;
    const text = String(msg || "").slice(0, 200);
    if (!text) return;
    const prev = isMap(state.progress[a]) ? state.progress[a] : {};
    // How many times this wallet was turned away (the audit, 20 December: did the
    // wallets without a first photo try, or never?). Every attempt counts; the last
    // message keeps its first time within the hour, as before.
    const refusals = (Number(prev.refusals) || 0) + 1;
    const open = openRefusal(prev);
    const same = open?.msg === text && at - (open?.at || 0) < 3600000;
    const { refusal: _old, ...kept } = prev;
    state.progress[a] = { ...kept, refusals, refusal: same ? open : { msg: text, at } };
    if (!isMap(state.settings)) state.settings = {};
    if (!state.settings.progressSince) state.settings.progressSince = at;
    boundProgress();
    persist();
  },
  // The last refusal, while nothing was recorded after it: { msg, at } or null.
  openRefusal: (addr) => openRefusal(state.progress[String(addr || "").toLowerCase()]),
  // A check photo that got through (it records no reading): the refusal before it
  // is history too.
  clearRefusal: (addr) => {
    const a = String(addr || "").toLowerCase();
    const prev = state.progress[a];
    if (!isMap(prev) || !prev.refusal) return;
    state.progress[a] = withoutRefusal(prev);
    persist();
  },
  // Why the access check turned this wallet away when it opened the app (the
  // owner, 2 December: half the wallets never got past opening it). Kept on its
  // seen entry, so it adds nothing an open endpoint could grow; null clears it
  // once the wallet gets in. Written only when it changes.
  setSeenGate: (addr, msg, at = Date.now()) => {
    const a = String(addr || "").toLowerCase();
    const prev = state.seen[a];
    if (!isMap(prev)) return;
    const text = msg ? String(msg).slice(0, 200) : null;
    if ((prev.gate?.msg || null) === text) return;
    const { gate, ...rest } = prev;
    state.seen[a] = text ? { ...rest, gate: { msg: text, at } } : rest;
    persist();
  },
  progressOf: (addr) => {
    const v = state.progress[String(addr || "").toLowerCase()];
    return isMap(v) ? v : null;
  },
  progressSince: () => Number(state.settings?.progressSince) || null,
  // The steps, counted over every wallet the backend knows. Counts only: this goes
  // into the public /health for the watchdog.
  //   connected   — opened the app with a wallet;
  //   registered  — typed a meter number in the app (kept on the phone until the
  //                 first photo);
  //   firstPhoto  — the server holds a meter for it (the first photo, the starting point);
  //   reading     — a reading after the starting point was recorded (since `since`);
  //   paid        — a reading was paid (since `since`).
  // Net saving over every reading with a known span (grant review, 11 December):
  // the target minus what was used, so a reading ABOVE the target counts against
  // it. Rewards only pay the part below 90% of the own average; this is the
  // honest total. Added once per recorded reading (verify.js markPaid).
  addNetSaving: (utility, kwh) => {
    const v = Number(kwh);
    if (!Number.isFinite(v)) return;
    if (!isMap(state.settings)) state.settings = {};
    const all = isMap(state.settings.netSaving) ? state.settings.netSaving : { since: Date.now() };
    const u = isMap(all[utility]) ? all[utility] : { net: 0, readings: 0 };
    all[utility] = { net: +(u.net + v).toFixed(3), readings: u.readings + 1 };
    state.settings.netSaving = all;
    persist();
  },
  netSaving: () => (isMap(state.settings?.netSaving) ? state.settings.netSaving : null),
  // Active wallets and retention, as agreed with VeBetter (11 December): active =
  // a wallet with at least one verified reading in the last 30 days; retention at N
  // days = of the wallets that started at least N days ago, the share still sending
  // readings N days or more after their first.
  activity: (now = Date.now()) => {
    const DAY = 86400000;
    const progress = Object.values(state.progress).filter(isMap);
    const startOf = (p) => Number(p.start) || Number(p.firstPhoto) || null;
    const retention = (n) => {
      const cohort = progress.filter((p) => startOf(p) && now - startOf(p) >= n * DAY);
      const kept = cohort.filter((p) => (Number(p.last) || 0) - startOf(p) >= n * DAY);
      return { cohort: cohort.length, kept: kept.length, rate: cohort.length ? +(kept.length / cohort.length).toFixed(3) : null };
    };
    return {
      active30: progress.filter((p) => (Number(p.last) || 0) >= now - 30 * DAY).length,
      retention30: retention(30),
      retention90: retention(90),
    };
  },
  funnel: () => {
    const owners = new Set(Object.values(state.meterOwners).map((o) => String(o || "").toLowerCase()));
    const seen = Object.entries(state.seen);
    const progress = Object.values(state.progress).filter(isMap);
    return {
      connected: seen.length,
      // Turned away by the access check, the last time they opened the app.
      blocked: seen.filter(([, v]) => v?.gate?.msg).length,
      registered: seen.filter(([a, v]) => (v?.meters || []).length > 0 || owners.has(a)).length,
      registeredOnly: seen.filter(([a, v]) => (v?.meters || []).length > 0 && !owners.has(a)).length,
      // Of those: the ones a signed submission was ever turned away for — they
      // tried. The rest never got as far as sending (or cancelled the signature).
      registeredOnlyTried: seen.filter(([a, v]) => (v?.meters || []).length > 0 && !owners.has(a) && (isMap(state.progress[a]) && (state.progress[a].refusal || Number(state.progress[a].refusals) > 0))).length,
      firstPhoto: owners.size,
      reading: progress.filter((p) => (Number(p.n) || 0) >= 1).length,
      paid: progress.filter((p) => (Number(p.paid) || 0) >= 1).length,
      refused: progress.filter((p) => openRefusal(p) && Date.now() - (p.refusal.at || 0) < 7 * 86400000).length,
      since: Number(state.settings?.progressSince) || null,
      // Wallets that came through someone's invite link, and how far they got.
      invited: (() => {
        const inv = seen.filter(([, v]) => v?.ref);
        const prog = (a) => (isMap(state.progress[a]) ? state.progress[a] : {});
        return {
          connected: inv.length,
          registered: inv.filter(([a, v]) => (v?.meters || []).length > 0 || owners.has(a)).length,
          firstPhoto: inv.filter(([a]) => owners.has(a)).length,
          paid: inv.filter(([a]) => (Number(prog(a).paid) || 0) >= 1).length,
        };
      })(),
    };
  },

  // ── Admin read sessions ─────────────────────────────────────────────────────
  // The owner, 2 December: "I want to see all wallets straight away, without
  // signing". One signature opens a session on that phone; reading the admin lists
  // then needs no signature until it ends. Changes still need one each. Only a hash
  // of the token is stored; at most 20 sessions, the oldest goes first.
  addAdminSession: (hash, addr, exp) => {
    const now = Date.now();
    for (const [k, v] of Object.entries(state.adminSessions)) if (!isMap(v) || v.exp < now) delete state.adminSessions[k];
    const keys = Object.keys(state.adminSessions);
    if (keys.length >= 20) {
      keys.sort((x, y) => (state.adminSessions[x]?.at || 0) - (state.adminSessions[y]?.at || 0));
      for (const k of keys.slice(0, keys.length - 19)) delete state.adminSessions[k];
    }
    state.adminSessions[hash] = { addr: String(addr).toLowerCase(), at: now, exp };
    persist();
  },
  getAdminSession: (hash) => {
    const v = state.adminSessions[hash];
    return isMap(v) && v.exp > Date.now() ? v : null;
  },
  endAdminSession: (hash) => {
    if (!Object.prototype.hasOwnProperty.call(state.adminSessions, hash)) return false;
    delete state.adminSessions[hash];
    persist();
    return true;
  },

  // Everything the backend knows about, for the admin list: wallets seen by the app
  // plus any that own a meter, hold a device link, or are banned.
  listKnownWallets: () => {
    const out = new Map();
    const add = (addr, patch) => {
      const a = String(addr || "").toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(a)) return;
      out.set(a, { address: a, ...(out.get(a) || {}), ...patch });
    };
    for (const [a, v] of Object.entries(state.seen)) add(a, { firstSeen: v?.firstSeen, lastSeen: v?.lastSeen, meters: v?.meters || [], gate: v?.gate || null, ref: v?.ref || null });
    for (const owner of Object.values(state.meterOwners)) add(owner, { hasMeter: true });
    for (const l of Object.values(state.meterLinks)) add(l?.address, { paired: true });
    for (const a of Object.keys(state.bans)) add(a, { banned: true });
    for (const [a, list] of Object.entries(state.ecoClaims)) if (Array.isArray(list) && list.length) add(a, { hasEco: true });
    // Who first funded the wallet (the wallet check), and how many wallets here share
    // that source: the admin saw "funded by 0xff5b…1406" in a flag and could find the
    // full address nowhere (the owner, 19 December).
    if (isMap(state.walletChecks)) {
      const per = new Map();
      for (const v of Object.values(state.walletChecks)) if (v?.f) per.set(v.f, (per.get(v.f) || 0) + 1);
      for (const [a, v] of Object.entries(state.walletChecks)) if (v?.f && out.has(String(a).toLowerCase())) add(a, { funder: v.f, sameFunder: per.get(v.f) - 1, funderKnown: isMap(state.knownFunders) && state.knownFunders[v.f] ? (state.knownFunders[v.f].label || "") : null });
    }
    for (const [a, p] of Object.entries(state.progress)) if (isMap(p)) add(a, { progress: { n: Number(p.n) || 0, paid: Number(p.paid) || 0, firstPhoto: p.firstPhoto || null, last: p.last || null, lastPaid: p.lastPaid || null, refusal: openRefusal(p), refusals: Number(p.refusals) || (p.refusal ? 1 : 0) } });
    // When each wallet's meter last had a reading recorded (its newest meter), so a
    // wallet from before the progress counts still shows how long it has been quiet.
    for (const [k, owner] of Object.entries(state.meterOwners)) {
      const at = Object.prototype.hasOwnProperty.call(state.readingAts, k) ? Number(state.readingAts[k]) || null : null;
      const a = String(owner || "").toLowerCase();
      if (at && at > (out.get(a)?.lastReadingAt || 0)) add(a, { lastReadingAt: at });
    }
    return [...out.values()];
  },

  // Admin: every meter registered to a wallet on the backend (owner == addr), with its
  // baseline — including meters added via /admin/set-baseline that haven't submitted
  // on-chain yet, so the admin panel can show them.
  metersForWallet: (addr) => {
    const a = String(addr).toLowerCase();
    const out = [];
    for (const [k, owner] of Object.entries(state.meterOwners)) {
      if (String(owner).toLowerCase() !== a) continue;
      const i = k.indexOf(":");
      const utility = i > 0 ? k.slice(0, i) : "electric";   // legacy bare keys were electric
      const meterNo = i > 0 ? k.slice(i + 1) : k;
      out.push({ utility, meterNo, last: Object.prototype.hasOwnProperty.call(state.readings, k) ? state.readings[k] : null, ...(store.meterMark(utility, meterNo, "numberOk") ? { numberOk: true } : {}) });
    }
    return out;
  },
  // Admin: change a meter's NUMBER — carry its owner + baseline from the old number
  // to the new one (same utility), then remove the old keys. Fixes a mis-entered
  // meter number so the user's future submissions match a valid baseline.
  renameMeter: (utility, oldMeterNo, newMeterNo, addr) => {
    const oldK = mKey(utility, oldMeterNo), newK = mKey(utility, newMeterNo);
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const owner = (has(state.meterOwners, oldK) ? state.meterOwners[oldK]
      : (mFallback(utility) && has(state.meterOwners, oldMeterNo) ? state.meterOwners[oldMeterNo] : null));
    const last = (has(state.readings, oldK) ? state.readings[oldK]
      : (mFallback(utility) && has(state.readings, oldMeterNo) ? state.readings[oldMeterNo] : null));
    state.meterOwners[newK] = String(addr || owner || "").toLowerCase();
    if (last != null) state.readings[newK] = last;
    delete state.meterOwners[oldK]; delete state.readings[oldK];
    // Everything else known about the meter moves with it. Left behind, a rename
    // reset the photo clock (30 photo-free days), reopened the one-time rebaseline
    // and fix-basis, and counted the next usage as one day.
    for (const f of ["readingAts", "photoAts", "photoOwed", "autoPaid", "rebased", "basisFixed", "meterRegs", "meterMarks", "usageHist"]) {
      if (!isMap(state[f])) continue;
      if (has(state[f], oldK)) { state[f][newK] = state[f][oldK]; delete state[f][oldK]; }
      else if (mFallback(utility) && has(state[f], oldMeterNo)) { state[f][newK] = state[f][oldMeterNo]; delete state[f][oldMeterNo]; }
    }
    if (mFallback(utility)) { delete state.meterOwners[oldMeterNo]; delete state.readings[oldMeterNo]; }
    persist();
    return { meterNo: newMeterNo, owner: state.meterOwners[newK] || null, lastReading: (last != null ? last : null) };
  },

  // Eco-bonus claims per wallet: timestamps of paid eco photos. Pruned to the
  // last 14 days on read — enough to evaluate both the current calendar week
  // and the between-claims cooldown.
  // Reading must not write: an assignment here marks the wallet's list as changed,
  // and a process holding an older copy then wrote its stale list over a claim the
  // other process had just recorded (deploy overlap). Pruned only when adding.
  ecoClaims: (addr) => {
    const now = Date.now();
    return (state.ecoClaims[addr] || []).filter((t) => now - t < 14 * 24 * 60 * 60 * 1000);
  },
  addEcoClaim: (addr, ts) => {
    const now = Date.now();
    state.ecoClaims[addr] = [...(state.ecoClaims[addr] || []).filter((t) => now - t < 14 * 24 * 60 * 60 * 1000), ts];
    persist();
  },

  // ── Smart-meter link (beta) ────────────────────────────────────────────────
  // A device token binds a physical reader to one wallet. A P1/HAN reader (or Home
  // Assistant) POSTs the live meter total to /meter-ingest with this token; nobody
  // without the token can push a reading, so it can't be spoofed for another wallet.
  //   meterLinks:   token   -> { address, meterNo, createdAt }
  //   linkReadings: address -> { reading, meterNo, at, source }
  setMeterLink: (token, obj) => { state.meterLinks[token] = obj; persist(); },
  // Powerfox accounts, per wallet: { cred (sealed, see powerfox.js), token (the
  // meter link it feeds), linkedAt, lastPullAt, lastError }. Never the password.
  getPowerfox: (addr) => {
    const k = String(addr || "").toLowerCase();
    return isMap(state.powerfox) && Object.prototype.hasOwnProperty.call(state.powerfox, k) ? state.powerfox[k] : null;
  },
  setPowerfox: (addr, obj) => { if (!isMap(state.powerfox)) state.powerfox = {}; state.powerfox[String(addr).toLowerCase()] = obj; persist(); },
  delPowerfox: (addr) => {
    const k = String(addr || "").toLowerCase();
    if (isMap(state.powerfox) && Object.prototype.hasOwnProperty.call(state.powerfox, k)) { delete state.powerfox[k]; persist(); return true; }
    return false;
  },
  // ── Devices ───────────────────────────────────────────────────────────────
  // Which wallets used one device key, in the order they first did. Returns that
  // list (the wallet included). Order matters: the first wallets on a device are
  // the ones that keep working when the limit is reached.
  linkDevice: (key, addr) => {
    const a = String(addr).toLowerCase();
    if (!key || !/^0x[0-9a-f]{40}$/.test(a)) return [];
    if (!isMap(state.devices)) state.devices = {};
    const prev = Object.prototype.hasOwnProperty.call(state.devices, key) && Array.isArray(state.devices[key]?.w) ? state.devices[key].w : [];
    const w = prev.includes(a) ? prev : [...prev, a].slice(0, DEVICE_KEY_WALLETS);
    state.devices[key] = { w, at: Date.now() };
    const keys = Object.keys(state.devices);
    if (keys.length > DEVICE_MAX) {
      keys.sort((x, y) => (state.devices[x]?.at || 0) - (state.devices[y]?.at || 0));
      for (const k of keys.slice(0, keys.length - DEVICE_MAX)) delete state.devices[k];
    }
    persist();
    return w;
  },
  // Wallet checks (walletcheck.js), kept small: they sit in the one stored state
  // that is saved whole. { at, f: funder, s: 1 when suspicious }. The oldest go
  // first past WALLET_CHECKS_MAX.
  getWalletCheck: (addr) => {
    const k = String(addr || "").toLowerCase();
    return isMap(state.walletChecks) && Object.prototype.hasOwnProperty.call(state.walletChecks, k) ? state.walletChecks[k] : null;
  },
  setWalletCheck: (addr, v) => {
    if (!isMap(state.walletChecks)) state.walletChecks = {};
    state.walletChecks[String(addr).toLowerCase()] = v;
    const keys = Object.keys(state.walletChecks);
    if (keys.length > 3000) {
      keys.sort((x, y) => (state.walletChecks[x]?.at || 0) - (state.walletChecks[y]?.at || 0));
      for (const k of keys.slice(0, keys.length - 3000)) delete state.walletChecks[k];
    }
    persist();
  },
  // Known senders (the owner, 19 December): a source the admin marked as harmless,
  // such as an exchange. { label, at, by } by lowercase address.
  knownFunder: (addr) => {
    const k = String(addr || "").toLowerCase();
    return k && isMap(state.knownFunders) && Object.prototype.hasOwnProperty.call(state.knownFunders, k) ? state.knownFunders[k] : null;
  },
  setKnownFunder: (addr, v) => {
    const k = String(addr || "").toLowerCase();
    if (!isMap(state.knownFunders)) state.knownFunders = {};
    if (v) state.knownFunders[k] = v; else delete state.knownFunders[k];
    persist();
  },
  listKnownFunders: () => (isMap(state.knownFunders) ? Object.entries(state.knownFunders).map(([address, v]) => ({ address, ...v })) : []),
  // The wallets here whose first VET/VTHO came from this source.
  walletsWithFunder: (funder) => {
    const f = String(funder || "").toLowerCase();
    return f && isMap(state.walletChecks) ? Object.entries(state.walletChecks).filter(([, v]) => v?.f === f).map(([a]) => a) : [];
  },
  // Other wallets here whose first VET/VTHO came from this source.
  walletsFundedBy: (funder, except) => {
    if (!funder || !isMap(state.walletChecks)) return 0;
    const f = String(funder).toLowerCase(), me = String(except || "").toLowerCase();
    return Object.entries(state.walletChecks).filter(([a, v]) => a !== me && v?.f === f).length;
  },
  // Phones a wallet submitted from (install key → wallets), for /wallet/seen: its
  // last recorded readings go only to such a phone. Separate from `devices` (the
  // one-wallet-per-phone rule, which skips admins): every wallet, admins too.
  rememberReadDevice: (key, addr) => {
    if (!key) return;
    if (!isMap(state.readDevices)) state.readDevices = {};
    const a = String(addr || "").toLowerCase();
    const prev = Array.isArray(state.readDevices[key]) ? state.readDevices[key] : [];
    if (prev.includes(a)) return;
    state.readDevices[key] = [...prev, a].slice(-5);
    const keys = Object.keys(state.readDevices);
    if (keys.length > 20000) delete state.readDevices[keys[0]];
    persist();
  },
  readDeviceHas: (key, addr) => !!key && isMap(state.readDevices) && Array.isArray(state.readDevices[key]) && state.readDevices[key].includes(String(addr || "").toLowerCase()),
  deviceWallets: (key) => {
    if (!key || !isMap(state.devices) || !Object.prototype.hasOwnProperty.call(state.devices, key)) return [];
    return Array.isArray(state.devices[key]?.w) ? [...state.devices[key].w] : [];
  },
  // Undo a linkDevice that added this wallet, when the attempt it was for paid
  // nothing — one refused try with the wrong wallet took the phone's only slot.
  unlinkDevice: (key, addr) => {
    const a = String(addr).toLowerCase();
    if (!key || !isMap(state.devices) || !Object.prototype.hasOwnProperty.call(state.devices, key)) return;
    const w = Array.isArray(state.devices[key]?.w) ? state.devices[key].w : [];
    if (!w.includes(a)) return;
    const rest = w.filter((x) => x !== a);
    if (rest.length) state.devices[key] = { ...state.devices[key], w: rest };
    else delete state.devices[key];
    persist();
  },
  deviceCount: () => (isMap(state.devices) ? Object.keys(state.devices).length : 0),
  // Tibber accounts, per wallet: { cred (sealed token, see tibber.js), token (the
  // meter link it feeds), homeId, linkedAt, lastPullAt, lastError }.
  getTibber: (addr) => {
    const k = String(addr || "").toLowerCase();
    return isMap(state.tibber) && Object.prototype.hasOwnProperty.call(state.tibber, k) ? state.tibber[k] : null;
  },
  setTibber: (addr, obj) => { if (!isMap(state.tibber)) state.tibber = {}; state.tibber[String(addr).toLowerCase()] = obj; persist(); },
  delTibber: (addr) => {
    const k = String(addr || "").toLowerCase();
    if (isMap(state.tibber) && Object.prototype.hasOwnProperty.call(state.tibber, k)) { delete state.tibber[k]; persist(); return true; }
    return false;
  },
  allTibber: () => Object.entries(isMap(state.tibber) ? state.tibber : {}).map(([address, v]) => ({ address, ...v })),
  // MojElektro accounts (Slovenia), per wallet: { cred (sealed token, see
  // mojelektro.js), usagePoint, token (the meter link it feeds), linkedAt,
  // lastPullAt, lastError }.
  getMojElektro: (addr) => {
    const k = String(addr || "").toLowerCase();
    return isMap(state.mojelektro) && Object.prototype.hasOwnProperty.call(state.mojelektro, k) ? state.mojelektro[k] : null;
  },
  setMojElektro: (addr, obj) => { if (!isMap(state.mojelektro)) state.mojelektro = {}; state.mojelektro[String(addr).toLowerCase()] = obj; persist(); },
  delMojElektro: (addr) => {
    const k = String(addr || "").toLowerCase();
    if (isMap(state.mojelektro) && Object.prototype.hasOwnProperty.call(state.mojelektro, k)) { delete state.mojelektro[k]; persist(); return true; }
    return false;
  },
  allMojElektro: () => Object.entries(isMap(state.mojelektro) ? state.mojelektro : {}).map(([address, v]) => ({ address, ...v })),
  allPowerfox: () => Object.entries(isMap(state.powerfox) ? state.powerfox : {}).map(([address, v]) => ({ address, ...v })),
  // Own keys only: a token of "__proto__" would otherwise find Object.prototype.
  getMeterLink: (token) => (Object.prototype.hasOwnProperty.call(state.meterLinks, token) ? state.meterLinks[token] : null),
  // Reverse lookup so a wallet re-pairing reuses/overwrites its own token rather
  // than accumulating orphans.
  getLinkByAddress: (addr) => {
    const a = String(addr).toLowerCase();
    for (const [token, v] of Object.entries(state.meterLinks)) {
      if (v && String(v.address).toLowerCase() === a) return { token, ...v };
    }
    return null;
  },
  setLinkReading: (addr, obj) => { state.linkReadings[String(addr).toLowerCase()] = obj; persist(); },
  getLinkReading: (addr) => state.linkReadings[String(addr).toLowerCase()] || null,
  // Revoke a device token / erase a wallet's ingested reading (token rotation + the
  // GDPR "unpair and forget my reader" flow).
  delMeterLink: (token) => { if (token && Object.prototype.hasOwnProperty.call(state.meterLinks, token)) { delete state.meterLinks[token]; persist(); return true; } return false; },
  delLinkReading: (addr) => { const a = String(addr).toLowerCase(); if (Object.prototype.hasOwnProperty.call(state.linkReadings, a)) { delete state.linkReadings[a]; persist(); } },
  // All paired links — used by the scheduled auto-submit (Step 3) to walk every
  // wallet that has a device pushing readings.
  allMeterLinks: () => Object.entries(state.meterLinks).map(([token, v]) => ({ token, ...v })),

  // ── Admin: dynamic ban list ─────────────────────────────────────────────────
  // Wallets an admin has blocked at runtime (durable). Complements the static
  // BANNED_ADDRESSES env list; either one blocks a wallet from claiming.
  isBanned: (addr) => Object.prototype.hasOwnProperty.call(state.bans, String(addr).toLowerCase()),
  setBan: (addr, on) => {
    const a = String(addr).toLowerCase();
    if (on) state.bans[a] = Date.now(); else delete state.bans[a];
    persist();
  },
  listBans: () => Object.keys(state.bans),

  // ── Access passes ───────────────────────────────────────────────────────────
  // A pass is what lets a wallet actually earn, once REQUIRE_PASS is on. Issued by
  // an admin, revocable, and durable. Deliberately not an on-chain NFT: it has to be
  // reversible, and it costs nothing to issue.
  //
  // Revoking DELETES the record rather than flagging it, so a wallet is either
  // holding a pass or it isn't — no third state to get wrong on the earning path.
  getPass: (addr) => state.passes[String(addr || "").toLowerCase()] || null,
  hasPass: (addr) => Boolean(state.passes[String(addr || "").toLowerCase()]),
  grantPass: (addr, { tier, note, by } = {}) => {
    const a = String(addr || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) return null;
    const prev = state.passes[a];
    // A monotonic counter, not a count of live passes: counting would re-issue a
    // number after any revoke (grant 1,2,3 → revoke 2 → the next grant is also 3),
    // and two wallets holding "Pass #3" makes the number worse than useless. Seeded
    // from the highest number in use so state written before passSeq existed is safe.
    const nextNo = () => {
      const highest = Math.max(0, state.passSeq || 0, ...Object.values(state.passes).map((p) => Number(p?.no) || 0));
      state.passSeq = highest + 1;
      return state.passSeq;
    };
    const pass = {
      // Re-issuing to a wallet that still holds one (to edit its tier or note) keeps
      // its number. A WITHDRAWN pass is gone — revoke deletes the record — so issuing
      // again afterwards is a new pass with a new number. That's the honest reading:
      // the number identifies a grant, not a person.
      no: prev?.no || nextNo(),
      issuedAt: prev?.issuedAt || Date.now(),
      issuedBy: by ? String(by).toLowerCase() : (prev?.issuedBy || null),
      tier: String(tier || prev?.tier || "tester").slice(0, 24),
      note: String(note ?? prev?.note ?? "").slice(0, 140),
    };
    state.passes[a] = pass;
    persist();
    return pass;
  },
  revokePass: (addr) => {
    const a = String(addr || "").toLowerCase();
    const had = Object.prototype.hasOwnProperty.call(state.passes, a);
    delete state.passes[a];
    if (had) persist();
    return had;
  },
  listPasses: () => Object.entries(state.passes).map(([address, p]) => ({ address, ...p })),
  passCount: () => Object.keys(state.passes).length,

  // One-time grandfathering. Turning REQUIRE_PASS on must not retroactively lock out
  // people who were already earning, so on first enable every wallet the backend
  // already knows gets a pass. Guarded by passesInit so it runs exactly once — after
  // that, revoking a pass sticks.
  passesInitialised: () => Boolean(state.passesInit),
  markPassesInitialised: () => { state.passesInit = Date.now(); persist(); },

  // ── Admin: read/repair a meter's server-side state ──────────────────────────
  // Full snapshot for one meter/wallet so an admin can see what to fix. Utility-aware
  // (defaults electric), with the same legacy fallback as the read methods above.
  meterState: (utility, meterNo, addr) => {
    const u = utility || "electric";
    const k = mKey(u, meterNo);
    const owner = Object.prototype.hasOwnProperty.call(state.meterOwners, k) ? state.meterOwners[k]
      : (mFallback(u) ? (state.meterOwners[meterNo] || null) : null);
    const last = Object.prototype.hasOwnProperty.call(state.readings, k) ? state.readings[k]
      : (mFallback(u) && Object.prototype.hasOwnProperty.call(state.readings, meterNo) ? state.readings[meterNo] : null);
    return {
      meterNo,
      utility: u,
      owner: owner || null,
      lastReading: last,
      cooldownElectric: addr ? (state.cooldowns[`${String(addr).toLowerCase()}:${u}`] || 0) : 0,
      linkReading: addr ? (state.linkReadings[String(addr).toLowerCase()] || null) : null,
    };
  },
  // Clear the cooldown for a wallet+utility so the user can resubmit right away.
  clearCooldown: (addr, utility) => { delete state.cooldowns[`${String(addr).toLowerCase()}:${utility}`]; persist(); },

  // ── Admin: reset a wallet (the owner, 6 December) ──────────────────────────
  // Everything the server keeps to pay this wallet, gone, so it starts again as
  // new: its meters (owner, starting point and the per-meter bookkeeping), reader
  // links and cloud logins, the readings a reader sent, cooldowns, progress, the
  // meters typed in the app and its eco-action claims. Kept: what happened and
  // what protects others — payouts (on chain), the payout log and day totals,
  // flags, bans, passes, photos, spent signatures, the phones it used (one wallet
  // per phone) and whose invite brought it. The caller refuses while a payout to
  // it is still being settled (allPayouts).
  resetWallet: (addr) => {
    const a = String(addr || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) return null;
    const drop = (map, k) => { if (isMap(map) && Object.prototype.hasOwnProperty.call(map, k)) { delete map[k]; return true; } return false; };
    const out = { meters: [], readerLinks: 0, cloudLinks: 0, cooldowns: 0 };
    for (const [k, owner] of Object.entries(state.meterOwners)) {
      if (String(owner || "").toLowerCase() !== a) continue;
      out.meters.push(k);
      for (const m of [state.meterOwners, state.readings, state.readingAts, state.basisFixed, state.rebased, state.autoPaid, state.photoOwed, state.photoAts, state.meterRegs, state.usageHist, state.meterMarks]) drop(m, k);
    }
    for (const [token, l] of Object.entries(state.meterLinks)) if (String(l?.address || "").toLowerCase() === a) { delete state.meterLinks[token]; out.readerLinks++; }
    drop(state.linkReadings, a);
    for (const m of [state.powerfox, state.tibber, state.mojelektro]) if (drop(m, a)) out.cloudLinks++;
    for (const k of Object.keys(state.cooldowns)) if (k.startsWith(`${a}:`)) { delete state.cooldowns[k]; out.cooldowns++; }
    drop(state.progress, a);
    drop(state.ecoClaims, a);
    drop(state.walletChecks, a);
    if (isMap(state.seen[a])) {
      const { meters, gate, ...rest } = state.seen[a];
      state.seen[a] = { ...rest, meters: [] };
    }
    persist();
    return out;
  },

  // ── Admin: archived-photo index ─────────────────────────────────────────────
  // Maps a payout txID -> { at, addr } for photos kept in the R2 archive. This is
  // only an index for retention/lookup; the image bytes live in R2 (photostore.js),
  // never here. Small (~a few dozen bytes each), safe for the single-blob state.
  // ── Flagged submissions ─────────────────────────────────────────────────────
  // The app runs client-side checks (OCR match, meter number, plausibility) and
  // sends the result along. Those checks false-positive on genuine phone photos, so
  // they deliberately do NOT hold a payout — but they were also being thrown away,
  // which left the app telling users a submission was "flagged for review" when
  // nothing was recorded and nobody could review anything. Keeping them makes the
  // word true: paid, and visible to an admin afterwards.
  // `extra.hold` ({ utility, meterNo }) makes the flag stop that meter's automatic
  // payouts until it is resolved (index.js readerGap).
  addFlag: (txid, addr, reason, extra = null) => {
    const k = String(txid || "").toLowerCase();
    if (!k) return;
    state.flags[k] = {
      at: Date.now(),
      addr: String(addr || "").toLowerCase(),
      reason: String(reason || "").slice(0, 200),
      ...(extra?.hold ? { hold: { utility: String(extra.hold.utility), meterNo: String(extra.hold.meterNo).toLowerCase() } } : {}),
    };
    // Bound it like the seen-roster: this grows once per flagged payout forever.
    const keys = Object.keys(state.flags);
    if (keys.length > FLAG_MAX) {
      keys.sort((x, y) => (state.flags[x]?.at || 0) - (state.flags[y]?.at || 0));
      for (const k2 of keys.slice(0, keys.length - FLAG_MAX)) delete state.flags[k2];
    }
    persist();
  },
  listFlags: () => Object.entries(state.flags).map(([txid, v]) => ({ txid, ...v })),
  // An unresolved flag that holds this meter's automatic payouts, or null.
  readerHold: (utility, meterNo) => {
    const u = String(utility), m = String(meterNo || "").toLowerCase();
    for (const [txid, v] of Object.entries(state.flags)) {
      if (isMap(v) && !v.resolved && v.hold && v.hold.utility === u && v.hold.meterNo === m) return { txid, ...v };
    }
    return null;
  },
  // The owner, 3 December: "a way to clear flags". A flag the admin has dealt with
  // is marked resolved, not deleted: it leaves the lists and counts, while the
  // record stays (the KYC-reset flag is only raised when none exists for the wallet,
  // so deleting it would bring it straight back). → how many were newly resolved.
  resolveFlags: (txids, by) => {
    let n = 0;
    const at = Date.now();
    for (const id of txids) {
      const k = String(id || "").toLowerCase();
      const v = state.flags[k];
      if (!isMap(v) || v.resolved) continue;
      state.flags[k] = { ...v, resolved: at, resolvedBy: String(by || "").toLowerCase() };
      n++;
    }
    if (n) persist();
    return n;
  },

  addPhoto: (id, addr) => {
    const k = String(id || "").toLowerCase();
    if (!k) return;
    state.photos[k] = { at: Date.now(), addr: String(addr || "").toLowerCase() };
    persist();
  },
  hasPhoto: (id) => Object.prototype.hasOwnProperty.call(state.photos, String(id || "").toLowerCase()),
  // The photos archived for one wallet, newest first (the admin's photo strip).
  photosForWallet: (addr, max = 60) => {
    const a = String(addr || "").toLowerCase();
    return Object.entries(state.photos)
      .filter(([, v]) => isMap(v) && v.addr === a)
      .map(([id, v]) => ({ id, at: v.at || null }))
      .sort((x, y) => (y.at || 0) - (x.at || 0))
      .slice(0, max);
  },
  delPhoto: (id) => {
    const k = String(id || "").toLowerCase();
    if (Object.prototype.hasOwnProperty.call(state.photos, k)) { delete state.photos[k]; persist(); return true; }
    return false;
  },
  // Ids older than maxAgeMs — the retention sweep deletes these from R2 then calls
  // delPhoto on each.
  expiredPhotos: (maxAgeMs) => {
    const cutoff = Date.now() - maxAgeMs;
    return Object.entries(state.photos).filter(([, v]) => (v?.at || 0) < cutoff).map(([k]) => k);
  },

  // True when state is backed by a durable store (not the ephemeral file).
  isDurable: () => USE_REDIS,

  // What each payout WOULD have been at full rates — the demand the weekly budget
  // is spread over (budget.js). One running total per UTC day AND per process:
  // two processes adding to one shared key during a deploy would overwrite each
  // other's sums in a merged write, while a key per process merges cleanly.
  // 14 days kept. The old per-payout list (payLog) is only read until it ages out.
  addPayLog: (full) => {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (!isMap(state.payDays)) state.payDays = {};
    for (const k of Object.keys(state.payDays)) if (now - Date.parse(k.slice(0, 10)) > 14 * 86400000) delete state.payDays[k];
    if (Array.isArray(state.payLog) && state.payLog.length && now - state.payLog[0].t > 14 * 86400000) {
      state.payLog = state.payLog.filter((e) => now - e.t < 14 * 86400000);
    }
    const key = `${day}|${PROCESS_ID}`;
    state.payDays[key] = +((Number(state.payDays[key]) || 0) + (Number(full) || 0)).toFixed(4);
    persist();
  },
  payDays: () => Object.entries(isMap(state.payDays) ? state.payDays : {}).map(([k, sum]) => ({ dayStart: Date.parse(k.slice(0, 10)), sum: Number(sum) || 0 })),
  payLog: () => (Array.isArray(state.payLog) ? state.payLog : []),
  // Photo prints of paid submissions (media.js photoPrint), to spot one meter being
  // photographed for several wallets. 60 days, capped.
  addPrint: (addr, kind, print) => {
    if (!print) return;
    const now = Date.now();
    const list = (Array.isArray(state.prints) ? state.prints : []).filter((e) => now - e.t < 60 * 86400000);
    list.push({ a: String(addr).toLowerCase(), k: kind, p: print, t: now });
    state.prints = list.slice(-8000);
    persist();
  },
  prints: () => (Array.isArray(state.prints) ? state.prints : []),
  takeOnce,
  releaseOnce,
  extendOnce,
  // ── The payout journal (index.js "Payout journal") ──────────────────────────
  // A payout is written here with its transaction id after signing and before it
  // is sent, and removed once it is recorded and confirmed on chain. Whatever is
  // left after a restart is settled from the chain.
  putPayout: (txid, rec) => { if (!isMap(state.payouts)) state.payouts = {}; state.payouts[txid] = rec; persist(); },
  getPayout: (txid) => (isMap(state.payouts) && Object.prototype.hasOwnProperty.call(state.payouts, txid) ? state.payouts[txid] : null),
  delPayout: (txid) => { if (isMap(state.payouts) && Object.prototype.hasOwnProperty.call(state.payouts, txid)) { delete state.payouts[txid]; persist(); } },
  allPayouts: () => Object.entries(isMap(state.payouts) ? state.payouts : {}).map(([txid, r]) => ({ ...r, txid })),
  // A payout for this meter sent but not yet recorded: its result isn't known.
  openPayoutFor: (utility, meterKey) => {
    const k = String(meterKey || "").toLowerCase();
    for (const r of Object.values(isMap(state.payouts) ? state.payouts : {})) {
      if (r && !r.applied && r.utility === utility && r.meterKey === k) return r;
    }
    return null;
  },
  // Admin-set switches that must survive restarts (e.g. who may use this version).
  getSetting: (k) => (isMap(state.settings) && Object.prototype.hasOwnProperty.call(state.settings, k) ? state.settings[k] : undefined),
  setSetting: (k, v) => { if (!isMap(state.settings)) state.settings = {}; state.settings[k] = v; persist(); },
  // False while a durable store failed to load at boot — callers must refuse payouts
  // until it recovers, so anti-farming state is never bypassed or overwritten.
  // loaded: the durable state was read, so writing is safe. ready: also the last
  // save landed — required to PAY, since a payout whose save is lost can be
  // claimed again after a restart. Other writes (admin actions, pairing, ingest)
  // only need loaded: they are lost at worst, and an admin must be able to act
  // while saving is failing.
  loaded: () => !loadError,
  saveOk: () => !saveError,
  // Measured once from what was loaded until the first save measures it again.
  // With Redis: the largest single stored value (core or one part), since that is
  // what has to fit in one request. The file backend writes one value.
  stateBytes: () => USE_REDIS && blobBytes.size
    ? Math.max(...blobBytes.values())
    : (lastBlobBytes || (lastBlobBytes = Buffer.byteLength(JSON.stringify(state)))),
  // Every stored value's size, for /health: which part is growing.
  stateParts: () => (USE_REDIS ? Object.fromEntries(blobBytes) : null),
  // A save stuck for half a minute counts as failing: a payout made now might
  // never be recorded.
  ready: () => !loadError && !saveError && !(writing && Date.now() - writingSince > 30000),

  // Single-use admin certificates: returns true the FIRST time a signature is seen,
  // false on any replay within the TTL. Prunes expired entries on each call so it
  // can't grow unbounded. Makes a captured admin cert non-replayable.
  // At most USED_CERTS_MAX remembered: past that the certificate is refused as "can't
  // check right now" (null), rather than the stored list growing with every request
  // throwaway wallets can sign.
  consumeCert: (sig, ttlMs = 15 * 60 * 1000) => {
    if (!sig) return false;
    const now = Date.now();
    for (const [k, t] of Object.entries(state.usedCerts)) if (now - t > ttlMs) delete state.usedCerts[k];
    if (Object.prototype.hasOwnProperty.call(state.usedCerts, sig)) return false;
    if (Object.keys(state.usedCerts).length >= USED_CERTS_MAX) return null;
    state.usedCerts[sig] = now; persist(); return true;
  },

  // Flush any debounced write immediately (awaitable) — for graceful shutdown.
  flush,

  // ── Carry-over from the testnet state (carryover.js) ────────────────────────
  // Adds what `src` (another state, already read) holds and this one lacks, so
  // testers keep their meters, starting points and reader links on mainnet. Never
  // replaces an entry here: whatever was set up on mainnet itself wins. Grouped so
  // nothing half-arrives: a meter's records come together, and only when nobody
  // owns that meter here; a wallet's links only when it has none here.
  // Payouts, cooldowns, history, roles, flags and settings are not carried over.
  carryOver: (src) => {
    const counts = { meters: 0, links: 0, cloud: 0, readDevices: 0, bans: 0, hashes: 0, prints: 0 };
    const own = (o, k) => isMap(o) && Object.prototype.hasOwnProperty.call(o, k);
    const meterOf = (k) => { const i = k.indexOf(":"); return i < 0 ? ["electric", k] : [k.slice(0, i), k.slice(i + 1)]; };
    for (const [k, owner] of Object.entries(isMap(src.meterOwners) ? src.meterOwners : {})) {
      if (own(state.meterOwners, k) || store.meterOwner(...meterOf(k)) != null) continue;
      // A number that contains, or is contained in, a meter someone owns here would
      // pass that owner's meter-number-on-photo check: not carried.
      if (store.meterOverlapOwner(...meterOf(k), owner) != null) continue;
      state.meterOwners[k] = owner;
      for (const f of METER_FIELDS) if (own(src[f], k)) { if (!isMap(state[f])) state[f] = {}; state[f][k] = src[f][k]; }
      counts.meters++;
    }
    // Reader tokens: only for a wallet that has none here, for a meter it owns here
    // (now). The last payout shown on the reader card is a testnet transaction.
    for (const [token, v] of Object.entries(isMap(src.meterLinks) ? src.meterLinks : {})) {
      const a = String(v?.address || "").toLowerCase();
      if (!a || own(state.meterLinks, token) || store.getLinkByAddress(a)) continue;
      const owner = v.meterNo ? store.meterOwner(v.utility || "electric", String(v.meterNo)) : null;
      if (owner != null && String(owner).toLowerCase() !== a) continue;
      const { lastPayout, ...link } = v; void lastPayout;
      state.meterLinks[token] = link;
      // The reader's last testnet reading is NOT carried: it was measured on testnet
      // and would be paid on mainnet at once. The first mainnet push starts afresh.
      counts.links++;
    }
    // One cloud account, home or metering point per wallet: one already linked to
    // another wallet here is not carried, or one meter would pay two wallets.
    const ACCOUNT_ID = { powerfox: "acct", tibber: "homeId", mojelektro: "usagePoint" };
    for (const f of ["powerfox", "tibber", "mojelektro"]) {
      const idOf = (v) => String(v?.[ACCOUNT_ID[f]] ?? "").toLowerCase();
      for (const [a, v] of Object.entries(isMap(src[f]) ? src[f] : {})) {
        if (own(state[f], a)) continue;
        const id = idOf(v);
        if (id && Object.entries(isMap(state[f]) ? state[f] : {}).some(([b, w]) => b !== a && idOf(w) === id)) continue;
        if (!isMap(state[f])) state[f] = {};
        state[f][a] = v;
        counts.cloud++;
      }
    }
    for (const [k, list] of Object.entries(isMap(src.readDevices) ? src.readDevices : {})) {
      if (!Array.isArray(list)) continue;
      if (!isMap(state.readDevices)) state.readDevices = {};
      const cur = Array.isArray(state.readDevices[k]) ? state.readDevices[k] : [];
      const add = list.filter((a) => !cur.includes(a));
      if (add.length) { state.readDevices[k] = [...cur, ...add].slice(-5); counts.readDevices++; }
    }
    for (const [a, t] of Object.entries(isMap(src.bans) ? src.bans : {})) {
      if (!own(state.bans, a)) { state.bans[a] = t; counts.bans++; }
    }
    // A photo that earned on testnet can't earn again here.
    for (const [h, t] of Object.entries(isMap(src.hashes) ? src.hashes : {})) {
      if (!own(state.hashes, h)) { state.hashes[h] = t; counts.hashes++; }
    }
    if (Array.isArray(src.prints) && src.prints.length) {
      const cur = Array.isArray(state.prints) ? state.prints : [];
      const ids = new Set(cur.map((e) => JSON.stringify(e)));
      const add = src.prints.filter((e) => e && !ids.has(JSON.stringify(e)));
      if (add.length) { state.prints = [...cur, ...add].sort((a, b) => (a.t || 0) - (b.t || 0)).slice(-8000); counts.prints = add.length; }
    }
    persist();
    return counts;
  },
};
// The per-meter records that travel with a carried-over meter (keyed like meterOwners).
const METER_FIELDS = ["readings", "readingAts", "photoAts", "photoOwed", "basisFixed", "rebased", "autoPaid", "meterRegs", "meterMarks"];
