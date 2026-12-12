#!/usr/bin/env node
// ── GreenUtilityLog bridge for HomeWizard P1 ─────────────────────────────────
// The easiest way to auto-submit a HomeWizard meter: run this once on any always-on
// machine (Raspberry Pi, NAS, desktop). It finds your HomeWizard on the network by
// itself (mDNS), reads the meter total, and pushes it to GreenUtilityLog on an
// interval — no IP to look up, no cron, no jq, no shell scripting.
//
// Zero dependencies (Node ≥18 built-ins only).
//
//   node gul.js                        (asks for your token, then remembers it)
//   node gul.js --token=<token>        (or pass it straight in)
//
// In the repository this file is bridge/index.js; testers download it from the Pages
// site as gul.js, which is why the messages below use the name it was actually run
// under rather than a hard-coded one.
//
// Settings can come from three places, in this order: a command-line flag, then an
// environment variable, then the token saved by a previous run. Flags exist because
// the env-var form this file used to document — GUL_TOKEN=x node gul.js — is bash
// syntax that simply errors on Windows PowerShell, which is where a lot of
// HomeWizard owners are. Env vars still work, unchanged, for Docker and the Home
// Assistant add-on.
//
//   --token=…     device token from the app: Meter → ⚡ Have a P1 reader? →
//                 ⚙️ Automatic setup                              (GUL_TOKEN)
//   --ip=…        skip discovery, use this HomeWizard IP           (HW_IP)
//   --interval=…  seconds between pushes, default 43200, min 60    (INTERVAL_SEC)
//   --url=…       read ANY reader that serves JSON over HTTP       (READ_URL)
//   --field=…     dot-path to the kWh number in that JSON, or several
//                 joined with + to send their sum (a+b)          (READ_FIELD)
//   --tasmota=…   IP of a Tasmota IR head (e.g. Hichi) on the meter (TASMOTA_IP)
//   --ingest=…    override the backend                            (GUL_INGEST_URL)
//   --powerfox=…  read a Powerfox poweropti via the Powerfox cloud: your
//                 Powerfox e-mail; asks for the password once and keeps it in
//                 the private settings file (GUL_POWERFOX_PASS for Docker)
//   --once        push one reading and exit                       (ONCE=1)
//   --forget-last accept a lower total once, after a meter change (GUL_FORGET_LAST=1)
//   --install     run twice a day by itself (Windows Task Scheduler, cron elsewhere)
//   --uninstall   remove that schedule again

// CommonJS on purpose. People download this as one loose gul.js with no package.json
// beside it, and Node before 20.19/22.12 treats such a file as CommonJS: `import`
// there is a SyntaxError before a single line runs. Node 18 (Debian/Raspberry Pi OS
// `apt install nodejs`) is exactly that case. require() works on every version.
"use strict";
const http = require("node:http");
const https = require("node:https");
// Sent with every request as the User-Agent, so the server can tell which bridge
// versions are still out there. The Home Assistant add-on carries the same number
// (ha-addon/gul-bridge/config.yaml); CI checks they match.
const BRIDGE_VERSION = "1.5.8";
const USER_AGENT = `GreenUtilityLog-bridge/${BRIDGE_VERSION} (node ${process.versions.node}; ${process.platform})`;
// No meter, reader or server answer is anywhere near this. A device or proxy that
// streams without end used to fill the bridge's memory.
const MAX_BODY_BYTES = 1024 * 1024;
// Collects a response body, giving up on one larger than MAX_BODY_BYTES.
function collect(res, req, done) {
  let body = "", size = 0;
  res.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY_BYTES) { req.destroy(new Error(`answer larger than ${MAX_BODY_BYTES / 1024} KB — not a meter reading`)); return; }
    body += c;
  });
  res.on("end", () => done(body));
}
const dgram = require("node:dgram");
const { readFileSync, writeFileSync, appendFileSync, statSync, renameSync, chmodSync, realpathSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { basename, join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { release, homedir } = require("node:os");

// --name=value, --name value, or a bare --flag. Unknown flags are ignored rather
// than fatal: a stray argument shouldn't stop someone's meter from reporting. A
// flag that needs a value but got none is an error, though: `--token abc` used to
// save the token "1" over the good one, and every push after that was refused.
// Every flag that takes a value has to be listed here, or `--tasmota 1.2.3.4` reads
// as a bare --tasmota and the IP is dropped as a stray argument.
const VALUE_FLAGS = new Set(["token", "ip", "interval", "url", "field", "ingest", "tasmota", "powerfox-pass"]);
// A value that may also be left out: bare --powerfox means "the account saved by an
// earlier run", and that is how the scheduled job calls it. Only a following word
// that isn't itself a flag is taken, so `--powerfox --install` keeps its --install.
const OPTIONAL_VALUE_FLAGS = new Set(["powerfox"]);
const FLAGS = {};
const MISSING_VALUE = [];
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/i.exec(argv[i]);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (m[2] !== undefined) FLAGS[k] = m[2];
    else if (OPTIONAL_VALUE_FLAGS.has(k)) FLAGS[k] = argv[i + 1] !== undefined && !argv[i + 1].startsWith("-") ? argv[++i] : "1";
    else if (!VALUE_FLAGS.has(k)) FLAGS[k] = "1";
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) FLAGS[k] = argv[++i];
    else MISSING_VALUE.push(k);
  }
}

// An env var that is set but empty counts as unset: GUL_TOKEN="" must not hide the
// token saved by an earlier run.
const pick = (flag, env, fallback = "") =>
  String(FLAGS[flag] ?? (process.env[env] || undefined) ?? fallback).trim();

// MUST match BRIDGE_DEFAULT_API in src/network.js.
const DEFAULT_INGEST = "https://greenutilitylog-rewards.onrender.com/meter-ingest";
const INGEST = pick("ingest", "GUL_INGEST_URL", DEFAULT_INGEST);
// Sending to another server than the default (the test copy of the app, say) gets
// its own saved token, log, scheduled task and cron line. One machine can then
// report to both, instead of the second install silently replacing the first.
const SUFFIX = INGEST === DEFAULT_INGEST ? "" : "-" + (() => {
  try { return new URL(INGEST).hostname.split(".")[0].toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40) || "other"; }
  catch { return "other"; }
})();

// The token is remembered next to this file, so the second run needs no arguments at
// all. Only the token: everything else is either discovered or has a sensible default.
// GUL_DATA_DIR moves that file and the log elsewhere: the Home Assistant add-on sets
// it to /data, the one folder that survives an add-on update or rebuild.
const HERE = process.env.GUL_DATA_DIR || __dirname;
const SELF = basename(process.argv[1] || "index.js");
const CONFIG_FILE = join(HERE, `.gul-bridge${SUFFIX}.json`);
function readSaved() {
  try { return JSON.parse(readFileSync(CONFIG_FILE, "utf8")) || {}; } catch { return {}; }
}
// The saved settings: the token, and when a reading last went through. Written to a
// temporary file and renamed over the old one, so a run that reads it at the same
// moment (a re-install while the hourly job runs) or a crash halfway never sees a
// half-written file — reading one as {} and writing that back is how the token got
// lost. The token this run uses is written every time for the same reason.
function saveConfig(patch) {
  try {
    const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
    const data = { ...readSaved(), ...(TOKEN ? { token: TOKEN } : {}), ...patch };
    // 0600: the token is a credential — anyone holding it can submit readings for
    // this wallet. Ignored on Windows, which has no POSIX modes, but free to ask for.
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(tmp, CONFIG_FILE);
    try { chmodSync(CONFIG_FILE, 0o600); } catch {}   // also tightens an older 0644 file
    return true;
  } catch { return false; }  // read-only dir (Docker) — not worth failing over
}
const saveToken = (token) => saveConfig({ token });
const SAVED = readSaved();
// Where to read, as set by the last --install (saved below). The scheduled task and
// cron line used to carry these as flags: a long line on Windows, and for cron a
// `%` in a --url (Tasmota's /cm?cmnd=Status%2010) cut the command off. Now they
// live in the private settings file next to this script, like the token. A flag on
// the command line still wins.
const READ_FLAGS = ["ip", "url", "tasmota", "field", "interval"];
// A source given now (a flag or its environment variable) replaces the saved
// source as a whole: an --ip typed today used to lose to a --tasmota saved by an
// earlier setup, and the old reader kept being read.
// A Powerfox account counts too (--powerfox=<e-mail> or GUL_POWERFOX_USER), but a
// bare --powerfox does not: that is the scheduled job asking for the saved account.
const SOURCE_SETTINGS = { ip: "HW_IP", url: "READ_URL", tasmota: "TASMOTA_IP", powerfox: "GUL_POWERFOX_USER" };
const sourceGivenNow = Object.entries(SOURCE_SETTINGS).some(([f, env]) => (FLAGS[f] && FLAGS[f] !== "1") || process.env[env]);
// An install from before 16 October kept where to read only in its schedule: the
// --ip/--url/--tasmota/--field/--interval flags on the scheduled task's or cron
// line's command, not in the settings file. Running the install line again (what
// the app asks of an out-of-date helper) then went back to HomeWizard discovery
// and the reader at that address was no longer read. A re-install that finds no
// saved reader takes them from the schedule it is about to replace.
// The reader flags in a schedule's command: the Windows task's XML (schtasks
// /Query /XML) or our cron line. '--k=v' is cron (single-quoted for sh, ' as '\'',
// % as \%), "--k=v" or --k=v the Windows task.
function scheduleReadFlags(text) {
  let line = String(text || "");
  if (/<Exec>|<Arguments>/.test(line)) {
    const tag = (n) => (new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(line) || [])[1] || "";
    line = `${tag("Command")} ${tag("Arguments")}`.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  } else {
    line = line.replace(/\\%/g, "%");
  }
  const found = {};
  for (const k of READ_FLAGS) {
    const m = new RegExp(`(?:^|\\s)(?:'--${k}=((?:[^']|'\\\\'')*)'|"--${k}=([^"]*)"|--${k}=(\\S+))`).exec(line);
    if (m) found[k] = (m[1] !== undefined ? m[1].replace(/'\\''/g, "'") : m[2] ?? m[3]).trim();
  }
  return found;
}
function legacyScheduleRead() {
  if (FLAGS.install !== "1" || (SAVED.read && typeof SAVED.read === "object")) return {};
  let text = "";
  try {
    if (process.platform === "win32") {
      const r = spawnSync("schtasks", ["/Query", "/TN", `GreenUtilityLog${SUFFIX}`, "/XML"], { encoding: "utf8", windowsHide: true });
      if (r.status === 0) text = r.stdout || "";
    } else {
      const r = spawnSync("crontab", ["-l"], { encoding: "utf8" });
      const mark = `# GreenUtilityLog${SUFFIX}`;
      if (r.status === 0) text = (r.stdout || "").split("\n").find((l) => l.trimEnd().endsWith(mark)) || "";
    }
  } catch { return {}; }
  const found = scheduleReadFlags(text);
  // console, not log(): this runs while the file loads, before log exists.
  if (Object.keys(found).length) console.log(`taking the reader settings of your earlier install from its schedule: ${Object.entries(found).map(([k, v]) => `--${k}=${v}`).join(" ")}`);
  return found;
}
const SAVED_READ = (() => {
  const r = SAVED.read && typeof SAVED.read === "object" ? { ...SAVED.read } : legacyScheduleRead();
  if (sourceGivenNow) for (const k of [...Object.keys(SOURCE_SETTINGS), "field"]) delete r[k];
  return r;
})();
// The environment variable behind each saved reader setting. --install saves what
// came in this way just like a flag: a setup done as HW_IP=… node gul.js --install
// used to read the meter once and then schedule a job that knew nothing of it,
// because cron and Task Scheduler don't see the variables of that shell.
const READ_ENV = { ip: "HW_IP", url: "READ_URL", tasmota: "TASMOTA_IP", field: "READ_FIELD", interval: "INTERVAL_SEC" };
const pickRead = (flag, env, fallback = "") => pick(flag, env, SAVED_READ[flag] ?? fallback);

let TOKEN = pick("token", "GUL_TOKEN", SAVED.token || "");
// Scheme and path dropped, as for --tasmota: an address pasted from the browser
// (http://192.168.1.50/) used to become http://http://192.168.1.50//api/v1/data.
const FIXED_IP = pickRead("ip", "HW_IP").replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
// Twelve hours, not one. A reading can only be claimed once per COOLDOWN_MS (20h)
// and /meter-ingest keeps only the newest value, so 23 of 24 hourly pushes are
// discarded. Two a day still leaves a wide margin against the 48h staleness rule,
// and it lets a free-tier backend sleep instead of being woken every hour.
// Seconds, as a plain number. Anything else ("12h", "") used to become NaN, and
// setInterval(fn, NaN) fires as fast as it can — thousands of pushes a second.
const INTERVAL_SEC = Number(pickRead("interval", "INTERVAL_SEC", 43200));
const INTERVAL_MS = (Number.isFinite(INTERVAL_SEC) && INTERVAL_SEC > 0 ? Math.max(60, INTERVAL_SEC) : 43200) * 1000;
const ONCE = FLAGS.once === "1" || process.env.ONCE === "1";
// --due: push only if the last reading that went through is older than this. The
// cron job runs every hour with it, so a laptop that is on at SOME point of the day
// still reports daily — at 00:00 and 12:00 exactly it may well be asleep — and a
// push that failed (server asleep, Wi-Fi down) is simply tried again next hour.
const DUE = FLAGS.due === "1";
const DUE_AFTER_MS = 11 * 60 * 60 * 1000;
// Generic mode: point at ANY reader that returns the meter's kWh total as JSON over
// HTTP without a login (P1 Monitor, a custom endpoint…). READ_URL switches off
// HomeWizard discovery; READ_FIELD is an optional dot-path to the cumulative-kWh
// number (auto-detected if omitted), or several joined with + for their sum.
// --tasmota=<ip>: an IR reading head running Tasmota (Hichi and friends, common on
// German, Austrian and Swiss meters). Its sensor JSON lives at /cm?cmnd=Status%2010
// and the meter total in a group of the meter script, usually SML.Total_in.
const TASMOTA = pickRead("tasmota", "TASMOTA_IP").replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
// What is typed now beats what was saved: a --tasmota given today used to lose to
// a --url saved by an older setup, and the old address kept being read.
const TASMOTA_URL = TASMOTA ? `http://${TASMOTA}/cm?cmnd=Status%2010` : "";
const READ_URL = (FLAGS.url ? pick("url", "READ_URL") : "") || (FLAGS.tasmota ? TASMOTA_URL : "")
  || pickRead("url", "READ_URL") || TASMOTA_URL;
const READ_FIELD = pickRead("field", "READ_FIELD");
// --powerfox=<e-mail> (or bare --powerfox: the account saved by an earlier run).
// The password is never a flag in a scheduled task: it is asked once and kept in
// the private settings file next to this script, like the device token.
// Also when nothing says so now but the last --install was for Powerfox (read.powerfox):
// running --install again, which the guide says to do when something is off, used to
// forget that, and the new schedule went looking for a HomeWizard instead. An install
// from before read.powerfox existed left only the account behind (and --powerfox in
// its schedule), so a re-install that finds an account and no other reader saved
// takes that as Powerfox too. A reader given now (sourceGivenNow) replaces all this.
const SAVED_POWERFOX = !sourceGivenNow && (SAVED_READ.powerfox === true || (
  SAVED_READ.powerfox === undefined && FLAGS.install === "1" && !!SAVED.powerfoxUser && !!SAVED.powerfoxPass
  && !SAVED_READ.ip && !SAVED_READ.url && !SAVED_READ.tasmota));
const POWERFOX = FLAGS.powerfox !== undefined || !!process.env.GUL_POWERFOX_USER || SAVED_POWERFOX;
const PF = {
  user: (FLAGS.powerfox && FLAGS.powerfox !== "1" ? FLAGS.powerfox : (process.env.GUL_POWERFOX_USER || SAVED.powerfoxUser || "")).trim(),
  pass: String(FLAGS["powerfox-pass"] || process.env.GUL_POWERFOX_PASS || SAVED.powerfoxPass || ""),
};
let SAVED_PF_OK = !!(SAVED.powerfoxUser && SAVED.powerfoxPass && SAVED.powerfoxUser === PF.user && SAVED.powerfoxPass === PF.pass);

// A credential is not echoed: a token on screen ends up in screenshots and in the
// scrollback of a shared terminal.
async function askHidden(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  rl._writeToOutput = (str) => { if (!muted) process.stdout.write(str); };
  const answer = await new Promise((res) => { rl.question(question, res); muted = true; });
  rl.close(); process.stdout.write("\n");
  return answer;
}

// Nobody should have to read documentation to find out they forgot the token. When
// there's a terminal to ask in, ask; when there isn't (Docker, a service), fail with
// a message that names the flag AND the env var.
async function ensureToken() {
  // --ask-token: the setup line the app hands out. It carries no token — a token on
  // the command line ends up in the shell's history file — so it always asks, and
  // Enter keeps one saved by an earlier setup.
  if (FLAGS["ask-token"] === "1" && !FLAGS.token && process.stdin.isTTY) {
    const keep = TOKEN ? " — Enter keeps the saved one" : "";
    const answer = await askHidden(`\nPaste your device token (app → Meter → ⚡ Automatic setup; not shown as you paste${keep}): `);
    const given = String(answer || "").trim();
    if (given) TOKEN = given;
    if (!TOKEN) { console.error("No token given — nothing to do."); return false; }
  }
  if (TOKEN) {
    // Given once on the command line, remembered from then on. Saving fails silently
    // on a read-only dir (Docker), which is fine — there the env var supplies it
    // every time anyway.
    if (TOKEN !== SAVED.token && saveToken(TOKEN)) log(FLAGS.install === "1" ? "token saved" : `token saved — next time just run: node ${SELF}`);
    return true;
  }
  if (!process.stdin.isTTY) {
    // Also into the log: a scheduled run has no window, and cron throws stderr away.
    const msg = "No device token. Pass --token=YOUR_TOKEN, or set GUL_TOKEN.";
    console.error(msg);
    toFile(`${new Date().toISOString()} ${msg}`);
    return false;
  }
  const answer = await askHidden("\nPaste your device token (app → Meter → ⚡ Automatic setup; not shown as you paste): ");
  TOKEN = String(answer || "").trim();
  if (!TOKEN) { console.error("No token given — nothing to do."); return false; }
  if (saveToken(TOKEN)) console.log(FLAGS.install === "1" ? "Saved.\n" : `Saved. Next time just run: node ${SELF}\n`);
  return true;
}

// Powerfox needs the account's password once. Asked without echoing it to the
// screen; a run with no terminal (a scheduled task) must already have it saved.
async function ensurePowerfox() {
  if (!POWERFOX) return true;
  if (!PF.user) {
    const msg = "No Powerfox e-mail. Run: node gul.js --powerfox=you@example.com --install";
    console.error(msg); toFile(`${new Date().toISOString()} ${msg}`); return false;
  }
  // The setup line (e-mail written out, run in a terminal) always asks: that is
  // also how a changed Powerfox password gets in. Enter keeps the saved one.
  const setupLine = FLAGS.powerfox && FLAGS.powerfox !== "1" && !FLAGS["powerfox-pass"] && !process.env.GUL_POWERFOX_PASS;
  if (PF.pass && !(setupLine && process.stdin.isTTY)) return true;
  if (!process.stdin.isTTY) {
    const msg = "No Powerfox password saved. Run the setup line once in a terminal: node gul.js --powerfox=" + PF.user + " --install";
    console.error(msg); toFile(`${new Date().toISOString()} ${msg}`); return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  rl._writeToOutput = (str) => { if (!muted) process.stdout.write(str); };
  const keep = PF.pass ? ", Enter keeps the saved one" : "";
  const answer = await new Promise((res) => { rl.question(`Powerfox password for ${PF.user} (not shown as you type${keep}): `, res); muted = true; });
  rl.close(); process.stdout.write("\n");
  PF.pass = String(answer || "") || PF.pass;
  if (!PF.pass) { console.error("No password given — nothing to do."); return false; }
  SAVED_PF_OK = SAVED.powerfoxUser === PF.user && SAVED.powerfoxPass === PF.pass;
  return true;
}

// Everything is also appended to .gul-bridge.log next to this file. A scheduled task
// runs with no window, so without a log there is nothing to look at when a reading
// doesn't arrive. Kept small: rotated to .old at 256 KB. A read-only folder
// (Docker) just means no log file, never a failure.
const LOG_FILE = join(HERE, `.gul-bridge${SUFFIX}.log`);
// Readable by this user only (it names the Powerfox account and the reader's
// address), and a "user:password@" inside a logged address is blanked out.
const noUserinfo = (t) => String(t).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1***@");
function toFile(line) {
  try {
    try { if (statSync(LOG_FILE).size > 256 * 1024) renameSync(LOG_FILE, LOG_FILE + ".old"); } catch {}
    appendFileSync(LOG_FILE, noUserinfo(line) + "\n", { mode: 0o600 });
    if (process.platform !== "win32") { try { if ((statSync(LOG_FILE).mode & 0o077) !== 0) chmodSync(LOG_FILE, 0o600); } catch {} }
  } catch {}
}
const log = (...a) => {
  const line = noUserinfo([new Date().toISOString(), ...a].join(" "));
  console.log(line);
  toFile(line);
};

// ── mDNS discovery ───────────────────────────────────────────────────────────
// HomeWizard Energy devices advertise the `_hwenergy._tcp.local` service. We send
// one PTR query to the multicast group and take the first IPv4 (A record) that
// comes back. Best-effort: if nothing answers, the caller falls back to HW_IP.
function encodeName(name) {
  const parts = name.split(".").filter(Boolean);
  const bufs = parts.map((p) => { const b = Buffer.from(p, "utf8"); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}
function buildQuery(service) {
  const header = Buffer.from([0,0, 0,0, 0,1, 0,0, 0,0, 0,0]); // id0, flags0, qd1
  const q = Buffer.concat([encodeName(service), Buffer.from([0,12, 0,1])]); // QTYPE=PTR(12), QCLASS=IN(1)
  return Buffer.concat([header, q]);
}
// Read a (possibly compressed) DNS name; returns the offset AFTER the name.
function skipName(buf, off) {
  while (off < buf.length) {
    const len = buf[off];
    if (len === 0) return off + 1;
    if ((len & 0xc0) === 0xc0) return off + 2; // compression pointer ends the name
    off += 1 + len;
  }
  return off;
}
// Pull every IPv4 A record out of a DNS response message.
function parseARecords(buf) {
  const ips = [];
  try {
    const qd = buf.readUInt16BE(4);
    const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
    let off = 12;
    for (let i = 0; i < qd; i++) { off = skipName(buf, off); off += 4; } // name + qtype + qclass
    for (let i = 0; i < total && off + 10 <= buf.length; i++) {
      off = skipName(buf, off);
      const type = buf.readUInt16BE(off);
      const rdlen = buf.readUInt16BE(off + 8);
      const rdoff = off + 10;
      if (type === 1 && rdlen === 4 && rdoff + 4 <= buf.length) {
        ips.push(`${buf[rdoff]}.${buf[rdoff + 1]}.${buf[rdoff + 2]}.${buf[rdoff + 3]}`);
      }
      off = rdoff + rdlen;
    }
  } catch { /* malformed packet — ignore */ }
  return ips;
}
// Every HomeWizard device answers to this name: Energy Sockets and kWh meters too,
// and they serve a total_power_import_kwh of their own. Taking the first answer
// pushed a plug's consumption as the meter's. So every address that answers is
// collected, and only one whose /api says it is a P1 meter (HWE-P1) is used.
function discoverAll(timeoutMs = 4000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const found = new Set();
    let done = false;
    const finish = () => { if (done) return; done = true; try { sock.close(); } catch {} resolve([...found]); };
    sock.on("message", (msg) => { for (const ip of parseARecords(msg)) found.add(ip); });
    sock.on("error", finish);
    sock.bind(() => {
      try { sock.setMulticastTTL(255); sock.addMembership("224.0.0.251"); } catch {}
      const q = buildQuery("_hwenergy._tcp.local");
      sock.send(q, 0, q.length, 5353, "224.0.0.251");
    });
    setTimeout(finish, timeoutMs);
  });
}
const isP1 = (info) => String(info?.product_type || "").toUpperCase() === "HWE-P1";
async function discover() {
  const ips = await discoverAll();
  const others = [];
  for (const ip of ips) {
    try {
      const info = await getJson(`http://${ip}/api`, 5000);
      if (isP1(info)) return ip;
      others.push(`${info?.product_name || info?.product_type || "device"} at ${ip}`);
    } catch { /* not answering: not the one */ }
  }
  if (others.length) log(`found HomeWizard devices, but no P1 meter among them (${others.join(", ")}) — add --ip=<your P1 meter's IP>`);
  return null;
}

// ── HomeWizard read + push ───────────────────────────────────────────────────
function getJson(url, timeoutMs = 8000, headers = {}) {
  return new Promise((resolve, reject) => {
    const mod = String(url).toLowerCase().startsWith("https:") ? https : http; // honour https READ_URLs
    const req = mod.get(url, { timeout: timeoutMs, headers: { "User-Agent": USER_AGENT, ...headers } }, (res) => {
      collect(res, req, (body) => {
        // A HomeWizard with its Local API switched off answers 403. Say that, rather
        // than trying to parse the refusal and blaming the JSON field.
        if (res.statusCode === 403 && !headers.Authorization) return reject(new Error(`${url} said 403 — switch on "Local API" for this meter in the HomeWizard Energy app`));
        if ((res.statusCode === 401 || res.statusCode === 403) && headers.Authorization) {
          const e = new Error("Powerfox didn't accept the e-mail and password — run the setup line again"); e.auth = true; return reject(e);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`${url} said ${res.statusCode}: ${short(body)}`));
        try { resolve(JSON.parse(body)); } catch { reject(new Error(`${url} did not return JSON: ${short(body)}`)); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}
// An error page can be a whole HTML document; one line of it is enough to recognise.
const short = (body) => String(body || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);

// HomeWizard ships TWO naming conventions for the same numbers depending on
// firmware/model: the older `total_power_import_*` and the newer `energy_import_*`.
// Handle both, single-total first, then tariff 1 + tariff 2.
function readTotal(data) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const d = data || {};
  for (const key of ["total_power_import_kwh", "energy_import_kwh"]) {
    const v = n(d[key]);
    if (v != null) return v;
  }
  // Both tariff registers, or no reading: one alone is about half the total, and on
  // a first run (or in Docker, with nothing saved) nothing else would catch that.
  for (const [k1, k2] of [["total_power_import_t1_kwh", "total_power_import_t2_kwh"], ["energy_import_t1_kwh", "energy_import_t2_kwh"]]) {
    if (n(d[k1]) != null && n(d[k2]) != null) return +(n(d[k1]) + n(d[k2])).toFixed(3);
  }
  return null;
}
// The number above is the total across BOTH tariff registers, which is what a meter
// actually consumed. A double-tariff meter (the normal case in NL) shows them apart
// as 1.8.1 and 1.8.2 and alternates between them, so the display never matches this
// total and it looks like the reader is wrong. Print the split when the device offers
// it, so the difference explains itself instead of becoming a support question.
function tariffSplit(data) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const d = data || {};
  for (const [k1, k2] of [["total_power_import_t1_kwh", "total_power_import_t2_kwh"], ["energy_import_t1_kwh", "energy_import_t2_kwh"]]) {
    const a = n(d[k1]), b = n(d[k2]);
    if (a != null && b != null) return ` (low ${a} + normal ${b})`;
  }
  return "";
}
// Generic reader: read a dot-path field, or auto-detect a common cumulative-kWh key.
function readGeneric(data, field) {
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : (typeof v === "string" && v.trim() !== "" && Number.isFinite(+v) ? +v : null));
  if (field) {
    // a.b+c.d: the sum of several paths. P1 Monitor and dsmr-reader report the two
    // tariff registers (1.8.1 and 1.8.2) separately and no total, while the meter's
    // consumption is their sum. One missing path gives no reading at all: half the
    // total would look like a meter running backwards.
    const paths = field.split("+").map((f) => f.trim()).filter(Boolean);
    if (!paths.length) return null;
    let sum = 0;
    for (const path of paths) {
      let v = data;
      for (const k of path.split(".")) { if (v == null) break; v = v[k]; }
      const n = num(v);
      if (n == null) return null;
      sum += n;
    }
    return paths.length > 1 ? +sum.toFixed(3) : sum;
  }
  const CANDIDATES = ["total_power_import_kwh", "total_energy_import_kwh", "energy_import_kwh", "import_kwh", "total_kwh", "reading", "value"];
  for (const k of CANDIDATES) { const v = num(data?.[k]); if (v != null) return v; }
  // Tasmota: {"StatusSNS":{"SML":{"Total_in":…}}}. The group is named by the meter
  // script (SML, Power, Strom…), so every group is looked at.
  const groups = data?.StatusSNS && typeof data.StatusSNS === "object" ? data.StatusSNS : data;
  for (const g of Object.values(groups || {})) {
    if (g && typeof g === "object") { const v = num(g.Total_in ?? g.total_in ?? g.Total_In); if (v != null) return v; }
  }
  return readTotal(data || {}); // fall back to HomeWizard-style t1+t2
}
// Powerfox (poweropti): the reading comes from the Powerfox cloud, with the
// account's e-mail and password as basic auth. A_Plus is the meter total; some
// meters only report the two tariff registers, then it is their sum. A refused
// data transfer (switched off in the Powerfox app) is a 200 with StatusCode 412.
const POWERFOX_API = String(process.env.GUL_POWERFOX_URL || "https://backend.powerfox.energy/api/2.0").replace(/\/$/, "");
async function readPowerfox(user, pass) {
  const auth = "Basic " + Buffer.from(`${user}:${pass}`, "utf8").toString("base64");
  const d = await getJson(`${POWERFOX_API}/my/main/current?unit=kwh`, 20000, { Authorization: auth, Accept: "application/json" });
  if (d && d.StatusCode === 412) throw new Error("Powerfox refused to share the data — switch on data transfer (Datenfreigabe) in the Powerfox app");
  if (d && d.Outdated === true) { const e = new Error("Powerfox only has an old reading — is the poweropti online? Nothing sent."); e.stale = true; throw e; }
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (n(d?.A_Plus) != null && d.A_Plus > 0) return { reading: d.A_Plus, split: n(d.A_Plus_HT) != null && n(d.A_Plus_NT) != null ? ` (low ${d.A_Plus_NT} + normal ${d.A_Plus_HT})` : "" };
  if (n(d?.A_Plus_HT) != null || n(d?.A_Plus_NT) != null) {
    const sum = +((n(d.A_Plus_HT) || 0) + (n(d.A_Plus_NT) || 0)).toFixed(3);
    if (sum > 0) return { reading: sum, split: ` (low ${d.A_Plus_NT || 0} + normal ${d.A_Plus_HT || 0})` };
  }
  throw new Error("Powerfox sent no meter total — is your main device in the Powerfox app the electricity meter?");
}

function pushOnce(reading) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ token: TOKEN, reading });
    const u = new URL(INGEST);
    const mod = u.protocol === "https:" ? https : http;
    // 90 s: a free-tier backend asleep since the last push takes ~30-60 s to wake,
    // and with two pushes a day nearly every push is the one that wakes it.
    const req = mod.request(u, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), "User-Agent": USER_AGENT }, timeout: PUSH_TIMEOUT_MS }, (res) => {
      collect(res, req, (body) => {
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(body);
        const err = new Error(`server said ${res.statusCode}: ${short(body)}`);
        err.status = res.statusCode;
        err.retry = res.statusCode === 502 || res.statusCode === 503 || res.statusCode === 504 || res.statusCode === 429;
        reject(err);
      });
    });
    req.on("timeout", () => { const e = new Error("no answer from the server (timeout)"); e.retry = true; req.destroy(e); });
    req.on("error", (e) => { if (e.retry === undefined) e.retry = true; reject(e); }); // network errors: worth another try
    req.end(payload);
  });
}
const PUSH_TIMEOUT_MS = Number(process.env.GUL_PUSH_TIMEOUT_MS) || 90000;
const RETRY_WAIT_MS = Number(process.env.GUL_RETRY_WAIT_MS) || 20000;
// Three tries, 20 s apart, for the failures that pass on their own: a backend still
// waking ("warming up" 503), a proxy 502, a dropped connection. A 401 (bad token)
// or 400 (bad reading) will not improve by asking again, so those fail at once.
async function push(reading) {
  for (let attempt = 1; ; attempt++) {
    try { return await pushOnce(reading); }
    catch (e) {
      if (!e.retry || attempt >= 3) throw e;
      log(`${e.message} — trying again in ${RETRY_WAIT_MS / 1000}s (${attempt}/3)`);
      await new Promise((r) => setTimeout(r, RETRY_WAIT_MS));
    }
  }
}

let lastIp = FIXED_IP || null;
// --forget-last, or GUL_FORGET_LAST=1 for the Home Assistant add-on and Docker, which
// can't pass a flag: after a meter change the remembered total is higher than
// anything the new meter reports, and every reading was refused, forever. Honoured
// once per start, by the first cycle that gets a reading: left on in a long-running
// add-on, it would otherwise wave every lower reading through, also a broken one.
let forgetLast = FLAGS["forget-last"] === "1" || process.env.GUL_FORGET_LAST === "1";
// Set when the server refused the device token (401), so the long-running loop can
// wait hours instead of minutes before asking again (see main()).
let tokenRefused = false;
async function cycle() {
  tokenRefused = false;
  try {
    let reading, split = "";
    if (POWERFOX) {
      ({ reading, split } = await readPowerfox(PF.user, PF.pass));
      if (!SAVED_PF_OK) { saveConfig({ powerfoxUser: PF.user, powerfoxPass: PF.pass }); SAVED_PF_OK = true; }
    } else if (READ_URL) {
      // Generic mode — any HTTP/JSON reader.
      const data = await getJson(READ_URL);
      reading = readGeneric(data, READ_FIELD);
      if (reading == null) { log(`couldn't find a kWh number at ${READ_URL}${READ_FIELD ? ` (field "${READ_FIELD}")` : ""} — add --field=<dot.path>.`); return false; }
      // Also here: the guide's own "any reader" example points --url at a HomeWizard's
      // /api/v1/data, so this path sees tariff registers just as often as the other.
      if (!READ_FIELD) split = tariffSplit(data);
    } else {
      // HomeWizard mode — discover on the network, then read the local API.
      if (!lastIp) { lastIp = await discover(); if (lastIp) log(`found HomeWizard at ${lastIp}`); }
      if (!lastIp) { log("no HomeWizard found on the network — add --ip=<ip>, or --url=<url> for another reader."); return false; }
      const data = await getJson(`http://${lastIp}/api/v1/data`);
      reading = readTotal(data);
      if (reading == null) { log("couldn't find a total import kWh — is this a HomeWizard P1? (or use --url=)"); return false; }
      split = tariffSplit(data);
    }
    // Not worth sending: a reader that just rebooted reports 0 until its first
    // telegram, and a meter total never goes down. Sent anyway, such a number
    // replaced the good one on the server and the next claim was refused.
    if (!(typeof reading === "number" && Number.isFinite(reading) && reading > 0)) {
      log(`the reader gave ${reading} — not a meter total, nothing sent`); return false;
    }
    if (forgetLast) {
      saveConfig({ lastReading: null, prevReading: null });
      forgetLast = false;
      log("forgot the total sent last time (forget-last) — this reading counts as the new starting point");
    }
    const saved = readSaved();
    const prevSent = Number(saved.lastReading);
    // The one sent before that: tells a misread total from a new meter. A single bad
    // telegram (ten times the real total, say) used to be remembered as the "last"
    // and every real reading after it refused, for good.
    const beforeThat = Number(saved.prevReading);
    let next = { lastReading: reading, prevReading: Number.isFinite(prevSent) && prevSent > 0 ? prevSent : null };
    if (Number.isFinite(prevSent) && prevSent > 0 && reading < prevSent - 0.001) {
      if (Number.isFinite(beforeThat) && beforeThat > 0 && reading >= beforeThat - 0.001) {
        // Between the two: the last one was the odd one out.
        log(`the ${prevSent} kWh sent last time looks misread: ${reading} kWh follows on from the ${beforeThat} kWh before it — sending this one`);
        next = { lastReading: reading, prevReading: beforeThat };
      } else {
        log(`the reader gave ${reading} kWh, lower than the ${prevSent} kWh sent last time — a meter never goes down, so nothing was sent. A new meter? Run once with --forget-last (Home Assistant add-on: switch on forget_last and restart it).`);
        return false;
      }
    }
    const body = await push(reading);
    // The server says when a reading can next be paid (its cooldown). --due then
    // pushes at that hour instead of up to 11 hours later.
    let nextAt = null;
    try { const n = Number(JSON.parse(body || "{}").nextAt); if (Number.isFinite(n) && n > 0) nextAt = n; } catch {}
    saveConfig({ lastPushAt: Date.now(), nextAt, ...next });
    log(`pushed ${reading} kWh ✓${split}`);
    return true;
  } catch (e) {
    // Powerfox down or the poweropti offline right now: keep the login anyway, so
    // the scheduled runs can try again. Only a refused login is not kept.
    if (POWERFOX && !e.auth && !SAVED_PF_OK && PF.user && PF.pass) { saveConfig({ powerfoxUser: PF.user, powerfoxPass: PF.pass }); SAVED_PF_OK = true; }
    log("cycle failed:", e?.message || e);
    if (e?.status === 401) {
      tokenRefused = true;
      log("the server does not accept this device token — asking again won't change that. Get a new one in the app (Meter → ⚡ Automatic setup) and put it in: --ask-token --install on a computer, the token field in the Home Assistant add-on, GUL_TOKEN in Docker.");
    }
    if (!READ_URL && !POWERFOX) lastIp = FIXED_IP || null; // re-discover next time in case the IP changed
    return false;
  }
}

// ── Running without a window open ────────────────────────────────────────────
// Until now the only way to keep pushing was to leave a PowerShell window open on a
// machine that never sleeps. That is a poor thing to ask of someone, and it is the
// most common way this quietly stops working: the window gets closed, no reading
// arrives, and nothing anywhere says so.
//
// Windows has Task Scheduler for exactly this. One task running `--once` twice a day
// needs no window, survives a reboot, and needs no admin rights. The schedule matches
// the push interval for the same reason it was chosen: a reading only has to be under
// 48 hours old, so twice a day leaves room for two missed runs.
// The flags the scheduled job still needs on its command line: where to send, and
// whether it is Powerfox. Where to read is in the settings file (READ_FLAGS).
// Returned as separate words, for the caller to quote the way its scheduler wants.
function keptArgs() {
  // Only --ingest: it picks which settings file is read (SUFFIX). The rest is in
  // that file (see READ_FLAGS). Given as GUL_INGEST_URL it is written out as the
  // flag: the scheduled job doesn't see this shell's variables, so it read the
  // default server's settings file and said "No device token".
  return [...(INGEST !== DEFAULT_INGEST ? [`--ingest=${INGEST}`] : []),
    // Powerfox: only that it is Powerfox — the account comes from the settings file.
    ...(POWERFOX ? ["--powerfox"] : [])];
}
function keptFlags() {
  // Task Scheduler splits the command at spaces like any Windows program does; an
  // argument with one in it goes in double quotes (a URL never holds a " itself).
  return keptArgs().map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
}

function taskCommand(action) {
  const node = process.execPath;                 // the node that is running us
  const script = process.argv[1];                // this file, wherever it was saved
  const name = TASK_NAME;
  if (action === "uninstall") return ["schtasks", ["/Delete", "/TN", name, "/F"]];
  // Where to send (--ingest) and whether it is Powerfox; where to READ is in the
  // settings file next to this script (READ_FLAGS), saved by this --install.
  const keep = keptFlags();
  // schtasks wants the whole command as ONE argument.
  // Every hour with --due, like cron: it only pushes once the last reading is 11 h
  // old, so twice a day in practice — but a run that failed (the PC just woke and
  // Wi-Fi wasn't back yet) is tried again the next hour instead of 12 hours later.
  const cmd = `"${node}" "${script}" --once --due${keep ? " " + keep : ""}`;
  // node.exe is a console program, so Task Scheduler opened a window for it every
  // hour, even when nothing was due. conhost --headless runs it without one; it
  // exists from Windows 10 1809 (build 17763) on, so older builds keep the window.
  const build = Number(String(release()).split(".")[2]) || 0;
  const run = build >= 17763 ? `conhost.exe --headless ${cmd}` : cmd;
  return ["schtasks", ["/Create", "/TN", name, "/TR", run, "/SC", "HOURLY", "/MO", "1", "/F"]];
}

// A task made by schtasks /Create keeps Windows' defaults: it only starts on mains
// power and a run missed while the PC slept is skipped. On a laptop that can mean
// no reading for days. The ScheduledTasks PowerShell module (Windows 8+) can change
// both. Best effort: the task already exists and works on mains power either way.
function relaxPowerSettings() {
  const ps = `Set-ScheduledTask -TaskName ${TASK_NAME} -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) | Out-Null`;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  if (r.status === 0) log("also set to run on battery, and to catch up a run missed while the PC was asleep.");
  else log("note: could not allow the task on battery power — it runs when the PC is plugged in.");
}

// Mac, Linux, Raspberry Pi: the same idea with cron — one line in the user's own
// crontab, marked so it can be found again, replaced on a re-install and removed
// by --uninstall. Everything else in that crontab is kept exactly as it was.
const TASK_NAME = `GreenUtilityLog${SUFFIX}`;
const CRON_MARK = `# GreenUtilityLog${SUFFIX}`;
// The node to put in the cron line. process.execPath is the RESOLVED path, which
// for Homebrew is a versioned Cellar folder that `brew upgrade` deletes — cron then
// fails every hour, silently. The path the shell finds (/opt/homebrew/bin/node, a
// symlink that follows upgrades) is used instead when it is the same program.
function stableNodePath() {
  try {
    const r = spawnSync("sh", ["-c", "command -v node"], { encoding: "utf8" });
    const p = (r.stdout || "").trim();
    if (p && realpathSync(p) === realpathSync(process.execPath)) return p;
  } catch {}
  return process.execPath;
}
// nvm and snap keep node in a folder per version, which an upgrade removes: cron
// then fails every hour without a word. Said at install, with what to do.
function warnVersionedNode(nodePath) {
  if (/[\/]\.nvm[\/]versions[\/]|[\/]snap[\/]node[\/]\d/.test(nodePath)) {
    log(`NOTE: cron will run ${nodePath}, a node that an nvm/snap upgrade removes. After upgrading Node, run --install again (or install Node from nodejs.org).`);
  }
  // fnm's per-shell directory is removed when that shell's session is cleaned up:
  // the scheduled job would then find no node at all.
  if (/fnm_multishells|[\/]fnm[\/]node-versions[\/]/.test(nodePath)) {
    log(`NOTE: cron will run ${nodePath}, a node managed by fnm that can disappear. Install Node from nodejs.org (or point cron at a fixed node) and run --install again.`);
  }
}
// macOS doesn't let cron read files in Desktop, Documents or Downloads (privacy
// protection): every scheduled run then fails with "Operation not permitted", and
// the log next to the script can't be written either. → the folder, or "".
function macProtectedFolder(file) {
  if (process.platform !== "darwin") return "";
  const home = homedir();
  for (const f of ["Desktop", "Documents", "Downloads", "Library/Mobile Documents"]) {
    const dir = `${home}/${f}`;
    if (file === dir || String(file).startsWith(dir + "/")) return f;
  }
  return "";
}
function manageCron(action) {
  const blocked = action === "install" ? macProtectedFolder(process.argv[1]) : "";
  if (blocked) {
    log(`Not scheduled: macOS doesn't let cron run files in ${blocked}, so it would stop without a word. Move gul.js to your home folder and install from there:\n  mkdir -p ~/GreenUtilityLog && mv "${process.argv[1]}" ~/GreenUtilityLog/ && cd ~/GreenUtilityLog && node gul.js --install`);
    return 1;
  }
  // Single-quoted for sh: a space in a path or an & in --url would otherwise split
  // or background the command. ' itself becomes '\''.
  const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
  const keep = keptArgs().map((a) => (a.startsWith("--ingest=") ? q(a) : a)).join(" ");
  const nodePath = stableNodePath();
  if (action === "install") warnVersionedNode(nodePath);
  const cmd = `${q(nodePath)} ${q(process.argv[1])} --once --due${keep ? " " + keep : ""}`;
  // Every hour, but --due makes it push only when the last reading is 11 h old:
  // twice a day in practice, and caught up within the hour when the machine wakes.
  // Output goes to .gul-bridge.log already; without the redirect cron mails it.
  // cron turns an unescaped % into a newline and feeds the rest to the command as
  // input, so --url=…/cm?cmnd=Status%2010 would arrive cut off at the %. Escaped as
  // \% here only: cron takes the backslash out again, and the Windows task has no
  // such rule.
  // A minute of its own (picked at install), not :00 — every install pushing at the
  // same moment met a server still waking up, and got 503s and retries.
  const minute = Math.floor(Math.random() * 60);
  const line = `${minute} * * * * ${cmd.replace(/%/g, "\\%")} >/dev/null 2>&1 ${CRON_MARK}`;
  const manual = () => {
    log(`Add it yourself: run  crontab -e  and paste this line:\n  ${line}`);
    return 1;
  };

  const cur = spawnSync("crontab", ["-l"], { encoding: "utf8" });
  if (cur.error) { log("cron is not available on this machine."); return manual(); }
  // An empty crontab is an error on most systems ("no crontab for you"). Any OTHER
  // failure means we could not read it — and writing then would wipe it.
  let existing = "";
  if (cur.status === 0) existing = cur.stdout || "";
  else if (!/no crontab/i.test(cur.stderr || "")) {
    log(`could not read your crontab: ${(cur.stderr || "").trim()}`);
    return manual();
  }
  // Exactly this marker at the end of the line: the default one is a prefix of a
  // per-server one, and installing one must leave the other alone. --uninstall
  // without --ingest removes every one of ours: "stop all of it" is what it means.
  const everything = action === "uninstall" && !FLAGS.ingest && !process.env.GUL_INGEST_URL;
  const ours = (l) => (everything ? /# GreenUtilityLog(-[a-z0-9-]+)?$/.test(l.trimEnd()) : l.trimEnd().endsWith(CRON_MARK));
  const lines = existing.split("\n").filter((l) => l.trim() && !ours(l));
  if (action === "install") lines.push(line);
  const w = spawnSync("crontab", ["-"], { input: lines.join("\n") + "\n", encoding: "utf8" });
  if (w.status !== 0) {
    log(`could not ${action} the cron job: ${`${w.stdout || ""}${w.stderr || ""}`.trim()}`);
    return action === "install" ? manual() : 1;
  }
  log(action === "install"
    ? "Scheduled with cron. Your meter now reports twice a day on its own, and catches up within the hour after the computer was off — you can close this terminal."
    : "Removed. Nothing is scheduled any more.");
  return 0;
}

// --uninstall without --ingest removes every one of ours on Windows too (as with
// cron): a task for a test server kept running after "Nothing is scheduled any more".
function ourWindowsTasks() {
  const r = spawnSync("schtasks", ["/Query", "/FO", "CSV", "/NH"], { encoding: "utf8" });
  if (r.status !== 0) return [TASK_NAME];
  const names = new Set();
  for (const l of String(r.stdout || "").split(/\r?\n/)) {
    const m = /^"\\?(GreenUtilityLog(?:-[a-z0-9-]+)?)"/i.exec(l.trim());
    if (m) names.add(m[1]);
  }
  return names.size ? [...names] : [TASK_NAME];
}
function manageTask(action) {
  if (process.platform !== "win32") return manageCron(action);
  if (action === "uninstall" && !FLAGS.ingest && !process.env.GUL_INGEST_URL) {
    let ok = true;
    for (const name of ourWindowsTasks()) {
      const r = spawnSync("schtasks", ["/Delete", "/TN", name, "/F"], { encoding: "utf8" });
      if (r.status !== 0 && name === TASK_NAME && !/cannot find|not exist/i.test(`${r.stdout || ""}${r.stderr || ""}`)) ok = false;
    }
    log(ok ? "Removed. Nothing is scheduled any more." : "could not remove the scheduled task — run: schtasks /Delete /TN GreenUtilityLog /F");
    return ok ? 0 : 1;
  }
  const [cmd, args] = taskCommand(action);
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
  if (r.status === 0) {
    if (action === "install") relaxPowerSettings();
    log(action === "install"
      ? "Scheduled. Your meter now reports twice a day on its own — you can close this window."
      : "Removed. Nothing is scheduled any more.");
    return 0;
  }
  // Never leave someone stuck: show what failed AND what to run by hand.
  log(`could not ${action} the scheduled task${out ? `: ${out}` : ""}`);
  // cmd.exe syntax, not PowerShell: Windows PowerShell 5.1 mangles the " inside
  // /TR when it passes them on, and cmd passes them through untouched.
  log(`Run this yourself in a Command Prompt (cmd):\n  ${cmd} ${args.map((a) => (/[ "]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(" ")}`);
  return 1;
}

async function main() {
  if (MISSING_VALUE.length) {
    const msg = `--${MISSING_VALUE[0]} needs a value, like --${MISSING_VALUE[0]}=… — nothing was changed.`;
    console.error(msg); toFile(`${new Date().toISOString()} ${msg}`);
    process.exit(1);
  }
  if (FLAGS.uninstall === "1") process.exit(manageTask("uninstall"));
  const warnHttp = () => {
    if (!/^https:/i.test(INGEST)) log("WARNING: GUL_INGEST_URL is not https — your token would be sent in cleartext. Use the default https endpoint.");
    // Still works on 18 and 20, but those get no security fixes any more, and this
    // runs unattended on a machine that is online all day.
    const major = Number(process.versions.node.split(".")[0]);
    if (major < 22) log(`NOTE: Node ${process.versions.node} no longer gets security updates — install Node 22 or newer (nodejs.org, LTS).`);
  };
  if (FLAGS.install === "1") {
    warnHttp(); // before the setup's own first push
    // A task is useless without a token: it runs unattended and cannot ask.
    if (!(await ensureToken())) process.exit(1);
    if (!(await ensurePowerfox())) process.exit(1);
    // Where to read, for the schedule to find here. A re-install that names no
    // reader keeps the saved one: the guide sends people back to --install for a
    // refused token or a stale reading, and starting from nothing then quietly
    // switched their Tasmota head or Powerfox account back to HomeWizard discovery.
    // A reader named now (flag or environment variable) replaces the saved one as a
    // whole — SAVED_READ has already dropped it then — and --field/--interval given
    // now win over saved ones. Environment variables count like their flags, since
    // the scheduled job won't have them.
    const read = { ...SAVED_READ };
    for (const k of READ_FLAGS) {
      const given = FLAGS[k] && FLAGS[k] !== "1" ? FLAGS[k] : process.env[READ_ENV[k]];
      if (given && String(given).trim()) read[k] = String(given).trim();
    }
    // Saved either way, so a later re-install can tell "this was Powerfox" from
    // "this was a HomeWizard, and a Powerfox account was once tried".
    read.powerfox = POWERFOX;
    saveConfig({ read });
    const code = manageTask("install");
    // And push once, right now. Scheduling alone sends nothing: the task first runs
    // at its next slot, which can be hours away, so someone who has just done
    // everything asked of them still sees no reading arrive and no way to tell
    // whether any of it worked. One cycle here makes the setup verifiable the
    // moment it finishes.
    if (code === 0) {
      log("sending one reading now, so you can see it arrive… (the server may need up to a minute to wake up)");
      if (!(await cycle())) log(`the schedule is set, but this first reading failed (see above). Details of every run: ${LOG_FILE}`);
    }
    process.exit(code);
  }
  if (!(await ensureToken())) process.exit(1);
  if (!(await ensurePowerfox())) process.exit(1);
  // Not due yet: stay silent, or the log gets a line every hour for nothing.
  // A last push "in the future" (the clock was set back) counts as due, or this
  // would stay silent until the clock caught up — days, possibly.
  {
    const saved = readSaved();
    const last = Number(saved.lastPushAt) || 0;
    const next = Number(saved.nextAt) || 0;
    // Due 11 hours after the last push — or earlier, when the server said a reading
    // can be paid sooner than that.
    const dueAt = Math.min(last + DUE_AFTER_MS, next > last ? next : Infinity);
    if (DUE && ONCE && last <= Date.now() && Date.now() < dueAt) process.exit(0);
  }
  const src = POWERFOX ? `Powerfox (${PF.user})` : READ_URL ? `reader ${READ_URL}` : (FIXED_IP ? `HomeWizard ${FIXED_IP}` : "HomeWizard (auto-discover)");
  warnHttp();
  log(`GreenUtilityLog bridge starting — ${src}, pushing every ${INTERVAL_MS / 1000}s to ${INGEST}`);
  const ok = await cycle();
  // Exit 1 on failure, so Task Scheduler / cron / Docker see a failed run instead of
  // "completed successfully" while nothing arrived.
  if (ONCE) process.exit(ok ? 0 : 1);
  // Running on (Docker, the Home Assistant add-on): a failed run tries again within
  // 15 minutes instead of a whole interval later — a reading must be under 48 hours
  // old, and a meter not yet reachable right after boot cost half of that.
  // GUL_RETRY_SOON_MS exists for the tests only.
  const RETRY_SOON_MS = Number(process.env.GUL_RETRY_SOON_MS) || Math.min(INTERVAL_MS, 15 * 60 * 1000);
  // Except a refused token: that one doesn't pass on its own, and asking every 15
  // minutes, forever, only filled the log and the server with the same refusal. A
  // new token means a restart (it is read at start), which starts over anyway. Not
  // never again, though: a refusal the server takes back is still caught that day.
  const TOKEN_REFUSED_WAIT_MS = 6 * 60 * 60 * 1000;
  // After a reading the server couldn't pay yet (it came during the cooldown), it
  // says when one can be paid (nextAt). Running on, the next push waited the whole
  // interval regardless — 12 hours — while the payout only needed the reader's next
  // reading at nextAt (the owner, 12 December: "next reward possible", and nothing
  // until the evening). So the next push goes at nextAt, a minute after it, when
  // that comes before the interval. GUL_NEXT_MARGIN_MS exists for the tests only.
  const NEXT_MARGIN_MS = Number(process.env.GUL_NEXT_MARGIN_MS) || 60 * 1000;
  const okWait = () => {
    const at = Number(readSaved().nextAt) || 0;
    const until = at - Date.now();
    return until > 0 && until + NEXT_MARGIN_MS < INTERVAL_MS ? until + NEXT_MARGIN_MS : INTERVAL_MS;
  };
  const next = (wasOk) => {
    const wait = wasOk ? okWait() : tokenRefused ? TOKEN_REFUSED_WAIT_MS : RETRY_SOON_MS;
    if (wasOk && wait < INTERVAL_MS) log(`the server can pay a reading from ${new Date(Date.now() + wait).toLocaleString()} — sending the next one then`);
    if (!wasOk && tokenRefused) log("trying again in 6 hours, not sooner — the token has to be renewed first (restart after putting the new one in)");
    setTimeout(async () => next(await cycle()), wait);
  };
  next(ok);
}

// Run it. There used to be an "only when invoked directly" guard here that compared
// import.meta.url against `file://${process.argv[1]}` — string concatenation that
// cannot produce a valid file URL. On Windows argv[1] is "C:\Users\you\gul.js", so the
// comparison was `file://C:\Users\you\gul.js` vs `file:///C:/Users/you/gul.js`: never
// equal, for any path. main() was skipped and the script exited printing NOTHING, on
// every Windows machine. The same bug shows up anywhere the path needs escaping — a
// single space is enough, since the real URL has %20 and the concatenation doesn't.
//
// Nothing in this repository imports this file; the exports below exist for ad-hoc
// checks. So run unconditionally and give importers an explicit opt-out, rather than
// inferring "was I run directly?" from a comparison that has to be exactly right on
// three platforms to avoid failing silently.
if (!process.env.GUL_NO_MAIN) main();

module.exports = { buildQuery, parseARecords, skipName, readTotal, readGeneric, scheduleReadFlags };
