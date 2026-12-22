// ── Server-side submission verification ──────────────────────────────────────
// The frontend's photo/OCR checks are a UX pre-filter and can be bypassed, so
// every payout is re-validated here. The reward AMOUNT is always recomputed on
// the server — a client-sent amount is never trusted.

import { UNITS, isEnabledUtility, nextReadingAt, computeReward, usageBoundsFor, spanDays, MAX_REWARD, SAVING_UTILS, MAX_SPAN_DAYS, MIN_SPAN_DAYS, targetFor } from "./config.js";
import { store } from "./store.js";

const isAddress = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
// A meter number as printed on a meter or a bill: at most 40 characters, no
// control characters. Long enough for an 18-digit EAN with a prefix; short enough
// that it can't be used to grow the stored state. Which characters is left open:
// meters already registered must keep working.
export const validMeterNo = (m) => (typeof m === "string" || typeof m === "number")
  && /^[^\p{C}]{1,40}$/u.test(String(m).trim());

// `opts.readAt` (server code only, never the request body): when the meter showed
// this value, for a source that reports late. The span is measured to then, and a
// reading no newer than the last one recorded is refused. Without it: now.
export function validateSubmission(body, opts = {}) {
  const { utility, reading, prevRead, meterNo, address } = body || {};
  // Never later than now: a clock ahead would stretch the span.
  const readAt = Number.isFinite(opts.readAt) ? Math.min(opts.readAt, Date.now()) : null;

  if (!isAddress(address)) return { ok: false, error: "invalid wallet address" };
  if (!isEnabledUtility(utility)) return { ok: false, error: "this utility isn't available" };
  if (!meterNo || !String(meterNo).trim()) return { ok: false, error: "meter number is required" };

  const addr = address.toLowerCase();
  const meterKey = String(meterNo).trim().toLowerCase();

  // A meter number belongs to one wallet (first to use it). This stops the same
  // physical meter being farmed from several accounts.
  const owner = store.meterOwner(utility, meterKey);
  if (owner && owner !== addr) return { ok: false, error: "this meter is registered to another wallet" };
  if (!owner && store.meterOverlapOwner(utility, meterKey, addr)) {
    return { ok: false, error: "this meter number overlaps one registered to another wallet — check the full number on your meter" };
  }

  // Number(), not parseFloat(): "1000x" is not a reading.
  const r = typeof reading === "number" || typeof reading === "string" ? Number(reading) : NaN;
  if (!Number.isFinite(r)) return { ok: false, error: "invalid reading" };

  // Compute usage from the LAST reading the server recorded for this meter, not
  // the client-sent prevRead — that way a baseline can't be lowered to inflate
  // the delta. The first ever submission falls back to the supplied baseline.
  const last = store.lastReading(utility, meterKey);
  let prev;
  if (last != null) {
    prev = last;
  } else {
    prev = parseFloat(prevRead);
    if (!Number.isFinite(prev)) return { ok: false, error: "invalid baseline reading" };
  }
  // A meter never runs backwards, so a LOWER reading is rejected. An EQUAL
  // reading (zero consumption) is valid — it's the best conservation outcome and
  // earns the maximum reward.
  if (r < prev) return { ok: false, error: `current reading (${r}) can't be lower than the last recorded reading (${prev})` };

  const usage = +(r - prev).toFixed(2);

  // How many days this reading covers, from the timestamp of the last paid reading
  // for THIS meter (not the wallet cooldown, which would be wrong for a wallet with
  // two meters on the same utility). Unknown — a first submission, or a meter last
  // read before we recorded timestamps — counts as one day, i.e. the old behaviour.
  const lastAt = store.lastReadingAt(utility, meterKey);
  const at = readAt ?? Date.now();
  // A late source can hand over a total from before the last recorded reading (a
  // photo taken since), or the same one again: nothing new to measure yet.
  if (readAt != null && lastAt && readAt <= lastAt) {
    return { ok: false, error: "this automatic reading isn't newer than the meter's last recorded reading — it counts once a newer one comes in" };
  }
  const days = lastAt ? spanDays(at - lastAt) : 1;
  // The real gap, uncapped, for what counts as plausible (see usageBoundsFor).
  const gapDays = lastAt ? Math.max(1, (at - lastAt) / 86400000) : 1;

  const [lo, hi] = usageBoundsFor(utility, gapDays);
  // Almost no usage over the whole span — less than the floor per day (0.1 kWh a day
  // for electricity; a fridge alone uses about 1). A home that is lived in doesn't
  // do that, so it is a reader sending an old value, the same number typed again,
  // or an empty house. It used to count as the best saving there is and pay the
  // maximum; now it is recorded without a reward and flagged for review.
  const span = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
  const nearZero = SAVING_UTILS.has(utility) && usage < lo * span;
  if ((!SAVING_UTILS.has(utility) && usage > 0 && usage < lo) || usage > hi) {
    return { ok: false, error: `usage ${usage} ${UNITS[utility]} is outside the plausible range` };
  }

  // Per wallet+utility cooldown (durable, survives restarts).
  const key = `${addr}:${utility}`;
  // The wait, and one reading per calendar day (config.js nextReadingAt).
  const nextAt = nextReadingAt(store.getCooldown(key));
  if (Date.now() < nextAt) {
    const mins = Math.ceil((nextAt - Date.now()) / 60000);
    return { ok: false, cooldown: true, error: `cooldown active — try again in ~${mins} min` };
  }

  // Server is the source of truth for the reward amount, and it is saved kWh × rate
  // and nothing else: you earn for using LESS than the benchmark, not for logging.
  //
  // Nothing on a meter's FIRST submission. Its "previous reading" is whatever the
  // client typed — nothing on the server can vouch for it — so the usage, and with
  // it the saving, is the submitter's own choice: prevRead = reading means "zero
  // usage", the maximum. The first reading only sets the starting point; savings
  // are paid from the second reading on, measured from a number the server
  // recorded itself.
  //
  // A reading that saves nothing is still a valid reading: it is recorded (it is
  // the starting point for the next one) with amount 0, and the caller records it
  // without a payout.
  const firstReading = last == null;
  // This meter's own target per day: 90% of its own average of the last 30 days,
  // or the flat one while fewer than OWN_MIN_DAYS days are measured (config.js targetFor).
  const samples = store.usageSamples(utility, meterKey);
  const own = targetFor(utility, samples, at);
  const amount = firstReading || nearZero ? 0 : computeReward(utility, usage, days, own.perDay);
  // A sudden fall right after a stretch of unusually high use: the pattern of using
  // extra on purpose to raise the average and then earning on the drop. A flag for
  // the admin, not a refusal (a household back from a full house looks the same).
  let suddenFall = null;
  if (own.personal && SAVING_UTILS.has(utility) && !firstReading && !nearZero && lastAt && at > lastAt) {
    const weekAgo = at - 7 * 86400000, monthAgo = at - 30 * 86400000;
    let rU = 0, rD = 0, oU = 0, oD = 0;
    for (const x of samples) {
      if (!(x && x.days > 0 && x.t <= at && x.t >= monthAgo)) continue;
      if (x.t >= weekAgo) { rU += x.usage; rD += x.days; } else { oU += x.usage; oD += x.days; }
    }
    const perDayNow = usage / ((at - lastAt) / 86400000);
    if (rD >= 3 && oD >= 3 && rU / rD > 1.3 * (oU / oD) && perDayNow < 0.6 * own.avg) {
      suddenFall = `sudden fall: ${+perDayNow.toFixed(2)} ${UNITS[utility]}/day after a week of ${+(rU / rD).toFixed(2)}/day (before that ${+(oU / oD).toFixed(2)}/day)`;
    } else if ((at - lastAt) >= 18 * 3600000 && perDayNow < 0.4 * own.avg) {
      // Far below the household's own pattern, without a high week before it: worth
      // a look (a reader reporting too little, or a household away). Not over a few
      // hours: a night alone uses far less than a day's average.
      suddenFall = `sudden drop: ${+perDayNow.toFixed(2)} ${UNITS[utility]}/day against its own average of ${own.avg}/day`;
    }
  }
  // Hard per-payout ceiling — a stateless sanity bound so a bug or a crafted
  // submission can never sign an absurd amount. Tune MAX_REWARD in config/env.
  if (amount > MAX_REWARD) return { ok: false, error: "computed reward exceeds the per-payout cap" };
  const target = +(own.perDay * span).toFixed(2);

  return {
    ok: true,
    usage,
    days,
    // The target per day this reading was judged against, and whether it is the
    // household's own (for the on-chain saving and the app).
    perDay: own.perDay,
    ownTarget: own.personal,
    suddenFall,
    prev, // server-authoritative baseline, so the on-chain proof reflects what we validated
    amount,
    firstReading,
    // Why a valid reading pays nothing, for the person who sent it.
    noReward: amount > 0 ? null
      : firstReading ? "your first reading sets your starting point — rewards start from your next reading"
      : nearZero ? "almost no usage since your last reading — recorded and held for review, no reward"
      // Under a day (the span can be as short as an hour) in hours: "0 day(s)" read as nonsense.
      : span < 1
        ? `you used ${usage} ${UNITS[utility]} in ${Math.max(1, Math.round(span * 24))} hour(s), against a target of ${target} ${UNITS[utility]} — recorded, no saving to reward this time`
        : `you used ${usage} ${UNITS[utility]} in ${+span.toFixed(1)} day(s), against a target of ${target} ${UNITS[utility]} — recorded, no saving to reward this time`,
    // For the flag: why this reading was recorded without a reward.
    nearZero: nearZero
      ? `almost no usage: ${usage} ${UNITS[utility]} over ${+span.toFixed(1)} day(s) — recorded without a reward`
      : null,
    // Called only after a successful payout, or once a reading without a reward is
    // recorded: start the cooldown, bind the meter to this wallet, and record this
    // reading as the new baseline for next time.
    markPaid: () => {
      store.setCooldown(key, Date.now());
      store.bindMeter(utility, meterKey, addr);
      store.setLastReading(utility, meterKey, r, at);
      // Into the household's own average: a reading with a known span that isn't
      // "almost nothing" (an empty house or a stale reader would drag it down).
      if (SAVING_UTILS.has(utility) && !firstReading && !nearZero && lastAt && at > lastAt) {
        const realDays = (at - lastAt) / 86400000;
        store.addUsageSample(utility, meterKey, { t: at, usage, days: realDays });
        // The net saving against the target over the real span (can be negative).
        store.addNetSaving(utility, own.perDay * realDays - usage);
      }
    },
  };
}
