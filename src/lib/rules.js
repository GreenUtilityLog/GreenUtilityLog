import { t } from "../i18n.js";
import { dayKey, nf, subTs } from "./format.js";

// Merge on-chain (authoritative) with local entries that aren't represented there.
// A payout the server sent but had not yet seen in a block is "pending" until the
// chain lists it (then the chain's row replaces it). One that still isn't there
// after PENDING_GIVE_UP_MS never made it — a VeChain transaction expires within
// minutes — and is shown as "failed", not as money earned.
export const PENDING_GIVE_UP_MS = 30 * 60 * 1000;

// What the server says a reading saved, and over how many days: the figure the
// reward is paid on (and that goes on chain). Kept on the row so Progress shows that
// figure: the app can't always work it out itself, as it may not know the previous
// reading (a new phone, a starting reading only the server holds).
export const serverSaving = (data) => ({
  ...(Number.isFinite(Number(data?.savedKwh)) && data?.savedKwh != null ? { savedKwh: Number(data.savedKwh) } : {}),
  ...(Number.isFinite(Number(data?.days)) && Number(data?.days) > 0 ? { days: Number(data.days) } : {}),
});

export function mergeSubs(local, chain) {
  const same = (a, b) =>
    (a.txHash && b.txHash && a.txHash === b.txHash) ||
    (a.type === b.type && String(a.cur) === String(b.cur) && String(a.meterNo) === String(b.meterNo) && a.date === b.date);
  const extras = (local || []).filter(l => !(chain || []).some(c => same(l, c)))
    .map(l => (l.status === "pending" && Date.now() - (l.submittedAt || 0) > PENDING_GIVE_UP_MS ? { ...l, status: "failed" } : l));
  return [...(chain || []), ...extras].sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
}

// What counts as earned: only payouts that are in a block. One rule for every
// total — Progress, the week chart, records and the PDF used to add pending and
// failed payouts while "Total earned" next to them didn't.
export const countsAsPaid = (s) => !!s && s.status !== "pending" && s.status !== "failed" && s.status !== "recorded";

export const paidAmount = (s) => (countsAsPaid(s) ? (parseFloat(s.b3tr) || 0) : 0);

export const earnedTotal = (subs) => (subs || []).reduce((a, s) => a + paidAmount(s), 0);

// Lifted out of checkPlausibility so other code can ask the same question without
// restating the numbers — the smart-meter card needs to know when a jump is beyond
// anything any span could ever allow. MUST match USAGE_BOUNDS on the server.
export const USAGE_RANGES = { electric: { min:0.1, max:80 }, gas: { min:0.01, max:20 }, water: { min:10, max:1000}, solar: { min:0.1, max:60 } };

// Less than the per-day floor over the whole span (0.1 kWh a day for electricity):
// not a saving but a stale or repeated reading, so the server records it without a
// reward. MUST match nearZero in server/verify.js.
export function nearZeroUsage(utilId, usageVal, days = 1) {
  const range = USAGE_RANGES[utilId];
  if (!range || !SAVING_UTILS.has(utilId)) return false;
  const span = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
  return usageVal < range.min * span;
}

export function checkPlausibility(utilId, usageVal, days = 1) {
  const range = USAGE_RANGES[utilId];
  if (!range) return { ok:true };
  // The ceiling stretches with the span, exactly as usageBoundsFor does on the
  // server: eight kWh a day over a week is 56, not 8. Without this the app was the
  // stricter of the two and refused readings the backend would have paid — anyone
  // who doesn't submit daily was blocked by their own client.
  // Not capped at MAX_SPAN_DAYS (that's the savings target): a month between two
  // readings is normal, and capped it was refused for good (server: usageBoundsFor).
  const span = Math.min(Math.max(Number(days) || 1, 1), 400);
  const ceiling = +(range.max * span).toFixed(2);
  // Almost no usage on a saving meter is accepted (the server records it without a
  // reward and flags it — see nearZeroUsage); only for production meters is a tiny-but-
  // nonzero value treated as a typo. High is abnormal either way.
  if (!SAVING_UTILS.has(utilId) && usageVal > 0 && usageVal < range.min) return { ok:false, reason: t("plaus.low", { usage: usageVal, min: range.min }) };
  if (usageVal > ceiling) return { ok:false, reason: t("plaus.high", { usage: usageVal, max: ceiling }), tooHigh:true };
  return { ok:true };
}

// Compares usage PER DAY with the usual per-submission usage (normally a day's).
// Comparing a 5-day total with a 1-day average called every reading after a few days
// away "5x your average" — and each later reading was bigger still. `days` is the
// span this reading covers.
export function checkAnomaly(utilId, usageVal, subs, days = 1) {
  const recent = subs.filter(s=>s.type===utilId).slice(0,14);
  // Only rows with a real prev→cur delta count. Photoless/auto-submit rows store an
  // empty prev, so parseFloat("") = NaN; without this filter a single such row makes
  // avg NaN and silently disables the anomaly gate for the whole utility.
  const deltas = recent.map(s=>parseFloat(s.cur)-parseFloat(s.prev)).filter(Number.isFinite);
  if (deltas.length < 3) return { ok:true, anomaly:false };
  const avg = deltas.reduce((a,d)=>a+d,0)/deltas.length;
  const perDay = usageVal / Math.max(1, Number(days) || 1);
  if (avg > 0 && perDay > avg * 3.5) return { ok:false, anomaly:true, reason:`Usage is ${(perDay/avg).toFixed(1)}x your daily average`, avg };
  return { ok:true, anomaly:false, avg:parseFloat(avg.toFixed(2)) };
}

export const UTILS = [
  { id:"electric", label:"Electric", unit:"kWh", rate:0.61, ph:["3834.8","3847.2"], hint:"Lights, appliances, boiler" },
  // Hidden for now — testing electricity first. Uncomment a line to bring that meter back.
  // Before re-enabling SOLAR: MAX_PAYOUT_PER_SUBMISSION (4 B3TR per submission) applies to
  // production meters too, and solar is rewarded for producing MORE, not less. A good
  // day used to pay around 43; under the cap it pays 6. Decide that deliberately.
  // { id:"gas",      label:"Gas",      unit:"m³",  rate:0.84, ph:["521.4","523.1"],   hint:"Heating & cooking" },
  // { id:"water",    label:"Water",    unit:"L",   rate:0.12, ph:["12320","12450"],    hint:"Household water usage" },
  // { id:"solar",    label:"Solar",    unit:"kWh", rate:0.72, ph:["130.1","142.3"],    hint:"Solar panel output", optional:true },
];

// ── Conservation-based reward (MUST match server/config.js; server/test/app-parity.test.js checks it) ──
// We reward USING LESS, and only that — every B3TR is saved kWh × rate:
//   reward = max(0, benchmark × days - usage) * rate     (consumption meters)
//   reward = usage * rate                                (solar — produced energy)
// USAGE_BENCHMARK is the flat target per day, used from the first submission until
// 7 days of the meter's own use are measured; then the server's own target for the
// meter (OWN_TARGETS below) replaces it. A reading that saves nothing, and a meter's
// first reading (it only sets the starting point), is recorded without a reward.
export const REWARD_BASE     = { electric: 0, gas: 0, water: 0, solar: 0 };

export const USAGE_BENCHMARK = { electric: 8,   gas: 6,   water: 300, solar: 0   };

// Each meter's own target per day, from the server (/wallet/seen → lastReadings[].target):
// 90% of the household's own daily average of the last 30 days, or the flat one above
// while fewer than 7 days are measured (server/config.js targetFor). Filled when the
// server answers; until then, and for a meter it doesn't know, the flat target.
export const OWN_TARGETS = {};

// A target as people say it: 8, not 8.0; 4.5 stays 4.5.
export const nfTarget = (v) => nf(v, Math.abs(Number(v) - Math.round(Number(v))) < 0.05 ? 0 : 1);

// A meter measured at under this much electricity a day most likely shows two
// registers (1.8.1 and 1.8.2) and only one of them is being entered: a lived-in
// home runs at least a fridge, about 1 kWh a day (Discord, 23 December: a meter
// at about 1 kWh a day whose target fell to 0.93). Asked, not assumed: a small
// flat can be this low. `target`: the server's for the meter (/wallet/seen).
export const ONE_REGISTER_HINT_PER_DAY = 1.5;
export function oneRegisterSuspect(target) {
  if (target?.avg == null || target.avg === "") return false;
  const avg = Number(target.avg), days = Number(target.measuredDays);
  return Number.isFinite(avg) && avg >= 0 && avg < ONE_REGISTER_HINT_PER_DAY && days >= 3;
}

export const targetPerDay = (utilId) => {
  const n = Number(OWN_TARGETS[utilId]?.perDay);
  return Number.isFinite(n) && n >= 0 ? n : (USAGE_BENCHMARK[utilId] ?? 0);
};

export const SAVING_UTILS    = new Set(["electric", "gas", "water"]); // solar rewards production

// MUST mirror server/config.js — the preview here and the payout there have to
// agree, or the app promises a number it doesn't deliver.
export const MAX_SPAN_DAYS    = 7;

// Parts of a day count as parts of a day (server: config.js MIN_SPAN_DAYS).
export const MIN_SPAN_DAYS = 1 / 24;

// What this deployment's server enforces. /health → rules replaces these defaults
// (the server's own) as soon as it answers, so a cautious start with a lower cap,
// or a longer cooldown, is also what the app previews and counts down.
// maxPayout is flat, NOT multiplied by the span: claiming daily should beat saving
// a week and claiming once.
// frugalKwhPerDay / frugalPerDay: staying frugal counts too (server: config.js
// frugalBonus) — at or under that much electricity a day, that much B3TR a day on
// top of the saving.
export const RULES = { cooldownMs: 20 * 60 * 60 * 1000, maxPayout: 4, oneReadingPerDay: 1, frugalKwhPerDay: 5, frugalPerDay: 1 };

// The bonus for staying frugal (server: config.js frugalBonus, FRUGAL_MIN_SPAN_DAYS).
export const FRUGAL_MIN_SPAN_DAYS = 0.75;
// Under this a day is an empty house, not a frugal one (server: FRUGAL_FLOOR_PER_DAY).
export const FRUGAL_FLOOR_PER_DAY = { electric: 1 };
export function frugalBonus(utilId, usage, days = 1) {
  const limit = utilId === "electric" ? RULES.frugalKwhPerDay : 0;
  if (!(limit > 0) || !(RULES.frugalPerDay > 0)) return 0;
  const d = Number(days);
  if (!(d >= FRUGAL_MIN_SPAN_DAYS)) return 0;
  const span = Math.min(d, MAX_SPAN_DAYS);
  const u = typeof usage === "number" ? usage : NaN;
  if (!(Number.isFinite(u) && u >= (FRUGAL_FLOOR_PER_DAY[utilId] ?? 0) * span) || u > limit * span) return 0;
  return +(RULES.frugalPerDay * span).toFixed(2);
}

// The calendar day the server counts in (rules.dayTz): one reading per day.
export let DAY_TZ = "Europe/Amsterdam";

export function applyRules(r) {
  let changed = false;
  if (typeof r?.dayTz === "string" && r.dayTz !== DAY_TZ) {
    try { new Intl.DateTimeFormat("en-CA", { timeZone: r.dayTz }); DAY_TZ = r.dayTz; changed = true; } catch { /* not a zone this phone knows */ }
  }
  for (const k of Object.keys(RULES)) {
    const n = Number(r?.[k]);
    if (r?.[k] != null && Number.isFinite(n) && n >= 0 && RULES[k] !== n) { RULES[k] = n; changed = true; }
  }
  return changed;
}

// The first moment of the next calendar day after `ms`, in DAY_TZ — as the server
// works it out (server/config.js nextDayStartAfter).
export function nextDayStartAfter(ms) {
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: DAY_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const parts = (t) => { const o = {}; for (const p of f.formatToParts(new Date(t))) o[p.type] = Number(p.value); return o; };
    const p = parts(ms);
    const midnightUtc = Date.UTC(p.year, p.month - 1, p.day + 1);
    const offsetAt = (t) => { const q = parts(t); return Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second) - Math.floor(t / 1000) * 1000; };
    return midnightUtc - offsetAt(midnightUtc - offsetAt(ms));
  } catch { return 0; }
}

// When the next reading may come after one at `last`: the wait, and the next
// calendar day — never two readings on one day (the owner, 21 December).
export function nextReadingAt(last) {
  if (!last) return 0;
  const after = last + RULES.cooldownMs;
  return RULES.oneReadingPerDay ? Math.max(after, nextDayStartAfter(last)) : after;
}

// Down to the cent, with a hair of slack: 0.57 is 0.5699999… in binary and would
// otherwise show as 0.56 (the server rounds the same way).
export const floor2 = (n) => Math.floor(n * 100 + 1e-6) / 100;

// Days this reading covers, clamped to [1, MAX_SPAN_DAYS]. The target stretches with
// it, so a reading taken after five days is judged against five days of allowance
// instead of one — which is what made an efficient five-day reading pay the floor.
export function spanDays(msSinceLastReading) {
  const d = Number(msSinceLastReading) / 86400000;
  if (!Number.isFinite(d)) return 1;
  return Math.min(Math.max(d, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
}

// The saving the submit screen shows, from the same unrounded target as the
// reward. It took the target rounded to 0.1 first: a target of 0.93 kWh became
// 0.9, so 0.88 kWh used read as "0.0 kWh saved" next to +0.03 B3TR (Discord,
// 23 December), and a saving under 0.05 kWh could read as "no saving, no reward"
// next to an amount. Under 1, two decimals, so a small target and saving show.
export function previewSaving(perDay, span, usage) {
  const target = Math.max(0, Number(perDay) * Number(span)) || 0;
  const saved = Math.max(0, target - (Number(usage) || 0));
  const digits = (v) => (v > 0 && v < 1 ? 2 : 1);
  return { target, saved, targetDigits: digits(target), savedDigits: digits(saved) };
}

export function computeReward(utilId, usage, days = 1, perDay = targetPerDay(utilId)) {
  const u = UTILS.find(x => x.id === utilId) || {};
  const span = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
  const base = REWARD_BASE[utilId] ?? 0;
  const rate = u.rate ?? 0;
  let amount;
  if (SAVING_UTILS.has(utilId)) {
    const saved = Math.max(0, perDay * span - usage);
    amount = base + saved * rate + frugalBonus(utilId, usage, span);
  } else {
    amount = base + Math.max(0, usage) * rate;
  }
  return parseFloat(Math.min(amount, RULES.maxPayout).toFixed(2));
}

// The app's own levels, by the number of DAYS a reading was sent in (not by B3TR:
// the reward per kWh moves with the weekly budget, the habit doesn't). Days, not
// readings: someone with four meters (electricity, gas, water, solar) climbs no
// faster than someone with one. One ladder for every kind of meter: a drop (water),
// a spark (electricity), a flame (gas), a sunbeam (solar), up to a green power plant.
// Nothing like the VeBetterDAO GM NFT's planets (the old B3TR tiers had a "Moon" on
// both). Hard on purpose: a reading every day is about 7 weeks to Spark and nearly
// three years to the top. A day counts when a reading that day didn't fail: one
// recorded without a reward was still sent in.
export const LEVELS = [
  // `icon` is kept for texts that name a level; the screens draw `line` in `tint`.
  { key: "drop",    icon: "💧", line: "drop",  tint: "blue",   min: 0 },
  { key: "spark",   icon: "⚡", line: "bolt",  tint: "amber",  min: 50 },
  { key: "flame",   icon: "🔥", line: "flame", tint: "orange", min: 200 },
  { key: "sunbeam", icon: "☀️", line: "sun",   tint: "amber",  min: 500 },
  { key: "plant",   icon: "🌍", line: "globe", tint: "green",  min: 1000 },
];

export const countReadings = (subs) => (subs || []).filter((s) => s.type !== "eco" && s.status !== "failed").length;

// Days with at least one reading that counts, whatever the number of meters.
export const countReadingDays = (subs) => new Set((subs || [])
  .filter((s) => s.type !== "eco" && s.status !== "failed")
  .map((s) => s.date || (s.submittedAt ? dayKey(new Date(s.submittedAt)) : ""))
  .filter(Boolean)).size;

// { level, next, n, toGo, pct } for this many readings.
export function levelFor(n) {
  let i = 0;
  while (i + 1 < LEVELS.length && n >= LEVELS[i + 1].min) i++;
  const level = LEVELS[i], next = LEVELS[i + 1] || null;
  // Floor, not round: 100% only once the level is actually reached.
  const pct = next ? Math.min(100, Math.floor(((n - level.min) / (next.min - level.min)) * 100)) : 100;
  return { level, next, n, toGo: next ? next.min - n : 0, pct };
}

export const levelName = (l) => t(`lvl.${l.key}`);

export function computeStreak(subs){
  if (!subs || !subs.length) return 0;
  // The same readings the levels count: not a failed payout, not an old eco row.
  const days = new Set(subs.filter((s) => s.type !== "eco" && s.status !== "failed").map(s => s.date));
  const d = new Date();
  if (!days.has(dayKey(d))) { d.setDate(d.getDate() - 1); if (!days.has(dayKey(d))) return 0; }
  let streak = 0;
  while (days.has(dayKey(d))) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}

export function computeSecurityScore({ ocrMatched, ocrFailed, ocrConfidence, plausible, anomaly, hashOk, fileOk, screenshotOk }) {
  let score = 100;
  if (!hashOk)       score -= 50;
  if (!fileOk)       score -= 20;
  if (!screenshotOk) score -= 25;
  if (ocrFailed)     score -= 15;            // couldn't read — soft penalty, not a free pass
  else if (!ocrMatched) score -= 30;
  if (!plausible)    score -= 40;
  if (anomaly)       score -= 30;
  if (ocrConfidence > 0 && ocrConfidence < 50) score -= 10;
  return Math.max(0, Math.round(score));
}

// CO2e grams avoided per unit saved — mirrors the server's on-chain impact model.
export const CO2_PER_UNIT_UI = { electric: 400, gas: 1900, water: 0.34, solar: 400 };

export const ECO_CO2_PER_CLAIM = 200;   // grams per eco-mode run (≈0.5 kWh saved)

export const ECO_KWH_PER_CLAIM = 0.5;

// part: "impact" = only the three impact tiles, "charts" = only the charts below
// them (both used inside Progress); none = the whole screen.
// Impact, the same model as the on-chain proofs: each reading against the target
// over the days since that meter's previous reading. Shared by the Progress charts
// and the climate badge, so both show the same number.
export function impactOf(subs) {
  const usageOf = (s) => { const u = parseFloat(s.cur) - parseFloat(s.prev); return Number.isFinite(u) && u > 0 ? +u.toFixed(2) : 0; };
  // Failed payouts saved nothing on record: they don't count (the cards below leave them out too).
  const meterSubs = subs.filter(s => s.type !== "eco" && s.status !== "failed" && usageOf(s) > 0);
  const ecoSubs   = subs.filter(s => s.type === "eco");

  // Each reading is judged against the target over the days since that meter's
  // previous reading, exactly like the reward (and the on-chain proof). A meter's
  // first reading is its starting point and saves nothing. It used to be one day's
  // target for every reading, so anyone who didn't log daily saw too little saved.
  const spanOfSub = new Map();
  {
    const lastOf = {};
    const ordered = subs.filter(s => s.type !== "eco" && s.status !== "failed").sort((a, b) => subTs(a) - subTs(b));
    for (const s of ordered) {
      const k = `${s.type}:${String(s.meterNo || "").toLowerCase()}`;
      // The server's span when it gave one (it knows the previous reading even when
      // this phone doesn't); otherwise the time since this meter's previous row here.
      // A row with no earlier row here and no saving is taken as the meter's first
      // reading (the server once sent days: 1 for those): no span, as before.
      const serverDays = Number(s.days) > 0 && (lastOf[k] || Number(s.savedKwh) > 0) ? Number(s.days) : 0;
      spanOfSub.set(s, serverDays || (lastOf[k] ? spanDays(subTs(s) - subTs(lastOf[k])) : null));
      lastOf[k] = s;
    }
  }
  let co2g = ecoSubs.length * ECO_CO2_PER_CLAIM, kwhSaved = ecoSubs.length * ECO_KWH_PER_CLAIM;
  const savedOfSub = new Map(); // each electricity reading's saving, for the period chart and the outlook
  for (const s of meterSubs) {
    const bench = USAGE_BENCHMARK[s.type] ?? 0;
    if (SAVING_UTILS.has(s.type)) {
      const span = spanOfSub.get(s);
      // The saving the server paid on, when it said; else worked out here.
      const known = typeof s.savedKwh === "number" && Number.isFinite(s.savedKwh);
      if (!known && span == null) continue;
      const saved = known ? Math.max(0, s.savedKwh) : Math.max(0, bench * span - usageOf(s));
      co2g += saved * (CO2_PER_UNIT_UI[s.type] || 0);
      if (s.type === "electric") { kwhSaved += saved; savedOfSub.set(s, saved); }
    } else if (s.type === "solar") {
      co2g += usageOf(s) * CO2_PER_UNIT_UI.solar;
      kwhSaved += usageOf(s);
    }
  }
  return { usageOf, meterSubs, ecoSubs, spanOfSub, savedOfSub, co2g, kwhSaved };
}
