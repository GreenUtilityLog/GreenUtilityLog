// ── End-to-end: the built app, a real server, a wallet that signs ─────────────
// Unit tests prove the parts. This proves the whole: the production build of the
// app in Chromium (phone-sized), against the real reward server (dry-run payouts,
// certificates required), with a VeWorld stand-in that signs certificates for
// real. It walks what a user does and fails on anything a user would hit: a step
// that doesn't work, a page error, a CSP violation, a console error.
//
// Run it (CI does, .github/workflows/e2e.yml):
//   VITE_REWARD_API=https://e2e-api.test npx vite build --outDir e2e-dist
//   (cd server && npm install --omit=optional)
//   node e2e/journey.mjs
// Needs the `playwright` package and a Chromium for it. PLAYWRIGHT_MODULE can point
// at another copy of playwright's index.mjs; CHROMIUM_PATH at another browser.
// Screenshots of every step land in e2e-out/. E2E_BOARD_AT=<ISO time> holds the
// leaderboard step's clock at that instant, to try a day or week boundary on purpose
// (e.g. 2026-12-19T23:59:30Z, or a Monday just after midnight).
//
// Nothing leaves the machine: the app's API host (https://e2e-api.test) is routed
// to the local server, the VeChain node is answered by a small stand-in, and every
// other outside request is dropped.

import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, rmSync, mkdtempSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { Certificate, Secp256k1, Address, ABIFunction, ABIEvent } from "@vechain/sdk-core";
import { weekStartOf } from "../src/board.js";

const { chromium, devices } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const DIST = process.env.E2E_DIST || join(ROOT, "e2e-dist");
const OUT = join(ROOT, "e2e-out");
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const API = "https://e2e-api.test";
const API_PORT = 4390, APP_PORT = 4175;
// The go-live step: the mainnet build of the app (E2E_DIST_MAINNET, built for
// MAIN_API), on the same address as the testnet one, so it finds the testnet's
// storage on the phone, as it will at go-live.
const DIST_MAINNET = process.env.E2E_DIST_MAINNET || join(ROOT, "e2e-dist-mainnet");
// Vite itself, not through npx: stopping npx left vite serving the old build.
const VITE = join(ROOT, "node_modules", "vite", "bin", "vite.js");
const MAIN_API = "https://e2e-mainnet-api.test", MAIN_API_PORT = 4393, UPSTASH_PORT = 4394;
const STATE = join(mkdtempSync(join(tmpdir(), "gul-e2e-")), "state.json");
const PRIV = await Secp256k1.generatePrivateKey();
const ADDR = Address.ofPrivateKey(PRIV).toString();
const DAY = 86_400_000;

// The wallet already registered meter E1000 a day ago at 1000 kWh, so the first
// photo here covers a day and pays. (A first-ever reading, which pays nothing, is
// covered by the server's own tests.)
const key = "electric:e1000";
writeFileSync(STATE, JSON.stringify({
  meterOwners: { [key]: ADDR.toLowerCase() }, readings: { [key]: 1000 }, readingAts: { [key]: Date.now() - DAY },
  passesInit: 1,
  // The test wallet holds a tester role: Profile must not show it (it's for admins).
  passes: { [ADDR.toLowerCase()]: { no: 1, issuedAt: Date.now(), issuedBy: null, tier: "tester", note: "" } }, passSeq: 1,
}));

const log = (...a) => console.log("•", ...a);
const problems = [];
const api = []; // every API call the app made, with its answer

// ── processes ────────────────────────────────────────────────────────────────
function proc(cmd, args, env, cwd) {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.out = () => out; return p;
}
// A stand-in for MojElektro (Slovenia's meter portal), with one metering point whose
// newest daily total is six hours old — older than the photo the journey takes.
const MOJ = { port: 4392, token: "e2e-moj-token-0123456789abcdef", point: "3-7000001", reading: 1009.25, at: Date.now() - 6 * 3600e3 };
const mojStamp = (ms) => new Date(ms + 3600e3).toISOString().slice(0, 19) + "+0100";
const mojApi = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  res.setHeader("content-type", "application/json");
  if (req.headers["x-api-token"] !== MOJ.token) { res.statusCode = 401; return res.end("{}"); }
  if (u.searchParams.get("usagePoint") !== MOJ.point) { res.statusCode = 404; return res.end("{}"); }
  res.end(JSON.stringify({ intervalBlocks: [{ readingType: "32.0.4.1.1.2.12.0.0.0.0.0.0.0.0.3.72.0", intervalReadings: [{ timestamp: mojStamp(MOJ.at), value: String(MOJ.reading) }] }] }));
}).listen(MOJ.port, "127.0.0.1");
// The AI service, answering the photo check and the helpdesk: every photo is fine unless
// `ai.photo` says otherwise, and the helpdesk says what `ai.help` holds.
const AI_PORT = 4396;
const ai = { photo: "clean", help: null, asked: [] };
createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const body = JSON.parse(b || "{}"), isHelp = b.includes("needs_team");
    if (isHelp) ai.asked.push({ text: body.messages[0].content, image: b.includes('"image"') });
    const out = isHelp ? ai.help : { evaluation_feasible: true, final_label: ai.photo, final_confidence: 0.9 };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "msg_e2e", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
  });
}).listen(AI_PORT, "127.0.0.1");
const SERVER_ENV = {
  PORT: String(API_PORT), STATE_FILE: STATE, REQUIRE_CERT: "true", DISTRIBUTOR_DRY_RUN: "true", REQUIRE_PASS: "false",
  WALLET_CHECK: "off", INGEST_MIN_INTERVAL_MS: "0", COOLDOWN_MS: "0", OCR_ENABLED: "false", AUTO_CLAIM_ON_PUSH: "on",
  UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "", NODE_URL: "http://127.0.0.1:9", NETWORK: "testnet",
  // MojElektro is off unless switched on; here it is, against the stand-in above.
  MOJELEKTRO: "on", MOJELEKTRO_API_URL: `http://127.0.0.1:${MOJ.port}/mojelektro/v1`, POWERFOX_SECRET: "e2e-sealing-key-0123456789",
  // Not for reading the photo (no provider in the order): the phone does that here.
  ANTHROPIC_API_KEY: "e2e", ANTHROPIC_BASE_URL: `http://127.0.0.1:${AI_PORT}`, OCR_PROVIDER_ORDER: "custom",
};
// `let`: the last step restarts it in the mainnet access mode.
let server = proc(process.execPath, ["index.js"], SERVER_ENV, join(ROOT, "server"));
// On 127.0.0.1 explicitly: vite's default "localhost" can resolve to ::1 only (as in
// CI's Playwright container), and everything here talks to 127.0.0.1.
let preview = proc(process.execPath, [VITE, "preview", "--outDir", DIST, "--host", "127.0.0.1", "--port", String(APP_PORT), "--strictPort"], {}, ROOT);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function up(url) {
  for (let i = 0; i < 90; i++) { try { const r = await fetch(url); if (r.status < 500) return; } catch {} await wait(500); }
  throw new Error(`not up: ${url}\n${server.out().slice(-2000)}\n${preview.out().slice(-2000)}`);
}
let browser, mainServer = null;
async function finish(code) {
  try { await browser?.close(); } catch {}
  server.kill("SIGTERM"); preview.kill("SIGTERM"); mainServer?.kill("SIGTERM");
  process.exit(code);
}
try {
  await up(`http://127.0.0.1:${API_PORT}/health`);
  await up(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`);
} catch (e) { console.error(e.message); await finish(1); }
log("server and app are up");

// ── browser ──────────────────────────────────────────────────────────────────
browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
// A Dutch phone: the app still opens in English the first time (src/i18n.js).
const ctx = await browser.newContext({ ...devices["iPhone 13"], locale: "nl-NL" });

// VeWorld stand-in: dapp-kit's "veworld" source asks window.vechain for a signer;
// this one signs certificates with the test wallet's key, in Node.
// How many times the wallet was asked to sign: an admin action that should need no
// signature is checked against it.
let signCount = 0;
// Set by a step to keep the wallet from answering until it is released.
let signHold = null;
await ctx.exposeBinding("__gulSign", async (_src, msgJson) => {
  signCount++;
  if (signHold) await signHold;
  const msg = JSON.parse(msgJson);
  const annex = { domain: `localhost:${APP_PORT}`, timestamp: Math.floor(Date.now() / 1000), signer: ADDR.toLowerCase() };
  const c = Certificate.of({ purpose: msg.purpose, payload: msg.payload, ...annex });
  c.sign(PRIV);
  const signature = typeof c.signature === "string" ? c.signature : "0x" + Buffer.from(c.signature).toString("hex").replace(/^0x/, "");
  return { annex, signature };
});
await ctx.addInitScript(([addr]) => {
  window.vechain = {
    newConnexSigner: () => ({
      signCert: async (msg) => window.__gulSign(JSON.stringify(msg)),
      signTx: async () => { throw new Error("no transactions in this test"); },
    }),
  };
  try {
    if (!localStorage.getItem("e2e-init")) {
      localStorage.setItem("e2e-init", "1");
      localStorage.setItem("dappkit@vechain/v2/source", "veworld");
      localStorage.setItem("dappkit@vechain/v2/account", addr);
    }
  } catch {}
  document.addEventListener("securitypolicyviolation", (e) => console.error("CSP-VIOLATION", e.violatedDirective, e.blockedURI));
}, [ADDR]);

// The test wallet holds a Galaxy Member NFT: token 7, level 2 (Moon). The stand-in
// node answers the GalaxyMember contract's calls, and the IPFS gateway answers its
// metadata and picture. Only on the mainnet node: the app reads the GM NFT there
// even in this testnet build, since that's where users' NFTs are.
const GM_CONTRACT = "0x93b8cd34a7fc4f53271b9011161f7a2b5fea9d1f";
const selector = (name, types) => new ABIFunction({ name, type: "function", stateMutability: "view", inputs: types.map((type, i) => ({ name: `a${i}`, type })), outputs: [] }).signatureHash.slice(0, 10);
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const abiString = (str) => { const b = Buffer.from(str, "utf8"); return word(32) + word(b.length) + b.toString("hex").padEnd(Math.max(64, Math.ceil(b.length / 32) * 64), "0"); };
const GM_ANSWERS = {
  [selector("getSelectedTokenId", ["address"])]: "0x" + word(7),
  [selector("balanceOf", ["address"])]: "0x" + word(1),
  [selector("levelOf", ["uint256"])]: "0x" + word(2),
  [selector("tokenURI", ["uint256"])]: "0x" + abiString("ipfs://bafye2egmmeta/metadata/2.json"),
  [selector("MAX_LEVEL", [])]: "0x" + word(10),
  // 25,000 B3TR (18 decimals) still to go to the next level.
  [selector("getB3TRtoUpgrade", ["uint256"])]: "0x" + word(25000n * 10n ** 18n),
};
// The testnet X2EarnApps contract: the team share of each allocation (0%) and its
// wallet, for the admin panel's System check. Anything else reads as reverted, as before.
const X2APPS_TESTNET = "0x0b54a094b877a25bdc95b4431eaa1e2206b1ddfe";
const TEAM_WALLET = "0x" + "ab".repeat(20);
// The app admin on the chain, when a step sets it (otherwise appAdmin reads as reverted).
const APP_ADMIN = { addr: "" };
const APPS_ANSWERS = {
  [selector("teamAllocationPercentage", ["bytes32"])]: "0x" + word(0),
  [selector("teamWalletAddress", ["bytes32"])]: "0x" + TEAM_WALLET.slice(2).padStart(64, "0"),
};
// A 1×1 PNG, for the NFT's picture.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// RewardDistributed, as the app's leaderboard reads it (src/leaderboard.js).
const REWARD_TOPIC = new ABIEvent({ name: "RewardDistributed", type: "event", inputs: [
  { name: "amount", type: "uint256", indexed: false }, { name: "appId", type: "bytes32", indexed: true },
  { name: "receiver", type: "address", indexed: true }, { name: "proof", type: "string", indexed: false },
  { name: "distributor", type: "address", indexed: true }] }).signatureHash;
// RewardMetadata: each payout's app fields (kWh saved, …), as the impact page reads them.
const METADATA_TOPIC = new ABIEvent({ name: "RewardMetadata", type: "event", inputs: [
  { name: "amount", type: "uint256", indexed: false }, { name: "appId", type: "bytes32", indexed: true },
  { name: "receiver", type: "address", indexed: true }, { name: "metadata", type: "string", indexed: false },
  { name: "distributor", type: "address", indexed: true }] }).signatureHash;
// Set by the leaderboard step: (appId topic) → the chain's RewardDistributed logs,
// and their RewardMetadata logs.
let boardLogs = null, metaLogs = null;
// The access answer can be held back (the GM step), to see the app wait for it.
let seenDelayMs = 0;
// The server knows no meter of this wallet (/meter/registered).
let noMeterKnown = false;
// When set, /wallet/seen gets no answer at all.
let seenDown = false;
// When set, /meter/latest says automatic payouts wait for a photo (the 30-day rule).
let photoOverdue = false;
// When set, /meter/latest says a photo showed the meter ahead of the reader: payouts held.
let readerHeld = false;
// The "no answer" step: the payout request is dropped before it reaches the server.
let dropReward = false;
// Set to a list: a payout request isn't sent on but kept here, and answered as the
// server does when the photo shows one of two tariffs (needRegisters).
let askBoth = null;
// Set: /health says this about VeBetterDAO's endorsement (on mainnet, where it counts).
let endorsed = null;
// The server's answer for a reading too soon after the last paid one (AUTO_MIN_SPAN_MS).
let spanWaitUntil = 0;
// When set, /wallet/seen says this wallet may next be paid at this time (its cooldown).
let seenNextAt = 0;
// With seenNextAt: /wallet/seen says this wallet's own reader reports for its meter,
// so a photo during the wait is a check photo.
let seenCheckPhoto = false;
// When set, /wallet/seen says this about the voting round open now (the vote reminder).
let seenVote = null;
const seenVoteLog = [];
// When set, /wallet/seen says the meter's own average is this low (one register of two).
let seenLowAvg = 0;
// The server allows 30 requests a minute from one address. The run used to wait those
// minutes out, over four in all. Now every page load and every step comes from an
// address of its own, as every visitor does; the limit itself has its own server tests.
let visitor = 0;
const visitorAddress = () => `10.77.${visitor >> 8}.${visitor & 255}`;
// Outside requests: the API goes to the local server, the VeChain node to the
// stand-in, the rest is dropped (fonts, WalletConnect, …) so the run needs no network.
const GENESIS = { id: "0x000000000b2bce3c70bc649a02749e8687721b09ed2e15997f466536b20bb127", number: 0, timestamp: 1530014400, gasLimit: 10000000, parentID: "0xffffffff00000000000000000000000000000000000000000000000000000000", size: 170, beneficiary: "0x0000000000000000000000000000000000000000", gasUsed: 0, totalScore: 0, txsRoot: "0x" + "0".repeat(64), txsFeatures: 0, stateRoot: "0x" + "0".repeat(64), receiptsRoot: "0x" + "0".repeat(64), signer: "0x0000000000000000000000000000000000000000", isTrunk: true, transactions: [] };
await ctx.route((url) => !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url.href), async (route) => {
  const u = new URL(route.request().url());
  // The go-live step's mainnet server (a testnet server here, saying "mainnet").
  if (u.origin === MAIN_API) {
    try {
      const res = await route.fetch({ url: route.request().url().replace(MAIN_API, `http://127.0.0.1:${MAIN_API_PORT}`) });
      if (u.pathname === "/health") return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...(await res.json()), network: "mainnet" }) });
      return route.fulfill({ response: res });
    } catch { return route.abort(); }
  }
  if (u.origin === API) {
    if (dropReward && u.pathname === "/reward") return route.abort("failed");
    if (askBoth && u.pathname === "/reward" && route.request().method() === "POST") {
      askBoth.push(JSON.parse(route.request().postData() || "{}"));
      const error = "your meter shows two readings (often 1.8.1 and 1.8.2) and you filled in one — fill in both, because together they are what you used";
      const last = askBoth.length > 1 ? { error: "meter reading not found in photo" } : { error, needRegisters: "1.8.1" };
      api.push({ method: "POST", path: "/reward", status: 400, body: JSON.stringify(last) });
      return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify(last) });
    }
    if (seenDown && u.pathname === "/wallet/seen") return route.abort("failed");
    if (u.pathname === "/wallet/seen" && seenDelayMs) await wait(seenDelayMs);
    const local = route.request().url().replace(API, `http://127.0.0.1:${API_PORT}`);
    try {
      const res = await route.fetch({ url: local, headers: { ...route.request().headers(), "cf-connecting-ip": visitorAddress() } });
      if (endorsed && u.pathname === "/health") return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...(await res.json()), network: "mainnet", endorsement: endorsed }) });
      if (photoOverdue && u.pathname === "/meter/latest") {
        const j = await res.json();
        return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...j, photoDueAt: Date.now() - 86400000 }) });
      }
      if (noMeterKnown && u.pathname === "/meter/registered") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, meters: [] }) });
      if (readerHeld && u.pathname === "/meter/latest") {
        const j = await res.json();
        return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...j, heldForReview: true }) });
      }
      if (seenLowAvg && u.pathname === "/wallet/seen") {
        const j = await res.json();
        const lastReadings = (j.lastReadings || []).map((r) => ({ ...r, target: { ...(r.target || {}), avg: seenLowAvg, measuredDays: 10, personal: true, perDay: +(seenLowAvg * 0.9).toFixed(3) } }));
        return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...j, lastReadings }) });
      }
      if (seenVote && u.pathname === "/wallet/seen") {
        const j = await res.json();
        seenVoteLog.push({ status: res.status(), vote: seenVote, keys: Object.keys(j || {}).length });
        return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...j, vote: seenVote }) });
      }
      if (seenNextAt && u.pathname === "/wallet/seen") {
        const j = await res.json();
        return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...j, nextAt: { ...(j.nextAt || {}), electric: seenNextAt }, ...(seenCheckPhoto ? { checkPhoto: { electric: true } } : {}) }) });
      }
      if (spanWaitUntil && u.pathname === "/meter/latest") {
        const j = await res.json();
        return route.fulfill({ status: res.status(), contentType: "application/json", body: JSON.stringify({ ...j, waitsForNewer: true, waitsUntil: spanWaitUntil }) });
      }
      if (!/^\/(health|wallet\/seen|meter\/latest|meter\/registered)/.test(u.pathname)) {
        let body = ""; try { body = await res.text(); } catch {}
        api.push({ method: route.request().method(), path: u.pathname, status: res.status(), body });
      }
      return route.fulfill({ response: res });
    } catch { return route.abort(); }
  }
  if (/^(testnet|mainnet)\.vechain\.org$/.test(u.hostname)) {
    const json = (o) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
    if (u.pathname.startsWith("/blocks/0") || u.pathname.startsWith("/blocks/0x000000000b2b")) return json(GENESIS);
    if (u.pathname.startsWith("/blocks/best")) return json({ ...GENESIS, id: "0x0100000a" + "1".repeat(56), number: 16777226, timestamp: Math.floor(Date.now() / 1000) });
    if (u.pathname.startsWith("/logs/event")) {
      // The leaderboard step: other wallets' payouts (the app's own history query
      // asks with topic2, its wallet, and gets none).
      const c = (() => { try { return JSON.parse(route.request().postData() || "{}"); } catch { return {}; } })();
      const crit = c.criteriaSet?.[0] || {};
      if (boardLogs && crit.topic0 === REWARD_TOPIC && !crit.topic2 && !(c.options?.offset > 0)) return json(boardLogs(crit.topic1));
      if (metaLogs && crit.topic0 === METADATA_TOPIC && !crit.topic2 && !(c.options?.offset > 0)) return json(metaLogs(crit.topic1));
      return json([]);
    }
    if (u.pathname.startsWith("/accounts/*")) {
      // The admin step: the chain refuses the team share with X2EarnApps' own error
      // (no text, only "execution reverted" from the node) while APP_ADMIN is set.
      const c = (() => { try { return JSON.parse(route.request().postData() || "{}"); } catch { return {}; } })();
      const d = String(c.clauses?.[0]?.data || "");
      if (APP_ADMIN.addr && d.startsWith(selector("setTeamAllocationPercentage", ["bytes32", "uint256"]))) {
        return json([{ data: "0xc74e099e" + String(c.caller || "").slice(2).toLowerCase().padStart(64, "0"), events: [], transfers: [], gasUsed: 0, reverted: true, vmError: "execution reverted" }]);
      }
      return json([{ data: "0x" + "0".repeat(64), events: [], transfers: [], gasUsed: 0, reverted: false, vmError: "" }]);
    }
    if (u.hostname === "mainnet.vechain.org" && u.pathname.toLowerCase() === `/accounts/${GM_CONTRACT}` && route.request().method() === "POST") {
      const data = String(JSON.parse(route.request().postData() || "{}").data || "");
      const out = GM_ANSWERS[data.slice(0, 10)];
      return json({ data: out || "0x", events: [], transfers: [], gasUsed: 0, reverted: !out, vmError: out ? "" : "execution reverted" });
    }
    if (u.hostname === "testnet.vechain.org" && u.pathname.toLowerCase() === `/accounts/${X2APPS_TESTNET}` && route.request().method() === "POST") {
      const data = String(JSON.parse(route.request().postData() || "{}").data || "");
      const out = APP_ADMIN.addr && data.startsWith(selector("appAdmin", ["bytes32"])) ? "0x" + APP_ADMIN.addr.slice(2).padStart(64, "0") : APPS_ANSWERS[data.slice(0, 10)];
      return json({ data: out || "0x", events: [], transfers: [], gasUsed: 0, reverted: !out, vmError: out ? "" : "execution reverted" });
    }
    if (u.pathname.startsWith("/accounts/")) return json({ balance: "0x0", energy: "0x0", hasCode: false });
    return json(null);
  }
  if (u.hostname === "api.gateway-proxy.vechain.org") {
    if (u.pathname === "/ipfs/bafye2egmmeta/metadata/2.json") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "Moon", image: "ipfs://bafye2egmimg/2.png" }) });
    if (u.pathname === "/ipfs/bafye2egmimg/2.png") return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  }
  return route.abort();
});

const page = await ctx.newPage();
page.on("request", (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) visitor++; });
// A failed request is expected (outside hosts are dropped, the app goes offline on
// purpose); anything else in the console as an error is a problem.
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR_|ERR_INTERNET_DISCONNECTED|Error getting account domain/.test(m.text())) problems.push("console: " + m.text().slice(0, 300)); });
page.on("pageerror", (e) => problems.push("page error: " + e.message.slice(0, 300)));
const shot = (n) => page.screenshot({ path: join(OUT, n + ".png") }).catch(() => {});
const text = async () => (await page.locator("#root").innerText()).replace(/\n+/g, " | ");
const lastCall = (path) => api.filter((c) => c.path === path).pop();
async function meterPhoto(shown) {
  const p = await browser.newPage({ viewport: { width: 800, height: 400 } });
  await p.setContent(`<body style="margin:0;background:#8a9;display:flex;align-items:center;justify-content:center;height:400px"><div style="background:#cfd8c0;font:bold 120px monospace;padding:20px 40px">${shown}</div></body>`);
  const buf = await p.screenshot({ type: "jpeg" }); await p.close(); return buf;
}
const idbCount = () => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open("GreenUtilityLog", 1);
  r.onsuccess = () => { try { const q = r.result.transaction("submissions").objectStore("submissions").getAll(); q.onsuccess = () => res(q.result.length); } catch { res(0); } };
  r.onerror = () => res(-1);
}));

let failed = 0;
async function step(name, fn) {
  visitor++;
  try { await fn(); log("ok  ", name); }
  catch (e) { failed++; log("FAIL", name, "—", e.message.split("\n").slice(0, 6).join(" / ")); await shot("FAIL-" + name.replace(/\W+/g, "_")); }
}

// Photograph the meter, enter the reading, submit. `shown` is what the photo shows.
async function submitPhoto(reading, label, shown = reading, { keys = false } = {}) {
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  await page.locator("#gul-meter-photo").setInputFiles({ name: "meter.jpg", mimeType: "image/jpeg", buffer: await meterPhoto(shown) });
  await wait(1200);
  const scan = page.getByRole("button", { name: /Scan this area|Scan dit deel/i }).first();
  if (keys) {
    // The frame around the digits by keyboard: arrows move it, with Shift they resize
    // it, Enter scans (server/test/crop-keys.test.js has the edges).
    const frame = page.locator(".crop-frame");
    assert.equal(await frame.evaluate((el) => el === document.activeElement), true, "the frame has the focus");
    // What the keys do is said once a key is used, not to someone who only touches.
    await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator("#crop-keys").isVisible(), true, "the keys are explained");
    const a = await frame.boundingBox();
    for (const k of ["ArrowRight", "ArrowRight", "ArrowUp"]) await page.keyboard.press(k);
    const b = await frame.boundingBox();
    assert.deepEqual([b.x - a.x, b.y - a.y, b.width - a.width, b.height - a.height].map(Math.round), [8, -4, 0, 0], "the arrows moved the frame");
    for (const k of ["Shift+ArrowLeft", "Shift+ArrowDown"]) await page.keyboard.press(k);
    const c = await frame.boundingBox();
    assert.deepEqual([c.x - b.x, c.y - b.y, c.width - b.width, c.height - b.height].map(Math.round), [0, 0, -4, 4], "Shift + arrows resized it");
    await shot(`${label}-crop-keys`);
    await page.keyboard.press("Enter");
    // Until it is gone, not a fixed 300 ms: on a busy machine that was too short.
    assert.equal(await frame.waitFor({ state: "detached", timeout: 10000 }).then(() => "gone", () => "still there"), "gone", "Enter scans");
  } else if (await scan.count()) await scan.click();
  await page.getByText(/✓ Verified|Verification failed|✓ Gecontroleerd|Controle mislukt/i).first().waitFor({ timeout: 90000 });
  await page.locator("input[inputmode=decimal]:visible").last().fill(String(reading));
  await wait(300);
  await shot(`${label}-filled`);
  const before = api.filter((c) => c.path === "/reward").length;
  await page.getByRole("button", { name: /submit|insturen/i }).last().click();
  for (let i = 0; i < 60 && api.filter((c) => c.path === "/reward").length === before; i++) await wait(250);
  await wait(1500);
  await shot(`${label}-after`);
  return lastCall("/reward");
}

// ── the journey ──────────────────────────────────────────────────────────────
await page.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "networkidle" });
await wait(1500);

// Profile, and the pages one tap from it (the owner, 26 December: "the calmer and the
// easier to use, the better").
const profilePage = async (name) => {
  await page.locator(".bnav button").nth(2).click(); await wait(600);
  await page.locator("[data-profile-rows]").getByRole("button", { name }).click(); await wait(800);
};

await step("intro, and registering the meter", async () => {
  assert.equal(await page.evaluate(() => navigator.language), "nl-NL", "the phone is Dutch");
  assert.equal(await page.evaluate(() => document.documentElement.lang), "en", "the app opens in English");
  // Through every slide ("Continue"), reading each, then "Get Started".
  assert.equal(await page.locator("[data-slide]").count(), 2, "two slides on testnet (the members slide is mainnet's)");
  await shot("00-intro-1");
  // The intro's own text (all its slides), without the app behind it.
  const introOnly = await page.locator(".pi").innerText();
  const slides = [];
  for (let i = 0; i < 8; i++) {
    slides.push(await text());
    const next = page.getByRole("button", { name: /continue/i }).first();
    if (await next.count()) { await next.click(); await wait(400); continue; }
    const b = page.getByRole("button", { name: /next|get started|start|let's go|skip/i }).first();
    if (!(await b.count())) break;
    await b.click(); await wait(400);
  }
  const intro = slides.join(" ");
  // The calm intro (the owner, 4 December: "not professional enough"): what it is
  // and how it works, with a worked example that adds up; no emoji.
  assert.equal(await page.locator("[data-slide]").count(), 0, "the intro is gone after Get started");
  assert.match(intro, /Earn B3TR with the energy you don't use/, "slide 1's headline");
  assert.match(intro, /Measured, not estimated[\s\S]*In your own wallet/, "slide 1's two points");
  assert.match(intro, /Three steps[\s\S]*Connect your wallet[\s\S]*Send your meter reading[\s\S]*Receive B3TR/, "slide 2's steps");
  assert.match(intro, /automatically through a P1 reader/, "the intro mentions automatic readers");
  assert.match(intro, /Used today[\s|]*6 kWh[\s|]*Daily target[\s|]*8 kWh[\s|]*Saved, paid out in B3TR[\s|]*2 kWh/, "the worked example adds up");
  assert.doesNotMatch(intro, /Live on VeChain/, "testnet doesn't claim to be live");
  assert.doesNotMatch(intro, /For VeBetterDAO members/i, "the members slide is for the mainnet build only");
  assert.doesNotMatch(introOnly, /\p{Extended_Pictographic}/u, "no emoji in the intro");
  // The server already knows this wallet's meter, so the screen says so first; a wallet
  // it doesn't know gets the fields at once (see the GM step).
  const reg = page.locator("[data-register]");
  await page.locator('[data-register="known"]').waitFor({ timeout: 10000 });
  assert.match(await reg.innerText(), /Welcome back[\s\S]*E1000[\s\S]*Restore my setup/, "the registration screen follows the intro");
  await page.locator("[data-by-hand]").click();
  assert.match(await reg.innerText(), /Register Your Meters/i);
  // The typed reading is not the starting point: the first photo is (the owner,
  // 2 December: many wallets stopped after typing their meter in).
  assert.match(await reg.innerText(), /then one photo of the meter sets your starting point/, "registration says a photo comes next");
  // The number is required on every photo, so it has to be the one on the meter itself
  // (the owner, 29 December).
  assert.match(await reg.innerText(), /Find the number on the meter itself: on its sticker or display\. It has to be in every photo\./);
  // The intro's look: no emoji, and the example reading stands in the label, never in
  // the field, where it read as "already filled".
  assert.doesNotMatch(await reg.innerText(), /\p{Extended_Pictographic}/u, "no emoji in the registration");
  const inputs = page.locator("input:visible");
  assert.equal(await inputs.nth(1).getAttribute("placeholder"), null, "nothing in the field that looks typed");
  assert.match(await page.locator('label[for="ob-read-electric"]').innerText(), /Current reading · e\.g\. /);
  await inputs.nth(0).fill("E1000");
  await inputs.nth(1).fill("1000");
  await page.getByRole("button", { name: /complete setup/i }).click(); await wait(1200);
  await shot("01-after-registration");
  assert.equal(await reg.count(), 0, "registration closes");
  // Straight to the photo, not to Home.
  assert.equal(await page.locator("#gul-meter-photo").count(), 1, "the meter photo is the next screen");
  assert.equal(await page.locator("[data-dual-hint]").count(), 1, "before the first reading: what two readings on a meter mean");
});

await step("a photo reading a day after the last one pays", async () => {
  // While the wallet is asked, the button says so: it said "Submitting on VeChain…"
  // with nothing sent, and spun for good when the request never reached VeWorld.
  let release;
  signHold = new Promise((r) => { release = r; });
  const sending = submitPhoto("1003.5", "02-paid");
  let label = "";
  try {
    const btn = page.locator("button.sbtn", { hasText: "Confirm in your wallet" });
    await btn.waitFor({ timeout: 10000 });
    label = await btn.innerText();
  } finally { signHold = null; release(); }
  assert.match(label, /Confirm in your wallet…/);
  const r = await sending;
  assert.ok(r, "the app sent the reading");
  assert.equal(r.status, 200, r.body);
  const b = JSON.parse(r.body);
  assert.ok(b.amount > 0 && b.txid, `paid: ${r.body}`);
});

await step("Meter: the photo tips open above the menu bar", async () => {
  // The bar itself: its labels and a little air, no empty band under them.
  const bar = await page.locator(".bnav").boundingBox();
  assert.ok(bar.height <= 80, `menu bar ${Math.round(bar.height)}px high`);
  // The header buttons in colour, like the menu bar (8 December): light/dark amber, help blue.
  const hdrIcons = await page.locator(".hdr-actions .dark-toggle svg").evaluateAll((els) => els.map((e) => e.getAttribute("stroke")));
  assert.deepEqual(hdrIcons, ["#b7791f", "#2f6fa8"], `header icon colours: ${hdrIcons}`);
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  const btn = page.getByRole("button", { name: /Photo tips/ });
  await btn.scrollIntoViewIfNeeded(); await btn.click(); await wait(300);
  // Scrolled all the way down, as far as a user can: the last tip must sit above the
  // fixed menu bar, not behind it.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await wait(400);
  await shot("02b-photo-tips");
  const last = btn.locator("xpath=following-sibling::ul/li[last()]");
  assert.equal(await last.count(), 1, "the tips are open");
  assert.match(await btn.locator("xpath=following-sibling::ul").innerText(), /Dark meter cupboard\? Turn on the flash or torch/, "the tip for a dark meter cupboard");
  // Whatever comes last on the page (the tips, or the reader link under them), it
  // must end above the menu bar. Fixed things (the bar itself, toasts) don't count.
  const m = await page.evaluate(() => {
    const nav = document.querySelector(".bnav");
    const fixed = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).position === "fixed") return true; return false; };
    let bottom = 0;
    for (const el of document.querySelectorAll(".scr *")) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height && !fixed(el)) bottom = Math.max(bottom, r.bottom);
    }
    return { bottom: Math.round(bottom), navTop: Math.round(nav.getBoundingClientRect().top) };
  });
  assert.ok(m.bottom <= m.navTop, `the page's last content ends at ${m.bottom}, under the menu bar that starts at ${m.navTop}`);
});

await step("Meter: while the last payout's wait runs, the photo button says how long", async () => {
  // The owner, 8 December: "the button doesn't work?" — it scrolled to a photo step
  // that was waiting, while it still said "Take the meter photo".
  seenNextAt = Date.now() + 2 * 3600_000 + 30 * 60_000;
  try {
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    await page.locator(".bnav button").nth(1).click(); await wait(800);
    const btn = page.locator("button[data-wait]");
    await btn.waitFor({ timeout: 10000 });
    assert.match(await btn.innerText(), /Next submission in 2h (29|30)m/, await btn.innerText());
    assert.equal(await btn.isDisabled(), true, "it can't be pressed during the wait");
    // A wallet whose own reader reports for this meter: the photo box stays open
    // for a check photo (the owner, 18 December: the reader sends the moment the
    // wait ends, so a photo never fitted in).
    seenCheckPhoto = true;
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    await page.locator(".bnav button").nth(1).click(); await wait(800);
    await page.locator("[data-check-photo]").waitFor({ timeout: 10000 });
    assert.equal(await page.locator("label.verify-zone").count(), 1, "the photo box can be tapped");
    assert.equal(await page.locator("button[data-wait]").count(), 0, "no locked button");
  } finally {
    seenNextAt = 0; seenCheckPhoto = false;
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  }
});

await step("Meter: the target says it is the flat 8 kWh until the household's own average is measured", async () => {
  // The grant review (11 December): each household is measured against 90% of its own
  // 30-day average, the flat 8 kWh for its first 7 measured days (14 until 22
  // December). The app says which.
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  // A real tap on the photo box opens the camera: nothing lies over it (the owner,
  // 13 December: "the camera doesn't open when I tap").
  const zone = page.locator("label.verify-zone");
  await zone.scrollIntoViewIfNeeded();
  const box = await zone.boundingBox();
  const onTop = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return !!el?.closest("label.verify-zone"); }, [box.x + box.width / 2, box.y + box.height / 2]);
  assert.ok(onTop, "the photo box is what a tap in its middle lands on");
  // The photo button, under the box. The owner, 20 December: the big "Take the meter
  // photo" button further down only scrolled up to here and opened nothing; it is
  // gone, this is the button. And 21 December: camera only, no file to upload.
  const pick = page.locator("[data-photo-pick]");
  const [spare] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), pick.tap()]);
  assert.equal(await spare.element().getAttribute("capture"), "environment", "the photo button asks for the back camera, not a file");
  assert.equal((await pick.innerText()).trim(), "Take the meter photo", "the photo button says what it does");
  assert.ok((await pick.boundingBox()).height >= 44, "a full-size button, not a small link");
  assert.equal(await page.locator("button.sbtn", { hasText: /Take the meter photo/ }).count(), 0, "no second photo button that only scrolls");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), zone.tap()]);
  assert.equal(await chooser.element().getAttribute("capture"), "environment", "the back camera, not the gallery");
  await chooser.setFiles({ name: "meter.jpg", mimeType: "image/jpeg", buffer: await meterPhoto("1004") });
  await wait(1200);
  const scan = page.getByRole("button", { name: /Scan this area/i }).first();
  if (await scan.count()) await scan.click();
  await page.getByText(/✓ Verified|Verification failed/i).first().waitFor({ timeout: 90000 });
  await page.locator("input[inputmode=decimal]:visible").last().fill("1004");
  await wait(300);
  // How the target works sits behind one line, closed at first (audit, 20 December).
  const how = page.locator("[data-target-how]");
  assert.equal(await how.getAttribute("open"), null, "the explanation starts closed");
  await how.getByText("How is this calculated?").click(); await wait(200);
  await shot("02c-own-target");
  const own = page.locator("[data-own-target]");
  assert.ok(await own.isVisible(), "opened, the line about the target shows");
  assert.equal(await own.count(), 1, "the line about the target is shown");
  assert.match(await own.innerText(), /^8 kWh a day for now — your own target \(90% of your 30-day average\) starts after [67] more measured days\.$/);
  // The meter's number is under the title, not in a card of its own; the explanation of
  // two readings is only for a meter without a first reading (the owner, 26 December).
  assert.match(await page.locator("[data-meter-no]").innerText(), /^Registered meter: E1000$/);
  assert.equal(await page.locator("[data-dual-hint]").count(), 0, "a meter with a reading: no explanation of two readings");
  // Two tariff registers: the field below is their sum, worked out by the app, so it
  // says "Total reading", not "above <last reading>" (the owner, 13 December).
  const dual = page.getByRole("checkbox", { name: /My meter shows two readings/ });
  await dual.check(); await wait(300);
  const cur = page.locator("[data-current-reading]:visible").first();
  assert.equal(await cur.getAttribute("placeholder"), "Low + High", "the field says it is the sum of both");
  // The boxes say Low and High, not the meter's codes (the owner, 13 December); the
  // explanation says which code on the display goes where.
  assert.deepEqual(await page.locator(".ilabel .utag").evaluateAll((els) => els.map((e) => e.textContent).filter((x) => /^(Low|High)$/.test(x))), ["Low", "High"]);
  assert.match(await text(), /Your meter often marks them 1\.8\.1 \(low\) and 1\.8\.2 \(high\), or T1 and T2/);
  assert.match(await text(), /In Belgium it is the other way round: 1\.8\.1 is high and 1\.8\.2 is low\./);
  assert.ok(await page.getByText(/^Total reading/).count() >= 1, "labelled Total reading");
  await dual.uncheck(); await wait(300);
  assert.match(await page.locator("[data-current-reading]:visible").first().getAttribute("placeholder"), /^above /, "one register: above the last reading, as before");
  // Not sent. Back to Home without a reload.
  await page.locator(".bnav button").nth(0).click(); await wait(600);
});

await step("Home: a new voting round, not voted yet: a reminder, put off per round", async () => {
  const home = async () => { await page.reload({ waitUntil: "networkidle" }); await wait(1500); await page.locator(".bnav button").nth(0).click(); await wait(600); };
  try {
    seenVote = { round: "51", voted: false };
    await home();
    const card = page.locator("[data-vote-reminder]");
    await card.waitFor({ timeout: 10000 }).catch(() => {});
    assert.equal(await card.count(), 1, `the reminder is shown (seen answers: ${JSON.stringify(seenVoteLog.slice(-2))})`);
    assert.match(await card.innerText(), /A new voting round is open[\s|]*Vote for Green Utility Log in VeBetterDAO/);
    assert.equal(await card.getByRole("link", { name: "Vote now" }).getAttribute("href"), "https://governance.vebetterdao.org");
    await card.getByRole("button", { name: "Later" }).click(); await wait(300);
    assert.equal(await page.locator("[data-vote-reminder]").count(), 0, "Later hides it");
    await home();
    assert.equal(await page.locator("[data-vote-reminder]").count(), 0, "and it stays hidden this round");
    seenVote = { round: "52", voted: false };
    await home();
    await page.locator("[data-vote-reminder]").waitFor({ timeout: 10000 }).catch(() => {});
    assert.equal(await page.locator("[data-vote-reminder]").count(), 1, "back for the next round");
    seenVote = { round: "52", voted: true };
    await home();
    assert.equal(await page.locator("[data-vote-reminder]").count(), 0, "gone once voted");
  } finally { seenVote = null; }
});

await step("a meter measured far too low for a home: asked about a second register", async () => {
  // Discord, 23 December: a meter at about 1 kWh a day, most likely one register of
  // two (1.8.1 and 1.8.2); its target fell to 0.93 and it earned next to nothing.
  seenLowAvg = 0.92;
  try {
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    await page.locator(".bnav button").nth(0).click(); await wait(800);
    const card = page.locator("[data-target-card] [data-one-register]");
    await card.waitFor({ timeout: 10000 });
    assert.equal(await card.innerText(), "That is very low for a home. Does your meter show two readings (1.8.1 and 1.8.2)? Enter both under Meter.");
    await page.locator(".bnav button").nth(1).click(); await wait(800);
    const hint = page.locator(".form-card [data-one-register]");
    await hint.waitFor({ timeout: 10000 });
    assert.match(await hint.innerText(), /^Your meter averages only 0\.9 kWh a day\. That's very low for a home/);
    await shot("02c-one-register");
    // Ticking the box it points to answers it.
    await page.getByText("My meter shows two readings").click(); await wait(300);
    assert.equal(await page.locator(".form-card [data-one-register]").count(), 0, "gone once both registers are asked for");
    await page.getByText("My meter shows two readings").click(); await wait(300);
  } finally { seenLowAvg = 0; }
  // A normal average: no question.
  await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  await page.locator(".bnav button").nth(0).click(); await wait(800);
  assert.equal(await page.locator("[data-one-register]").count(), 0, "not for an ordinary home");
});

await step("a photo that shows one of two tariffs: the other is asked for, or the meter has one", async () => {
  // A wallet on 28 December: its photo showed 1.8.1, 1.8.2 was never entered, and a
  // day of 0.76 kWh was paid the maximum.
  askBoth = [];
  try {
    await submitPhoto(1013.5, "02d-one-of-two");
    const card = page.locator("[data-need-registers]");
    await card.waitFor({ timeout: 10000 });
    assert.match(await card.innerText(), /^Your photo shows 1\.8\.1: one of the two readings on your meter\. Fill in the other one too/);
    assert.equal(askBoth[0].oneRegister, undefined, "not said before it is asked");
    const box = page.locator(".form-card input[inputmode=decimal]:visible");
    assert.equal(await page.getByRole("checkbox", { name: /My meter shows two readings/ }).isChecked(), true, "both boxes are open");
    assert.equal(await box.nth(0).inputValue(), "1013.5", "the one on the photo is already in its box");
    assert.equal(await box.nth(1).inputValue(), "", "the other is to be filled in");
    assert.equal(await page.getByRole("button", { name: "Copy error" }).count(), 0, "no error message over the question");
    const at = await card.boundingBox();
    assert.ok(at.y >= 0 && at.y + at.height <= page.viewportSize().height, "the question is on the screen");
    await shot("02d-need-registers");
    // This meter has one: the reading comes back, and the next try says so.
    await card.getByRole("button", { name: "My meter has only one reading" }).click(); await wait(400);
    assert.equal(await card.count(), 0, "the question is answered");
    assert.equal(await page.locator("[data-current-reading]:visible").first().inputValue(), "1013.5");
    await page.getByRole("button", { name: /submit/i }).last().click();
    for (let i = 0; i < 60 && askBoth.length < 2; i++) await wait(250);
    assert.equal(askBoth.length, 2, "sent again with the same photo");
    assert.equal(askBoth[1].oneRegister, true);
    assert.equal(askBoth[1].photo, askBoth[0].photo);
  } finally { askBoth = null; }
  await page.reload({ waitUntil: "networkidle" }); await wait(1500);
});

await step("Home, History, Profile and its pages show it", async () => {
  // Opening the app asks the server about this wallet once, with its meter: it used to
  // ask twice, the first time without one.
  const asked = [];
  const onAsk = (r) => { if (r.method() === "POST" && r.url().endsWith("/wallet/seen")) asked.push(JSON.parse(r.postData() || "{}").meters); };
  page.on("request", onAsk);
  await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  page.off("request", onAsk);
  assert.deepEqual(asked, [["electric:E1000"]], "one question at the start, with the meter");
  await page.locator(".bnav button").nth(0).click(); await wait(1200); await shot("03-home");
  assert.match(await text(), /\+\d+\.\d\d B3TR/, "today's reward on Home");
  // The app's own tiers are gone: the level that counts is the GM NFT (Profile).
  assert.doesNotMatch(await text(), /\btier\b/i, "no app tier on Home");
  // A calm Home (the owner, 26 December): everything earned is a small line under this
  // week's amount; the calendar, the level and the loose readings are elsewhere.
  assert.match(await page.locator("[data-week]").innerText(), /^This week\n([\d.]+) B3TR\ntotal \1$/, "this week, with the total under it");
  assert.equal(await page.locator(".hitem, .calendar, .hero").count(), 0, "no calendar, no readings, no second total on Home");
  await page.locator("[data-all-readings] button").click(); await wait(600);
  assert.match(await text(), /1 total/, "every reading is one tap away");
  assert.ok(await page.getByRole("button", { name: /^Monthly report/ }).isVisible(), "the monthly report is in History");
  await page.locator(".bnav button").nth(0).click(); await wait(600);
  // Nobody was paid on this chain yet: no line about a latest payout.
  assert.equal(await page.locator("[data-latest-payout]").count(), 0, "no payout, no line");
  // No reader yet: Home invites one without promising "no photos" — a reader's
  // payouts still need one photo every 30 days (audit, 20 December).
  assert.match(await text(), /one photo a month is enough/, "the reader card says a photo a month");
  assert.doesNotMatch(await text(), /no photos/i, "no promise of no photos");
  // The household's target on Home, where it comes from and what it earns (the owner,
  // 22 December: "people don't seem to get it"). A new meter: the flat 8 for now.
  const goal = page.locator("[data-target-card]");
  assert.equal(await goal.getAttribute("data-target-card"), "flat", "a new meter has the flat target");
  assert.match(await goal.innerText(), /^Your target\n8 kWh a day\nThe same for everyone at first\. Your own target \(90% of your average\) starts after [67] more measured days\.\nUse less in a day and every kWh below it earns 1 B3TR\.\nStay at or under 5 kWh a day and you also get 2 B3TR a day\.$/);
  // For screen readers: the content is one landmark with the screen's title as its
  // heading (audit, 20 December).
  assert.equal(await page.locator("main").count(), 1, "one main landmark");
  assert.equal(await page.locator("main h1").count(), 1, "the screen's title is its h1");
  await profilePage(/^History/); await wait(400); await shot("04-history");
  assert.match(await text(), /1 total/, "one row in History");
  // The paid row is a plain link to the explorer (VeWorld ignores window.open).
  const href = await page.locator("a.hitem").first().getAttribute("href");
  assert.match(String(href), /^https:\/\/explore-testnet\.vechain\.org\/transactions\/0x\w+$/, `the row links to its transaction: ${href}`);
  assert.equal(await page.locator("a.hitem").first().getAttribute("target"), "_blank");
  // The way back, and Profile: four buttons in the menu, where you stand on Profile.
  await page.locator("[data-back]").click(); await wait(1200); await shot("05-profile");
  assert.equal(await page.locator(".bnav button").count(), 4, "four buttons in the menu");
  assert.equal(await page.locator(".bnav button.active").innerText(), "Profile", "back on Profile");
  assert.match(await text(), /\d+\.\d\d B3TR earned/, "the total on Profile");
  // The paid reading saved energy; the app doesn't know its previous reading (only
  // the server does), so this is the saving the server paid on.
  const saved = Number((/([\d.]+) kWh \| saved/i.exec(await text()) || [])[1]);
  assert.ok(saved > 0, `kWh saved on Profile is ${saved}, not more than 0`);
  assert.doesNotMatch(await text(), /\btier\b/i, "no app tier on Profile");
  assert.match(await text(), /Level Drop/, "the level on Profile");
  const toGo = /(\d+) more days with a reading to Spark · (\d+)%/.exec(await text());
  assert.ok(toGo && Number(toGo[1]) >= 1 && Number(toGo[1]) === 49, `one day so far, 49 to the next level: ${toGo?.[0]}`);
  assert.equal(await page.getByRole("progressbar", { name: "Progress to Spark" }).getAttribute("aria-valuenow"), toGo[2], "the bar matches");
  // The GM NFT's next level and what it still costs (from the contract), with the badges.
  await profilePage(/^Badges/); await wait(1200);
  const gmNext = await page.locator('[data-chart="gm-next"]').innerText();
  assert.match(gmNext, /Moon → Mercury/, "the next GM level");
  assert.match(gmNext, /25,000 B3TR still needed to upgrade/, "what it still costs");
  assert.match(gmNext, /Upgrade on VeBetterDAO/, "where to upgrade");
  // Energy saved this week (the paid reading), and per month with the toggle.
  await profilePage(/^Usage/); await shot("05a-usage");
  const per = page.locator('[data-chart="saved-per-period"]');
  const week = /This week: ([\d.]+) kWh saved · ([\d.]+) kWh a day on average \(target 8\)/.exec(await per.innerText());
  assert.ok(week && Number(week[1]) > 0, `saved this week: ${week?.[0]}`);
  await per.getByRole("button", { name: "Month" }).click(); await wait(300);
  assert.match(await per.innerText(), /This month: [\d.]+ kWh saved/, "the month view");
  assert.equal(await per.getByRole("button", { name: "Month" }).getAttribute("aria-pressed"), "true");
  // The calendar: today has a paid reading.
  const cal = page.locator('[data-chart="calendar"]');
  assert.ok(await cal.locator('[data-state="paid"]').count() >= 1, "a paid day in the calendar");
  assert.match(await cal.innerText(), /1 of the last \d+ days/, "one day with a reading");
  // The other figures are behind one row.
  assert.equal(await page.locator('[data-chart="outlook"]').count(), 0, "the other figures are folded away");
  const more = page.locator("[data-more] button");
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  await more.click(); await wait(300);
  assert.equal(await more.getAttribute("aria-expanded"), "true");
  assert.match(await text(), /B3TR earned per week/, "B3TR per week, once opened");
  // A first day of readings: the outlook says it needs a week first.
  assert.match(await page.locator('[data-chart="outlook"]').innerText(), /After a week of readings/, "the outlook waits for a week");
});

await step("Profile shows the wallet's GM NFT", async () => {
  await page.locator(".bnav button").nth(2).click(); await wait(2500);
  await shot("05b-profile-gm");
  // A badge at the bottom of the account card, upper-cased in CSS (innerText
  // returns it as shown): level name and level, with the token in its title.
  const hero = page.locator(".profile-hero");
  assert.match(await hero.innerText(), /GM Moon · Level 2 of 10/i, "the GM badge is in the account card");
  // The wallet's tester role is for admins, not on Profile.
  assert.doesNotMatch(await hero.innerText(), /tester/i, "no role on Profile");
  assert.equal(await hero.locator('[title="VeBetterDAO GM NFT #7"]').count(), 1, "its token number");
  const img = hero.locator('img[src="https://api.gateway-proxy.vechain.org/ipfs/bafye2egmimg/2.png"]');
  assert.equal(await img.count(), 1, "its picture, from VeChain's IPFS gateway");
  assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), "the picture loaded (CSP allows it)");
  // A name of the full 24 characters shows whole, not cut off with "…".
  const NAME = "MrUnknownVeChainSaver123";
  await hero.getByRole("button", { name: "Edit" }).click(); await wait(400);
  await hero.getByPlaceholder("Your name").fill(NAME);
  await hero.getByRole("button", { name: "Save" }).click(); await wait(400);
  await shot("05c-profile-name");
  const pname = hero.locator(".pname");
  assert.equal(await pname.innerText(), NAME, "the name as typed");
  assert.ok(await pname.evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).textOverflow !== "ellipsis"), "the whole name is visible");
});

await step("a reader: pair, push, and its reading appears", async () => {
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  await page.getByText(/Have a meter reader/i).first().click(); await wait(1500);
  await page.getByText(/Set up or change your reader/).first().click(); await wait(800);
  await page.getByRole("button", { name: /Get my device token/i }).click(); await wait(3000);
  await shot("06-token");
  const pair = lastCall("/meter/pair");
  assert.equal(pair?.status, 200, pair?.body);
  const { token } = JSON.parse(pair.body);
  const r = await fetch(`http://127.0.0.1:${API_PORT}/meter-ingest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, reading: 1005.5 }) });
  assert.equal(r.status, 200, await r.text());
  await wait(17000); // the card polls every 15 s
  await shot("07-reader");
  assert.match(await text(), /1005\.5/, "the pushed reading shows in the app");
  // The method switch says which one is chosen: filled and pressed (audit, 20 December).
  assert.equal(await page.locator('[data-method="auto"]').getAttribute("aria-pressed"), "true", "Auto is the chosen one");
  assert.equal(await page.locator('[data-method="photo"]').getAttribute("aria-pressed"), "false");
  const fill = (sel) => page.locator(sel).evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.notEqual(await fill('[data-method="auto"]'), await fill('[data-method="photo"]'), "the chosen one is filled differently");
});

await step("an out-of-date helper: the app says so, with the line that updates it", async () => {
  const { token } = JSON.parse(lastCall("/meter/pair").body);
  // The same reading again, as three different clients send it. `ua: null` sends no
  // User-Agent at all, as gul.js did before 1.5.3.
  const push = (ua) => new Promise((resolve, reject) => {
    const body = JSON.stringify({ token, reading: 1005.5 });
    const req = httpRequest(`http://127.0.0.1:${API_PORT}/meter-ingest`, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...(ua ? { "User-Agent": ua } : {}) } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject); req.end(body);
  });
  const notice = page.locator('[data-helper="outdated"]');
  assert.equal(await push(null), 200);
  await wait(17000); // the card polls every 15 s
  await notice.scrollIntoViewIfNeeded(); await shot("07a-helper-outdated");
  let n = await notice.innerText();
  assert.match(n, /Your helper \(gul\.js\) is out of date/, "said, without a version it never sent");
  assert.match(n, /window that opens every hour/);
  assert.match(n, /iwr -UseBasicParsing \S+\/gul\.js -OutFile gul\.js; node gul\.js --install/, "the Windows line");
  assert.match(n, /curl -fsSL \S+\/gul\.js -o gul\.js && node gul\.js --install/, "and the Mac/Linux line: the system isn't known");
  assert.match(n, /Home Assistant add-on or Docker/);
  assert.equal(await push("GreenUtilityLog-bridge/1.5.4 (node 22.11.0; win32)"), 200);
  await wait(17000);
  n = await notice.innerText();
  assert.match(n, /Your helper \(gul\.js 1\.5\.4\) is out of date/, "with its version");
  assert.match(n, /iwr -UseBasicParsing/, "the Windows line");
  assert.doesNotMatch(n, /curl -fsSL/, "only the line for its own system");
  // The reader as the e2e sends it (not gul.js): nothing to say.
  const r = await fetch(`http://127.0.0.1:${API_PORT}/meter-ingest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, reading: 1005.5 }) });
  assert.equal(r.status, 200);
  await wait(17000);
  assert.equal(await notice.count(), 0, "gone once the reading comes from elsewhere");
});

await step("a reader whose payouts wait for a photo: the timeline says so, nothing to claim", async () => {
  photoOverdue = true;
  try {
    await wait(17000); // the card polls every 15 s
    await shot("07b-reader-photo-due");
    const t = await text();
    assert.match(t, /First a photo of your meter/, "the timeline's next step is a photo");
    assert.match(t, /automatic payouts wait for one photo/);
    assert.equal(await page.getByRole("button", { name: /^(Claim now|Submit)/ }).count(), 0, "no claim button while paused");
    assert.equal(await page.getByRole("button", { name: /Take the photo now/ }).count(), 1, "one tap to the photo, next to the notice");
    assert.doesNotMatch(t, /Next reward possible/, "no 'next reward' promise while paused");
    // A reading that saved nothing isn't "Paid +0.00"; and the time isn't split
    // mid-way ("TODAY 06: | 18:42") when the clock is 12-hour.
    assert.doesNotMatch(t, /Paid \+0\.00/, "no 'Paid +0.00 B3TR'");
    assert.doesNotMatch(t, /\d: \| \d/, "the timeline's time is whole");
  } finally { photoOverdue = false; }
  await wait(17000);
  assert.doesNotMatch(await text(), /First a photo of your meter/, "back to normal once a photo isn't due");
});

await step("a photo showed the meter ahead of the reader: the card says payouts are held", async () => {
  readerHeld = true;
  try {
    await wait(17000); // the card polls every 15 s
    await shot("07c-reader-held");
    assert.equal(await page.locator("[data-held]").count(), 1, "the held notice is shown");
    assert.match(await text(), /Automatic payouts are paused while we check your meter/);
  } finally { readerHeld = false; }
  await wait(17000);
  assert.equal(await page.locator("[data-held]").count(), 0, "gone once the admin resolved it");
});

await step("a reading too soon after the last paid one: the timeline says from when, not \"now\"", async () => {
  // The owner, 28 November: "Next reward possible — now" while nothing could be paid
  // until a reading 20 h after the last paid one.
  spanWaitUntil = Date.now() + 10 * 3600e3;
  try {
    await wait(17000); // the card polls every 15 s
    await shot("07c-reader-span-wait");
    const t = await text();
    assert.match(t, /paid at your reader's first reading after this time/, "says what it waits for");
    assert.doesNotMatch(t, /\bnow\W+Next reward possible/i, "not \"now\"");
    assert.equal(await page.getByRole("button", { name: /^(Claim now|Submit)/ }).count(), 0, "nothing to claim");
  } finally { spanWaitUntil = 0; }
});

await step("no answer from the server: a clear message, not the browser's \"Failed to fetch\"", async () => {
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  const photoTab = page.locator('[data-method="photo"]');
  if (await photoTab.count()) { await photoTab.click(); await wait(500); }
  dropReward = true;
  try {
    await submitPhoto("1007.0", "07d-no-answer", "1007.0", { keys: true });
    const t = (await page.locator("body").innerText()).replace(/\n+/g, " | ");
    assert.match(t, /no answer from the server \(the connection dropped or the server is restarting\)/, t.slice(0, 600));
    assert.match(t, /check your history before trying again/);
    assert.doesNotMatch(t, /Failed to fetch/);
  } finally {
    // A fresh page, so the next step starts without the photo and the message.
    dropReward = false;
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  }
});

await step("offline: a reading is queued, and sent when back online", async () => {
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  const photoTab = page.locator('[data-method="photo"]');
  if (await photoTab.count()) { await photoTab.click(); await wait(500); }
  await ctx.setOffline(true); await wait(500);
  await submitPhoto("1007.0", "08-offline");
  assert.equal(await idbCount(), 1, "one reading queued on the phone");
  await ctx.setOffline(false);
  for (let i = 0; i < 40 && (await idbCount()) > 0; i++) await wait(500);
  await shot("09-online-again");
  assert.equal(await idbCount(), 0, "the queue was sent and emptied");
  assert.equal(lastCall("/reward")?.status, 200, lastCall("/reward")?.body);
});

await step("a photo the server took is refused as a duplicate the next time; one that never arrived was not", async () => {
  // The "no answer" step sent this same picture and it never arrived; the offline step
  // could use it again. Now it was taken, so the same picture is turned away.
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  try {
    await page.locator("#gul-meter-photo").setInputFiles({ name: "meter.jpg", mimeType: "image/jpeg", buffer: await meterPhoto("1007.0") });
    await wait(1200);
    const scan = page.getByRole("button", { name: /Scan this area/i }).first();
    if (await scan.count()) await scan.click();
    await page.getByText(/Duplicate photo detected/).first().waitFor({ timeout: 90000 });
    await shot("09b-duplicate");
  } finally {
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  }
});

await step("Dutch: the app, and the server's messages", async () => {
  await page.locator(".bnav button").nth(3).click(); await wait(800);
  // One dropdown with every language, like the other settings rows.
  const picker = page.locator("select[aria-label]").first();
  assert.equal(await picker.locator("option").count(), 22, "22 languages in the dropdown");
  assert.equal(await page.getByRole("radio").count(), 0, "no wall of language buttons");
  // The owner, 3 December: it was too big. It shows at the row's size (its
  // label, next to it); the real select over it keeps 16px, so an iPhone doesn't zoom
  // in on a tap.
  const [rowSize, pickerSize] = await page.locator("[data-lang-picker]").evaluate((el) => [el.previousElementSibling, el].map((x) => getComputedStyle(x).fontSize));
  assert.equal(pickerSize, rowSize, "the picker at the row's size");
  assert.equal(rowSize, "14px", "the row's size");
  assert.equal(await picker.evaluate((el) => getComputedStyle(el).fontSize), "16px", "the select itself stays 16px");
  await shot("09b-settings-language");
  await page.locator('select[aria-label]').first().selectOption("nl"); await wait(1000);
  // Three groups in Settings (the owner, 26 December: "a bit busy").
  for (const gone of [/Maandrapport/, /Uitleg/]) assert.equal(await page.getByRole("button", { name: gone }).count(), 0, `${gone} isn't in Settings`);
  assert.ok(await page.getByRole("button", { name: /^Mijn meter/ }).isVisible() && await page.getByRole("button", { name: /^Uitlezer/ }).isVisible(), "the meter and the reader");
  assert.equal(await page.locator("main").getByRole("button", { name: /^Hulp/ }).count(), 1, "Help is in Settings");
  // One colour per group (the owner, 1 January): the app blue, the meter green, the
  // account purple. The moon is amber here as in the header, and wiping is red.
  const rowIcons = await page.locator("main [data-icon]").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.icon, e.querySelector("svg").getAttribute("stroke")])));
  assert.deepEqual(rowIcons, { globe: "#2f6fa8", moon: "#b7791f", help: "#2f6fa8", hash: "#2f7a52", plug: "#2f7a52", wallet: "#6b5bb5", trash: "#b3352b" }, "the colours in Settings");
  // Profile: where you stand, and five rows for the longer pages.
  await page.locator(".bnav button").nth(2).click(); await wait(800);
  for (const row of [/^Verbruik/, /^Klassement/, /^Badges\s*\d+ van 12 verdiend/, /^Geschiedenis/, /^Nodig iemand uit/]) assert.equal(await page.locator("main").getByRole("button", { name: row }).count(), 1, `${row} on Profile`);
  for (const gone of [/Onze impact/, /Feedback sturen/, /^Hulp/, /^Instellingen/]) assert.equal(await page.locator("main").getByRole("button", { name: gone }).count(), 0, `${gone} isn't on Profile`);
  // A page, tapped at the bottom of Profile on a small phone, opens at its top: its
  // title was behind the header.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 400 }); await wait(200);
  await page.evaluate(() => window.scrollTo(0, 9999)); await wait(200);
  assert.ok(await page.evaluate(() => window.scrollY) > 0, "Profile is scrolled down");
  await page.locator("main").getByRole("button", { name: /^Geschiedenis/ }).click(); await wait(400);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "the page opens at its top");
  // The longest menu labels fit a small phone, each within its own button.
  const cut = await page.locator(".bnav .nlabel").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.parentElement.clientWidth || e.getBoundingClientRect().height > 20).map((e) => e.textContent));
  assert.deepEqual(cut, [], "every menu label on one line");
  await page.setViewportSize(size);
  await page.locator(".bnav button").nth(3).click(); await wait(600);
  await page.locator("main").getByRole("button", { name: /^Hulp/ }).click(); await wait(800);
  assert.ok(await page.getByRole("button", { name: /feedback/i }).count() >= 1, "feedback, in Help");
  // "Uitleg" shows the new intro again (the owner, 3 December), and Skip closes it.
  await page.getByRole("button", { name: /^Uitleg/ }).click(); await wait(800);
  assert.equal(await page.locator("[data-slide]").count(), 2, "the intro, from Help");
  await page.getByRole("button", { name: /Overslaan/ }).first().click(); await wait(600);
  assert.equal(await page.locator("[data-slide]").count(), 0, "closed again");
  await page.locator(".bnav button").nth(0).click(); await wait(800);
  assert.match(await page.locator(".bnav").innerText(), /instellingen/i, "the menu is Dutch");
  // The GM badge on Profile, in Dutch too: the level's name and the level line.
  await page.locator(".bnav button").nth(2).click(); await wait(1500);
  await shot("10-nl-profile");
  const prof = await text();
  assert.match(prof, /GM Maan · Niveau 2 van 10/i, "the GM badge is Dutch");
  assert.match(prof, /niveau druppel/i, "the app's level, in Dutch");
  // No app tier badge ("Niveau Maan") next to the GM level, and no English left over.
  assert.doesNotMatch(prof, /niveau maan/i, "no app tier badge on Profile");
  assert.doesNotMatch(prof, /\bmoon\b/i, "no English level name on Profile");
  await page.locator(".bnav button").nth(0).click(); await wait(500);
  // The same reading again, on a new photo: the server refuses it, in Dutch.
  const photoTab = page.locator('[data-method="photo"]');
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  if (await photoTab.count()) { await photoTab.click(); await wait(500); }
  const r = await submitPhoto("1007.0", "10-nl", "01007.0");
  assert.equal(r?.status, 400, r?.body);
  const b = JSON.parse(r.body);
  assert.ok(b.errorEn, "the English text travels along");
  assert.match(b.error, /stand is al ingestuurd/, "the server answered in Dutch");
  assert.match(await text(), /stand is al ingestuurd/, "and the app shows it");
});

await step("\"Explain this\" under a refused photo: a fixed explanation, no AI, and the mail", async () => {
  ai.photo = "inconclusive";
  await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  const asked = ai.asked.length, view = page.viewportSize(), sent = [];
  const onRequest = (q) => sent.push(q.url());
  try {
    const r = await submitPhoto("1008.0", "10b-nl", "01008.0");
    assert.equal(r?.status, 400, r?.body);
    const refusal = JSON.parse(r.body).error;
    assert.match(refusal, /^foto geweigerd: de foto kon niet gecontroleerd worden/, "Dutch all the way, the reason too");
    page.on("request", onRequest);
    const toast = page.locator(".toast");
    await toast.locator("[data-explain]").click();
    const why = toast.locator('[data-why="photo"]');
    assert.match(await why.innerText(), /De app kon de cijfers op deze foto niet lezen\.\s+1\. Ga recht voor de meter staan/);
    assert.equal(await toast.locator("[data-explain]").count(), 0, "asked once is enough");
    await shot("10c-nl-explain");
    const mail = decodeURIComponent(await why.locator("[data-why-mail]").getAttribute("href"));
    assert.match(mail, /^mailto:greenutilitylog@gmail\.com\?subject=/);
    for (const want of [refusal, ADDR]) assert.ok(mail.toLowerCase().includes(want.toLowerCase()), `in the mail: ${want}`);
    // The smallest phone: all of it on screen or within the message's own scrolling.
    await page.setViewportSize({ width: 320, height: 568 }); await wait(300);
    const box = await toast.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.y >= 0 && box.y + box.height <= 568, `on a small screen: ${JSON.stringify(box)}`);
    assert.ok(await toast.evaluate((el) => el.scrollWidth <= el.clientWidth), "nothing sticks out sideways");
    await toast.getByRole("button", { name: "Sluiten" }).click(); await wait(300);
    assert.equal(await page.locator(".toast").count(), 0, "closed");
    assert.equal(ai.asked.length, asked, "the AI was not asked");
    assert.deepEqual(sent.filter((u) => /\/help\//.test(u)), [], "and the server neither");
  } finally {
    page.off("request", onRequest);
    await page.setViewportSize(view);
    ai.photo = "clean";
  }
});

await step("the AI helpdesk, only with HELPDESK=on: \"Explain this\", a question of one's own, and the mail", async () => {
  const restart = async (env) => {
    const old = server; const exited = new Promise((r) => old.on("exit", r));
    old.kill("SIGTERM"); await exited;
    server = proc(process.execPath, ["index.js"], env, join(ROOT, "server"));
    await up(`http://127.0.0.1:${API_PORT}/health`);
  };
  await restart({ ...SERVER_ENV, HELPDESK: "on" });
  // The photo check can't judge this one: refused, and the message offers an explanation.
  ai.photo = "inconclusive";
  ai.help = { answer: "Er zit een weerspiegeling op het display.\n1. Kantel je telefoon iets.\nMeer hulp: https://greenutilitylog.github.io/GreenUtilityLog/guide.html. Niet hier: https://example.com/x", needs_team: false, team_summary: "Photo refused, glare." };
  // The last step's photo is still in the form.
  await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  try {
    const r = await submitPhoto("1008.0", "10d-nl", "01008.0");
    assert.equal(r?.status, 400, r?.body);
    const refusal = JSON.parse(r.body).error;
    let sentPhoto = 0;
    const onHelp = (q) => { if (/\/help\//.test(q.url()) && /"photo"/.test(q.postData() || "")) sentPhoto++; };
    page.on("request", onHelp);
    await page.locator("[data-explain]").click();
    const box = page.locator("[data-ask]");
    await box.locator("[data-answer]").first().waitFor({ timeout: 15000 });
    await shot("10e-nl-helpdesk");
    assert.equal(ai.asked.at(-1).image, false, "the photo stays out of it: text only");
    assert.equal(sentPhoto, 0, "and doesn't leave the phone for this");
    assert.match(ai.asked.at(-1).text, /^Answer in: Dutch/);
    assert.ok(ai.asked.at(-1).text.includes(refusal), "what the app said went along");
    assert.ok(!ai.asked.at(-1).text.toLowerCase().includes(ADDR.toLowerCase()), "the address did not");
    // Only the app's own links are links; another stays text.
    assert.deepEqual(await box.locator("[data-answer] a").evaluateAll((l) => l.map((a) => a.getAttribute("href"))), ["https://greenutilitylog.github.io/GreenUtilityLog/guide.html"]);
    assert.equal(await box.locator("[data-ask-team]").count(), 0);
    // A question of one's own: the earlier exchange goes along.
    ai.help = { answer: "Dat kan alleen het team nakijken.", needs_team: true, team_summary: "Payout missing since Monday." };
    assert.equal(await box.locator("[data-ask-send]").isDisabled(), true, "nothing typed, nothing to ask");
    await box.locator("[data-ask-input]").fill("Waar is mijn uitbetaling van maandag?");
    await box.locator("[data-ask-send]").click();
    await box.locator("[data-ask-team]").waitFor({ timeout: 15000 });
    await shot("10f-nl-helpdesk-team");
    assert.match(ai.asked.at(-1).text, /EARLIER\nUser: Waarom is dit geweigerd[\s\S]*QUESTION\nWaar is mijn uitbetaling van maandag\?/);
    // The mail to the team is ready: the summary, the question, the wallet.
    const mail = decodeURIComponent(await box.locator("[data-ask-mail]").getAttribute("href"));
    assert.match(mail, /^mailto:greenutilitylog@gmail\.com\?subject=/);
    for (const want of ["Summary: Payout missing since Monday.", "Waar is mijn uitbetaling van maandag?", ADDR.toLowerCase()]) assert.ok(mail.toLowerCase().includes(want.toLowerCase()), `in the mail: ${want}`);
    page.off("request", onHelp);
  } finally {
    ai.photo = "clean";
    await restart(SERVER_ENV);
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  }
});

await step("Profile with three weeks of readings: outlook and calendar", async () => {
  // Three weeks of earlier readings, one a day, each saving 3 kWh and paying 1 B3TR,
  // as the app keeps them on the phone.
  const DAY = 86400000, now = Date.now();
  const rows = Array.from({ length: 21 }, (_, i) => {
    const ts = now - (21 - i) * DAY;
    const d = new Date(ts), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { id: ts, type: "electric", meterNo: "E1000", cur: String(900 + i * 5), prev: String(895 + i * 5), date, b3tr: 1, status: "confirmed", txHash: `0xe2e${i}`, submittedAt: ts, savedKwh: 3, days: 1 };
  });
  await page.evaluate(([key, add]) => { const cur = JSON.parse(localStorage.getItem(key) || "[]"); localStorage.setItem(key, JSON.stringify([...cur, ...add])); }, [`greenlog_subs_${ADDR.toLowerCase()}`, rows]);
  await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  await page.locator(".bnav button").nth(2).click(); await wait(1500);
  await shot("11-nl-profile-history");
  // Next goals are what is still ahead: 22 days in a row is past the 20-day goal, so
  // the closest badge takes its place.
  const goals = await page.locator("[data-goals]").innerText();
  assert.doesNotMatch(goals, /dagen op rij|✓/, `no goal already reached: ${goals}`);
  assert.match(goals, /Top 3[\s\S]*Honderdclub[\s\S]*100 kg CO₂ vermeden\n\d+ \/ 100$/, "three goals, the last one the closest badge");
  // The Top 3 goal says something when there is no ranking, not a bare dash.
  assert.doesNotMatch(await text(), /Top 3 \| —/, "no bare dash at Top 3");
  // 22 days with a reading now (21 earlier ones and today, which has several
  // readings but counts once): still the first level, 28 days short of Spark (50).
  assert.match(await text(), /Niveau Druppel/, "the level follows the days");
  assert.match(await text(), /nog 28 dagen met een stand tot Vonk/, "days, not readings, count");
  // Dutch writes decimals with a comma (27,0 kg).
  const co2Tile = Number(((/([\d.,]+) kg\s*\|?\s*CO₂ vermeden/i.exec(await text()) || [])[1] || "").replace(",", "."));

  await profilePage(/^Verbruik/);
  await page.locator('[data-chart="saved-per-period"]').scrollIntoViewIfNeeded(); await wait(300);
  await shot("11b-nl-saved-calendar");
  await page.locator("[data-more] button").click(); await wait(300);
  await page.locator('[data-chart="outlook"]').scrollIntoViewIfNeeded(); await wait(300);
  await shot("11c-nl-outlook");
  // 21 days × 3 kWh (+ today's) over ~21 days: about 3 kWh a day, ±1,100 a year;
  // 21 B3TR (+ today's) the same way: ±400 a year.
  const out = /±([\d.]+) kWh bespaard en ±([\d.]+) B3TR per jaar/.exec(await page.locator('[data-chart="outlook"]').innerText());
  assert.ok(out, "the outlook, in Dutch");
  assert.ok(Number(out[1]) >= 1000 && Number(out[1]) <= 1400, `kWh a year: ${out[1]}`);
  assert.ok(Number(out[2]) >= 350 && Number(out[2]) <= 500, `B3TR a year: ${out[2]}`);
  assert.match(await page.locator('[data-chart="outlook"]').innerText(), /laatste 21 dagen/, "the days it is based on");
  const cal = page.locator('[data-chart="calendar"]');
  assert.ok(await cal.locator('[data-state="paid"]').count() >= 21, "the three weeks in the calendar");
  // Today has several readings: the bars below the target chart don't all say the same date.
  const usage = page.locator(".chart-card", { hasText: "verbruik t.o.v. norm" }).first();
  const barLabels = await usage.locator(":scope > div").nth(2).locator(":scope > div").allInnerTexts();
  assert.ok(barLabels.length >= 3, `bars: ${barLabels.join(", ")}`);
  assert.equal(new Set(barLabels).size, barLabels.length, `each bar its own label: ${barLabels.join(", ")}`);
  // The target line is on the bars' own scale: it stood too high, and a day over the
  // target ended below it (26 December).
  const scale = await usage.locator("[data-target-line]").evaluate((l) => {
    const box = l.parentElement.getBoundingClientRect(), bars = [...l.parentElement.querySelectorAll("[data-bar-label]")];
    const v = (b) => Number(/: ([\d.,]+) /.exec(b.title)[1].replace(",", "."));
    const b = bars.sort((x, y) => v(y) - v(x))[0];
    return { line: box.bottom - l.getBoundingClientRect().bottom, want: (8 * b.getBoundingClientRect().height) / v(b), v: v(b) };
  });
  assert.ok(scale.v > 0 && Math.abs(scale.line - scale.want) < 1.5, `the target line at 8 kWh: ${JSON.stringify(scale)}`);

  await profilePage(/^Badges/); await wait(1200);
  assert.match(await page.locator('[data-chart="gm-next"]').innerText(), /nog 25\.000 B3TR nodig om te upgraden/, "the GM cost, in Dutch");

  // Badges: twelve, the earned ones counted, and how far each locked one is.
  await page.locator('[data-badges="count"]').scrollIntoViewIfNeeded(); await shot("11d-nl-badges");
  const badge = (id) => page.locator(`[data-badge="${id}"]`);
  assert.equal(await page.locator("[data-badge]").count(), 12, "twelve badges");
  const earned = await page.locator('[data-badge][data-earned="1"]').count();
  assert.equal(await page.locator('[data-badges="count"]').innerText(), `${earned} van 12 verdiend`, "the count matches the earned badges");
  for (const id of ["early", "10sub", "7day", "20day", "10b3tr"]) {
    assert.equal(await badge(id).getAttribute("data-earned"), "1", `${id} earned (22 days, 22+ readings, 21+ B3TR)`);
    assert.match(await badge(id).innerText(), /Verdiend ✓/);
  }
  for (const id of ["100sub", "365days", "kinds", "co2", "250b3tr"]) assert.equal(await badge(id).getAttribute("data-earned"), "0", `${id} still locked`);
  assert.match(await badge("365days").innerText(), /Jaarrond[\s\S]*standen op 365 dagen[\s\S]*22 \/ 365/, "days with a reading, out of a year");
  assert.match(await badge("kinds").innerText(), /Alleskunner[\s\S]*1 \/ 3/, "one kind of meter so far");
  const n100 = Number((/(\d+) \/ 100/.exec(await badge("100sub").innerText()) || [])[1]);
  assert.ok(n100 >= 22 && n100 < 100, `readings towards a hundred: ${n100}`);
  // The climate badge counts the same CO₂ as the tile on Profile.
  const kg = Number((/(\d+) \/ 100/.exec(await badge("co2").innerText()) || [])[1]);
  assert.ok(co2Tile >= 25, `CO₂ tile: ${co2Tile} kg`);
  assert.equal(kg, Math.floor(co2Tile), `the badge (${kg} kg) is the tile's number (${co2Tile} kg)`);
  assert.equal(await badge("co2").getByRole("progressbar").getAttribute("aria-valuenow"), String(kg), "the bar matches");

  // History: each payout with the period it covers and the use per day over it.
  // Without the period a smaller number that paid less looked wrong (the owner,
  // 28 November: 2.56 kWh paid less than 2.68 kWh, over 24 h against 28 h).
  await profilePage(/^Geschiedenis/); await wait(400);
  await shot("11e-nl-history-span");
  const hist = await text();
  assert.match(hist, /5,00 kWh · 24 u/, "the period next to the usage (a day: in hours)");
  assert.match(hist, /5,00 kWh\/dag/, "and the use per day over it");
});

await step("Italian: a language in its own file, fetched when picked and after a reload", async () => {
  const IT = (await import("../src/lang/it.js")).default;
  const IT_SERVER = (await import("../server/lang/it.js")).default;
  const re = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const files = [], langHeaders = [];
  const onResponse = (r) => { if (/\/assets\/it-[\w-]+\.js$/.test(new URL(r.url()).pathname)) files.push(r.url()); };
  const onRequest = (r) => { if (r.url().startsWith(API)) langHeaders.push(r.headers()["x-gul-lang"]); };
  page.on("response", onResponse); page.on("request", onRequest);
  try {
    await page.locator(".bnav button").nth(3).click(); await wait(800);
    assert.equal(files.length, 0, "not fetched before it is picked");
    await page.locator('select[aria-label]').first().selectOption("it"); await wait(1500);
    assert.equal(files.length, 1, "the Italian file was fetched once");
    assert.equal(await page.evaluate(() => document.documentElement.lang), "it");
    assert.match(await page.locator(".bnav").innerText(), re(IT.texts["pr.settings"]), "the menu is Italian");
    // After a reload the app opens in Italian straight away (main.jsx waits for the file).
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    assert.match(await page.locator(".bnav").innerText(), re(IT.texts["pr.settings"]), "still Italian after a reload");
    assert.equal(await page.evaluate(() => document.documentElement.lang), "it");
    await shot("12-it-home");
    // Help and FAQ in Italian.
    await page.getByRole("button", { name: IT.texts["hdr.help"] }).first().click(); await wait(800);
    const help = await text();
    assert.match(help, re(IT.help.faqs[0].q), "the FAQ is Italian");
    assert.match(help, re(IT.help.steps[0].t), "the quick start is Italian");
    assert.equal(await page.locator("select[aria-label]").first().inputValue(), "it", "Help's picker shows Italiano");
    await shot("12b-it-help");
    // "Do I have to use less every day?" (asked on X, 26 December) opens with its answer.
    const daily = IT.help.faqs.find((f) => f.q === "Devo consumare meno ogni giorno?");
    await page.getByRole("button", { name: daily.q }).click(); await wait(300);
    assert.match(await text(), re(daily.a.split("\n")[1]), "5 kWh isn't a limit, in Italian");
    await shot("12c-it-help-daily");
    await page.getByRole("button", { name: IT.help.close }).first().click(); await wait(500);
    // The app asks the server in Italian, and the server answers in Italian.
    assert.ok(langHeaders.includes("it"), `the app sent X-GUL-Lang: it (${[...new Set(langHeaders)].join(",")})`);
    const dup = "this reading was already submitted — send it again once the meter has moved on";
    assert.ok(IT_SERVER[dup] && IT_SERVER[dup] !== dup, "the server file has it");
    const pair = await fetch(`http://127.0.0.1:${API_PORT}/meter/pair`, { method: "POST", headers: { "Content-Type": "application/json", "X-GUL-Lang": "it" }, body: JSON.stringify({ address: "nope" }) });
    const pb = await pair.json();
    assert.equal(pb.error, IT_SERVER["invalid wallet address"], "a server message in Italian");
    assert.equal(pb.errorEn, "invalid wallet address");
    // Back to Dutch for the rest of the journey: a built-in language again, at once.
    await page.locator(".bnav button").nth(3).click(); await wait(800);
    await page.locator('select[aria-label]').first().selectOption("nl"); await wait(800);
    assert.match(await page.locator(".bnav").innerText(), /instellingen/i, "Dutch again");
    await page.locator(".bnav button").nth(0).click(); await wait(500);
  } finally { page.off("response", onResponse); page.off("request", onRequest); }
});

await step("MojElektro (Slovenia): connect in the app; a total older than the last photo waits", async () => {
  const { TEXTS } = await import("../src/i18n.js");
  const nl = (k) => TEXTS[k].nl;
  const re = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  await page.locator(".bnav button").nth(1).click(); await wait(800);
  // Once a reader is paired, Meter has a "⚡ Automatisch" tab instead of the link.
  const autoTab = page.locator('[data-method="auto"]');
  if (await autoTab.count()) await autoTab.click();
  else await page.getByText(re(nl("m.readerLink").slice(0, 25))).first().click();
  await wait(1500);
  const setup = page.getByText(re(nl("r.setup").slice(0, 20))).first();
  if (await setup.count()) { await setup.click(); await wait(800); }
  await page.getByRole("button", { name: "MojElektro", exact: true }).click(); await wait(500);
  await shot("13-mojelektro");
  assert.match(await text(), re(nl("me.s3")), "the steps, in Dutch");
  await page.locator("#me-token").fill(MOJ.token);
  await page.locator("#me-point").fill(MOJ.point);
  await page.getByText(re(nl("me.consent").slice(0, 30))).click();
  await page.getByRole("button", { name: nl("me.connect") }).click();
  for (let i = 0; i < 40 && !lastCall("/meter/mojelektro/link"); i++) await wait(250);
  const r = lastCall("/meter/mojelektro/link");
  assert.equal(r?.status, 200, r?.body);
  await wait(1500);
  await shot("13b-mojelektro-linked");
  assert.match(await text(), /MojElektro meldt 1009\.25 kWh/, "the total it reported, in Dutch");
  // The total is from six hours ago, the photo reading (1007) from minutes ago: it
  // is not paid now, and the photo stays the starting point.
  await wait(1500);
  const st = JSON.parse(readFileSync(STATE, "utf8"));
  assert.equal(st.readings["electric:e1000"], 1007, `baseline ${st.readings["electric:e1000"]}`);
  assert.ok(st.mojelektro && Object.values(st.mojelektro)[0].cred.startsWith("v1:"), "the token is kept sealed");
  assert.ok(!JSON.stringify(st).includes(MOJ.token), "the token itself is not in the state");
  await page.locator(".bnav button").nth(0).click(); await wait(500);
});

await step("an older web view without AbortSignal.timeout still opens the app", async () => {
  const p2 = await ctx.newPage();
  const errs = [];
  p2.on("pageerror", (e) => errs.push(e.message));
  await p2.addInitScript(() => { try { delete AbortSignal.timeout; AbortSignal.timeout = undefined; } catch {} });
  try {
    await p2.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "networkidle" }); await wait(2500);
    const body = await p2.locator("#root").innerText();
    assert.doesNotMatch(body, /Something went wrong|Er ging iets mis/, "no crash page");
    assert.equal(await p2.locator(".bnav").count(), 1, "the app is there");
    assert.deepEqual(errs.filter((m) => /AbortSignal/.test(m)), [], "no AbortSignal error");
  } finally { await p2.close(); }
});

await step("a part of the app that fails to load: a message in its place, the app stays", async () => {
  const p2 = await ctx.newPage();
  await p2.route(/\/assets\/reader-[^/]+\.js$/, (r) => r.fulfill({ status: 404, body: "gone" }));
  try {
    await p2.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "networkidle" }); await wait(1500);
    await p2.locator(".bnav button").nth(1).click(); await wait(800);
    await p2.locator('[data-method="auto"]').click(); await wait(4000);
    const body = await p2.locator("#root").innerText();
    assert.match(body, /Dit deel van de app kon niet laden/, "the in-place message");
    assert.equal(await p2.getByRole("button", { name: "Opnieuw laden" }).count(), 1, "a reload button");
    assert.equal(await p2.locator(".bnav").count(), 1, "the rest of the app is still there");
    await p2.screenshot({ path: join(OUT, "13e-chunk-failed.png") }).catch(() => {});
  } finally { await p2.close(); }
});

await step("back on this wallet after another one: its own meter comes back, the other's is kept aside", async () => {
  // As the phone looks after wallet B was used last: B's meter in the live keys, and
  // this wallet's (A's) put aside under its address when B came in.
  const OTHERW = "0x" + "b".repeat(40), a = ADDR.toLowerCase();
  const p2 = await ctx.newPage();
  try {
    await p2.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "networkidle" }); await wait(800);
    const mine = await p2.evaluate(() => [localStorage.getItem("greenlog_meters"), localStorage.getItem("greenlog_baselines")]);
    assert.match(String(mine[0]), /E1000/, "this wallet's meter is registered");
    await p2.evaluate(([a, b, m, bl]) => {
      localStorage.setItem(`greenlog_meters_${a}`, m); localStorage.setItem(`greenlog_baselines_${a}`, bl);
      localStorage.setItem("greenlog_meters", JSON.stringify({ electric: "B9999", gas: "", water: "", solar: "" }));
      localStorage.setItem("greenlog_baselines", JSON.stringify({ electric: "5", gas: "", water: "", solar: "" }));
      localStorage.setItem("greenlog_wallet", b);
    }, [a, OTHERW, mine[0], mine[1]]);
    // The app connects this wallet (A) again.
    await p2.reload({ waitUntil: "networkidle" }); await wait(2500);
    assert.equal(await p2.locator("[data-register]").count(), 0, "no new registration");
    const after = await p2.evaluate((b) => [localStorage.getItem("greenlog_meters"), localStorage.getItem(`greenlog_meters_${b}`), localStorage.getItem("greenlog_wallet")], OTHERW);
    assert.match(String(after[0]), /E1000/, "A's meter is back");
    assert.match(String(after[1]), /B9999/, "B's is kept for when B comes back");
    assert.equal(String(after[2]).toLowerCase(), a);
  } finally { await p2.close(); }
});

await step("a phone that lost its setup gets it back with one signature", async () => {
  // As the owner's phone looked at the go-live (28 November): the same wallet, but
  // no meter, starting point or reader token on the phone, while the server has all
  // three. The registration screen offers to restore them instead of typing.
  const a = ADDR.toLowerCase();
  const p3 = await ctx.newPage();
  let saved = null;
  try {
    await p3.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "networkidle" }); await wait(800);
    const token = await p3.evaluate((a) => localStorage.getItem(`gul_mtoken_${a}`), a);
    assert.match(String(token), /^[0-9a-f]{48}$/, "the reader was paired earlier");
    // Kept to put back if this step fails, so the steps after it aren't broken too.
    saved = await p3.evaluate((a) => Object.fromEntries(["greenlog_meters", "greenlog_baselines", `greenlog_meters_${a}`, `greenlog_baselines_${a}`, `gul_mtoken_${a}`].map((k) => [k, localStorage.getItem(k)])), a);
    await p3.evaluate((a) => {
      for (const k of ["greenlog_meters", "greenlog_baselines", `greenlog_meters_${a}`, `greenlog_baselines_${a}`, `gul_mtoken_${a}`]) localStorage.removeItem(k);
    }, a);
    await p3.reload({ waitUntil: "networkidle" }); await wait(2500);
    const card = p3.locator("[data-restore]");
    for (let i = 0; i < 70 && !(await card.count()); i++) await wait(1000);
    assert.equal(await card.count(), 1, "the registration screen offers to restore");
    // It says it knows this wallet and shows the meter; nothing to type (the owner,
    // 26 December, on a second device: "Now add your meter" read as "unknown wallet").
    const reg = p3.locator("[data-register]");
    assert.equal(await reg.getAttribute("data-register"), "known");
    assert.match(await reg.innerText(), /Welkom terug[\s\S]*E1000[\s\S]*Herstel mijn instellingen/);
    assert.equal(await reg.locator("input").count(), 0, "no fields to fill in");
    await card.scrollIntoViewIfNeeded(); await p3.screenshot({ path: join(OUT, "12-restore-offer.png") }).catch(() => {});
    // By hand is still possible, with restoring one tap away. Too early: it says what
    // is missing and goes to that field, and nothing is registered.
    await reg.locator("[data-by-hand]").click();
    assert.equal(await reg.locator("#ob-no-electric").inputValue(), "E1000", "the known number is filled in");
    assert.equal(await reg.getByRole("alert").count(), 0, "no complaint before anything was pressed");
    await reg.locator("[data-register-done]").click();
    assert.match(await reg.getByRole("alert").innerText(), /huidige stand/);
    assert.equal(await p3.evaluate(() => document.activeElement?.id), "ob-read-electric", "the empty field has the focus");
    assert.equal(await reg.count(), 1, "still registering");
    await p3.screenshot({ path: join(OUT, "12-register-form.png") }).catch(() => {});
    await card.getByRole("button").click();
    for (let i = 0; i < 30 && (await card.count()); i++) await wait(300);
    assert.equal(await card.count(), 0, "registration closed after restoring");
    const after = await p3.evaluate((a) => [localStorage.getItem("greenlog_meters"), localStorage.getItem("greenlog_baselines"), localStorage.getItem(`gul_mtoken_${a}`)], a);
    assert.match(String(after[0]), /E1000/, "the meter number is back");
    assert.match(String(after[1]), /"electric":"\d+(\.\d+)?"/, "with the server's last reading as the starting point");
    assert.equal(after[2], token, "the same reader token: the reader keeps working");
    const restore = lastCall("/wallet/restore");
    assert.equal(restore?.status, 200, restore?.body);
    saved = null;
  } finally {
    if (saved) await p3.evaluate((kv) => { for (const [k, v] of Object.entries(kv)) if (v != null) localStorage.setItem(k, v); }, saved).catch(() => {});
    await p3.close();
  }
});

await step("leaderboard: this week puts a newcomer first, all time the long-timer, with streaks", async () => {
  // Two other wallets on chain: one paid 40 B3TR a month ago (nothing this week),
  // one paid 1.5 B3TR today and 1.5 yesterday (a 2-day streak). This wallet has no
  // on-chain payouts here.
  // One instant for the whole step: the page's clock is held at it, and the payouts
  // are placed by its calendar day. A run that crossed midnight here once failed:
  // "today" was a minute before the clock, which was yesterday just after midnight,
  // and the page could turn to the next day after the payouts were made.
  // E2E_BOARD_AT puts it on any instant, e.g. 2026-12-19T23:59:30Z.
  const WHALE = "0x" + "aa".repeat(20), NEW = "0x" + "bb".repeat(20);
  const now = process.env.E2E_BOARD_AT ? Date.parse(process.env.E2E_BOARD_AT) : Date.now();
  assert.ok(Number.isFinite(now), `E2E_BOARD_AT is not a time: ${process.env.E2E_BOARD_AT}`);
  // Today's payout at the instant itself (never the day before), yesterday's at noon
  // the calendar day before (24 hours back is not that across a clock change).
  const d0 = new Date(now), yesterday = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() - 1, 12).getTime();
  const pay = (appId, addr, b3tr, ms) => ({
    address: "0x0", topics: [REWARD_TOPIC, appId, "0x" + addr.slice(2).padStart(64, "0"), "0x" + "0".repeat(64)],
    data: "0x" + (BigInt(Math.round(b3tr * 1e4)) * 10n ** 14n).toString(16).padStart(64, "0") + word(64) + word(0),
    meta: { blockTimestamp: Math.floor(ms / 1000), txID: "0x" + "1".repeat(64) },
  });
  boardLogs = (appId) => [pay(appId, NEW, 1.5, now), pay(appId, NEW, 1.5, yesterday), pay(appId, WHALE, 40, now - 30 * DAY)];
  // Their metadata: kWh saved per payout (the oldest from before it was recorded).
  const meta = (appId, addr, m) => ({
    address: "0x0", topics: [METADATA_TOPIC, appId, "0x" + addr.slice(2).padStart(64, "0"), "0x" + "0".repeat(64)],
    data: "0x" + word(0) + word(64) + abiString(JSON.stringify(m)).slice(64), meta: { blockTimestamp: Math.floor(now / 1000), txID: "0x" + "2".repeat(64) },
  });
  metaLogs = (appId) => [meta(appId, NEW, { savedKwh: 2.5, utility: "electric" }), meta(appId, NEW, { savedKwh: 1.75 }), meta(appId, WHALE, { utility: "electric" })];
  try {
    // Date only: the page's timers keep running. Set before the reload, so the app's
    // first look at the board already reads this clock.
    await page.clock.setFixedTime(now);
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    // Home's line about the app's newest payout, read from the same chain: the
    // newcomer's 1.5 B3TR, this very moment. No address on it.
    const live = page.locator("[data-latest-payout]");
    await live.waitFor({ timeout: 10000 });
    await shot("13b-latest-payout");
    assert.equal(await live.getAttribute("data-latest-payout"), "fresh");
    assert.equal((await live.innerText()).trim(), "Net uitbetaald aan een huishouden +1,50 B3TR · nu");
    // Profile's row says the place; the page behind it has the list.
    await page.locator(".bnav button").nth(2).click(); await wait(2500);
    assert.match(await page.locator("[data-profile-rows]").getByRole("button", { name: /^Klassement/ }).innerText(), /Plek \d van \d/, "your place, on Profile");
    await profilePage(/^Klassement/);
    const top = page.locator("main");
    await top.getByRole("button", { name: "Deze week" }).waitFor({ timeout: 10000 });
    await shot("13c-board-week");
    // This week (the default): the newcomer first, the long-timer not in it, this wallet at 0.
    assert.equal(await top.getByRole("button", { name: "Deze week" }).getAttribute("aria-pressed"), "true", "this week by default");
    let rows = (await top.innerText()).split("\n").join(" | ");
    // Yesterday's payout counts this week except on a Monday (it was last week then):
    // the board starts the week on Monday, as Home does.
    const thisWeek = yesterday >= weekStartOf(now) ? "3,00" : "1,50";
    assert.match(rows, new RegExp(`0xbbbb.*${thisWeek}`), `the newcomer leads this week with ${thisWeek}: ${rows}`);
    assert.doesNotMatch(rows, /0xaaaa/, "no payout this week: not on this week's board");
    assert.match(rows, /2 dagen op rij/, "the newcomer's 2-day streak");
    // All time: the long-timer first.
    await top.getByRole("button", { name: "Altijd" }).click(); await wait(400);
    await shot("13d-board-all");
    rows = (await top.innerText()).split("\n").join(" | ");
    assert.match(rows, /\b1[\s|]*0xaaaa[^B]*40,00/, `all time: the long-timer first: ${rows}`);
    // The impact page (4 December), under the leaderboard: the same payouts, added up.
    await page.getByRole("button", { name: /Onze impact/ }).click();
    const imp = page.locator("[data-impact-page]");
    await imp.locator('[data-impact="households"]').waitFor({ timeout: 10000 });
    await shot("13e-impact");
    assert.match(await imp.locator('[data-impact="households"]').innerText(), /^2\s+huishoudens beloond/, "two wallets paid");
    assert.match(await imp.locator('[data-impact="payouts"]').innerText(), /^3\s+uitbetalingen/, "three payouts");
    assert.match(await imp.locator('[data-impact="b3tr"]').innerText(), /^43,00\s+B3TR uitbetaald/, "43 B3TR in all");
    assert.match(await imp.locator('[data-impact="kwh"]').innerText(), /^4,3\s+kWh bespaard/, "2.5 + 1.75 kWh, from the metadata");
    // The grant milestone figure: kWh saved for every B3TR paid out (4.25 / 43).
    assert.equal((await imp.locator("[data-imp-per-b3tr]").innerText()).trim(), "0,10 kWh bespaard per uitbetaalde B3TR");
    assert.match(await imp.innerText(), /Sinds \d+ \w+ \d{4}/, "since the first payout");
    await imp.getByRole("button", { name: "Open de app" }).click(); await wait(400);
    assert.equal(await page.locator("[data-impact-page]").count(), 0, "closed, back in the app");
  } finally {
    boardLogs = null; metaLogs = null;
    // The real time again, flowing, for the steps after this one.
    await page.clock.setSystemTime(Date.now()).catch(() => {});
  }
});

await step("invite links: Profile shares this wallet's link; a link's code goes to the server, then off the phone", async () => {
  await page.locator(".bnav button").nth(2).click(); await wait(600);
  const invite = page.getByRole("button", { name: /Nodig iemand uit/ });
  // The link is in view, whatever the browser does with its share window, and copied.
  await page.evaluate(() => {
    window.__copied = null; navigator.share = () => new Promise(() => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (x) => { window.__copied = x; } } });
  });
  await invite.click(); await wait(300);
  const link = (await page.locator("[data-invite-link]").innerText({ timeout: 3000 })).trim();
  const code = link.match(/\?ref=([0-9a-f]{10})$/)?.[1];
  assert.ok(code, `an invite link: ${link}`);
  await page.locator("[data-invite-copy]").click(); await wait(200);
  assert.equal(await page.evaluate(() => window.__copied), link, "copied as shown");
  await shot("11g-nl-invite-link");
  const own = await (await fetch(`http://127.0.0.1:${API_PORT}/wallet/seen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: ADDR }) })).json();
  assert.equal(code, own?.refCode, "this wallet's own code");
  // Opening a link: the code goes with /wallet/seen, then leaves the address bar and the phone.
  const sent = [], answers = [];
  const carries = (r) => { try { return JSON.parse(r.postData() || "{}").ref === "0123456789"; } catch { return false; } };
  const onReq = (r) => { if (r.url().endsWith("/wallet/seen")) sent.push(r.postData() || ""); };
  const onRes = (r) => { if (r.url().endsWith("/wallet/seen") && carries(r.request())) answers.push(r.status()); };
  const stored = () => page.evaluate(() => localStorage.getItem("greenlog_ref"));
  page.on("request", onReq); page.on("response", onRes);
  try {
    await page.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/?ref=0123456789`, { waitUntil: "networkidle" }); await wait(1500);
    assert.ok(sent.some((b) => JSON.parse(b).ref === "0123456789"), `the code went to the server: ${sent.join(" ")}`);
    assert.equal(await page.evaluate(() => location.search), "", "taken out of the address bar");
    assert.ok(answers.includes(200), `the server took the code: ${answers.join(", ")}`);
    for (let i = 0; i < 20 && (await stored()) !== null; i++) await wait(250);
    assert.equal(await stored(), null, "and off the phone once sent");
  } finally { page.off("request", onReq); page.off("response", onRes); }
});

await step("admin: sign once, then every wallet with how far it got, without signing again", async () => {
  // The owner, 2 December: "I want to see all wallets straight away, without signing
  // a certificate", and many wallets registered a meter and then stopped. This
  // wallet becomes an admin for the step; another wallet only typed its meter in.
  const TYPED = "0x" + "cc".repeat(20), BLOCKED = "0x" + "dd".repeat(20), FUNDER = "0x" + "ef".repeat(20);
  // The server writes its state when it stops: change the file only after that.
  const restart = async (env, edit = null) => {
    const old = server; const exited = new Promise((r) => old.on("exit", r));
    old.kill("SIGTERM"); await exited;
    if (edit) { const st = JSON.parse(readFileSync(STATE, "utf8")); edit(st); writeFileSync(STATE, JSON.stringify(st)); }
    server = proc(process.execPath, ["index.js"], env, join(ROOT, "server"));
    await up(`http://127.0.0.1:${API_PORT}/health`);
  };
  const openAdmin = async () => {
    await page.locator(".bnav button").nth(3).click(); await wait(800);
    const adminRow = page.getByRole("button", { name: /Adminpaneel/i }).first();
    assert.equal(await adminRow.locator("svg").first().getAttribute("stroke"), "#6b5bb5", "the admin row in the account's colour");
    await adminRow.click(); await wait(2500);
  };
  const calls = (path) => api.filter((c) => c.path === path);
  APP_ADMIN.addr = "0x" + "cd".repeat(20);
  // The chain, as far as signals go: BLOCKED was signalled once, by another app.
  const w32 = (n) => BigInt(n).toString(16).padStart(64, "0"), SIGNAL_APP = "0x" + "e1".repeat(32);
  const abiStr = (s) => w32(s.length) + Buffer.from(s).toString("hex").padEnd(Math.ceil(s.length / 32) * 64, "0");
  const signalNode = createServer((req, res) => {
    let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {}, send = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
      if (req.url === "/accounts/*" && body.clauses?.every((c) => c.data.startsWith(selector("signaledCounter", ["address"])))) {
        return send(body.clauses.map((c) => ({ reverted: false, data: "0x" + w32(c.data.endsWith(BLOCKED.slice(2)) ? 1 : 0) })));
      }
      if (req.url.startsWith("/logs/event") && body.criteriaSet?.length === 3) {
        const c = body.criteriaSet[0];
        return send([{ topics: [c.topic0, c.topic1, "0x" + w32(5), SIGNAL_APP], data: "0x" + w32(32) + abiStr("same phone, many wallets"), meta: { blockTimestamp: Math.floor(Date.now() / 1000), txID: "0x" + "77".repeat(32) } }]);
      }
      if (String(body.data || "").endsWith(SIGNAL_APP.slice(2))) return send({ reverted: false, data: "0x" + w32(32) + w32(1) + w32(2) + w32(192) + w32(256) + w32(3) + w32(1) + abiStr("Cleanify") + abiStr("ipfs") });
      res.statusCode = 503; res.end();
    });
  });
  await new Promise((r) => signalNode.listen(0, "127.0.0.1", r));
  try {
    await restart({ ...SERVER_ENV, ADMIN_WALLETS: ADDR.toLowerCase(), NODE_URL: `http://127.0.0.1:${signalNode.address().port}` }, (st) => {
      st.seen = { ...(st.seen || {}),
        [TYPED]: { firstSeen: Date.now() - DAY, lastSeen: Date.now() - DAY, meters: ["E3000"] },
        [BLOCKED]: { firstSeen: Date.now() - DAY, lastSeen: Date.now() - DAY, meters: [], gate: { msg: "this version needs a vote in the last VeBetterDAO allocation round — vote with your GM NFT this round, and you're in from the next one", at: Date.now() - DAY } } };
      st.flags = { ...(st.flags || {}), "rec-e2e-flag": { at: Date.now() - DAY, addr: TYPED, reason: "photo carried no EXIF capture date" } };
      // Both topped up from one source (the wallet check), so the admin can see it.
      st.walletChecks = { [TYPED]: { at: Date.now(), f: FUNDER, s: 0, k: [] }, [BLOCKED]: { at: Date.now(), f: FUNDER, s: 0, k: [] } };
    });
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    await openAdmin();
    // No session on this phone yet: nothing is signed by itself, one button does it.
    assert.equal(calls("/admin/session").length, 0, "no signature asked on opening");
    const btn = page.locator('[data-admin="wallets"]');
    assert.match(await btn.innerText(), /Eén keer tekenen/, "one button to sign in once");
    await btn.click(); await wait(2500);
    // The wallet list is folded behind one line with the count (the owner, 27 December).
    const list = page.locator("[data-wallets-toggle]");
    assert.equal(await page.locator("[data-wallet-row]").count(), 0, "the wallet list is folded at first");
    assert.match(await list.innerText(), /wallets · \d+/i, "with how many there are");
    await list.click(); await wait(300);
    assert.ok(await page.locator("[data-wallet-row]").count() > 0, "a tap opens it");
    await list.click(); await wait(300);
    assert.equal(await page.locator("[data-wallet-row]").count(), 0, "and another folds it");
    await shot("13e-admin-wallets");
    await list.click(); await wait(300);
    // Every step's label stays inside its own cell ("geweigerd" ran into "alleen geopend").
    const spill = await page.$$eval("button[data-funnel]", (cells) => cells.filter((c) => {
      const r = document.createRange(); r.selectNodeContents(c);
      const box = c.getBoundingClientRect();
      return [...r.getClientRects()].some((t) => t.left < box.left - 0.5 || t.right > box.right + 0.5);
    }).map((c) => c.innerText));
    assert.deepEqual(spill, [], "a step's label runs outside its cell");
    assert.equal(calls("/admin/session").length, 1, "signed once");
    assert.equal(calls("/admin/session")[0].status, 200);
    // Every wallet's signals at once, by itself, with the app that did it (the owner,
    // 27 December). A tap shows only those wallets.
    const sig = page.locator("[data-signals]");
    await page.locator('[data-signals="1"]').waitFor({ timeout: 10000 });
    assert.match(await sig.innerText(), /1 van \d+ wallets gesignaleerd als bot\s+door Cleanify \(1\)/);
    const signsForSignals = signCount;
    await page.locator("[data-signals-pick]").click(); await wait(600);
    assert.equal(await page.locator("[data-wallet-row]").count(), 1, "only the signalled wallet");
    assert.match(await page.locator(`[data-wallet-row="${BLOCKED}"] [data-signalled]`).innerText(), /1× gesignaleerd\s+door Cleanify/);
    await page.locator(`[data-wallet-row="${BLOCKED}"]`).click(); await wait(300);
    assert.match(await page.locator(`[data-dropdown="${BLOCKED}"] [data-signal-list]`).innerText(), /Cleanify · \d+ \S+ · “same phone, many wallets” · explorer ↗/, "which app, when and why");
    await shot("13i-admin-signals");
    // Signal from the row itself (the owner, 27 December: it sat four taps deep behind a
    // signature): a ready-made reason, a warning that it can't be undone, one signature.
    // The chain's part is answered here; what goes to the server is what counts.
    const row = page.locator(`[data-dropdown="${BLOCKED}"]`);
    assert.deepEqual((await row.locator("[data-wallet-actions] button").allInnerTexts()).map((x) => x.trim()), ["Signaleren", "Blokkeren", "Foto's", "Details"], "what the admin can do, on top");
    let sent = null, warned = "", refuse = "this app already signalled this wallet";
    await page.route("**/admin/signal", (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      sent = route.request().postDataJSON();
      if (refuse) return route.fulfill({ status: 409, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: refuse }) });
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ ok: true, txid: "0x" + "78".repeat(32) }) });
    });
    await row.locator("[data-signal-open]").click(); await wait(300);
    assert.equal(await row.locator("[data-signal-send]").isDisabled(), true, "no reason, no signal");
    await row.locator("[data-signal-reason]").first().click();
    assert.equal(await row.locator("[data-signal-text]").inputValue(), "Same meter photo submitted from several wallets");
    await shot("13k-admin-signal-form");
    page.once("dialog", (d) => { warned = d.message(); d.dismiss(); });
    await row.locator("[data-signal-send]").click(); await wait(500);
    assert.match(warned, /alle VeBetter-apps[\s\S]*niet terugdraaien/, "says what it does before anything is signed");
    assert.equal(sent, null, "cancelled: nothing sent");
    // Refused by the server: in Dutch, and what was typed stays.
    page.once("dialog", (d) => d.accept());
    await row.locator("[data-signal-send]").click();
    await page.getByText(/deze app heeft deze wallet al gesignaleerd/).first().waitFor({ timeout: 10000 });
    assert.match(await row.locator("[data-signal-text]").inputValue(), /^Same meter photo/);
    refuse = null;
    await row.locator("[data-signal-send]:enabled").waitFor({ timeout: 10000 });
    page.once("dialog", (d) => d.accept());
    await row.locator("[data-signal-send]").click(); await wait(2000);
    assert.equal(sent?.targetWallet?.toLowerCase(), BLOCKED);
    assert.equal(sent?.reason, "Same meter photo submitted from several wallets");
    assert.equal("again" in sent, false, "a first signal never asks for a second one");
    assert.equal(signCount, signsForSignals + 2, "one signature per try");
    await page.unroute("**/admin/signal");
    // Blocking is next to it, stays in this app, and can be undone.
    page.once("dialog", (d) => d.accept());
    await row.locator("[data-ban]").click();
    await page.locator(`[data-wallet-row="${BLOCKED}"]`).getByText("GEBLOKKEERD").waitFor({ timeout: 10000 });
    await row.getByRole("button", { name: "Deblokkeren" }).click();
    await row.getByRole("button", { name: "Blokkeren", exact: true }).waitFor({ timeout: 10000 });
    assert.equal(await page.locator(`[data-wallet-row="${BLOCKED}"]`).getByText("GEBLOKKEERD").count(), 0, "unblocked again");
    const signsAfterActions = signCount;
    await page.locator(`[data-wallet-row="${BLOCKED}"]`).click(); await wait(300);
    await page.locator("[data-signals-reload]").click(); await wait(1200);
    await page.locator('[data-signals="1"]').waitFor({ timeout: 10000 });
    assert.equal(calls("/admin/signals").pop()?.status, 200);
    assert.equal(signCount, signsAfterActions, "no signature for it");
    await page.locator("[data-filter-chip]").click(); await wait(300);
    assert.equal(calls("/admin/wallets").pop()?.status, 200);
    // The steps, and each wallet's line.
    assert.match(await page.locator('[data-funnel="typed"]').innerText(), /1/, "one wallet typed its meter in only");
    // Drawn in the text's colour, every icon was black (the owner, 27 December).
    const inks = await page.$$eval("button[data-funnel] svg", (els) => [...new Set(els.map((e) => getComputedStyle(e).stroke))]);
    assert.ok(inks.length >= 4, `the panel's icons have their own colours, not one: ${inks}`);
    // Of those, who tried and was turned away, and who never sent a photo (audit, 20 December).
    assert.match(await page.locator('[data-funnel="typed-split"]').innerText(), /Geen eerste foto: 0 geprobeerd en geweigerd · 1 nooit verstuurd/);
    assert.ok(await page.locator('[data-stage="typed"]').count() >= 1, "its line says the first photo wasn't sent");
    assert.match(await page.locator('[data-stage="typed"]').first().innerText(), /eerste foto nog niet verstuurd/);
    assert.ok(await page.locator('[data-stage="paid"]').count() >= 1, "this wallet: paid (by the server's count)");
    // The layout (the owner, 2 December: "make the admin panel as clear as
    // possible"): one line for the system, then the overview, then the wallets;
    // access and setup folded away at the bottom.
    assert.equal(await page.locator("[data-health]").count(), 1, "one line for the system");
    assert.equal(await page.getByText(/Wie kan deze versie gebruiken/i).count(), 0, "settings folded away");
    await page.locator("[data-settings-toggle]").click(); await wait(400);
    assert.ok(await page.getByText(/Wie kan deze versie gebruiken/i).count() >= 1, "settings open on a tap");
    // The team share of each allocation (11 December): read from the chain (the
    // stand-in answers 0), with a check on what is typed before anything is signed.
    // Room under the last section, so Android's button bar can't cover it (the owner's
    // screenshot, 14 December: Setup & diagnostics sat under it).
    const padBottom = await page.getByRole("button", { name: /Installatie & diagnose/ }).evaluate((el) => {
      for (let e = el.parentElement; e; e = e.parentElement) if (getComputedStyle(e).overflowY === "auto") return parseFloat(getComputedStyle(e).paddingBottom);
      return 0;
    });
    assert.ok(padBottom >= 64, `room under the admin panel: ${padBottom}px`);
    await page.getByRole("button", { name: /Installatie & diagnose/ }).click();
    const team = page.locator("[data-team-share]");
    await team.waitFor({ timeout: 20000 });
    assert.match(await team.innerText(), /Teamaandeel: 0% van elke toewijzing \(100% naar de beloningspot\)/);
    assert.match(await team.innerText(), new RegExp(`Teamwallet: ${TEAM_WALLET}`, "i"));
    await team.locator("[data-team-pct]").fill("150");
    await team.getByRole("button", { name: "Teamaandeel % instellen" }).click(); await wait(400);
    assert.match(await text(), /Het teamaandeel is een heel getal van 0 tot en met 100/, "150% is refused before anything is signed");
    // The connected wallet is a moderator, not the app admin (the owner's screenshot,
    // 20 December: 20% was refused with only "execution reverted"). The panel says so
    // before anyone types, and the chain's refusal reads as that, not as a bare revert.
    assert.match(await team.locator("[data-team-not-admin]").innerText(), new RegExp(`Alleen de app-admin ${APP_ADMIN.addr} kan dit wijzigen`, "i"));
    await team.locator("[data-team-pct]").fill("20");
    page.once("dialog", (d) => d.accept());
    await team.getByRole("button", { name: "Teamaandeel % instellen" }).click(); await wait(1500);
    assert.match(await text(), new RegExp(`Teamaandeel op 20% zetten zou mislukken: wallet ${ADDR} is niet de app-admin`, "i"), "the refusal names the reason");
    await page.getByRole("button", { name: /Installatie & diagnose/ }).click(); await wait(300);
    await page.locator("[data-settings-toggle]").click(); await wait(300);
    // A step is a filter: only those wallets, with a chip to undo it.
    await page.locator('[data-funnel="typed"]').click(); await wait(300);
    assert.equal(await page.locator("[data-wallet-row]").count(), 1, "only the typed-in wallet");
    assert.equal(await page.locator(`[data-wallet-row="${TYPED}"]`).count(), 1);
    assert.match(await page.locator("[data-filter-chip]").innerText(), /Geen eerste foto/);
    await shot("13h-admin-filter");
    await page.locator("[data-filter-chip]").click(); await wait(300);
    // The total, and the wallet the access check turned away.
    const rows = await page.locator("[data-wallet-row]").count();
    assert.match(await page.locator('[data-funnel="total"]').innerText(), new RegExp(`${rows} wallets in totaal`), "the total is every wallet in the list");
    assert.match(await page.locator('[data-funnel="blocked"]').innerText(), /1/, "one wallet turned away");
    // The grant milestones: active wallets, retention, and the net saving (11 December).
    assert.match(await page.locator("[data-activity]").innerText(), /^\s*\d+ actief \(30 dagen\) · behouden 30 d: – · 90 d: – · netto bespaard -?[\d.]+ kWh over \d+ standen/, "active wallets and the net saving");
    assert.equal(await page.locator(`[data-wallet-row="${BLOCKED}"] [data-stage="blocked"]`).count(), 1);
    // A tap opens its dropdown, with the reason; another tap closes it.
    await page.locator(`[data-wallet-row="${BLOCKED}"]`).click(); await wait(300);
    const drop = page.locator(`[data-dropdown="${BLOCKED}"]`);
    assert.match(await drop.innerText(), /Waarom[\s\S]*deze versie vraagt een stem in de vorige stemronde van VeBetterDAO/, "the dropdown says why, in Dutch");
    await shot("13f-admin-dropdown");
    // Who funded it, in full (the owner, 19 December: the flag said "funded by
    // 0xff5b…1406" and the full address was nowhere), and the other wallets from it.
    assert.match(await drop.locator("[data-funder]").innerText(), new RegExp(`${FUNDER} · explorer ↗ · 1 andere wallet hier uit deze bron`));
    assert.match(await drop.locator("[data-funder] a").getAttribute("href"), new RegExp(`/accounts/${FUNDER}$`));
    await drop.locator("[data-same-funder]").click(); await wait(300);
    assert.equal(await page.locator("[data-wallet-row]").count(), 2, "both wallets from that source");
    assert.equal(await page.locator(`[data-wallet-row="${TYPED}"]`).count(), 1);
    await page.getByPlaceholder(/Zoek walletadres/).fill(""); await wait(300);
    await page.locator(`[data-wallet-row="${BLOCKED}"]`).click(); await wait(300);
    // A known sender (the owner, 19 December: the source was Coinbase): asks for a
    // name, signs once, and the line says so.
    const signsBeforeKnown = signCount;
    page.once("dialog", (d) => d.accept("Coinbase"));
    await drop.locator("[data-funder-mark]").click(); await wait(2500);
    assert.equal(calls("/admin/known-funder").pop()?.status, 200);
    assert.equal(signCount, signsBeforeKnown + 1, "one signature");
    assert.match(await page.locator(`[data-dropdown="${BLOCKED}"] [data-funder-known]`).innerText(), /Bekende afzender: Coinbase/);
    await page.locator(`[data-wallet-row="${BLOCKED}"]`).click(); await wait(300);
    assert.equal(await drop.count(), 0, "closed again");
    // The typed-in wallet's dropdown leads to its full screen.
    await page.locator(`[data-wallet-row="${TYPED}"]`).click(); await wait(300);
    assert.match(await page.locator(`[data-dropdown="${TYPED}"]`).innerText(), /E3000 \(op de telefoon\)/);
    // Photos in the dropdown (the owner, 3 December), with the session: no
    // signature. This server keeps no photo archive, and says so.
    const sessionsBefore = calls("/admin/session").length;
    await page.locator(`[data-dropdown="${TYPED}"] [data-wallet-photos]`).click(); await wait(1200);
    assert.equal(await page.locator(`[data-dropdown="${TYPED}"] [data-photos-off]`).count(), 1, "the archive is off here, and it says so");
    assert.equal(calls("/admin/session").length, sessionsBefore, "no new signature for photos");
    await page.locator(`[data-dropdown="${TYPED}"] [data-open-wallet]`).click(); await wait(1200);
    assert.match(await text(), /Walletdetails/, "the full wallet screen");
    // What the admin can do is folded, one open at a time (the owner, 26 December); with
    // the session, opening Rol or Meldingen loads it without a signature.
    const tool = (id) => page.locator(`[data-wallet-tool="${id}"]`);
    assert.equal(await page.locator('[data-wallet-tool][aria-expanded="true"]').count(), 0, "all folded at first");
    await tool("role").click(); await page.getByRole("radiogroup", { name: "Rol" }).waitFor({ timeout: 5000 });
    await tool("flags").click(); await page.getByText(/foto zonder EXIF-opnamedatum/).first().waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-wallet-tool][aria-expanded="true"]').count(), 1, "one open at a time");
    await tool("actions").click(); await page.getByRole("button", { name: "Wallet blokkeren" }).waitFor({ timeout: 5000 });
    assert.equal(calls("/admin/session").length, sessionsBefore, "no new signature for opening them");
    await shot("13j-admin-wallet");
    await page.getByRole("button", { name: "←" }).first().click(); await wait(600);
    // Every flag in one list on top (the owner, 2 December: "which three admin
    // flags?"); a tap on one opens that wallet's line, which carries the flag too.
    const summary = page.locator("[data-flags-summary]");
    assert.match(await summary.innerText(), /^\s*\d+ melding(en)? om te bekijken/, "the flags on top");
    assert.ok(await page.locator(`[data-wallet-row="${TYPED}"] [data-flag-badge]`).count() === 1, "a flag on the flagged wallet's line");
    await page.locator("[data-flags-toggle]").click(); await wait(300);
    await shot("13g-admin-flags");
    const item = page.locator(`[data-flag-item="${TYPED}"]`);
    assert.match(await item.innerText(), /foto zonder EXIF-opnamedatum/, "the flag in Dutch");
    await page.locator(`[data-wallet-row="${TYPED}"]`).click(); await wait(300); // close it first
    await item.click(); await wait(500);
    assert.match(await page.locator(`[data-dropdown="${TYPED}"]`).innerText(), /Meldingen \(1\)[\s\S]*foto zonder EXIF-opnamedatum/, "its dropdown lists the flag");
    // Dealt with (the owner, 3 December: "a way to clear flags"): one signature, and
    // it leaves the list and the wallet's line.
    const resolves = calls("/admin/flags/resolve").length, signsBefore = signCount;
    await page.locator(`[data-flag-item="${TYPED}"] [data-flag-done]`).click(); await wait(2000);
    assert.equal(calls("/admin/flags/resolve").length, resolves + 1, "one request");
    assert.equal(signCount, signsBefore, "no signature to tick a flag off (the admin session does)");
    assert.equal(calls("/admin/flags/resolve").pop()?.status, 200);
    assert.equal(await page.locator(`[data-flag-item="${TYPED}"]`).count(), 0, "gone from the list");
    assert.equal(await page.locator(`[data-wallet-row="${TYPED}"] [data-flag-badge]`).count(), 0, "and from its line");
    // Opened again after a reload: the list is there without a signature.
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    await openAdmin();
    await page.locator('[data-funnel="typed"]').waitFor({ timeout: 10000 });
    await page.locator("[data-wallets-toggle]").click(); await wait(300);
    assert.equal(calls("/admin/session").length, 1, "no new signature");
    assert.doesNotMatch(await page.locator('[data-admin="wallets"]').innerText(), /Eén keer tekenen/);
    // Reset a wallet (the owner, 6 December): from its screen, asks first, then one
    // signature; the server forgets the meter it typed in.
    await page.locator(`[data-wallet-row="${TYPED}"]`).click(); await wait(300);
    await page.locator(`[data-dropdown="${TYPED}"] [data-open-wallet]`).click(); await wait(1200);
    const resets = calls("/admin/reset-wallet").length, signsBeforeReset = signCount;
    let asked = "";
    page.once("dialog", (d) => { asked = d.message(); d.accept(); });
    await tool("actions").click(); await wait(300);
    await page.locator("[data-reset-wallet]").click(); await wait(2500);
    assert.match(asked, /opnieuw begint als nieuw[\s\S]*Uitbetalingen on-chain, meldingen, blokkades en passen blijven/, "asks first, and says what stays");
    assert.equal(calls("/admin/reset-wallet").length, resets + 1, "one request");
    assert.equal(calls("/admin/reset-wallet").pop()?.status, 200);
    assert.equal(signCount, signsBeforeReset + 1, "a reset is signed");
    const after = await (await fetch(`http://127.0.0.1:${API_PORT}/wallet/seen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: TYPED }) })).json();
    assert.ok(after.ok, "the wallet still opens the app");
    await page.getByRole("button", { name: "←" }).first().click(); await wait(600);
    // The meter number is required on every photo (the owner, 29 December); one meter
    // can be let through, signed, and taken back.
    const own = page.locator(`[data-wallet-row="${ADDR.toLowerCase()}"]`);
    if (!(await own.isVisible().catch(() => false))) { await page.locator("[data-wallets-toggle]").click(); await wait(300); }
    await own.click(); await wait(300);
    await page.locator(`[data-dropdown="${ADDR.toLowerCase()}"] [data-open-wallet]`).click(); await wait(1200);
    await tool("actions").click(); await wait(300);
    // The stand-in chain has no readings of this wallet: its meter comes from the server.
    await page.getByRole("button", { name: /Meters laden/ }).click(); await wait(1500);
    const letIn = page.locator("[data-number-ok]").first();
    await letIn.waitFor({ timeout: 10000 });
    assert.equal(await letIn.innerText(), "Foto's zonder meternummer toestaan");
    await letIn.scrollIntoViewIfNeeded(); await shot("14-number-ok");
    await letIn.click(); await wait(2500);
    assert.equal(calls("/admin/number-ok").pop()?.status, 200, calls("/admin/number-ok").pop()?.body);
    assert.equal(await letIn.innerText(), "Meternummer weer verplicht op de foto");
    await letIn.click(); await wait(2500);
    assert.equal(await letIn.innerText(), "Foto's zonder meternummer toestaan", "and back");
    await page.getByRole("button", { name: "←" }).first().click(); await wait(600);
    // Signing out ends the session on the server too.
    await page.getByRole("button", { name: /^Afmelden$/ }).click(); await wait(1200);
    assert.match(await page.locator('[data-admin="wallets"]').innerText(), /Eén keer tekenen/, "signed out: the button is back");
    assert.equal(await page.evaluate((k) => localStorage.getItem(k), `gul-admin-session:testnet:${ADDR.toLowerCase()}`), null, "the session is gone from the phone");
    await page.getByRole("button", { name: /^Sluiten$/ }).first().click(); await wait(600);
    // An admin wallet without a meter on this phone (the owner, 3 December: "I
    // must be able to log in with my admin wallet, but it makes me register a
    // meter"): the registration screen offers the admin panel instead.
    const a = ADDR.toLowerCase();
    const keys = ["greenlog_meters", "greenlog_baselines", `greenlog_meters_${a}`, `greenlog_baselines_${a}`];
    const saved = await page.evaluate((ks) => Object.fromEntries(ks.map((k) => [k, localStorage.getItem(k)])), keys);
    try {
      await page.evaluate((ks) => ks.forEach((k) => localStorage.removeItem(k)), keys);
      await page.reload({ waitUntil: "networkidle" }); await wait(2500);
      assert.equal(await page.locator("[data-register]").count(), 1, "no meter: the registration screen");
      const skip = page.locator("[data-admin-skip]");
      await skip.waitFor({ timeout: 10000 });
      assert.equal(await page.locator("[data-endorsement]").count(), 0);
      endorsed = { score: 97, needed: 100, eligible: true };
      await skip.click(); await wait(2000);
      // Too few endorsement points (28 December): said at the top, before the two weeks are up.
      await page.locator('[data-endorsement="low"]').waitFor({ timeout: 10000 });
      assert.match(await page.locator("[data-endorsement]").innerText(), /97 van 100 punten/);
      assert.equal(await page.locator("[data-health]").count(), 1, "straight into the admin panel");
      assert.equal(await page.locator("[data-register]").count(), 0, "registration closed");
      await page.getByRole("button", { name: /^Sluiten$/ }).first().click(); await wait(600);
    } finally {
      endorsed = null;
      await page.evaluate((kv) => { for (const [k, v] of Object.entries(kv)) if (v != null) localStorage.setItem(k, v); }, saved);
    }
  } finally {
    APP_ADMIN.addr = "";
    signalNode.close(); signalNode.closeAllConnections?.();
    await restart(SERVER_ENV);
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  }
});

await step("to the admin wallet and back: the meter of the first wallet stays", async () => {
  // The owner, 3 December: after logging in with the admin wallet (no meter, or a
  // meter "0") and going back to the submitting wallet, the app asked to register
  // that wallet's meter again (offering only "Restore my setup").
  const ADMINW = "0x" + "ad".repeat(20), a = ADDR.toLowerCase();
  const restart = async (env) => {
    const old = server; const exited = new Promise((r) => old.on("exit", r));
    old.kill("SIGTERM"); await exited;
    server = proc(process.execPath, ["index.js"], env, join(ROOT, "server"));
    await up(`http://127.0.0.1:${API_PORT}/health`);
  };
  const asWallet = async (w) => {
    await page.evaluate((w) => localStorage.setItem("dappkit@vechain/v2/account", w), w);
    await page.reload({ waitUntil: "networkidle" }); await wait(2500);
  };
  const registering = async () => (await page.locator("[data-register]").count()) > 0;
  const before = await page.evaluate(() => localStorage.getItem("greenlog_meters"));
  assert.match(String(before), /E1000/, "wallet A has its meter");
  try {
    await restart({ ...SERVER_ENV, ADMIN_WALLETS: ADMINW });
    for (const how of ["skip", "zero"]) {
      // To the admin wallet: it has no meter on this phone.
      await asWallet(ADMINW);
      assert.ok(await registering(), `${how}: the admin wallet is asked for a meter`);
      if (how === "skip") {
        await page.locator("[data-admin-skip]").waitFor({ timeout: 10000 });
        await page.locator("[data-admin-skip]").click(); await wait(1500);
        await page.getByRole("button", { name: /^Sluiten$/ }).first().click(); await wait(600);
      } else {
        const inputs = page.locator("input:visible");
        await inputs.nth(0).fill("0"); await inputs.nth(1).fill("0");
        await page.getByRole("button", { name: /complete setup|instellen afronden/i }).click(); await wait(1500);
      }
      // Back to wallet A: its meter is there, no registration.
      await asWallet(ADDR);
      await shot(`13i-back-from-admin-${how}`);
      assert.ok(!(await registering()), `${how}: back on wallet A, no registration screen`);
      assert.match(String(await page.evaluate(() => localStorage.getItem("greenlog_meters"))), /E1000/, `${how}: wallet A's meter`);
    }
    // Every save also keeps the meter under the wallet's own key, so it comes back
    // even when the live keys are empty while this wallet is the one on record (the
    // state the owner's phone was in: only "Restore my setup" helped).
    assert.match(String(await page.evaluate((a) => localStorage.getItem(`greenlog_meters_${a}`), a)), /E1000/, "wallet A's own copy");
    await page.evaluate(() => { localStorage.removeItem("greenlog_meters"); localStorage.removeItem("greenlog_baselines"); });
    await page.reload({ waitUntil: "networkidle" }); await wait(2500);
    assert.ok(!(await registering()), "live keys gone: wallet A's own copy is used, no registration");
    assert.match(String(await page.evaluate(() => localStorage.getItem("greenlog_meters"))), /E1000/, "and put back");
  } finally {
    await page.evaluate((w) => localStorage.setItem("dappkit@vechain/v2/account", w), ADDR);
    await restart(SERVER_ENV);
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
  }
});

await step("mainnet rule: VeBetterDAO's member check and the Passport", async () => {
  // A chain for the server, answering for the test wallet as `chain` says: its GM
  // NFT (#7, level `level`), the Passport (isPerson, isEntity, signaledCounter), and
  // last round's vote (XAllocationVoting.hasVoted, VoterRewards.hasTokenVoted).
  const chain = { gm: 0, person: false, voted: false, level: 2 };
  const GM_T = "0x38a59fa7fd7039884465a0ff285b8c4b6fe394ca", PASSPORT_T = "0x592c756df7a5d39de1735030e8b9c18b7417e6c4";
  const VOTING_T = "0x8800592c463f0b21ae08732559ee8e146db1d7b2", REWARDS_T = "0x851ef91801899a4e7e4a3174a9300b3e20c957e8";
  const BAL = selector("balanceOf", ["address"]), IS_PERSON = selector("isPerson", ["address"]);
  const ANSWER = {
    [`${PASSPORT_T}${selector("isEntity", ["address"])}`]: () => word(0),
    [`${PASSPORT_T}${selector("signaledCounter", ["address"])}`]: () => word(0),
    [`${VOTING_T}${selector("currentRoundId", [])}`]: () => word(50),
    [`${VOTING_T}${selector("roundSnapshot", ["uint256"])}`]: () => word(1000),
    [`${VOTING_T}${selector("hasVoted", ["uint256", "address"])}`]: () => word(chain.voted ? 1 : 0),
    [`${GM_T}${selector("getSelectedTokenId", ["address"])}`]: () => word(chain.gm ? 7 : 0),
    [`${GM_T}${selector("getSelectedTokenIdAtBlock", ["address", "uint48"])}`]: () => word(chain.gm ? 7 : 0),
    [`${REWARDS_T}${selector("hasTokenVoted", ["uint256", "uint256"])}`]: () => word(chain.voted ? 1 : 0),
    [`${GM_T}${selector("ownerOf", ["uint256"])}`]: () => ADDR.toLowerCase().slice(2).padStart(64, "0"),
    [`${GM_T}${selector("levelOf", ["uint256"])}`]: () => word(chain.level),
  };
  const node = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => {
      const to = (req.url.match(/^\/accounts\/(0x[0-9a-fA-F]{40})/) || [])[1]?.toLowerCase();
      const data = String((() => { try { return JSON.parse(body || "{}").data || ""; } catch { return ""; } })());
      let out = "0x";
      if (req.method === "POST" && to === GM_T && data.startsWith(BAL)) out = "0x" + word(chain.gm);
      if (req.method === "POST" && to === PASSPORT_T && data.startsWith(IS_PERSON)) out = "0x" + word(chain.person ? 1 : 0) + word(64) + abiString(chain.person ? "User is a Galaxy Member" : "").slice(64);
      const f = ANSWER[`${to}${data.slice(0, 10)}`];
      if (req.method === "POST" && f) out = "0x" + f();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.method === "POST" && to ? { data: out, events: [], transfers: [], gasUsed: 0, reverted: false, vmError: "" } : null));
    });
  });
  await new Promise((r) => node.listen(0, "127.0.0.1", r));
  let kept = null;
  try {
    // Restart the server with access "gm" (mainnet's default) and that chain.
    const old = server; const exited = new Promise((r) => old.on("exit", r));
    old.kill("SIGTERM"); await exited;
    const st = JSON.parse(readFileSync(STATE, "utf8")); st.settings = { ...(st.settings || {}), access: "gm" };
    writeFileSync(STATE, JSON.stringify(st));
    server = proc(process.execPath, ["index.js"], { ...SERVER_ENV, NODE_URL: `http://127.0.0.1:${node.address().port}` }, join(ROOT, "server"));
    await up(`http://127.0.0.1:${API_PORT}/health`);
    // A wallet without a remembered access answer, and a slow server: the app waits
    // ("checking"), it doesn't open first and lock later.
    await page.evaluate((k) => localStorage.removeItem(k), `gul_access_${ADDR.toLowerCase()}`);
    seenDelayMs = 2500;
    await page.reload({ waitUntil: "domcontentloaded" }); await wait(1200);
    assert.equal(await page.locator('[data-gate="checking"]').count(), 1, "checking access while the server answers");
    assert.equal(await page.locator("[data-week]").count(), 0, "the app isn't open meanwhile");
    await wait(3500);
    seenDelayMs = 0;
    // From here on as someone who connects for the first time, without a meter: whether
    // they can take part comes first, the meter only after a yes (the owner, 25 December).
    const onboard = page.locator(".onboard");
    kept = await page.evaluate((k) => {
      const all = Object.fromEntries(Object.entries({ ...localStorage }).filter(([n]) => /greenlog_(meters|baselines)/.test(n)));
      for (const n of [...Object.keys(all), k]) localStorage.removeItem(n);
      return all;
    }, `gul_access_${ADDR.toLowerCase()}`);
    assert.ok(Object.keys(kept).length >= 2, "this phone had a meter");
    // No answer from the server: nothing to type in yet, and a way to ask again.
    seenDown = true;
    await page.reload({ waitUntil: "domcontentloaded" });
    const unknown = page.locator('[data-gate="unknown"]');
    await unknown.waitFor({ timeout: 15000 });
    assert.equal(await onboard.count(), 0, "no meter asked for while the access is unknown");
    assert.match(await unknown.innerText(), /Geen antwoord van de server/);
    await shot("12-nl-access-unknown");
    seenDown = false;
    await unknown.getByRole("button", { name: "Opnieuw controleren" }).click();
    await page.locator('[data-gate="gm"]').waitFor({ timeout: 15000 }); await wait(500);
    // No GM NFT: the gate, in Dutch, says what's missing, and the app stays shut.
    assert.equal(await onboard.count(), 0, "no access: that comes first, not the meter");
    await shot("12-nl-gm-gate");
    const gate = page.locator('[data-gate="gm"]');
    assert.equal(await gate.count(), 1, "the GM gate shows");
    assert.match(await gate.innerText(), /Voor leden van VeBetterDAO/);
    assert.equal(await gate.locator('[data-check="nft"]').getAttribute("data-ok"), "no", "no GM NFT");
    assert.ok(await gate.locator('a[href="https://governance.vebetterdao.org"]').count() >= 1, "where to get one");
    // One next step on top, with one button (audit, 20 December): the NFT first.
    assert.equal(await gate.locator("[data-gate-next]").getAttribute("data-gate-next"), "has");
    assert.match(await gate.locator("[data-gate-next]").innerText(), /Je volgende stap[\s\S]*Haal een Galaxy Member \(GM\) NFT op VeBetterDAO\.[\s\S]*Open VeBetterDAO ↗/i);
    // How to get there, in fixed words, no AI and no mail: the team can't help with this.
    await gate.locator("[data-gate-why]").click();
    assert.match(await gate.locator('[data-why="has"]').innerText(), /Om mee te doen heb je een GM NFT nodig\. Daarmee laat je zien dat je bij VeBetterDAO hoort\.\s+1\. Open VeBetterDAO met deze wallet\./);
    await shot("12a-nl-gm-gate-why");
    // The server says no to a payout too, not only the app.
    const r = await fetch(`http://127.0.0.1:${API_PORT}/wallet/seen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: ADDR }) });
    assert.equal((await r.json()).hasPass, false, "the server refuses this wallet");
    // The wallet gets a GM NFT and its Passport counts it, but it didn't vote last
    // round: still shut, and the gate says that is what's missing. (The server
    // remembers a "no" for 30 s.)
    chain.gm = 1; chain.person = true;
    await wait(31000);
    await gate.getByRole("button", { name: "Opnieuw controleren" }).click(); await wait(2500);
    assert.equal(await page.locator('[data-gate="gm"]').count(), 1, "still shut without last round's vote");
    for (const [id, want] of [["nft", "yes"], ["main", "yes"], ["clean", "yes"], ["voted", "no"], ["level", "no"], ["passport", "yes"]]) {
      assert.equal(await gate.locator(`[data-check="${id}"]`).getAttribute("data-ok"), want, `check ${id}`);
    }
    assert.match(await gate.innerText(), /Gestemd in de vorige ronde van VeBetterDAO/);
    // The next step is now the vote, and when it counts.
    assert.equal(await gate.locator("[data-gate-next]").getAttribute("data-gate-next"), "voted");
    assert.match(await gate.locator("[data-gate-next]").innerText(), /Stem in deze ronde van VeBetterDAO — vanaf de volgende ronde doe je mee\./);
    // The explanation stays open and follows the step.
    assert.match(await gate.locator('[data-why="voted"]').innerText(), /Om te stemmen heb je VOT3 nodig/);
    await shot("12b-nl-gm-gate-novote");
    // It voted with that GM NFT (level 2): "Check again" opens the app.
    chain.voted = true;
    await wait(31000);
    await gate.getByRole("button", { name: "Opnieuw controleren" }).click(); await wait(2500);
    assert.equal(await page.locator('[data-gate="gm"]').count(), 0, "the gate is gone");
    // Home's own content, not the bottom bar (which also shows next to the gate).
    await shot("13-nl-gm-open");
    // Now the meter, and it says why it is asked now.
    assert.equal(await onboard.count(), 1, "with access, the meter is next");
    await page.locator('[data-register="known"]').waitFor({ timeout: 10000 });
    assert.match(await onboard.locator("[data-has-access]").innerText(), /Deze wallet heeft toegang en we kennen je meter al\./);
    await shot("13a-nl-gm-known-meter");
    // A wallet the server knows no meter of: the fields at once, no "welcome back".
    noMeterKnown = true;
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    assert.equal(await onboard.getAttribute("data-register"), "form", "an unknown wallet gets the fields");
    assert.match(await onboard.locator("[data-has-access]").innerText(), /Deze wallet heeft toegang\. Voeg nu je meter toe\./);
    assert.equal(await onboard.locator("[data-restore]").count(), 0, "nothing to restore");
    assert.equal(await onboard.locator("input").count(), 2, "the meter number and today's reading");
    // The phone's own meter back: straight into the app.
    await page.evaluate((all) => { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); }, kept);
    await page.reload({ waitUntil: "networkidle" }); await wait(1500);
    assert.equal(await onboard.count(), 0, "a registered meter isn't asked for again");
    assert.equal(await page.locator("[data-week]").count(), 1, "the app is open: Home shows this week and the total");
  } finally { node.close(); seenDown = false; seenDelayMs = 0; noMeterKnown = false; }
});

await step("go-live: the same phone on the mainnet app, everything carried over", async () => {
  if (!existsSync(DIST_MAINNET)) throw new Error(`no mainnet build at ${DIST_MAINNET} (see e2e.yml)`);
  // What testnet holds now, served by an Upstash stand-in as the testnet's database.
  const old = server; const exited = new Promise((r) => old.on("exit", r));
  old.kill("SIGTERM"); await exited;
  const testnet = JSON.parse(readFileSync(STATE, "utf8"));
  const kv = new Map([["greenutilitylog:state", JSON.stringify(testnet)]]);
  const upstash = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const a = JSON.parse(b || "[]");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: a[0] === "MGET" ? a.slice(1).map((k) => kv.get(k) ?? null) : null }));
    });
  }).listen(UPSTASH_PORT, "127.0.0.1");
  try {
    // "Mainnet": its own, empty state, open to everyone (the GM rule has its own step),
    // carrying the testnet over at its first start.
    const MAIN_STATE = join(mkdtempSync(join(tmpdir(), "gul-e2e-main-")), "state.json");
    writeFileSync(MAIN_STATE, JSON.stringify({ settings: { access: "everyone" } }));
    mainServer = proc(process.execPath, ["index.js"], { ...SERVER_ENV, PORT: String(MAIN_API_PORT), STATE_FILE: MAIN_STATE, MOJELEKTRO: "off",
      CARRY_OVER_KEY: "greenutilitylog:state", CARRY_OVER_URL: `http://127.0.0.1:${UPSTASH_PORT}`, CARRY_OVER_TOKEN: "e2e" }, join(ROOT, "server"));
    await up(`http://127.0.0.1:${MAIN_API_PORT}/health`);
    for (let i = 0; i < 40 && !JSON.parse(readFileSync(MAIN_STATE, "utf8")).settings?.carriedOver; i++) await wait(250);
    const carried = JSON.parse(readFileSync(MAIN_STATE, "utf8"));
    assert.ok(carried.settings?.carriedOver?.meters >= 1, `carried over: ${JSON.stringify(carried.settings?.carriedOver)}`);
    // The mainnet build replaces the testnet one at the same address.
    const was = preview; const gone = new Promise((r) => was.on("exit", r));
    was.kill("SIGTERM"); await gone;
    preview = proc(process.execPath, [VITE, "preview", "--outDir", DIST_MAINNET, "--host", "127.0.0.1", "--port", String(APP_PORT), "--strictPort"], {}, ROOT);
    await up(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`);
    const before = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("mainnet:")));
    assert.deepEqual(before, [], "nothing of mainnet's on the phone yet");
    await page.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "networkidle" }); await wait(3000);
    await shot("14-mainnet-home");
    const keys = await page.evaluate(() => Object.keys(localStorage));
    const tk = `gul_mtoken_${ADDR.toLowerCase()}`;
    for (const k of ["greenlog_meters", "greenlog_baselines", "gul_device_id", "gul_lang", tk]) assert.ok(keys.includes(`mainnet:${k}`), `carried on the phone: ${k}`);
    // The mainnet app keeps its own history list; none of testnet's rows are in it.
    // Raw reads (getItem is mapped to the mainnet copy in this build).
    const subs = await page.evaluate((a) => [localStorage[`greenlog_subs_${a}`], localStorage[`mainnet:greenlog_subs_${a}`]], ADDR.toLowerCase());
    const testnetRows = JSON.parse(subs[0] || "[]"), mainRows = JSON.parse(subs[1] || "[]");
    assert.ok(testnetRows.length > 0, "testnet had history");
    assert.equal(mainRows.filter((m) => testnetRows.some((t) => JSON.stringify(t) === JSON.stringify(m))).length, 0, "testnet history stays behind");
    assert.ok(keys.includes(tk), "testnet keeps its own copy");
    const t = await text();
    // No intro, no registration, still in Dutch: the app opens on Home.
    assert.equal(await page.locator("[data-register]").count(), 0, "no new registration");
    assert.equal(await page.locator("[data-week]").count(), 1, "Home is open");
    assert.equal(await page.evaluate(() => document.documentElement.lang), "nl", "the language came along");
    // Nothing in the live app says testnet (the owner, 1 January), on any tab.
    assert.doesNotMatch(t, /testnet/i, "the mainnet build");
    for (const [i, tab] of [[1, "Meter"], [2, "Profile"], [3, "Settings"]]) {
      await page.locator(".bnav button").nth(i).click(); await wait(600);
      assert.doesNotMatch(await text(), /testnet/i, `${tab} on mainnet`);
    }
    assert.match(await text(), /VeChain Mainnet/, "Settings names the network");
    await shot("14b-mainnet-settings");
    // The reader: the token installed on testnet sends to mainnet as it is, and the app
    // shows that reading (it holds the same token).
    const { token } = JSON.parse(lastCall("/meter/pair").body);
    const r = await fetch(`http://127.0.0.1:${MAIN_API_PORT}/meter-ingest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, reading: 1011.25 }) });
    assert.equal(r.status, 200, await r.text());
    await page.locator(".bnav button").nth(1).click(); await wait(800);
    await page.locator('[data-method="auto"]').click(); await wait(17000);
    await shot("15-mainnet-reader");
    assert.match(await text(), /1011[.,]25/, "the reader's new reading shows in the mainnet app");
    // The server has the AI key but not HELPDESK=on, like the live one: Help is the
    // FAQ alone, so nobody can ask a question that costs the owner money.
    await page.reload({ waitUntil: "networkidle" }); await wait(2000);
    await page.getByRole("button", { name: /^(Help|Hulp)/ }).first().click(); await wait(1000);
    assert.match(await text(), /Hulp & veelgestelde vragen/);
    // Every answer opened in turn: none of them is the testnet one.
    const faqs = page.locator('[role="dialog"] button[aria-expanded]');
    for (let i = 0, n = await faqs.count(); i < n; i++) {
      if ((await faqs.nth(i).getAttribute("aria-expanded")) === "false") { await faqs.nth(i).click(); await wait(60); }
      assert.doesNotMatch(await text(), /testnet/i, `Help on mainnet, question ${i + 1}`);
    }
    assert.equal(await page.locator("[data-ask], [data-explain], [data-gate-ask]").count(), 0, "no question box");
    await shot("16-mainnet-help");
    // A computer shows what a phone shows (the owner, 26 December): Help is as wide as
    // the app, not from one edge to the other, and the header keeps the app's name whole.
    const phone = page.viewportSize();
    await page.setViewportSize({ width: 1280, height: 800 }); await wait(500);
    const card = await page.locator('[role="dialog"] button[aria-expanded]').first().boundingBox();
    assert.ok(card.width <= 420 && card.x > 400, `Help on a computer is a column in the middle: ${JSON.stringify(card)}`);
    await shot("16-mainnet-help-computer");
    await page.keyboard.press("Escape"); await wait(500);
    const [name, first] = [await page.locator(".logo-name").boundingBox(), await page.locator(".hdr-actions > *:visible").first().boundingBox()];
    assert.ok(name.x + name.width <= first.x, "nothing over the app's name");
    await page.setViewportSize(phone);
  } finally { upstash.close(); }
});

await step("a connected phone whose wallet kit can't be fetched still opens the app", async () => {
  // The kit is its own file (wallet.jsx). A connected phone waits for it before the
  // first screen; when it can't be had, the app opens anyway instead of staying blank.
  const c4 = await browser.newContext({ ...devices["iPhone 13"], locale: "en-GB" });
  await c4.route((url) => !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url.href), (r) => r.abort());
  await c4.route(/\/walletKit-[^/]+\.js$/, (r) => r.fulfill({ status: 404, body: "gone" }));
  await c4.addInitScript((addr) => { try { localStorage.setItem("dappkit@vechain/v2/source", "veworld"); localStorage.setItem("dappkit@vechain/v2/account", addr); localStorage.setItem("mainnet:greenlog_seen_intro", "true"); } catch {} }, ADDR);
  const p = await c4.newPage();
  try {
    await p.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "domcontentloaded" });
    await p.locator(".wallet-pill").waitFor({ timeout: 15000 });
    assert.doesNotMatch(await p.locator("#root").innerText(), /could not start|Something went wrong/i);
  } finally { await c4.close(); }
});

await step("mainnet intro: three calm slides, what it takes comes before connecting", async () => {
  const c3 = await browser.newContext({ ...devices["iPhone 13"], locale: "en-GB" });
  await c3.route((url) => !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url.href), (r) => r.abort());
  const p = await c3.newPage();
  try {
    await p.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "domcontentloaded" }); await wait(2000);
    assert.deepEqual(await p.locator("[data-slide]").evaluateAll((l) => l.map((e) => e.dataset.slide)), ["about", "members", "how"], "what it takes comes before the steps");
    await p.screenshot({ path: join(OUT, "17a-intro-1.png") });
    assert.match(await p.locator('[data-slide="about"]').innerText(), /Live on VeChain/i);
    await p.getByRole("button", { name: "Continue" }).click(); await wait(800);
    await p.screenshot({ path: join(OUT, "17b-intro-2.png") });
    assert.equal(await p.locator('[data-slide="members"]').getAttribute("aria-hidden"), null, "the second slide is what it takes");
    const m = await p.locator('[data-slide="members"]').innerText();
    for (const want of [/What you need/, /GM NFT, level 2 or higher/, /Voted in the last round/, /Passport counts you as a person/]) assert.match(m, want);
    assert.equal(await p.locator('[data-slide="members"] a[href="https://governance.vebetterdao.org"]').count(), 1, "where to sort it out");
    await p.getByRole("button", { name: "Continue" }).click(); await wait(800);
    await p.screenshot({ path: join(OUT, "17c-intro-3.png") });
    assert.match(await p.locator('[data-slide="how"]').innerText(), /Three steps[\s\S]*Connect your wallet[\s\S]*You'll see right away whether you can take part\./);
    assert.equal(await p.locator('[data-slide="how"]').getAttribute("aria-hidden"), null, "the last slide is the steps");
    assert.equal(await p.getByRole("button", { name: "Skip" }).count(), 0, "no Skip on the last slide");
    // No wallet yet: the last button connects right away and says which one to pick.
    assert.equal(await p.getByRole("button", { name: "Get started" }).count(), 0, "no detour to a second button");
    assert.match(await p.locator("[data-pick]").innerText(), /In the next step pick VeWorld/);
    await p.getByRole("button", { name: "Connect Wallet" }).click();
    await p.getByText("Wallet Connect", { exact: true }).waitFor({ timeout: 15000 });
    await p.screenshot({ path: join(OUT, "17d-intro-connect.png") });
    // Behind the dialog, for someone who closes it: the wallet screen, not the intro.
    assert.equal(await p.locator("[data-slide]").count(), 0, "the intro is done");
    assert.equal(await p.locator("[data-gate-need]").count(), 1);
  } finally { await c3.close(); }
});

await step("mainnet, no wallet yet: what it takes before connecting, and the impact page", async () => {
  // A phone that never opened the app: its own browser, nothing on it. Only the app's
  // own files load; VeChain can't be reached, so the impact page says so.
  const c2 = await browser.newContext({ ...devices["iPhone 13"], locale: "en-GB" });
  await c2.route((url) => !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url.href), (r) => r.abort());
  await c2.addInitScript(() => { try { localStorage.setItem("mainnet:greenlog_seen_intro", "true"); } catch {} });
  const p = await c2.newPage();
  // The wallet kit is most of the download: a phone with no wallet yet gets the
  // first screen without it, and the kit follows (wallet.jsx).
  let kitAt = 0;
  p.on("request", (r) => { if (!kitAt && /\/walletKit-[^/]+\.js$/.test(r.url())) kitAt = Date.now(); });
  try {
    await p.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "domcontentloaded" });
    await p.locator("[data-gate-need]").waitFor({ timeout: 15000 });
    const shownAt = Date.now();
    assert.ok(!kitAt || kitAt > shownAt, "the first screen is there before the wallet kit is fetched");
    await wait(2500);
    const need = p.locator("[data-gate-need]");
    assert.equal(await need.count(), 1, "the requirements show before connecting");
    const t = await need.innerText();
    for (const want of [/To earn B3TR you need/, /GM NFT, level 2 or higher/, /Voted in the last round/, /Passport counts you as a person/]) assert.match(t, want);
    assert.equal(await need.locator('a[href="https://governance.vebetterdao.org"]').count(), 1, "where to get them");
    await p.screenshot({ path: join(OUT, "16-mainnet-gate.png") });
    // The button to connect is in view on the smallest phone and on a computer, without scrolling.
    const size = p.viewportSize();
    for (const v of [{ width: 320, height: 568 }, { width: 1280, height: 800 }]) {
      await p.setViewportSize(v); await wait(300);
      const b = await p.locator("[data-wallet-gate] .intro-btn").boundingBox();
      assert.ok(b.y >= 0 && b.y + b.height <= v.height && b.width <= 440, `${v.width}x${v.height}: ${JSON.stringify(b)}`);
    }
    await p.setViewportSize(size);
    await p.locator("[data-gate-impact]").click(); await wait(1500);
    assert.equal(await p.locator("[data-impact-page]").count(), 1, "the impact page opens without a wallet");
    assert.match(await p.locator("[data-impact-page]").innerText(), /VeChain can't be read right now/, "no node: says so");
    await p.getByRole("button", { name: "Open the app" }).click(); await wait(300);
    assert.equal(await p.locator("[data-impact-page]").count(), 0);
    // Invited, in the phone's own browser: the link to paste into VeWorld keeps the
    // inviter's code (it had left the address bar, so the invitation got lost here).
    await p.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/?ref=0123456789`, { waitUntil: "domcontentloaded" }); await wait(1500);
    await p.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (x) => { window.__copied = x; } } }));
    await p.getByRole("button", { name: "Copy link" }).click(); await wait(200);
    assert.match(String(await p.evaluate(() => window.__copied)), /\/GreenUtilityLog\/\?ref=0123456789$/);
    // A shared link (?impact) opens the page straight away.
    await p.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/?impact`, { waitUntil: "domcontentloaded" }); await wait(1500);
    assert.equal(await p.locator("[data-impact-page]").count(), 1, "?impact opens it");
    // Connect at once on a fresh page, before the kit came in: the dialog opens once it has.
    kitAt = 0;
    await p.goto(`http://127.0.0.1:${APP_PORT}/GreenUtilityLog/`, { waitUntil: "domcontentloaded" });
    await p.locator("[data-wallet-gate]").getByRole("button", { name: "Connect Wallet" }).click();
    await p.getByText("Wallet Connect", { exact: true }).waitFor({ timeout: 15000 });
    assert.ok(kitAt > 0, "the kit was fetched for it");
    await p.screenshot({ path: join(OUT, "16b-connect-dialog.png") });
  } finally { await c2.close(); }
});

// ── result ───────────────────────────────────────────────────────────────────
writeFileSync(join(OUT, "api.json"), JSON.stringify(api, null, 1));
writeFileSync(join(OUT, "server.log"), server.out());
if (mainServer) writeFileSync(join(OUT, "server-mainnet.log"), mainServer.out());
for (const p of problems) log("PROBLEM", p);
const ok = failed === 0 && problems.length === 0;
console.log(ok ? "\nAll steps passed, no page errors, no CSP violations." : `\n${failed} step(s) failed, ${problems.length} problem(s). Screenshots and logs: e2e-out/`);
await finish(ok ? 0 : 1);
