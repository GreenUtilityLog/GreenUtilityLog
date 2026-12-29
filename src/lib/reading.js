import { checkPlausibility } from "./rules.js";

// From the numbers OCR found on the photo, choose the most likely CURRENT meter
// reading and reject misreads — barcodes, serial/model numbers, the stray "0" off
// the nameplate. The PREVIOUS reading is the anchor: a real new reading sits just
// above it, and the consumption (reading − prev) must be plausible for the meter.
// Returns null when nothing is convincing, so the field is left empty for manual
// entry instead of pre-filled with a wrong number. Water keeps 2 decimals.
export function pickPlausibleReading(nums, { utilId, prevRead, preferred }) {
  const fmt = (v) => (utilId === "water" ? +v.toFixed(2) : v);
  const prev = parseFloat(prevRead);
  const digits = (n) => String(Math.trunc(Math.abs(n))).length;

  // 1) Trust the MOST PROMINENT number read from the boxed region (the tallest /
  //    most-confident digits — that's the meter reading the user pointed at), as
  //    long as it's plausible against the previous reading. This is what makes the
  //    OCR read "the selected part" instead of grabbing some other number.
  if (preferred != null && Number.isFinite(preferred) && preferred > 0 && digits(preferred) <= 8) {
    if (!Number.isFinite(prev) || (preferred > prev && checkPlausibility(utilId, +(preferred - prev).toFixed(2)).ok)) {
      return fmt(preferred);
    }
  }

  const cand = [...new Set((nums || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
  if (!cand.length) return preferred != null && Number.isFinite(preferred) && preferred > 0 ? fmt(preferred) : null;
  // Drop obvious non-readings: barcodes/serials run far longer than a meter dial.
  const sane = cand.filter(n => digits(n) <= 8);
  const pool = sane.length ? sane : cand;

  if (Number.isFinite(prev)) {
    const anchored = pool
      .filter(n => n > prev && checkPlausibility(utilId, +(n - prev).toFixed(2)).ok)
      .sort((a, b) => a - b);              // closest above the previous reading is likeliest
    if (anchored.length) return fmt(anchored[0]);
    // Still no plausible anchor: prefer a candidate with the SAME number of digits
    // as the previous reading (a meter's reading length is stable) over a random
    // larger number like a serial fragment.
    const prevLen = digits(prev);
    const sameLen = pool.filter(n => digits(n) === prevLen).sort((a, b) => b - a);
    if (sameLen.length) return fmt(sameLen[0]);
    // We HAVE a baseline and nothing fits it — every candidate is OCR garbage
    // (mangled label text, serial fragments). Autofilling would put a wrong
    // number in the field, so leave it empty for manual entry instead.
    return null;
  }
  // First reading (no anchor): the reading is normally the figure with the MOST
  // digits on the dial (not merely the largest value). Submit-time photo check
  // still flags it if wrong, so pre-filling here never bypasses verification.
  return fmt(pool.sort((a, b) => digits(b) - digits(a) || b - a)[0]);
}

// Does the final entered reading actually appear on the verified photo? Reuses the
// OCR tolerance — a number within ~8%, or one that shares the reading's last 4
// digits, counts as a match. Checked at SUBMIT time so a reading edited after the
// photo was verified can't silently pass: if the photo can't back it up, the
// submission is recorded as unconfirmed. It is still PAID — these checks
// false-positive on genuine phone photos, so blocking on them would punish honest
// users. The flag travels to the server, which stores it against the txid for an
// admin to look at afterwards; nothing is held and nobody is waiting on a decision.
export function readingMatchesPhoto(reading, ocrNums) {
  const claimed = parseFloat(reading);
  if (!Number.isFinite(claimed) || claimed <= 0) return false;
  const nums = (ocrNums || []).map(Number).filter(Number.isFinite);
  if (!nums.length) return false;
  if (nums.some(n => Math.abs(n - claimed) / claimed < 0.08)) return true;
  const tail = String(Math.round(claimed)).slice(-4);
  return tail.length >= 3 && nums.some(n => String(Math.round(n)).includes(tail));
}

// Does the registered meter number appear in the photo's text? The whole number, a
// strong piece of it, or all but one misread character: the server's own rule, where
// it is explained (server/media.js meterNoOnPhoto). A miss here only warns, because
// the phone reads small print worse than the server; the server refuses a photo
// without the number.
export function meterNoMatches(meterNo, text) {
  const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "")
    .replace(/[OQ]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2");
  const m = norm(meterNo), t = norm(text);
  if (!m || m.length < 4 || !t) return false;
  if (t.includes(m)) return true;
  const segLen = Math.min(m.length, Math.max(6, Math.ceil(m.length * 0.6)));
  for (let i = /^\d{18}$/.test(m) ? m.length - segLen : 0; i + segLen <= m.length; i++) {
    if (t.includes(m.slice(i, i + segLen))) return true;
  }
  if (m.length < 10) return false;
  for (let i = 0; i + m.length <= t.length; i++) {
    let off = 0;
    for (let j = 0; j < m.length && off < 2; j++) if (t[i + j] !== m[j]) off++;
    if (off < 2) return true;
  }
  return false;
}

// From word-level OCR candidates, pick the largest digits (the display reading),
// tie-broken by confidence then digit count.
export function pickBestReading(cands) {
  if (!cands || !cands.length) return null;
  const top = [...cands].sort((a, b) => (b.height - a.height) || (b.conf - a.conf) || (b.digits - a.digits))[0];
  return top ? top.val : null;
}

// Fallback when only a plain number list is available: most digits, then largest.
export function pickMeterReading(nums) {
  if (!nums || !nums.length) return null;
  return [...nums].sort((a, b) => {
    const da = String(Math.trunc(a)).length, db = String(Math.trunc(b)).length;
    return db - da || b - a;
  })[0];
}
