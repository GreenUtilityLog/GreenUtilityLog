// ── Is the owner's helper (gul.js) out of date? ──────────────────────────────
// A helper installed before 30 October made a Windows task that opens a console
// window every hour, and nothing told its owner that running the install line
// again fixes it (the owner found out on 27 November). The app now says so.
// gul.js sends "GreenUtilityLog-bridge/x.y.z (node vN; platform)" from 1.5.3 on;
// before that it sent no User-Agent at all (a bare http.request), while every
// other reader does (Home Assistant, curl, PowerShell, ESP firmware), so a push
// without one is taken to be such an old helper.
// The line: 1.5.6, the first where one bad reading no longer stops the helper
// for good and its log keeps no passwords. Raise it only for a fault that a
// re-install fixes, not for every release: each raise asks everyone to act.
const BRIDGE_MIN = "1.5.6";
const OLD_BRIDGE = "bridge <1.5.3";
export function clientOf(req) {
  const ua = String(req.get("user-agent") || "");
  const m = /GreenUtilityLog-bridge\/(\d{1,3}\.\d{1,3}\.\d{1,3})(?: \([^;)]{0,40}; ?(win32|darwin|linux|freebsd|openbsd)\))?/.exec(ua);
  if (m) return { client: `bridge ${m[1]}`, ...(m[2] ? { os: m[2] } : {}) };
  return ua.trim() ? {} : { client: OLD_BRIDGE };
}
const versionBelow = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};
// null, or { version (null when too old to say), os (null when unknown) }.
export function helperStatus(r) {
  if (!r || r.source !== "push") return null;
  if (r.client === OLD_BRIDGE) return { version: null, os: null };
  const m = /^bridge (\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(String(r.client || ""));
  return m && versionBelow(m[1], BRIDGE_MIN) ? { version: m[1], os: r.os || null } : null;
}
