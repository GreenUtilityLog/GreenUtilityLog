// ── Meter-photo OCR — pluggable providers ────────────────────────────────────
// One /ocr entry point that tries several recognisers in order and returns the
// first hit: Roboflow (a meter-trained model), a self-hosted custom service
// (e.g. a YOLOv8 + OCR FastAPI pipeline), and Google Vision. All keys/URLs stay
// server-side; the app falls back to in-browser OCR when every provider misses.

import Anthropic from "@anthropic-ai/sdk";
import {
  ROBOFLOW_API_KEY, ROBOFLOW_MODEL, CUSTOM_OCR_URL,
  GOOGLE_VISION_API_KEY, OCR_PROVIDER_ORDER,
} from "./config.js";
import { visionText } from "./vision.js";
import { toApiImage } from "./apiimage.js";

// Claude vision as an OCR provider. Reads 7-segment/LCD meter displays far more
// reliably than Tesseract, and needs only ANTHROPIC_API_KEY (the same key that
// powers the photo-authenticity check). Override the model with OCR_CLAUDE_MODEL.
const ANTHROPIC_KEY = (process.env.ANTHROPIC_API_KEY || "").trim();
const OCR_CLAUDE_MODEL = (process.env.OCR_CLAUDE_MODEL || "claude-haiku-5-5").trim();
const anthropicClient = ANTHROPIC_KEY ? new Anthropic({ apiKey: ANTHROPIC_KEY, timeout: 45000, maxRetries: 1 }) : null;

// Pull plausible numeric readings out of OCR text (handles , or . decimals).
export function numbersFromText(text) {
  return (String(text || "").match(/\d+(?:[.,]\d+)?/g) || [])
    .map((s) => parseFloat(s.replace(",", ".")))
    .filter((n) => Number.isFinite(n));
}

const available = {
  roboflow: () => !!(ROBOFLOW_API_KEY && ROBOFLOW_MODEL),
  custom:   () => !!CUSTOM_OCR_URL,
  vision:   () => !!GOOGLE_VISION_API_KEY,
  claude:   () => !!anthropicClient,
};

export function ocrProviders() {
  return OCR_PROVIDER_ORDER.filter((p) => available[p] && available[p]());
}
export function ocrEnabled() {
  return ocrProviders().length > 0;
}

// Roboflow hosted inference: object-detection of digits. Assemble the reading by
// sorting the detected digits left-to-right and concatenating their class labels.
// Providers THROW when they could not run (network, HTTP error) and return null
// when they ran and found nothing. The payout check needs the difference: "the
// service is down, try again" is not "your photo is unreadable".
async function roboflowOcr(content) {
  {
    // Roboflow's hosted detection API only takes its key as a query parameter, so
    // this URL is never logged: a failure reports the status code alone.
    const res = await fetch(`https://serverless.roboflow.com/${ROBOFLOW_MODEL}?api_key=${encodeURIComponent(ROBOFLOW_API_KEY)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: content,
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`roboflow ${res.status}`);
    const data = await res.json().catch(() => null);
    const preds = data?.predictions;
    if (!Array.isArray(preds) || !preds.length) return null;
    const text = preds
      .filter((p) => (p.confidence ?? 1) >= 0.3)
      .sort((a, b) => (a.x ?? 0) - (b.x ?? 0))
      .map((p) => String(p.class ?? "").replace(/[^0-9.]/g, ""))
      .join("");
    if (!text) return null;
    // A digit detector reads the display and nothing else, so all of it is the display.
    return { text, numbers: numbersFromText(text), display: numbersFromText(text) };
  }
}

// Self-hosted OCR service: POST { image } → { text } and/or { numbers }.
async function customOcr(content) {
  {
    const res = await fetch(CUSTOM_OCR_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: content }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`custom ocr ${res.status}`);
    const data = await res.json().catch(() => null);
    if (!data) return null;
    const numbers = Array.isArray(data.numbers) ? data.numbers.map(Number).filter(Number.isFinite) : null;
    const text = data.text || data.reading || (numbers ? numbers.join(" ") : "");
    if (!text && !(numbers && numbers.length)) return null;
    return { text: String(text), numbers: numbers || numbersFromText(text), ...(data.reading ? { display: numbersFromText(String(data.reading)) } : {}), ...(data.code ? { code: String(data.code) } : {}) };
  }
}

async function visionOcr(content) {
  const text = await visionText(content, { strict: true });
  return text ? { text, numbers: numbersFromText(text) } : null;
}

// Structured output — the model must return exactly this JSON shape.
const CLAUDE_OCR_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    reading:     { type: "string" },  // the main meter reading, digits as displayed (may include a decimal); "" if none visible
    display_code: { type: "string" }, // the code the display shows with the reading: "1.8.1", "1.8.0", "T1"; "" if none
    all_numbers: { type: "array", items: { type: "string" } }, // every other number visible (serials, rates, ...)
    confidence:  { type: "number" },  // 0-1 for the reading
  },
  required: ["reading", "display_code", "all_numbers", "confidence"],
};

const CLAUDE_OCR_PROMPT = `This photo shows (part of) a utility meter — usually a digital LCD/LED or mechanical counter for electricity, gas or water. Read it carefully.

- "reading" = the METER READING: the main consumption counter, typically the largest/most prominent row of digits (often labelled kWh, m3 or L). Transcribe the digits EXACTLY as displayed, left to right, including leading zeros and the decimal point/comma position if one is marked (use "." as the decimal separator). If the image is too unclear or no reading is visible, use "" and confidence 0.
- "display_code" = the code the DISPLAY itself shows next to or above the reading, such as "1.8.1", "1.8.2", "1.8.0", "T1" or "T2". Not a code printed on the housing. "" if the display shows none.
- "all_numbers" = every other number visible (meter and serial numbers, tariff codes, dates, rates), also the ones on stickers, on the nameplate and under barcodes. Transcribe a meter or serial number in full, with its letters, exactly as printed. Do NOT put the reading here.
- Never guess digits you cannot actually see.`;

async function claudeOcr(content) {
  if (!anthropicClient) return null;
  // Re-encoded when needed: a full-size phone photo is over the API's 5 MB limit,
  // and a refused image reads as "no number found".
  const img = await toApiImage(content);
  if (!img) return null; // not an error: this photo simply cannot be sent
  const resp = await anthropicClient.messages.create({
    model: OCR_CLAUDE_MODEL,
    // Thinking counts toward this cap; only what is generated is billed, so the
    // headroom costs nothing and keeps a long think from cutting the answer off.
    max_tokens: 4000,
    thinking: { type: "adaptive" },
    output_config: { format: { type: "json_schema", schema: CLAUDE_OCR_SCHEMA } },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } },
          { type: "text", text: CLAUDE_OCR_PROMPT },
        ],
      },
    ],
  });
  // Declined or cut off: the provider did not run, which is not the same as "this
  // photo has no readable number" — the user should retry, not retake the photo.
  if (resp.stop_reason !== "end_turn") throw new Error(`no answer (stop_reason ${resp.stop_reason})`);
  const text = resp.content.find((b) => b.type === "text")?.text || "{}";
  const out = JSON.parse(text);
  const reading = String(out.reading || "").trim();
  if (!reading || Number(out.confidence) <= 0) return null;
  // Reading FIRST so pickMeterReading/autofill prefers it over serials etc.
  const rest = (Array.isArray(out.all_numbers) ? out.all_numbers : []).map(String);
  const all = [reading, ...rest].join(" ");
  // `display` is the meter reading alone. The typed reading is matched against it,
  // never against all_numbers: those are serials, 230 V, 50 Hz, "1.8.0", years —
  // claim one of them and the check passed.
  return { text: all, numbers: numbersFromText(all), display: numbersFromText(reading), code: String(out.display_code || "").trim() };
}

const RUNNERS = { roboflow: roboflowOcr, custom: customOcr, vision: visionOcr, claude: claudeOcr };

// Run the configured providers in order; return the first non-empty result.
// `errored` is true when nothing was found AND every provider failed to run — the
// difference between an unreadable photo and an outage.
export async function ocrImage(imageBase64) {
  const content = String(imageBase64 || "").replace(/^data:[^,]+,/, "");
  if (!content) return { text: "", numbers: [], provider: null, errored: false };
  let ran = 0;
  for (const p of ocrProviders()) {
    let r = null;
    try { r = await RUNNERS[p](content); ran++; }
    catch (e) { console.warn(`[ocr] ${p} failed: ${e?.message || e}`); }
    if (r && (r.text || (r.numbers && r.numbers.length))) return { ...r, provider: p, errored: false };
  }
  return { text: "", numbers: [], provider: null, errored: ran === 0 && ocrProviders().length > 0 };
}
