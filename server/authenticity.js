// ── AI photo-authenticity check (Claude vision) ──────────────────────────────
// Optional fraud layer: before paying out, ask a Claude vision model whether the
// meter photo looks doctored, re-photographed off a screen, watermarked, or has
// hand-drawn/painted-on numbers. Enabled only when ANTHROPIC_API_KEY is set; the
// key stays server-side and is never sent to the browser.
//
// When it IS configured it fails CLOSED. It used to fail open, and the audit showed
// what that means: send the photo as a BMP (which the API does not accept), the
// call errors, and the submission is paid unchecked. A check that switches itself
// off whenever the submitter chooses is not a check. So the photo is first turned
// into something the API accepts, and if the check still cannot run, nothing is
// paid and nothing is used up — the user is told to try again shortly.

import Anthropic from "@anthropic-ai/sdk";
import { toApiImage } from "./apiimage.js";

const API_KEY = (process.env.ANTHROPIC_API_KEY || "").trim();
// Default to the cheap model: a fraction of a cent per check, so a small app can
// afford to check every photo. Set AI_PHOTO_MODEL=claude-sonnet-5-5 (or an Opus) to
// spot better-made fakes at a few cents per check.
const MODEL = (process.env.AI_PHOTO_MODEL || "claude-haiku-5-5").trim();
export { MODEL as PHOTO_MODEL }; // the helpdesk uses the same one
// Reject a payout only when a "bad" verdict carries at least this confidence.
const MIN_CONFIDENCE = Number(process.env.AI_PHOTO_MIN_CONFIDENCE || "0.6");

// A deadline the app's 120 s can wait out, with the OCR after it (SDK default: 10 min, 2 retries).
const client = API_KEY ? new Anthropic({ apiKey: API_KEY, timeout: 45000, maxRetries: 1 }) : null;
export const aiPhotoCheckEnabled = () => !!client;

const LABELS = ["clean", "doctored_unrealistic", "screen_capture", "watermarked", "handdrawn", "multiple_flags", "inconclusive"];
// Labels that should block a reward when confident enough.
const BAD_LABELS = new Set([
  "doctored_unrealistic",
  "screen_capture",
  "watermarked",
  "handdrawn",
  "multiple_flags",
]);

// Structured-output schema — guarantees the model returns parseable JSON in this
// exact shape (no stray prose), regardless of how it reasons internally.
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    evaluation_feasible:         { type: "boolean" },
    doctored_unrealistic_score:  { type: "number" },
    doctored_unrealistic_reasons:{ type: "array", items: { type: "string" } },
    screen_capture_score:        { type: "number" },
    screen_capture_reasons:      { type: "array", items: { type: "string" } },
    watermark_score:             { type: "number" },
    watermark_reasons:           { type: "array", items: { type: "string" } },
    watermark_text:              { type: "string" },
    painted_text_score:          { type: "number" },
    painted_text_reasons:        { type: "array", items: { type: "string" } },
    final_label: { type: "string", enum: LABELS },
    final_confidence:            { type: "number" },
  },
  required: [
    "evaluation_feasible",
    "doctored_unrealistic_score", "doctored_unrealistic_reasons",
    "screen_capture_score", "screen_capture_reasons",
    "watermark_score", "watermark_reasons", "watermark_text",
    "painted_text_score", "painted_text_reasons",
    "final_label", "final_confidence",
  ],
};

const PROMPT = `You are checking a photo a user submitted as proof of a utility-meter reading, to detect reward fraud. Evaluate it through multiple analytical stages.

Objective — determine:
1. If the photo has been doctored or altered in an unrealistic way.
2. If the photo was taken from a computer/phone screen rather than a real-world capture of an actual meter.
3. If the photo contains visible or partially obscured watermarks (stock imagery / ownership overlays).
4. If numbers/text were hand-drawn or painted onto the image.

Progress through the stages in sequence and reason about each before deciding.

STAGE 1 — Quick Triage (visibility & quality): Is the content visible and in focus enough to evaluate? Heavy obstructions, extreme blur, tiny resolution? If evaluation is not feasible, set evaluation_feasible=false.

STAGE 2 — Doctored / Unrealistic screening: inconsistent shadows/reflections, mismatched perspective, warped lines near edits, plastic/smeared textures, halos or cut-out borders, localized compression shifts suggesting pasted regions, lighting/color-temperature mismatches, deformed text/logos, impossible scale combinations.

STAGE 3 — Photo-of-a-Screen screening: visible pixel grid/subpixels, scanlines, refresh/PWM banding, moiré; device bezels/notch/status bar/cursor/taskbar/scrollbars; rectangular glare, Newton rings, rainbowing on glass; focus on a flat screen surface; keystone perspective of a monitor; uniform backlight glow or overly blue/green whites.

STAGE 4 — Watermark / overlay detection: semi-transparent stock text/logos ("Getty Images", "Shutterstock", "Adobe Stock", creator handles), diagonal repeating patterns, corner logos, composited date/time stamps. Distinguish legitimate camera-UI overlays (e.g. a timestamp) from stock watermarks. If a watermark is present, note its content in watermark_text if legible (do NOT identify a person).

STAGE 5 — Hand-drawn / painted-on text: uneven non-font handwriting, brush strokes/smudging/pen artifacts in the digits, text blending poorly with the background or overlapping objects unnaturally, resolution mismatch between the text and the rest of the image.

STAGE 6 — Final decision: set final_label to one of "clean", "doctored_unrealistic", "screen_capture", "watermarked", "handdrawn", "multiple_flags", or "inconclusive", and final_confidence (0-1). Each score is 0-1 (higher = more suspicious). Cite only visible cues in the reasons arrays; keep them short. A normal, genuine photo of a physical meter should be "clean".`;

// Detect media type + strip a data: URL wrapper, returning clean base64.
function splitImage(b64) {
  if (!b64 || typeof b64 !== "string") return null;
  const m = /^data:(image\/[a-zA-Z+.-]+);base64,(.*)$/s.exec(b64.trim());
  let mediaType, data;
  if (m) { mediaType = m[1]; data = m[2]; }
  else { data = b64; mediaType = sniff(b64); }
  data = data.replace(/\s+/g, ""); // base64 must contain no whitespace/newlines
  if (!data) return null;
  return { mediaType, data };
}
function sniff(b64) {
  if (b64.startsWith("/9j/"))   return "image/jpeg";
  if (b64.startsWith("iVBOR"))  return "image/png";
  if (b64.startsWith("R0lGOD")) return "image/gif";
  if (b64.startsWith("UklGR"))  return "image/webp";
  return "image/jpeg";
}

// Returns { ok, verdict?, reason?, skipped?, unavailable? }. ok=false means no payout.
// `detectedMime` is what the server sniffed from the bytes — never the label the
// client sent, which is how a JPEG-labelled BMP used to reach the API.
export async function checkPhotoAuthenticity(imageBase64, detectedMime = "") {
  if (!client) return { ok: true, skipped: true };
  const raw = splitImage(imageBase64);
  if (!raw) return { ok: false, reason: "the photo could not be read" };
  const img = await toApiImage(raw.data, detectedMime);
  if (!img) return { ok: false, reason: "this photo's format can't be checked — please take the photo again in the app" };

  let verdict;
  try {
    const resp = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      // Let the model reason through the stages internally, then emit only JSON.
      thinking: { type: "adaptive" },
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } },
            { type: "text", text: PROMPT },
          ],
        },
      ],
    });
    // A declined or cut-off answer carries no verdict. Reading it as "{}" used to
    // mean "no bad label", i.e. paid unchecked — so anything short of a complete
    // answer with a known label counts as the check not having run.
    if (resp.stop_reason !== "end_turn") throw new Error(`no verdict (stop_reason ${resp.stop_reason})`);
    const text = resp.content.find((b) => b.type === "text")?.text || "{}";
    verdict = JSON.parse(text);
    if (!LABELS.includes(verdict?.final_label)) throw new Error(`no verdict (label ${JSON.stringify(verdict?.final_label)})`);
  } catch (e) {
    console.warn(`[authenticity] check failed, submission refused: ${e?.message || e}`);
    return { ok: false, unavailable: true, reason: "the photo check is unavailable right now — nothing was used up, please try again in a few minutes" };
  }

  const label = verdict?.final_label;
  // "I could not judge this photo" is not "this photo is fine": a blurred or dark
  // shot steered the model there and was paid unchecked. Retake, not pay.
  if (label === "inconclusive" || verdict?.evaluation_feasible === false) {
    return { ok: false, verdict, reason: "the photo couldn't be checked — take it again, sharp and well lit, with the display filling most of the picture" };
  }
  const conf = Number(verdict?.final_confidence || 0);
  const flagged = BAD_LABELS.has(label) && conf >= MIN_CONFIDENCE;
  return {
    ok: !flagged,
    verdict,
    reason: flagged ? `image looks like "${label}" (confidence ${conf.toFixed(2)})` : undefined,
  };
}
