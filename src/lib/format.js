import { getLang, t } from "../i18n.js";

// Numbers as the language writes them (the owner, 4 December: "0.00" in Dutch is
// "0,00"). For what is shown only; amounts sent or stored keep their own format.
export const nf = (v, d = 2) => { const n = Number(v) || 0; try { return new Intl.NumberFormat(getLang(), { minimumFractionDigits: d, maximumFractionDigits: d }).format(n); } catch { return n.toFixed(d); } };

// Parse a "YYYY-MM-DD" day key as LOCAL midnight. `new Date("YYYY-MM-DD")` parses
// as UTC midnight, which shifts the day in western timezones and puts records in
// the wrong week bucket. Used as the fallback when a record has no submittedAt.
export function localDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN;
}

// A typed number as the app stores it: "3852,4" and "3.852,4" become "3852.4".
// Number fields (type="number") silently dropped a decimal comma on a phone set to
// English — "3852,4" became 38524 — so reading fields are text fields that take
// either separator, and show the number they will actually use.
export function normDecimal(v) {
  let s = String(v ?? "").replace(/\s/g, "");
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, ".");
  s = s.replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "");
}

// Shorten a wallet address for display: 0x1234…abcd
export function shortAddr(a){ return a ? `${a.slice(0,6)}…${a.slice(-4)}` : "—"; }

// Consecutive-day streak based on submission dates ("YYYY-MM-DD"). The streak
// is allowed to end today OR yesterday, so it isn't reported as broken just
// because today's reading hasn't been logged yet.
export function dayKey(d){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }

// A day as people read it, in their own language: "21 Oct" / "Oct 21". The app
// showed "10/19", "21/9" and "2026-10-23" on one screen. Takes a "YYYY-MM-DD" day
// key (read as local midnight) or a timestamp.
export const DAY_FMTS = {};

export const dayFmt = () => { const l = getLang(); try { return (DAY_FMTS[l] ??= new Intl.DateTimeFormat(l, { day: "numeric", month: "short" })); } catch { return null; } };

export function fmtDay(x) {
  const m = typeof x === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(x) : null;
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(Number(x));
  if (!Number.isFinite(d.getTime())) return String(x ?? "");
  const f = dayFmt();
  return f ? f.format(d) : d.toDateString().slice(4, 10);
}

export function fmtCooldown(ms) {
  const h = Math.floor(ms/3600000), m = Math.floor((ms%3600000)/60000);
  return t("cd.hm", { h, m });
}

// "today 19:13", "yesterday 08:52", "tomorrow 15:20", else "8 Oct 15:20".
export function fmtWhen(ts) {
  const d = new Date(ts), now = new Date();
  const dayDiff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const time = d.toLocaleTimeString(getLang(), { hour: "2-digit", minute: "2-digit" });
  if (dayDiff === 0) return t("when.today", { time });
  if (dayDiff === -1) return t("when.yesterday", { time });
  if (dayDiff === 1) return t("when.tomorrow", { time });
  return `${fmtDay(ts)} ${time}`;
}

// "now", "1 min. ago", "3 hr. ago", "yesterday": the browser's own words, in the
// app's language. A phone whose clock runs behind says "now", never "in 2 min.".
export function fmtAgo(ts, now = Date.now()) {
  const min = Math.max(0, Math.floor((now - ts) / 60000));
  const [n, unit] = min < 1 ? [0, "second"] : min < 60 ? [min, "minute"] : min < 1440 ? [Math.floor(min / 60), "hour"] : [Math.floor(min / 1440), "day"];
  try { return new Intl.RelativeTimeFormat(getLang(), { numeric: "auto", style: "short" }).format(-n, unit); }
  catch { return fmtWhen(ts); }
}

// The latest payout on Home: shown up to two days, "just paid" within the hour.
// An older one says nothing good about the app, so the line goes away.
const PAYOUT_SHOWN_MS = 48 * 3600000, PAYOUT_FRESH_MS = 3600000;
export function payoutLine(latest, now = Date.now()) {
  if (!latest || !(latest.b3tr > 0) || !(latest.at > 0)) return null;
  const age = now - latest.at;
  if (age >= PAYOUT_SHOWN_MS) return null;
  return { fresh: age < PAYOUT_FRESH_MS, amount: nf(latest.b3tr), ago: fmtAgo(latest.at, now) };
}

export const subTs = (s) => s.submittedAt || localDayTs(s.date) || 0;

export const fmtB3tr = (x) => { try { return new Intl.NumberFormat(getLang(), { maximumFractionDigits: x >= 100 ? 0 : 2 }).format(x); } catch { return String(x); } };
