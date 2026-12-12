// The bridge against a fake HomeWizard and a fake backend, as the file people
// actually download: one loose .js with no package.json beside it. CI runs this on
// every Node version the guide promises, because "works on my Node" is how the
// bridge once failed to even start on Node 18.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { mkdtempSync, copyFileSync, readFileSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

// Copied into a bare temp folder, so no package.json can decide the module type.
const dir = mkdtempSync(join(tmpdir(), "gul bridge "));   // a space on purpose
const GUL = join(dir, "gul.js");
copyFileSync(join(__dirname, "index.js"), GUL);

function fake(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(srv));
  });
}
const hw = (req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ total_power_import_t1_kwh: 100.5, total_power_import_t2_kwh: 200.25 }));
};
// Each test reads a different fake meter, but they share one settings file — and
// the bridge refuses a total lower than the one it sent last. Forget it between
// runs unless a test is about exactly that (keepLast).
function forgetLast() {
  const { readdirSync, writeFileSync } = require("node:fs");
  for (const f of readdirSync(dir)) {
    if (!/^\.gul-bridge.*\.json$/.test(f)) continue;
    try { const c = JSON.parse(readFileSync(join(dir, f), "utf8")); if ("lastReading" in c || "prevReading" in c) { delete c.lastReading; delete c.prevReading; writeFileSync(join(dir, f), JSON.stringify(c)); } } catch {}
  }
}
function run(args, env = {}, { keepLast = false } = {}) {
  if (!keepLast) forgetLast();
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [GUL, ...args], { env: { ...process.env, GUL_RETRY_WAIT_MS: "50", ...env } });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (out += c));
    p.on("exit", (code) => resolve({ code, out }));
  });
}

test("pushes the tariff sum and exits 0", async () => {
  const reader = await fake(hw);
  let got = null;
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got = JSON.parse(b); res.end("{}"); }); });
  const r = await run(["--token=t1", "--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  reader.close(); backend.close();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(got, { token: "t1", reading: 300.75 });
  assert.match(r.out, /pushed 300\.75 kWh ✓ \(low 100\.5 \+ normal 200\.25\)/);
  assert.ok(existsSync(join(dir, ".gul-bridge-127.log")), "every run is logged next to the script");
});

test("waits out a backend that is still waking up", async () => {
  const reader = await fake(hw);
  let n = 0;
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => { n++; if (n < 3) { res.statusCode = 503; res.end('{"error":"warming up"}'); } else res.end("{}"); }); });
  const r = await run(["--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  reader.close(); backend.close();
  assert.equal(r.code, 0, r.out);
  assert.equal(n, 3);
});

test("a refused token fails at once, with exit 1, without retrying", async () => {
  const reader = await fake(hw);
  let n = 0;
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => { n++; res.statusCode = 401; res.end('{"error":"unknown device token"}'); }); });
  const r = await run(["--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  reader.close(); backend.close();
  assert.equal(r.code, 1, r.out);
  assert.equal(n, 1);
  assert.match(r.out, /401: \{"error":"unknown device token"\}/);
});

test("a HomeWizard with Local API off is named as such", async () => {
  const reader = await fake((req, res) => { res.statusCode = 403; res.end("forbidden"); });
  const r = await run(["--once", `--ip=127.0.0.1:${reader.address().port}`, "--ingest=http://127.0.0.1:9/x"]);
  reader.close();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Local API/);
});

test("a nonsense --interval falls back to twice a day", async () => {
  const reader = await fake(hw);
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const p = spawn(process.execPath, [GUL, "--interval=12h", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  let out = ""; p.stdout.on("data", (c) => (out += c));
  await new Promise((r) => setTimeout(r, 1500));
  p.kill(); reader.close(); backend.close();
  assert.match(out, /pushing every 43200s/);
  assert.equal((out.match(/pushed /g) || []).length, 1, out);
});

test("the token file stays private", () => {
  if (process.platform === "win32") return;
  const mode = require("node:fs").statSync(join(dir, ".gul-bridge-127.json")).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(JSON.parse(readFileSync(join(dir, ".gul-bridge-127.json"), "utf8")).token, "t1");
});

test("--install on Mac/Linux adds one cron line, keeps the rest, and --uninstall removes it", async () => {
  if (process.platform === "win32") return;
  const { writeFileSync, chmodSync, mkdirSync } = require("node:fs");
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const cronFile = join(dir, "crontab.txt");
  // A stand-in for crontab(1): -l prints the file (or "no crontab"), - replaces it.
  writeFileSync(join(bin, "crontab"), '#!/bin/sh\nif [ "$1" = "-l" ]; then if [ -f "$CRONFILE" ]; then cat "$CRONFILE"; else echo "no crontab for you" >&2; exit 1; fi; elif [ "$1" = "-" ]; then cat > "$CRONFILE"; fi\n');
  chmodSync(join(bin, "crontab"), 0o755);
  writeFileSync(cronFile, "MAILTO=me\n5 4 * * * /usr/bin/backup\n");
  const env = { PATH: `${bin}:${process.env.PATH}`, CRONFILE: cronFile };
  const reader = await fake(hw);
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const flags = [`--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];

  const r = await run(["--install", ...flags], env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Scheduled with cron/);
  assert.match(r.out, /pushed 300\.75 kWh/, "and sends the first reading straight away");
  let tab = readFileSync(cronFile, "utf8");
  assert.match(tab, /MAILTO=me\n5 4 \* \* \* \/usr\/bin\/backup\n/, "the user's own lines stay");
  assert.equal((tab.match(/# GreenUtilityLog/g) || []).length, 1);
  assert.match(tab, /^[0-5]?[0-9] \* \* \* \* .* --once --due '--ingest=/m, "hourly, pushing only when due, to the same server");
  assert.doesNotMatch(tab, /--ip=/, "where to read is in the settings file, not the cron line");
  const cfg = JSON.parse(readFileSync(join(dir, ".gul-bridge-127.json"), "utf8"));
  assert.equal(cfg.read.ip, `127.0.0.1:${reader.address().port}`);
  // What cron runs: no --ip, yet it reads the same HomeWizard.
  const sched = await run(["--once", flags[1]], env);
  assert.match(sched.out, /pushed 300\.75 kWh/, sched.out);

  await run(["--install", ...flags], env);
  tab = readFileSync(cronFile, "utf8");
  assert.equal((tab.match(/# GreenUtilityLog/g) || []).length, 1, "installing again replaces, not duplicates");

  const u = await run(["--uninstall"], env);
  assert.equal(u.code, 0, u.out);
  assert.equal(readFileSync(cronFile, "utf8"), "MAILTO=me\n5 4 * * * /usr/bin/backup\n");
  reader.close(); backend.close();
});

test("--due pushes only when the last reading is 11 hours old, and retries a failure next time", async () => {
  const reader = await fake(hw);
  let n = 0, fail = true;
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => { n++; if (fail) { res.statusCode = 401; res.end("{}"); } else res.end("{}"); }); });
  const flags = ["--once", "--due", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  const cfg = join(dir, ".gul-bridge-127.json");
  const set = (lastPushAt) => { const c = JSON.parse(readFileSync(cfg, "utf8")); c.lastPushAt = lastPushAt; require("node:fs").writeFileSync(cfg, JSON.stringify(c)); };

  set(Date.now() - 12 * 3600e3);
  let r = await run(flags);                       // due, but the server refuses
  assert.equal(r.code, 1, r.out);
  assert.equal(n, 1);
  r = await run(flags);                           // a failure isn't a push: still due
  assert.equal(n, 2);

  fail = false;
  r = await run(flags);                           // goes through now
  assert.equal(r.code, 0, r.out);
  assert.equal(n, 3);
  r = await run(flags);                           // just pushed: not due, silent
  assert.equal(r.code, 0);
  assert.equal(n, 3);
  assert.equal(r.out, "");
  assert.ok(JSON.parse(readFileSync(cfg, "utf8")).token, "the token survives the timestamp being saved");
  reader.close(); backend.close();
});

test("a clock set back doesn't silence --due until it catches up", async () => {
  const reader = await fake(hw);
  let n = 0;
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => { n++; res.end("{}"); }); });
  const flags = ["--once", "--due", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  const cfg = join(dir, ".gul-bridge-127.json");
  const c = JSON.parse(readFileSync(cfg, "utf8")); c.lastPushAt = Date.now() + 30 * 86400e3;
  require("node:fs").writeFileSync(cfg, JSON.stringify(c));
  const r = await run(flags);
  assert.equal(r.code, 0, r.out);
  assert.equal(n, 1, "a last push 'in the future' counts as due");
  reader.close(); backend.close();
});

test("--token with a space instead of = still works, and a bare --token is refused", async () => {
  const reader = await fake(hw);
  const seen = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push(JSON.parse(b).token); res.end("{}"); }); });
  const flags = ["--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  let r = await run(["--token", "spaced", ...flags]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(seen, ["spaced"]);
  r = await run([...flags, "--token"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /--token needs a value/);
  assert.equal(seen.length, 1, "nothing was sent");
  assert.equal(JSON.parse(readFileSync(join(dir, ".gul-bridge-127.json"), "utf8")).token, "spaced", "the saved token is untouched");
  reader.close(); backend.close();
});

test("runs at the same moment never lose the saved token", async () => {
  const reader = await fake(hw);
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const flags = ["--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  const cfg = join(dir, ".gul-bridge-127.json");
  for (let round = 0; round < 8; round++) {
    await Promise.all(Array.from({ length: 6 }, () => run(flags)));
    assert.equal(JSON.parse(readFileSync(cfg, "utf8")).token, "spaced", `round ${round}`);
  }
  reader.close(); backend.close();
});

test("--due pushes as soon as the server said a reading can be paid, even within 11 hours", async () => {
  const reader = await fake(hw);
  let n = 0, nextAt = 0;
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => { n++; res.end(JSON.stringify({ ok: true, nextAt })); }); });
  const flags = ["--once", "--due", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  const cfg = join(dir, ".gul-bridge-127.json");
  const c = JSON.parse(readFileSync(cfg, "utf8")); c.lastPushAt = Date.now() - 12 * 3600e3; require("node:fs").writeFileSync(cfg, JSON.stringify(c));
  nextAt = Date.now() + 2000;                     // the server: payable again in 2 s
  assert.equal((await run(flags)).code, 0);
  assert.equal(n, 1);
  assert.equal((await run(flags)).code, 0);       // not yet
  assert.equal(n, 1);
  await new Promise((r) => setTimeout(r, 2200));
  nextAt = Date.now() + 20 * 3600e3;
  assert.equal((await run(flags)).code, 0);       // now it may: sent, 2 s after the last push
  assert.equal(n, 2);
  assert.equal((await run(flags)).code, 0);       // and then 11 h again
  assert.equal(n, 2);
  reader.close(); backend.close();
});

// ── Powerfox (poweropti) via the Powerfox cloud ─────────────────────────────
function fakePowerfox() {
  const f = { answer: { Outdated: false, Watt: 200, Timestamp: Math.floor(Date.now() / 1000), A_Plus: 1004.5 } };
  f.srv = http.createServer((req, res) => {
    const auth = Buffer.from(String(req.headers.authorization || "").replace(/^Basic /, ""), "base64").toString();
    res.setHeader("content-type", "application/json");
    if (auth !== "me@example.de:pw-123") { res.statusCode = 401; return res.end("{}"); }
    res.end(JSON.stringify(f.answer));
  }).listen(0, "127.0.0.1");
  return new Promise((r) => f.srv.on("listening", () => { f.url = `http://127.0.0.1:${f.srv.address().port}/api/2.0`; r(f); }));
}

test("--powerfox reads the meter total from the Powerfox cloud and keeps the login for later runs", async () => {
  const pf = await fakePowerfox();
  const seen = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push(JSON.parse(b).reading); res.end("{}"); }); });
  const ingest = `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`;
  const env = { GUL_POWERFOX_URL: pf.url };
  let r = await run(["--once", "--powerfox=me@example.de", "--powerfox-pass=pw-123", ingest], env);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(seen, [1004.5]);
  const cfg = JSON.parse(readFileSync(join(dir, ".gul-bridge-127.json"), "utf8"));
  assert.equal(cfg.powerfoxUser, "me@example.de");

  pf.answer = { Outdated: false, Timestamp: Math.floor(Date.now() / 1000), A_Plus: 0, A_Plus_HT: 600.25, A_Plus_NT: 410.5 };
  r = await run(["--once", "--powerfox", ingest], env);               // bare: the saved login
  assert.equal(r.code, 0, r.out);
  assert.equal(seen[1], 1010.75, "only tariff registers: their sum");

  pf.answer = { StatusCode: 412 };
  r = await run(["--once", "--powerfox", ingest], env);
  assert.equal(r.code, 1);
  assert.match(r.out, /switch on data transfer/);

  pf.answer = { Outdated: true, A_Plus: 2000 };
  r = await run(["--once", "--powerfox", ingest], env);
  assert.equal(r.code, 1);
  assert.match(r.out, /old reading/);
  assert.equal(seen.length, 2, "nothing sent for a refused or outdated reading");
  pf.srv.close(); backend.close();
});

test("a wrong Powerfox password is said plainly and not saved", async () => {
  const pf = await fakePowerfox();
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const fresh = mkdtempSync(join(tmpdir(), "gul pf "));
  copyFileSync(join(__dirname, "index.js"), join(fresh, "gul.js"));
  const p = spawn(process.execPath, [join(fresh, "gul.js"), "--once", "--token=t1", "--powerfox=me@example.de", "--powerfox-pass=wrong", `--ingest=http://127.0.0.1:${backend.address().port}/x`], { env: { ...process.env, GUL_POWERFOX_URL: pf.url, GUL_RETRY_WAIT_MS: "50" } });
  let out = ""; p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (out += c));
  const code = await new Promise((r) => p.on("exit", r));
  assert.equal(code, 1);
  assert.match(out, /didn't accept the e-mail and password/);
  const cfg = JSON.parse(readFileSync(join(fresh, ".gul-bridge-127.json"), "utf8"));
  assert.equal(cfg.powerfoxPass, undefined);
  pf.srv.close(); backend.close();
});

test("the scheduled job says --powerfox but never carries the password", async () => {
  // A stand-in crontab on PATH: on Windows --install would make a real scheduled task.
  if (process.platform === "win32") return;
  const pf = await fakePowerfox();
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const tabFile = join(dir, "crontab-pf.txt");
  require("node:fs").writeFileSync(tabFile, "");
  const binDir = mkdtempSync(join(tmpdir(), "fakecron"));
  require("node:fs").writeFileSync(join(binDir, "crontab"), `#!/bin/sh\nif [ "$1" = "-l" ]; then cat "${tabFile}"; else cat > "${tabFile}"; fi\n`, { mode: 0o755 });
  const r = await run(["--install", "--powerfox=me@example.de", "--powerfox-pass=pw-123", `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`], { GUL_POWERFOX_URL: pf.url, PATH: `${binDir}:${process.env.PATH}` });
  assert.equal(r.code, 0, r.out);
  const tab = readFileSync(tabFile, "utf8");
  assert.match(tab, / --powerfox /);
  assert.doesNotMatch(tab, /pw-123/);
  assert.doesNotMatch(tab, /me@example\.de/);
  pf.srv.close(); backend.close();
});

test("--tasmota reads Total_in from a Tasmota IR reading head", async () => {
  let path = "";
  const tasmota = await fake((req, res) => {
    path = req.url;
    res.setHeader("content-type", "application/json");
    // The group name comes from the meter script; "Strom" here, to prove any name works.
    res.end(JSON.stringify({ StatusSNS: { Time: "2026-10-16T10:00:00", Strom: { Total_in: 12345.6789, Total_out: 0, Power_curr: 312 } } }));
  });
  let got = null;
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got = JSON.parse(b); res.end("{}"); }); });
  const r = await run(["--token=t1", "--once", `--tasmota=127.0.0.1:${tasmota.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  tasmota.close(); backend.close();
  assert.equal(r.code, 0, r.out);
  assert.equal(path, "/cm?cmnd=Status%2010");
  assert.deepEqual(got, { token: "t1", reading: 12345.6789 });
});

test("--tasmota and --powerfox take their value after a space too, and a bare --powerfox leaves the next flag alone", async () => {
  let path = "";
  const tasmota = await fake((req, res) => { path = req.url; res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: 4321.5 } } })); });
  const seen = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { seen.push(JSON.parse(b).reading); res.end("{}"); }); });
  const ingest = `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`;
  // Before, the IP was dropped as a stray word and this went looking for a HomeWizard.
  let r = await run(["--token=t1", "--tasmota", `127.0.0.1:${tasmota.address().port}`, "--once", ingest]);
  assert.equal(r.code, 0, r.out);
  assert.equal(path, "/cm?cmnd=Status%2010");
  assert.deepEqual(seen, [4321.5]);

  const pf = await fakePowerfox();
  const env = { GUL_POWERFOX_URL: pf.url };
  r = await run(["--powerfox", "me@example.de", "--powerfox-pass", "pw-123", "--once", ingest], env);
  assert.equal(r.code, 0, r.out);
  assert.equal(seen[1], 1004.5);
  // Bare, with a flag right after it: that flag still counts (--once: push and exit).
  r = await run(["--powerfox", "--once", ingest], env);
  assert.equal(r.code, 0, r.out);
  assert.equal(seen[2], 1004.5, "the saved account was used");
  tasmota.close(); backend.close(); pf.srv.close();
});

test("--field=a+b sends the sum of two tariff registers, and nothing when one is missing", async () => {
  // P1 Monitor's shape: an array with one object, the two registers and no total.
  let answer = [{ CONSUMPTION_KWH_LOW: 4100.125, CONSUMPTION_KWH_HIGH: 3900.5, PRODUCTION_KWH_LOW: 10 }];
  const reader = await fake((req, res) => res.end(JSON.stringify(answer)));
  const seen = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { seen.push(JSON.parse(b).reading); res.end("{}"); }); });
  const flags = ["--once", `--url=http://127.0.0.1:${reader.address().port}/api/v1/smartmeter`, "--field=0.CONSUMPTION_KWH_LOW+0.CONSUMPTION_KWH_HIGH", `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  let r = await run(flags);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(seen, [8000.625]);

  answer = [{ CONSUMPTION_KWH_LOW: 4100.125 }];
  r = await run(flags);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /couldn't find a kWh number/);
  assert.equal(seen.length, 1, "half a total is never sent");
  reader.close(); backend.close();
});

test("a --url with a % never reaches the cron line, where cron would read it as a newline", async () => {
  if (process.platform === "win32") return;
  const { writeFileSync, chmodSync, mkdirSync } = require("node:fs");
  const bin = join(dir, "bin-pct");
  mkdirSync(bin, { recursive: true });
  const cronFile = join(dir, "crontab-pct.txt");
  writeFileSync(join(bin, "crontab"), '#!/bin/sh\nif [ "$1" = "-l" ]; then if [ -f "$CRONFILE" ]; then cat "$CRONFILE"; else echo "no crontab for you" >&2; exit 1; fi; elif [ "$1" = "-" ]; then cat > "$CRONFILE"; fi\n');
  chmodSync(join(bin, "crontab"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}`, CRONFILE: cronFile };
  let path = "";
  const reader = await fake((req, res) => { path = req.url; res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: 55.5 } } })); });
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const url = `http://127.0.0.1:${reader.address().port}/cm?cmnd=Status%2010`;
  const r = await run(["--install", `--url=${url}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`], env);
  assert.equal(r.code, 0, r.out);
  assert.equal(path, "/cm?cmnd=Status%2010", "the run itself uses the URL as given");
  const tab = readFileSync(cronFile, "utf8");
  assert.doesNotMatch(tab, /%|--url/, "the URL is kept in the settings file instead");
  path = "";
  const sched = await run(["--once", `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`], env);
  assert.equal(sched.code, 0, sched.out);
  assert.equal(path, "/cm?cmnd=Status%2010", "and the scheduled run reads it from there");
  await run(["--uninstall"], env);
  reader.close(); backend.close();
});

test("--ask-token takes the token from the prompt, not the command line", async () => {
  // Without a terminal there is no prompt: it falls back to the saved/env token.
  // Here: no saved token and no TTY → refused, and it says how to give one.
  const fresh = mkdtempSync(join(tmpdir(), "gul ask "));
  copyFileSync(join(__dirname, "index.js"), join(fresh, "gul.js"));
  const p = spawn(process.execPath, [join(fresh, "gul.js"), "--ask-token", "--once", "--ingest=http://127.0.0.1:9/x"], { env: { ...process.env, GUL_TOKEN: "" } });
  let out = ""; p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (out += c));
  const code = await new Promise((r) => p.on("exit", r));
  assert.equal(code, 1, out);
  assert.match(out, /No device token/);
});

test("a total that went down, or a 0 from a reader that just rebooted, is not sent", async () => {
  let total = 5000.5;
  const reader = await fake((req, res) => res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: total } } })));
  const seen = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { seen.push(JSON.parse(b).reading); res.end("{}"); }); });
  const flags = ["--once", "--token=t-down", `--tasmota=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  let r = await run(flags);
  assert.equal(r.code, 0, r.out);
  total = 0;
  r = await run(flags, {}, { keepLast: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not a meter total/);
  total = 4999;
  r = await run(flags, {}, { keepLast: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /a meter never goes down/);
  assert.deepEqual(seen, [5000.5], "neither was sent");
  r = await run([...flags, "--forget-last"], {}, { keepLast: true });   // a new meter
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(seen, [5000.5, 4999]);
  reader.close(); backend.close();
});

test("says which bridge version it is, and keeps its settings in GUL_DATA_DIR", async () => {
  const reader = await fake(hw);
  let ua = null;
  const backend = await fake((req, res) => { ua = req.headers["user-agent"]; req.resume(); req.on("end", () => res.end("{}")); });
  const data = mkdtempSync(join(tmpdir(), "gul data "));
  const r = await run(["--token=t-data", "--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`], { GUL_DATA_DIR: data });
  reader.close(); backend.close();
  assert.equal(r.code, 0, r.out);
  assert.match(String(ua), /^GreenUtilityLog-bridge\/\d+\.\d+\.\d+ \(node /);
  assert.ok(existsSync(join(data, ".gul-bridge-127.json")), "settings in the data folder");
  assert.ok(existsSync(join(data, ".gul-bridge-127.log")), "log in the data folder");
});

test("a reader that answers without end is cut off, not read into memory", async () => {
  const reader = await fake((req, res) => {
    res.setHeader("content-type", "application/json");
    res.write('{"total_power_import_kwh": 5, "pad": "');
    const chunk = "x".repeat(64 * 1024);
    const t = setInterval(() => { if (!res.write(chunk)) {} }, 1);
    res.on("close", () => clearInterval(t));
  });
  const backend = await fake((req, res) => { req.resume(); req.on("end", () => res.end("{}")); });
  const r = await run(["--token=t-big", "--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  reader.closeAllConnections?.(); reader.close(); backend.close();
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /larger than 1024 KB/);
});

test("a reader given now replaces the one an earlier setup saved", async () => {
  if (process.platform === "win32") return;
  const { writeFileSync, chmodSync, mkdirSync } = require("node:fs");
  const bin = join(dir, "bin-src");
  mkdirSync(bin, { recursive: true });
  const cronFile = join(dir, "crontab-src.txt");
  writeFileSync(cronFile, "");
  writeFileSync(join(bin, "crontab"), '#!/bin/sh\nif [ "$1" = "-l" ]; then if [ -f "$CRONFILE" ]; then cat "$CRONFILE"; else exit 1; fi; elif [ "$1" = "-" ]; then cat > "$CRONFILE"; fi\n');
  chmodSync(join(bin, "crontab"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}`, CRONFILE: cronFile };
  let tasmotaHits = 0;
  const tasmota = await fake((req, res) => { tasmotaHits++; res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: 55.5 } } })); });
  const homewizard = await fake(hw);
  const seen = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { seen.push(JSON.parse(b).reading); res.end("{}"); }); });
  const ingest = `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`;
  let inst, r;
  try {
    inst = await run(["--install", "--token=t-src", `--tasmota=127.0.0.1:${tasmota.address().port}`, ingest], env);
    tasmotaHits = 0;
    r = await run(["--once", `--ip=127.0.0.1:${homewizard.address().port}`, ingest], env);
    await run(["--uninstall"], env);
  } finally { tasmota.close(); homewizard.close(); backend.close(); }
  assert.equal(inst.code, 0, inst.out);
  assert.equal(r.code, 0, r.out);
  assert.equal(tasmotaHits, 0, "the saved Tasmota head is not read");
  assert.equal(seen.at(-1), 300.75, "the HomeWizard given now is");
});

// ── Re-running --install, setup by environment variables, the long-running loop ──
// Each of these gets a folder of its own (settings, log, a fake crontab), so what one
// saves can't change what another reads.
const CRONTAB_SH = '#!/bin/sh\nif [ "$1" = "-l" ]; then if [ -f "$CRONFILE" ]; then cat "$CRONFILE"; else echo "no crontab for you" >&2; exit 1; fi; elif [ "$1" = "-" ]; then cat > "$CRONFILE"; fi\n';
function sandbox(name) {
  const { writeFileSync, mkdirSync } = require("node:fs");
  const d = mkdtempSync(join(tmpdir(), `gul ${name} `));
  const script = join(d, "gul.js");
  copyFileSync(join(__dirname, "index.js"), script);
  const bin = join(d, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "crontab"), CRONTAB_SH, { mode: 0o755 });
  const cronFile = join(d, "crontab.txt");
  const base = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CRONFILE: cronFile, GUL_RETRY_WAIT_MS: "50" };
  const exec = (cmd, args, env = {}) => new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...base, ...env } });
    let out = "";
    p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (out += c));
    p.on("exit", (code) => resolve({ code, out }));
  });
  const cfgFile = join(d, ".gul-bridge-127.json");
  return {
    dir: d,
    run: (args, env) => exec(process.execPath, [script, ...args], env),
    tab: () => (existsSync(cronFile) ? readFileSync(cronFile, "utf8") : ""),
    cfg: () => JSON.parse(readFileSync(cfgFile, "utf8")),
    setCfg: (patch) => writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(readFileSync(cfgFile, "utf8")), ...patch })),
    writeCfg: (c) => writeFileSync(cfgFile, JSON.stringify(c)),
    // Runs the command of our cron line the way cron would: through sh, with cron's
    // \% turned back into %, and none of this shell's GUL_*/HW_IP variables.
    runCron: () => {
      const line = readFileSync(cronFile, "utf8").split("\n").find((l) => /# GreenUtilityLog/.test(l));
      const cmd = line.replace(/^[0-5]?[0-9] \* \* \* \* /, "").replace(/ >\/dev\/null 2>&1 # GreenUtilityLog.*$/, "").replace(/\\%/g, "%");
      return exec("sh", ["-c", cmd]);
    },
  };
}
// A fake backend that keeps every reading it was sent.
async function recorder() {
  const seen = [];
  const srv = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { seen.push(JSON.parse(b)); res.end("{}"); }); });
  return { srv, seen, url: `http://127.0.0.1:${srv.address().port}/meter-ingest` };
}

test("--install again with no reader named keeps the saved one (here a Tasmota head)", async () => {
  if (process.platform === "win32") return;
  const sb = sandbox("reinstall");
  let hits = 0;
  const tasmota = await fake((req, res) => { hits++; res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: 777.5 } } })); });
  const homewizard = await fake(hw);
  const be = await recorder();
  try {
    let r = await sb.run(["--install", "--token=t-re", `--tasmota=127.0.0.1:${tasmota.address().port}`, `--ingest=${be.url}`]);
    assert.equal(r.code, 0, r.out);
    // What the guide says for a 401 or a stale reading: the same line, without the reader.
    r = await sb.run(["--install", `--ingest=${be.url}`]);
    assert.equal(r.code, 0, r.out);
    assert.equal(sb.cfg().read.tasmota, `127.0.0.1:${tasmota.address().port}`, "the Tasmota head is still saved");
    assert.equal(hits, 2, "and was read by both setups");
    sb.setCfg({ lastPushAt: Date.now() - 12 * 3600e3 });
    r = await sb.runCron();
    assert.equal(r.code, 0, r.out);
    assert.equal(hits, 3, "the schedule reads it too");
    assert.deepEqual(be.seen.map((s) => s.reading), [777.5, 777.5, 777.5]);
    // A reader named now still replaces it. (Another fake meter, with a lower total.)
    sb.setCfg({ lastReading: null });
    r = await sb.run(["--install", `--ip=127.0.0.1:${homewizard.address().port}`, `--ingest=${be.url}`]);
    assert.equal(r.code, 0, r.out);
    assert.equal(sb.cfg().read.tasmota, undefined);
    assert.equal(be.seen.at(-1).reading, 300.75);
  } finally { tasmota.close(); homewizard.close(); be.srv.close(); }
});

test("--install again keeps reading Powerfox, also after a setup made before 1.5.4", async () => {
  if (process.platform === "win32") return;
  const pf = await fakePowerfox();
  const homewizard = await fake(hw);
  const be = await recorder();
  const env = { GUL_POWERFOX_URL: pf.url };
  try {
    const sb = sandbox("pf reinstall");
    let r = await sb.run(["--install", "--token=t-pf", "--powerfox=me@example.de", "--powerfox-pass=pw-123", `--ingest=${be.url}`], env);
    assert.equal(r.code, 0, r.out);
    r = await sb.run(["--install", `--ingest=${be.url}`], env);
    assert.equal(r.code, 0, r.out);
    assert.match(sb.tab(), / --powerfox /, "the new schedule still says Powerfox");
    assert.equal(be.seen.at(-1).reading, 1004.5, "and the re-install itself read Powerfox");

    // The settings an older version left behind: the account, and read without it.
    const old = sandbox("pf old");
    old.writeCfg({ token: "t-pf", powerfoxUser: "me@example.de", powerfoxPass: "pw-123", read: {} });
    r = await old.run(["--install", `--ingest=${be.url}`], env);
    assert.equal(r.code, 0, r.out);
    assert.match(old.tab(), / --powerfox /);
    assert.equal(old.cfg().read.powerfox, true, "remembered from now on");

    // Another reader named now replaces Powerfox, in the schedule too.
    old.setCfg({ lastReading: null });
    r = await old.run(["--install", `--ip=127.0.0.1:${homewizard.address().port}`, `--ingest=${be.url}`], env);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(old.tab(), /--powerfox/);
    assert.equal(old.cfg().read.powerfox, false);
    assert.equal(be.seen.at(-1).reading, 300.75);
  } finally { pf.srv.close(); homewizard.close(); be.srv.close(); }
});

test("a setup done with environment variables is carried into the schedule", async () => {
  if (process.platform === "win32") return;
  const sb = sandbox("env");
  const homewizard = await fake(hw);
  const be = await recorder();
  try {
    // A % in the server address too: cron would cut the line there unless escaped.
    const ingest = `${be.url}?tag=a%20b`;
    const r = await sb.run(["--install"], { GUL_TOKEN: "t-env", GUL_INGEST_URL: ingest, HW_IP: `127.0.0.1:${homewizard.address().port}` });
    assert.equal(r.code, 0, r.out);
    assert.match(sb.tab(), /'--ingest=http:\/\/127\.0\.0\.1:\d+\/meter-ingest\?tag=a\\%20b'/, "the server is in the cron line, its % escaped");
    assert.equal(sb.cfg().read.ip, `127.0.0.1:${homewizard.address().port}`, "HW_IP is saved like --ip");
    sb.setCfg({ lastPushAt: Date.now() - 12 * 3600e3 });
    const sched = await sb.runCron();
    assert.equal(sched.code, 0, sched.out);
    assert.deepEqual(be.seen.at(-1), { token: "t-env", reading: 300.75 }, "the schedule finds the token and the meter");
    assert.equal(be.seen.length, 2);
  } finally { homewizard.close(); be.srv.close(); }
});

test("--ip with http:// and a path pasted in still reads the meter", async () => {
  const sb = sandbox("ip scheme");
  const homewizard = await fake(hw);
  const be = await recorder();
  try {
    let r = await sb.run(["--once", "--token=t-ip", `--ip=http://127.0.0.1:${homewizard.address().port}/`, `--ingest=${be.url}`]);
    assert.equal(r.code, 0, r.out);
    r = await sb.run(["--once", `--ingest=${be.url}`], { HW_IP: `HTTP://127.0.0.1:${homewizard.address().port}/api` });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(be.seen.map((s) => s.reading), [300.75, 300.75]);
  } finally { homewizard.close(); be.srv.close(); }
});

// One misread telegram (ten times the real total) used to be remembered as the last
// total sent, and every real reading after it was refused — for good.
async function sequence(values) {
  let n = 0;
  const reader = await fake((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ total_power_import_kwh: values[n++] })); });
  const got = [];
  const backend = await fake((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.push(JSON.parse(b).reading); res.end("{}"); }); });
  const flags = ["--token=t-seq", "--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`];
  const outs = [];
  forgetLast();
  for (let i = 0; i < values.length; i++) outs.push(await run(flags, {}, { keepLast: true }));
  reader.close(); backend.close();
  return { got, outs };
}
test("a single misread total doesn't silence the bridge: the next real one goes through", async () => {
  const { got, outs } = await sequence([8421.3, 84213, 8421.9, 8422.4]);
  assert.deepEqual(got, [8421.3, 84213, 8421.9, 8422.4]);
  assert.match(outs[2].out, /84213 kWh sent last time looks misread/);
});
test("a new meter (lower than both totals before it) is still refused without --forget-last", async () => {
  const { got, outs } = await sequence([1000, 1001, 5]);
  assert.deepEqual(got, [1000, 1001]);
  assert.match(outs[2].out, /lower than the 1001 kWh sent last time/);
});

test("GUL_FORGET_LAST=1 lets a new meter's lower total through, like --forget-last", async () => {
  const sb = sandbox("forget");
  let total = 5000.5;
  const reader = await fake((req, res) => res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: total } } })));
  const be = await recorder();
  const flags = ["--once", "--token=t-new", `--tasmota=127.0.0.1:${reader.address().port}`, `--ingest=${be.url}`];
  try {
    assert.equal((await sb.run(flags)).code, 0);
    total = 12.5;                                  // the new meter
    let r = await sb.run(flags);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /forget_last/, "the refusal names the add-on's way out too");
    r = await sb.run(flags, { GUL_FORGET_LAST: "1" });
    assert.equal(r.code, 0, r.out);
    total = 11;                                    // and from then on it counts from there
    r = await sb.run(flags);
    assert.equal(r.code, 1, r.out);
    assert.deepEqual(be.seen.map((s) => s.reading), [5000.5, 12.5]);
  } finally { reader.close(); be.srv.close(); }
});

test("running on, a refused token waits hours before asking again; other failures retry soon", async () => {
  const homewizard = await fake(hw);
  let status = 401, n = 0;
  const be = await fake((req, res) => { req.resume(); req.on("end", () => { n++; res.statusCode = status; res.end('{"error":"nope"}'); }); });
  const runFor = async (ms) => {
    const p = spawn(process.execPath, [GUL, "--token=t-loop", `--ip=127.0.0.1:${homewizard.address().port}`, `--ingest=http://127.0.0.1:${be.address().port}/x`],
      { env: { ...process.env, GUL_RETRY_SOON_MS: "100", GUL_RETRY_WAIT_MS: "50", GUL_DATA_DIR: mkdtempSync(join(tmpdir(), "gul loop ")) } });
    let out = ""; p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (out += c));
    await new Promise((r) => setTimeout(r, ms));
    p.kill();
    return out;
  };
  try {
    let out = await runFor(1500);
    assert.equal(n, 1, out);
    assert.match(out, /does not accept this device token/);
    assert.match(out, /trying again in 6 hours/);
    status = 500; n = 0;
    out = await runFor(1500);
    assert.ok(n >= 3, `a server error is tried again soon (${n} tries): ${out}`);
  } finally { homewizard.close(); be.close(); }
});

test("running on, a reading during the cooldown is followed by one at nextAt, not a whole interval later", async () => {
  const homewizard = await fake(hw);
  const pushes = [];
  let nextAt = 0;
  const be = await fake((req, res) => { req.resume(); req.on("end", () => { pushes.push(Date.now()); res.end(JSON.stringify({ ok: true, nextAt })); }); });
  // The first push: payable again in 1.5 s (still in the cooldown). The second: payable now, so 20 h.
  nextAt = Date.now() + 1500;
  const p = spawn(process.execPath, [GUL, "--token=t-next", `--ip=127.0.0.1:${homewizard.address().port}`, `--ingest=http://127.0.0.1:${be.address().port}/x`],
    { env: { ...process.env, GUL_NEXT_MARGIN_MS: "100", GUL_RETRY_WAIT_MS: "50", GUL_DATA_DIR: mkdtempSync(join(tmpdir(), "gul next ")) } });
  let out = ""; p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (out += c));
  try {
    await new Promise((r) => { const iv = setInterval(() => { if (pushes.length) { clearInterval(iv); r(); } }, 20); });
    nextAt = Date.now() + 20 * 3600e3;
    await new Promise((r) => setTimeout(r, 3500));
    assert.equal(pushes.length, 2, `a second push at nextAt, and no third: ${out}`);
    assert.ok(pushes[1] - pushes[0] >= 1400, "not before nextAt");
    assert.match(out, /sending the next one then/);
  } finally { p.kill(); homewizard.close(); be.close(); }
});

test("one tariff register alone is no reading: nothing is pushed", async () => {
  const reader = await fake((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ total_power_import_t1_kwh: 100.5 })); });
  let pushed = false;
  const backend = await fake((req, res) => { pushed = true; res.end("{}"); });
  const r = await run(["--token=t1", "--once", `--ip=127.0.0.1:${reader.address().port}`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  reader.close(); backend.close();
  assert.notEqual(r.code, 0, r.out);
  assert.equal(pushed, false, "half the total must not reach the server");
});

test("the log is readable by its owner only, and an address's user:password is blanked", async () => {
  if (process.platform === "win32") return;
  const { statSync } = require("node:fs");
  const reader = await fake(hw);
  const backend = await fake((req, res) => res.end("{}"));
  const r = await run(["--token=t-log", "--once", `--url=http://me:secretpw@127.0.0.1:${reader.address().port}/api/v1/data`, `--ingest=http://127.0.0.1:${backend.address().port}/meter-ingest`]);
  reader.close(); backend.close();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /secretpw/);
  const logs = require("node:fs").readdirSync(dir).filter((f) => /^\.gul-bridge.*\.log$/.test(f));
  for (const f of logs) {
    assert.equal(statSync(join(dir, f)).mode & 0o077, 0, `${f} is private`);
    assert.doesNotMatch(readFileSync(join(dir, f), "utf8"), /secretpw/, `${f} has no password`);
  }
});

// ── A re-install keeps the reader of an install from before 16 October ──────────
// Those kept where to read only in their schedule (--ip/--url/--tasmota/--field/
// --interval on the task's or cron line's command), not in the settings file. The
// app now asks the owner of an out-of-date helper to run the install line again,
// which without this went back to HomeWizard discovery and stopped reading a
// Tasmota head, a URL or a fixed address.
test("the reader flags are read back from an old Windows task and an old cron line", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-16"?><Task><Actions Context="Author"><Exec><Command>"C:\\Program Files\\nodejs\\node.exe"</Command>`
    + `<Arguments>"C:\\Users\\a b\\gul.js" --once --due --ip=192.168.1.60 --field=total_power_import_kwh --interval=3600 --url=http://10.0.0.5/cm?cmnd=Status%2010&amp;x=1</Arguments></Exec></Actions></Task>`;
  const cron = "0 * * * * '/usr/bin/node' '/home/pi/gul.js' --once --due '--tasmota=192.168.1.70' '--url=http://h/cm?cmnd=Status\\%2010' '--field=it'\\''s' >/dev/null 2>&1 # GreenUtilityLog";
  const code = `const { scheduleReadFlags: f } = require(${JSON.stringify(join(__dirname, "index.js"))});
    console.log(JSON.stringify([f(process.env.A), f(process.env.B), f('"C:\\\\node.exe" "C:\\\\gul.js" --once --due'), f("")]));`;
  const out = await new Promise((resolve) => {
    const p = spawn(process.execPath, ["-e", code], { env: { ...process.env, GUL_NO_MAIN: "1", A: xml, B: cron } });
    let o = ""; p.stdout.on("data", (c) => (o += c)); p.stderr.on("data", (c) => (o += c));
    p.on("exit", () => resolve(o));
  });
  const [win, nix, none, empty] = JSON.parse(out.trim().split("\n").pop());
  assert.deepEqual(win, { ip: "192.168.1.60", url: "http://10.0.0.5/cm?cmnd=Status%2010&x=1", field: "total_power_import_kwh", interval: "3600" });
  assert.deepEqual(nix, { url: "http://h/cm?cmnd=Status%2010", tasmota: "192.168.1.70", field: "it's" });
  assert.deepEqual(none, {}, "a task with no reader flags (HomeWizard discovery)");
  assert.deepEqual(empty, {});
});

test("--install over an install from before 16 October keeps reading its Tasmota head", async () => {
  if (process.platform === "win32") return;
  const sb = sandbox("legacy");
  let hits = 0;
  const tasmota = await fake((req, res) => { hits++; res.end(JSON.stringify({ StatusSNS: { SML: { Total_in: 4321.5 } } })); });
  const be = await recorder();
  try {
    // What such an install left: the token in the settings file, the reader only
    // in the cron line (the format of that time, with the old cron mark).
    let r = await sb.run(["--install", "--token=t-legacy", `--ingest=${be.url}`, `--tasmota=127.0.0.1:${tasmota.address().port}`]);
    assert.equal(r.code, 0, r.out);
    const mark = /# GreenUtilityLog\S*/.exec(sb.tab())[0];
    sb.writeCfg({ token: "t-legacy" });
    require("node:fs").writeFileSync(join(sb.dir, "crontab.txt"),
      `0 * * * * '${process.execPath}' '${join(sb.dir, "gul.js")}' --once --due '--tasmota=127.0.0.1:${tasmota.address().port}' '--ingest=${be.url}' >/dev/null 2>&1 ${mark}\n`);
    hits = 0;
    // The app's line: no reader named.
    r = await sb.run(["--install", `--ingest=${be.url}`]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /taking the reader settings of your earlier install from its schedule: --tasmota=127\.0\.0\.1:\d+/);
    assert.equal(sb.cfg().read.tasmota, `127.0.0.1:${tasmota.address().port}`, "saved now, so the next re-install needs no schedule");
    assert.equal(hits, 1, "the re-install read the Tasmota head");
    assert.equal(be.seen.at(-1).reading, 4321.5);
    assert.equal(sb.tab().split("\n").filter((l) => l.includes("# GreenUtilityLog")).length, 1, "one schedule, replaced");
  } finally { tasmota.close(); be.srv.close(); }
});
