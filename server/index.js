// ── Green Utility Log — reward-distributor API ───────────────────────────────
// POST /reward  : verify a submission and issue the B3TR reward on-chain.
// GET  /health  : service + distributor status.

import "dotenv/config";
import { randomBytes, createHash } from "node:crypto";
import express from "express";
import cors from "cors";
import { COOLDOWN_MS, nextReadingAt, nextDayStartAfter, ONE_READING_PER_DAY, DAY_TZ, AUTO_PHOTO_EVERY_MS } from "./config.js";
import { PORT, ALLOWED_ORIGINS, NETWORK, NODE_URL, APP_ID, OCR_ENABLED, isBanned, REQUIRE_PASS, PASSPORT_GRANTS_ACCESS, ACCESS_MODES, defaultAccess, UNITS, pickUtility, isEnabledUtility, MAX_PAYOUT_PER_SUBMISSION, ENABLED_UTILITIES, REWARD_BASE, USAGE_BOUNDS, OWN_MIN_DAYS, FRUGAL_PER_DAY, FRUGAL_B3TR_PER_DAY } from "./config.js";
import { validateSubmission, validMeterNo } from "./verify.js";
import { verifyPhoto, checkReadingOnPhoto, readingCheckMode, meterNoOnPhoto, meterNoCheckMode, oneOfTwoCode, photoPrint, printDistance } from "./media.js";
import { store } from "./store.js";
import { putPhoto, deletePhoto, photoStoreEnabled } from "./photostore.js";
import { distributeReward, savingOf, distributorAddress, chainDiagnostics, DRY_RUN, hasDistributorKey, payoutPending, pendingPayoutCount, recheckPendingPayouts, txStatus } from "./reward.js";
import { passportVouches } from "./passport.js";
import { holdsGalaxyMember, memberCheck, kycSignalReset } from "./galaxy.js";
import { budgetState, scaledAmount, recordPayout, autoClaimAllocation, autoMoveToRewardsPool } from "./budget.js";
import { ocrImage, ocrEnabled, ocrProviders } from "./ocr.js";
import { endorsement } from "./endorsement.js";
import { verifyWalletCertificate, REQUIRE_CERT, CERT_MAX_AGE_MS, certDomainsSeen } from "./auth.js";
import { checkPhotoAuthenticity, aiPhotoCheckEnabled } from "./authenticity.js";
import { verifyCaptcha, captchaEnabled } from "./captcha.js";
import { deviceKeys, DEVICE_MAX_WALLETS, DEVICE_FP_FLAG, REQUIRE_DEVICE } from "./device.js";
import { powerfoxEnabled, openCredentials, fetchPowerfoxReading } from "./powerfox.js";
import { fetchTibberReading } from "./tibber.js";
import { fetchMojElektroReading } from "./mojelektro.js";
import { rateKeyFor } from "./ratekey.js";
import { pickLang, translateMessage } from "./messages.js";
import { inspectWallet, judgeWallet } from "./walletcheck.js";
import { startCarryOver, carryOverWanted, carryOverDone, carryOverProblem } from "./carryover.js";
import { clientOf } from "./helper-version.js";
import { checkRegisters } from "./registers.js";
import { accountRoutes } from "./routes/account.js";
import { adminRoutes } from "./routes/admin.js";
import { helpRoutes, helpdeskState } from "./routes/help.js";
import { CLOUD_SOURCES, linkRoutes, mojElektroEnabled } from "./routes/links.js";

const app = express();
// No "X-Powered-By: Express" on every answer.
app.disable("x-powered-by");

// Express 4 doesn't catch a rejected promise from an async handler: it became an
// unhandled rejection, and Node exits on those — one malformed request could take
// the whole server down (an audit did exactly that). Every handler registered
// below goes through this, so an error becomes a 500 for that one request.
for (const method of ["get", "post", "put", "delete"]) {
  const orig = app[method].bind(app);
  app[method] = (path, ...handlers) => orig(path, ...handlers.map((h) =>
    typeof h === "function" && h.length < 4
      ? (req, res, next) => { try { const r = h(req, res, next); if (r && typeof r.catch === "function") r.catch(next); } catch (e) { next(e); } }
      : h));
}
// And a backstop for anything outside a request (timers, background claims):
// log it, don't die.
process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e?.stack || e?.message || e));
// Trust exactly the platform's proxy hop(s) so req.ip is the REAL client IP and not
// a client-injected X-Forwarded-For (which would let anyone forge the throttle key).
// Render/most PaaS = 1 hop; override with TRUST_PROXY_HOPS if you add a CDN in front.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 1));

// Set on SIGTERM (see shutdown below): from then on nothing that pays starts.
let shuttingDown = false;
// Answers in the app's language (X-GUL-Lang, sent by the app): every `error` and
// `reason` in a JSON answer goes through messages.js. The English text travels along
// as errorEn/reasonEn, for code that acts on what a message says. Readers and other
// callers send no header and get English, as before.
app.use((req, res, next) => {
  const lang = pickLang(req.get("x-gul-lang"));
  if (!lang) return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const out = { ...body };
      for (const k of ["error", "reason"]) {
        if (typeof out[k] !== "string") continue;
        const tr = translateMessage(out[k], lang);
        if (tr !== out[k]) { out[`${k}En`] = out[k]; out[k] = tr; }
      }
      return json(out);
    }
    return json(body);
  };
  next();
});

// Lock the API to the configured frontend origin(s). "*" stays fully open.
app.use(cors({
  origin: ALLOWED_ORIGINS.includes("*") ? "*" : ALLOWED_ORIGINS,
}));
// After CORS, not before: a browser can't read an answer without its CORS header,
// so a refusal sent ahead of it reached the app as a bare "Failed to fetch".
app.use((req, res, next) => (shuttingDown && req.method === "POST"
  ? res.status(503).json({ error: "the server is restarting — try again in a minute" })
  : next()));

// Coarse in-memory IP throttle — runs BEFORE body parsing so an oversized payload
// from a flooding client is rejected before it's buffered. Keyed on the trusted
// req.ip. (Replace with a Redis-backed limiter before horizontal scaling.)
const hits = new Map();
// Who is calling. Render runs behind Cloudflare, so with one trusted hop req.ip can
// be a Cloudflare edge address that many users share — one shared 30/min bucket.
// Cloudflare sets CF-Connecting-IP to the real client and overwrites any value a
// client sends, so that header is used when it holds an address. Elsewhere set
// CLIENT_IP_HEADER to your proxy's header, or to "none" to use req.ip only.
const CLIENT_IP_HEADER = String(process.env.CLIENT_IP_HEADER || "cf-connecting-ip").toLowerCase();
// Said at boot: outside Render + Cloudflare a client can set this header itself and
// every per-address limit is then its own choice.
console.log(`[boot] client address from ${CLIENT_IP_HEADER === "none" ? `the connection (trust proxy ${Number(process.env.TRUST_PROXY_HOPS || 1)} hop)` : `the ${CLIENT_IP_HEADER} header — only safe behind a proxy that overwrites it (Cloudflare on Render); otherwise set CLIENT_IP_HEADER=none`}`);
// Reading is cheap and the app polls (a reader's card every 15 s): GETs have their own,
// larger bucket, so a few phones behind one mobile address (carrier NAT) don't use up
// each other's sends. Everything else (sends, payouts, sign-ins) stays at 30.
const READ_PER_MIN = Math.max(30, Number(process.env.READ_RATE_PER_MIN) || 120);
const looksLikeIp = (v) => /^[0-9a-f:.]{3,45}$/i.test(v) && (v.includes(".") || v.includes(":"));
app.use((req, res, next) => {
  const fromHeader = CLIENT_IP_HEADER !== "none" ? String(req.get(CLIENT_IP_HEADER) || "").trim() : "";
  const ip = (looksLikeIp(fromHeader) && fromHeader) || req.ip || req.socket.remoteAddress || "unknown";
  req.clientIp = ip;
  req.rateKey = rateKeyFor(ip);
  const now = Date.now();
  const read = req.method === "GET" || req.method === "HEAD";
  const bucket = read ? `${req.rateKey}|read` : req.rateKey;
  const win = hits.get(bucket)?.filter((t) => now - t < 60_000) || [];
  if (win.length >= (read ? READ_PER_MIN : 30)) return res.status(429).json({ error: "too many requests" });
  win.push(now);
  hits.set(bucket, win);
  // Bounded between sweeps too: a flood of made-up addresses grew it for 5 minutes.
  if (hits.size > 50000) for (const [k, w] of hits) { if (!w.some((t) => now - t < 60_000)) hits.delete(k); }
  if (hits.size > 50000) hits.clear();
  next();
});
// Bound the throttle map so rotating IPs can't grow it without limit (memory DoS):
// every 5 min drop entries with no hits in the last minute.
setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [ip, win] of hits) { const live = win.filter((t) => t > cutoff); if (live.length) hits.set(ip, live); else hits.delete(ip); }
}, 5 * 60_000).unref?.();

// Body parsing: a small default for every route, with the 20 MB photo allowance
// applied ONLY to the image-carrying endpoints (PHOTO_ROUTES). This keeps every
// admin/meter/health route from buffering multi-MB bodies.
// 8 MB, not 20: the app sends a compressed photo of a few hundred kB to ~2 MB, and
// every body is held in memory whole before any check — on a 512 MB instance a
// few dozen 20 MB uploads at once were enough to kill it, payouts in flight too.
const photoJson = express.json({ limit: "8mb" });
// And only a handful of them at once: each is buffered whole before any check.
// Two uploads per caller at a time, each with 30 s to arrive in full; the six
// processing slots are taken only once a body HAS arrived. Six slow uploads (a
// byte every ten seconds, no wallet needed) used to hold every slot for minutes
// and turn all photo submissions away.
let photoBodies = 0;
const PHOTO_BODIES_MAX = Number(process.env.PHOTO_BODIES_MAX || 6);
const PHOTO_BODIES_PER_IP = 2;
const PHOTO_UPLOAD_MS = Number(process.env.PHOTO_UPLOAD_MS || 30000);
const photoBodiesByIp = new Map();
const PHOTO_ROUTES = ["/reward", "/ocr", "/meter/fix-basis"];
for (const path of PHOTO_ROUTES) {
  app.use(path, (req, res, next) => {
    if (req.method !== "POST") return next();
    const ip = req.rateKey || "unknown";
    const mine = photoBodiesByIp.get(ip) || 0;
    if (mine >= PHOTO_BODIES_PER_IP) return res.status(429).json({ error: "another photo from you is still being processed — wait for it to finish" });
    photoBodiesByIp.set(ip, mine + 1);
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      const n = (photoBodiesByIp.get(ip) || 1) - 1;
      if (n > 0) photoBodiesByIp.set(ip, n); else photoBodiesByIp.delete(ip);
    };
    // A body still arriving after the deadline is dropped, and its place with it.
    const deadline = setTimeout(() => {
      if (req.complete) return;
      if (!res.headersSent) res.status(408).json({ error: "the photo took too long to arrive — try again on a better connection" });
      req.destroy();
      release();
    }, PHOTO_UPLOAD_MS);
    deadline.unref?.();
    res.on("finish", release);
    res.on("close", release);
    next();
  });
  app.use(path, photoJson);
  // Processing (the photo checks) is what the six slots are for.
  app.use(path, (req, res, next) => {
    if (req.method !== "POST") return next();
    if (photoBodies >= PHOTO_BODIES_MAX) return res.status(503).json({ error: "the server is busy — try again in a minute" });
    photoBodies++;
    let done = false;
    const release = () => { if (!done) { done = true; photoBodies--; } };
    res.on("finish", release);
    res.on("close", release);
    next();
  });
}
// (/meter/fix-basis carries a photo too: reconciling a meter's tariff registers
// demands the same proof a payout does, so it takes the photo body size.)
app.use(express.json({ limit: "64kb" }));
// Express 5 leaves req.body undefined when a request carries no JSON body (v4 gave
// {}). Every handler reads fields off it, so a body-less POST would throw and
// answer 500 instead of the 400 it is due.
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
// A meter number is a short label. Unchecked, one of tens of kilobytes was stored
// under several keys, written into the on-chain metadata (gas paid by the
// distributor) and scanned on every request. Checked once here for every route.
app.use((req, res, next) => {
  const m = req.body?.meterNo;
  if (m != null && m !== "" && !validMeterNo(m)) return res.status(400).json({ error: "invalid meter number — use the number on the meter, at most 40 characters" });
  next();
});

// Nothing may change state until the durable state has actually been read.
//
// When the load fails the store holds nothing and silently drops every write, so a
// request still "succeeds": /meter/pair hands out a token that is never stored and
// is therefore unknown forever; an admin bans a wallet, sees it work, and the ban
// evaporates on the next restart. Twenty-one endpoints were missing this check, and
// the two that had it had it because someone remembered. A gate per endpoint is a
// gate that gets forgotten, so this one covers every write there is and every write
// there will be.
//
// GETs are left alone: they only read, and /health in particular has to stay
// reachable — storeReady in its response is how anyone finds out this is happening.
app.use((req, res, next) => {
  if (req.method !== "POST" || store.loaded()) return next();
  res.status(503).json({ error: "service is warming up — please try again in a moment" });
});

// When this process came up — with the commit above, that is enough to tell a
// fresh deploy from a free-plan instance that merely woke from sleep.
const STARTED_AT = new Date().toISOString();

// Liveness for Render's health check (render.yaml healthCheckPath): answers at
// once. /health asks the chain six questions first, and when the VeChain node is
// slow those answers take longer than Render waits — a deploy then fails on a
// perfectly healthy server, which is what happened to the deploy of PR #117.
app.get("/livez", (req, res) => (store.loaded()
  // Not ready to take over: during a deploy Render keeps the old instance running.
  ? res.json({ ok: true })
  : res.status(503).json({ ok: false, error: "state not loaded yet" })));

// The chain answers in /health are worth waiting for, but not forever.
const CHAIN_DIAG_MS = 8000;
const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms).unref?.())]);

// /health is public and polled by the app, monitors and the watchdog. Its chain
// part is six contract reads, so it is shared for HEALTH_CHAIN_CACHE_MS (30 s): a
// burst of requests is one round of reads, not six per request.
const HEALTH_CHAIN_CACHE_MS = Math.max(0, Number(process.env.HEALTH_CHAIN_CACHE_MS ?? 30000) || 0);
let healthChain = { at: 0, value: null, inFlight: null };
async function cachedChainDiagnostics() {
  if (healthChain.value && Date.now() - healthChain.at < HEALTH_CHAIN_CACHE_MS) return healthChain.value;
  if (!healthChain.inFlight) {
    healthChain.inFlight = chainDiagnostics()
      .then((v) => { if (v) healthChain = { at: Date.now(), value: v, inFlight: null }; return v; })
      .finally(() => { healthChain.inFlight = null; });
  }
  return healthChain.inFlight;
}

app.get("/health", async (req, res) => {
  // On-chain self-diagnosis: poolB3TR is the app's available reward funds;
  // distributorAuthorized says whether our wallet holds the reward-distributor
  // role. false on either one explains a reverting distributeReward instantly.
  // Asked alongside, so a slow node doesn't make this answer wait twice.
  const endorsed = withTimeout(endorsement().catch(() => null), CHAIN_DIAG_MS, null);
  const chain = await withTimeout(cachedChainDiagnostics().catch(() => null), CHAIN_DIAG_MS, null) || { poolB3TR: null, distributorAuthorized: null };
  res.json({
    ok: true,
    // Which commit is actually running. "Did my backend redeploy?" has come up after
    // every backend change, and until now the only way to answer it was to poke an
    // endpoint and infer the answer from a 404. Render sets RENDER_GIT_COMMIT itself;
    // elsewhere set GIT_COMMIT, and where neither exists this reads "unknown" rather
    // than claiming something it doesn't know.
    commit: (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || "unknown").slice(0, 7),
    startedAt: STARTED_AT,
    // Loud on purpose: a deployment that thinks it is paying but is not should be
    // obvious from the one endpoint everybody checks.
    dryRun: DRY_RUN,
    network: NETWORK,
    // Which Node.js runs this server — to check a security update reached the host.
    runtime: process.version,
    // Without credentials or a query string: a provider key there would be public.
    node: (() => { try { const u = new URL(NODE_URL); return `${u.origin}${u.pathname}`.replace(/\/$/, ""); } catch { return null; } })(),
    appId: APP_ID,
    ocr: OCR_ENABLED,
    ocrProviders: ocrProviders(),
    // How this week's B3TR is being spread: rewards are paid at `factor` × the rates.
    rewardBudget: await withTimeout(budgetState().catch(() => null), CHAIN_DIAG_MS, null),
    // The rules the app shows before anyone takes a photo, so its previews and
    // timers follow this deployment (e.g. a cautious mainnet start with a lower cap)
    // instead of numbers built into the app.
    rules: {
      cooldownMs: COOLDOWN_MS,
      // At most one reading per calendar day, in this time zone (config.js).
      oneReadingPerDay: ONE_READING_PER_DAY ? 1 : 0,
      dayTz: DAY_TZ,
      maxPayout: MAX_PAYOUT_PER_SUBMISSION,
      utilities: [...ENABLED_UTILITIES],
      // Days between photos that keep a self-built reader's automatic payouts going.
      autoPhotoDays: Math.round(AUTO_PHOTO_EVERY_MS / 86400000),
      // Measured days a household keeps the flat target before its own (config.js).
      ownMinDays: OWN_MIN_DAYS,
      // Staying frugal counts too (config.js frugalBonus): at or under this a day...
      frugalKwhPerDay: Number(FRUGAL_PER_DAY.electric) || 0,
      // ...this much B3TR a day on top of the saving.
      frugalPerDay: FRUGAL_B3TR_PER_DAY,
    },
    // Whether the typed reading must be on the photo (off without an OCR provider).
    readingCheck: readingCheckMode(ocrEnabled()),
    // And whether the registered meter number must be on it too.
    meterNoCheck: readingCheckMode(ocrEnabled()) === "off" ? "off" : meterNoCheckMode(),
    // Which site names signatures arrive with, to fill CERT_DOMAINS from.
    certDomains: certDomainsSeen(),
    requireCert: REQUIRE_CERT,
    aiPhotoCheck: aiPhotoCheckEnabled(),
    // The helpdesk in the app's Help (helpdesk.js): on, and the month's questions so far.
    helpdesk: helpdeskState(),
    photoArchive: photoStoreEnabled(),
    captcha: captchaEnabled(),
    // One phone, many wallets (device.js): refused past maxWallets per phone, 0 = off.
    device: { maxWallets: DEVICE_MAX_WALLETS, fingerprintFlag: DEVICE_FP_FLAG, known: store.deviceCount() },
    corsLocked: !ALLOWED_ORIGINS.includes("*"),
    // Access passes: whether earning is gated, and how many have been issued.
    // Who may use this version: "gm" (GM NFT + Passport), "roles" or "everyone".
    access: accessMode(),
    requirePass: rolesRequired(),
    access: accessMode(),
    passCount: store.passCount(),
    // Submissions whose photo the app couldn't auto-confirm. All were paid — this is
    // a counter, not a queue. Also the cheapest way to tell from outside whether a
    // deploy carries the flag-recording change at all.
    flaggedCount: store.listFlags().filter((f) => !f.resolved).length,
    // How far wallets get, counted (store.funnel): connected → meter typed in →
    // first photo → a reading after it → paid. Counts only, no addresses.
    funnel: store.funnel(),
    // For the grant milestones (11 December): active wallets (a verified reading in
    // the last 30 days), retention at 30 and 90 days, and the net saving against the
    // target over every reading with a known span (readings above it count against).
    activity: store.activity(),
    netSaving: store.netSaving(),
    // Which wallets the backend authorises for /admin/* (already public in the client
    // bundle) — surfaced so admin access is easy to verify.
    adminWallets: ADMIN_USER_WALLETS,
    durableState: store.isDurable(),
    // Whether this server keeps itself awake (see "Staying awake").
    keepAwake: KEEP_AWAKE && !!SELF_URL,
    // Testers carried over from testnet (carryover.js): null = not switched on.
    carryOver: carryOverWanted() ? { done: carryOverDone(), problem: carryOverProblem() } : null,
    // isDurable only says Redis is CONFIGURED. This says it was actually read: on a
    // load failure the store holds nothing, refuses payouts and writes nothing, and
    // from the outside that is indistinguishable from a quiet, empty service.
    storeReady: store.ready(),
    // false = the last save to durable storage failed: payouts pause until one lands.
    storeSaving: store.saveOk(),
    walletCheck: WALLET_CHECK,
    // The emergency stop (PAYOUTS_PAUSED): true = no payout goes out at all.
    payoutsPaused: PAYOUTS_PAUSED,
    // Payouts sent without a receipt yet; a lost one becomes an admin flag.
    pendingPayouts: pendingPayoutCount(),
    // false = mainnet hasn't yet confirmed its node is on mainnet: no payout goes out.
    chainConfirmed,
    // The largest single stored value: what has to fit in one storage request.
    stateBytes: store.stateBytes(),
    // Each stored value's size (Redis only): which part is growing.
    stateParts: store.stateParts(),
    distributor: await distributorAddress().catch(() => null),
    poolB3TR: chain.poolB3TR,
    distributorAuthorized: chain.distributorAuthorized,
    rewardsPoolEnabled: chain.rewardsPoolEnabled,
    rewardsPoolB3TR: chain.rewardsPoolB3TR,
    appAdmin: chain.appAdmin,
    distributionPaused: chain.distributionPaused,
    // Endorsement points on VeBetterDAO: below `needed` for two weeks = out of the rounds.
    endorsement: await endorsed,
    // Gas sponsorship (VIP-191): when set, the distributor needs no VTHO of its own.
    delegation: !!(process.env.DELEGATION_URL || "").trim(),
    // Smart-meter push (/meter-ingest) is always on.
    meterIngest: true,
    // Powerfox: the server fetches readings from the Powerfox cloud itself.
    powerfox: { enabled: powerfoxEnabled(), linked: powerfoxEnabled() ? store.allPowerfox().length : 0 },
    // Tibber Pulse: same idea, a personal token instead of a login (tibber.js).
    tibber: { enabled: powerfoxEnabled(), linked: powerfoxEnabled() ? store.allTibber().length : 0 },
    // MojElektro (Slovenia): off until tested (MOJELEKTRO=on), see mojelektro.js.
    mojelektro: { enabled: mojElektroEnabled(), linked: mojElektroEnabled() ? store.allMojElektro().length : 0 },
    // Scheduled hands-off auto-submit (Step 3) — on when AUTO_SUBMIT_MS ≥ 60000.
    autoSubmit: Number(process.env.AUTO_SUBMIT_MS || 0) >= 60000,
    // Readers' readings are paid the moment they arrive (no tap in the app).
    autoClaimOnPush: AUTO_CLAIM_ON_PUSH,
  });
});

// ── Admin: move funds into the distributable rewards-pool bucket ─────────────
// The contract only lets the on-chain APP ADMIN call increaseRewardsPoolBalance.
// When the DISTRIBUTOR wallet holds that role, this endpoint performs the move
// server-side for a verified admin user (the app calls it automatically when the
// user's own wallet lacks the role). Guarded by the wallet certificate plus an
// allowlist of admin user wallets (ADMIN_WALLETS env, comma-separated).
// Admin wallets authorised for /admin/* actions. Kept in sync with the frontend's
// ADMIN_WALLETS list so every wallet that SEES the admin panel can also perform its
// actions. Override with the ADMIN_WALLETS env (comma-separated) in production.
const ADMIN_USER_WALLETS = (process.env.ADMIN_WALLETS || "0x3a007383fce8dcccdb92cf9efe0e609a652a1f29,0xedd7e5e1be4066cdc892a059f586b9d7e8e4b0c7")
  .toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);

// A wallet is blocked if it's on the static env list OR the admin's dynamic list.
const banned = (addr) => isBanned(addr) || store.isBanned(addr);

// Access pass gate. Separate from `banned` on purpose: banned is "you did something
// wrong", no pass is "you're not on the list yet" — different message, different fix.
// Returns null when the wallet may earn, or an error string when it may not.
// Pay a reader's reading when it arrives. On by default; "off" leaves it to the
// owner (a tap in the app) or to the AUTO_SUBMIT_MS sweep.
const AUTO_CLAIM_ON_PUSH = String(process.env.AUTO_CLAIM_ON_PUSH || "on").toLowerCase() !== "off";

// ── The last word on "was this already paid?" ────────────────────────────────
// Taken right before the transaction, in storage every server process shares
// (store.takeOnce). Two readings paid on one day, one of them twice, is what
// happened when a deploy briefly ran two processes that each trusted only their
// own memory. Released again if the payout doesn't go through.
const DAY_MS = 86400000;
// Emergency stop: PAYOUTS_PAUSED=true in the server's settings stops every payout
// (photo, automatic) before anything is sent, until it is removed. The one
// switch for "something is wrong, stop now" — see docs/MAINNET.md, Noodstop.
const PAYOUTS_PAUSED = /^(1|true|yes|on)$/i.test(String(process.env.PAYOUTS_PAUSED || "").trim());
// Mainnet sets this false at boot until the node's genesis block confirms the chain.
let chainConfirmed = true;
// Taken first for the length of one attempt only, and lengthened to the full time
// (a cooldown, 60 days for a reading) once the payout is done and recorded. A guard
// left behind by an attempt that never finished — the process stopped, an answer
// from storage lost — so blocks for minutes, not the 20 hours it used to; the
// payout journal (below) covers what a guard can't: a payout that was sent.
const GUARD_ATTEMPT_MS = Number(process.env.GUARD_ATTEMPT_MS || 15 * 60 * 1000);
async function guardPayout(keys) {
  if (PAYOUTS_PAUSED) return { code: 503, error: "payouts are paused for maintenance — nothing was used up, please try again later" };
  if (!chainConfirmed) return { code: 503, error: "the server is still confirming which blockchain it is connected to — nothing was used up, please try again in a minute" };
  const taken = [];
  for (const [key, ttl, msg] of keys) {
    const ok = await store.takeOnce(key, Math.min(ttl, GUARD_ATTEMPT_MS));
    if (ok !== true) {
      for (const [t] of taken) await store.releaseOnce(t);
      return ok === null
        ? { code: 503, error: "the server can't confirm right now that this isn't a duplicate — nothing was used up, please try again in a minute" }
        : { code: 400, error: msg };
    }
    taken.push([key, ttl]);
  }
  return {
    release: async () => { for (const [t] of taken) await store.releaseOnce(t); },
    commit: async () => { for (const [t, ttl] of taken) if (ttl > GUARD_ATTEMPT_MS) await store.extendOnce(t, ttl); },
  };
}
// One photo pays once. The hash list in the state blob already says so, but each
// process reads its own copy — during a deploy's overlap the same photo sent to
// both for two wallets passed both. Thirty days covers any overlap; the blob's
// list keeps refusing it after that.
const photoPayoutKey = (hash) => [`photo:${hash}`, 30 * DAY_MS, "duplicate photo — each submission needs a fresh photo"];

// Paid photo checks (AI authenticity, Claude OCR) per wallet and in all, per day.
// A failed attempt uses nothing up — no photo, no cooldown — so without a count
// one wallet could send the same photo all day and run up the API bill. Counted
// per submission that reaches the checks, whether or not any check is configured
// (the count is cheap, and the limits are far above what a person sends).
const PHOTO_CHECKS_PER_WALLET = Number(process.env.PHOTO_CHECKS_PER_WALLET_DAY || 5);
const PHOTO_CHECKS_PER_DAY = Number(process.env.PHOTO_CHECKS_PER_DAY || 2000);
// Kept in the stored state, not in memory: a free-plan server sleeps after a quarter
// of an hour without visitors and wakes with empty memory, which reset every daily
// count — the "5 a day" was 5 per wake-up.
function dailyCounter(name) {
  const day = new Date().toISOString().slice(0, 10);
  let c = store.getSetting(name);
  if (!c || c.day !== day || typeof c.by !== "object") c = { day, total: 0, by: {} };
  return {
    total: c.total,
    of: (key) => Number(c.by[key]) || 0,
    add: (key) => {
      c = { ...c, total: c.total + 1, by: { ...c.by, [key]: (Number(c.by[key]) || 0) + 1 } };
      const keys = Object.keys(c.by);
      if (keys.length > 5000) c.by = Object.fromEntries(keys.slice(-5000).map((k) => [k, c.by[k]]));
      store.setSetting(name, c);
    },
  };
}
function photoCheckBudget(addr) {
  const a = String(addr || "").toLowerCase();
  const count = dailyCounter("photoChecks");
  if (PHOTO_CHECKS_PER_WALLET > 0 && count.of(a) >= PHOTO_CHECKS_PER_WALLET) return "too many photo attempts today — try again tomorrow";
  if (PHOTO_CHECKS_PER_DAY > 0 && count.total >= PHOTO_CHECKS_PER_DAY) return "the photo check has reached today's limit — please try again tomorrow";
  count.add(a);
  return null;
}

// ── Wallet check (walletcheck.js) ────────────────────────────────────────────
// At a wallet's first payout: its history on chain, who funded it, and what the
// VeBetterDAO passport says. "flag" records findings for the admin; "base"
// (default) also holds meter payouts of a suspicious wallet to the base amount,
// which is 0 since only saved kWh pays: its readings are recorded, not rewarded;
// "off" skips it. Remembered for WALLET_CHECK_DAYS, so it costs a few node calls
// per wallet per week. An unreadable node never blocks a reading. On by default in
// "base": what it catches is held, everything is flagged.
const WALLET_CHECK = (() => { const m = String(process.env.WALLET_CHECK || "base").trim().toLowerCase(); return ["off", "flag", "base"].includes(m) ? m : "base"; })();
const WALLET_CHECK_DAYS = Number(process.env.WALLET_CHECK_DAYS || 7);
const WALLET_FUNDER_FLAG = Number(process.env.WALLET_FUNDER_FLAG || 3);
async function walletVerdict(addr) {
  const a = String(addr || "").toLowerCase();
  if (WALLET_CHECK === "off" || isAdminWallet(a)) return { suspicious: false };
  const cached = store.getWalletCheck(a);
  if (cached && Date.now() - (cached.at || 0) < WALLET_CHECK_DAYS * DAY_MS) return { suspicious: !!cached.s };
  const check = await Promise.race([inspectWallet(a), new Promise((r) => setTimeout(() => r(null), 12000).unref?.())]);
  if (!check || check.error) return { suspicious: false, unknown: true };   // try again next time
  const { suspicious, reasons, keys } = judgeWallet(check, store.walletsFundedBy(check.funder, a), WALLET_FUNDER_FLAG, { knownFunder: !!store.knownFunder(check.funder) });
  store.setWalletCheck(a, { at: Date.now(), f: check.funder || null, s: suspicious ? 1 : 0, k: keys });
  // The check runs again every WALLET_CHECK_DAYS: the same findings are not flagged
  // again (the owner, 17 December: flags ticked off came back every week), only a new
  // one is. A check from before `k` was kept flags once more.
  const seen = Array.isArray(cached?.k) ? cached.k : null;
  if (reasons.length && (!seen || keys.some((k) => !seen.includes(k)))) {
    try { store.addFlag(`wallet-${a.slice(2, 10)}-${Date.now()}`, a, `wallet check: ${reasons.join("; ")}${suspicious && WALLET_CHECK === "base" ? " — meter readings recorded without a reward" : ""}`); } catch {}
  }
  return { suspicious, reasons };
}
// The amount a meter payout may be, after the wallet check: the base amount (0)
// for a suspicious wallet in "base" mode.
async function walletCappedAmount(addr, utility, amount) {
  const wv = await walletVerdict(addr);
  if (WALLET_CHECK === "base" && wv.suspicious) return Math.min(amount, REWARD_BASE[utility] ?? amount);
  return amount;
}

// Payouts between "sent" and "recorded". Shutdown waits for these to finish:
// cut off in between, the B3TR is gone and the record of it is not.
// Counted from the moment the guard is taken until it is committed or released, not
// only while the transaction is out: a shutdown in between left the guard taken.
let payoutsInFlight = 0;

// ── Payout journal ───────────────────────────────────────────────────────────
// A payout is written to storage with its transaction id after signing and BEFORE
// it is sent (reward.js onSigned). If the process dies after sending but before the
// cooldown and the new starting point are recorded, the chain has the payout and
// the server doesn't — the next reading was paid the same days again. Whatever the
// journal still holds is settled from the chain, at boot and every minute:
//   sent and included   → recorded now (cooldown, starting point), flagged;
//   reverted / unknown to the node well past expiry → dropped, nothing was paid;
//   recorded, then reverted / lost → flagged for the admin (as before, but now also
//   after a restart; it used to live in memory only).
// While a payout for a meter is unresolved, that meter takes no new payout.
const PROC = randomBytes(4).toString("hex");
const activeTx = new Set();           // signed by this process, still being handled
const JOURNAL_SETTLE_AFTER_MS = Number(process.env.JOURNAL_SETTLE_AFTER_MS || 4 * 60 * 1000);
const JOURNAL_GIVE_UP_MS = Number(process.env.JOURNAL_GIVE_UP_MS || 15 * 60 * 1000);
// `holder.txid` tells the caller which transaction was signed, for its clean-up.
function journalOnSigned(entry, holder = {}) {
  return async (txid) => {
    holder.txid = txid;
    activeTx.add(txid);
    store.putPayout(txid, { ...entry, signedAt: Date.now(), pid: PROC, applied: false });
    await store.flush();
    if (!store.saveOk()) {
      store.delPayout(txid);
      activeTx.delete(txid);
      const e = new Error("the payout couldn't be recorded before sending it — nothing was sent, please try again in a minute");
      e.public = true;
      throw e;
    }
  };
}
// After the payout is recorded: kept until the chain confirms it.
function journalApplied(txid) {
  const r = txid && store.getPayout(txid);
  if (r) store.putPayout(txid, { ...r, applied: true, appliedAt: Date.now() });
  activeTx.delete(txid);
}
const openPayoutMessage = "a payout for this meter is still being confirmed on the chain — try again in a few minutes";
let reconciling = false;
async function reconcilePayouts() {
  if (reconciling || shuttingDown || !store.ready()) return;
  reconciling = true;
  try {
    for (const r of store.allPayouts()) {
      if (activeTx.has(r.txid)) continue;
      const age = Date.now() - (Number(r.signedAt) || 0);
      const st = await txStatus(r.txid).catch(() => null);
      const lost = st === "reverted" || (st === "unknown" && age > JOURNAL_GIVE_UP_MS);
      if (r.applied) {
        if (st === "included") store.delPayout(r.txid);
        else if (lost) {
          const why = st === "reverted" ? "reverted on-chain" : "never landed (expired)";
          console.error(`[payout] ${r.txid} ${why} — ${shortAddr(r.addr)} was not paid ${r.amount} B3TR; check and compensate`);
          store.addFlag(`lost-${String(r.txid).slice(2, 12)}`, r.addr, `payout ${why}: ${r.amount} B3TR not received (tx ${r.txid}) — the reading was used up; compensate or reset this meter's cooldown`);
          store.delPayout(r.txid);
        }
        continue;
      }
      if (st === "included") {
        // Give a payout still running in another process (a deploy's overlap) time to
        // record itself first.
        if (age < JOURNAL_SETTLE_AFTER_MS) continue;
        store.setCooldown(`${String(r.addr).toLowerCase()}:${r.utility}`, Number(r.signedAt) || Date.now());
        store.bindMeter(r.utility, r.meterKey, r.addr);
        const cur = store.lastReading(r.utility, r.meterKey);
        if (cur == null || Number(r.reading) > Number(cur)) store.setLastReading(r.utility, r.meterKey, Number(r.reading), Number(r.readAt) || Number(r.signedAt) || Date.now());
        if (r.source && r.source !== "photo") store.markAutoPaid(r.utility, r.meterKey);
        if (r.full > 0) recordPayout(r.full);
        console.warn(`[payout] ${r.txid} was sent but not recorded (the server stopped mid-payout) — recorded now`);
        store.addFlag(`recovered-${String(r.txid).slice(2, 12)}`, r.addr, `payout of ${r.amount} B3TR (tx ${r.txid}) was sent but not recorded when the server stopped — recorded afterwards from the chain`);
        store.delPayout(r.txid);
      } else if (lost) {
        console.warn(`[payout] ${r.txid} ${st === "reverted" ? "reverted" : "never arrived"} — nothing was paid, the meter is free again`);
        store.delPayout(r.txid);
      }
    }
    await store.flush();
  } catch (e) {
    console.error("[payout] journal check failed:", e?.message || e);
  } finally { reconciling = false; }
}

// Error text can carry the gas-sponsor URL (the VeChain SDK puts it in its
// messages) or a node URL with a provider key in it. Neither belongs in a log
// line or in an answer.
const SECRET_URLS = [process.env.DELEGATION_URL, process.env.NODE_URL].map((u) => String(u || "").trim())
  .filter((u) => u.length > 8 && !/^https:\/\/(mainnet|testnet)\.vechain\.org\/?$/.test(u));
function scrub(msg) {
  let s = String(msg ?? "");
  for (const u of SECRET_URLS) s = s.split(u).join("[url]");
  return s;
}
// Every log line goes through it, so no single forgotten call site can leak.
if (SECRET_URLS.length) {
  for (const k of ["log", "warn", "error"]) {
    const orig = console[k].bind(console);
    console[k] = (...args) => orig(...args.map((x) => (typeof x === "string" ? scrub(x) : x instanceof Error ? scrub(x.stack || x.message) : x)));
  }
}

// The spelling under which THIS wallet's meter is stored, when the request names it
// differently ("E-1000" for "E1000"). Ownership already treated the two as one meter,
// but the previous reading, its date and the payout guard were kept per exact
// spelling: a second spelling started a second baseline, and each claim under it paid
// the same days again. The request's own spelling is kept when it is already the one.
function sameMeterSpelling(utility, meterNo, addr) {
  const raw = String(meterNo ?? "").trim();
  if (!raw || !/^0x[0-9a-fA-F]{40}$/.test(String(addr || ""))) return raw;
  const owned = store.ownedSpelling(utility, raw.toLowerCase(), addr);
  return owned === raw.toLowerCase() ? raw : owned;
}

const meterPayoutKeys = (addr, utility, meterNo, reading) => [
  // Held until the next reading may come: the cooldown, and into the next calendar day.
  ...(COOLDOWN_MS > 0 ? [[`cool:${String(addr).toLowerCase()}:${utility}`, nextReadingAt(Date.now()) - Date.now(), "cooldown active — this meter was already paid recently"]] : []),
  [`read:${utility}:${String(meterNo).trim().toLowerCase()}:${Number(reading)}`, 60 * DAY_MS, "this reading was already submitted — send it again once the meter has moved on"],
  // A meter nobody owns yet: the owner check ran before the long photo checks, so
  // two wallets claiming it at once both passed it and both were paid. One claim.
  ...(store.meterOwner(utility, String(meterNo).trim().toLowerCase()) ? [] : [[`claim:${utility}:${String(meterNo).toUpperCase().replace(/[^A-Z0-9]/g, "")}`, DAY_MS, "this meter is registered to another wallet"]]),
];

// Closest photo print from ANOTHER wallet (media.js photoPrint), or null. At most
// PRINT_REFUSE bits apart is the same shot retaken — refused; up to PRINT_FLAG is
// recorded for an admin. A wallet's own earlier photos never count against it:
// photographing your meter every day is the point.
const PRINT_REFUSE = Number(process.env.PHOTO_LIKENESS_REFUSE || 4);
const PRINT_FLAG = Number(process.env.PHOTO_LIKENESS_FLAG || 10);
function nearestPrintFromOtherWallet(print, addr, kind) {
  if (!print) return null;
  const me = String(addr || "").toLowerCase();
  let best = null;
  for (const e of store.prints()) {
    if (e.k !== kind || e.a === me) continue;
    const d = printDistance(print, e.p);
    if (!best || d < best.d) best = { d, a: e.a };
  }
  return best;
}

// Is this wallet let in? A pass does it; so does a VeBetterDAO passport that counts
// the wallet as a person for a reason that means something (passport.js). The passport is read from chain and cached for an hour
// (a "no" for ten minutes, so a newly qualified wallet isn't kept waiting long).
// Unreadable counts as "no": only the pass then gets you in.
const personCache = new Map();
// true / false, or null when the passport couldn't be read (not remembered).
async function personStatus(addr) {
  const a = String(addr || "").toLowerCase();
  const hit = personCache.get(a);
  if (hit && Date.now() - hit.at < (hit.v ? 3600000 : 600000)) return hit.v;
  let v = null;
  try { v = await passportVouches(a); } catch { v = null; }
  if (v == null) return null;
  personCache.set(a, { v, at: Date.now() });
  if (personCache.size > 5000) personCache.delete(personCache.keys().next().value);
  return v;
}
async function isPerson(addr) {
  // A read that failed counts as "no" here (it isn't remembered, so the next try reads again).
  return (await personStatus(addr)) === true;
}
// Who may use THIS version (each server — mainnet, testnet — has its own setting):
// "gm" = wallets with a VeBetterDAO Galaxy Member NFT AND a VeBetterDAO Passport that
// counts them as a person (checked on chain, at connect and at every payout);
// "roles" = only wallets with a role (a pass); "everyone" = anyone. An admin flips it
// in the admin panel; until then mainnet is "gm" and testnet follows REQUIRE_PASS.
// Roles are labels for the admin's overview: a tester on the test server, a user on
// mainnet. In "gm" mode a role gives no access: the owner wants GM + Passport only.
const ROLES = ["tester", "user"];
function accessMode() {
  const m = store.getSetting("access");
  return ACCESS_MODES.includes(m) ? m : defaultAccess();
}
const rolesRequired = () => accessMode() === "roles";
const isAdminWallet = (addr) => ADMIN_USER_WALLETS.includes(String(addr || "").toLowerCase());

// In "gm" mode: what this wallet has, each true, false, or null (unreadable):
//   has    — any GM NFT at all;
//   main   — the Passport wallet itself, not a wallet linked to another Passport;
//   clean  — no signals in the VeBetterDAO Passport;
//   voted  — voted in the last allocation round;
//   gm     — the GM NFT it voted with is still its own and level 2 (Moon) or higher;
//   person — the Passport counts it as a person.
// The first five are VeBetterDAO's rule for app rewards (galaxy.js memberCheck);
// the Passport check is the owner's, kept on top. null means "try again", never "no".
async function gmStatus(addr) {
  const [has, m] = await Promise.all([holdsGalaxyMember(addr), memberCheck(addr)]);
  // The Passport is only asked once there is a GM NFT: no point otherwise.
  const person = has === true ? await personStatus(addr) : null;
  return { has, main: m.main, clean: m.clean, voted: m.voted, gm: has === false ? false : m.gm, level: m.level, person };
}
// A wallet let in whose signals the VeBetterDAO Foundation reset after KYC: one
// flag for the admin (galaxy.js kycSignalReset), looked up after the answer so it
// slows nothing down. Raised wherever access is granted — connect, a payout, an
// automatic one — so a wallet paid only by its reader is flagged too.
function flagKycReset(addr) {
  const a = String(addr || "").toLowerCase(), flagKey = `kyc-reset:${a}`;
  if (store.listFlags().some((f) => f.txid === flagKey)) return;
  setImmediate(() => kycSignalReset(a).then((k) => {
    if (k?.reset) store.addFlag(flagKey, a, `signals reset by the VeBetterDAO Foundation after KYC${k.txid ? ` (tx ${k.txid})` : ""} — allowed in, review if needed`);
  }).catch(() => {}));
}
const gmPasses = (s) => s.has === true && s.main === true && s.clean === true && s.voted === true && s.gm === true && s.person === true;

async function accessOk(addr) {
  // Admins always get in, whatever the switch says — they have to be able to turn
  // it back, and to test the version they run.
  if (isAdminWallet(addr)) return true;
  const mode = accessMode();
  if (mode === "everyone") return true;
  if (mode === "gm") { const ok = gmPasses(await gmStatus(addr)); if (ok) flagKycReset(addr); return ok; }
  if (store.hasPass(addr)) return true;
  return PASSPORT_GRANTS_ACCESS ? isPerson(addr) : false;
}
// For requireBoundCert's `before`: the access check, answered as a refusal.
const accessFirst = (addr) => async () => { const pb = await passBlock(addr); return pb ? { ok: false, code: 403, error: pb, needsPass: true } : null; };
async function passBlock(addr) {
  if (accessMode() === "gm" && !isAdminWallet(addr)) {
    // One read of the chain for both the answer and the reason: reading it twice
    // let a first read that failed and a second that worked fall through to
    // "doesn't count it as a person" for a wallet that qualifies.
    const s = await gmStatus(addr);
    if (gmPasses(s)) { flagKycReset(addr); return null; }
    // In order: the first check that says no (or couldn't be read) is the one told.
    const tryAgain = "couldn't check this wallet on VeBetterDAO right now — please try again in a minute";
    if (s.has === null) return "couldn't check this wallet's VeBetterDAO GM NFT right now — please try again in a minute";
    if (s.has === false) return "this version is for VeBetterDAO members: the wallet needs a Galaxy Member (GM) NFT and a VeBetterDAO Passport that counts it as a person";
    if (s.main === null || s.clean === null || s.voted === null || s.gm === null) return tryAgain;
    if (s.main === false) return "this wallet is linked to another VeBetterDAO Passport — use the Passport's main wallet here (one wallet per person)";
    if (s.clean === false) return "this wallet has been signaled in its VeBetterDAO Passport, so it can't earn here";
    if (s.voted === false) return "this version needs a vote in the last VeBetterDAO allocation round — vote with your GM NFT this round, and you're in from the next one";
    if (s.gm === false) return "the GM NFT you voted with last round has to be level 2 (Moon) or higher and still in this wallet";
    if (s.person === null) return "couldn't check this wallet's VeBetterDAO Passport right now — please try again in a minute";
    return "this wallet has a GM NFT, but its VeBetterDAO Passport doesn't count it as a person yet";
  }
  if (await accessOk(addr)) return null;
  return PASSPORT_GRANTS_ACCESS
    ? "this wallet has no access pass yet — ask an admin for one (a VeBetterDAO passport that counts you as a person also works)"
    : "this wallet has no access pass yet — ask an admin for one";
}

// Why a request that needs the store was turned away. "Warming up" is only true
// for the first case; the second is a storage problem that needs looking at.
function notReadyMessage() {
  if (!store.loaded()) return "service is warming up — please try again in a moment";
  return "payouts are paused while the server can't save its records — nothing was used up, please try again later";
}

// One-time grandfathering, so switching REQUIRE_PASS on never retroactively strands
// testers who were already earning. Runs at boot, exactly once, and only when the
// store is readable — grandfathering off a half-loaded state would issue passes we'd
// then persist over the real data.
function backfillPasses() {
  if (!REQUIRE_PASS || !store.loaded() || store.passesInitialised()) return;
  const known = store.listKnownWallets();
  let granted = 0;
  for (const w of known) {
    if (w.banned) continue;   // a blocked wallet shouldn't be handed a pass on the way in
    // Only wallets that were paid: own a meter or claimed an eco bonus. "Seen" alone
    // is an unauthenticated POST anyone can make for any address, and pairing a
    // reader needs no more than a self-signed certificate — both would hand out
    // passes to made-up wallets.
    if (!w.hasMeter && !w.hasEco) continue;
    store.grantPass(w.address, { tier: "tester", note: "grandfathered when passes were enabled" });
    granted++;
  }
  store.markPassesInitialised();
  // Count what was actually issued, not what was considered — banned wallets are skipped.
  console.log(`[pass] REQUIRE_PASS enabled — issued a pass to ${granted} of ${known.length} known wallet(s). Newcomers now need one from an admin.`);
}

// Canonical string an admin certificate must sign, binding it to the EXACT action
// and its parameters. Both the frontend and this server compute it identically from
// (path, body-minus-auth-fields), so a captured cert can't be replayed against a
// different endpoint or with swapped parameters.
function canonicalAdminAction(path, body) {
  const extra = { ...body };
  delete extra.address; delete extra.certificate;
  return `${path}|${JSON.stringify(extra, Object.keys(extra).sort())}`;
}

// Shared gate for every /admin/* action. Unlike /reward, admin ALWAYS requires a
// valid, fresh, action-bound, single-use certificate — never gated by REQUIRE_CERT
// (that dev flag must not be able to disable privileged auth).
// A signature proves WHO is asking. On its own it says nothing about WHAT was
// asked, and it can be presented again. Admin has bound both since it was written —
// the endpoints that actually move B3TR bound neither, so inside the 15-minute
// freshness window a captured certificate could be presented for a different
// submission, or for the same one twice.
//
// `mustContain` are fragments of the text the wallet signed. Each endpoint asserts
// its own purpose line, so a certificate signed for one action cannot be spent on
// another, plus the values that decide the payout.
// What makes a certificate "the same one again". Not its signature text: the same
// signature still verifies in upper case, without 0x, or in its high-S twin, so the
// audit replayed one admin certificate four times by re-spelling it. What was signed
// cannot be re-spelled, so that is the key.
function certKey(cert) {
  const c = cert || {};
  return createHash("sha256").update(JSON.stringify([
    String(c.signer || "").toLowerCase(), String(c.timestamp ?? ""), String(c.purpose || ""),
    String(c.domain || ""), String(c.payload?.type || ""), String(c.payload?.content || ""),
  ])).digest("hex");
}
// A certificate is accepted while its timestamp is within CERT_MAX_AGE_MS of now,
// on either side, so it can be live for twice that. Remember it for longer than that.
const CERT_REPLAY_MS = 2 * CERT_MAX_AGE_MS + 60_000;

// Does the signed text say this? A "Key: value" needle must be a whole line —
// as a substring, a signature for "Reading: 100" also matched "Reading: 1000".
function certSays(content, needle) {
  if (!needle) return true;
  if (/^[^\n:]+: /.test(needle)) return content.split(/\r?\n/).some((l) => l.trim() === needle.trim());
  return content.includes(needle);
}

// Spent, for the certificate's whole lifetime — in this process, and in the
// storage every process shares, so the other process of a deploy's overlap
// can't take it again either. null: that storage couldn't be asked.
async function spendCert(cert) {
  const key = certKey(cert);
  const local = store.consumeCert(key, CERT_REPLAY_MS);
  if (local !== true) return local;   // false: used before; null: the list is full
  return store.takeOnce(`cert:${key}`, CERT_REPLAY_MS);
}

// The signature checks without spending the certificate: cheap, no storage write.
// Used before anything costly (a chain read, a write), so a made-up address costs
// nothing but a 401 — and by requireBoundCert, which spends it only after `before`.
function checkBoundCert(req, mustContain = []) {
  if (!REQUIRE_CERT) return { ok: true };
  const cert = req.body.certificate;
  const c = verifyWalletCertificate({ certificate: cert, address: req.body.address });
  if (!c.ok) return { ok: false, code: 401, error: c.error };
  const content = String(cert?.payload?.content || "");
  for (const needle of mustContain) {
    if (!certSays(content, needle)) {
      return { ok: false, code: 401, error: "this signature does not authorise this request — please sign again" };
    }
  }
  // Signed for this network. Both app copies run on one site, so a signature made
  // for the test copy could be presented to the mainnet server within its lifetime.
  // Required on mainnet; elsewhere a signature from an app that predates the line
  // is still accepted, but one that names the other network is not.
  const says = content.split(/\r?\n/).find((l) => /^Network: /.test(l.trim()));
  if (says ? says.trim() !== `Network: ${NETWORK}` : NETWORK === "mainnet") {
    return { ok: false, code: 401, error: `this signature was not made for ${NETWORK} — reload the app and sign again` };
  }
  return { ok: true };
}
// `before` runs after the signature checks and BEFORE the certificate is spent: the
// access check and the like. A certificate is stored once spent, so spending it on
// a request that is refused anyway let throwaway wallets grow that store.
async function requireBoundCert(req, mustContain = [], before = null) {
  const c = checkBoundCert(req, mustContain);
  if (!c.ok) return c;
  if (before) { const b = await before(); if (b) return b; }
  if (!REQUIRE_CERT) return { ok: true };
  const cert = req.body.certificate;
  const spent = await spendCert(cert);
  if (spent === null) return { ok: false, code: 503, error: "the server can't check this signature right now — please try again in a minute" };
  if (!spent) return { ok: false, code: 401, error: "signature already used — please sign again" };
  return { ok: true };
}

async function verifyAdmin(req, path) {
  const addr = String(req.body.address || "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr) || !ADMIN_USER_WALLETS.includes(addr)) {
    return { ok: false, code: 403, error: "not an admin wallet" };
  }
  const cert = req.body.certificate;
  const c = verifyWalletCertificate({ certificate: cert, address: req.body.address });
  if (!c.ok) return { ok: false, code: 401, error: c.error };
  // The signed content must authorise THIS action+params...
  if (path && !String(cert?.payload?.content || "").includes(canonicalAdminAction(path, req.body))) {
    return { ok: false, code: 401, error: "certificate does not authorise this action" };
  }
  // ...on THIS network. Each server keeps its own list of used certificates, so one
  // signed to open testnet up was accepted once by mainnet as well.
  if (!certSays(String(cert?.payload?.content || ""), `Network: ${NETWORK}`)) {
    return { ok: false, code: 401, error: `certificate was not signed for ${NETWORK} — reload the app and sign again` };
  }
  // ...and be single-use (defence against replay within the freshness window).
  const spent = await spendCert(cert);
  if (spent === null) return { ok: false, code: 503, error: "the server can't check this signature right now — please try again in a minute" };
  if (!spent) return { ok: false, code: 401, error: "certificate already used — please sign again" };
  return { ok: true, addr };
}
// ── Admin read sessions ─────────────────────────────────────────────────────
// The owner, 2 December: "I want to see all wallets straight away, without signing
// a certificate". One signed request (/admin/session) opens a session for that
// phone; with its token the READ-only admin lists (wallets, flags, a wallet's
// meters, passes) answer without a signature until it ends. Every change still
// needs its own signature (verifyAdmin). The token is random, only its hash is
// stored, it is tied to the admin wallet that asked, and it stops working the
// moment that wallet is no longer an admin.
const ADMIN_SESSION_MS = Math.max(60000, Number(process.env.ADMIN_SESSION_DAYS || 30) * 86400000);
const sessionHash = (t) => createHash("sha256").update(String(t)).digest("hex");
async function verifyAdminRead(req, path) {
  const token = req.body?.session;
  if (typeof token !== "string" || !token) return verifyAdmin(req, path);
  const addr = String(req.body.address || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(token)) return { ok: false, code: 401, error: "admin session not valid — sign in to the admin panel again", session: false };
  const s = store.getAdminSession(sessionHash(token));
  if (!s || s.addr !== addr || !ADMIN_USER_WALLETS.includes(addr)) {
    return { ok: false, code: 401, error: "admin session ended — sign in to the admin panel again", session: false };
  }
  return { ok: true, addr };
}
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
// Truncate a wallet address for logs — pseudonymous PII shouldn't sit in plaintext logs.
const shortAddr = (a) => { const s = String(a || ""); return s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s; };

// Device recognition (device.js). Runs after the wallet signature, so only a wallet
// that proved itself is ever recorded against a device. Returns an error to refuse
// with, or null; what is only worth an admin's look goes into `flags`.
// A payout went through for this wallet on this phone: its slot is kept even if
// another attempt from the same phone, running at the same time, then fails.
const deviceConfirmed = new Set();
// Has this wallet been recorded on this phone (its install id)?
function knownDevice(addr, device) {
  const { install } = deviceKeys(device);
  return store.readDeviceHas(install, addr);
}
function confirmDevice(addr, device) {
  const a = String(addr).toLowerCase();
  const { install, fp } = deviceKeys(device);
  if (install) store.rememberReadDevice(install, a);
  if (install) deviceConfirmed.add(`${install}|${a}`);
  if (fp) deviceConfirmed.add(`${fp}|${a}`);
  if (deviceConfirmed.size > 20000) deviceConfirmed.clear();
}
// `undo` collects what to take back when the attempt pays nothing: a wallet newly
// recorded on a phone keeps that phone's slot, so one refused try with the wrong
// wallet used to lock the right one out for good.
function deviceGate(addr, device, flags, undo = []) {
  const a = String(addr).toLowerCase();
  if (isAdminWallet(a)) return null;          // admins test with several wallets
  const { install, fp } = deviceKeys(device);
  if (!install) {
    if (REQUIRE_DEVICE) return "the app didn't say which phone this is — reload the app and try again";
    flags.push("the app sent no device id");
  } else {
    const isNew = !store.deviceWallets(install).includes(a);
    const w = store.linkDevice(install, a);
    if (isNew && w.includes(a)) undo.push(() => { if (!deviceConfirmed.has(`${install}|${a}`)) store.unlinkDevice(install, a); });
    const pos = w.indexOf(a);
    if (DEVICE_MAX_WALLETS > 0 && (pos === -1 || pos >= DEVICE_MAX_WALLETS)) {
      for (const u of undo.splice(0)) u();
      store.addFlag(`device-${a.slice(2, 10)}-${Date.now()}`, a,
        `refused: this phone was already used by ${w.filter((x) => x !== a).map(shortAddr).join(", ")}`);
      return `this phone is already used by ${DEVICE_MAX_WALLETS} other wallet${DEVICE_MAX_WALLETS === 1 ? "" : "s"} — one person, one wallet`;
    }
    const others = w.filter((x) => x !== a);
    if (others.length) flags.push(`phone shared with ${others.map(shortAddr).join(", ")}`);
  }
  if (fp && DEVICE_FP_FLAG > 0) {
    const isNew = !store.deviceWallets(fp).includes(a);
    const w = store.linkDevice(fp, a);
    if (isNew && w.includes(a)) undo.push(() => { if (!deviceConfirmed.has(`${fp}|${a}`)) store.unlinkDevice(fp, a); });
    const others = w.filter((x) => x !== a);
    if (others.length >= DEVICE_FP_FLAG) flags.push(`same device fingerprint as ${others.length} other wallets`);
  }
  return null;
}

// Archive a submission photo for later admin review. Best-effort and non-blocking:
// uploads a downscaled thumbnail to R2 and records it in the retention index. Any
// failure is swallowed so it can never affect the payout. No-op unless R2 is set up.
function archivePhoto(txid, photoBase64, mime, addr) {
  if (!txid || !photoBase64 || !photoStoreEnabled()) return;
  Promise.resolve()
    .then(() => putPhoto(txid, photoBase64, mime))
    .then((ok) => { if (ok) store.addPhoto(txid, addr); })
    .catch((e) => console.error("[archivePhoto]", e?.message || e));
}

// Meter-photo OCR. The app POSTs an image (base64) — the cropped reading or the
// full photo — and gets back the detected text + numbers from the first configured
// provider that recognises it (Roboflow → custom → Vision). Keys/URLs stay on the
// server. Returns 503 when no provider is configured, so the app falls back to
// in-browser OCR.
// Lower on mainnet: there every call is a paid Claude call that only pre-fills the
// form, and the payout reads the photo again anyway.
const OCR_DAILY_MAX = Number(process.env.OCR_DAILY_MAX || (NETWORK === "mainnet" ? 300 : 1000));
const OCR_DAILY_PER_IP = Number(process.env.OCR_DAILY_PER_IP || (NETWORK === "mainnet" ? 15 : 40));
app.post("/ocr", async (req, res) => {
  if (!ocrEnabled()) return res.status(503).json({ ok: false, error: "ocr not configured" });
  // This forwards to PAID providers (Vision/Roboflow/Claude), so guard the cost:
  // ban list, a hard image-size cap, and an optional wallet-cert requirement
  // (OCR_REQUIRE_CERT=true) for when the app is wired to send one.
  if (banned(req.body?.address)) return res.status(403).json({ ok: false, error: "not allowed" });
  const image = req.body?.image;
  if (!image || typeof image !== "string") return res.status(400).json({ ok: false, error: "image is required" });
  if (image.length > 6_000_000) return res.status(413).json({ ok: false, error: "image too large" }); // ~4.4 MB decoded
  if (String(process.env.OCR_REQUIRE_CERT || "").toLowerCase() === "true") {
    const c = verifyWalletCertificate({ certificate: req.body?.certificate, address: req.body?.address });
    if (!c.ok) return res.status(401).json({ ok: false, error: c.error });
  }
  // Every call here costs money at a paid provider and needs no signature, so cap
  // the damage a script can do: per IP and in total, per UTC day.
  // Kept in the stored state (dailyCounter), so a server waking from sleep doesn't
  // start the day's count again.
  const ocrCount = dailyCounter("ocrQuota");
  if (ocrCount.total >= OCR_DAILY_MAX || ocrCount.of(req.rateKey) >= OCR_DAILY_PER_IP) {
    return res.status(429).json({ ok: false, error: "photo reading limit reached for today — type the reading in yourself" });
  }
  ocrCount.add(req.rateKey);
  const { text, numbers, provider } = await ocrImage(image);
  res.json({ ok: true, text, numbers, provider });
});

// Wallet+utility pairs with a payout in flight — prevents two concurrent
// requests from both passing the cooldown and double-paying.
const inFlight = new Set();

// A submission that was turned away is kept on the wallet's line in the admin list
// (store.noteRefusal): "registered, then nothing" is often "tried, and was told no".
// Only once the request's signature checked out (res.locals.signedBy), so nobody can
// write refusals on another wallet's line.
function keepRefusals(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400 && body?.error && res.locals.signedBy) {
      try { store.noteRefusal(res.locals.signedBy, body.error); } catch {}
    }
    return json(body);
  };
  next();
}
app.use(["/reward", "/reward-from-meter"], keepRefusals);

const numberMissing = (meterNo) => `meter number ${meterNo} is not visible on the photo — include the sticker with the number, or check the number you registered`;

app.post("/reward", async (req, res) => {
  // 0) A real address first (otherwise the access check answered for "0xabc"),
  // then the ban list — blocked wallets can never claim.
  if (!isAddr(req.body.address)) return res.status(400).json({ error: "invalid wallet address" });
  if (banned(req.body.address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
  // A valid signature first (cheap): the access check reads the chain, and a
  // made-up address shouldn't cost those reads.
  { const pre = checkBoundCert(req); if (!pre.ok) return res.status(pre.code).json({ error: pre.error }); }
  res.locals.signedBy = req.body.address;
  { const pb = await passBlock(req.body.address); if (pb) return res.status(403).json({ error: pb, needsPass: true }); }

  // 0a) Durable store must be loaded — otherwise cooldowns/hashes/baselines are blank
  // and a payout can't be recorded. Refuse rather than farm on an empty slate.
  if (!store.ready()) return res.status(503).json({ error: notReadyMessage() });

  // 0b) Captcha — proves the request came from a real browser, not a bot/script.
  if (captchaEnabled()) {
    const cap = await verifyCaptcha(req.body.captchaToken, req.clientIp);
    if (!cap.ok) return res.status(403).json({ error: cap.error });
  }

  // 0c) Tariff registers, when the meter has more than one.
  // A double-tariff meter keeps 1.8.1 (low) and 1.8.2 (normal) and cycles its
  // display, so no photo can ever show their sum — yet the sum is the consumption,
  // and the figure a P1 reader reports. The app therefore sends the parts and the
  // total it built from them, and the photo is corroborated against the parts.
  //
  // The sum MUST be re-derived here. Trusting the client's total while checking the
  // photo against the parts would be the whole point of the photo check thrown away:
  // send two numbers that are on the meter, plus any total you like, and the reading
  // paid on would be unverified. Cheap to get right, fatal to skip.
  const registers = Array.isArray(req.body.registers)
    ? req.body.registers.map(Number).filter((n) => Number.isFinite(n) && n >= 0)
    : [];
  if (registers.length) {
    if (registers.length > 4) return res.status(400).json({ error: "too many meter registers" });
    if (registers.length !== req.body.registers.length) {
      return res.status(400).json({ error: "every meter register must be a number of 0 or more" });
    }
    const sum = +registers.reduce((a, b) => a + b, 0).toFixed(3);
    const claimed = Number(req.body.reading);
    // A tolerance of 0.01 absorbs the rounding of a meter that shows three decimals
    // while the field takes two; anything wider would let a register be padded.
    if (!Number.isFinite(claimed) || Math.abs(sum - claimed) > 0.01) {
      return res.status(400).json({ error: `the registers add up to ${sum}, not ${claimed}` });
    }
  }

  // 1) Structural checks + server-recomputed amount.
  if (req.body.meterNo != null) req.body.meterNo = sameMeterSpelling(req.body.utility, req.body.meterNo, req.body.address);
  const v = validateSubmission(req.body);
  // A check photo: inside the cooldown, of the meter this wallet's own reader
  // reports for. It pays nothing (the reader is paid), and keeps that reader's
  // automatic payouts going: the photo clock starts again, and the photo is held
  // against the reader (readerGap), just as the monthly photo is. Every photo check
  // below runs on it all the same. Only the cooldown is waived: a reading below the
  // last one paid, or out of range, is refused as ever.
  const checkOnly = !v.ok && !!v.cooldown && req.body.meterNo != null
    && checkPhotoMeter(req.body.address, req.body.utility) === String(req.body.meterNo).trim().toLowerCase();
  if (!v.ok && !checkOnly) return res.status(400).json({ error: v.error });

  // 1b) Wallet ownership proof, bound to THIS submission and spendable once.
  {
    const c = await requireBoundCert(req, [
      "confirm submission",
      `Utility: ${req.body.utility}`,
      `Reading: ${req.body.reading}`,
    ]);
    if (!c.ok) return res.status(c.code).json({ error: c.error });
  }

  // 1c) One phone, many wallets (device.js).
  const deviceFlags = [], deviceUndo = [];
  { const refuse = deviceGate(req.body.address, req.body.device, deviceFlags, deviceUndo); if (refuse) return res.status(403).json({ error: refuse, device: true }); }

  // Claim the in-flight lock SYNCHRONOUSLY, before any await, or two concurrent
  // requests both pass the has() check and double-pay (TOCTOU). Everything after
  // runs in the try so every early return still releases the lock in finally.
  const lockKey = `${String(req.body.address).toLowerCase()}:${req.body.utility}`;
  if (inFlight.has(lockKey)) { for (const u of deviceUndo) u(); return res.status(429).json({ error: "a submission for this meter is already processing" }); }
  inFlight.add(lockKey);
  let photo = null, committed = false, guard = null, counted = false;
  const signed = {};
  try {
    { const busy = photoCheckBudget(req.body.address); if (busy) return res.status(429).json({ error: busy }); }
    // 2) Photo check — real image, not a reused one (and optional OCR match). This
    // reserves the photo hash immediately; the finally rolls it back unless we pay.
    photo = await verifyPhoto({ imageBase64: req.body.photo, reading: req.body.reading, registers, ocr: OCR_ENABLED, mime: req.body.photoMime });
    if (!photo.ok) return res.status(photo.unavailable ? 503 : 400).json({ error: photo.error });

    // 2b) AI authenticity — reject doctored / screenshotted / watermarked / hand-drawn
    // photos before issuing a reward. No-op (allows) when ANTHROPIC_API_KEY is unset.
    if (aiPhotoCheckEnabled()) {
      const auth = await checkPhotoAuthenticity(req.body.photo, photo.mime);
      if (!auth.ok) return res.status(auth.unavailable ? 503 : 400).json({ error: auth.unavailable ? auth.reason : `photo rejected: ${auth.reason}` });
    }

    // 2c) The typed reading has to be the one on the photo (see media.js), and the
    // meter number the wallet registered should be on it too.
    const sybilFlags = [];
    let readingFlag = "";
    let rcResult = null, numberSeen = false, saysOne = false;
    const rcMode = readingCheckMode(ocrEnabled());
    if (rcMode !== "off") {
      const mk = String(req.body.meterNo).trim().toLowerCase();
      const rc = await checkReadingOnPhoto({ imageBase64: req.body.photo, reading: req.body.reading, registers, ocrImage,
        baseline: store.lastReading(req.body.utility, mk), prevRegs: store.getMeterRegs(req.body.utility, mk)?.regs || [] });
      rcResult = rc;
      if (!rc.ok && (rcMode === "strict" || rc.unavailable)) {
        return res.status(rc.unavailable ? 503 : 400).json({ error: rc.error });
      }
      if (!rc.ok) readingFlag = `server OCR did not find ${req.body.reading} on the photo (read ${(rc.seen || []).join(", ") || "nothing"})`;
      const mnMode = meterNoCheckMode();
      numberSeen = rc.ok && meterNoOnPhoto(req.body.meterNo, rc.text);
      if (rc.ok && mnMode !== "off" && !numberSeen && !store.meterMark(req.body.utility, mk, "numberOk")) {
        if (mnMode === "strict") return res.status(400).json({ error: numberMissing(req.body.meterNo) });
        sybilFlags.push(`meter number ${req.body.meterNo} not found on the photo`);
      }
      // One of two tariffs entered as if it were the whole meter (media.js
      // oneOfTwoCode). Asked for both before anything is paid. Someone whose meter
      // really has one reading says so once (oneRegister); that is kept for the
      // meter, and flagged, because it rests on their word.
      const code = req.body.utility === "electric" && rc.ok && registers.length < 2 && !store.meterMark("electric", mk, "single") ? oneOfTwoCode(rc) : "";
      if (code) {
        if (req.body.oneRegister !== true) {
          return res.status(400).json({ needRegisters: code, error: "your meter shows two readings (often 1.8.1 and 1.8.2) and you filled in one — fill in both, because together they are what you used" });
        }
        saysOne = true;
        sybilFlags.push(`says the meter has one reading, but the photo shows ${code}`);
      }
    }

    // 2c-ii) A double-tariff meter: each register on its own (checkRegisters).
    let regSeen = null;
    if (registers.length > 1) {
      const rg = checkRegisters({ utility: req.body.utility, meterNo: req.body.meterNo, registers, rc: rcResult });
      if (rg.error) return res.status(400).json({ error: rg.error });
      if (rg.wrong) {
        if (rcMode === "strict") return res.status(400).json({ error: rg.wrong.message, photoRegister: rg.wrong.photoRegister });
        sybilFlags.push(`tariff register ${rg.wrong.photoRegister} was due on the photo but not shown`);
      }
      regSeen = rg.seen;
    }

    // 2d) One real meter photographed for several wallets (media.js photoPrint).
    const print = await photoPrint(req.body.photo);
    if (print === false) return res.status(400).json({ error: "this photo can't be read — please take it again in the app" });
    {
      const near = nearestPrintFromOtherWallet(print, req.body.address, "meter");
      if (near && near.d <= PRINT_REFUSE) {
        store.addFlag(`sybil-${String(req.body.address).toLowerCase().slice(2, 10)}-${Date.now()}`, req.body.address,
          `refused: photo nearly identical (${near.d}/64) to one paid to ${shortAddr(near.a)} — same meter, another wallet?`);
        return res.status(400).json({ error: "this photo looks like one another wallet already submitted — one meter belongs to one wallet" });
      }
      if (near && near.d <= PRINT_FLAG) sybilFlags.push(`photo resembles one paid to ${shortAddr(near.a)} (${near.d}/64)`);
    }

    if (checkOnly) {
      if (shuttingDown || !store.ready()) return res.status(503).json({ error: shuttingDown ? "the server is restarting — nothing was used up, please try again in a minute" : notReadyMessage() });
      counted = true; payoutsInFlight++;
      // The photo is spent: it can't be sent again later for a reward.
      guard = await guardPayout([photoPayoutKey(photo.hash)]);
      if (guard.error) { const g = guard; guard = null; return res.status(g.code).json({ error: g.error }); }
      committed = true;
      const mk = String(req.body.meterNo).trim().toLowerCase();
      confirmDevice(req.body.address, req.body.device);
      store.setPhotoAt(req.body.utility, mk);
      if (saysOne) store.setMeterMark(req.body.utility, mk, "single");
      store.clearRefusal(req.body.address);
      let gap = null;
      try { gap = holdReaderAfterPhoto({ address: req.body.address, utility: req.body.utility, meterNo: req.body.meterNo, reading: req.body.reading }); } catch (e) { console.error("[reader-gap]", e?.message || e); }
      if (regSeen) store.setMeterRegs(req.body.utility, mk, registers, regSeen);
      store.addPrint(req.body.address, "meter", print);
      await store.flush();
      await guard.commit();
      const recordId = `check-${String(req.body.address).toLowerCase().slice(2, 10)}-${Date.now()}`;
      archivePhoto(recordId, req.body.photo, req.body.photoMime, req.body.address);
      const reasons = [readingFlag, ...sybilFlags, ...deviceFlags].filter(Boolean);
      if (reasons.length) { try { store.addFlag(recordId, req.body.address, `check photo: ${reasons.join(" · ")}`); } catch {} }
      console.log(`[photo:check] ${shortAddr(req.body.address)} · ${req.body.reading}${gap ? " · reader behind, held" : ""}${reasons.length ? " · flagged" : ""}`);
      return res.json({ txid: null, amount: 0, checkPhoto: true, photoDueAt: Date.now() + AUTO_PHOTO_EVERY_MS, held: !!gap, flagged: reasons.length > 0, pending: false });
    }

    // 3) Scale to this week's budget (budget.js), pay out, then commit cooldown +
    // baseline (only on success). A reading that saves nothing (amount 0) goes the
    // same way minus the payout: recorded, no transaction (see verify.js).
    const full = await walletCappedAmount(req.body.address, req.body.utility, v.amount);
    const recordOnly = !(full > 0);
    const pay = recordOnly ? { amount: 0, factor: null } : await scaledAmount(full);
    if (pay.error) return res.status(503).json({ error: pay.error, budget: true });
    // The checks above can take a minute or two. A shutdown or a failed save that
    // began meanwhile must stop the payout here, before anything is sent.
    if (shuttingDown || !store.ready()) return res.status(503).json({ error: shuttingDown ? "the server is restarting — nothing was used up, please try again in a minute" : notReadyMessage() });
    if (store.openPayoutFor(req.body.utility, String(req.body.meterNo).trim().toLowerCase())) return res.status(409).json({ error: openPayoutMessage });
    // Counted from here: a shutdown waits for the guard to be taken and the payout
    // to finish, instead of leaving the guard behind.
    payoutsInFlight++; counted = true;
    guard = await guardPayout([...meterPayoutKeys(req.body.address, req.body.utility, req.body.meterNo, req.body.reading), photoPayoutKey(photo.hash)]);
    if (guard.error) { const g = guard; guard = null; return res.status(g.code).json({ error: g.error }); }
    const txid = recordOnly ? null : await distributeReward({
      utility:  req.body.utility,
      meterNo:  req.body.meterNo,
      reading:  req.body.reading,
      prevRead: v.prev,    // server baseline, not the client-sent prevRead
      usage:    v.usage,   // server-validated usage
      days:     v.days,    // the span it covers, for the on-chain saving
      perDay:   v.perDay,  // the target per day it was judged against
      amount:   pay.amount,
      receiver: req.body.address,
      source:   "photo",
      noImpact: !!(v.firstReading || v.nearZero),
      onSigned: journalOnSigned({ addr: String(req.body.address).toLowerCase(), utility: req.body.utility, meterKey: String(req.body.meterNo).trim().toLowerCase(),
        reading: Number(req.body.reading), readAt: null, amount: pay.amount, full: v.amount, source: "photo" }, signed),
    });
    // Flags and the photo archive are keyed by the payout's txid; a reading without
    // one gets its own id.
    const recordId = txid || `rec-${String(req.body.address).toLowerCase().slice(2, 10)}-${Date.now()}`;
    // Paid from here on, whatever happens next: a throw in the bookkeeping below must
    // not release the photo and guard keys and tell the user "nothing was used up".
    committed = true;
    confirmDevice(req.body.address, req.body.device);
    v.markPaid();
    store.noteReading(req.body.address, { paid: !recordOnly, first: !!v.firstReading });
    store.setPhotoAt(req.body.utility, String(req.body.meterNo).trim().toLowerCase());
    if (saysOne) store.setMeterMark(req.body.utility, String(req.body.meterNo).trim().toLowerCase(), "single");
    try { holdReaderAfterPhoto({ address: req.body.address, utility: req.body.utility, meterNo: req.body.meterNo, reading: req.body.reading }); } catch (e) { console.error("[reader-gap]", e?.message || e); }
    if (regSeen) store.setMeterRegs(req.body.utility, String(req.body.meterNo).trim().toLowerCase(), registers, regSeen);
    if (!recordOnly) recordPayout(v.amount);
    store.addPrint(req.body.address, "meter", print);
    journalApplied(txid);
    // Make the anti-farming state (cooldown, burnt hash, baseline) durable BEFORE
    // responding, so a hard crash in the debounce window can't replay this payout.
    await store.flush();
    await guard.commit();
    // Archive the photo for admin review (opt-in via R2 creds). Fire-and-forget —
    // must never delay or fail the payout. Keyed by txid so it lines up with the
    // on-chain history row shown in admin.
    archivePhoto(recordId, req.body.photo, req.body.photoMime, req.body.address);
    // The app's own checks (OCR match, meter number, plausibility) rode along in the
    // request and were being discarded — so the app could tell a user their
    // submission was "flagged for review" while nothing was recorded and no review
    // was possible. These checks intentionally don't hold a payout (they
    // false-positive on genuine phone photos), but they are worth keeping so an
    // admin can look afterwards. Best-effort: never let it affect the response.
    // A photo with no EXIF date at all is worth recording too. It is NOT grounds to
    // refuse — share sheets strip EXIF and PNG has no such field, so honest uploads
    // land here — but a wallet whose photos never carry one is a pattern an admin
    // should be able to see.
    const reasons = [];
    if (readingFlag) reasons.push(readingFlag);
    if (v.nearZero) reasons.push(v.nearZero);
    if (v.suddenFall) reasons.push(v.suddenFall);
    reasons.push(...sybilFlags, ...deviceFlags);
    // The app's own text recognition is weaker than the server's: when the server
    // found the reading on the photo, the app's "not in the photo" / "unreadable"
    // is a false alarm (a faint display, the owner on 6 December), and so is "number
    // not confirmed" when the server read the number. Its other reasons stay.
    if (req.body.clientFlagged) {
      const serverSawIt = !!rcResult?.ok;
      const own = String(req.body.flagReason || "").split(",").map((x) => x.trim()).filter(Boolean)
        .filter((x) => !(serverSawIt && (x === "reading_not_in_photo" || x === "photo_unreadable")))
        .filter((x) => !(numberSeen && x === "meter_not_confirmed"));
      if (own.length) reasons.push(own.join(","));
      else if (!req.body.flagReason) reasons.push("client checks were inconclusive");
    }
    if (photo?.exif && !photo.exif.hasExif) reasons.push("photo carried no EXIF capture date");
    // Worth seeing: the figure paid on was a sum, and the photo could only vouch for
    // one of its parts. Not a refusal — it is the normal shape of a double-tariff
    // meter — but the part that is NOT in the photo rests on the submitter's word.
    // Only when the server's photo check did NOT find a register on the photo (the
    // owner, 8 December: "as little noise as possible" — it flagged every reading of
    // every double-tariff meter). The rules that keep the unseen register honest
    // still run on every reading: it may only count up, and the two take turns on
    // the photo ("register N was due" is still flagged).
    if (registers.length > 1 && !rcResult?.ok) {
      reasons.push(`total of ${registers.length} tariff registers (${registers.join(" + ")})`
        + (photo?.ocrMatched ? `, photo matched ${photo.ocrMatched}` : ""));
    }
    if (reasons.length) {
      try { store.addFlag(recordId, req.body.address, reasons.join(" · ")); }
      catch (e) { console.error("[/reward] could not record flag:", e?.message || e); }
    }
    // One line per outcome, so the log shows every payout (and every reading
    // recorded without one) — it used to show only automatic ones.
    console.log(`[payout:photo] ${shortAddr(req.body.address)} ${recordOnly ? `recorded, no reward (${v.noReward})` : `+${pay.amount} B3TR (${txid})`} · ${v.usage} kWh${reasons.length ? " · flagged" : ""}`);
    if (recordOnly) {
      return res.json({ txid: null, amount: 0, fullAmount: 0, recorded: true, reason: v.noReward || "recorded, no reward this time", usage: v.usage,
        // Nothing was paid, so nothing counts as saved (also when the wallet check held it to 0).
        ...savingOf({ utility: req.body.utility, usage: v.usage, days: v.days, noImpact: true, firstReading: !!v.firstReading, perDay: v.perDay }), flagged: reasons.length > 0, pending: false });
    }
    res.json({ txid, amount: pay.amount, fullAmount: v.amount, factor: pay.factor, flagged: reasons.length > 0, usage: v.usage, ...savingOf({ utility: req.body.utility, usage: v.usage, days: v.days, noImpact: !!(v.firstReading || v.nearZero), perDay: v.perDay }), pending: payoutPending(txid) });
  } catch (e) {
    console.error("[/reward]", scrub(e?.message || e));
    if (!res.headersSent) {
      res.status(502).json({ error: committed
        ? "the reward was sent, but recording it hit a problem — check your wallet before trying again"
        : e?.public ? e.message : "the payout couldn't be completed — nothing was used up, please try again later" });
    }
  } finally {
    // Release the photo reservation if we didn't actually pay, so a failed payout
    // doesn't permanently burn the user's photo.
    if (!committed && photo?.ok) photo.unreserve();
    if (!committed && guard?.release) await guard.release();
    if (!committed) for (const u of deviceUndo) u();
    // Not recorded here: the journal check settles it from the chain.
    if (!committed && signed.txid) activeTx.delete(signed.txid);
    if (counted) payoutsInFlight--;
    inFlight.delete(lockKey);
  }
});

// ── Eco-mode bonus (ended) ───────────────────────────────────────────────────
// A photo of an appliance on its eco setting paid a fixed amount without a metered
// kWh behind it. Every reward now comes from metered savings, so the route only
// says so, for an app version that still offers it.
app.post("/eco-action", (req, res) => {
  res.status(410).json({ error: "the eco bonus has ended — rewards now come from the electricity you save, measured on your meter" });
});

// Wake-up call for a server that sleeps between requests (free plan): a scheduled
// GitHub workflow calls this every hour, and the Powerfox pull runs. No secret is
// needed — it only starts work the server would do on its own, at most once every
// ten minutes.
let lastCronTick = 0;
app.get("/cron/tick", async (req, res) => {
  if (Date.now() - lastCronTick < 10 * 60 * 1000) return res.json({ ok: true, skipped: "ran recently" });
  // A tick while the store isn't ready does nothing — don't let it hold off the
  // next one for ten minutes.
  if (!store.ready()) return res.status(503).json({ ok: false, error: notReadyMessage() });
  lastCronTick = Date.now();
  const pulled = await powerfoxTick("cron").catch(() => 0);
  const tibber = await tibberTick("cron").catch(() => 0);
  const mojelektro = await mojElektroTick("cron").catch(() => 0);
  // And settle every reader's reading that is still unpaid. A payout tried on
  // arrival can miss (the server busy, the chain slow, a restart mid-way) and
  // otherwise waited for the reader's NEXT push, half a day later, while the app
  // said "this happens by itself". autoSettle pays only a reading newer than the
  // last payout, after the cooldown, through every usual check.
  let settled = 0;
  if (!autoTickBusy) {
    autoTickBusy = true;
    try {
      for (const link of store.allMeterLinks()) {
        const r = await autoSettle(link, "cron").catch(() => null);
        if (r?.ok) settled++;
      }
    } finally { autoTickBusy = false; }
  }
  res.json({ ok: true, powerfox: pulled, tibber, mojelektro, settled });
});

const INGEST_MIN_INTERVAL_MS = Number(process.env.INGEST_MIN_INTERVAL_MS ?? 15000);
const lastIngestAt = new Map();   // device token -> last accepted push

// The endpoint a reader posts to. Token-authed (the token IS the secret binding to
// a wallet) — deliberately no wallet cert, since an unattended device can't sign.
app.post("/meter-ingest", (req, res) => {
  // Before anything else. A store that failed to load its durable state looks
  // exactly like a store with no devices in it, so without this check every reader
  // on earth is told "unknown device token" — the one message that sends its owner
  // off to re-pair a device that was never the problem.
  if (!store.loaded()) {
    return res.status(503).json({ error: "service is warming up — please try again in a moment" });
  }
  const token = String(req.body.token || "");
  const link = store.getMeterLink(token);
  if (!link) return res.status(401).json({ error: "unknown device token" });
  const reading = Number(req.body.reading);
  if (!Number.isFinite(reading) || reading < 0) return res.status(400).json({ error: "invalid reading" });
  // Every push is a save. Readers push every few minutes at most (the bridge's
  // floor is 60 s); a device token pushing faster is a script, and is told to
  // wait. The bridge and Home Assistant retry a 429 after 20 s, so an honest
  // double push still lands.
  {
    const now = Date.now(), prev = lastIngestAt.get(token) || 0;
    if (INGEST_MIN_INTERVAL_MS > 0 && now - prev < INGEST_MIN_INTERVAL_MS) {
      res.set("Retry-After", String(Math.ceil((INGEST_MIN_INTERVAL_MS - (now - prev)) / 1000)));
      return res.status(429).json({ error: "readings are coming in too fast — at most one every 15 seconds per device" });
    }
    lastIngestAt.set(token, now);
    if (lastIngestAt.size > 20000) for (const [k, t] of lastIngestAt) if (now - t > INGEST_MIN_INTERVAL_MS) lastIngestAt.delete(k);
  }
  store.setLinkReading(link.address, {
    reading,
    meterNo: String(req.body.meterNo || link.meterNo || "").trim() || null,
    at: Date.now(),
    source: "push",
    // Which bridge version sent it, and on what system, so the app can tell the
    // owner of an old one to update it (helperStatus) and an admin can see it.
    ...clientOf(req),
  });
  // When a reading can next be paid. The free-plan server sleeps between pushes,
  // so a reading that arrives during the cooldown is only paid when the NEXT one
  // arrives — the reader uses this to send that one as soon as it can count.
  const now = Date.now();
  const last = store.getCooldown(`${String(link.address).toLowerCase()}:${pickUtility(link.utility)}`);
  // The cooldown, and a new calendar day (config.js nextReadingAt).
  const payableNow = !last || nextReadingAt(last) <= now;
  res.json({ ok: true, nextAt: payableNow ? nextReadingAt(now) : nextReadingAt(last) });
  // Pay it now, rather than waiting for the owner to open the app and tap. After
  // the response: a reader (or Home Assistant, with a 20 s timeout) shouldn't wait
  // for a transaction receipt. Cooldown, staleness and every other rule apply as
  // for a tap in the app; a reading that isn't payable yet is simply kept.
  if (AUTO_CLAIM_ON_PUSH) setImmediate(() => { autoSettle(link, "push").catch(() => {}); });
});

// ── Photoless payout from an ingested reading (Step 2, beta) ─────────────────
// Pay out from an automatically-received meter reading — no photo. The trust
// anchor shifts from photo-authenticity to (a) the device-token→wallet binding
// that produced the reading and (b) an already-established meter baseline: the
// meter must first be registered + baselined by a normal photo submission (which
// binds meterNo→wallet and records the last reading). After that, pushes/syncs
// can pay automatically. Reuses validateSubmission, so the same cooldown,
// monotonicity, plausibility bounds and per-payout cap all still apply.
const METER_MAX_AGE_MS = Number(process.env.METER_MAX_AGE_MS || 48 * 60 * 60 * 1000);
// A source that reports a day late (MojElektro) carries the meter's own time, and its
// newest total can be two days old before the next one is published. Its payout is
// measured to that time, so an older reading isn't overpaid; it gets four days.
const tooOld = (latest) => Date.now() - (latest.at || 0) > (latest.meterTime ? Math.max(METER_MAX_AGE_MS, 4 * 86400000) : METER_MAX_AGE_MS);
// The repeat photo for automatic readings: AUTO_PHOTO_EVERY_MS, config.js.
// The repeat photo is for readers that push their own numbers (a P1 reader, Home
// Assistant, a script): only a token stands behind them. Powerfox, Tibber and
// MojElektro readings come from those companies' own systems, so they need no
// repeat photo (owner's choice, 2026-11-18). The first photo, which sets the
// meter's starting point, is still needed for every source.
const photoRuleApplies = (source) => AUTO_PHOTO_EVERY_MS > 0 && !CLOUD_SOURCES.has(String(source || ""));
// The meter this wallet's own reader reports for, when that reader is held to the
// photo rule (not a cloud source): the meter a check photo can be taken of. Such a
// reader sends the moment the cooldown ends (nextAt), so a photo always fell inside
// it and was refused (the owner, 18 December). → lower-case meter number, or null.
function checkPhotoMeter(address, utility) {
  const link = store.getLinkByAddress(address);
  if (!link?.meterNo || pickUtility(link.utility) !== pickUtility(utility)) return null;
  return photoRuleApplies(store.getLinkReading(address)?.source || link.source) ? String(link.meterNo).toLowerCase() : null;
}

// When this wallet's automatic payouts pause until the next photo (null: no limit, or
// no photo-proven reading yet).
function photoDueAt(address) {
  const link = store.getLinkByAddress(address);
  if (!link?.meterNo) return null;
  const utility = pickUtility(link.utility), key = String(link.meterNo).toLowerCase();
  const owed = store.photoOwed(utility, key);
  if (owed != null) return owed;
  if (!photoRuleApplies(store.getLinkReading(address)?.source || link.source)) return null;
  const shot = store.photoAt(utility, key);
  return shot == null ? null : shot + AUTO_PHOTO_EVERY_MS;
}

// A repeat photo catches a reader that reported too MUCH (the photo can't be lower
// than what was paid), but not one that reported too little: a script pushing
// "a little less than the real meter" every day is paid a saving that never
// happened, and the next photo just shows a high reading that pays nothing. So
// each photo is held against the reader's last reading: when the real meter is
// further ahead than a household could plausibly have used since then (half the
// utility's plausible daily maximum, plus one unit), the meter is flagged and its
// automatic payouts stop until an admin resolves the flag. Readings from a
// company's own system (Powerfox, Tibber, MojElektro) aren't held to it.
function readerGap({ address, utility, meterNo, reading, at = Date.now() }) {
  const link = store.getLinkByAddress(address);
  const latest = store.getLinkReading(address);
  if (!link?.meterNo || !latest || CLOUD_SOURCES.has(String(latest.source || ""))) return null;
  if (String(link.meterNo).toLowerCase() !== String(meterNo).trim().toLowerCase()) return null;
  if (link.utility && pickUtility(link.utility) !== pickUtility(utility)) return null;
  const readerValue = Number(latest.reading), photoValue = Number(reading);
  if (!Number.isFinite(readerValue) || !Number.isFinite(photoValue)) return null;
  const days = Math.max(0, at - (Number(latest.at) || at)) / 86400000;
  const perDay = (USAGE_BOUNDS[pickUtility(utility)]?.[1] ?? 0) / 2;
  const allowed = 1 + perDay * days;
  const ahead = +(photoValue - readerValue).toFixed(3);
  return ahead > allowed ? { ahead, allowed: +allowed.toFixed(3), readerValue, photoValue, source: latest.source || "reader" } : null;
}
function holdReaderAfterPhoto({ address, utility, meterNo, reading }) {
  const gap = readerGap({ address, utility, meterNo, reading });
  if (!gap) return null;
  const mk = String(meterNo).trim().toLowerCase(), u = pickUtility(utility);
  store.addFlag(`reader-gap-${String(address).toLowerCase().slice(2, 10)}-${Date.now()}`, address,
    `photo ${gap.photoValue} is ${gap.ahead} ${UNITS[u] || ""} ahead of the reader's last reading ${gap.readerValue} (${gap.source}; more than ${gap.allowed} could be used since) — automatic payouts paused until this flag is resolved`,
    { hold: { utility: u, meterNo: mk } });
  return gap;
}

// Core settle logic shared by the manual endpoint (Step 2) and the scheduled
// auto-submit (Step 3). Returns { ok, ... } or { ok:false, code, error }; it does
// NOT do ban/captcha/cert — the caller owns request-level auth. All the reward
// rules still come from validateSubmission (cooldown, monotonicity, bounds, cap).
async function settleMeterReading({ address, utility = "electric", meterNo }) {
  const addr = String(address);
  utility = pickUtility(utility);
  // Bind to the PAIRED device: the reading came from this device, so it must settle
  // against the meter/utility the device was paired for — not arbitrary body values.
  // Otherwise one pushed number could be settled against several utilities/meters.
  const link = store.getLinkByAddress(addr);
  if (link?.meterNo) meterNo = link.meterNo;
  if (link?.utility) {
    if (!isEnabledUtility(link.utility)) return { ok: false, code: 400, error: "this utility isn't available" };
    utility = link.utility;
  }
  meterNo = sameMeterSpelling(utility, meterNo, addr);
  if (!meterNo) return { ok: false, code: 400, error: "register your meter number first" };
  // Without a paired device (a reading from a source that has none), the meter number comes from the
  // request — so it must be one this wallet already owns. Otherwise the one reading
  // could be settled against any meter that happens to have no owner recorded.
  if ((!link || !link.meterNo) && String(store.meterOwner(utility, meterNo.toLowerCase()) || "").toLowerCase() !== addr.toLowerCase()) {
    return { ok: false, code: 403, error: "this meter isn't registered to your wallet — submit one photo reading for it first" };
  }

  const latest = store.getLinkReading(addr);
  if (!latest || !Number.isFinite(Number(latest.reading))) {
    return { ok: false, code: 400, error: "no automatic reading yet — pair a device or connect a source first" };
  }
  if (tooOld(latest)) {
    return { ok: false, code: 400, error: "the automatic reading is stale — refresh your reader/source, then try again" };
  }
  if (store.photoOwed(utility, meterNo.toLowerCase()) != null) {
    return { ok: false, code: 400, needsPhoto: true, error: "take one photo of your meter first — its starting point was set without one" };
  }
  if (store.readerHold(utility, meterNo.toLowerCase())) {
    return { ok: false, code: 400, held: true, error: "automatic payouts are paused while we check your meter: your last photo showed it further ahead than your reader reported" };
  }
  if (photoRuleApplies(latest.source)) {
    const mk = meterNo.toLowerCase();
    const shot = store.photoAt(utility, mk);
    // Meters paid before this rule existed start their clock now.
    if (shot == null) store.setPhotoAt(utility, mk);
    else if (Date.now() - shot > AUTO_PHOTO_EVERY_MS) {
      return { ok: false, code: 400, needsPhoto: true, error: `automatic payouts are paused until you take one photo of your meter — once every ${Math.round(AUTO_PHOTO_EVERY_MS / 86400000)} days keeps them going` };
    }
  }
  // The auto path never sets the FIRST reading, so a device can't invent a meter
  // or its starting value — a photo submission must have set the baseline first.
  if (store.lastReading(utility, meterNo.toLowerCase()) == null) {
    return { ok: false, code: 400, error: "submit one photo reading first to set this meter's baseline — then automatic readings pay out" };
  }

  // Measured to when the reading was TAKEN, for every source — not to when it is
  // settled. A reading kept through the cooldown and settled hours later (on a
  // tap, a tick, the next push) was measured to "now": usage of one hour against a
  // target of twenty, a saving of several kWh that never happened. The reader's
  // own time for Powerfox/Tibber/MojElektro, the arrival time for a push.
  const v = validateSubmission({ utility, reading: Number(latest.reading), meterNo, address: addr },
    Number.isFinite(Number(latest.at)) && Number(latest.at) > 0 ? { readAt: Number(latest.at) } : {});
  if (!v.ok) return { ok: false, code: 400, error: v.error };

  const lockKey = `${addr.toLowerCase()}:${utility}`;
  if (inFlight.has(lockKey)) return { ok: false, code: 429, error: "a submission for this meter is already processing" };
  if (store.openPayoutFor(utility, meterNo.toLowerCase())) return { ok: false, code: 409, error: openPayoutMessage };
  inFlight.add(lockKey);
  let guard = null, paid = false, counted = false;
  const signed = {};
  try {
    // As in /reward: a reading that saves nothing is recorded without a payout.
    const full = await walletCappedAmount(addr, utility, v.amount);
    const recordOnly = !(full > 0);
    const pay = recordOnly ? { amount: 0, factor: null } : await scaledAmount(full);
    if (pay.error) return { ok: false, code: 503, error: pay.error };
    if (shuttingDown || !store.ready()) return { ok: false, code: 503, error: shuttingDown ? "the server is restarting — nothing was used up, please try again in a minute" : notReadyMessage() };
    payoutsInFlight++; counted = true;
    guard = await guardPayout(meterPayoutKeys(addr, utility, meterNo, latest.reading));
    if (guard.error) { const g = guard; guard = null; return { ok: false, code: g.code, error: g.error }; }
    const txid = recordOnly ? null : await distributeReward({
      utility, meterNo,
      reading:  Number(latest.reading),
      prevRead: v.prev,
      usage:    v.usage,
      days:     v.days,
      perDay:   v.perDay,
      amount:   pay.amount,
      receiver: addr,
      // "push" for a reader, "powerfox"/"tibber" for a cloud source; no photo either way.
      source:   latest.source || "reader",
      noImpact: !!(v.firstReading || v.nearZero),
      onSigned: journalOnSigned({ addr: addr.toLowerCase(), utility, meterKey: meterNo.toLowerCase(), reading: Number(latest.reading),
        readAt: Number(latest.at) || null, amount: pay.amount, full: v.amount, source: latest.source || "reader" }, signed),
    });
    paid = true;
    v.markPaid();
    store.noteReading(addr, { paid: !recordOnly, first: !!v.firstReading });
    if (!recordOnly) recordPayout(v.amount);
    if (v.nearZero) { try { store.addFlag(txid || `rec-${addr.toLowerCase().slice(2, 10)}-${Date.now()}`, addr, `${v.nearZero} (reader)`); } catch {} }
    if (v.suddenFall) { try { store.addFlag(`fall-${addr.toLowerCase().slice(2, 10)}-${Date.now()}`, addr, `${v.suddenFall} (reader)`); } catch {} }
    // This pairing has now produced a real payout, which means its readings and the
    // stored baseline are on the same scale. That closes /meter/rebaseline: the
    // escape hatch exists for a starting point that was never comparable, not for
    // one that has already been used to pay.
    store.markAutoPaid(utility, meterNo.toLowerCase());
    // Read the link again: it may have been unpaired while the payout ran, and
    // writing back the copy from before would bring a revoked device token back.
    const cur = link?.token ? store.getMeterLink(link.token) : null;
    if (cur) store.setMeterLink(link.token, { ...cur, autoPaidAt: Date.now(), lastPayout: { amount: pay.amount, txid, at: Date.now(), reading: Number(latest.reading) } });
    journalApplied(txid);
    await store.flush(); // durable before returning, so a crash can't replay this reading
    await guard.commit();
    return { ok: true, txid, amount: pay.amount, fullAmount: recordOnly ? 0 : v.amount, factor: pay.factor, usage: v.usage, ...savingOf({ utility, usage: v.usage, days: v.days, noImpact: recordOnly || !!(v.firstReading || v.nearZero), firstReading: !!v.firstReading, perDay: v.perDay }), reading: Number(latest.reading), source: latest.source || "meter",
      pending: txid ? payoutPending(txid) : false, ...(recordOnly ? { recorded: true, reason: v.noReward || "recorded, no reward this time" } : {}) };
  } catch (e) {
    // Once paid, a throw in the bookkeeping after it must not reach the caller as
    // "nothing was used up": the reward went out and the reading is spent.
    if (!paid) throw e;
    console.error("[settle] paid, but recording it failed:", scrub(e?.message || e));
    return { ok: false, code: 502, committed: true, error: "the reward was sent, but recording it hit a problem — check your wallet before trying again" };
  } finally {
    if (!paid && guard?.release) await guard.release();
    if (!paid && signed.txid) activeTx.delete(signed.txid);
    if (counted) payoutsInFlight--;
    inFlight.delete(lockKey);
  }
}

app.post("/reward-from-meter", async (req, res) => {
  if (!isAddr(req.body.address)) return res.status(400).json({ error: "invalid wallet address" });
  if (banned(req.body.address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
  { const pre = checkBoundCert(req); if (!pre.ok) return res.status(pre.code).json({ error: pre.error }); }
  res.locals.signedBy = req.body.address;
  { const pb = await passBlock(req.body.address); if (pb) return res.status(403).json({ error: pb, needsPass: true }); }
  if (!store.ready()) return res.status(503).json({ error: notReadyMessage() });
  if (captchaEnabled()) {
    const cap = await verifyCaptcha(req.body.captchaToken, req.clientIp);
    if (!cap.ok) return res.status(403).json({ error: cap.error });
  }
  const address = String(req.body.address || "");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
  {
    const c = await requireBoundCert(req, ["confirm automatic meter submission"]);
    if (!c.ok) return res.status(c.code).json({ error: c.error });
  }
  try {
    const r = await settleMeterReading({ address, utility: String(req.body.utility || "electric"), meterNo: req.body.meterNo });
    if (!r.ok) return res.status(r.code || 400).json({ error: r.error, ...(r.needsPhoto ? { needsPhoto: true } : {}), ...(r.held ? { held: true } : {}) });
    console.log(`[payout:${r.source || "reader"}] ${shortAddr(address)} ${r.recorded ? `recorded, no reward (${r.reason})` : `+${r.amount} B3TR (${r.txid})`} · ${r.usage} kWh`);
    res.json({ txid: r.txid, amount: r.amount, usage: r.usage, days: r.days, savedKwh: r.savedKwh, reading: r.reading, source: r.source, pending: !!r.pending, ...(r.recorded ? { recorded: true, reason: r.reason } : {}) });
  } catch (e) {
    console.error("[/reward-from-meter]", e?.message || e);
    res.status(502).json({ error: e?.public ? e.message : "the payout couldn't be completed — nothing was used up, please try again later" });
  }
});

// ── Correcting a starting point that was never comparable ────────────────────
// A Dutch double-tariff meter keeps two registers — 1.8.1 (low) and 1.8.2 (normal) —
// and shows them in turn. A photo can only capture one of them; a P1 reader reports
// their sum, which is the physically correct total. So the photo baseline and every
// automatic reading after it are on different scales, the first claim looks like
// thousands of kWh of usage, and it is refused as implausible. Correctly refused, and
// permanently stuck: nothing the owner can do makes the two numbers comparable.
//
// This lets them say once: take what my reader reports now as the starting point.
//
// Deliberately NOT time-limited. The bound that means something is "before this
// pairing has ever been paid", not a clock. A clock locks out exactly the person who
// went away to find out what went wrong, and it buys no safety: the new baseline
// always comes from the device itself, so it can never make a later delta smaller
// than the truth. Anyone who wants smaller deltas has to make the device lie, which
// this endpoint neither enables nor prevents. Pays nothing, and is recorded as a flag
// so it stays reviewable afterwards.
app.post("/meter/rebaseline", async (req, res) => {
  if (banned(req.body.address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
  if (!store.loaded()) return res.status(503).json({ error: notReadyMessage() });
  const address = String(req.body.address || "");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
  if (!store.getLinkByAddress(address)) return res.status(400).json({ error: "no reader paired — set up automatic readings first" });
  {
    const c = await requireBoundCert(req, ["confirm starting point correction"]);
    if (!c.ok) return res.status(c.code).json({ error: c.error });
  }

  const link = store.getLinkByAddress(address);
  if (!link) return res.status(400).json({ error: "no reader paired — set up automatic readings first" });
  if (link.autoPaidAt) {
    return res.status(409).json({ error: "this reader has already paid out once, so its starting point is settled" });
  }

  const utility = pickUtility(link.utility);
  const meterNo = sameMeterSpelling(utility, link.meterNo || req.body.meterNo, address);
  if (!meterNo) return res.status(400).json({ error: "register your meter number first" });

  const latest = store.getLinkReading(address);
  const reading = Number(latest?.reading);
  if (!Number.isFinite(reading)) {
    return res.status(400).json({ error: "no automatic reading yet — start your reader first" });
  }
  if (tooOld(latest)) {
    return res.status(400).json({ error: "the automatic reading is stale — refresh your reader, then try again" });
  }

  const key = meterNo.toLowerCase();
  // Only the meter's owner may move its starting point.
  const owner = store.meterOwner(utility, key);
  if (owner && owner !== address.toLowerCase()) {
    return res.status(403).json({ error: "this meter is registered to another wallet" });
  }
  // Once per meter. Each rebaseline wipes the usage since the last payout, so an
  // unlimited one turns every photo after it into a near-zero-usage maximum payout.
  if (store.autoPaidAt(utility, key)) {
    return res.status(409).json({ error: "this reader has already paid out once, so its starting point is settled" });
  }
  if (store.rebasedAt(utility, key)) {
    return res.status(409).json({ error: "this meter's starting point has already been corrected once — ask an admin if it is wrong again" });
  }
  const prev = store.lastReading(utility, key);
  // The photo baseline stays required. The automatic path must never be able to
  // invent a meter or a starting value out of nothing — only to correct the scale of
  // a starting point a photo already established.
  if (prev == null) {
    return res.status(400).json({ error: "submit one photo reading first to set this meter's baseline" });
  }
  if (reading < prev) {
    return res.status(400).json({ error: `your reader reports ${reading}, below the current starting point of ${prev} — a meter total cannot run backwards` });
  }

  // setLastReading also stamps the time, so the next submission's span is measured
  // from now rather than from a photo that may be weeks old.
  store.setLastReading(utility, key, reading, Number.isFinite(Number(latest.at)) && Number(latest.at) > 0 ? Math.min(Number(latest.at), Date.now()) : Date.now());
  store.markRebased(utility, key, { from: prev, to: reading, by: address.toLowerCase() });
  // No photo stands behind this starting point: the next automatic payout waits for
  // one, for every source (store.photoOwed).
  store.owePhoto(utility, key);
  const { token, ...rest } = link;
  store.setMeterLink(token, { ...rest, rebasedAt: Date.now(), rebasedFrom: prev, rebasedTo: reading });
  store.addFlag(
    `rebase-${address.toLowerCase().slice(2, 10)}-${Date.now()}`,
    address,
    `starting point moved ${prev} → ${reading} ${UNITS[utility] || ""} (${utility}, meter ${meterNo}) at the owner's request`,
  );
  await store.flush();
  res.json({ ok: true, from: prev, to: reading, utility, meterNo, unit: UNITS[utility] || "" });
});

// ── Correcting a photo baseline that only ever covered one tariff register ───
// The same mismatch as /meter/rebaseline, reached from the other side. Someone who
// has been photographing 1.8.1 has a baseline that counts one tariff; the moment they
// start entering the total of both — which is their real consumption, and what a
// reader reports — the step is thousands of kWh and every claim is refused.
//
// Kept OUT of /reward deliberately. That endpoint pays, and a non-paying branch
// threaded through it is how a payout path acquires a way to skip validation. This
// one runs the identical photo proof (real image, fresh, not reused, OCR must find a
// register on it) and then only moves the starting point.
//
// Once per meter, ever. It cannot lower a baseline, it pays nothing, and it is
// recorded both as durable state and as a flag.
app.post("/meter/fix-basis", async (req, res) => {
  if (banned(req.body.address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
  if (!store.loaded()) return res.status(503).json({ error: notReadyMessage() });

  const address = String(req.body.address || "");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
  // It runs the same paid photo checks as a payout, so the same people only.
  { const pb = await passBlock(address); if (pb) return res.status(403).json({ error: pb, needsPass: true }); }
  {
    const c = await requireBoundCert(req, ["reconcile tariff registers", `Meter: ${req.body.meterNo}`]);
    if (!c.ok) return res.status(c.code).json({ error: c.error });
  }

  const utility = pickUtility(req.body.utility);
  const meterNo = sameMeterSpelling(utility, req.body.meterNo, address);
  if (!meterNo) return res.status(400).json({ error: "meter number is required" });
  const meterKey = meterNo.toLowerCase();

  // Same ownership rule as a payout: one physical meter belongs to one wallet.
  const owner = store.meterOwner(utility, meterKey);
  if (owner && owner !== address.toLowerCase()) {
    return res.status(403).json({ error: "this meter is registered to another wallet" });
  }
  if (store.basisFixedAt(utility, meterKey)) {
    return res.status(409).json({ error: "this meter's registers have already been reconciled once" });
  }

  const registers = Array.isArray(req.body.registers)
    ? req.body.registers.map(Number).filter((n) => Number.isFinite(n) && n >= 0)
    : [];
  if (registers.length < 2 || registers.length > 4 || registers.length !== req.body.registers.length) {
    return res.status(400).json({ error: "give the value of each tariff register on your meter" });
  }
  const total = +registers.reduce((a, b) => a + b, 0).toFixed(3);

  const prev = store.lastReading(utility, meterKey);
  if (prev == null) {
    return res.status(400).json({ error: "this meter has no starting point yet — submit a normal photo reading instead" });
  }
  if (total <= prev) {
    return res.status(400).json({ error: `the registers add up to ${total}, which is not above the current starting point of ${prev} — nothing to reconcile` });
  }

  { const busy = photoCheckBudget(address); if (busy) return res.status(429).json({ error: busy }); }
  // The same lock a payout takes: a payout running meanwhile would write back the
  // single-register reading it read before this one raised it.
  const lockKey = `${address.toLowerCase()}:${utility}`;
  if (inFlight.has(lockKey)) return res.status(429).json({ error: "a submission for this meter is already processing" });
  inFlight.add(lockKey);
  let photo = null;
  try {
    // The photo carries the same weight as it does for a payout: it has to be a real,
    // fresh, unused image, and OCR (when on) has to find one of these registers on it.
    photo = await verifyPhoto({ imageBase64: req.body.photo, reading: total, registers, ocr: OCR_ENABLED, mime: req.body.photoMime });
    if (!photo.ok) return res.status(photo.unavailable ? 503 : 400).json({ error: photo.error });
    if (aiPhotoCheckEnabled()) {
      const auth = await checkPhotoAuthenticity(req.body.photo, photo.mime);
      if (!auth.ok) { photo.unreserve(); return res.status(auth.unavailable ? 503 : 400).json({ error: auth.unavailable ? auth.reason : `photo rejected: ${auth.reason}` }); }
    }
    // One of the registers has to be on the photo. Flag mode has nothing to flag
    // here — this moves a baseline, it pays nothing — so anything but "off" enforces.
    let rcResult = null;
    if (readingCheckMode(ocrEnabled()) !== "off") {
      const rc = await checkReadingOnPhoto({ imageBase64: req.body.photo, reading: total, registers, ocrImage });
      if (!rc.ok) { photo.unreserve(); return res.status(rc.unavailable ? 503 : 400).json({ error: rc.error }); }
      if (meterNoCheckMode() === "strict" && !meterNoOnPhoto(meterNo, rc.text) && !store.meterMark(utility, meterKey, "numberOk")) {
        photo.unreserve();
        return res.status(400).json({ error: numberMissing(meterNo) });
      }
      rcResult = rc;
    }
    // Same register rules as a payout: these become the values the next one is
    // held to, so they mustn't run backwards or skip the overdue register either.
    const rg = checkRegisters({ utility, meterNo: meterKey, registers, rc: rcResult, newCount: true });
    if (rg.error || rg.wrong) { photo.unreserve(); return res.status(400).json({ error: rg.error || rg.wrong.message }); }

    store.setLastReading(utility, meterKey, total);
    store.setPhotoAt(utility, meterKey);
    store.setMeterRegs(utility, meterKey, registers, rg.seen);
    // What was measured so far was one tariff: as the household's average it would
    // set a target far below what it really uses. It starts measuring again.
    store.clearUsage(utility, meterKey);
    store.setMeterMark(utility, meterKey, "single", false);
    store.bindMeter(utility, meterKey, address.toLowerCase());
    store.markBasisFixed(utility, meterKey, { from: prev, to: total, registers, addr: address.toLowerCase() });
    store.addFlag(
      `basis-${address.toLowerCase().slice(2, 10)}-${Date.now()}`,
      address,
      `tariff registers reconciled ${prev} → ${total} ${UNITS[utility] || ""} (${registers.join(" + ")}, ${utility}, meter ${meterNo})`,
    );
    await store.flush();
    res.json({ ok: true, from: prev, to: total, registers, utility, meterNo, unit: UNITS[utility] || "" });
  } catch (e) {
    if (photo?.ok) photo.unreserve();
    console.error("[/meter/fix-basis]", e?.message || e);
    res.status(500).json({ error: "could not reconcile this meter — nothing was changed, please try again" });
  } finally {
    inFlight.delete(lockKey);
  }
});

// ── Scheduled auto-submit (Step 3, opt-in) ───────────────────────────────────
// Fully hands-off: on a timer, walk every paired meter and submit its latest
// pushed reading automatically — no app, no per-submit signature (the device
// token, bound to the wallet at pairing time, is the authorisation). Opt-in via
// AUTO_SUBMIT_MS (ms between sweeps; min 60000). Off when unset.
//   • Only pays a reading that arrived AFTER the wallet's last payout, so the same
//     reading is never paid twice even if COOLDOWN_MS is 0 during testing.
//   • Everything else (baseline required, freshness, cooldown, bounds, cap) is
//     enforced by settleMeterReading, exactly like the manual path.
const AUTO_SUBMIT_MS = Number(process.env.AUTO_SUBMIT_MS || 0);
let autoTickBusy = false;
// The span an automatic payout waits for: the cooldown itself (20 h), owner's
// choice. A reader sends at the cooldown's end (nextAt); one a moment early is
// stored and the next hourly run of the bridge sends again.
const AUTO_MIN_SPAN_MS = Number(process.env.AUTO_MIN_SPAN_MS ?? COOLDOWN_MS);
// When an automatic reading counts again after the last recorded one at `prevAt`:
// the span, and a new calendar day (one reading a day, config.js).
const autoNextAt = (prevAt) => (ONE_READING_PER_DAY ? Math.max(prevAt + AUTO_MIN_SPAN_MS, nextDayStartAfter(prevAt)) : prevAt + AUTO_MIN_SPAN_MS);
function tooSoonAfterLast(latest, utility, meterNo) {
  const prevAt = store.lastReadingAt(utility, String(meterNo || "").toLowerCase()) || 0;
  // Newer than the last recorded reading (one already paid isn't "too soon"), but
  // before the span has run or on the same day.
  const at = Number(latest?.at);
  return !!(prevAt && at > prevAt && at < autoNextAt(prevAt));
}
// Settle a paired reader's latest reading without the owner tapping anything.
// Same gates as /reward-from-meter apart from the signature, which a device can't
// give: its token already binds the reading to the wallet.
async function autoSettle(link, why = "timer") {
  if (shuttingDown) return;
  if (!store.ready() || !link?.address) return null; // don't pay from a blank/half-loaded state
  const meterNo = String(link.meterNo || "").trim();
  if (!meterNo || banned(link.address)) return null;
  {
    // Refused quietly, every hour: a reader whose wallet stopped qualifying (no vote
    // last round) just stopped paying. Kept for the admin's wallet list.
    const pb = await passBlock(link.address);
    if (pb) { store.noteRefusal(link.address, `automatic reading not paid: ${pb}`); return null; }
  }
  const utility = pickUtility(link.utility);
  const latest = store.getLinkReading(link.address);
  if (!latest) return null;
  // Only a reading newer than the last one paid. A late source (MojElektro) carries
  // the meter's own time, a day or more behind the clock: it is compared with the
  // time of the meter's last recorded reading, not with when that was paid — or
  // every total arriving more than a day late was skipped.
  const lastPaid = latest.meterTime
    ? (store.lastReadingAt(utility, meterNo.toLowerCase()) || 0)
    : store.getCooldown(`${String(link.address).toLowerCase()}:${utility}`);
  if ((latest.at || 0) <= lastPaid) return null;
  // Only a reading that covers most of a day. Paid the moment the cooldown ended,
  // an automatic payout took whatever reading lay waiting: often one sent a few
  // hours after the last, while the fresh one came minutes later. That paid one
  // to five hours (pennies), then a day and a half capped at the maximum — a
  // saving lost every other day. A reading too soon after the last waits for a
  // newer one; the reader sends one when the cooldown ends (nextAt).
  if (tooSoonAfterLast(latest, utility, meterNo)) return null;
  try {
    const r = await settleMeterReading({ address: link.address, utility, meterNo });
    if (r.ok) console.log(`[auto-pay:${why}] ${shortAddr(link.address)} ${r.recorded ? `recorded, no reward (${r.reason})` : `+${r.amount} B3TR (${r.txid})`}`);
    else if (r.needsPhoto || r.held) store.noteRefusal(link.address, `automatic reading not paid: ${r.error}`);
    // A server-side refusal (storage, chain, journal) is worth a line; the ordinary
    // skips (cooldown, nothing new) are not.
    else if (r.code >= 409) console.warn(`[auto-pay:${why}] ${shortAddr(link.address)} not paid: ${r.error}`);
    // Non-ok results (cooldown / no baseline / budget) are normal skips, not errors.
    return r;
  } catch (e) {
    console.error(`[auto-pay:${why}]`, shortAddr(link.address), e?.message || e);
    return null;
  }
}

// Fetch every linked Powerfox account's reading (at most hourly per account) and
// settle it like a reader's push. Returns how many readings came in.
let powerfoxBusy = false;
async function powerfoxTick(why = "timer") {
  if (!powerfoxEnabled() || powerfoxBusy || !store.ready() || shuttingDown) return 0;
  powerfoxBusy = true;
  let n = 0;
  try {
    for (const acc of store.allPowerfox()) {
      if (why !== "force" && Date.now() - (acc.lastPullAt || 0) < 50 * 60 * 1000) continue;
      const link = acc.token ? store.getMeterLink(acc.token) : null;
      const creds = openCredentials(acc.cred);
      if (!link || !creds) {
        store.setPowerfox(acc.address, { ...acc, lastPullAt: Date.now(), lastError: "reconnect Powerfox in the app" });
        continue;
      }
      const r = await fetchPowerfoxReading(creds.user, creds.pass);
      const rec = { cred: acc.cred, acct: acc.acct, token: acc.token, linkedAt: acc.linkedAt, lastPullAt: Date.now(), lastError: r.ok ? (r.outdated ? "Powerfox reports an old reading — is the poweropti online?" : null) : r.error };
      store.setPowerfox(acc.address, rec);
      if (!r.ok || r.outdated) continue;
      store.setLinkReading(acc.address, { reading: r.reading, meterNo: link.meterNo || null, at: r.at, source: "powerfox" });
      n++;
      if (AUTO_CLAIM_ON_PUSH) await autoSettle({ token: acc.token, ...link }, "powerfox").catch(() => {});
    }
  } finally { powerfoxBusy = false; }
  return n;
}

// The same for Tibber accounts (tibber.js).
let tibberBusy = false;
async function tibberTick(why = "timer") {
  if (!powerfoxEnabled() || tibberBusy || !store.ready() || shuttingDown) return 0;
  tibberBusy = true;
  let n = 0;
  try {
    for (const acc of store.allTibber()) {
      if (why !== "force" && Date.now() - (acc.lastPullAt || 0) < 50 * 60 * 1000) continue;
      const link = acc.token ? store.getMeterLink(acc.token) : null;
      const creds = openCredentials(acc.cred);
      if (!link || !creds) {
        store.setTibber(acc.address, { ...acc, lastPullAt: Date.now(), lastError: "reconnect Tibber in the app" });
        continue;
      }
      let r = await fetchTibberReading(creds.pass);
      // The account may now point at another Pulse home. One home feeds one wallet:
      // a home another wallet has linked is not taken over here.
      if (r.ok && r.homeId !== acc.homeId && store.allTibber().some((x) => x.homeId === r.homeId && x.address !== acc.address)) {
        r = { ok: false, error: "this Tibber home is already connected to another wallet" };
      }
      store.setTibber(acc.address, { cred: acc.cred, token: acc.token, homeId: r.ok ? r.homeId : acc.homeId, linkedAt: acc.linkedAt, lastPullAt: Date.now(), lastError: r.ok ? null : r.error });
      if (!r.ok) continue;
      store.setLinkReading(acc.address, { reading: r.reading, meterNo: link.meterNo || null, at: r.at, source: "tibber" });
      n++;
      if (AUTO_CLAIM_ON_PUSH) await autoSettle({ token: acc.token, ...link }, "tibber").catch(() => {});
    }
  } finally { tibberBusy = false; }
  return n;
}
// The same for MojElektro accounts (mojelektro.js). A new daily total comes once a
// day, so every six hours is plenty.
let mojBusy = false;
async function mojElektroTick(why = "timer") {
  if (!mojElektroEnabled() || mojBusy || !store.ready() || shuttingDown) return 0;
  mojBusy = true;
  let n = 0;
  try {
    for (const acc of store.allMojElektro()) {
      if (why !== "force" && Date.now() - (acc.lastPullAt || 0) < 6 * 3600 * 1000) continue;
      const link = acc.token ? store.getMeterLink(acc.token) : null;
      const creds = openCredentials(acc.cred);
      if (!link || !creds) {
        store.setMojElektro(acc.address, { ...acc, lastPullAt: Date.now(), lastError: "reconnect MojElektro in the app" });
        continue;
      }
      const r = await fetchMojElektroReading(creds.pass, acc.usagePoint);
      store.setMojElektro(acc.address, { cred: acc.cred, usagePoint: acc.usagePoint, token: acc.token, linkedAt: acc.linkedAt, lastPullAt: Date.now(), lastError: r.ok ? null : r.error });
      if (!r.ok) continue;
      store.setLinkReading(acc.address, { reading: r.reading, meterNo: link.meterNo || null, at: r.at, source: "mojelektro", meterTime: true });
      n++;
      if (AUTO_CLAIM_ON_PUSH) await autoSettle({ token: acc.token, ...link }, "mojelektro").catch(() => {});
    }
  } finally { mojBusy = false; }
  return n;
}
setTimeout(() => { powerfoxTick().catch(() => {}); tibberTick().catch(() => {}); mojElektroTick().catch(() => {}); }, 45000).unref();
setInterval(() => { powerfoxTick().catch(() => {}); tibberTick().catch(() => {}); mojElektroTick().catch(() => {}); }, 15 * 60 * 1000).unref();

async function autoSubmitTick() {
  for (const link of store.allMeterLinks()) await autoSettle(link, "timer");
}
if (AUTO_SUBMIT_MS >= 60000) {
  setInterval(() => {
    if (autoTickBusy) return;
    autoTickBusy = true;
    autoSubmitTick().catch(() => {}).finally(() => { autoTickBusy = false; });
  }, AUTO_SUBMIT_MS);
  console.log(`[auto-submit] enabled — sweeping every ${Math.round(AUTO_SUBMIT_MS / 1000)}s`);
}

// ── Photo-archive retention sweep ────────────────────────────────────────────
// Auto-delete archived photos older than PHOTO_RETENTION_DAYS (default 30) so we
// never hoard users' personal photos. Runs hourly; no-op when the archive is off.
const PHOTO_RETENTION_DAYS = Number(process.env.PHOTO_RETENTION_DAYS || 30);
const PHOTO_RETENTION_MS = Math.max(0, PHOTO_RETENTION_DAYS) * 24 * 60 * 60 * 1000;
let sweepBusy = false;
async function photoRetentionSweep() {
  if (!photoStoreEnabled() || PHOTO_RETENTION_MS <= 0) return;
  const expired = store.expiredPhotos(PHOTO_RETENTION_MS);
  if (!expired.length) return;
  let gone = 0;
  for (const id of expired) {
    try { await deletePhoto(id); store.delPhoto(id); gone++; }
    catch (e) { console.error("[photo-retention]", id, e?.message || e); }
  }
  if (gone) console.log(`[photo-retention] deleted ${gone} photo(s) older than ${PHOTO_RETENTION_DAYS}d`);
}
if (PHOTO_RETENTION_MS > 0) {
  setInterval(() => {
    if (sweepBusy) return;
    sweepBusy = true;
    photoRetentionSweep().catch(() => {}).finally(() => { sweepBusy = false; });
  }, 60 * 60 * 1000);
}

// A number setting that doesn't read as a number turns its limit off without a
// word: COOLDOWN_MS="20h" is NaN, and every comparison with NaN is false, so the
// cooldown never applies. Refuse to start instead.
{
  const NUMERIC_ENV = ["COOLDOWN_MS", "MAX_REWARD", "MAX_PAYOUT_PER_SUBMISSION",
    "AUTO_PHOTO_EVERY_DAYS", "METER_MAX_AGE_MS", "DEVICE_MAX_WALLETS", "DEVICE_FP_FLAG",
    "PHOTO_MAX_AGE_DAYS", "AI_PHOTO_MIN_CONFIDENCE", "PHOTO_LIKENESS_REFUSE", "PHOTO_LIKENESS_FLAG",
    "CERT_MAX_AGE_MS", "OCR_DAILY_MAX", "OCR_DAILY_PER_IP", "BROADCAST_RETRY_MS", "REDIS_TIMEOUT_MS",
    "BUDGET_POOL_B3TR", "BUDGET_WAITING_B3TR", "PHOTO_BODIES_MAX", "PHOTO_CHECKS_PER_WALLET_DAY", "PHOTO_CHECKS_PER_DAY",
    "RECEIPT_WAIT_MS", "WALLET_CHECK_DAYS", "WALLET_FUNDER_FLAG", "FRUGAL_KWH_PER_DAY", "FRUGAL_B3TR_PER_DAY"];
  const bad = NUMERIC_ENV.filter((k) => String(process.env[k] ?? "").trim() !== "" && !Number.isFinite(Number(process.env[k])));
  if (bad.length) {
    console.error(`[boot] FATAL: these settings must be plain numbers: ${bad.map((k) => `${k}="${process.env[k]}"`).join(", ")}. Refusing to start.`);
    process.exit(1);
  }
  // "Mainnet" or "main-net" fell back to testnet contracts AND skipped every guard below.
  if (process.env.NETWORK && !["mainnet", "testnet"].includes(process.env.NETWORK)) {
    console.error(`[boot] FATAL: NETWORK must be "mainnet" or "testnet", not "${process.env.NETWORK}". Refusing to start.`);
    process.exit(1);
  }
}

// Mainnet safety guards — fail closed on the config foot-guns the audit flagged.
if (NETWORK === "mainnet") {
  if (!REQUIRE_CERT) {
    console.error("[boot] FATAL: NETWORK=mainnet requires REQUIRE_CERT=true (wallet-ownership proof). Refusing to start.");
    process.exit(1);
  }
  // Without durable storage the records of what was paid live in this process: a
  // restart, a wiped disk (Render's free plan, every deploy and every wake) or a
  // deploy's two overlapping processes each pay the same reading again.
  if (!store.isDurable()) {
    console.error("[boot] FATAL: NETWORK=mainnet needs durable storage — set both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN. Refusing to start.");
    process.exit(1);
  }
  // Without its own STATE_KEY, mainnet loads and writes the TESTNET state: every
  // tester's pass would earn real B3TR, and testnet readings would block mainnet
  // ones. The default key is testnet's, so it must be set, and say so.
  if (!/mainnet/i.test(process.env.STATE_KEY || "")) {
    console.error("[boot] FATAL: NETWORK=mainnet needs STATE_KEY set to a mainnet key (e.g. greenutilitylog:mainnet). Refusing to start.");
    process.exit(1);
  }
  // Without a reading check the reading is whatever was typed: yesterday's number
  // again is "no usage", the maximum, every day. Real B3TR needs the photo to say it.
  if (readingCheckMode(ocrEnabled()) !== "strict") {
    console.error("[boot] FATAL: NETWORK=mainnet needs the reading on the photo checked — set ANTHROPIC_API_KEY (or another OCR provider) and leave READING_CHECK unset or \"strict\". Refusing to start.");
    process.exit(1);
  }
  // Without a key every payout fails at the last step, after the photo checks have
  // run and been paid for; without its own admin list the two built-in addresses
  // would be the admins of real money.
  if (!hasDistributorKey && !DRY_RUN) {
    console.error("[boot] FATAL: NETWORK=mainnet needs the distributor key — set DISTRIBUTOR_PRIVATE_KEY (or DISTRIBUTOR_MNEMONIC). Refusing to start.");
    process.exit(1);
  }
  if (!String(process.env.ADMIN_WALLETS || "").trim()) {
    console.error("[boot] FATAL: NETWORK=mainnet needs ADMIN_WALLETS set to your own admin wallet address(es). Refusing to start.");
    process.exit(1);
  }
  if (DRY_RUN) {
    console.warn("[boot] WARNING: mainnet with DISTRIBUTOR_DRY_RUN on — nothing is sent, but readings and cooldowns are recorded as paid. Not an emergency stop: use PAYOUTS_PAUSED=true for that.");
  }
  // Both were warnings; docs/MAINNET.md has always called them required. Real
  // B3TR for a doctored or screen photo, or for a signature made on another site,
  // is not a risk to start with.
  if (!aiPhotoCheckEnabled()) {
    console.error("[boot] FATAL: NETWORK=mainnet needs the AI photo check — set ANTHROPIC_API_KEY. Without it doctored and screen photos are not refused. Refusing to start.");
    process.exit(1);
  }
  if (!String(process.env.CERT_DOMAINS || "").trim()) {
    console.error("[boot] FATAL: NETWORK=mainnet needs CERT_DOMAINS set to the app's domain (e.g. greenutilitylog.github.io) — otherwise a signature made on any website is accepted. Refusing to start.");
    process.exit(1);
  }
  // NODE_URL pointing at another network than NETWORK: calls to contract addresses
  // with no code there "succeed" and nothing is transferred, while every payout is
  // recorded as paid. The node's genesis block says which chain it is. Until it has
  // answered, no payout goes out (guardPayout); an unreachable node is asked again
  // every 30 s instead of being taken on trust.
  if (!DRY_RUN) {
    const MAINNET_GENESIS = "0x00000000851caf3cfdb6e899cf5958bfb1ac3413d346d43539627e6be7ec1b4a";
    chainConfirmed = false;
    const confirmChain = () => fetch(`${NODE_URL.replace(/\/$/, "")}/blocks/0`, { signal: AbortSignal.timeout(15000) })
      .then((r) => r.json())
      .then((b) => {
        if (String(b?.id || "").toLowerCase() !== MAINNET_GENESIS) {
          console.error(`[boot] FATAL: NETWORK=mainnet but the node at NODE_URL is on another chain (genesis ${b?.id}). Stopping.`);
          process.exit(1);
        }
        chainConfirmed = true;
        console.log("[boot] node confirmed on VeChain mainnet — payouts enabled.");
      })
      .catch((e) => {
        console.warn("[boot] could not read the node's genesis block to confirm it is mainnet — payouts wait, trying again in 30 s:", e?.message || e);
        setTimeout(confirmChain, 30000).unref?.();
      });
    confirmChain();
  }
  if (ALLOWED_ORIGINS.includes("*")) {
    console.warn("[boot] WARNING: mainnet with ALLOWED_ORIGIN='*' — lock it to your exact frontend origin.");
  }
}

// Collect each ended round's allocation into the pot (budget.js). Hourly, and once
// shortly after start so a service that slept through the round end catches up.
// Then move what landed outside the payout bucket into it (see budget.js).
const budgetHousekeeping = () => autoClaimAllocation()
  .catch((e) => console.warn("[budget] auto-claim:", e?.message || e))
  .then(() => autoMoveToRewardsPool())
  .catch((e) => console.warn("[budget] auto-move:", e?.message || e));
setTimeout(budgetHousekeeping, 30000).unref();
setInterval(budgetHousekeeping, 60 * 60 * 1000).unref();

// Payouts answered as "pending" (no receipt in time) are asked about again every
// minute (reward.js). One that never landed is flagged for the admin with the
// wallet and amount — the user's reading was used up without B3TR arriving.
setInterval(() => {
  recheckPendingPayouts(async ({ txid, receiver, amount, reverted }) => {
    const why = reverted ? "reverted on-chain" : "never landed (expired)";
    console.error(`[payout] ${txid} ${why} — ${receiver ? shortAddr(receiver) : "?"} was not paid ${amount ?? "?"} B3TR; check and compensate`);
    store.addFlag(`lost-${String(txid).slice(2, 12)}`, receiver || "", `payout ${why}: ${amount ?? "?"} B3TR not received (tx ${txid}) — the reading was used up; compensate or reset this meter's cooldown`);
    await store.flush().catch(() => {});
  }).catch(() => {});
}, 60 * 1000).unref();

// The payout journal: settle what a stopped process left behind, soon after boot
// and then every minute. JOURNAL_CHECK_MS is for the tests.
const JOURNAL_CHECK_MS = Math.max(1000, Number(process.env.JOURNAL_CHECK_MS || 60 * 1000));
setTimeout(() => { reconcilePayouts().catch(() => {}); }, Math.min(20000, JOURNAL_CHECK_MS)).unref();
setInterval(() => { reconcilePayouts().catch(() => {}); }, JOURNAL_CHECK_MS).unref();

// ── The route groups in their own files (routes/) ────────────────────────────
// Registered here, after everything they are handed is defined. What they share
// with the payout path (signatures, access, settling) stays in this file.
adminRoutes(app, {
  verifyAdmin, verifyAdminRead, sessionHash, ADMIN_SESSION_MS, ADMIN_USER_WALLETS,
  ROLES, accessMode, rolesRequired, banned, WALLET_FUNDER_FLAG, isAddr, shortAddr, scrub,
});
linkRoutes(app, {
  requireBoundCert, accessFirst, banned, shortAddr, notReadyMessage, autoSettle, AUTO_CLAIM_ON_PUSH,
});
accountRoutes(app, {
  requireBoundCert, checkBoundCert, accessMode, accessOk, rolesRequired, passBlock, gmStatus, isAdminWallet,
  knownDevice, withTimeout, autoNextAt, tooSoonAfterLast, checkPhotoMeter, photoDueAt, AUTO_CLAIM_ON_PUSH,
});
helpRoutes(app, {
  dailyCounter, accessMode, passBlock, gmStatus, isAdminWallet, knownDevice, banned, withTimeout, photoDueAt,
});

// Last in line: turns a thrown/rejected handler into a plain 500, without the
// error's text (which can carry node or provider internals) going to the client.
app.use((err, req, res, next) => {
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "request too large" });
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "invalid JSON" });
  // Other request errors body-parser raises (an unsupported charset or encoding, an
  // aborted upload) are the client's: answer their own 4xx, not a 500 with a stack.
  const status = Number(err?.status || err?.statusCode);
  if (status >= 400 && status < 500) { if (!res.headersSent) res.status(status).json({ error: "the request couldn't be read" }); return; }
  console.error(`[error] ${req.method} ${req.path}:`, err?.stack || err?.message || err);
  if (!res.headersSent) res.status(500).json({ error: "something went wrong on the server — please try again" });
});

// Testers carried over from testnet at go-live, once (carryover.js).
startCarryOver();

// ── Staying awake ─────────────────────────────────────────────────────────────
// On Render's free plan a service sleeps after 15 minutes without a request, and a
// sleeping server pulls no Powerfox/Tibber readings and pays no unpaid reading.
// GitHub's hourly wake-up (wake.yml) ran about three times a day, and the owner
// wants no outside service for it. So the server calls its own /cron/tick through
// its public address (Render sets RENDER_EXTERNAL_URL), every 11 minutes: that
// keeps it awake and settles what is due. One always-awake free service fits
// Render's 750 free hours a month, two don't: KEEP_AWAKE=off switches it off (the
// testnet service after go-live, docs/MAINNET.md).
const SELF_URL = String(process.env.RENDER_EXTERNAL_URL || "").trim().replace(/\/$/, "");
const KEEP_AWAKE = !/^(0|false|off|no)$/i.test(String(process.env.KEEP_AWAKE || "on").trim());
const KEEP_AWAKE_MS = Math.max(1000, Number(process.env.KEEP_AWAKE_MS || 11 * 60 * 1000));
if (KEEP_AWAKE && SELF_URL) {
  setInterval(() => {
    if (shuttingDown) return;
    fetch(`${SELF_URL}/cron/tick`, { signal: AbortSignal.timeout(120000) })
      .catch((e) => console.warn("[keep-awake] couldn't reach", SELF_URL, "—", e?.message || e));
  }, KEEP_AWAKE_MS).unref();
  console.log(`[keep-awake] calling ${SELF_URL}/cron/tick every ${Math.round(KEEP_AWAKE_MS / 60000)} min`);
}

// Express 5 hands a bind error (EADDRINUSE, EACCES) to this callback instead of
// throwing it: without the check the server logged "listening" and then exited 0,
// so a failed start looked like a clean one.
const server = app.listen(PORT, (err) => {
  if (err) {
    console.error(`[boot] could not listen on :${PORT} — ${err.code || err.message}`);
    process.exit(1);
  }
  console.log(`Reward distributor listening on :${PORT} (${NETWORK})`);
  // After the store has had a chance to load — grandfathering off an unread store
  // would issue passes against empty state and then persist that over the real data.
  setTimeout(backfillPasses, 2000).unref?.();
});
// A request has two minutes to arrive in full (Node's default is five): a body
// dripped in a byte at a time held a photo slot for all of that.
server.requestTimeout = 120000;

// Graceful shutdown: a redeploy/scale-down sends SIGTERM. Flush any debounced
// anti-farming state (cooldowns, burnt photo hashes, baselines) before exiting so a
// just-committed payout can't be replayed after the restart. Guarded against double
// invocation and a hard 5s cap so we never hang the platform's shutdown.
// From the signal on no new payout starts (requests get 503, timers stop), the
// ones under way can finish and are saved once more after the server closes, all
// within 25 s — a payout broadcast but not saved before the kill lost its record.
// A payout already sent must be recorded before the process goes: the receipt
// wait alone can take 30 s, and the old fixed 25 s cut payouts off between "sent"
// and "saved" — the B3TR left, the record of it did not. New payouts stop at the
// signal (shuttingDown is checked again right before each one is sent); the ones
// in flight are waited for, up to SHUTDOWN_MAX_MS (Render's maxShutdownDelaySeconds
// in render.yaml must be longer).
const SHUTDOWN_MAX_MS = 100000;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${sig} — finishing ${payoutsInFlight} payout(s) in flight, then flushing state…`);
  setTimeout(() => {
    console.error(`[shutdown] gave up waiting with ${payoutsInFlight} payout(s) still in flight`);
    process.exit(0);
  }, SHUTDOWN_MAX_MS).unref();
  try { await store.flush(); } catch (e) { console.error("[shutdown] flush failed:", e?.message || e); }
  while (payoutsInFlight > 0) await new Promise((r) => setTimeout(r, 200));
  server.close(async () => {
    try { await store.flush(); } catch (e) { console.error("[shutdown] last flush failed:", e?.message || e); }
    process.exit(0);
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
