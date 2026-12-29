// ── Server-side photo verification ───────────────────────────────────────────
// The client's photo/OCR checks are a UX pre-filter and can be bypassed, so the
// real anti-farming gate lives here: the server sniffs that the upload is a real
// image, then hashes it and rejects any photo it has paid out for before. One
// photo can only ever earn once — across submissions AND across wallets.

import { createHash } from "node:crypto";
import { store } from "./store.js";
import { exifTakenAt } from "./exif.js";

// How old a photo may be, when it tells us. Generous on purpose: the point is to
// refuse stock images and old camera-roll shots, not to police a day's delay.
const PHOTO_MAX_AGE_DAYS = Number(process.env.PHOTO_MAX_AGE_DAYS || 7);
const OCR_CHECK_MS = 60000;
const MIN_BYTES = 5 * 1024;          // reject blank/placeholder images
const MAX_BYTES = 15 * 1024 * 1024;  // 15 MB cap (modern phone photos are big)

// Magic-byte sniff — don't trust the client-declared mime type.
function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "image/gif";  // "GIF"
  if (buf[0] === 0x42 && buf[1] === 0x4d) return "image/bmp";                     // "BM"
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)) return "image/tiff";
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return "image/webp";
  // ISO-BMFF (HEIC / HEIF / AVIF): bytes 4..7 spell "ftyp". Only treat it as an
  // image when the major brand (bytes 8..11) is a known image brand — a bare "ftyp"
  // match also accepts MP4/MOV video. Unknown brands fall through to the lenient
  // client-mime path below, so real photos are never rejected by tightening this.
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]).toLowerCase();
    const IMAGE_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "mif1", "msf1", "avif", "avis"]);
    if (IMAGE_BRANDS.has(brand)) return "image/heic";
    return null;
  }
  return null;
}

// `registers` holds the individual numbers the reading was built from, when there is
// more than one. A double-tariff meter keeps two (1.8.1 low, 1.8.2 normal) and cycles
// its display, so a photo shows ONE of them and their sum — the figure that is
// actually the consumption — appears nowhere on the meter. Matching the photo against
// the sum was therefore unsatisfiable by design; it is matched against the parts too.
export async function verifyPhoto({ imageBase64, reading, registers = [], ocr = false, mime: clientMime = "" } = {}) {
  if (!imageBase64 || typeof imageBase64 !== "string") return { ok: false, error: "photo is required" };

  let buf;
  try { buf = Buffer.from(imageBase64.replace(/^data:[^,]+,/, ""), "base64"); }
  catch { return { ok: false, error: "invalid photo encoding" }; }

  if (buf.length < MIN_BYTES) return { ok: false, error: "photo is too small" };
  if (buf.length > MAX_BYTES) return { ok: false, error: "photo is too large" };

  // Require a genuinely decodable image by its magic bytes. We do NOT trust the
  // client-declared mime as a fallback: when the AI/OCR checks are off, that fallback
  // let 5 KB of random bytes labelled "image/png" pass and (since every random blob
  // hashes uniquely) sail through the dedupe. Magic-byte sniff covers every real
  // phone-photo format (JPEG/PNG/GIF/BMP/TIFF/WebP/HEIC), so a miss means "not a photo".
  const mime = sniffImage(buf);
  if (!mime) return { ok: false, error: "file is not a recognised image — please take a real photo" };

  // When the photo says when it was taken, it has to be recent. This is the cheapest
  // block on the laziest fraud — a meter photo pulled off the internet is either
  // years old or carries no EXIF at all — and it needs no API key, unlike the AI
  // authenticity check. Checked BEFORE the hash is reserved, so a refusal doesn't
  // burn a hash the user might legitimately need.
  //
  // Only a clearly stale date refuses. A MISSING date does not: plenty of honest
  // uploads lose EXIF (share sheets strip it, PNG has no such field), and blocking
  // on absence would punish real users. That case is reported for flagging instead.
  const exif = exifTakenAt(buf);
  if (exif.taken != null) {
    const ageDays = (Date.now() - exif.taken) / 86400000;
    if (ageDays > PHOTO_MAX_AGE_DAYS) {
      return { ok: false, error: `this photo was taken ${Math.round(ageDays)} days ago — please take a fresh one` };
    }
    // A date in the future is a wrong clock or a crafted file; allow a day of slack.
    if (ageDays < -1) {
      return { ok: false, error: "this photo's date is in the future — check your device clock" };
    }
  }

  const hash = createHash("sha256").update(buf).digest("hex");
  if (store.hasHash(hash)) return { ok: false, error: "duplicate photo — each submission needs a fresh photo" };

  // Reserve the hash NOW, synchronously (no await between hasHash and addHash), so
  // concurrent requests carrying the same photo — even from different wallets or
  // utilities, which the per-`address:utility` in-flight lock doesn't cover — can't
  // all pass the dedupe and pay out. The caller rolls this back via unreserve() if
  // the payout it was reserved for never completes.
  store.addHash(hash);
  const unreserve = () => store.delHash(hash);

  let ocrMatched = null;
  if (ocr) {
    // Bounded and fail-closed. tesseract fetches its language data at run time; when
    // that hung (a CDN outage) the request never returned and the wallet's in-flight
    // lock was held until a restart. And an error used to count as a pass.
    const r = await Promise.race([
      runOcrCheck(buf, reading, registers),
      new Promise((res) => setTimeout(() => res({ ok: false, unavailable: true }), OCR_CHECK_MS).unref?.()),
    ]).catch(() => ({ ok: false, unavailable: true }));
    if (!r.ok) {
      unreserve();
      return r.unavailable
        ? { ok: false, unavailable: true, error: "the photo check is unavailable right now — nothing was used up, please try again in a few minutes" }
        : { ok: false, error: r.error || "the reading was not found in the photo" };
    }
    ocrMatched = r.matched ?? null;
  }

  // markUsed is now a no-op (the hash is already reserved) — kept for call-site
  // compatibility. unreserve() releases the reservation on a failed payout.
  return { ok: true, hash, mime, exif, ocrMatched, markUsed: () => {}, unreserve };
}

// Best-effort OCR via tesseract.js (lazy-loaded so the service runs without it).
// Lenient by design: only a confident mismatch rejects; OCR failures pass.
async function runOcrCheck(buf, reading, registers = []) {
  let createWorker;
  try { ({ createWorker } = await import("tesseract.js")); }
  catch { return { ok: true, soft: true }; } // dependency not installed -> skip

  // The photo has to corroborate ONE of these. The total is checked first because on
  // a single-register meter it is the only candidate and it is what the display
  // shows; on a double-tariff meter the display never shows it, and one of the parts
  // will match instead. Which one matched is reported so the caller can record that a
  // submission was corroborated by a part rather than by the figure being paid on.
  const candidates = [reading, ...(Array.isArray(registers) ? registers : [])]
    .map((v) => String(v ?? "").replace(/[^0-9]/g, ""))
    .filter((d) => d.length >= 3);
  // Nothing long enough to look for. This used to PASS — which made "type a reading
  // of 2 digits" a way round the check. When OCR is on, a reading it cannot check is
  // refused instead; real meter totals have more digits than this.
  if (!candidates.length) return { ok: false, error: "that reading is too short to check against the photo — enter the full meter total" };

  // errorHandler: without one, tesseract re-throws a failed job (e.g. language data
  // that cannot be downloaded) as an uncaught error and takes the whole server down.
  const worker = await createWorker("eng", 1, { errorHandler: (e) => console.error("[ocr] tesseract:", e?.message || e) });
  try {
    await worker.setParameters({ tessedit_char_whitelist: "0123456789." });
    const { data } = await worker.recognize(buf);
    const seen = (data.text || "").replace(/[^0-9]/g, "");
    for (let i = 0; i < candidates.length; i++) {
      const needle = candidates[i].slice(0, Math.min(candidates[i].length, 6));
      if (seen.includes(needle)) return { ok: true, matched: i === 0 ? "total" : `register ${i}` };
    }
    return { ok: false, error: "meter reading not found in photo" };
  } finally {
    await worker.terminate();
  }
}

// ── Is the reading that was typed actually on the photo? ──────────────────────
// Without this the reading is whatever the submitter types, and the photo only
// proves that SOME meter was photographed: type yesterday's number again and it is
// "zero usage", the maximum payout, every day. With an OCR provider configured
// (ANTHROPIC_API_KEY, Google Vision, Roboflow or a custom service) the server reads
// the photo itself and the reading has to be there.
//
// READING_CHECK=strict (default when a provider is configured) refuses a mismatch;
// =flag pays and records it for review; =off skips it.
export function readingCheckMode(providersConfigured) {
  const m = String(process.env.READING_CHECK || "").trim().toLowerCase();
  if (m === "off" || m === "flag" || m === "strict") return providersConfigured ? m : "off";
  return providersConfigured ? "strict" : "off";
}

// Does `claimed` appear among the numbers read off the photo? Tolerance is ONE
// unit, not a percentage: a percentage of a meter total is hundreds of kWh, which
// is exactly the room a lower-than-true reading needs. The second rule covers a
// display whose decimal point the OCR did not see (12345.6 read as 123456): the
// same leading digits with at most three more.
//
// That second rule is only safe against a reading already held to the true scale.
// Without one, 1001.2 "matches" a photo read as 100125 — a tenth of the meter —
// and once that is the baseline every later claim stays on the tenth scale. So it
// needs `scaleRef` (the stored baseline, or the register's last paid value) with
// the same number of whole digits, and an OCR number that really lost its point
// (a whole number). A first reading must match exactly.
export function readingOnPhoto(claimed, numbers, scaleRef) {
  const c = Number(claimed);
  if (!Number.isFinite(c) || c < 0) return false;
  const nums = (numbers || []).map(Number).filter(Number.isFinite);
  if (nums.some((n) => Math.abs(n - c) <= 1)) return true;
  const head = String(Math.floor(c));
  if (head.length < 3) return false;
  const ref = Number(scaleRef);
  if (!Number.isFinite(ref) || ref <= 0 || String(Math.floor(ref)).length !== head.length) return false;
  return nums.some((n) => {
    if (!Number.isInteger(n)) return false;
    const d = String(n);
    return d.startsWith(head) && d.length > head.length && d.length - head.length <= 3;
  });
}

// { ok, matched?, seen?, unavailable?, error? }. `registers` are the tariff parts of
// a summed reading; the display shows one at a time, so any one of them counts.
// baseline / prevRegs: the meter's stored reading and its registers' last paid
// values, the scale the missing-decimal-point rule is held to (readingOnPhoto).
// Numbers written with at least MIN_DISPLAY_DIGITS whole digits (leading zeros count,
// as a meter shows them), from the provider's text; its own number list when
// there is no text.
const MIN_DISPLAY_DIGITS = 4;
function bigNumbers(text, numbers) {
  if (text) {
    return (String(text).match(/\d+(?:[.,]\d+)?/g) || [])
      .filter((t) => t.split(/[.,]/)[0].length >= MIN_DISPLAY_DIGITS)
      .map((t) => parseFloat(t.replace(",", ".")))
      .filter(Number.isFinite);
  }
  return (numbers || []).map(Number).filter((n) => Number.isFinite(n) && String(Math.floor(n)).length >= MIN_DISPLAY_DIGITS);
}

export async function checkReadingOnPhoto({ imageBase64, reading, registers = [], ocrImage, baseline = null, prevRegs = [] }) {
  const unavailable = { ok: false, unavailable: true, error: "the meter reading could not be checked right now — nothing was used up, please try again in a few minutes" };
  let r;
  try { r = await ocrImage(imageBase64); }
  catch { return unavailable; }
  if (r?.errored) return unavailable;
  // Matched only against what can be the meter's reading. A provider that knows
  // which number is the display (Claude, a digit detector, a service that says
  // `reading`) gives that alone. One that returns all the text on the photo (Google
  // Vision) gives everything, so only numbers with at least four whole digits count:
  // the 230 of "230 V", the 50 of "50 Hz", "1.8.0" or a tariff "1" were enough to
  // pass with any reading typed to match them.
  const numbers = Array.isArray(r?.display) ? r.display : bigNumbers(r?.text, r?.numbers);
  if (!numbers.length) {
    return { ok: false, error: "the meter's reading could not be read on this photo — take a sharper photo, straight on, with the display filling most of the picture" };
  }
  const regs = Array.isArray(registers) ? registers : [];
  const candidates = [reading, ...regs];
  const refs = [baseline, ...regs.map((_, i) => (Array.isArray(prevRegs) ? prevRegs[i] : null))];
  const hit = candidates.findIndex((v, i) => readingOnPhoto(v, numbers, refs[i]));
  // Every register on the photo (0-based), not just the first: some displays show
  // both at once, and the register checks in /reward track which were seen.
  const registersShown = regs.map((v, i) => (readingOnPhoto(v, numbers, refs[i + 1]) ? i : -1)).filter((i) => i >= 0);
  const totalShown = readingOnPhoto(reading, numbers, baseline);
  if (hit >= 0) return { ok: true, matched: hit === 0 ? "total" : `register ${hit}`, registersShown, totalShown, seen: numbers.slice(0, 6), text: r?.text || "", code: r?.code || "" };
  return {
    ok: false,
    seen: numbers.slice(0, 6),
    error: `the reading you entered (${reading}) is not what the photo shows${numbers.length ? ` (it reads ${numbers.slice(0, 3).join(", ")})` : ""} — check the number and try again`,
  };
}

// ── Is the registered meter number on the photo? ─────────────────────────────
// A meter number is bound to one wallet, but nothing proved it belongs to the
// meter in the photo: ten wallets could each "register" an invented number and
// all photograph the same real meter. The number is on the meter's sticker or
// display, so with an OCR provider configured its text is searched for it — the
// whole number, or a long enough piece of it (OCR drops characters on stickers).
// Same rule as the app's own check (src/lib/reading.js meterNoMatches; a test
// holds the two together).
//  - Letters and digits that look alike on a sticker (O/0, I/1, S/5, B/8, Z/2)
//    count as the same, and one misread character in a number of 10 or more is let
//    through: a refusal must not rest on the OCR's eyesight.
//  - An 18-digit EAN starts with the country and the grid operator, the same for a
//    whole region, so a piece of it only counts with the end in it.
export function meterNoOnPhoto(meterNo, text) {
  const norm = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "")
    .replace(/[OQ]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2");
  const m = norm(meterNo), t = norm(text);
  if (!m || m.length < 4 || !t) return false;
  if (t.includes(m)) return true;
  const segLen = Math.min(m.length, Math.max(6, Math.ceil(m.length * 0.6)));
  for (let i = /^\d{18}$/.test(m) ? m.length - segLen : 0; i + segLen <= m.length; i++) if (t.includes(m.slice(i, i + segLen))) return true;
  if (m.length < 10) return false;
  for (let i = 0; i + m.length <= t.length; i++) {
    let off = 0;
    for (let j = 0; j < m.length && off < 2; j++) if (t[i + j] !== m[j]) off++;
    if (off < 2) return true;
  }
  return false;
}
// strict (default since the owner, 29 December: "a requirement for a proper check"):
// a photo without the number is refused, and nothing is used up. A meter whose number
// can't be photographed is let through by an admin (/admin/number-ok). flag: pay, and
// record it for an admin. off: skip.
export function meterNoCheckMode() {
  const m = String(process.env.METER_NO_CHECK || "strict").trim().toLowerCase();
  return m === "flag" || m === "off" ? m : "strict";
}

// ── Does this meter show two readings? ───────────────────────────────────────
// A double-tariff meter shows 1.8.1 and 1.8.2 (or T1 and T2) in turn. Entering one
// of them reports part of the usage, which the reward reads as saving (a wallet on
// 28 December: 0.76 kWh for a whole day, paid the maximum). The code on the display
// says it: 1.8.1 or 1.8.2 is one tariff, 1.8.0 is the total. Without a code read off
// the display, the codes printed on the housing count, unless the total is among
// them. → the code that gave it away, or "".
export function oneOfTwoCode({ code = "", text = "" } = {}) {
  const has = (s, n) => new RegExp(`(?<![\\d.])1[.]8[.]${n}(?![\\d])`).test(s);
  const shown = String(code).toUpperCase().replace(/\s+/g, "");
  if (has(shown, 0)) return "";
  if (has(shown, 1)) return "1.8.1";
  if (has(shown, 2)) return "1.8.2";
  if (/^T[12]$/.test(shown)) return shown;
  if (has(text, 0)) return "";
  return has(text, 1) ? "1.8.1" : has(text, 2) ? "1.8.2" : "";
}

// ── The same meter, photographed for different wallets ───────────────────────
// A difference hash: the photo shrunk to 9×8 grey pixels, one bit per "is this
// pixel brighter than its right neighbour". Photos of the same scene taken minutes
// apart land a few bits apart; different meters, rooms and light land far apart.
// Byte-identical reuse is already refused by the SHA-256 dedupe; this catches the
// re-shot. Needs sharp (installed on the host); without it, returns null and the
// check is skipped. A photo sharp cannot decode returns false: skipping the check
// for it let the same scene through for a second wallet by cutting a few bytes off
// the end of the JPEG, so the caller refuses it instead.
export async function photoPrint(imageBase64) {
  let sharp;
  try { sharp = (await import("sharp")).default; } catch { return null; }
  try {
    const buf = Buffer.from(String(imageBase64 || "").replace(/^data:[^,]+,/, ""), "base64");
    const px = await sharp(buf).rotate().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
    let bits = "";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? "1" : "0";
    return BigInt("0b" + bits).toString(16).padStart(16, "0");
  } catch { return false; }
}
export function printDistance(a, b) {
  let x = BigInt("0x" + a) ^ BigInt("0x" + b), n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}
