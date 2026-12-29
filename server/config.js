// ── Reward-distributor service config ────────────────────────────────────────
// Mirrors the frontend's network/contract/rate settings. Override anything via
// environment variables (.env). Defaults target VeChain testnet.

export const NETWORK = process.env.NETWORK || "testnet";

const NODES = {
  mainnet: "https://mainnet.vechain.org",
  testnet: "https://testnet.vechain.org",
};
export const NODE_URL = process.env.NODE_URL || NODES[NETWORK] || NODES.testnet;

// VeBetterPassport and XAllocation* addresses taken from VeChain Kit's own network config
// (packages/vechain-kit/src/config/{testnet,mainnet}.ts). The X2Earn addresses in
// that same file match the two below exactly, which is what corroborates it.
const CONTRACTS_BY_NET = {
  mainnet: {
    X2EarnRewardsPool: "0x6Bee7DDab6c99d5B2Af0554EaEA484CE18F52631",
    X2EarnApps:        "0x8392B7CCc763dB03b47afcD8E8f5e24F9cf0554D",
    VeBetterPassport:  "0x35a267671d8EDD607B2056A9a13E7ba7CF53c8b3",
    XAllocationVoting: "0x89A00Bb0947a30FF95BEeF77a66AEdE3842Fe5B7",
    XAllocationPool:   "0x4191776F05f4bE4848d3f4d587345078B439C7d3",
    // VeBetterDAO's Galaxy Member (GM) NFT, as in @vechain/vebetterdao-contracts.
    GalaxyMember:      "0x93B8cD34A7Fc4f53271b9011161F7A2B5fEA9D1F",
    // Records which GM NFT voted in which round (from @vechain/vechain-kit's config).
    VoterRewards:      "0x838A33AF756a6366f93e201423E1425f67eC0Fa7",
  },
  testnet: {
    X2EarnRewardsPool: "0x2d2a2207c68a46fc79325d7718e639d1047b0d8b",
    X2EarnApps:        "0x0b54a094b877a25bdc95b4431eaa1e2206b1ddfe",
    VeBetterPassport:  "0x592c756df7a5d39de1735030e8b9c18b7417e6c4",
    XAllocationVoting: "0x8800592c463f0b21ae08732559ee8e146db1d7b2",
    XAllocationPool:   "0x6f7b4bc19b4dc99005b473b9c45ce2815bbe7533",
    GalaxyMember:      "0x38a59fa7fd7039884465a0ff285b8c4b6fe394ca",
    VoterRewards:      "0x851ef91801899a4e7e4a3174a9300b3e20c957e8",
  },
};
export const CONTRACTS = CONTRACTS_BY_NET[NETWORK] || CONTRACTS_BY_NET.testnet;

// VeBetterDAO app id (bytes32). Defaults to the Green Utility Log app.
export const APP_ID =
  process.env.APP_ID ||
  "0x489c6c122157f3b1072c2565b0eb6cb734564e84d14c80b1a12e6834a075f71e";

export const APP_VERSION = "1.3.0";

// Reward rate per unit — MUST match the frontend UTILS rates.
// For consumption meters this is the B3TR earned per unit SAVED below the
// benchmark (see below); for solar it's per unit produced.
// Electricity: 1 kWh saved is 1 B3TR (the owner, 26 December; 0.61 before). The pot
// takes in far more a week than is paid out, and budget.js scales down if it doesn't.
export const RATES = { electric: 1, gas: 0.84, water: 0.12, solar: 0.72 };

// A utility name straight from a request is looked up in plain objects, where
// "constructor", "toString" and "__proto__" also "exist": RATES["constructor"] is
// a function, and the bounds lookup after it threw and took the process down. So
// names are checked as OWN keys only.
export const isUtility = (u) => typeof u === "string" && Object.prototype.hasOwnProperty.call(RATES, u);
// What this deployment actually pays for. The app offers electricity only; the
// rates for gas, water and solar are kept for later, but a request for them is
// refused here — otherwise one meter could be claimed once per utility per day by
// anyone calling the API directly.
export const ENABLED_UTILITIES = new Set(
  String(process.env.ENABLED_UTILITIES || "electric").split(",").map((s) => s.trim().toLowerCase()).filter(isUtility),
);
export const isEnabledUtility = (u) => isUtility(u) && ENABLED_UTILITIES.has(u);
// A utility from a request: an enabled one, or the fallback.
export const pickUtility = (raw, fallback = "electric") => {
  const u = String(raw || "").trim().toLowerCase();
  return isEnabledUtility(u) ? u : fallback;
};
// Admin tools may address any known utility (e.g. to inspect old data).
export const pickAnyUtility = (raw, fallback = "electric") => {
  const u = String(raw || "").trim().toLowerCase();
  return isUtility(u) ? u : fallback;
};
export const UNITS = { electric: "kWh", gas: "m³", water: "L", solar: "kWh" };

// ── Conservation-based reward ────────────────────────────────────────────────
// We reward USING LESS, and only that: every B3TR paid is kWh saved × rate.
//   saved_kWh = max(0, benchmark × days - usage)       (consumption meters)
//   reward    = saved_kWh × rate                       (capped per submission)
// where `usage` is the metered consumption since the last recorded reading
// (current - previous) and `days` the span it covers. Solar would be rewarded for
// production instead (usage × rate); it is not enabled.
//
// There is no fixed amount for submitting a reading. A reading that saves nothing
// (the first one, which only sets the starting point, or one above the benchmark)
// is recorded — it becomes the starting point for the next — and pays nothing.
//
// USAGE_BENCHMARK is the flat target per day: what a meter is judged against while
// fewer than 7 days of its own use are measured. After that, its own target takes
// over (targetFor below: 90% of its own 30-day average, capped), since the grant
// review of 11 December 2026. MUST match the frontend.
export const REWARD_BASE     = { electric: 0, gas: 0, water: 0, solar: 0 };
export const USAGE_BENCHMARK = { electric: 8,   gas: 6,   water: 300, solar: 0   };
// Solar is rewarded for production (more is better); everything else for saving.
export const SAVING_UTILS = new Set(["electric", "gas", "water"]);

// Hard per-payout ceiling (B3TR). A stateless sanity bound enforced in verify.js
// so no single submission can ever sign an absurd amount. Covers the legitimate
// max (solar ≈ 0.2 + 60*0.72 ≈ 43) with headroom. Override via env for mainnet.
export const MAX_REWARD = Number(process.env.MAX_REWARD || 50);

// Reward amount for a single reading, given the utility and its usage.
// A reading covers the days since the previous one, so the benchmark it is judged
// against has to cover the same span. Without this a tester who used 9 kWh over five
// days — 1.8 a day, genuinely efficient — was measured against a one-day target of 8
// and paid the floor, while the same consumption submitted daily paid 99x more.
//
// MAX_SPAN_DAYS bounds how far the target can stretch, so a long silence can't mint a
// huge payout.
export const MAX_SPAN_DAYS     = Number(process.env.MAX_SPAN_DAYS || 7);
// A reading within a day of the last one covers that part of a day, not a whole
// one: counted as a full day, claiming every 20 hours (the cooldown) earned a 9.6 kWh
// a day allowance instead of 8. One hour is the smallest span counted.
export const MIN_SPAN_DAYS     = 1 / 24;

// The most a single submission can ever pay, whatever span it covers. Deliberately
// NOT multiplied by the span, unlike the target: saving the same amount and claiming
// it once a week should be worth less than claiming it every day. With the 20-hour
// cooldown that makes daily the best anyone can do, and worth about seven times a
// weekly claim.
//
// The TARGET still stretches with the span, so nobody is judged against a one-day
// benchmark for a week of consumption — that was a real complaint and the fix stands.
// Only the ceiling on what comes out is flat.
export const MAX_PAYOUT_PER_SUBMISSION = Number(process.env.MAX_PAYOUT_PER_SUBMISSION || 4);

// Days a submission covers, in parts of a day, clamped to [MIN_SPAN_DAYS,
// MAX_SPAN_DAYS]. An unknown gap (a first submission, or a meter whose last reading
// predates this being recorded) counts as one day.
export function spanDays(msSinceLastReading) {
  const d = Number(msSinceLastReading) / 86400000;
  if (!Number.isFinite(d)) return 1;
  return Math.min(Math.max(d, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
}

// ── The household's own target (grant review, 11 December 2026) ──────────────
// A flat 8 kWh a day let a one-person flat earn for doing nothing and left a heat
// pump or an EV no chance. One rule instead: each household earns, per day, for
// every unit it stays below 90% of its own daily average of the last 30 days. The
// first 7 measured days (while that average builds up) keep the flat target —
// 14 until 22 December: a household above 8 kWh a day (heat pump, EV, winter)
// earned nothing for two weeks and could give up before its own target came.
// The average is capped (a quarter of the plausible daily maximum: 20 kWh for
// electricity), so using extra on purpose to raise it can't lift it without limit
// and earns nothing while it lasts. The average follows the household, so seasons
// follow too (a few weeks late).
export const OWN_WINDOW_DAYS = Number(process.env.OWN_WINDOW_DAYS || 30);
export const OWN_MIN_DAYS    = Number(process.env.OWN_MIN_DAYS || 7);
export const OWN_MARGIN      = 0.9;
export const ownCapPerDay = (utility) => (USAGE_BOUNDS[utility]?.[1] ?? 0) / 4;
// `samples`: this meter's earlier rewarded-or-recorded readings as { t, usage, days }
// (usage over `days` real days, ending at time t). → { perDay, personal, measuredDays, avg }.
export function targetFor(utility, samples = [], now = Date.now()) {
  const flat = USAGE_BENCHMARK[utility] ?? 0;
  if (!SAVING_UTILS.has(utility)) return { perDay: flat, personal: false, measuredDays: 0, avg: null };
  const from = now - OWN_WINDOW_DAYS * 86400000;
  let used = 0, days = 0;
  for (const x of Array.isArray(samples) ? samples : []) {
    if (!(x && x.t >= from && x.t <= now && x.days > 0 && x.usage >= 0)) continue;
    used += Number(x.usage); days += Number(x.days);
  }
  const measuredDays = +days.toFixed(2);
  if (days < OWN_MIN_DAYS) return { perDay: flat, personal: false, measuredDays, avg: days > 0 ? +(used / days).toFixed(2) : null };
  const avg = used / days;
  const perDay = +(Math.min(avg, ownCapPerDay(utility)) * OWN_MARGIN).toFixed(3);
  return { perDay, personal: true, measuredDays, avg: +avg.toFixed(2) };
}

// ── Staying frugal counts too (the owner, 23 December; 1 → 2 a day on 29 December) ──
// The own target is 90% of a household's own average, so a household that is
// already frugal (3 kWh a day, against about 7 for an average Dutch home) has
// almost nothing left to save and earned next to nothing. Every household that
// stays at or under FRUGAL_PER_DAY a day now gets FRUGAL_B3TR_PER_DAY on top of
// what it saved, per day the reading covers — the same rule for everyone, inside
// the same flat ceiling per reading. Only over at least FRUGAL_MIN_SPAN_DAYS (a
// few hours, a night, use far less than a day's share), and not under
// FRUGAL_FLOOR_PER_DAY: a home that is lived in runs at least a fridge (about
// 1 kWh a day). Less is an empty house — a holiday home, a meter nobody lives
// behind — which would otherwise earn every day for doing nothing.
export const FRUGAL_PER_DAY      = { electric: Number(process.env.FRUGAL_KWH_PER_DAY || 5) };
export const FRUGAL_B3TR_PER_DAY = Number(process.env.FRUGAL_B3TR_PER_DAY || 2);
export const FRUGAL_MIN_SPAN_DAYS = 0.75;
export const FRUGAL_FLOOR_PER_DAY = { electric: 1 };
// The bonus for `usage` over `days` (the span, clamped as in computeReward): B3TR.
export function frugalBonus(utility, usage, days = 1) {
  const limit = Number(FRUGAL_PER_DAY[utility]);
  if (!(limit > 0) || !(FRUGAL_B3TR_PER_DAY > 0) || !SAVING_UTILS.has(utility)) return 0;
  const d = Number(days);
  if (!(d >= FRUGAL_MIN_SPAN_DAYS)) return 0;
  const span = Math.min(d, MAX_SPAN_DAYS);
  const u = typeof usage === "number" ? usage : NaN;
  if (!(Number.isFinite(u) && u >= (FRUGAL_FLOOR_PER_DAY[utility] ?? 0) * span) || u > limit * span) return 0;
  return +(FRUGAL_B3TR_PER_DAY * span).toFixed(2);
}

// `perDay`: the target per day for this meter (targetFor); the flat one without it.
export function computeReward(utility, usage, days = 1, perDay = null) {
  const span = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
  const base = REWARD_BASE[utility] ?? 0;
  const rate = RATES[utility] ?? 0;
  let amount;
  if (SAVING_UTILS.has(utility)) {
    const target = Number.isFinite(Number(perDay)) && perDay != null ? Number(perDay) : (USAGE_BENCHMARK[utility] ?? 0);
    const saved = Math.max(0, target * span - usage);
    amount = base + saved * rate + frugalBonus(utility, usage, span);
  } else {
    // solar / production meters: reward the clean energy produced
    amount = base + Math.max(0, usage) * rate;
  }
  // Flat ceiling, not scaled by the span: see MAX_PAYOUT_PER_SUBMISSION. Capped
  // rather than refused, so a week's honest saving still pays the maximum instead
  // of erroring out.
  return +Math.min(amount, MAX_PAYOUT_PER_SUBMISSION).toFixed(2);
}

// Plausible usage grows with the span as well — otherwise a perfectly normal
// fortnight's consumption is rejected as "outside the plausible range". NOT capped at
// MAX_SPAN_DAYS: that cap is for the savings target. Capped here it made 30 days of
// normal use "implausible", and since every later reading is higher still, the meter
// was refused for good. A long gap simply pays nothing (the target stops at a week).
export const MAX_BOUNDS_DAYS = 400;
export function usageBoundsFor(utility, days = 1) {
  const span = Math.min(Math.max(Number(days) || 1, 1), MAX_BOUNDS_DAYS);
  const [lo, hi] = USAGE_BOUNDS[utility] || [0, Infinity];
  return [lo, hi * span];
}

// Plausible usage bounds per utility — MUST match the frontend checkPlausibility
// RANGES, otherwise a reading can pass on the client and then be rejected here.
export const USAGE_BOUNDS = {
  electric: [0.1, 80],
  gas:      [0.01, 20],
  water:    [10, 1000],
  solar:    [0.1, 60],
};

// Minimum gap between paid submissions for the same wallet+utility (default 20h,
// matching the in-app "fresh photo every 20 hours" rule).
export const COOLDOWN_MS = Number(process.env.COOLDOWN_MS || 20 * 60 * 60 * 1000);

// And at most one reading per calendar day (the owner, 21 December: "two readings
// on one day can never happen"). The 20 h alone let one in at 00:30 and the next at
// 21:00 the same day; an automatic reader sending the moment the wait ended did so
// every five days. The day is the Dutch one (DAY_TZ) for everyone. Off where the
// cooldown is off (tests), unless ONE_READING_PER_DAY says otherwise.
export const DAY_TZ = (() => {
  const tz = String(process.env.DAY_TZ || "").trim() || "Europe/Amsterdam";
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return tz; }
  catch { console.error(`[config] DAY_TZ="${tz}" is not a time zone — using Europe/Amsterdam`); return "Europe/Amsterdam"; }
})();
export const ONE_READING_PER_DAY = process.env.ONE_READING_PER_DAY != null && String(process.env.ONE_READING_PER_DAY).trim() !== ""
  ? !/^(off|0|false|no)$/i.test(String(process.env.ONE_READING_PER_DAY).trim())
  : COOLDOWN_MS > 0;
const dayParts = (() => {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: DAY_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  return (ms) => { const o = {}; for (const p of f.formatToParts(new Date(ms))) o[p.type] = Number(p.value); return o; };
})();
// The calendar day `ms` falls on, in DAY_TZ ("2026-12-21").
export function dayKeyAt(ms) {
  const p = dayParts(ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
// The first moment of the next calendar day after `ms`, in DAY_TZ. The clock's
// offset is read at that midnight itself, so a summer-time change in between
// (at 02:00 or 03:00) doesn't put it an hour off.
export function nextDayStartAfter(ms) {
  const p = dayParts(ms);
  const midnightUtc = Date.UTC(p.year, p.month - 1, p.day + 1);
  const offsetAt = (t) => { const q = dayParts(t); return Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second) - Math.floor(t / 1000) * 1000; };
  let t = midnightUtc - offsetAt(ms);
  t = midnightUtc - offsetAt(t);
  return t;
}
// When the next reading may come after one at `last` (0: none yet): the cooldown
// has run, and it is another calendar day.
export function nextReadingAt(last, wait = COOLDOWN_MS) {
  if (!last) return 0;
  const after = last + wait;
  return ONE_READING_PER_DAY ? Math.max(after, nextDayStartAfter(last)) : after;
}

export const PORT = Number(process.env.PORT || 8787);

// CORS — lock the API to your frontend origin(s). Comma-separate to allow more
// than one (e.g. your github.io page + a custom domain). Defaults to "*" (open)
// for first-run convenience; set ALLOWED_ORIGIN in production.
export const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
export const ALLOWED_ORIGINS = ALLOWED_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);

// Ban list — wallet addresses that may never claim. Comma-separated, case-
// insensitive. Leave empty to ban no one.
export const BANNED_ADDRESSES = new Set(
  (process.env.BANNED_ADDRESSES || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
);
export const isBanned = (addr) => BANNED_ADDRESSES.has(String(addr || "").toLowerCase());

// Access passes — the main defence against one person farming with many wallets.
// Only wallets with a pass (issued by an admin) or a VeBetterDAO passport that
// counts them as a person (PASSPORT_GRANTS_ACCESS) are PAID; everyone can still
// open the app, connect and submit. ON by default: a fresh wallet costs nothing to
// make, so without a gate every other limit here is per-wallet and multiplies.
// The first boot with it on grandfathers every wallet that already has a meter,
// a reader or an eco claim, so nobody who was earning is cut off.
// REQUIRE_PASS=false switches it off.
export const REQUIRE_PASS = !/^(0|false|no|off)$/i.test(String(process.env.REQUIRE_PASS || "").trim());

// Who may use this version until an admin sets it in the admin panel:
// "gm" = wallets with a VeBetterDAO Galaxy Member NFT AND a VeBetterDAO Passport that
// counts them as a person (the owner's rule for mainnet); "roles" = wallets with a
// role; "everyone". Mainnet starts on "gm", testnet as REQUIRE_PASS says.
// An automatic reading is the reader's word. After the first photo a script could
// push "baseline + a little" every day and be paid the maximum for ever. So a photo
// is needed every so often to keep automatic payouts going: a photo can't be lower
// than what was paid, so pushed numbers that ran ahead of the real meter are caught
// the moment the photo is taken. 0 switches it off.
export const AUTO_PHOTO_EVERY_MS = Number(process.env.AUTO_PHOTO_EVERY_DAYS || 30) * 86400000; // 30 days since 11 December (grant review: self-built readers are software the user controls); was 90

export const ACCESS_MODES = ["gm", "roles", "everyone"];
export function defaultAccess(network = NETWORK, requirePass = REQUIRE_PASS) {
  if (network === "mainnet") return "gm";
  return requirePass ? "roles" : "everyone";
}
// A wallet VeBetterDAO's passport considers a person needs no pass: that is the
// ecosystem's own sybil check, and real VeBetter users get in without waiting.
// Off by default on mainnet: a passport can be delegated from wallet to wallet, so
// one person could bring several in one after the other; there an admin's pass is
// the way in unless PASSPORT_GRANTS_ACCESS=true is set on purpose.
const passportRaw = String(process.env.PASSPORT_GRANTS_ACCESS || "").trim();
export const PASSPORT_GRANTS_ACCESS = passportRaw
  ? !/^(0|false|no|off)$/i.test(passportRaw)
  : NETWORK !== "mainnet";

// Cloudflare Turnstile (anti-bot captcha). Set TURNSTILE_SECRET to require a
// valid captcha token on /reward; leave empty to disable the check.
export const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || "";

// Opt-in server-side OCR (tesseract.js). Off by default — the photo hash dedupe
// and image sanity checks run regardless; OCR additionally checks the reading
// is visible in the photo. Enable with OCR_ENABLED=true (needs the optional
// tesseract.js dependency installed).
export const OCR_ENABLED = String(process.env.OCR_ENABLED || "").toLowerCase() === "true";

// Google Cloud Vision API key — when set, the /ocr endpoint reads meter photos via
// Vision (far more accurate than in-browser OCR). Get one in Google Cloud →
// "Credentials" → API key, with the Cloud Vision API enabled. First 1000 images a
// month are free. Leave empty to disable the endpoint (the app falls back to
// in-browser OCR).
export const GOOGLE_VISION_API_KEY = process.env.GOOGLE_VISION_API_KEY || "";

// ── Roboflow (meter-trained model) ───────────────────────────────────────────
// A model trained specifically on meter displays — usually reads them better than
// generic OCR. Create a free account, find the model on Roboflow Universe, and set
// ROBOFLOW_MODEL to "project/version" (e.g. "ocr-meter-reading/3") + your API key.
export const ROBOFLOW_API_KEY = process.env.ROBOFLOW_API_KEY || "";
export const ROBOFLOW_MODEL   = process.env.ROBOFLOW_MODEL || "ocr-meter-reading/1"; // "project/version"

// ── Custom OCR service (self-hosted) ─────────────────────────────────────────
// URL of your own OCR HTTP service (e.g. the YOLOv8 + OCR FastAPI pipeline). It is
// POSTed { image } (base64) and should return { text } and/or { numbers: [...] }.
// Host the model yourself; this just forwards to it.
export const CUSTOM_OCR_URL = process.env.CUSTOM_OCR_URL || "";

// Order to try the OCR providers in; the first that returns a result wins. Any not
// configured are skipped, and the app falls back to in-browser OCR if all miss.
// "claude" reads the meter with Claude vision and needs only ANTHROPIC_API_KEY —
// the same key that enables the AI photo-authenticity check.
export const OCR_PROVIDER_ORDER = (process.env.OCR_PROVIDER_ORDER || "roboflow,custom,vision,claude")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
