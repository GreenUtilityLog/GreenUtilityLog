import { useState, useRef, useEffect, lazy, Suspense, Component } from "react";
import { t, getLang, setLang, LANGS, langPack, onLangChange } from "./i18n.js";
import { HELP_I18N, HELP_MAINNET } from "./help.js";
import { NETWORK, REWARD_API, TESTNET_BANNER, MAIN_APP_URL, ownStorageKeys, IDB_NAME } from "./network.js";
import { useWallet, useWalletModal } from "./wallet.jsx";
import { Clause, Address, ABIFunction } from "@vechain/sdk-core";
import { fetchWalletHistory, fetchIsAppAdmin, fetchTokenBalance, fetchGalaxyMember } from "./leaderboard.js";
import { GmAccessScreen, ImpactScreen, NoAccessScreen, WalletGate } from "./screens/access.jsx";
import { FeedbackScreen, HelpScreen } from "./screens/help.jsx";
import { HomeScreen } from "./screens/home.jsx";
import { BaselineOnboarding, IntroScreen } from "./screens/onboarding.jsx";
import { ProfileScreen, SettingsScreen } from "./screens/profile.jsx";
import { HistoryScreen, ProgressScreen } from "./screens/progress.jsx";
import { SubmitScreen } from "./screens/submit.jsx";
import { Icon, SproutIcon } from "./screens/ui.jsx";

// Invite links (the owner, 4 December: "bring a neighbour"): ?ref=<code> is kept on
// the phone until the server has seen the wallet that connects (it records whose
// link brought a wallet it sees for the first time), and taken out of the address
// bar so a shared screenshot or bookmark doesn't carry it on.
const REF_KEY = "greenlog_ref";
// The voting round whose reminder was put off with "Later" (VoteReminder).
export const VOTE_LATER_KEY = "greenlog_vote_later";
try {
  const q = new URLSearchParams(window.location.search);
  if (q.has("ref")) {
    const ref = String(q.get("ref") || "").toLowerCase();
    if (/^[0-9a-f]{10}$/.test(ref)) localStorage.setItem(REF_KEY, ref);
    q.delete("ref");
    const rest = q.toString();
    window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
  }
} catch { /* no storage or history: the link just doesn't count */ }
const pendingRef = () => { try { const r = localStorage.getItem(REF_KEY); return /^[0-9a-f]{10}$/.test(r || "") ? r : null; } catch { return null; } };
// The impact page (?impact): open without a wallet, to share.
const wantsImpact = () => { try { return new URLSearchParams(window.location.search).has("impact"); } catch { return false; } };
// Numbers as the language writes them (the owner, 4 December: "0.00" in Dutch is
// "0,00"). For what is shown only; amounts sent or stored keep their own format.
export const nf = (v, d = 2) => { const n = Number(v) || 0; try { return new Intl.NumberFormat(getLang(), { minimumFractionDigits: d, maximumFractionDigits: d }).format(n); } catch { return n.toFixed(d); } };
export const appLink = (query = "") => { try { return `${window.location.origin}${window.location.pathname}${query}`; } catch { return ""; } };
// Share a link: the phone's share sheet where there is one, else copied.
export async function shareLink({ url, text, onToast, copied }) {
  try {
    if (navigator.share) { await navigator.share({ title: "Green Utility Log", text, url }); return; }
  } catch (e) { if (e?.name === "AbortError") return; }
  try { await navigator.clipboard.writeText(url); onToast?.(copied); } catch { window.prompt(copied, url); }
}
// The admin screen is for the app's owner only, and ~1,000 lines: loaded when it
// is opened rather than for every visitor.
// A part loaded on demand can fail to arrive: a deploy replaced the files while the
// app was open, or the connection dropped. Tried once more after a moment; if it
// still fails, ChunkBoundary says so in place, instead of the whole app giving way
// to the crash page.
const lazyRetry = (load) => lazy(() => load().catch(() => new Promise((r) => setTimeout(r, 1500)).then(load)));
export class ChunkBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    const T = this.props.T || {};
    return (
      <div role="alert" style={{ margin: "14px", padding: "16px", textAlign: "center", fontSize: 13, color: T.text, background: T.card, border: `1px solid ${T.border}`, borderRadius: 10 }}>
        <div style={{ marginBottom: 10 }}>{t("load.failed")}</div>
        <button type="button" onClick={() => window.location.reload()} style={{ minHeight: 44, padding: "0 18px", borderRadius: 8, border: "none", background: T.green3 || "#2d6a4f", color: "#fff", fontWeight: 700, cursor: "pointer" }}>{t("load.reload")}</button>
      </div>
    );
  }
}
const AdminScreen = lazyRetry(() => import("./admin.jsx"));
// Setting up an automatic reader (P1, Home Assistant, Tibber, Powerfox…) is a
// once-only path for some users: its ~850 lines load when that card is opened.
export const SmartMeterCard = lazyRetry(() => import("./reader.jsx"));

// ════════════════════════════════════════════════════════════════════════════
// APP VERSION & VECHAIN KIT
// ════════════════════════════════════════════════════════════════════════════
export const APP_VERSION = "1.3.0";
export const APP_NAME = "Green Utility Log";

// ── NETWORK SELECTION ──────────────────────────────────────────────────────
// Flip to "mainnet" for the production launch. Everything below (node URL +
// contract addresses) follows this one switch. Addresses are the official
// VeBetterDAO deployments (npm @vechain/vebetterdao-contracts).
// Set per build (src/network.js, .github/workflows/deploy.yml): the main app and
// the /testnet/ copy are the same code with a different NETWORK and REWARD_API.

const NETWORKS = {
  mainnet: {
    node: "https://mainnet.vechain.org",
    contracts: {
      B3TR:              "0x5ef79995FE8a89e0812330E4378eB2660ceDe699",
      X2EarnRewardsPool: "0x6Bee7DDab6c99d5B2Af0554EaEA484CE18F52631",
      X2EarnApps:        "0x8392B7CCc763dB03b47afcD8E8f5e24F9cf0554D",
      // VeBetterDAO's Galaxy Member (GM) NFT. Address as in @vechain/vechain-kit.
      // Read on mainnet in every build: see GalaxyMemberBadge.
      GalaxyMember:      "0x93B8cD34A7Fc4f53271b9011161F7A2B5fEA9D1F",
    },
  },
  testnet: {
    node: "https://testnet.vechain.org",
    contracts: {
      B3TR:              "0x95761346d18244bb91664181bf91193376197088",
      X2EarnRewardsPool: "0x2d2a2207c68a46fc79325d7718e639d1047b0d8b",
      X2EarnApps:        "0x0b54a094b877a25bdc95b4431eaa1e2206b1ddfe",
    },
  },
};
export const ACTIVE_NODE = NETWORKS[NETWORK].node;
export const CONTRACTS = NETWORKS[NETWORK].contracts;
export const NETWORK_LABEL = NETWORK === "mainnet" ? "VeChain Mainnet" : "VeChain Testnet";
// Block explorer for the active network — history rows and admin checks link here
// so every payout is verifiable on-chain with one tap.
export const EXPLORER = NETWORK === "mainnet" ? "https://explore.vechain.org" : "https://explore-testnet.vechain.org";

// Photos must come from a PHONE CAMERA, not a file picker. The inputs use
// capture="environment" (mobile browsers open the camera directly), desktop is
// blocked entirely, and a freshness gate rejects photos not taken just now —
// gallery picks and downloaded/AI-generated images are minutes-to-years old.
// iPadOS 13+ reports a Macintosh UA — detect it via multi-touch support.
// A file input must stay IN the layout to be reliably activatable. `display:none`
// removes it from the accessibility tree, and several in-app browsers (VeWorld's
// WebView among them) then refuse to open the camera for it — silently, which is
// exactly how "the photo button does nothing" looks from the outside. Hidden this
// way it is still a real, focusable control that a <label> can drive natively.
export const HIDDEN_FILE_INPUT = {
  position: "absolute", width: 1, height: 1, opacity: 0, padding: 0, margin: -1,
  border: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap",
};

// The testnet strip (TestnetBanner) is fixed at the top, above everything. The
// sticky header and the full-screen overlays start below it, or the strip hides
// their title bar and Close button. 26 = its 16px line + 2 × 5px padding.
const BANNER_H = TESTNET_BANNER ? 26 : 0;
export const OVERLAY_INSET = BANNER_H ? `${BANNER_H}px 0 0` : 0;

export const IS_MOBILE = typeof navigator !== "undefined" && (
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "") ||
  ((navigator.maxTouchPoints || 0) > 1 && /Macintosh/i.test(navigator.userAgent || ""))
);

// Parse a "YYYY-MM-DD" day key as LOCAL midnight. `new Date("YYYY-MM-DD")` parses
// as UTC midnight, which shifts the day in western timezones and puts records in
// the wrong week bucket. Used as the fallback when a record has no submittedAt.
export function localDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN;
}
const MAX_PHOTO_AGE_MS = 15 * 60 * 1000; // camera capture is seconds old; be lenient for slow flows
export function photoTooOld(file) {
  // Some webviews report lastModified 0/epoch for camera shots — only reject
  // when we positively know the file is old (a real timestamp well in the past).
  const lm = Number(file?.lastModified) || 0;
  return lm > 24 * 60 * 60 * 1000 && (Date.now() - lm) > MAX_PHOTO_AGE_MS;
}

// ── YOUR APP ID — set this after registering on VeBetterDAO ───────────────
// Get your App ID by registering at the governance site (testnet:
// https://staging.testnet.governance.vebetterdao.org/apps). It is a bytes32
// value and MUST come from the SAME network selected above.
export const VEBETTER_APP_ID = "0x489c6c122157f3b1072c2565b0eb6cb734564e84d14c80b1a12e6834a075f71e";

// ── ADMIN WALLETS — read-only monitoring access ──────────────────────────────
// Wallets listed here (lowercase) unlock the in-app Admin panel: a read-only
// view of every on-chain participant, their B3TR and submission counts. This is
// monitoring only — issuing/blocking rewards needs the reward-distributor role
// (a backend), not the frontend. Add your VeBetterDAO app-admin address below.
const ADMIN_WALLETS = [
  "0xedd7e5e1be4066cdc892a059f586b9d7e8e4b0c7",
  "0x3a007383fce8dcccdb92cf9efe0e609a652a1f29",
].map(a => a.toLowerCase());
const isAdminWallet = (w) => !!w && ADMIN_WALLETS.includes(w.toLowerCase());

// ── REWARD BACKEND (optional) ────────────────────────────────────────────────
// When set (e.g. "https://api.greenutilitylog.com"), submissions are sent here
// and a server-side reward-distributor verifies them and issues the B3TR — the
// user signs nothing, and you never have to grant the distributor role to every
// wallet. See the /server folder for the matching service. Leave empty to keep
// the direct on-chain flow (the connected wallet must hold the distributor role).
// REWARD_API comes from src/network.js (per build).

// ── ANTI-BOT CAPTCHA (optional) ───────────────────────────────────────────────
// Cloudflare Turnstile public site key. Set it to require a captcha on each
// submission (the backend verifies it with TURNSTILE_SECRET). Get both free at
// dash.cloudflare.com → Turnstile. Empty = captcha disabled.
export const TURNSTILE_SITE_KEY = "";

// ── OCR BACKEND (optional) ────────────────────────────────────────────────────
// When set, meter photos (the cropped reading + the full photo for the meter
// number) are read by the backend's /ocr endpoint — Google Cloud Vision, far more
// accurate than in-browser OCR. The Vision API key stays server-side. Falls back
// to in-browser OCR when this is empty or the call fails. Defaults to REWARD_API,
// so pointing both at one deployed backend is enough.
const OCR_API = "";

// ── ROBOFLOW (works WITHOUT a backend) ────────────────────────────────────────
// A meter-trained model called straight from the app — the simplest way to get
// reliable recognition without deploying a server. Create a free roboflow.com
// account, open a meter-reading model on Roboflow Universe → "Deploy", and copy
// the model id ("project/version") and your API key here.
// NOTE: the key is visible in the app (fine for a test / free tier). For
// production, move OCR server-side via OCR_API instead.
const ROBOFLOW_MODEL   = "ocr-meter-reading/1";   // project/version (not secret)
// Removed: a hard-coded key ships in the public bundle. Server-side OCR (OCR_API /
// the backend /ocr endpoint) or in-browser Tesseract are used instead. To use
// Roboflow, proxy it through the backend — never put the key in the client.
const ROBOFLOW_API_KEY = "";

// ── FEEDBACK ──────────────────────────────────────────────────────────────────
// Where the in-app "Send Feedback" button delivers testers' messages. It opens
// the tester's own mail app pre-filled (no server needed). Change this to the
// address you want bug reports and testing feedback to land in.
export const FEEDBACK_EMAIL = "greenutilitylog@gmail.com";


// Long-form setup documentation (P1 readers, Home Assistant, the bridge) lives
// outside the app: those are read on a laptop while wiring up hardware, not on a
// phone mid-submission. The app keeps only help that's useful in the moment and
// links here for the rest. One constant so the destination is easy to move.
export const GUIDE_URL = "https://greenutilitylog.github.io/GreenUtilityLog/guide.html";
// The bridge helper, served as a single file so setup is "download and run" rather
// than "install git, clone a repo, find the right folder". docs/gul.js is generated
// from bridge/index.js by docs/build_guide.py, so the two cannot drift apart.
export const BRIDGE_JS_URL = "https://greenutilitylog.github.io/GreenUtilityLog/gul.js";


// Funding the rewards pool: ERC20 approve on B3TR, then X2EarnRewardsPool.deposit.
const ERC20_APPROVE_ABI = { name:"approve", type:"function", inputs:[{name:"spender",type:"address"},{name:"amount",type:"uint256"}], outputs:[{name:"",type:"bool"}], stateMutability:"nonpayable" };
const DEPOSIT_ABI        = { name:"deposit", type:"function", inputs:[{name:"amount",type:"uint256"},{name:"appId",type:"bytes32"}], outputs:[], stateMutability:"nonpayable" };

// ── Test-B3TR faucet (TESTNET ONLY) ───────────────────────────────────────────
// A self-service faucet that mints a fixed batch of test-B3TR to the caller so an
// admin can fund the rewards pool without already owning B3TR. Only meaningful on
// testnet — there is no real-value faucet on mainnet, so the claim button is
// hidden when NETWORK !== "testnet".
//
// ⚠️ VERIFY BEFORE RELYING ON IT: this address + function signature could not be
// confirmed from inside the build sandbox (no network/docs access). The VeBetterDAO
// testnet faucet contract address and its claim function name/args MUST be checked
// against the official VeBetterDAO testnet docs. If the claim reverts, fix these two
// constants — the rest of the wiring stays the same. (You can still fund the pool
// directly via "Fund rewards pool" if your wallet already holds test-B3TR.)
const B3TR_FAUCET_ADDRESS = "0xfca716f9c93575f428fe49402424454077ccbfee"; // TODO: verify on VeBetterDAO testnet
// Most self-service faucets expose a no-arg claim that mints to msg.sender. If the
// real faucet uses a different name (e.g. "claim") or takes an address arg, change
// this fragment and buildClaimClause() below to match.
const FAUCET_CLAIM_ABI = { name:"claimTokens", type:"function", inputs:[], outputs:[], stateMutability:"nonpayable" };
const FAUCET_ENABLED = NETWORK === "testnet";

// Convert a B3TR amount (number or decimal string) to wei (18 decimals) WITHOUT
// floating-point error — `amount * 1e18` overflows Number's safe integer range and
// corrupts the low digits, so build it from the decimal string instead.
function toWei(amount) {
  const s = String(amount).trim();
  const neg = s.startsWith("-");
  const [intPart = "0", fracRaw = ""] = s.replace("-", "").split(".");
  const frac = (fracRaw + "0".repeat(18)).slice(0, 18);
  const wei = BigInt((intPart || "0") + frac);
  return (neg ? -wei : wei).toString();
}

// ── Build the clauses to fund the app's rewards pool (approve + deposit) ──────
// One multi-clause transaction: approve B3TR for the pool, then deposit it into
// the pool for this app. The connected wallet must hold the B3TR being deposited.
function buildFundClauses(amountB3TR) {
  const amountWei = toWei(amountB3TR);
  const approve = Clause.callFunction(
    Address.of(CONTRACTS.B3TR),
    new ABIFunction(ERC20_APPROVE_ABI),
    [CONTRACTS.X2EarnRewardsPool, amountWei]
  );
  const deposit = Clause.callFunction(
    Address.of(CONTRACTS.X2EarnRewardsPool),
    new ABIFunction(DEPOSIT_ABI),
    [amountWei, VEBETTER_APP_ID]
  );
  return [
    { to: approve.to, value: "0x0", data: approve.data, comment: `Approve ${amountB3TR} B3TR for the rewards pool` },
    { to: deposit.to, value: "0x0", data: deposit.data, comment: `Fund rewards pool with ${amountB3TR} B3TR` },
  ];
}

// ── Build the clause to claim test-B3TR from the testnet faucet ───────────────
// One clause: call the faucet's claim function, which mints a fixed batch of
// test-B3TR to the signer. Used so an admin without B3TR can still fund the pool.
function buildClaimClause() {
  const claim = Clause.callFunction(
    Address.of(B3TR_FAUCET_ADDRESS),
    new ABIFunction(FAUCET_CLAIM_ABI),
    []
  );
  return [{ to: claim.to, value: "0x0", data: claim.data, comment: "Claim test-B3TR from the testnet faucet" }];
}

// ────────────────────────────────────────────────────────────────────────────
// PDF EXPORT
// ────────────────────────────────────────────────────────────────────────────
export async function generateMonthlyPDF(b3tr, subs) {
  try {
    // Bundled with the app (loaded when a report is made), no longer fetched from a
    // CDN: one less outside host the page may run scripts from.
    const { jsPDF } = await import("jspdf");

    const doc = new jsPDF();
    const today = new Date();
    const month = today.toLocaleString('en', { month: 'long', year: 'numeric' });
    
    // This month only (local time), as the title says. jsPDF's built-in font has no
    // emoji, so none are used.
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
    const rows = subs.filter(s => (s.submittedAt || localDayTs(s.date) || 0) >= monthStart);
    const monthB3tr = earnedTotal(rows);

    doc.setFontSize(24);
    doc.text('Green Utility Log', 20, 20);
    doc.setFontSize(12);
    doc.text(`Monthly Report - ${month}`, 20, 30);
    doc.setFontSize(10);
    doc.text(`B3TR earned this month: ${monthB3tr.toFixed(2)} B3TR (all time: ${b3tr.toFixed(2)})`, 20, 45);
    doc.text(`Network: ${NETWORK_LABEL}${NETWORK === "testnet" ? " (test tokens, no real-world value)" : ""}`, 20, 55);
    doc.text(`Submissions this month: ${rows.length}`, 20, 65);
    doc.setFontSize(14);
    doc.text('Submissions', 20, 85);
    doc.setFontSize(9);

    let yPos = 100;
    if (!rows.length) doc.text('No submissions this month yet.', 20, yPos);
    rows.forEach((s, i) => {
      if (yPos > 270) { doc.addPage(); yPos = 20; }
      const paid = s.status === "failed" ? "payout failed" : s.status === "pending" ? `+${(Number(s.b3tr) || 0).toFixed(2)} B3TR (pending)` : s.status === "recorded" ? "recorded, no saving to reward" : `+${(Number(s.b3tr) || 0).toFixed(2)} B3TR`;
      if (s.type === "eco") {
        doc.text(`${i+1}. Eco bonus${s.appliance ? ` (${s.appliance})` : ""} - ${s.date}`, 20, yPos);
        doc.text(paid, 20, yPos+5);
      } else {
        const u = getUtil(s.type);
        const cur = parseFloat(s.cur), prev = parseFloat(s.prev);
        const usage = Number.isFinite(cur) && Number.isFinite(prev) ? `Usage: ${(cur - prev).toFixed(2)} ${u.unit} | ` : (Number.isFinite(cur) ? `Reading: ${cur} ${u.unit} | ` : "");
        doc.text(`${i+1}. ${u.label} - ${s.date}`, 20, yPos);
        doc.text(`${usage}${paid}`, 20, yPos+5);
      }
      yPos += 12;
    });

    doc.setFontSize(8);
    doc.text('Generated by Green Utility Log · Powered by VeChain', 20, doc.internal.pageSize.height - 10);
    const name = `GreenUtilityLog_${month.replace(' ', '_')}.pdf`;
    // A phone's share sheet where there is one (save to Files, mail, a chat): an
    // in-app browser such as VeWorld's often ignores a download, and the app said
    // "downloaded" anyway.
    try {
      const file = new File([doc.output("blob")], name, { type: "application/pdf" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        return "shared";
      }
    } catch (e) {
      if (e?.name === "AbortError") return "cancelled";
    }
    doc.save(name);
    return "saved";
  } catch (e) {
    console.error('PDF export failed:', e);
    return false;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// BASELINE STORAGE
// ────────────────────────────────────────────────────────────────────────────
function loadBaselines() {
  try { 
    const stored = localStorage.getItem('greenlog_baselines');
    return stored ? JSON.parse(stored) : null;
  } catch { return null; }
}

// Each wallet's meters and baselines are also kept under its own address
// (greenlog_meters_<addr>), written on every save, not only at a wallet switch: the
// owner, 3 December, went to the admin wallet and back and was asked for his meter
// again, the copy put aside at the switch missing. STORE_WALLET is the wallet the
// live keys belong to (set where a wallet connects).
let STORE_WALLET = null;
const perWalletKey = (kind, w) => `greenlog_${kind}_${String(w).toLowerCase()}`;
const metersComplete = (m) => !!m && UTILS.filter((u) => !u.optional).every((u) => String(m[u.id] || "").trim());
export function saveBaselines(baselines) {
  try {
    localStorage.setItem('greenlog_baselines', JSON.stringify(baselines));
    if (STORE_WALLET) localStorage.setItem(perWalletKey("baselines", STORE_WALLET), JSON.stringify(baselines));
  } catch { /* storage blocked */ }
}

// Meter numbers (EAN / serial) are registered once per meter and travel with
// every reading. Tying a submission to a fixed, declared meter makes reward
// farming with random photos far harder.
function loadMeters() {
  try {
    const stored = localStorage.getItem('greenlog_meters');
    return stored ? JSON.parse(stored) : null;
  } catch { return null; }
}

export function saveMeters(meters) {
  try {
    localStorage.setItem('greenlog_meters', JSON.stringify(meters));
    if (STORE_WALLET) localStorage.setItem(perWalletKey("meters", STORE_WALLET), JSON.stringify(meters));
  } catch { /* storage blocked */ }
}

// ── Submission history (per wallet) ──────────────────────────────────────────
// The on-chain RewardDistributed events are authoritative, but they only exist for
// PAID submissions. Until the reward backend is live, submissions are recorded but
// not on-chain — so we also keep a per-wallet local copy, otherwise everything
// "resets" on every reload. Keyed by wallet so a different wallet starts clean.
const subsKey = (wallet) => `greenlog_subs_${String(wallet || "").toLowerCase()}`;
function loadSubs(wallet) {
  try { const s = localStorage.getItem(subsKey(wallet)); return s ? JSON.parse(s) : []; } catch { return []; }
}
function saveSubs(wallet, subs) {
  try { localStorage.setItem(subsKey(wallet), JSON.stringify((subs || []).slice(0, 500))); } catch {}
}
// Merge on-chain (authoritative) with local entries that aren't represented there.
// A payout the server sent but had not yet seen in a block is "pending" until the
// chain lists it (then the chain's row replaces it). One that still isn't there
// after PENDING_GIVE_UP_MS never made it — a VeChain transaction expires within
// minutes — and is shown as "failed", not as money earned.
const PENDING_GIVE_UP_MS = 30 * 60 * 1000;
// The last access answer per wallet (/wallet/seen), so a wallet that was checked
// before isn't let in, or shown a gate, wrongly while the server is asked again or
// can't be reached. This build's own copy (mainnet keys get a prefix in network.js).
const accessKey = (w) => `gul_access_${String(w || "").toLowerCase()}`;
function loadAccess(w) {
  try { const v = JSON.parse(localStorage.getItem(accessKey(w)) || "null"); return v && typeof v === "object" ? v : null; } catch { return null; }
}
function saveAccess(w, v) { try { localStorage.setItem(accessKey(w), JSON.stringify(v)); } catch {} }

// What the server says a reading saved, and over how many days: the figure the
// reward is paid on (and that goes on chain). Kept on the row so Progress shows that
// figure: the app can't always work it out itself, as it may not know the previous
// reading (a new phone, a starting reading only the server holds).
const serverSaving = (data) => ({
  ...(Number.isFinite(Number(data?.savedKwh)) && data?.savedKwh != null ? { savedKwh: Number(data.savedKwh) } : {}),
  ...(Number.isFinite(Number(data?.days)) && Number(data?.days) > 0 ? { days: Number(data.days) } : {}),
});
function mergeSubs(local, chain) {
  const same = (a, b) =>
    (a.txHash && b.txHash && a.txHash === b.txHash) ||
    (a.type === b.type && String(a.cur) === String(b.cur) && String(a.meterNo) === String(b.meterNo) && a.date === b.date);
  const extras = (local || []).filter(l => !(chain || []).some(c => same(l, c)))
    .map(l => (l.status === "pending" && Date.now() - (l.submittedAt || 0) > PENDING_GIVE_UP_MS ? { ...l, status: "failed" } : l));
  return [...(chain || []), ...extras].sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
}
// What counts as earned: only payouts that are in a block. One rule for every
// total — Progress, the week chart, records and the PDF used to add pending and
// failed payouts while "Total earned" next to them didn't.
const countsAsPaid = (s) => !!s && s.status !== "pending" && s.status !== "failed" && s.status !== "recorded";
export const paidAmount = (s) => (countsAsPaid(s) ? (parseFloat(s.b3tr) || 0) : 0);
export const earnedTotal = (subs) => (subs || []).reduce((a, s) => a + paidAmount(s), 0);

// ────────────────────────────────────────────────────────────────────────────
// ANTI-FARMING ENGINE
// ────────────────────────────────────────────────────────────────────────────

// Lifted out of checkPlausibility so other code can ask the same question without
// restating the numbers — the smart-meter card needs to know when a jump is beyond
// anything any span could ever allow. MUST match USAGE_BOUNDS on the server.
export const USAGE_RANGES = { electric: { min:0.1, max:80 }, gas: { min:0.01, max:20 }, water: { min:10, max:1000}, solar: { min:0.1, max:60 } };

// Less than the per-day floor over the whole span (0.1 kWh a day for electricity):
// not a saving but a stale or repeated reading, so the server records it without a
// reward. MUST match nearZero in server/verify.js.
export function nearZeroUsage(utilId, usageVal, days = 1) {
  const range = USAGE_RANGES[utilId];
  if (!range || !SAVING_UTILS.has(utilId)) return false;
  const span = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
  return usageVal < range.min * span;
}

export function checkPlausibility(utilId, usageVal, days = 1) {
  const range = USAGE_RANGES[utilId];
  if (!range) return { ok:true };
  // The ceiling stretches with the span, exactly as usageBoundsFor does on the
  // server: eight kWh a day over a week is 56, not 8. Without this the app was the
  // stricter of the two and refused readings the backend would have paid — anyone
  // who doesn't submit daily was blocked by their own client.
  // Not capped at MAX_SPAN_DAYS (that's the savings target): a month between two
  // readings is normal, and capped it was refused for good (server: usageBoundsFor).
  const span = Math.min(Math.max(Number(days) || 1, 1), 400);
  const ceiling = +(range.max * span).toFixed(2);
  // Almost no usage on a saving meter is accepted (the server records it without a
  // reward and flags it — see nearZeroUsage); only for production meters is a tiny-but-
  // nonzero value treated as a typo. High is abnormal either way.
  if (!SAVING_UTILS.has(utilId) && usageVal > 0 && usageVal < range.min) return { ok:false, reason: t("plaus.low", { usage: usageVal, min: range.min }) };
  if (usageVal > ceiling) return { ok:false, reason: t("plaus.high", { usage: usageVal, max: ceiling }), tooHigh:true };
  return { ok:true };
}

// Compares usage PER DAY with the usual per-submission usage (normally a day's).
// Comparing a 5-day total with a 1-day average called every reading after a few days
// away "5x your average" — and each later reading was bigger still. `days` is the
// span this reading covers.
export function checkAnomaly(utilId, usageVal, subs, days = 1) {
  const recent = subs.filter(s=>s.type===utilId).slice(0,14);
  // Only rows with a real prev→cur delta count. Photoless/auto-submit rows store an
  // empty prev, so parseFloat("") = NaN; without this filter a single such row makes
  // avg NaN and silently disables the anomaly gate for the whole utility.
  const deltas = recent.map(s=>parseFloat(s.cur)-parseFloat(s.prev)).filter(Number.isFinite);
  if (deltas.length < 3) return { ok:true, anomaly:false };
  const avg = deltas.reduce((a,d)=>a+d,0)/deltas.length;
  const perDay = usageVal / Math.max(1, Number(days) || 1);
  if (avg > 0 && perDay > avg * 3.5) return { ok:false, anomaly:true, reason:`Usage is ${(perDay/avg).toFixed(1)}x your daily average`, avg };
  return { ok:true, anomaly:false, avg:parseFloat(avg.toFixed(2)) };
}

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
function readingMatchesPhoto(reading, ocrNums) {
  const claimed = parseFloat(reading);
  if (!Number.isFinite(claimed) || claimed <= 0) return false;
  const nums = (ocrNums || []).map(Number).filter(Number.isFinite);
  if (!nums.length) return false;
  if (nums.some(n => Math.abs(n - claimed) / claimed < 0.08)) return true;
  const tail = String(Math.round(claimed)).slice(-4);
  return tail.length >= 3 && nums.some(n => String(Math.round(n)).includes(tail));
}

// ────────────────────────────────────────────────────────────────────────────
// OFFLINE STORAGE (IndexedDB)
// ────────────────────────────────────────────────────────────────────────────

// One connection for the whole session: every read and write used to open its own
// and never closed it. Dropped when the browser closes it or another tab upgrades
// the database, so the next call opens a fresh one.
let dbPromise = null;
function initDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("submissions")) db.createObjectStore("submissions", { keyPath: "id" });
    };
  });
  return dbPromise;
}

// Queued photos are a few hundred KB each and used to stay on the phone for good:
// sent ones, refused ones and ones too old to be paid. The server takes a photo
// up to 7 days old (PHOTO_MAX_AGE_DAYS), so anything older can never pay. Kept:
// what is still waiting and can still be paid.
const OFFLINE_KEEP_MS = 14 * 86400000;
async function pruneOfflineQueue() {
  const db = await initDB();
  return new Promise((resolve) => {
    const tx = db.transaction("submissions", "readwrite");
    const req = tx.objectStore("submissions").openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const v = c.value || {};
      if (v.synced || v.failed || !v.photo || Date.now() - (Number(v.id) || 0) > OFFLINE_KEEP_MS) c.delete();
      c.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

async function saveOfflineSubmission(data) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("submissions", "readwrite");
    const store = tx.objectStore("submissions");
    const req = store.add({ ...data, id: Date.now(), synced: false });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// Submissions captured while offline, still waiting to be broadcast. Skips synced
// ones, ones the server refused for good, and ones in flight. An in-flight flag
// only holds for as long as a payout call can take: a WebView killed mid-request
// never clears it, and without an expiry that item was stuck forever. Retrying an
// expired one is safe — the server's photo-hash dedupe never pays a photo twice.
// (PAYOUT_MS is declared further down, so it's read at call time, not here.)
async function getUnsyncedSubmissions() {
  await pruneOfflineQueue().catch(() => {});
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction("submissions", "readonly").objectStore("submissions").getAll();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve((req.result || []).filter(s => !s.synced && !s.failed
      && !(s.retryAfter && Date.now() < s.retryAfter)
      && (!s.broadcasting || !s.broadcastAt || Date.now() - s.broadcastAt > PAYOUT_MS + 60000)));
  });
}

// The earliest time a queued item that was told "not yet" may be tried again (null
// when none is waiting): the sync runs again then, rather than only on the next
// reconnect or wallet change.
async function nextRetryAt(wallet) {
  const db = await initDB();
  return new Promise((resolve) => {
    const req = db.transaction("submissions", "readonly").objectStore("submissions").getAll();
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const w = String(wallet || "").toLowerCase();
      const times = (req.result || []).filter((s) => !s.synced && !s.failed && s.retryAfter > Date.now()
        && (!s.wallet || s.wallet.toLowerCase() === w)).map((s) => s.retryAfter);
      resolve(times.length ? Math.min(...times) : null);
    };
  });
}

// Read-modify-write one queued submission.
async function updateOfflineSubmission(id, patch) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const store = db.transaction("submissions", "readwrite").objectStore("submissions");
    const get = store.get(id);
    get.onerror = () => reject(get.error);
    get.onsuccess = () => {
      const v = get.result;
      if (v) store.put({ ...v, ...patch });
      resolve();
    };
  });
}

// Flag a queued submission as in-flight right before the /reward call, so a sync
// that runs again meanwhile doesn't send it twice. Timestamped: see above.
function markBroadcasting(id, flag) {
  return updateOfflineSubmission(id, { broadcasting: !!flag, broadcastAt: flag ? Date.now() : 0 });
}

// The server refused this item for good (a 4xx: cooldown, duplicate photo, lower
// reading…). Retrying would ask for a signature on every reconnect, forever.
function markFailed(id, reason) {
  return updateOfflineSubmission(id, { failed: true, failReason: String(reason || ""), broadcasting: false, broadcastAt: 0 });
}

// "Not yet" rather than "no": a cooldown that hasn't run out, or a wallet still
// waiting for its access pass. Kept, and left alone until `ms` from now, so it
// doesn't ask for a signature on every reconnect meanwhile.
function markLater(id, ms, reason) {
  return updateOfflineSubmission(id, { retryAfter: Date.now() + ms, failReason: String(reason || ""), broadcasting: false, broadcastAt: 0 });
}

// A queued submission that went through is removed: nothing reads it again, and
// keeping it kept its photo on the phone.
async function markSynced(id) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction("submissions", "readwrite").objectStore("submissions").delete(id);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve();
  });
}

function useOnlineStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const handleOnline  = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener("online",  handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online",  handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);
  return online;
}

// ────────────────────────────────────────────────────────────────────────────
// THEME
// ────────────────────────────────────────────────────────────────────────────

const LIGHT = {
  bg:"#ede9e2", bgAlt:"#e4e0d8", white:"#f5f2ec",
  green1:"#1a3326", green2:"#264d3a", green3:"#3f6a52", green4:"#90b8a2", green5:"#dce8e1",
  text:"#0d1812", textMid:"#334a3e", textSoft:"#54685e",
  border:"#cbc6bc", shadow:"rgba(13,24,18,0.05)", shadowMd:"rgba(13,24,18,0.10)",
  electric:"#8a4200", electricBg:"#f0e8de", electricBorder:"#b89070",
  gas:"#7a1c1c",      gasBg:"#ede0e0",    gasBorder:"#b88a8a",
  water:"#10386a",    waterBg:"#dde8f4",  waterBorder:"#80a8cc",
  solar:"#264d3a",    solarBg:"#dce8e1",  solarBorder:"#90b8a2",
  eco:"#264d3a",      ecoBg:"#dce8e1",    ecoBorder:"#90b8a2",
  card:"#f5f2ec", navBg:"rgba(237,233,226,0.97)",
  heroFrom:"#1a3326", heroTo:"#264d3a",
};
export const DARK = {
  // bgAlt is a step lighter than card: empty calendar cells, chips and inputs on
  // a card used to be the card's own colour and disappeared.
  bg:"#0e1714", bgAlt:"#22332b", white:"#1b2a23",
  green1:"#83cb9f", green2:"#69af86", green3:"#97dcad", green4:"#2c463a", green5:"#16241c",
  text:"#e9e6df", textMid:"#a8c4b4", textSoft:"#7e988a",
  border:"#2a4034", shadow:"rgba(0,0,0,0.38)", shadowMd:"rgba(0,0,0,0.52)",
  electric:"#dc8f50", electricBg:"#201408", electricBorder:"#4a2e0c",
  gas:"#db6060",      gasBg:"#200e0e",    gasBorder:"#4a1818",
  water:"#549bdf",    waterBg:"#0c1622",  waterBorder:"#173a64",
  solar:"#69af86",    solarBg:"#0e1c14",  solarBorder:"#1f3e2d",
  eco:"#69af86",      ecoBg:"#0e1c14",    ecoBorder:"#1f3e2d",
  card:"#17241e", navBg:"rgba(14,23,20,0.97)",
  heroFrom:"#102218", heroTo:"#1f3d2d",
};

// The chrome used platform emoji — a red question mark, a yellow moon, a blue
// person, a multicoloured camera — over a muted sage palette they had nothing to do
// with, rendering differently on every OS. UTIL_ICONS below was already a proper
// inline-SVG set, so these are drawn in the same idiom: 20x20 box, currentColor,
// 1.7 stroke, round caps. They inherit the text colour, so they follow the theme and
// the active/inactive nav state on their own.

export const UTIL_ICONS = {
  electric: <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16"><path d="M11 2L4 12h6l-1 6 7-10h-6l1-6z"/></svg>,
  gas:      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" width="16" height="16"><path d="M10 17c-3.3 0-6-2.7-6-6 0-4 3-7 6-9 3 2 6 5 6 9 0 3.3-2.7 6-6 6z"/><path d="M10 13a2 2 0 000-4c-1.1 0-2 .9-2 2" strokeOpacity=".6"/></svg>,
  water:    <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16"><path d="M10 2C7 6 4 9.5 4 13a6 6 0 0012 0c0-3.5-3-7-6-11z" opacity=".9"/></svg>,
  solar:    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" width="16" height="16"><circle cx="10" cy="10" r="3.5"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.6 4.6l1.4 1.4M14 14l1.4 1.4M4.6 15.4l1.4-1.4M14 6l1.4-1.4"/></svg>,
  eco:      <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16"><path d="M16 3c-6 0-11 3-11 9 0 1.4.4 2.6 1 3.6C7.6 12 10.5 9.5 14 8c-3 2-5.6 4.6-7 8 .9.6 2 1 3.2 1C15 17 17 11 16 3z"/></svg>,
};

export const UTILS = [
  { id:"electric", label:"Electric", unit:"kWh", rate:0.61, ph:["3834.8","3847.2"], hint:"Lights, appliances, boiler" },
  // Hidden for now — testing electricity first. Uncomment a line to bring that meter back.
  // Before re-enabling SOLAR: MAX_PAYOUT_PER_SUBMISSION (4 B3TR per submission) applies to
  // production meters too, and solar is rewarded for producing MORE, not less. A good
  // day used to pay around 43; under the cap it pays 6. Decide that deliberately.
  // { id:"gas",      label:"Gas",      unit:"m³",  rate:0.84, ph:["521.4","523.1"],   hint:"Heating & cooking" },
  // { id:"water",    label:"Water",    unit:"L",   rate:0.12, ph:["12320","12450"],    hint:"Household water usage" },
  // { id:"solar",    label:"Solar",    unit:"kWh", rate:0.72, ph:["130.1","142.3"],    hint:"Solar panel output", optional:true },
];



// ── Conservation-based reward (MUST match server/config.js) ───────────────────
// We reward USING LESS, and only that — every B3TR is saved kWh × rate:
//   reward = max(0, benchmark × days - usage) * rate     (consumption meters)
//   reward = usage * rate                                (solar — produced energy)
// USAGE_BENCHMARK is the flat target per day, used from the first submission until
// 14 days of the meter's own use are measured; then the server's own target for the
// meter (OWN_TARGETS below) replaces it. A reading that saves nothing, and a meter's
// first reading (it only sets the starting point), is recorded without a reward.
const REWARD_BASE     = { electric: 0, gas: 0, water: 0, solar: 0 };
const USAGE_BENCHMARK = { electric: 8,   gas: 6,   water: 300, solar: 0   };
// Each meter's own target per day, from the server (/wallet/seen → lastReadings[].target):
// 90% of the household's own daily average of the last 30 days, or the flat one above
// while fewer than 14 days are measured (server/config.js targetFor). Filled when the
// server answers; until then, and for a meter it doesn't know, the flat target.
export const OWN_TARGETS = {};
// A target as people say it: 8, not 8.0; 4.5 stays 4.5.
export const nfTarget = (v) => nf(v, Math.abs(Number(v) - Math.round(Number(v))) < 0.05 ? 0 : 1);
export const targetPerDay = (utilId) => {
  const n = Number(OWN_TARGETS[utilId]?.perDay);
  return Number.isFinite(n) && n >= 0 ? n : (USAGE_BENCHMARK[utilId] ?? 0);
};
export const SAVING_UTILS    = new Set(["electric", "gas", "water"]); // solar rewards production
// MUST mirror server/config.js — the preview here and the payout there have to
// agree, or the app promises a number it doesn't deliver.
export const MAX_SPAN_DAYS    = 7;
// Parts of a day count as parts of a day (server: config.js MIN_SPAN_DAYS).
export const MIN_SPAN_DAYS = 1 / 24;
// What this deployment's server enforces. /health → rules replaces these defaults
// (the server's own) as soon as it answers, so a cautious start with a lower cap,
// or a longer cooldown, is also what the app previews and counts down.
// maxPayout is flat, NOT multiplied by the span: claiming daily should beat saving
// a week and claiming once.
export const RULES = { cooldownMs: 20 * 60 * 60 * 1000, maxPayout: 4, oneReadingPerDay: 1 };
// The calendar day the server counts in (rules.dayTz): one reading per day.
let DAY_TZ = "Europe/Amsterdam";
function applyRules(r) {
  let changed = false;
  if (typeof r?.dayTz === "string" && r.dayTz !== DAY_TZ) {
    try { new Intl.DateTimeFormat("en-CA", { timeZone: r.dayTz }); DAY_TZ = r.dayTz; changed = true; } catch { /* not a zone this phone knows */ }
  }
  for (const k of Object.keys(RULES)) {
    const n = Number(r?.[k]);
    if (r?.[k] != null && Number.isFinite(n) && n >= 0 && RULES[k] !== n) { RULES[k] = n; changed = true; }
  }
  return changed;
}
// The first moment of the next calendar day after `ms`, in DAY_TZ — as the server
// works it out (server/config.js nextDayStartAfter).
function nextDayStartAfter(ms) {
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: DAY_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const parts = (t) => { const o = {}; for (const p of f.formatToParts(new Date(t))) o[p.type] = Number(p.value); return o; };
    const p = parts(ms);
    const midnightUtc = Date.UTC(p.year, p.month - 1, p.day + 1);
    const offsetAt = (t) => { const q = parts(t); return Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second) - Math.floor(t / 1000) * 1000; };
    return midnightUtc - offsetAt(midnightUtc - offsetAt(ms));
  } catch { return 0; }
}
// When the next reading may come after one at `last`: the wait, and the next
// calendar day — never two readings on one day (the owner, 21 December).
export function nextReadingAt(last) {
  if (!last) return 0;
  const after = last + RULES.cooldownMs;
  return RULES.oneReadingPerDay ? Math.max(after, nextDayStartAfter(last)) : after;
}
// Down to the cent, with a hair of slack: 0.57 is 0.5699999… in binary and would
// otherwise show as 0.56 (the server rounds the same way).
const floor2 = (n) => Math.floor(n * 100 + 1e-6) / 100;

// Days this reading covers, clamped to [1, MAX_SPAN_DAYS]. The target stretches with
// it, so a reading taken after five days is judged against five days of allowance
// instead of one — which is what made an efficient five-day reading pay the floor.
export function spanDays(msSinceLastReading) {
  const d = Number(msSinceLastReading) / 86400000;
  if (!Number.isFinite(d)) return 1;
  return Math.min(Math.max(d, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
}

function computeReward(utilId, usage, days = 1, perDay = targetPerDay(utilId)) {
  const u = UTILS.find(x => x.id === utilId) || {};
  const span = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
  const base = REWARD_BASE[utilId] ?? 0;
  const rate = u.rate ?? 0;
  let amount;
  if (SAVING_UTILS.has(utilId)) {
    const saved = Math.max(0, perDay * span - usage);
    amount = base + saved * rate;
  } else {
    amount = base + Math.max(0, usage) * rate;
  }
  return parseFloat(Math.min(amount, RULES.maxPayout).toFixed(2));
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

// The app's own levels, by the number of DAYS a reading was sent in (not by B3TR:
// the reward per kWh moves with the weekly budget, the habit doesn't). Days, not
// readings: someone with four meters (electricity, gas, water, solar) climbs no
// faster than someone with one. One ladder for every kind of meter: a drop (water),
// a spark (electricity), a flame (gas), a sunbeam (solar), up to a green power plant.
// Nothing like the VeBetterDAO GM NFT's planets (the old B3TR tiers had a "Moon" on
// both). Hard on purpose: a reading every day is about 7 weeks to Spark and nearly
// three years to the top. A day counts when a reading that day didn't fail: one
// recorded without a reward was still sent in.
const LEVELS = [
  // `icon` is kept for texts that name a level; the screens draw `line` in `tint`.
  { key: "drop",    icon: "💧", line: "drop",  tint: "blue",   min: 0 },
  { key: "spark",   icon: "⚡", line: "bolt",  tint: "amber",  min: 50 },
  { key: "flame",   icon: "🔥", line: "flame", tint: "orange", min: 200 },
  { key: "sunbeam", icon: "☀️", line: "sun",   tint: "amber",  min: 500 },
  { key: "plant",   icon: "🌍", line: "globe", tint: "green",  min: 1000 },
];
export const countReadings = (subs) => (subs || []).filter((s) => s.type !== "eco" && s.status !== "failed").length;
// Days with at least one reading that counts, whatever the number of meters.
export const countReadingDays = (subs) => new Set((subs || [])
  .filter((s) => s.type !== "eco" && s.status !== "failed")
  .map((s) => s.date || (s.submittedAt ? dayKey(new Date(s.submittedAt)) : ""))
  .filter(Boolean)).size;
// { level, next, n, toGo, pct } for this many readings.
export function levelFor(n) {
  let i = 0;
  while (i + 1 < LEVELS.length && n >= LEVELS[i + 1].min) i++;
  const level = LEVELS[i], next = LEVELS[i + 1] || null;
  // Floor, not round: 100% only once the level is actually reached.
  const pct = next ? Math.min(100, Math.floor(((n - level.min) / (next.min - level.min)) * 100)) : 100;
  return { level, next, n, toGo: next ? next.min - n : 0, pct };
}
export const levelName = (l) => t(`lvl.${l.key}`);

// Consecutive-day streak based on submission dates ("YYYY-MM-DD"). The streak
// is allowed to end today OR yesterday, so it isn't reported as broken just
// because today's reading hasn't been logged yet.
export function dayKey(d){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }
// A day as people read it, in their own language: "21 Oct" / "Oct 21". The app
// showed "10/19", "21/9" and "2026-10-23" on one screen. Takes a "YYYY-MM-DD" day
// key (read as local midnight) or a timestamp.
const DAY_FMTS = {};
const dayFmt = () => { const l = getLang(); try { return (DAY_FMTS[l] ??= new Intl.DateTimeFormat(l, { day: "numeric", month: "short" })); } catch { return null; } };
export function fmtDay(x) {
  const m = typeof x === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(x) : null;
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(Number(x));
  if (!Number.isFinite(d.getTime())) return String(x ?? "");
  const f = dayFmt();
  return f ? f.format(d) : d.toDateString().slice(4, 10);
}
export function computeStreak(subs){
  if (!subs || !subs.length) return 0;
  // The same readings the levels count: not a failed payout, not an old eco row.
  const days = new Set(subs.filter((s) => s.type !== "eco" && s.status !== "failed").map(s => s.date));
  const d = new Date();
  if (!days.has(dayKey(d))) { d.setDate(d.getDate() - 1); if (!days.has(dayKey(d))) return 0; }
  let streak = 0;
  while (days.has(dayKey(d))) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}


// A function, so the texts follow the language picked at the time it is shown.


// ────────────────────────────────────────────────────────────────────────────
// HELPER FUNCTIONS
// ────────────────────────────────────────────────────────────────────────────

// Pseudo-utility for the eco-mode bonus: it shows up in history/charts like a
// submission but has no meter reading, unit or rate.
const ECO_UTIL = { id: "eco", label: "Eco Mode", unit: "", rate: 0, ph: ["", ""], hint: "Appliance eco-mode bonus" };
// A meter type's name in the current language (UTILS labels are English).
export function utilName(id){ return id === "electric" ? t("util.electric") : getUtil(id).label; }
export function getUtil(id){ return id === "eco" ? ECO_UTIL : (UTILS.find(u=>u.id===id)||UTILS[0]); }
// Registered up-front (electric/gas/water); optional ones (solar) are added later.
const REQUIRED_UTILS = UTILS.filter(u => !u.optional);
export const SOLAR_UTILS    = UTILS.filter(u => u.id === "solar");
export function getColorBg(id, T) { return T[id+"Bg"] || T.electricBg; }

// ────────────────────────────────────────────────────────────────────────────
// SECURITY
// ────────────────────────────────────────────────────────────────────────────

// SHA-256 of the FULL image bytes. Returns null on failure so callers fail
// closed (treat as unverifiable) instead of waving the photo through.
export async function hashImage(base64) {
  try {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const buf   = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
  } catch { return null; }
}

// Persisted set of photo hashes already used, so a refresh can't reset the
// duplicate-photo check. Bounded to the most recent entries. (Authoritative
// dedupe still belongs server-side.)
const USED_HASHES_KEY = "greenlog_used_hashes";
function loadUsedHashes() { try { return new Set(JSON.parse(localStorage.getItem(USED_HASHES_KEY) || "[]")); } catch { return new Set(); } }
export const usedHashes = loadUsedHashes();
function rememberHash(h) {
  usedHashes.add(h);
  try { localStorage.setItem(USED_HASHES_KEY, JSON.stringify([...usedHashes].slice(-500))); } catch {}
}


// Cooldown between paid submissions per utility — the server's (RULES.cooldownMs).
// The server also says when THIS wallet may submit again (/wallet/seen → nextAt),
// which covers payouts made elsewhere: another device, or a reader paid on arrival.
// Until it has answered, this device's own last payout is the guide.
export const SERVER_NEXT_AT = {};   // utility → epoch ms (0 = now), for the connected wallet
// Utilities whose meter this wallet's own reader reports for (/wallet/seen
// checkPhoto): a photo during the wait is taken as a check photo — no reward, it
// keeps the reader's automatic payouts going. The reader sends the moment the wait
// ends, so otherwise a photo never fitted in (the owner, 18 December).
export const SERVER_CHECK_PHOTO = {};
export const checkPhotoOk = (utilId) => getCooldownRemaining(utilId) > 0 && !!SERVER_CHECK_PHOTO[utilId];
// Which wallet SERVER_NEXT_AT and the local fallback belong to. Set by App while it
// renders (setCooldownWallet), so a switched-to wallet never sees the previous
// one's "next submission in 6h" — not even for the one render before an effect.
let COOLDOWN_WALLET = "";
function setCooldownWallet(wallet) {
  const w = String(wallet || "").toLowerCase();
  if (w === COOLDOWN_WALLET) return;
  COOLDOWN_WALLET = w;
  for (const k of Object.keys(SERVER_NEXT_AT)) delete SERVER_NEXT_AT[k];   // another wallet's
  for (const k of Object.keys(SERVER_CHECK_PHOTO)) delete SERVER_CHECK_PHOTO[k];
}
// Keyed by wallet: one wallet's payout says nothing about another's cooldown.
const cooldownsKey = () => `greenlog_cooldowns_${COOLDOWN_WALLET}`;
function getCooldowns() {
  try { return JSON.parse(localStorage.getItem(cooldownsKey()) || "{}"); } catch { return {}; }
}
function setCooldown(utilId) {
  SERVER_NEXT_AT[utilId] = nextReadingAt(Date.now());
  const cd = getCooldowns(); cd[utilId] = Date.now();
  try { localStorage.setItem(cooldownsKey(), JSON.stringify(cd)); } catch {}
}
export function getCooldownRemaining(utilId) {
  if (Object.prototype.hasOwnProperty.call(SERVER_NEXT_AT, utilId)) {
    return Math.max(0, (SERVER_NEXT_AT[utilId] || 0) - Date.now());
  }
  const cd = getCooldowns();
  if (!cd[utilId]) return 0;
  const rem = nextReadingAt(cd[utilId]) - Date.now();
  return rem > 0 ? rem : 0;
}
export function fmtCooldown(ms) {
  const h = Math.floor(ms/3600000), m = Math.floor((ms%3600000)/60000);
  return t("cd.hm", { h, m });
}

export function checkFileMeta(file) {
  const flags = [];
  const ageSec = (Date.now() - file.lastModified) / 1000;
  if (ageSec > 7200) flags.push("old_file");
  if (file.type === "image/png" && ageSec < 60) flags.push("likely_screenshot");
  if (file.size < 80_000) flags.push("file_too_small");
  return { ok: flags.length === 0, flags };
}

export async function detectScreenshot(base64, mime) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const scale  = 200 / Math.max(img.width, img.height);
        canvas.width  = Math.round(img.width  * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);

        let rSum = 0, gSum = 0, bSum = 0, n = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
          rSum += data[i]; gSum += data[i+1]; bSum += data[i+2];
        }
        const rMean = rSum/n, gMean = gSum/n, bMean = bSum/n;
        let variance = 0;
        for (let i = 0; i < data.length; i += 4) {
          variance += (data[i]-rMean)**2 + (data[i+1]-gMean)**2 + (data[i+2]-bMean)**2;
        }
        variance /= (n * 3);

        const isScreenshot = variance < 400;
        resolve({ isScreenshot, variance: Math.round(variance) });
      } catch { resolve({ isScreenshot: false, variance: 999 }); }
    };
    img.onerror = () => resolve({ isScreenshot: false, variance: 999 });
    img.src = `data:${mime};base64,${base64}`;
  });
}

const TESSERACT_FILES = new URL(`${import.meta.env.BASE_URL}tesseract/`, window.location.href).href;
// workerBlobURL false: the worker is started from its own file on this site instead
// of a blob made from fetched code.
// The language models are served from this site too (vite.config.js), so a scan
// contacts no one but us.
const TESSERACT_OPTS = { workerPath: TESSERACT_FILES + "worker.min.js", corePath: TESSERACT_FILES, langPath: TESSERACT_FILES + "lang", workerBlobURL: false, logger: () => {} };
let _tesseractReady = null;
async function loadTesseract() {
  if (window.Tesseract) return window.Tesseract;
  if (_tesseractReady) return _tesseractReady;
  _tesseractReady = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    // Served from this site (vite.config.js copies it from the pinned npm package),
    // together with the worker and the WebAssembly core it loads: from a CDN those
    // two could not be pinned, and they run as this page, next to the wallet session.
    s.src = TESSERACT_FILES + "tesseract.min.js";
    s.onload  = () => resolve(window.Tesseract);
    // Not cached as failed: one load that failed (offline for a moment) used to
    // leave every later scan in the session without OCR.
    s.onerror = (e) => { _tesseractReady = null; s.remove(); reject(e); };
    document.head.appendChild(s);
  });
  return _tesseractReady;
}

// Otsu's method: pick the grey level that best separates dark/light pixels.
function otsuThreshold(hist, total) {
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, maxVar = -1, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) { maxVar = between; thr = t; }
  }
  return thr;
}

// Pre-process a meter photo for OCR: scale up, greyscale, then (optionally)
// binarise with Otsu so the digits become clean black-on-white. `invert` flips it
// (for light-on-dark LED/LCD displays). With `binarize=false` it returns an
// upscaled greyscale image — for sharp photos that often reads better than a hard
// black/white threshold (glare/colour can wreck binarisation). Returns a canvas.
async function preprocessForOCR(file, invert = false, binarize = true) {
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = reject;
    i.src = URL.createObjectURL(file);
  });
  const targetW = 1280;
  const scale = Math.min(4, targetW / (img.width || targetW)) || 1; // upscale small crops harder — helps 7-segment digits
  const w = Math.max(1, Math.round((img.width || targetW) * scale));
  const h = Math.max(1, Math.round((img.height || targetW) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  try {
    const id = ctx.getImageData(0, 0, w, h);
    const d = id.data;
    const n = w * h;
    const gray = new Uint8Array(n);
    const hist = new Array(256).fill(0);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const g = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
      gray[p] = g; hist[g]++;
    }
    const t = otsuThreshold(hist, n);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      let v;
      if (binarize) { v = gray[p] > t ? 255 : 0; if (invert) v = 255 - v; }
      else { v = gray[p]; }
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(id, 0, 0);
  } catch {}
  try { URL.revokeObjectURL(img.src); } catch {}
  return canvas;
}

// Which OCR model fits each meter. Electric/gas/solar are digital 7-segment
// LCD/LED displays → the "ssd" model (trained on seven-segment digits) reads
// them far better than generic "eng". Water is a mechanical rolling counter →
// plain "eng" handles those printed digits.
const OCR_MODEL = { electric: "ssd", gas: "ssd", solar: "ssd", water: "eng" };

async function makeWorker(Tesseract, model) {
  const worker = model === "ssd"
    ? await Tesseract.createWorker("ssd", 1, TESSERACT_OPTS)
    : await Tesseract.createWorker("eng", 1, TESSERACT_OPTS);
  // PSM 7 = treat the image as a SINGLE TEXT LINE. A cropped meter reading is one
  // line of digits, so this reads it as one number instead of fragmenting it into
  // several (which is what made the picker grab a wrong/"random" figure).
  await worker.setParameters({ tessedit_char_whitelist: "0123456789.", tessedit_pageseg_mode: "7" });
  return worker;
}

function extractCandidates(data) {
  const cands = [];
  for (const wd of (data?.words || [])) {
    const m = (wd.text || "").match(/\d+(?:\.\d+)?/);
    if (!m) continue;
    const val = parseFloat(m[0]);
    if (!Number.isFinite(val)) continue;
    const bbox = wd.bbox || {};
    cands.push({ val, height: (bbox.y1 - bbox.y0) || 0, conf: wd.confidence || 0, digits: String(Math.trunc(val)).length });
  }
  return cands;
}

// Recognise `sources` (one or more pre-processed canvases) with a single worker
// of the given model. Runs TWO segmentation passes per source — single-line
// (PSM 7, ideal when the user boxed just the digits) and block (PSM 6, rescues
// crops that also caught a label line like "Geleverd laag:") — and merges the
// candidates; the plausibility picker downstream chooses the sane one.
async function recognizeAll(Tesseract, model, sources) {
  const worker = await makeWorker(Tesseract, model);
  let cands = [], text = "", confidence = 0;
  try {
    for (const psm of ["7", "6"]) {
      await worker.setParameters({ tessedit_pageseg_mode: psm }).catch(() => {});
      for (const src of sources) {
        if (!src) continue;
        const data = await worker.recognize(src).then(r => r.data).catch(() => null);
        if (!data) continue;
        cands = cands.concat(extractCandidates(data));
        if (data.text && data.text.trim().length > text.trim().length) text = data.text;
        confidence = Math.max(confidence, data.confidence || 0);
      }
    }
  } finally {
    try { await worker.terminate(); } catch {}
  }
  return { cands, text, confidence };
}

function ocrBackendBase() {
  const b = (OCR_API || REWARD_API).trim();
  return b ? b.replace(/\/$/, "") : "";
}

// A photo in a format the server's photo check can't read (HEIC from a phone set
// to "high efficiency", say) is refused there. Re-encode it to JPEG here when this
// browser can decode it; JPEG/PNG/WebP/GIF go up untouched, so their EXIF date —
// which the server uses to refuse old photos — survives.
const UPLOADABLE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
export async function uploadablePhoto(file) {
  if (!file || UPLOADABLE.has(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
    return blob || file;
  } catch {
    return file; // can't decode it here either — send as is, the server will say so
  }
}

// Every call to our backend or a VeChain node gets a deadline. A Render service
// waking from sleep can take a minute, and without one the app sat on "OCR…" or
// "Submitting…" for good. Payouts get longer: they wait for the chain.
const PAYOUT_MS = 120000;
// ── Device recognition (see server/device.js) ──────────────────────────────────
// One phone with a handful of wallets is the cheapest way to farm, so payouts carry
// two things about the phone: a random install id kept in this app's storage (the
// same for every wallet used here), and a SHA-256 of what the browser reports about
// the hardware. Only these two values leave the phone; neither says who you are.
let devicePromise = null;
const toHex = (bytes) => [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
function deviceInfo() {
  if (!devicePromise) devicePromise = (async () => {
    let id = "";
    try { id = localStorage.getItem("gul_device_id") || ""; } catch { /* no storage */ }
    if (!/^[0-9a-f]{32}$/.test(id)) {
      const b = new Uint8Array(16);
      crypto.getRandomValues(b);
      id = toHex(b);
      try { localStorage.setItem("gul_device_id", id); } catch { /* no storage */ }
    }
    let fp = "";
    try {
      // Sorted: some Android phones swap width and height when turned.
      const parts = [[screen.width, screen.height].sort((a, b) => a - b), screen.colorDepth, window.devicePixelRatio,
        Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language, navigator.platform,
        navigator.hardwareConcurrency, navigator.deviceMemory, navigator.maxTouchPoints];
      try {
        const gl = document.createElement("canvas").getContext("webgl");
        const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
        if (ext) parts.push(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      } catch { /* no WebGL */ }
      try {
        const c = document.createElement("canvas");
        c.width = 220; c.height = 30;
        const x = c.getContext("2d");
        x.textBaseline = "top"; x.font = "16px Arial";
        x.fillStyle = "#f60"; x.fillRect(100, 1, 62, 20);
        x.fillStyle = "#069"; x.fillText("GreenUtilityLog 1.8.0 kWh", 2, 2);
        parts.push(c.toDataURL());
      } catch { /* no canvas */ }
      fp = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)))));
    } catch { /* no crypto.subtle: the install id alone */ }
    return fp ? { id, fp } : { id };
  })();
  return devicePromise;
}

// The app's language for the reward server, which then answers its errors in it
// (server/messages.js). Only on requests that already need a CORS preflight (a
// POST, or our own headers), so a plain GET doesn't gain one.
function withLang(url, opts) {
  if (!String(url).startsWith(REWARD_API.replace(/\/$/, ""))) return opts;
  const custom = opts.headers && Object.keys(opts.headers).length;
  if (String(opts.method || "GET").toUpperCase() === "GET" && !custom) return opts;
  return { ...opts, headers: { ...(opts.headers || {}), "X-GUL-Lang": getLang() } };
}
export async function fetchT(url, opts = {}, ms = 30000) {
  opts = withLang(url, opts);
  const own = !opts.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  try {
    return await fetch(url, own ? { ...opts, signal: AbortSignal.timeout(ms) } : opts);
  } catch (e) {
    if (own && e?.name === "TimeoutError") {
      throw new Error(ms >= PAYOUT_MS
        ? t("net.timeoutPay")
        : t("net.timeout"));
    }
    // No answer at all: the browser only says "Failed to fetch" / "Load failed".
    // That is a dropped connection, the phone offline, or an answer it could not
    // read — say so in the user's language instead of the browser's words.
    if (e instanceof TypeError) {
      throw new Error(ms >= PAYOUT_MS
        ? t("net.unreachablePay")
        : t("net.unreachable"));
    }
    throw e;
  }
}

// An error that remembers the HTTP status it came from. A 4xx is the server's
// final word on that request; anything else — a timeout, a dropped connection, a
// 5xx — leaves open whether a payout went out before it failed.
// `en` is the server's English text when it answered in the app's language: code
// that acts on what a refusal says reads that, not the translation.
function httpError(message, status, en) {
  const e = new Error(message);
  e.status = status;
  e.en = en || message;
  return e;
}
const isRefusal = (e) => e?.status >= 400 && e?.status < 500;

function blobToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// Read an image via the backend's Google Vision OCR. Returns the detected text, or
// null when no backend is configured or the call fails (caller falls back to the
// in-browser OCR). Used for both the cropped reading and the full-photo serial.
// Ask the backend's OCR (Roboflow / custom model / Google Vision) to read an image.
// Returns { text, numbers } or null when no backend is set or every provider misses.
async function remoteOcr(file) {
  const base = ocrBackendBase();
  if (!base) return null;
  try {
    const image = await blobToBase64(file);
    if (!image) return null;
    const res = await fetchT(`${base}/ocr`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
    }, 45000);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.ok === false) return null;
    const text = typeof data.text === "string" ? data.text : "";
    const numbers = Array.isArray(data.numbers) ? data.numbers.map(Number).filter(Number.isFinite) : [];
    if (!text && !numbers.length) return null;
    return { text, numbers };
  } catch {
    return null;
  }
}

// Call Roboflow's hosted meter model directly from the app (no backend). Assembles
// the reading by sorting the detected digits left-to-right. Returns { text, numbers }
// or null when not configured / nothing detected.
async function roboflowDirect(file) {
  if (!ROBOFLOW_MODEL || !ROBOFLOW_API_KEY) return null;
  try {
    const image = await blobToBase64(file);
    if (!image) return null;
    const res = await fetchT(`https://serverless.roboflow.com/${ROBOFLOW_MODEL}?api_key=${ROBOFLOW_API_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: image,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const preds = data?.predictions;
    if (!Array.isArray(preds) || !preds.length) return null;
    const text = preds
      .filter(p => (p.confidence ?? 1) >= 0.3)
      .sort((a, b) => (a.x ?? 0) - (b.x ?? 0))
      .map(p => String(p.class ?? "").replace(/[^0-9.]/g, ""))
      .join("");
    if (!text) return null;
    const numbers = (text.match(/\d+(?:[.,]\d+)?/g) || []).map(s => parseFloat(s.replace(",", "."))).filter(Number.isFinite);
    return { text, numbers };
  } catch {
    return null;
  }
}

export async function runOCR(file, claimedReading, utilId) {
  // Prefer a trained-model OCR when available — much more reliable than Tesseract.
  // First the backend's /ocr (key hidden), then Roboflow called straight from the
  // app (no backend needed). Fall back to in-browser OCR if both miss.
  const remote = await remoteOcr(file) || await roboflowDirect(file);
  if (remote) {
    const nums = remote.numbers.length
      ? remote.numbers
      : (remote.text.match(/\d+(?:[.,]\d+)?/g) || []).map(s => parseFloat(s.replace(",", "."))).filter(Number.isFinite);
    return { matched: true, ocrNums: nums, ocrBest: pickMeterReading(nums), ocrConfidence: 90, remote: true };
  }
  // Offline the worker and its WebAssembly can't load, and the attempt only ends
  // in an uncaught error from inside the worker. The reading is typed and queued
  // either way; the server checks the photo itself when it is sent.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { matched: true, ocrNums: [], ocrBest: null, ocrConfidence: 0, ocrFailed: true };
  }
  try {
    const Tesseract = await loadTesseract();
    const model = OCR_MODEL[utilId] || "eng";
    const digital = OCR_MODEL[utilId] === "ssd";

    // Binarised normal pass; for digital displays also a binarised INVERTED pass
    // (LED/LCD digits are often light-on-dark) — merge both for robustness.
    const normal = await preprocessForOCR(file, false).catch(() => file);
    const grey   = await preprocessForOCR(file, false, false).catch(() => null); // sharp photos read better un-binarised
    const sources = [normal];
    if (grey) sources.push(grey);
    if (digital) { const inv = await preprocessForOCR(file, true).catch(() => null); if (inv) sources.push(inv); }

    let { cands, text, confidence } = await recognizeAll(Tesseract, model, sources).catch(() => ({ cands: [], text: "", confidence: 0 }));
    // Fall back to eng if the 7-segment model couldn't load / found nothing.
    if (!cands.length && model !== "eng") {
      const r = await recognizeAll(Tesseract, "eng", [normal]).catch(() => ({ cands: [], text: "", confidence: 0 }));
      cands = r.cands; text = r.text || text; confidence = Math.max(confidence, r.confidence);
    }

    const nums = cands.length ? cands.map(c => c.val) : (text.match(/\d+(\.\d+)?/g) || []).map(Number);
    const best = pickBestReading(cands);
    if (!nums.length) return { matched: false, ocrNums: [], ocrBest: null, ocrConfidence: confidence, reason: "No digits detected" };

    const claimed = parseFloat(claimedReading);
    if (!claimed || isNaN(claimed)) return { matched: true, ocrNums: nums, ocrBest: best, ocrConfidence: confidence };

    const match = nums.find(n => Math.abs(n - claimed) / claimed < 0.08);
    if (!match) {
      const claimedStr = String(Math.round(claimed));
      const partialMatch = nums.find(n => String(Math.round(n)).includes(claimedStr.slice(-4)));
      if (partialMatch) return { matched: true, ocrNums: nums, ocrBest: best, ocrConfidence: confidence, partialMatch: true };
      return { matched: false, ocrNums: nums, ocrBest: best, ocrConfidence: confidence, reason: `OCR reads ${nums[0]} — entered ${claimed}` };
    }
    return { matched: true, ocrNums: nums, ocrBest: best, ocrConfidence: confidence };
  } catch (e) {
    return { matched: true, ocrNums: [], ocrBest: null, ocrConfidence: 0, ocrFailed: true };
  }
}

// Read all alphanumeric text from the FULL photo (serials are letters+digits, so
// the digit-only reading OCR can't see them). Used to confirm the registered meter
// number is actually visible on the photographed meter.
export async function ocrFullText(file) {
  // Backend OCR first — a trained model / Vision reads serials far better.
  const remote = await remoteOcr(file);
  if (remote) return (remote.text || remote.numbers.join(" ")).toUpperCase();
  if (typeof navigator !== "undefined" && navigator.onLine === false) return ""; // see runOCR
  try {
    const Tesseract = await loadTesseract();
    if (!Tesseract?.createWorker) return "";
    const src = await preprocessForOCR(file, false, false).catch(() => file); // greyscale full image
    const worker = await Tesseract.createWorker("eng", 1, TESSERACT_OPTS);
    try {
      await worker.setParameters({ tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", tessedit_pageseg_mode: "6" });
      const data = await worker.recognize(src).then(r => r.data).catch(() => null);
      return (data?.text || "").toUpperCase();
    } finally { try { await worker.terminate(); } catch {} }
  } catch { return ""; }
}

// Lenient check: does the registered meter number appear in the photo's text? Tries
// the whole number, then a strong contiguous segment (OCR often drops a character
// on a small serial label). Returns true only on a confident hit — a miss is left
// to the caller to FLAG (never block), since serials are small/hard to read.
export function meterNoMatches(meterNo, text) {
  const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = norm(meterNo), t = norm(text);
  if (!m || m.length < 4 || !t) return false;
  if (t.includes(m)) return true;
  const segLen = Math.min(m.length, Math.max(6, Math.ceil(m.length * 0.6)));
  for (let i = 0; i + segLen <= m.length; i++) {
    if (t.includes(m.slice(i, i + segLen))) return true;
  }
  return false;
}

// From word-level OCR candidates, pick the largest digits (the display reading),
// tie-broken by confidence then digit count.
function pickBestReading(cands) {
  if (!cands || !cands.length) return null;
  const top = [...cands].sort((a, b) => (b.height - a.height) || (b.conf - a.conf) || (b.digits - a.digits))[0];
  return top ? top.val : null;
}

// Fallback when only a plain number list is available: most digits, then largest.
function pickMeterReading(nums) {
  if (!nums || !nums.length) return null;
  return [...nums].sort((a, b) => {
    const da = String(Math.trunc(a)).length, db = String(Math.trunc(b)).length;
    return db - da || b - a;
  })[0];
}

export function computeSecurityScore({ ocrMatched, ocrFailed, ocrConfidence, plausible, anomaly, hashOk, fileOk, screenshotOk }) {
  let score = 100;
  if (!hashOk)       score -= 50;
  if (!fileOk)       score -= 20;
  if (!screenshotOk) score -= 25;
  if (ocrFailed)     score -= 15;            // couldn't read — soft penalty, not a free pass
  else if (!ocrMatched) score -= 30;
  if (!plausible)    score -= 40;
  if (anomaly)       score -= 30;
  if (ocrConfidence > 0 && ocrConfidence < 50) score -= 10;
  return Math.max(0, Math.round(score));
}

// ────────────────────────────────────────────────────────────────────────────
// CSS GENERATOR
// ────────────────────────────────────────────────────────────────────────────

function makeCSS(T) {
  return `
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}
html,body{background:${T.bg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:${T.text};min-height:100vh;}
.app{max-width:420px;margin:0 auto;min-height:100vh;background:${T.bg};position:relative;transition:background .25s;}
/* dapp-kit's wallet modal defaults to z-index 100, which is BELOW our connect
   gate (410) — so on tap it would open hidden behind the gate. Force it on top. */
vdk-modal{--vdk-modal-z-index:99999 !important;}
.z1{position:relative;z-index:1;}
/* Room under the content for the fixed menu bar (.bnav: about 70px, plus the phone's
   gesture-bar area), with some air, so the last thing on a page (the photo tips) is
   never behind the bar. The gesture-bar area is --gul-safe-bottom (main.jsx): the
   phone's own, up to 56px (an iPhone's home indicator, Android's button bar). VeWorld on Android reports
   about 60px while its system buttons already sit below the page, and the bar had a
   band of empty space under it (owner's screenshot, 2026-11-15). */
.scr{padding-bottom:calc(100px + var(--gul-safe-bottom, 0px));}

/* 100dvh (not 100vh) so mobile browser chrome can't push the CTA below the fold;
   overflow-y:auto keeps it usable on very short screens. */
.intro-screen{position:fixed;inset:0;background:linear-gradient(135deg,#1a3326 0%,#264d3a 100%);z-index:400;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px 28px 32px;height:100vh;height:100dvh;overflow-y:auto;}
.intro-hero{display:flex;flex-direction:column;align-items:center;gap:0;animation:intro-slideup .6s ease;}
.intro-icon{font-size:88px;margin-bottom:24px;animation:intro-bounce 1.2s ease-in-out infinite;display:block;}
.intro-title{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:32px;font-weight:800;color:#fff;text-align:center;line-height:1.2;letter-spacing:-0.6px;max-width:320px;margin-bottom:12px;}
.intro-sub{font-size:15px;color:rgba(255,255,255,0.75);text-align:center;line-height:1.6;max-width:320px;margin-bottom:24px;}
.intro-dots{display:flex;gap:6px;margin-top:32px;}
.intro-dot{width:6px;height:6px;border-radius:50%;background:rgba(255,255,255,0.3);transition:all .3s;cursor:pointer;}
.intro-dot.active{width:24px;background:#4CAF50;border-radius:3px;}
.intro-btn{margin-top:40px;width:100%;max-width:280px;min-height:52px;background:#e6f2ea;border:none;border-radius:8px;padding:15px;color:#14301f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:16px;font-weight:800;cursor:pointer;transition:all .2s;text-transform:none;letter-spacing:0;box-shadow:0 8px 24px rgba(0,0,0,0.25);}
/* The one primary button on the dark green screens (intro, connect): light on
   dark, 12:1. It used to be the background's own green and read as disabled. */
.intro-btn:hover{background:#ffffff;box-shadow:0 12px 32px rgba(0,0,0,0.3);transform:translateY(-2px);}
.intro-btn:focus-visible{outline:3px solid #a8e0bd;outline-offset:3px;}
.intro-skip{margin-top:14px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.6);cursor:pointer;background:none;border:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
.intro-skip:hover{color:rgba(255,255,255,0.9);}
@keyframes intro-slideup{from{transform:translateY(20px);opacity:0}to{transform:translateY(0);opacity:1}}
@keyframes intro-bounce{0%,100%{transform:translateY(0)}50%{transform:translateY(-12px)}}
.gi-track{position:relative;flex:1;width:100%;display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.gi-track::-webkit-scrollbar{display:none}
.pi{justify-content:flex-start;padding:0;overflow:hidden;background:linear-gradient(180deg,#13281d 0%,#1d3a2b 100%)}
.pi-top{width:100%;max-width:440px;display:flex;align-items:center;gap:10px;padding:calc(env(safe-area-inset-top,0px) + 14px) 24px 0;color:#fff;font-size:14px;font-weight:700;letter-spacing:-.1px;min-height:58px}
.pi-skip{margin-left:auto;background:none;border:none;color:rgba(255,255,255,.72);font-size:13px;font-weight:600;min-height:44px;padding:0 4px;cursor:pointer}
.pi-skip:hover,.pi-skip:focus-visible{color:#fff}
.pi-slide{flex:0 0 100%;scroll-snap-align:center;scroll-snap-stop:always;display:flex;justify-content:center;overflow-y:auto;padding:0 24px}
.pi-body{width:100%;max-width:392px;margin:auto 0;padding:20px 0;text-align:left;opacity:0;transition:opacity .35s ease}
.pi-slide.on .pi-body{opacity:1}
.pi-k{font-size:11px;font-weight:700;letter-spacing:.9px;text-transform:uppercase;color:#a8e0bd;margin:0 0 10px}
.pi-t{font-size:28px;line-height:1.18;letter-spacing:-.6px;font-weight:800;color:#fff;margin:0 0 12px}
.pi-s{font-size:14.5px;line-height:1.55;color:rgba(255,255,255,.75);margin:0}
.pi-list{list-style:none;margin:20px 0 0;padding:0;border-top:1px solid rgba(255,255,255,.14)}
.pi-li{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-bottom:1px solid rgba(255,255,255,.14)}
.pi-li b{display:block;font-size:14px;font-weight:700;color:#fff;line-height:1.4}
.pi-li span:not(.pi-ic):not(.pi-num){display:block;font-size:12.5px;color:rgba(255,255,255,.72);margin-top:2px;line-height:1.45}
.pi-ic{width:32px;height:32px;border-radius:8px;background:rgba(168,224,189,.12);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.pi-ic svg{width:17px;height:17px;stroke:#a8e0bd;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.pi-num{width:24px;height:24px;border-radius:50%;border:1.5px solid #a8e0bd;color:#a8e0bd;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:1px}
.pi-calc{margin-top:18px;border:1px solid rgba(255,255,255,.14);border-radius:12px;padding:12px 14px;background:rgba(255,255,255,.04)}
.pi-r{display:flex;justify-content:space-between;gap:10px;font-size:13px;color:rgba(255,255,255,.75);padding:3px 0}
.pi-r b{color:#fff;font-weight:700;white-space:nowrap}
.pi-r.tot{border-top:1px solid rgba(255,255,255,.14);margin-top:6px;padding-top:8px}
.pi-r.tot b{color:#a8e0bd}
.pi-bar{height:6px;border-radius:3px;background:rgba(255,255,255,.12);margin:6px 0 4px;overflow:hidden}
.pi-bar i{display:block;height:100%;width:75%;border-radius:3px;background:#a8e0bd}
.pi-note{font-size:12.5px;color:rgba(255,255,255,.75);margin:14px 0 0;line-height:1.5}
.pi-note a{color:#fff;font-weight:700}
.pi-foot{width:100%;max-width:440px;padding:8px 24px calc(env(safe-area-inset-bottom,0px) + 22px)}
@media (prefers-reduced-motion: reduce){.pi-body{transition:none}}

.hdr{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:${T.white};border-bottom:1px solid ${T.border};position:sticky;top:${BANNER_H}px;z-index:20;transition:background .25s;gap:16px;}
.logo{display:flex;align-items:center;gap:10px;flex:1;min-width:0;}
.logo-mark{width:30px;height:30px;border-radius:6px;background:linear-gradient(135deg,#142c1e,#214834 55%,#3c6a50);display:flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;box-shadow:0 2px 8px ${T.shadow};font-weight:700;font-size:11px;}
.logo-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:800;color:${T.text};letter-spacing:-0.5px;line-height:1;}
.hdr-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;}
.dark-toggle{width:44px;height:44px;border-radius:6px;background:transparent;border:1px solid ${T.border};display:flex;align-items:center;justify-content:center;cursor:pointer;color:${T.textMid};transition:all .15s;flex-shrink:0;font-size:14px;}
.dark-toggle:hover{border-color:${T.green3};color:${T.green3};}
.wallet-pill{display:flex;align-items:center;gap:6px;background:transparent;border:1px solid ${T.border};border-radius:6px;padding:5px 10px;min-height:44px;box-sizing:border-box;cursor:pointer;transition:all .15s;flex-shrink:0;font-size:11px;font-weight:600;}
.wallet-pill:hover,.wallet-pill.connected{border-color:${T.green3};color:${T.green3};}
.wdot{width:5px;height:5px;border-radius:50%;background:${T.green3};animation:wpulse 2.5s infinite;flex-shrink:0;}
.wdot.off{background:${T.textSoft};animation:none;}
@keyframes wpulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.25;transform:scale(.65)}}
.waddr{font-family:'SF Mono',Menlo,'Courier New',monospace;font-size:10px;color:${T.textMid};letter-spacing:0;}
/* Phones: the name may take two lines rather than be cut to "Green Utility L",
   the buttons shrink a little, and the online dot only shows when OFFLINE.
   AFTER the rules it overrides — placed before them, it lost and did nothing. */
@media (max-width:430px){.hdr{padding:10px 12px;gap:8px;}.logo{gap:8px;}.logo-name{white-space:normal;font-size:14px;letter-spacing:-0.4px;line-height:1.1;}.hdr-actions{gap:6px;}.dark-toggle{width:44px;height:44px;}.hdr-online.is-online{display:none!important;}.wallet-pill{padding:5px 8px;}}

.hero{margin:16px 14px 0;border-radius:10px;border:1px solid ${T.border};background:${T.card};padding:22px;position:relative;overflow:hidden;}
.hero-label{font-size:11.5px;font-weight:700;letter-spacing:0;color:${T.textSoft};margin-bottom:12px;}
.hero-amount{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:44px;font-weight:800;color:${T.text};line-height:1;letter-spacing:-1px;font-variant-numeric:tabular-nums;}
.hero-amount span{font-size:14px;font-weight:700;color:${T.textSoft};margin-left:8px;letter-spacing:0;}
.hero-usd{font-size:10px;color:${T.textSoft};margin-top:8px;}
.hero-chips{display:flex;gap:0;margin-top:20px;padding-top:18px;border-top:1px solid ${T.border};}
.hchip{flex:1;padding-right:18px;margin-right:18px;border-right:1px solid ${T.border};}
.hchip:last-child{border-right:none;margin-right:0;padding-right:0;}
.hchip-val{font-size:20px;font-weight:800;color:${T.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1;font-variant-numeric:tabular-nums;}
.hchip-key{white-space:nowrap;font-size:11.5px;font-weight:700;letter-spacing:0;color:${T.textSoft};margin-top:5px;}

.sec{display:flex;align-items:center;gap:12px;margin:24px 14px 14px;padding:0;}
.sec-line{flex:1;height:1px;background:${T.border};}
.sec-txt{font-size:11.5px;font-weight:800;letter-spacing:0;color:${T.textSoft};}

.util-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:0 14px 16px;}
.ucard{background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:14px;transition:all .2s;cursor:pointer;}
.ucard:hover{border-color:${T.green3};}
.ucard-icon{width:32px;height:32px;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-bottom:12px;color:${T.green2};font-size:16px;}
.ucard-name{font-size:12px;font-weight:700;letter-spacing:0;color:${T.text};}
.ucard-reads{font-size:10px;color:${T.textSoft};margin-top:4px;font-weight:500;}
.ucard-b3tr{font-size:16px;font-weight:800;margin-top:9px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-variant-numeric:tabular-nums;}

.calendar{margin:0 14px 14px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:16px;}
.cal-hdr{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:13px;}
.cal-month{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;font-weight:800;letter-spacing:0;color:${T.text};}
.cal-streak{font-size:11px;font-weight:600;color:${T.green3};display:flex;align-items:center;gap:5px;}
.cal-streak svg{width:15px;height:15px;}
.cal-days-hdr{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;margin-bottom:4px;}
.cal-day-name{text-align:center;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:${T.textSoft};}
.cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;}
.cal-cell{aspect-ratio:1;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:500;color:${T.textSoft};background:${T.bgAlt};}
.cal-cell.has-sub{background:${T.green1};color:${T === DARK ? T.bg : "#fff"};font-weight:600;}
.cal-cell.today{outline:1.5px solid ${T.green3};outline-offset:-1px;}
.cal-cell.empty{opacity:0;}

.hitem{margin:0 14px 6px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:13px 14px;display:flex;align-items:center;gap:12px;transition:all .2s;}
.hitem:hover{border-color:${T.green3};}
.hicon{width:32px;height:32px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:16px;flex-shrink:0;}
.hinfo{flex:1;min-width:0;}
.htitle{font-size:12px;font-weight:700;letter-spacing:0;color:${T.text};}
.hdate{font-size:11.5px;color:${T.textSoft};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin-top:2px;}
.hright{text-align:right;flex-shrink:0;}
.hb3tr{font-size:16px;font-weight:800;color:${T.green1};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-variant-numeric:tabular-nums;}
.hstatus{font-size:10px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;padding:1px 5px;border-radius:999px;margin-top:4px;display:inline-block;}
.s-confirmed{background:${T.green5};color:${T.green2};border:1px solid ${T.green4};}
.s-pending{background:rgba(230,160,40,.12);color:${T === DARK ? "#e7b45a" : "#8a5a00"};border:1px solid rgba(230,160,40,.45);}
.s-failed{background:rgba(220,80,60,.10);color:#c0392b;border:1px solid rgba(220,80,60,.45);}
.s-recorded{background:${T.bgAlt};color:${T.textMid};border:1px solid ${T.border};}

.sub-header{padding:20px 18px 10px;}
.sub-title{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:22px;font-weight:800;color:${T.text};letter-spacing:-0.4px;}
.sub-sub{font-size:12px;color:${T.textSoft};margin-top:4px;letter-spacing:0;}
.util-selector{display:grid;grid-template-columns:repeat(${UTILS.length},1fr);margin:0 14px 14px;border:1px solid ${T.border};border-radius:6px;overflow:hidden;}
.utab{display:flex;flex-direction:column;align-items:center;gap:3px;background:${T.card};border-right:1px solid ${T.border};padding:10px 4px;cursor:pointer;transition:background .12s,color .12s;font-size:11.5px;font-weight:700;letter-spacing:0;color:${T.textSoft};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;border-radius:0;}
.utab:last-child{border-right:none;}
.utab:hover,.utab.active{background:var(--ubg);color:var(--uc);}
.utab-icon{font-size:18px;}

.verify-zone{margin:0 14px 12px;border-radius:10px;overflow:hidden;border:1px solid ${T.border};background:${T.card};transition:border-color .15s;cursor:pointer;}
.verify-zone:hover{border-color:${T.green3};}
.verify-zone.verified{background:${T.green5};}
.verify-zone.error{border-color:${T.gas};background:${T.gasBg};}
.vz-idle{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:26px;text-align:center;}
.vz-icon{font-size:26px;margin-bottom:2px;}
.vz-title{font-size:12px;font-weight:700;letter-spacing:0;color:${T.text};}
.vz-sub{font-size:10px;color:${T.textSoft};}
.vz-meter{font-size:10px;font-weight:700;font-family:'SF Mono',Menlo,'Courier New',monospace;color:${T.green1};background:${T.bgAlt};border:1px solid ${T.border};border-radius:6px;padding:2px 8px;letter-spacing:.4px;}
.vz-verifying{display:flex;flex-direction:column;align-items:center;gap:12px;padding:26px;}
.ai-ring{width:36px;height:36px;border-radius:50%;border:2px solid ${T.border};border-top-color:${T.green3};animation:spin .8s linear infinite;}
@keyframes spin{to{transform:rotate(360deg)}}
.ai-steps{display:flex;flex-direction:column;gap:2px;width:100%;}
.ai-step{display:flex;align-items:center;gap:8px;font-size:10px;font-weight:500;color:${T.textSoft};padding:4px 10px;border-radius:6px;transition:color .2s;}
.ai-step.done{color:${T.green3};}
.ai-step.active{color:${T.text};font-weight:700;}
.ai-step-icon{font-size:10px;width:12px;text-align:center;}
.vz-result{padding:14px 16px;}
.vr-header{display:flex;align-items:center;gap:8px;margin-bottom:8px;}
.vr-badge{display:flex;align-items:center;gap:4px;background:transparent;border:1px solid ${T.green3};border-radius:999px;padding:3px 7px;font-size:11.5px;font-weight:700;color:${T.green3};letter-spacing:0;}
.vr-confidence{font-size:10px;color:${T.textSoft};margin-left:auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
.vr-summary{font-size:11px;color:${T.textMid};line-height:1.55;}
.vr-retry{font-size:11.5px;font-weight:700;color:${T.green3};margin-top:7px;cursor:pointer;letter-spacing:0;}
.vz-photo{width:100%;max-height:160px;object-fit:cover;border-radius:6px;border:1px solid ${T.border};margin-bottom:10px;display:block;}
.vz-photo.sm{max-height:90px;}

.form-card{margin:0 14px 14px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:16px;}
.irow{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;}
.igroup{display:flex;flex-direction:column;gap:4px;}
.ilabel{font-size:11.5px;font-weight:700;letter-spacing:0;color:${T.textSoft};display:flex;align-items:center;gap:6px;}
.utag{border-radius:4px;padding:1px 4px;font-size:10.5px;font-weight:700;background:var(--ubg);color:var(--uc);border:1px solid var(--uborder);text-transform:uppercase;letter-spacing:.6px;}
.ifield{width:100%;min-height:44px;box-sizing:border-box;background:${T.bg};border:1px solid ${T === DARK ? T.border : "#8f8a80"};border-radius:6px;padding:10px;color:${T.text};font-family:'SF Mono',Menlo,'Courier New',monospace;font-size:16px;transition:border-color .15s;}
.ifield:focus{border-color:var(--uc,${T.green3});}
/* The registration fields type in a monospace font; their example text in that
   font read as an already-filled value ("Huidige stand · bv. 3834"). */
.ob-in::placeholder{color:${T.textSoft};opacity:1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-style:italic;}
.ifield::placeholder{color:${T.textSoft};opacity:1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;}
.reward-preview{background:${T.bgAlt};border:1px solid ${T.border};border-left:1px solid ${T.border};border-radius:6px;padding:12px 13px;display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;}
.rp-label{font-size:11.5px;font-weight:700;letter-spacing:0;color:${T.textSoft};}
.rp-rate{font-size:11.5px;color:${T.textSoft};margin-top:3px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
.rp-val{font-size:28px;font-weight:800;color:${T.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;letter-spacing:-0.5px;font-variant-numeric:tabular-nums;}
.rp-b3tr{font-size:11.5px;color:${T.textSoft};letter-spacing:0;}
.sbtn{width:100%;background:${T.green2};border:none;border-radius:6px;padding:14px;color:${T === DARK ? T.bg : "#fff"};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:800;cursor:pointer;transition:all .2s;letter-spacing:0;text-transform:none;display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;}
.sbtn:hover:not(:disabled){box-shadow:none;transform:none;filter:brightness(1.08);}
.sbtn:disabled{opacity:.4;cursor:not-allowed;}

.page-title{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:22px;font-weight:800;color:${T.text};padding:20px 18px 4px;letter-spacing:-0.4px;}
.chart-card{margin:0 14px 10px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:16px;}
.chart-hdr{display:flex;align-items:center;justify-content:space-between;margin-bottom:13px;}
.chart-title{font-size:12px;font-weight:700;letter-spacing:0;color:${T.text};}
.chart-bars{display:flex;align-items:flex-end;gap:5px;height:68px;}
.chart-bar-wrap{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;}
.chart-bar{width:100%;border-radius:3px 3px 0 0;min-height:3px;transition:all .3s;cursor:pointer;}
.chart-bar:hover{filter:brightness(1.2);}
.chart-val{font-size:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:${T.textSoft};text-align:center;}
.chart-lbl{font-size:11.5px;font-weight:600;letter-spacing:0;color:${T.textSoft};text-align:center;}

.lb-hero{margin:14px 14px 0;border-radius:10px;border:1px solid ${T.border};border-left:1px solid ${T.border};background:${T.card};padding:20px;}
.lb-hero-rank{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:48px;font-weight:800;color:${T.text};line-height:1;letter-spacing:-2px;font-variant-numeric:tabular-nums;}
.lb-item{margin:0 14px 6px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:12px 14px;display:flex;align-items:center;gap:11px;transition:all .2s;}
.lb-item:hover{border-color:${T.green3};}
.lb-item.me{border-left:1px solid ${T.green3};border-color:${T.green3};}
.lb-rank{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;font-weight:700;color:${T.textSoft};width:22px;text-align:center;flex-shrink:0;font-variant-numeric:tabular-nums;}
.lb-name{font-size:12.5px;font-weight:700;text-transform:none;letter-spacing:0;color:${T.text};display:flex;align-items:center;gap:6px;}
.lb-b3tr{font-size:13px;font-weight:800;color:${T.green1};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-variant-numeric:tabular-nums;}

.profile-hero{margin:0 14px 14px;border:1px solid ${T.border};border-left:1px solid ${T.border};border-radius:10px;background:${T.card};padding:20px;}
.pname{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:20px;font-weight:800;color:${T.text};letter-spacing:-0.4px;}
.pstat-row{display:grid;grid-template-columns:repeat(2,1fr);gap:7px;margin:0 14px 14px;}
.pstat{background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:13px;text-align:center;}
.pstat-val{font-size:22px;font-weight:800;color:${T.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;letter-spacing:-0.5px;font-variant-numeric:tabular-nums;}
.pstat-key{font-size:11.5px;font-weight:600;letter-spacing:0;color:${T.textSoft};margin-top:3px;}
.toggle{width:34px;height:19px;border-radius:10px;background:${T.border};border:none;cursor:pointer;position:relative;transition:background .18s;flex-shrink:0;}
.toggle.on{background:${T.green3};}
.toggle-dot{position:absolute;top:3px;left:3px;width:13px;height:13px;border-radius:50%;background:#fff;transition:transform .16s;box-shadow:0 1px 2px rgba(0,0,0,.2);}
.toggle.on .toggle-dot{transform:translateX(15px);}
.setting-row{margin:0 14px 5px;background:${T.card};border:1px solid ${T.border};border-radius:10px;padding:11px 13px;display:flex;align-items:center;justify-content:space-between;cursor:pointer;transition:border-color .15s;}
.setting-row:hover{border-color:${T.green3};}
.sr-left{display:flex;align-items:center;gap:10px;}
.sr-icon{width:28px;height:28px;border-radius:6px;background:${T.bgAlt};display:flex;align-items:center;justify-content:center;font-size:13px;border:1px solid ${T.border};}
.sr-label{font-size:13px;font-weight:700;color:${T.text};}
.sr-sub{font-size:10px;color:${T.textSoft};margin-top:1px;}
.sr-right{display:flex;align-items:center;gap:6px;}

.bnav{position:fixed;bottom:0;left:50%;transform:translateX(-50%);width:100%;max-width:420px;background:${T.navBg};border-top:1px solid ${T.border};display:grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:10px 0 max(10px, var(--gul-safe-bottom, 0px));z-index:20;backdrop-filter:blur(20px);}
.nitem{display:flex;flex-direction:column;align-items:center;gap:4px;cursor:pointer;border:none;background:none;color:${T.textSoft};transition:all .18s;padding:6px 2px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;position:relative;}
.nitem.active{color:${T.green2};}
.nitem.active::before{content:'';position:absolute;top:-2px;left:50%;transform:translateX(-50%);width:20px;height:2px;background:${T.green3};border-radius:1px;}
.nicon{font-size:17px;width:30px;height:26px;display:flex;align-items:center;justify-content:center;color:inherit;}
.nlabel{font-size:11.5px;font-weight:700;letter-spacing:0;}

/* 400, above the admin screen's 320: at 200 every message the admin panel
   produced rendered UNDER it, so signing an action showed nothing at all.
   Any new full-screen overlay must stay below this. */
.toast{position:fixed;bottom:calc(84px + var(--gul-safe-bottom, 0px));left:50%;transform:translateX(-50%);background:${T.text};border-radius:8px;padding:10px 16px;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.25);font-weight:700;letter-spacing:.3px;color:${T.bg};z-index:400;width:max-content;max-width:min(88vw,420px);white-space:normal;overflow-wrap:anywhere;text-align:center;line-height:1.4;animation:toastin .18s ease;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
@keyframes toastin{from{opacity:0;transform:translateX(-50%) translateY(-5px)}to{opacity:1;transform:translateX(-50%) translateY(0)}}

.modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.55);backdrop-filter:blur(4px);z-index:100;display:flex;align-items:flex-end;justify-content:center;}
.modal{background:${T.card};border-radius:14px 14px 0 0;padding:24px 18px 36px;width:100%;max-width:420px;border-top:1px solid ${T.border};animation:slideup .22s ease;box-shadow:0 -4px 16px ${T.shadowMd};}
@keyframes slideup{from{transform:translateY(22px);opacity:0}to{transform:translateY(0);opacity:1}}
.modal-handle{width:28px;height:2px;background:${T.border};border-radius:1px;margin:0 auto 20px;}
.modal-title{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:20px;font-weight:800;color:${T.text};margin-bottom:4px;letter-spacing:-0.3px;}
.modal-opt{display:flex;align-items:center;gap:11px;background:${T.bg};border:1px solid ${T.border};border-radius:10px;padding:12px 13px;cursor:pointer;margin-bottom:7px;transition:border-color .15s;}
.modal-opt:hover{border-color:${T.green3};}
.modal-opt-icon{width:32px;height:32px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:16px;background:${T.bgAlt};border:1px solid ${T.border};}
.modal-opt-name{font-size:13px;font-weight:700;color:${T.text};}

.onboard{position:fixed;inset:${OVERLAY_INSET || 0};background:${T.bg};z-index:300;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:0 28px;}
.onboard::before,.onboard::after{content:"";display:block;flex:1 0 32px;}
.ob-icon{font-size:56px;margin-bottom:20px;animation:obpop .3s ease;}
.ob-title{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:28px;font-weight:800;color:${T.text};text-align:center;line-height:1.2;margin-bottom:12px;letter-spacing:-0.6px;}
.ob-sub{font-size:14px;color:${T.textMid};text-align:center;line-height:1.7;max-width:320px;}
@keyframes obpop{from{transform:scale(.82);opacity:0}to{transform:scale(1);opacity:1}}
.ob-dots{display:flex;gap:5px;margin-top:28px;}
.ob-dot{width:5px;height:5px;border-radius:13px;background:${T.border};transition:all .22s;border:12px solid transparent;background-clip:padding-box;box-sizing:content-box;margin:-12px -3px;cursor:pointer;}
.ob-dot.active{width:18px;background:${T.green1};}
.ob-btn{margin-top:24px;width:100%;max-width:280px;background:${T.green2};border:none;border-radius:6px;padding:15px;color:${T === DARK ? T.bg : "#fff"};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:800;cursor:pointer;transition:all .2s;text-transform:none;letter-spacing:0;min-height:48px;}
.ob-btn:hover{box-shadow:0 6px 20px rgba(26,51,38,0.3);transform:translateY(-1px);}
.ob-skip{margin-top:13px;font-size:11.5px;font-weight:700;letter-spacing:0;color:${T.textSoft};cursor:pointer;background:none;border:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}

.spin-sm{width:13px;height:13px;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:spin .7s linear infinite;display:inline-block;}
.filter-row{display:flex;gap:5px;padding:0 14px 13px;overflow-x:auto;}
.fchip{flex-shrink:0;padding:4px 11px;border-radius:2px;font-size:11.5px;font-weight:700;cursor:pointer;border:1px solid ${T.border};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;transition:all .12s;letter-spacing:0;background:${T.card};color:${T.textSoft};}
.fchip.active{background:${T.green1};color:${T === DARK ? T.bg : "#fff"};border-color:${T.green1};}

/* A visible focus ring for keyboard and switch users. !important because a dozen
   inputs set outline:none inline. Mouse and touch don't trigger :focus-visible. */
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,[role="button"]:focus-visible,[tabindex]:focus-visible{outline:2px solid ${T.green3}!important;outline-offset:2px;}
[data-lang-picker]:has(select:focus-visible){outline:2px solid ${T.green3};outline-offset:2px;}
/* iOS zooms the page into any field with text under 16px, and stays zoomed.
   On phone widths every field gets 16px, whatever its own style says. */
@media (max-width: 820px){input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select{font-size:16px!important;}}
/* Bouncing logos and pulsing dots loop for ever; people who asked their system for
   less motion get none. */
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important;}}
/* Text links and small controls that were 20-26 px tall: the tap area grows, the
   look doesn't. */
.tap44{position:relative;}
.tap44::after{content:"";position:absolute;inset:-10px -6px;}
`;
}

// ════════════════════════════════════════════════════════════════════════════
// COMPONENTS
// ════════════════════════════════════════════════════════════════════════════

// Full-screen gate shown after the intro until a wallet is connected, so the
// user signs in BEFORE reaching the dashboard. Once connected, every meter
// submission only needs a single signature (no separate login step).
// A phone browser with no wallet in it — most often the in-app browser of X,
// Telegram or Instagram after tapping a link in a post. dapp-kit's VeWorld button
// then sends the page to veworld.com, meant as a link that opens the VeWorld app;
// inside those in-app browsers it doesn't, and people land on VeWorld's website
// instead of back here. Say so before they tap, in their own language.

// The intro (the owner, 4 December: "not professional enough", after the playful
// version of 3 December): three calm slides — what it is, how it works, and (mainnet)
// who can take part. Line icons, no emoji, no confetti; only a short fade between
// slides, and none with "reduce motion" on the phone. Swipe, the dots or the button
// move between slides; Skip sits top right.
export const PI_ICON = {
  pulse: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  wallet: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18M16 15h2" /></>,
  medal: <><circle cx="12" cy="9" r="5" /><path d="M8.5 13 7 21l5-3 5 3-1.5-8" /></>,
  check: <path d="M4 12l5 5L20 6" />,
  passport: <><rect x="4" y="3" width="16" height="18" rx="2" /><circle cx="12" cy="10" r="3" /><path d="M8 17c1-2 7-2 8 0" /></>,
};

export function clampBox(b, dd) {
  if (!dd) return b;
  const nb = { ...b };
  nb.w = Math.max(48, Math.min(nb.w, dd.w));
  nb.h = Math.max(28, Math.min(nb.h, dd.h));
  nb.x = Math.max(0, Math.min(nb.x, dd.w - nb.w));
  nb.y = Math.max(0, Math.min(nb.y, dd.h - nb.h));
  return nb;
}

// Full-screen overlays behave as dialogs: focus moves in when one opens, Tab stays
// inside it, Escape closes it (when it can be closed) and focus goes back to where
// it was. Keyboard and screen-reader users used to tab out into the screen behind.
export function useDialog(onClose, label) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    // Read the element at each key press: a dialog that swaps its own view (admin's
    // wallet detail) renders a new root element under the same ref.
    const focusables = (el) => [...el.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')]
      .filter((n) => !n.disabled && n.getClientRects().length > 0);
    if (ref.current) (focusables(ref.current)[0] || ref.current).focus({ preventScroll: true });
    const onKey = (e) => {
      const el = ref.current;
      if (!el) return;
      // Only for the topmost dialog: one opened on top of this one holds the focus.
      const active = document.activeElement;
      if (!(el.contains(active) || active === document.body || !active)) return;
      if (e.key === "Escape" && closeRef.current) { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== "Tab") return;
      const f = focusables(el);
      if (!f.length) { e.preventDefault(); return; }
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (active === first || !el.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !el.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); try { if (before && document.contains(before)) before.focus({ preventScroll: true }); } catch { /* gone */ } };
  }, []);
  return { ref, role: "dialog", "aria-modal": "true", "aria-label": label, tabIndex: -1 };
}

// Old eco-bonus rows (the bonus has ended) still show in the history.
export const ECO_APPLIANCE_LABELS = { washer: () => t("hist.eco.washer"), dryer: () => t("hist.eco.dryer"), dishwasher: () => t("hist.eco.dishwasher") };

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
export const subTs = (s) => s.submittedAt || localDayTs(s.date) || 0;

// A device token is 24 random bytes in hex (server: /meter/pair). The token goes
// into shell commands and YAML the user pastes, so anything else — a tampered
// localStorage entry, an odd server answer — is never rendered or sent.
export const validDeviceToken = (t) => /^[0-9a-f]{48}$/.test(String(t || ""));

// CO2e grams avoided per unit saved — mirrors the server's on-chain impact model.
const CO2_PER_UNIT_UI = { electric: 400, gas: 1900, water: 0.34, solar: 400 };
const ECO_CO2_PER_CLAIM = 200;   // grams per eco-mode run (≈0.5 kWh saved)
const ECO_KWH_PER_CLAIM = 0.5;

// part: "impact" = only the three impact tiles, "charts" = only the charts below
// them (both used inside Progress); none = the whole screen.
// Impact, the same model as the on-chain proofs: each reading against the target
// over the days since that meter's previous reading. Shared by the Progress charts
// and the climate badge, so both show the same number.
export function impactOf(subs) {
  const usageOf = (s) => { const u = parseFloat(s.cur) - parseFloat(s.prev); return Number.isFinite(u) && u > 0 ? +u.toFixed(2) : 0; };
  // Failed payouts saved nothing on record: they don't count (the cards below leave them out too).
  const meterSubs = subs.filter(s => s.type !== "eco" && s.status !== "failed" && usageOf(s) > 0);
  const ecoSubs   = subs.filter(s => s.type === "eco");

  // Each reading is judged against the target over the days since that meter's
  // previous reading, exactly like the reward (and the on-chain proof). A meter's
  // first reading is its starting point and saves nothing. It used to be one day's
  // target for every reading, so anyone who didn't log daily saw too little saved.
  const spanOfSub = new Map();
  {
    const lastOf = {};
    const ordered = subs.filter(s => s.type !== "eco" && s.status !== "failed").sort((a, b) => subTs(a) - subTs(b));
    for (const s of ordered) {
      const k = `${s.type}:${String(s.meterNo || "").toLowerCase()}`;
      // The server's span when it gave one (it knows the previous reading even when
      // this phone doesn't); otherwise the time since this meter's previous row here.
      // A row with no earlier row here and no saving is taken as the meter's first
      // reading (the server once sent days: 1 for those): no span, as before.
      const serverDays = Number(s.days) > 0 && (lastOf[k] || Number(s.savedKwh) > 0) ? Number(s.days) : 0;
      spanOfSub.set(s, serverDays || (lastOf[k] ? spanDays(subTs(s) - subTs(lastOf[k])) : null));
      lastOf[k] = s;
    }
  }
  let co2g = ecoSubs.length * ECO_CO2_PER_CLAIM, kwhSaved = ecoSubs.length * ECO_KWH_PER_CLAIM;
  const savedOfSub = new Map(); // each electricity reading's saving, for the period chart and the outlook
  for (const s of meterSubs) {
    const bench = USAGE_BENCHMARK[s.type] ?? 0;
    if (SAVING_UTILS.has(s.type)) {
      const span = spanOfSub.get(s);
      // The saving the server paid on, when it said; else worked out here.
      const known = typeof s.savedKwh === "number" && Number.isFinite(s.savedKwh);
      if (!known && span == null) continue;
      const saved = known ? Math.max(0, s.savedKwh) : Math.max(0, bench * span - usageOf(s));
      co2g += saved * (CO2_PER_UNIT_UI[s.type] || 0);
      if (s.type === "electric") { kwhSaved += saved; savedOfSub.set(s, saved); }
    } else if (s.type === "solar") {
      co2g += usageOf(s) * CO2_PER_UNIT_UI.solar;
      kwhSaved += usageOf(s);
    }
  }
  return { usageOf, meterSubs, ecoSubs, spanOfSub, savedOfSub, co2g, kwhSaved };
}

// ── Personal touch: a name and an avatar, on this device only ─────────────────
// Kept per wallet in localStorage and never sent anywhere, so nobody else sees it
// and there is nothing to moderate. A .vet name, when the wallet has one, is shown
// without asking.
export const AVATARS = ["🌱", "🌿", "🌳", "🌻", "☀️", "⚡", "💧", "🔥", "🐝", "🦊", "🐢", "🚲"];
export const PROFILE_NAME_MAX = 24;
const profileKey = (w) => `greenlog_profile:${String(w || "").toLowerCase()}`;
// An own photo is shrunk to a 160 px square JPEG (~10 KB) before it is kept, so
// it fits comfortably in localStorage. Anything else found there is ignored.
const PHOTO_PREFIX = "data:image/jpeg;base64,";
const PHOTO_MAX_CHARS = 80000;
const EMPTY_PROFILE = { name: "", avatar: "", photo: "" };
export function loadProfile(w) {
  if (!w) return EMPTY_PROFILE;
  try {
    const p = JSON.parse(localStorage.getItem(profileKey(w)) || "{}");
    const photo = typeof p.photo === "string" && p.photo.startsWith(PHOTO_PREFIX) && p.photo.length <= PHOTO_MAX_CHARS ? p.photo : "";
    return { name: String(p.name || "").slice(0, PROFILE_NAME_MAX), avatar: AVATARS.includes(p.avatar) ? p.avatar : "", photo };
  } catch { return EMPTY_PROFILE; }
}
// Centre-crop to a square and scale down. Returns a data URL, or null when this
// browser can't decode the file (HEIC on most non-Apple browsers, say).
// Decode a picked photo. createImageBitmap first; when the browser lacks it or
// can't decode the format (older iOS WebViews, an iPhone HEIC photo on some
// phones), an <img> element, which uses the system's own decoder and turns the
// photo upright by its EXIF orientation.
async function decodePhoto(file) {
  try {
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { src: bmp, w: bmp.width, h: bmp.height };
    }
  } catch { /* fall through to <img> */ }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    return { src: img, w: img.naturalWidth, h: img.naturalHeight };
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
export async function profilePhotoFrom(file) {
  try {
    const { src, w, h } = await decodePhoto(file);
    if (!w || !h) return null;
    const side = Math.min(w, h);
    const c = document.createElement("canvas");
    c.width = c.height = 160;
    c.getContext("2d").drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 160, 160);
    const url = c.toDataURL("image/jpeg", 0.85);
    return url.startsWith(PHOTO_PREFIX) && url.length <= PHOTO_MAX_CHARS ? url : null;
  } catch { return null; }
}
export function saveProfile(w, p) {
  try { localStorage.setItem(profileKey(w), JSON.stringify(p)); return true; } catch { return false; }
}

// A list row that is a real button (keyboard and screen readers reach it).
// Line icons (the owner, 4 December: the calm look of the new intro, but with
// colour): one stroke style everywhere; menus and buttons stay neutral, tiles, rows,
// goals and badges get a soft colour per subject.
export const ICONS = {
  home: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  camera: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7l2-3h4l2 3" /><circle cx="12" cy="13.5" r="3.5" /></>,
  chart: <><path d="M4 4v16h16" /><path d="M8 15l4-4 3 3 5-6" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4.5 14.5-4.5 16 0" /></>,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17h.01" /></>,
  leaf: <><path d="M5 19c0-8 6-14 15-14 0 9-6 15-15 14z" /><path d="M5 19l8-8" /></>,
  bolt: <path d="M13 3L5 14h6l-1 7 8-11h-6z" />,
  flame: <path d="M12 21c-3.6 0-6-2.6-6-5.8 0-3.2 2.4-4.6 3.5-7.2.5 1.6 1.3 2.4 2.3 2.9C12 7.6 12.9 5 15 3c.4 3.4 3 5.6 3 10 0 4.6-2.5 8-6 8z" />,
  receipt: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>,
  invite: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c1-4.5 12-4.5 13 0" /><path d="M18 8v6M15 11h6" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  hash: <path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16" />,
  plug: <><path d="M9 3v5M15 3v5" /><path d="M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v4" /></>,
  file: <><path d="M14 3H6v18h12V7z" /><path d="M14 3v4h4M9 13h6M9 17h6" /></>,
  wallet: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18M16 15h2" /></>,
  book: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5M8 7h7" /></>,
  shield: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />,
  trash: <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>,
  crown: <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" />,
  trophy: <><path d="M8 4h8v5a4 4 0 0 1-8 0z" /><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  drop: <path d="M12 3c3.5 4.5 6 8 6 11a6 6 0 0 1-12 0c0-3 2.5-6.5 6-11z" />,
  rocket: <><path d="M9 15l-3-3c2-6 7-9 13-9 0 6-3 11-9 13z" /><path d="M6 12H3l3-4h4M12 18v3l4-3v-4" /><circle cx="15" cy="9" r="1.5" /></>,
  sprout: <><path d="M12 21v-9" /><path d="M12 12c-4 0-7-2.5-8-6.5 4 0 7 2.5 8 6.5zM12 12c4 0 7-2.5 8-6.5-4 0-7 2.5-8 6.5z" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  gem: <><path d="M6 4h12l3 5-9 11L3 9z" /><path d="M3 9h18M9 4l3 16 3-16" /></>,
  medal: <><circle cx="12" cy="14" r="6" /><path d="M8.5 9 6 3h4l2 4 2-4h4l-2.5 6" /></>,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  coin: <><circle cx="12" cy="12" r="9" /><path d="M9 9h4.5a1.5 1.5 0 0 1 0 3H9h5a1.5 1.5 0 0 1 0 3H9zM11 7v2M11 15v2" /></>,
};
// Soft colour per subject: [stroke, light background]; dark mode tints the stroke.
export const TINTS = {
  green: ["#2f7a52", "#dff0e4"], amber: ["#b7791f", "#f8ecd2"], orange: ["#c2552d", "#f9e2d8"],
  blue: ["#2f6fa8", "#dfeaf7"], purple: ["#6b5bb5", "#ebe6f8"], teal: ["#1f7f86", "#dbeff0"], grey: ["#7d8781", "#ebe7e0"],
};
export const TINTS_DARK = {
  green: ["#7fd1a2"], amber: ["#e8b85c"], orange: ["#ee9572"], blue: ["#86b6e6"], purple: ["#b2a5ee"], teal: ["#6cc6cc"], grey: ["#9aa39e"],
};
// A text from the language files that starts with an emoji, shown next to a line
// icon instead: without its emoji.
export const noLeadEmoji = (s) => String(s || "").replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "");

export const listCard = (T) => ({ margin: "0 14px 12px", background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" });

// The wallet's VeBetterDAO Galaxy Member NFT, read from chain, as a badge at the
// bottom of the account card: its picture, level name and level. A wallet without
// one gets a link to get one; a chain that can't be read says so instead of
// claiming there is none.
export const GM_PAGE = "https://governance.vebetterdao.org";
// Always mainnet, also in the testnet build: a user's GM NFT lives on mainnet, and
// the badge only reads (nothing is signed or sent).
const GM_NODE = NETWORKS.mainnet.node;
const GM_CONTRACT = NETWORKS.mainnet.contracts.GalaxyMember;
// The wallet's GM NFT as { status: "loading" | "ok" | "none" | "error", ...fields }.
export function useGalaxyMember(wallet) {
  const [gm, setGm] = useState({ status: "loading" });
  useEffect(() => {
    if (!wallet) { setGm({ status: "none" }); return; }
    const ctrl = new AbortController();
    setGm({ status: "loading" });
    fetchGalaxyMember({ node: GM_NODE, contract: GM_CONTRACT, address: wallet, signal: ctrl.signal })
      .then((r) => { if (ctrl.signal.aborted) return; setGm(!r ? { status: "none" } : r.error ? { status: "error" } : { status: "ok", ...r }); })
      .catch(() => { if (!ctrl.signal.aborted) setGm({ status: "error" }); });
    return () => ctrl.abort();
  }, [wallet]);
  return gm;
}
export const gmLevelName = (level) => (level >= 1 && level <= 10 ? t(`gm.lv.${level}`) : t("gm.level", { n: level }));
export const fmtB3tr = (x) => { try { return new Intl.NumberFormat(getLang(), { maximumFractionDigits: x >= 100 ? 0 : 2 }).format(x); } catch { return String(x); } };


// ════════════════════════════════════════════════════════════════════════════
// HELP & FAQ  — full-screen guide for new testers (no backend needed)
// ════════════════════════════════════════════════════════════════════════════
// The help is written for testnet ("test tokens, no real money"). On the mainnet
// build the two steps and two answers that say so are replaced — the ones that
// mention testnet in the English help, which sit at the same places in every
// language (scripts/check-langs.mjs checks that).
const atTestnet = (list, field) => list.map((x, i) => (/testnet/i.test(x[field]) ? i : -1)).filter((i) => i >= 0);
const [STEP_CONNECT, STEP_EARN] = atTestnet(HELP_I18N.en.steps, "d");
const [FAQ_REAL, FAQ_WALLET] = atTestnet(HELP_I18N.en.faqs, "a");
function forNetwork(L, h) {
  if (NETWORK !== "mainnet") return L;
  return { ...L,
    steps: L.steps.map((st, i) => (i === STEP_CONNECT ? { ...st, d: h.connect } : i === STEP_EARN ? { ...st, d: h.earn } : st)),
    faqs: L.faqs.map((f, i) => (i === FAQ_REAL ? { ...f, a: h.real } : i === FAQ_WALLET ? { ...f, a: h.wallet } : f)) };
}
// Help in `lang`: a built-in language from help.js, any other from its file in
// src/lang/ once loaded; English when there is none.
const helpCache = Object.create(null);
export function helpFor(lang) {
  if (helpCache[lang]) return helpCache[lang];
  const pack = langPack(lang);
  const L = HELP_I18N[lang] || (pack?.help ? { name: LANGS[lang], ...pack.help } : null);
  if (!L) return helpFor("en");
  return (helpCache[lang] = forNetwork(L, HELP_MAINNET[lang] || pack?.helpMainnet || HELP_MAINNET.en));
}

// ════════════════════════════════════════════════════════════════════════════
// MAIN APP
// ════════════════════════════════════════════════════════════════════════════

// Theme follows the device by default; an explicit toggle is remembered and
// from then on overrides the system preference.
const THEME_KEY = "greenlog_theme";
// Remembers which wallet the on-screen data belongs to, so a different wallet
// starts from a clean slate.
const WALLET_KEY = "greenlog_wallet";
function systemPrefersDark() {
  try { return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches); }
  catch { return false; }
}
function getInitialDark() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark") return true;
    if (saved === "light") return false;
  } catch {}
  return systemPrefersDark();
}

// Tappable rows are divs (for layout), marked role="button" + tabIndex so screen
// readers announce them and Tab reaches them. This makes Enter/Space press them,
// as it would a real button.
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (e) => {
    const el = e.target;
    if ((e.key === "Enter" || e.key === " ") && el instanceof HTMLElement && el.getAttribute("role") === "button" && el.tagName !== "BUTTON") {
      e.preventDefault();
      el.click();
    }
  });
}

export function TestnetBanner() {
  // Rendered next to <App> (main.jsx), so it follows a language change itself.
  const [, setLangState] = useState(getLang);
  useEffect(() => onLangChange(setLangState), []);
  if (!TESTNET_BANNER) return null;
  return (
    // One line, exactly BANNER_H tall: the header and overlays are offset by that.
    <div style={{position:"fixed",top:0,left:0,right:0,zIndex:2147483000,height:BANNER_H,boxSizing:"border-box",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",background:"#7a4a00",color:"#fff",fontSize:11,fontWeight:700,textAlign:"center",padding:"5px 12px",letterSpacing:".3px",lineHeight:"16px",fontFamily:"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif"}}>
      {t("testnet.banner")}
      {MAIN_APP_URL && <> · <a href={MAIN_APP_URL} style={{color:"#fff",textDecoration:"underline"}}>{t("testnet.realApp")}</a></>}
    </div>
  );
}

export default function App() {
  // Check if user has seen intro before
  const [showIntro, setShowIntro] = useState(() => {
    // Blocked storage (private mode, some in-app browsers) throws here, and this
    // runs before anything else renders — so it must not throw.
    try { return !localStorage.getItem('greenlog_seen_intro'); } catch { return true; }
  });
  const [needsBaselines, setNeedsBaselines] = useState(false);
  const [regUtils, setRegUtils]     = useState(null);   // which meters the registration screen shows
  const [regEdit, setRegEdit]       = useState(false);  // edit mode (from Settings) vs first setup
  const [baselines, setBaselines]   = useState({ electric:"", gas:"", water:"", solar:"" });

  // Open the meter registration overlay for a given set of utilities.
  const openRegistration = (utils = null, edit = false) => { setRegUtils(utils); setRegEdit(edit); setNeedsBaselines(true); };
  const closeRegistration = () => { setNeedsBaselines(false); setRegUtils(null); setRegEdit(false); };
  // A phone that lost this wallet's setup (a new phone, cleared storage, or the
  // go-live on 28 November: the mainnet app on the owner's phone found none of the
  // testnet app's data) gets it back from the server with one signature: meter
  // numbers, their last reading as the starting point, and the reader's token.
  const restoreSetup = async () => {
    if (!wallet) { openConnectModal(); return; }
    setRestoring(true);
    try {
      const content = `Green Utility Log — restore my setup\nWallet: ${wallet}\nNetwork: ${NETWORK}\nTime: ${new Date().toISOString()}`;
      const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
      const certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/wallet/restore`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: wallet, certificate }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || t("s.serviceErr", { status: res.status }));
      const list = (Array.isArray(d.meters) ? d.meters : []).filter((m) => m && m.meterNo && UTILS.some((u) => u.id === m.utility));
      if (!list.length && !d.reader) { showToast(t("reg.restore.none")); return; }
      const nextM = { ...meters }, nextB = { ...baselines };
      for (const m of list) {
        nextM[m.utility] = String(m.meterNo);
        if (m.last != null && Number.isFinite(Number(m.last))) nextB[m.utility] = String(m.last);
      }
      saveMeters(nextM); saveBaselines(nextB); setMeters(nextM); setBaselines(nextB);
      if (d.reader?.token && validDeviceToken(d.reader.token)) {
        try { localStorage.setItem(`gul_mtoken_${String(wallet).toLowerCase()}`, d.reader.token); } catch { /* no storage */ }
      }
      const complete = UTILS.filter((u) => !u.optional).every((u) => String(nextM[u.id] || "").trim() && String(nextB[u.id] || "").trim());
      if (complete) closeRegistration();
      showToast(t("reg.restore.ok"));
    } catch (e) {
      if (/reject|cancel|denied/i.test(String(e?.message || ""))) return;
      showToast(e?.message ? `❌ ${e.message}` : t("reg.restore.fail"));
    } finally { setRestoring(false); }
  };
  const [meters, setMeters]         = useState({ electric:"", gas:"", water:"", solar:"" });
  // Access pass, reported by the backend on connect. `required:false` is the normal
  // case today — the gate is off unless REQUIRE_PASS is set.
  const [passInfo, setPassInfo]     = useState({ required: false, has: true, pass: null, isAdmin: false });
  // This wallet's invite code (/wallet/seen), for "Invite a friend" in Profile; kept
  // with the wallet it belongs to, so a switch never shares the previous one's.
  const [refCode, setRefCode]       = useState(null);
  // The voting round open now and whether this wallet voted in it (/wallet/seen).
  const [voteInfo, setVoteInfo]     = useState(null);
  const [showImpact, setShowImpact] = useState(wantsImpact);
  const closeImpact = () => {
    setShowImpact(false);
    try {
      const q = new URLSearchParams(window.location.search); q.delete("impact");
      const rest = q.toString();
      window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
    } catch { /* nothing to tidy */ }
  };
  const [dark, setDark]             = useState(getInitialDark);
  // The language: setLang() updates what t() returns, this state re-renders the app.
  const [lang, setLangState]        = useState(getLang);
  // A language in its own file (src/lang/) is fetched first; offline that can fail,
  // and then the app stays in the language it had and says so.
  const changeLang = async (l) => {
    const ok = await setLang(l);
    if (!ok) showToast(t("set.langFail"));
    return ok;
  };
  useEffect(() => onLangChange(setLangState), []);
  const T = dark ? DARK : LIGHT;
  const CSS = makeCSS(T);

  // Flip the theme and remember the choice (overrides the system preference).
  const toggleDark = () => setDark(prev => {
    const next = !prev;
    try { localStorage.setItem(THEME_KEY, next ? "dark" : "light"); } catch {}
    return next;
  });

  // Keep following the device theme until the user has made an explicit choice.
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e) => {
      try { if (localStorage.getItem(THEME_KEY)) return; } catch {}
      setDark(e.matches);
    };
    mq.addEventListener ? mq.addEventListener("change", onChange) : mq.addListener(onChange);
    return () => { mq.removeEventListener ? mq.removeEventListener("change", onChange) : mq.removeListener(onChange); };
  }, []);

  useEffect(() => {
    const stored = loadBaselines();
    const storedMeters = loadMeters();
    // Registration is only complete once both the baselines and a meter number
    // for every utility exist; otherwise re-prompt the meter registration.
    const metersComplete = storedMeters && UTILS.filter(u => !u.optional).every(u => (storedMeters[u.id] || "").trim());
    if (!stored || !metersComplete) {
      setNeedsBaselines(true);
    }
    if (stored) setBaselines(stored);
    if (storedMeters) setMeters(storedMeters);
  }, []);

  const [tab, setTab]               = useState("home");
  // Home's Reader tile opens the Submit screen on the reader view.
  const [startOnReader, setStartOnReader] = useState(false);
  // Wallet connection is handled by VeChain dapp-kit (VeWorld / WalletConnect
  // mobile). useWallet() exposes the connected address and the
  // requestTransaction() signer; useWalletModal() opens the connect dialog.
  const { account, accountDomain, requestTransaction, requestCertificate, disconnect } = useWallet();
  const wallet = account || null;
  setCooldownWallet(wallet);
  // The wallet connected NOW, for async work started under another one: a payout
  // that returns after a wallet switch must not land in the new wallet's history.
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const sameWallet = (w) => String(walletRef.current || "").toLowerCase() === String(w || "").toLowerCase();
  // The server's answer about THIS wallet; reset when another one connects, so a
  // wallet never shows the previous one's access.
  const noAccess = !!wallet && passInfo.required && !passInfo.has;
  // A wallet seen for the first time: wait for the server's answer (it reads the
  // chain in "gm" mode) before showing the app. Not offline: the app works offline.
  const checkingAccess = !!wallet && !noAccess && passInfo.loaded === false && !passInfo.cached
    && !(typeof navigator !== "undefined" && navigator.onLine === false);

  // Which tariff register the server wants on the next photo, per utility (it
  // checks that the registers take turns — see /reward), refreshed after a payout.
  const [regHint, setRegHint]       = useState({});
  // The server already knows a meter of this wallet (/meter/registered): the
  // registration screen offers to restore the whole setup instead of typing it.
  const [serverHasMeter, setServerHasMeter] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [regTick, setRegTick]       = useState(0);
  // The server knows this meter has tariff registers (it says which to photograph
  // next): open the two-register fields instead of making the user find the box.
  useEffect(() => {
    if (regHint.electric) setDualTariffRef.current?.(true);
  }, [regHint]);
  const setDualTariffRef = useRef(null);

  // Pre-fill meter numbers an admin assigned to this wallet on the server, so a user
  // who can't find their meter number doesn't have to enter it. Only fills EMPTY slots
  // — never overwrites a number the user typed themselves.
  useEffect(() => {
    if (!wallet) return;
    let cancelled = false, retry = null;
    // Asked again when the server is busy (429: a per-address limit a few open tabs
    // can reach) or down: without its answer the registration screen neither fills
    // the meter number nor offers to restore the setup.
    const load = async (attempt) => {
      try {
        const r = await fetchT(`${REWARD_API.replace(/\/$/, "")}/meter/registered?address=${wallet}`);
        if (r.status === 429 || r.status >= 500) throw new Error(`server ${r.status}`);
        if (!r.ok) return;
        const d = await r.json().catch(() => ({}));
        const list = Array.isArray(d.meters) ? d.meters : [];
        if (cancelled) return;
        setRegHint(Object.fromEntries(list.filter(m => m.photoRegister).map(m => [m.utility, m.photoRegister])));
        setServerHasMeter(list.length > 0);
        if (!list.length) return;
        setMeters(prev => {
          const next = { ...prev };
          let changed = false;
          for (const m of list) {
            const u = m.utility, no = String(m.meterNo || "").trim();
            if (u && no && !(next[u] || "").trim()) { next[u] = no; changed = true; }
          }
          if (changed) { try { saveMeters(next); } catch { /* no storage */ } }
          return changed ? next : prev;
        });
      } catch {
        if (!cancelled && attempt < 3) retry = setTimeout(() => load(attempt + 1), 20000);
      }
    };
    load(0);
    return () => { cancelled = true; clearTimeout(retry); };
  }, [wallet, regTick]);

  // Bumped when RULES or SERVER_NEXT_AT (module-level, read by the helpers) change,
  // so everything that shows them renders again.
  const [, setRulesVer] = useState(0);

  // A different wallet starts without the previous one's access pass. Only on a
  // wallet change: editing meters re-sends /wallet/seen below, but must not wipe
  // what the server already said about this same wallet. (SERVER_NEXT_AT is reset
  // by setCooldownWallet during render.)
  useEffect(() => {
    // The last answer for this wallet while the server is asked again; none yet =
    // "checking" (see checkingAccess below), not "open".
    const cached = wallet ? loadAccess(wallet) : null;
    setPassInfo(cached ? { ...cached, loaded: false, cached: true } : { required: false, has: true, pass: null, isAdmin: false, loaded: false });
    setRulesVer(v => v + 1);
  }, [wallet]);
  // The last reading the server recorded per meter of this wallet (/wallet/seen).
  const [serverLast, setServerLast] = useState(null);
  // Bumped to ask /wallet/seen again, e.g. after a payout whose outcome is unknown.
  const [seenTick, setSeenTick] = useState(0);

  // Let the backend know this wallet is active, so the admin panel can see testers
  // who have connected (and maybe registered meters locally) but not yet earned
  // on-chain. Fire-and-forget; failure is harmless.
  useEffect(() => {
    if (!wallet) return;
    // An answer for a wallet that is no longer connected (or for an older meter
    // list) must not land: it would show that wallet's pass and cooldowns.
    let cancelled = false;
    const list = Object.entries(meters || {}).filter(([, v]) => String(v || "").trim()).map(([k, v]) => `${k}:${v}`);
    // The phone's install id: the server gives this wallet's last recorded readings
    // only to a phone it was paid on before (they take no signature to ask for).
    deviceInfo().catch(() => null).then((device) => fetchT(`${REWARD_API.replace(/\/$/, "")}/wallet/seen`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: wallet, meters: list, ...(device ? { device } : {}), ...(pendingRef() ? { ref: pendingRef() } : {}) }),
    }))
      // The same call reports whether this wallet holds an access pass. Knowing it up
      // front means we can say so plainly, instead of letting the user photograph a
      // meter, submit, and only then hit a 403 they can't act on.
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        // No answer: keep what was known (the last answer, or open), stop "checking".
        // The server refuses payouts to a wallet without access either way.
        if (!d) { setPassInfo(p => ({ ...p, loaded: true })); return; }
        // "gm" (GM NFT + Passport) and "roles" both lock the app for a wallet without
        // access; requirePass alone only knows about roles.
        const info = { required: d.access ? d.access !== "everyone" : !!d.requirePass, has: d.hasPass !== false, pass: d.pass || null, isAdmin: !!d.isAdmin, access: d.access || "", gmAccess: d.gmAccess || null };
        setPassInfo({ ...info, loaded: true });
        saveAccess(wallet, info);
        // When this wallet may submit again, from the server — so the photo zone says
        // "next submission in 6h" BEFORE the photo, the crop and the signature.
        if (d.nextAt && typeof d.nextAt === "object") {
          for (const [u, t] of Object.entries(d.nextAt)) SERVER_NEXT_AT[u] = Number(t) || 0;
          setRulesVer(v => v + 1);
        }
        for (const k of Object.keys(SERVER_CHECK_PHOTO)) delete SERVER_CHECK_PHOTO[k];
        if (d.checkPhoto && typeof d.checkPhoto === "object") {
          for (const [u, on] of Object.entries(d.checkPhoto)) if (on === true) SERVER_CHECK_PHOTO[u] = true;
        }
        if (Array.isArray(d.lastReadings)) {
          for (const k of Object.keys(OWN_TARGETS)) delete OWN_TARGETS[k];
          for (const r of d.lastReadings) if (r?.target && r.utility) OWN_TARGETS[r.utility] = r.target;
          setServerLast(d.lastReadings);
        }
        // The server has seen this wallet now: an invite on this phone has done its
        // work (it only counts for a wallet seen for the first time).
        try { localStorage.removeItem(REF_KEY); } catch { /* no storage */ }
        setRefCode(/^[0-9a-f]{10}$/.test(d.refCode || "") ? { wallet, code: d.refCode } : null);
        setVoteInfo(d.vote && typeof d.vote === "object" && d.vote.round != null ? { wallet, round: String(d.vote.round), voted: d.vote.voted === true ? true : d.vote.voted === false ? false : null } : null);
      })
      .catch(() => { if (!cancelled) setPassInfo(p => ({ ...p, loaded: true })); });
    return () => { cancelled = true; };
  }, [wallet, meters, seenTick]);
  const { open: openWalletModal } = useWalletModal();
  const openConnectModal = () => openWalletModal();

  // Wipe all local app data and the wallet connection, then reload — a clean
  // slate for testing. (On-chain reward history can't be erased; it re-hydrates
  // from the wallet's events on reconnect.)
  const resetApp = async () => {
    try {
      // This network's own keys only (the other build's stay). Includes the
      // meter-ingest device token(s) — a bearer credential that must not linger on
      // a shared/kiosk browser after disconnect. ownStorageKeys() gives raw names;
      // removeItem adds this build's prefix back itself.
      for (const k of ownStorageKeys()) localStorage.removeItem(k.replace(/^mainnet:/, ""));
    } catch {}
    try { indexedDB.deleteDatabase(IDB_NAME); } catch {}
    try { await disconnect?.(); } catch {}
    setTimeout(() => { try { location.reload(); } catch {} }, 150);
  };
  const [selUtil, setSelUtil]       = useState("electric");
  const [aiOk, setAiOk]            = useState(false);
  const [reading, setReading]       = useState("");
  const [prevRead, setPrevRead]     = useState("");
  // True once the user types in the "previous reading" field themselves — the
  // autofill below must never clobber a value the user entered by hand.
  const prevReadEdited = useRef(false);
  const setPrevReadByUser = (v) => { prevReadEdited.current = true; setPrevRead(v); };
  const [busy, setBusy]             = useState(false);
  const [toast, setToast]           = useState(null);
  const [b3tr, setB3tr]             = useState(0);     // real balance loads from chain/local on connect
  // What the wallet actually holds (B3TR.balanceOf) — shown beside "earned here",
  // which only counts this app's payouts. null = not read (yet).
  const [walletB3tr, setWalletB3tr] = useState(null);
  // This week's reward scale from the backend (/health → rewardBudget.factor): 1 =
  // full rates; lower when the weekly B3TR has to stretch over more claims.
  const [rewardFactor, setRewardFactor] = useState(1);
  const [serverNetwork, setServerNetwork] = useState(null);
  const networkMismatch = !!serverNetwork && serverNetwork !== NETWORK;
  useEffect(() => {
    let stop = false;
    // fetchT, not AbortSignal.timeout directly: older iOS/Android web views lack it,
    // and the bare call threw during the first render — the crash page, no app.
    const read = () => fetchT(`${REWARD_API.replace(/\/$/, "")}/health`, {}, 20000)
      .then(r => (r.ok ? r.json() : null))
      .then(h => {
        if (stop || !h) return;
        const f = Number(h?.rewardBudget?.factor);
        if (Number.isFinite(f) && f >= 0 && f <= 1) setRewardFactor(f);
        if (applyRules(h.rules)) setRulesVer(v => v + 1);
        // A build pointed at the other network's server would pay (or not) on a
        // chain the user isn't looking at. Say so, and refuse to submit.
        setServerNetwork(typeof h.network === "string" ? h.network : null);
        return true;
      })
      .catch(() => false);
    // Every ten minutes once answered; every half minute until then. A server still
    // waking up (free plan) used to hold queued readings back for ten minutes.
    let timer = null;
    const loop = async () => {
      const ok = await read();
      if (!stop) timer = setTimeout(loop, ok ? 10 * 60 * 1000 : 30 * 1000);
    };
    loop();
    return () => { stop = true; clearTimeout(timer); };
  }, []);
  const [subs, setSubs]             = useState([]);    // no demo data — start empty until hydrated
  const streak = computeStreak(subs); // derived from real submission dates
  const [verifyKey, setVerifyKey]   = useState(0);
  const [captchaToken, setCaptchaToken] = useState(""); // Cloudflare Turnstile token (when enabled)
  const turnstileId = useRef(null);
  const [showAdmin, setShowAdmin]   = useState(false);
  const [showHelp, setShowHelp]       = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [onChainAdmin, setOnChainAdmin] = useState(false); // app admin/moderator per the X2EarnApps contract
  const [photo, setPhoto]           = useState(null); // verified meter photo for backend submission
  // A double-tariff meter keeps two registers (1.8.1 low, 1.8.2 normal) and cycles
  // its display. Entering only one reports roughly half your consumption — which the
  // reward formula reads as saving and pays MORE for — and makes the meter
  // irreconcilable with a P1 reader later, since a reader always sends the total.
  // So both are entered, `reading` stays the total everything downstream works on,
  // and the parts ride along to the server, which re-derives the sum itself.
  const [dualTariff, setDualTariff] = useState(false);
  setDualTariffRef.current = setDualTariff;
  // Set when a submission is refused purely because the stored starting point covers
  // one tariff register and the reading covers both. Holds what the one-time
  // reconciliation needs, including the photo, which has to prove the meter again.
  const [fixBasis, setFixBasis] = useState(null);
  const [fixBusy, setFixBusy]   = useState(false);
  const runFixBasis = async () => {
    if (!fixBasis || !wallet) return;
    setFixBusy(true);
    try {
      const content = `Green Utility Log — reconcile tariff registers\nWallet: ${wallet}\nMeter: ${fixBasis.meterNo}\nNetwork: ${NETWORK}\nTime: ${new Date().toISOString()}`;
      const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
      const certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/meter/fix-basis`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: wallet, certificate, utility: fixBasis.utility, meterNo: fixBasis.meterNo,
          registers: fixBasis.registers, photo: fixBasis.photo?.base64 || "", photoMime: fixBasis.photo?.mime || "",
        }),
      }, PAYOUT_MS);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `could not reconcile (${res.status})`);
      setFixBasis(null);
      setPrevRead(String(d.to));
      showToast(t("fix.done", { n: d.to, unit: d.unit || "" }));
    } catch (e) {
      showToast(`❌ ${e?.message || t("fix.fail")}`);
    } finally { setFixBusy(false); }
  };
  const [regLow, setRegLow]         = useState("");
  const [regNormal, setRegNormal]   = useState("");
  const registers = (dualTariff && regLow !== "" && regNormal !== "")
    ? [Number(regLow), Number(regNormal)] : null;
  useEffect(() => {
    if (!dualTariff) return;
    setReading(registers ? String(+(registers[0] + registers[1]).toFixed(3)) : "");
  }, [dualTariff, regLow, regNormal]);

  // The seed history/rewards are only a preview for the disconnected gate — they
  // never belong to a real account. Whenever a wallet connects, start it at zero;
  // a wallet we haven't seen on this browser also gets its baselines re-prompted.
  const sessionWalletRef = useRef(undefined);
  const subsHydratedRef = useRef(undefined);
  useEffect(() => {
    if (!account) return;
    const addr = account.toLowerCase();
    if (sessionWalletRef.current === addr) return;
    sessionWalletRef.current = addr;

    let storedWallet = null;
    try { storedWallet = localStorage.getItem(WALLET_KEY); } catch {}

    // Show this wallet's locally-saved submissions immediately so nothing "resets"
    // on reload; the on-chain history is merged in below when it arrives.
    const local = loadSubs(addr);
    subsHydratedRef.current = addr;
    setSubs(local);
    setB3tr(earnedTotal(local));
    setReading(""); setPrevRead(""); prevReadEdited.current = false; setAiOk(false); setPhoto(null);
    // Everything else that belongs to the previous wallet: its tariff registers, its
    // "reconcile" card (which would sign for its meter with this wallet), what the
    // server said about its meters, and its token balance.
    setDualTariff(false); setRegLow(""); setRegNormal(""); setFixBasis(null);
    setServerLast(null); setRegHint({}); setServerHasMeter(false); setWalletB3tr(null); setVoteInfo(null);
    for (const k of Object.keys(OWN_TARGETS)) delete OWN_TARGETS[k];
    setVerifyKey(k => k + 1);
    setTab("home");

    const blank = { electric:"", gas:"", water:"", solar:"" };
    const readJson = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
    if (storedWallet && storedWallet !== addr) {
      // Genuinely switching to a DIFFERENT wallet on this browser: a new wallet must
      // not inherit the previous one's meters or baselines (the latter being the real
      // anti-fraud guard). The previous wallet's are put aside under its address and
      // this wallet's own come back — switching A → B → A asked A to register its
      // meter all over again. Put aside only when complete: a blank screen (an admin
      // wallet that skipped registering) must never overwrite a wallet's good copy.
      try {
        const m = readJson('greenlog_meters'), b = readJson('greenlog_baselines');
        if (metersComplete(m) && b) {
          localStorage.setItem(perWalletKey("meters", storedWallet), JSON.stringify(m));
          localStorage.setItem(perWalletKey("baselines", storedWallet), JSON.stringify(b));
        }
      } catch { /* storage blocked */ }
    }
    {
      // This wallet's meters: the live ones when they are its own and complete,
      // otherwise its own copy. Only a wallet that has neither registers again.
      const liveM = readJson('greenlog_meters'), liveB = readJson('greenlog_baselines');
      const ownM = readJson(perWalletKey("meters", addr)), ownB = readJson(perWalletKey("baselines", addr));
      const liveIsMine = !storedWallet || storedWallet === addr;
      setRegUtils(null); setRegEdit(false);   // first-setup mode: required meters only
      if (liveIsMine && metersComplete(liveM) && liveB) {
        // Nothing to change; keep its copy up to date.
        try { localStorage.setItem(perWalletKey("meters", addr), JSON.stringify(liveM)); localStorage.setItem(perWalletKey("baselines", addr), JSON.stringify(liveB)); } catch {}
      } else if (metersComplete(ownM) && ownB) {
        setMeters(ownM); setBaselines(ownB); setNeedsBaselines(false);
        try { localStorage.setItem('greenlog_meters', JSON.stringify(ownM)); localStorage.setItem('greenlog_baselines', JSON.stringify(ownB)); } catch {}
      } else if (!liveIsMine) {
        setBaselines(blank); setMeters(blank); setNeedsBaselines(true);
        try {
          localStorage.removeItem('greenlog_baselines');
          localStorage.removeItem('greenlog_meters');
        } catch {}
      }
    }
    STORE_WALLET = addr;
    // Record the wallet for this browser. Reconnecting the SAME wallet — or a
    // fresh / cache-cleared browser — keeps whatever meters & baselines are
    // stored, so nothing gets wiped "every time"; only a real switch resets.
    try { localStorage.setItem(WALLET_KEY, addr); } catch {}

    // Restore this wallet's earnings and history straight from chain so the
    // dashboard reflects real on-chain data across devices and reloads. Falls
    // back silently to an empty slate when the app isn't registered yet or the
    // node is unreachable.
    let cancelled = false;
    fetchWalletHistory({
      node: ACTIVE_NODE,
      contract: CONTRACTS.X2EarnRewardsPool,
      appId: VEBETTER_APP_ID,
      address: addr,
    })
      .then(res => {
        if (cancelled || sessionWalletRef.current !== addr) return;
        // Also with no rows at all: that is what ages a payout stuck on "pending"
        // into "failed". And merged into what is on screen NOW, not the list from
        // when the wallet connected — a reading submitted while the history loaded
        // used to vanish from the screen and from storage.
        if (res.ok) {
          const merged = mergeSubs(subsRef.current, res.rows);
          setSubs(merged);
          setB3tr(earnedTotal(merged));
          saveSubs(addr, merged);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [account]);

  // A payout call that timed out, lost its connection or got a 5xx may still have
  // been paid: the server keeps going after we stop waiting. Ask again — the chain
  // history and /wallet/seen (cooldowns) — so a payout that did go through shows up
  // instead of looking lost and inviting a retry. Once now, and once more after a
  // block or two, because the reward event lands a little after the server answers.
  const subsRef = useRef(subs);
  subsRef.current = subs;
  const recheckPayout = (addr) => {
    const a = String(addr || "").toLowerCase();
    if (!a) return;
    const pull = () => {
      if (!sameWallet(a)) return;
      setSeenTick(t => t + 1);
      fetchWalletHistory({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, address: a })
        .then(res => {
          if (!sameWallet(a) || sessionWalletRef.current !== a || !res.ok) return;
          const merged = mergeSubs(subsRef.current, res.rows);
          setSubs(merged);
          setB3tr(earnedTotal(merged));
          saveSubs(a, merged);
        })
        .catch(() => {});
    };
    pull();
    setTimeout(pull, 30000);
  };

  // Read the wallet's real B3TR balance on connect and whenever a payout lands.
  // The payout is reported as soon as it is sent, before the block includes it,
  // so read once now and once more after a block or two.
  useEffect(() => {
    if (!account) { setWalletB3tr(null); return; }
    const ctrl = new AbortController();
    const read = () => fetchTokenBalance({ node: ACTIVE_NODE, token: CONTRACTS.B3TR, address: account, signal: ctrl.signal })
      .then(v => { if (!ctrl.signal.aborted && v != null) setWalletB3tr(v); });
    read();
    const t = setTimeout(read, 25000);
    return () => { ctrl.abort(); clearTimeout(t); };
  }, [account, b3tr]);

  // Persist this wallet's submissions on every change, so recorded (not-yet-paid)
  // submissions survive a reload instead of resetting to an empty/seed state.
  useEffect(() => {
    const addr = account?.toLowerCase();
    if (addr && subsHydratedRef.current === addr) saveSubs(addr, subs);
  }, [subs, account]);

  // Auto-detect admin access from the VeBetterDAO X2EarnApps contract (the app
  // admin / moderators), on top of the hardcoded ADMIN_WALLETS allowlist.
  useEffect(() => {
    if (!account) { setOnChainAdmin(false); return; }
    let cancelled = false;
    const ctrl = new AbortController();
    fetchIsAppAdmin({ node: ACTIVE_NODE, appsContract: CONTRACTS.X2EarnApps, appId: VEBETTER_APP_ID, address: account, signal: ctrl.signal })
      .then(ok => { if (!cancelled) setOnChainAdmin(!!ok); })
      .catch(() => {});
    return () => { cancelled = true; ctrl.abort(); };
  }, [account]);

  // Also the wallets the reward server lists as admins (ADMIN_WALLETS, told on
  // /wallet/seen): a wallet added there gets the panel without a new app build.
  // The panel only shows; the server checks every admin request itself.
  const isAdmin = isAdminWallet(wallet) || onChainAdmin || !!passInfo.isAdmin;
  const u = getUtil(selUtil);
  const online = useOnlineStatus();

  // Success/info toasts auto-hide; ERROR toasts stick until dismissed and can be
  // copied — a revert reason you can't read or screenshot is useless.
  const toastTimer = useRef(null);
  const showToast = (msg) => {
    const text = String(msg ?? "");
    const isError = /^[❌⚠️✋🤖📸]|revert|failed|error/iu.test(text);
    clearTimeout(toastTimer.current);
    setToast({ msg: text, sticky: isError });
    if (!isError) toastTimer.current = setTimeout(() => setToast(null), 2400);
  };

  // When connectivity returns (and a wallet is connected), submit any readings that
  // were queued while offline THROUGH THE REWARD BACKEND — the same path as an online
  // submission (the server verifies the stored photo and issues the payout). We sign a
  // fresh gasless certificate per item; we never self-sign distributeReward (that
  // reverts for a normal wallet). Items stored before this change (no photo) are
  // skipped — they can't be verified server-side.
  const syncingRef = useRef(false);
  // Bumped to run the sync again: when a run was cut short (connection or wallet
  // changed mid-way, while the next run was turned away as "already syncing"), and
  // when a "not yet" item's wait is over.
  const [syncTick, setSyncTick] = useState(0);
  useEffect(() => {
    if (!online || !wallet) return;
    let cancelled = false, retryTimer = null;
    (async () => {
      if (syncingRef.current) return;
      // Same rule as a live submission: an app and a server on different networks
      // must not exchange readings — the queue waits until that is fixed.
      if (!serverNetwork || networkMismatch) return;
      syncingRef.current = true;
      try {
        const pending = await getUnsyncedSubmissions();
        let synced = 0, uncertain = false;
        const refused = [];
        for (const item of pending) {
          if (cancelled) break;
          if (!item.photo) continue; // legacy/photoless item — can't be paid (pruned next time)
          // Only the wallet that saved it gets paid for it. Items saved before the
          // wallet was stored (or while none was connected) go to whoever is
          // connected, as they always did.
          if (item.wallet && item.wallet.toLowerCase() !== wallet.toLowerCase()) continue;
          // Still in the cooldown (as the server last said, or a reading paid just
          // now in this same run): wait for it, and ask for no signature yet. Each
          // queued reading used to ask for one, be refused "cooldown", and ask again
          // two hours later — ten unasked signature requests over a cooldown.
          const wait = getCooldownRemaining(item.type);
          if (wait > 0) { await markLater(item.id, wait + 60000, "cooldown"); continue; }
          // Sign first: a declined or dropped signature sends nothing, so the item
          // simply stays queued — no flag to get stuck on.
          let certificate;
          try {
            const content = `Green Utility Log — confirm submission\nWallet: ${wallet}\nUtility: ${item.type}\nReading: ${item.cur}\nNetwork: ${NETWORK}\nTime: ${new Date().toISOString()}`;
            const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
            certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
          } catch { continue; }
          if (cancelled) break;
          const device = await deviceInfo();
          // In flight only around the call itself (timestamped, so it expires).
          await markBroadcasting(item.id, true);
          let res, data;
          try {
            res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/reward`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ utility: item.type, reading: item.cur, prevRead: item.prev, ...(Array.isArray(item.registers) && item.registers.length ? { registers: item.registers } : {}), meterNo: item.meterNo, address: wallet, photo: item.photo, photoMime: item.photoMime || "", certificate, clientFlagged: !!item.flagged, flagReason: item.flagReason || "", ocrNums: item.ocrNums || [], meterNoConfirmed: item.meterNoConfirmed ?? null, avgUsage: item.avgUsage ?? null, captchaToken: "", device }),
            }, PAYOUT_MS);
            data = await res.json().catch(() => ({}));
          } catch {
            // Timeout or lost connection: it may have been paid. Leave the flag on —
            // it expires after PAYOUT_MS + 60 s, then the item is retried (the
            // server never pays the same photo twice).
            uncertain = true;
            continue;
          }
          if (!res.ok) {
            // 408/429 are "not now", not "no": those retry like a 5xx.
            const notYet = data.needsPass || /cooldown|already processing/i.test(String(data.errorEn || data.error || ""));
            if (notYet) {
              // Kept for later: after the cooldown, or once an admin gives the pass.
              // A cooldown: until it ends (as far as this device knows), else two hours.
              const until = data.needsPass ? 12 * 3600000 : (getCooldownRemaining(item.type) + 60000 > 60000 ? getCooldownRemaining(item.type) + 60000 : 2 * 3600000);
              await markLater(item.id, until, data.error);
              continue;
            }
            // A signature problem (signed by another account in the wallet, expired,
            // already used) says nothing about the reading: it used to remove the
            // reading and its photo from the queue for good. Signed again next time.
            if (res.status === 401) {
              await markLater(item.id, 10 * 60000, data.error);
              continue;
            }
            if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
              // The server's final answer (cooldown, duplicate photo, lower reading…):
              // retrying can't change it, so take it out of the queue.
              const reason = data.error || `refused (${res.status})`;
              await markFailed(item.id, reason);
              refused.push(`${utilName(item.type)} ${item.cur}: ${reason}`);
            } else {
              await markBroadcasting(item.id, false);   // 5xx: try again next time
              uncertain = true;
            }
            continue;
          }
          const paid = (data.amount != null && Number.isFinite(Number(data.amount))) ? Number(data.amount) : item.b3tr;
          await markSynced(item.id);
          // The cooldown starts now: the next queued reading of this meter waits for
          // it without asking for a signature.
          if (sessionWalletRef.current === wallet.toLowerCase()) setCooldown(item.type);
          // Paid and out of the queue: it goes into the history even if the
          // connection flipped meanwhile (a reading recorded without a reward is on
          // no chain, so it would be gone for good). Not into another wallet's.
          if (sessionWalletRef.current !== wallet.toLowerCase()) break;
          setSubs(prev => [{
            id: item.id, type: item.type, meterNo: item.meterNo || "",
            cur: item.cur, prev: item.prev, date: dayKey(new Date(item.id)),
            b3tr: data.recorded ? 0 : paid, status: data.recorded ? "recorded" : data.pending ? "pending" : "confirmed", txHash: data.txid || "", submittedAt: item.id,
            ...serverSaving(data),
            ...(data.recorded ? { note: data.reason || t("s.noSavingNote") } : {}),
            // Carry the flag through. Without it this row had status "review" but no
            // `flagged`, so the history fell through to rendering the bare word
            // "review" — unstyled, unexplained, on a submission that was paid. The
            // badge only appears when `flagged` is set.
            flagged: !!item.flagged, flagReason: item.flagReason || "",
          }, ...prev]);
          if (data.pending) uncertain = true; else if (!data.recorded) setB3tr(b => b + (parseFloat(paid) || 0));
          synced++;
          if (cancelled) break;
        }
        if (cancelled) return;
        if (uncertain) recheckPayout(wallet);
        const syncedMsg = synced ? t("s.synced", { n: synced, net: NETWORK_LABEL }) : "";
        // There is no queue screen, so a refused item is said out loud here, with
        // the server's reason, and dropped from the queue.
        if (refused.length) {
          showToast(`${t("s.refused", { n: refused.length })}\n${refused.join("\n")}${syncedMsg ? `\n\n${syncedMsg}` : ""}`);
        } else if (syncedMsg) showToast(syncedMsg);
        const at = await nextRetryAt(wallet).catch(() => null);
        if (at && !cancelled) retryTimer = setTimeout(() => setSyncTick((n) => n + 1), Math.min(at - Date.now() + 1000, 2147483000));
      } finally {
        syncingRef.current = false;
        // Cut short: run again for whatever is still queued (the run started by
        // the change itself was turned away while this one was busy).
        if (cancelled) setSyncTick((n) => n + 1);
      }
    })();
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [online, wallet, serverNetwork, syncTick]);

  // The best-known "previous reading" for a meter: the most recent submission's
  // reading, falling back to the registered baseline. This is what next time's
  // usage is measured from.
  // The server's own record wins when it has one: it is what the server measures
  // from, and it includes readings recorded on another device or without a reward.
  const lastReadingFor = (id) => {
    const mine = String(meters?.[id] || "").trim().toLowerCase();
    const srv = (serverLast || []).find(r => r.utility === id && String(r.meterNo).toLowerCase() === mine);
    const lastSub = subs.find(s => s.type === id && s.status !== "failed");
    // A reading submitted on this device after the server answered is newer.
    const localNewer = lastSub && (!srv?.at || subTs(lastSub) > Number(srv.at));
    if (srv && Number.isFinite(Number(srv.reading)) && !localNewer) return String(srv.reading);
    return lastSub ? String(lastSub.cur) : (baselines[id] ? String(baselines[id]) : "");
  };

  const handleSelUtil = (id) => {
    if (id === selUtil) return; // re-tapping the active meter shouldn't clear input
    setSelUtil(id);
    setAiOk(false);
    setPhoto(null);
    setReading("");
    prevReadEdited.current = false;       // switching meters → autofill may take over again
    setPrevRead(lastReadingFor(id));
    setVerifyKey(k => k+1);
  };

  // Auto-fill the "previous reading" from your last submission (or the registered
  // baseline) so you never have to type it. Unlike before, this UPGRADES a stale
  // value (e.g. the old baseline) to your latest reading once history loads — but
  // it never overwrites a value you typed yourself (prevReadEdited guards that).
  useEffect(() => {
    if (prevReadEdited.current) return;          // user is in control of this field
    const v = lastReadingFor(selUtil);
    if (v && v !== prevRead) setPrevRead(v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selUtil, subs, baselines, serverLast]);

  // Cloudflare Turnstile (anti-bot): render the widget on the Meter and Eco tabs when a
  // site key is set; its token rides along with each /reward submission.
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || (tab !== "submit" && tab !== "eco")) return;
    let stop = false;
    const render = () => {
      if (stop || !window.turnstile) return;
      const el = document.getElementById("cf-turnstile");
      if (!el || el.dataset.rendered) return;
      el.dataset.rendered = "1";
      turnstileId.current = window.turnstile.render("#cf-turnstile", {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (t) => setCaptchaToken(t),
        "expired-callback": () => setCaptchaToken(""),
        "error-callback": () => setCaptchaToken(""),
      });
    };
    if (window.turnstile) { render(); return () => { stop = true; }; }
    if (!document.getElementById("cf-turnstile-script")) {
      const s = document.createElement("script");
      s.id = "cf-turnstile-script";
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
      s.async = true; s.defer = true; s.onload = render;
      document.head.appendChild(s);
    }
    const iv = setInterval(() => { if (window.turnstile) { clearInterval(iv); render(); } }, 200);
    return () => { stop = true; clearInterval(iv); };
  }, [tab]);

  // Admin: deposit B3TR from the connected wallet into the app's rewards pool.
  const handleFundPool = async (amount) => {
    const amt = parseFloat(amount);
    if (!(amt > 0)) { showToast("⚠️ Vul een aantal B3TR in"); return; }
    if (!wallet) { openConnectModal(); return; }
    try {
      const { txid } = await requestTransaction(buildFundClauses(amt));
      showToast(`✅ ${amt} B3TR storten — bevestig in je wallet (tx ${String(txid).slice(0, 8)}…)`);
      return txid;
    } catch (e) {
      showToast(`⚠️ ${e?.message || "Storten mislukt"}`);
    }
  };

  // Decode a solidity Error(string) revert payload.
  // Custom errors (X2EarnApps, OpenZeppelin) carry no text, so the node only says
  // "execution reverted" — the owner's screenshot, 20 December: the team share was
  // refused with just that. Name the ones an admin action can hit, in Dutch.
  const decodeRevertHex = (data) => {
    const hex = String(data || "").replace(/^0x/, "");
    const word = (n) => hex.slice(8 + 64 * n, 8 + 64 * (n + 1));
    const addrArg = (n) => (word(n).length === 64 ? "0x" + word(n).slice(24) : "");
    const custom = {
      c74e099e: () => `wallet ${addrArg(0)} is niet de app-admin van deze app op VeBetterDAO (alleen de app-admin mag dit)`,
      e2517d3f: () => `wallet ${addrArg(0)} mist de rol die hiervoor nodig is`,
      "0c7ac578": () => "deze app-id bestaat niet op deze chain",
      "72709bbb": () => "het percentage is ongeldig (0 tot en met 100)",
      "3aa06cfc": () => "het adres is ongeldig",
    }[hex.slice(0, 8)];
    if (custom) return custom();
    if (!hex.startsWith("08c379a0")) return /^[0-9a-f]{8}/i.test(hex) ? `execution reverted (fout 0x${hex.slice(0, 8)})` : "";
    try {
      const len = parseInt(hex.slice(8 + 64, 8 + 128), 16);
      const b = new Uint8Array(len); const s = hex.slice(8 + 128, 8 + 128 + len * 2);
      for (let i = 0; i < len; i++) b[i] = parseInt(s.substr(i * 2, 2), 16);
      return new TextDecoder().decode(b);
    } catch { return ""; }
  };

  // Dry-run a clause as `caller` — free, instant, names the blocker.
  const simulateAsCaller = async (clause, caller) => {
    const res = await fetchT(`${ACTIVE_NODE}/accounts/*`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clauses: [{ to: clause.to, value: "0x0", data: clause.data }], caller }),
    });
    const [out] = await res.json();
    return { reverted: !!out?.reverted, reason: out?.reverted ? (decodeRevertHex(out.data) || out.vmError || "execution reverted") : "" };
  };

  // Run an admin transaction HONESTLY: simulate first (so a doomed call shows
  // the contract's own revert reason BEFORE signing), then broadcast and wait
  // for the receipt — success is only reported when the tx actually landed.
  // `requireSim`: refuse to ask for a signature when the simulation can't be run.
  const runAdminTx = async ({ fn, args, label, to = CONTRACTS.X2EarnRewardsPool, requireSim = false }) => {
    if (!wallet) { openConnectModal(); return; }
    const clause = Clause.callFunction(Address.of(to), new ABIFunction(fn), args);
    try {
      const sim = await simulateAsCaller(clause, wallet);
      if (sim.reverted) { showToast(`❌ ${label} zou mislukken: ${sim.reason}`); return; }
    } catch {
      if (requireSim) { showToast(`⚠️ ${label}: kon het niet eerst op de chain controleren — er is niets ondertekend. Probeer het over een minuut opnieuw.`); return; }
      /* simulation unavailable — proceed and rely on the receipt */
    }
    // 2. Sign + broadcast, then wait for the on-chain receipt.
    let txid;
    try {
      ({ txid } = await requestTransaction([{ to: clause.to, value: "0x0", data: clause.data, comment: label }]));
    } catch (e) { showToast(`⚠️ ${e?.message || `${label} is niet ondertekend`}`); return; }
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 2500));
      try {
        const r = await fetchT(`${ACTIVE_NODE}/transactions/${txid}/receipt`);
        if (r.ok) {
          const receipt = await r.json();
          if (receipt) {
            if (receipt.reverted) showToast(`❌ ${label} MISLUKT op de chain (tx ${String(txid).slice(0, 10)}…) — zie ${EXPLORER}/transactions/${txid}`);
            else showToast(`✅ ${label} bevestigd op de chain!`);
            return txid;
          }
        }
      } catch {}
    }
    showToast(`⚠️ ${label}: nog in behandeling — kijk op ${EXPLORER}/transactions/${txid}`);
    return txid;
  };

  // Ask the BACKEND to do the move with the distributor key — used when the
  // user's wallet lacks the on-chain app-admin role but the distributor has it.
  const serverMoveRewardsPool = async (amt) => {
    try {
      // Bind the signature to this exact action+params (server re-derives + checks).
      const canonical = `/admin/move-rewards-pool|${JSON.stringify({ amount: amt }, ["amount"])}`;
      const content = `Green Utility Log — admin action\n${canonical}\nNetwork: ${NETWORK}\nWallet: ${wallet}\nTime: ${new Date().toISOString()}`;
      const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
      const certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/admin/move-rewards-pool`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: wallet, amount: amt, certificate }),
      }, PAYOUT_MS);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `server ${res.status}`);
      showToast(`✅ ${amt} B3TR via de server naar de beloningspot verplaatst — bevestigd op de chain! Doe de systeemcontrole opnieuw.`);
      return data.txid;
    } catch (e) {
      showToast(`❌ Verplaatsen via de server mislukt: ${e?.message || "onbekend"}. De app-beheerder op de chain (zie systeemcontrole) moet dit doen — verbind met die wallet, of gebruik het VeBetterDAO-dashboard.`);
    }
  };

  // Generic signed admin call — cert-proves the admin wallet, then POSTs to an
  // /admin/* endpoint. Used by the account tools (ban, fix baseline, lookup…).
  const adminApi = async (path, body) => {
    if (!wallet) { openConnectModal(); throw new Error("verbind je wallet"); }
    const b = body || {};
    // Bind the signature to THIS action + its exact parameters (server re-derives the
    // same string and rejects a cert that doesn't authorise it, or that's re-used).
    const canonical = `${path}|${JSON.stringify(b, Object.keys(b).sort())}`;
    const content = `Green Utility Log — admin action\n${canonical}\nNetwork: ${NETWORK}\nWallet: ${wallet}\nTime: ${new Date().toISOString()}`;
    const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
    const certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
    const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: wallet, certificate, ...b }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `server ${res.status}`);
    return data;
  };

  // Admin lists without a signature each time (the owner, 2 December: "I want to
  // see all wallets straight away, without signing"). The first read signs once
  // (/admin/session) and keeps the session on this phone, per network and wallet;
  // after that the read-only lists (wallets, flags, a wallet's meters, roles) load
  // with it. Changes still go through adminApi and its signature. A session the
  // server no longer accepts (ended, expired, wallet no longer admin) is dropped
  // and, when asked to, signed again once.
  const adminSessionKey = wallet ? `gul-admin-session:${NETWORK}:${String(wallet).toLowerCase()}` : null;
  const readAdminSession = () => { try { return adminSessionKey ? localStorage.getItem(adminSessionKey) : null; } catch { return null; } };
  const writeAdminSession = (v) => { try { if (!adminSessionKey) return; if (v) localStorage.setItem(adminSessionKey, v); else localStorage.removeItem(adminSessionKey); } catch { /* private mode: sign again next time */ } };
  const adminRead = async (path, body, { sign = true } = {}) => {
    if (!wallet) { openConnectModal(); throw new Error("verbind je wallet"); }
    const post = async (session) => {
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: wallet, session, ...(body || {}) }),
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };
    let session = readAdminSession();
    if (session) {
      const { res, data } = await post(session);
      if (res.ok) return data;
      if (data.session !== false) throw new Error(data.error || `server ${res.status}`);
      writeAdminSession(null);
    }
    if (!sign) { const e = new Error("teken één keer om de adminlijsten te laden"); e.needsSession = true; throw e; }
    const opened = await adminApi("/admin/session", {});
    session = opened.session;
    writeAdminSession(session);
    const { res, data } = await post(session);
    if (!res.ok) throw new Error(data.error || `server ${res.status}`);
    return data;
  };
  const adminSignOut = async () => {
    const session = readAdminSession();
    writeAdminSession(null);
    if (session) await fetchT(`${REWARD_API.replace(/\/$/, "")}/admin/session/end`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session }) }).catch(() => {});
  };

  // Admin: move deposited B3TR from `availableFunds` into `rewardsPoolBalance` —
  // on v10 pools with the rewards-pool feature ON, distributeReward pays ONLY
  // from that second bucket ("not enough funds in the rewards pool" otherwise).
  // Tries the connected wallet first; if the contract says it isn't the app
  // admin, automatically falls back to the server (distributor) route.
  const handleMoveToRewardsPool = async (amount) => {
    const amt = parseFloat(amount);
    if (!(amt > 0)) { showToast("⚠️ Vul een aantal B3TR in"); return; }
    if (!wallet) { openConnectModal(); return; }
    const wei = BigInt(Math.round(amt * 1e6)) * 10n ** 12n; // 6-decimal-safe -> wei
    const fn = { name: "increaseRewardsPoolBalance", type: "function", stateMutability: "nonpayable", inputs: [{ name: "appId", type: "bytes32" }, { name: "amount", type: "uint256" }], outputs: [] };
    const args = [VEBETTER_APP_ID, wei.toString()];
    try {
      const clause = Clause.callFunction(Address.of(CONTRACTS.X2EarnRewardsPool), new ABIFunction(fn), args);
      const sim = await simulateAsCaller(clause, wallet);
      if (sim.reverted && /app[- ]admin/i.test(sim.reason)) {
        showToast("↪️ Je wallet is niet de app-beheerder op de chain — ik probeer het via de server…");
        return serverMoveRewardsPool(amt);
      }
      if (sim.reverted) { showToast(`❌ Verplaatsen zou mislukken: ${sim.reason}`); return; }
    } catch { /* simulation unavailable — fall through to the honest signed path */ }
    return runAdminTx({ fn, args, label: `${amt} B3TR naar de beloningspot verplaatsen` });
  };

  // Admin fallback: turn the rewards-pool feature OFF for this app, so payouts
  // draw straight from availableFunds (where the deposit already sits) and the
  // bucket-moving dance disappears entirely.
  const handleDisableRewardsPool = async () => {
    return runAdminTx({
      fn: { name: "toggleRewardsPoolBalance", type: "function", stateMutability: "nonpayable", inputs: [{ name: "appId", type: "bytes32" }, { name: "enable", type: "bool" }], outputs: [] },
      args: [VEBETTER_APP_ID, false],
      label: "Beloningspot-functie uitzetten",
    });
  };

  // Admin emergency stop: while paused, every payout for this app reverts on-chain
  // — photo, reader and eco alike. For a leaked distributor key or a hole in the
  // checks. Only the on-chain app admin can flip it; the simulation says so first.
  const handleSetDistributionPaused = async (pause) => {
    if (pause && !window.confirm("ALLE uitbetalingen van deze app pauzeren?\n\nElke uitbetaling mislukt tot je ze weer hervat. Alleen voor een noodgeval, zoals een gelekte sleutel of misbruik.")) return;
    return runAdminTx({
      fn: { name: pause ? "pauseDistribution" : "unpauseDistribution", type: "function", stateMutability: "nonpayable", inputs: [{ name: "appId", type: "bytes32" }], outputs: [] },
      args: [VEBETTER_APP_ID],
      label: pause ? "Uitbetalingen pauzeren" : "Uitbetalingen hervatten",
    });
  };

  // Admin: the team share of each round's allocation (0–100%) and the wallet it goes
  // to (X2EarnApps, app admin only). Checked on the chain first; nothing is signed
  // if that check can't run or says it would fail.
  const handleSetTeamShare = async (pct) => {
    const p = Number(pct);
    if (!Number.isInteger(p) || p < 0 || p > 100) { showToast("⚠️ Het teamaandeel is een heel getal van 0 tot en met 100."); return; }
    if (!window.confirm(`Teamaandeel op ${p}% zetten?\n\nVanaf de volgende geclaimde toewijzing gaat ${p}% naar de teamwallet en ${100 - p}% naar de beloningspot.`)) return;
    return runAdminTx({
      to: CONTRACTS.X2EarnApps, requireSim: true,
      fn: { name: "setTeamAllocationPercentage", type: "function", stateMutability: "nonpayable", inputs: [{ name: "_appId", type: "bytes32" }, { name: "_percentage", type: "uint256" }], outputs: [] },
      args: [VEBETTER_APP_ID, p],
      label: `Teamaandeel op ${p}% zetten`,
    });
  };
  const handleSetTeamWallet = async (addr) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr || "")) { showToast("⚠️ Dat is geen walletadres (0x + 40 tekens)."); return; }
    if (!window.confirm(`Het teamaandeel naar ${addr} sturen?\n\nControleer het adres goed: B3TR die naar een verkeerd adres gaat, krijg je niet terug.`)) return;
    return runAdminTx({
      to: CONTRACTS.X2EarnApps, requireSim: true,
      fn: { name: "updateTeamWalletAddress", type: "function", stateMutability: "nonpayable", inputs: [{ name: "_appId", type: "bytes32" }, { name: "_newReceiverAddress", type: "address" }], outputs: [] },
      args: [VEBETTER_APP_ID, addr],
      label: "Teamwallet wijzigen",
    });
  };

  // Admin: let the distributor wallet file bot signals. The passport lets the
  // app's own admin grant this (assignSignalerToAppByAppAdmin) — no request to
  // VeBetterDAO needed.
  const handleAssignSignaler = async ({ passport, signaler }) => {
    if (!passport || !/^0x[0-9a-fA-F]{40}$/.test(signaler || "")) { showToast("⚠️ Distributor-wallet onbekend. Is de backend online?"); return; }
    return runAdminTx({
      to: passport,
      fn: { name: "assignSignalerToAppByAppAdmin", type: "function", stateMutability: "nonpayable", inputs: [{ name: "app", type: "bytes32" }, { name: "user", type: "address" }], outputs: [] },
      args: [VEBETTER_APP_ID, signaler],
      label: "Botsignalering aanzetten",
    });
  };

  // Admin: claim test-B3TR from the testnet faucet to the connected wallet, so the
  // pool can be funded even when the wallet starts with no B3TR. Testnet only.
  const handleClaimB3TR = async () => {
    if (!wallet) { openConnectModal(); return; }
    try {
      const { txid } = await requestTransaction(buildClaimClause());
      showToast(`✅ Test-B3TR claimen — bevestig in je wallet (tx ${String(txid).slice(0, 8)}…)`);
      return txid;
    } catch (e) {
      showToast(`⚠️ ${e?.message || "Claimen mislukt — controleer het faucet-adres"}`);
    }
  };

  // A reading is submittable when it's a number that's EQUAL TO or higher than
  // the previous one. Equal means zero consumption: valid, but (like almost no
  // usage) it is recorded without a reward — a meter that doesn't move is more often
  // a reading that wasn't taken than a household that used nothing. Only a LOWER
  // reading is rejected (a real meter never runs backwards).
  const readingReady = () => { const r=parseFloat(reading),p=parseFloat(prevRead); return Number.isFinite(r)&&Number.isFinite(p)&&r>=p; };
  const usage = () => { const r=parseFloat(reading),p=parseFloat(prevRead); return readingReady()?parseFloat((r-p).toFixed(2)):0; };
  // Conservation reward: you earn for using LESS than the benchmark, not more.
  // The benchmark covers the days since this meter's last reading, so a reading that
  // spans several days is judged against several days of allowance.
  // When this meter was last read: the later of this device's last row and the
  // server's record (a reading made on another phone, or one recorded without a
  // reward, is only in the latter). The preview measured from the device alone and
  // promised a week's allowance for a meter the server had read yesterday.
  const serverLastFor = (id) => {
    const mine = String(meters?.[id] || "").trim().toLowerCase();
    return (serverLast || []).find(r => r.utility === id && String(r.meterNo).toLowerCase() === mine) || null;
  };
  const lastReadAt = () => {
    const local = subs.find(x => x.type === selUtil && x.status !== "failed" && subTs(x));
    const srvAt = Number(serverLastFor(selUtil)?.at) || 0;
    return Math.max(local ? subTs(local) : 0, srvAt) || null;
  };
  const daysSinceLast = () => { const at = lastReadAt(); return at ? spanDays(Date.now() - at) : 1; };
  // The real gap, uncapped: what counts as plausible grows with it (the server does
  // the same, usageBoundsFor), while the savings target stops at a week.
  const gapDays = () => { const at = lastReadAt(); return at ? Math.max(1, (Date.now() - at) / 86400000) : 1; };
  // A meter's first reading earns nothing (the server can't vouch for a starting
  // point it never recorded); the saving is paid from the next one. Paid rows come
  // back from chain on connect, recorded ones are kept on this device, and the
  // server knows about readings made elsewhere.
  const firstForUtil = () => !serverLastFor(selUtil) && !subs.some(x => x.type === selUtil && x.status !== "failed" && x.type !== "eco");
  // The full-rate amount: kWh saved × rate, nothing for a first or near-zero reading.
  const fullReward = () => {
    if (!readingReady()) return 0;
    if (firstForUtil() || nearZeroUsage(selUtil, usage(), daysSinceLast())) return 0;
    return computeReward(selUtil, usage(), daysSinceLast());
  };
  // Scaled to this week's budget exactly as the server does (budget.js): the
  // full-rate amount × rewardFactor, rounded down to the cent.
  const reward = () => floor2(fullReward() * rewardFactor);

  // ── Photoless automatic submission (Step 2) ─────────────────────────────────
  // Submit the latest automatically-received meter reading — no photo. The backend
  // pays out only if the meter already has a baseline (set by a prior photo
  // submission) and the reading is fresh; all the normal reward rules still apply.
  const [meterAutoBusy, setMeterAutoBusy] = useState(false);
  const handleMeterAutoSubmit = async () => {
    if (networkMismatch) { showToast(t("s.mismatch", { app: NETWORK, server: serverNetwork })); return; }
    if (!wallet) { openConnectModal(); return; }
    if (!online) { showToast(t("s.auto.offline")); return; }
    const meterNo = (meters["electric"] || "").trim();
    if (!meterNo) { showToast(t("s.auto.noMeter")); return; }
    if (TURNSTILE_SITE_KEY && !captchaToken) { showToast("🤖 Complete the verification checkbox first"); return; }
    setMeterAutoBusy(true);
    const payWallet = wallet;
    let sent = false;
    try {
      let certificate;
      try {
        const content = `Green Utility Log — confirm automatic meter submission\nWallet: ${wallet}\nMeter: ${meterNo}\nNetwork: ${NETWORK}\nTime: ${new Date().toISOString()}`;
        const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
        certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
      } catch {
        setMeterAutoBusy(false);
        showToast(t("s.sign"));
        return;
      }
      sent = true;
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/reward-from-meter`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: wallet, utility: "electric", meterNo, certificate, captchaToken }),
      }, PAYOUT_MS);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw httpError(data.error || t("s.serviceErr", { status: res.status }), res.status, data.errorEn);
      const paid = Number(data.amount) || 0;
      if (!sameWallet(payWallet)) { showToast(t("auto.otherWallet", { amount: paid, wallet: `${payWallet.slice(0, 6)}…${payWallet.slice(-4)}` })); return; }
      // The server answers with the reading and the usage it paid for, not the
      // previous reading; derive that, so history shows "x kWh" instead of "NaN".
      const curN = Number(data.reading), useN = Number(data.usage);
      const cur = data.reading != null && Number.isFinite(curN) ? String(data.reading) : "";
      const prev = cur && data.usage != null && Number.isFinite(useN) ? String(+(curN - useN).toFixed(3)) : "";
      setSubs(prev0 => [{ id: Date.now(), type: "electric", meterNo, cur, prev, date: dayKey(new Date()), b3tr: data.recorded ? 0 : paid, status: data.recorded ? "recorded" : data.pending ? "pending" : "confirmed", txHash: data.txid || "", submittedAt: Date.now(), ...serverSaving(data), ...(data.recorded ? { note: data.reason || "" } : {}) }, ...prev0]);
      setCooldown("electric");
      if (data.recorded) showToast(t("s.auto.recorded", { reason: data.reason || t("s.noSaving") }));
      else if (data.pending) { recheckPayout(payWallet); showToast(t("s.auto.pending", { amount: paid })); }
      else { setB3tr(b => b + paid); showToast(t("s.auto.paid", { amount: paid })); }
    } catch (e) {
      if (sent && !isRefusal(e)) recheckPayout(payWallet);
      showToast(t("s.auto.failed", { reason: e?.message || t("s.tryLater") }));
    } finally {
      setMeterAutoBusy(false);
    }
  };

  const handleSubmit = async () => {
    if (networkMismatch) { showToast(t("s.mismatch", { app: NETWORK, server: serverNetwork })); return; }
    setBusy(true);
    const earned = reward();
    const meterNo = (meters[selUtil] || "").trim();

    // A reading without its registered meter can't be verified — block it.
    if (!meterNo) {
      setBusy(false);
      showToast(t("s.noMeter"));
      return;
    }

    // Block only blank or LOWER readings — equal (zero usage) is valid.
    if (!readingReady()) {
      setBusy(false);
      const p = parseFloat(prevRead), r = parseFloat(reading);
      showToast(Number.isFinite(r) && Number.isFinite(p) && r < p
        ? t("s.lower")
        : t("s.enter"));
      return;
    }
    // A reading that saves something but would pay nothing: this week's B3TR is
    // spread so thin (or gone) that the amount rounds to 0. Say that, not "enter a
    // reading". A reading that saves nothing goes through: it is recorded without a
    // reward, and is the starting point for the next one.
    if (fullReward() > 0 && !(earned > 0)) {
      setBusy(false);
      showToast(t("s.budget"));
      return;
    }

    // Anti-bot captcha must be solved first (only when a site key is configured).
    if (TURNSTILE_SITE_KEY && !captchaToken) {
      setBusy(false);
      showToast(t("s.captcha"));
      return;
    }

    // Enforce the per-meter cooldown on the submission itself, not just the
    // camera UI (which is bypassable).
    const cdRem = getCooldownRemaining(selUtil);
    if (cdRem > 0 && !SERVER_CHECK_PHOTO[selUtil]) {
      setBusy(false);
      showToast(t("s.cooldown", { time: fmtCooldown(cdRem) }));
      return;
    }

    // ── Hybrid verification, on the FINAL numbers (not the photo-time ones) ──────
    // Block obvious fraud outright; flag the rest for review. This binds the reward
    // to the verified photo, so a reading edited after the green "verified" badge
    // can no longer pass unchecked.
    const usageVal = usage();
    const plaus = checkPlausibility(selUtil, usageVal, gapDays());
    // One exception: a gap too big for ANY span, with both tariff registers filled
    // in, is the double-tariff mismatch. The app already says so above the button
    // and tells the user to submit anyway — and it has to, because the correction
    // is offered in response to the SERVER's refusal. Blocking here would make the
    // app's own instruction unfollowable.
    const scaleMismatch = !!registers && plaus.tooHigh;
    if (!plaus.ok && !scaleMismatch) {
      setBusy(false);
      showToast(plaus.reason ? `⚠️ ${plaus.reason}` : t("s.implausible"));
      return;
    }
    // High compared with your own history: flagged for review, never blocked. The
    // screen after the photo says "Allow anyway? Tap Submit to continue", and the
    // server enforces the real plausibility bounds anyway.
    const anom = checkAnomaly(selUtil, usageVal, subs, daysSinceLast());
    // Not auto-blocked, but recorded for review when the photo can't back it up:
    // either the reading isn't visible on the photo, or the registered meter number
    // couldn't be confirmed on it (lenient — a miss flags, it never blocks).
    // A double-tariff meter shows one register at a time, never their sum: the
    // photo confirms the reading when one of the registers is on it.
    const readingConfirmed = !photo?.ocrFailed && (registers
      ? registers.some((r) => readingMatchesPhoto(r, photo?.ocrNums))
      : readingMatchesPhoto(reading, photo?.ocrNums));
    const meterUnconfirmed = photo?.meterNoConfirmed === false;
    const photoConfirmed = readingConfirmed && !meterUnconfirmed;
    const flagReason = [
      !readingConfirmed ? (photo?.ocrFailed ? "photo_unreadable" : "reading_not_in_photo") : (meterUnconfirmed ? "meter_not_confirmed" : ""),
      anom.anomaly ? "high_usage" : "",
    ].filter(Boolean).join(",");

    if (!online) {
      // Store the photo + OCR metadata too, so on reconnect we can submit through
      // the reward backend exactly like an online submission (the backend needs the
      // photo and issues the payout). Without this, an offline item could never be
      // paid. captchaToken can't be captured offline — fine while captcha is off.
      // A full or blocked IndexedDB throws here. Uncaught, that left the button on
      // "Submitting…" for good and put up the red startup-error box.
      try {
        await saveOfflineSubmission({
          // Whose reading this is: the sync pays it only to this wallet, not to
          // whichever one happens to be connected when the connection returns.
          wallet: wallet ? wallet.toLowerCase() : "",
          type:selUtil, meterNo, cur:reading, prev:prevRead, b3tr:earned,
          // The server checks a double-tariff meter register by register and
          // refuses the sum on its own: without these the reading was refused
          // and removed from the queue on reconnect.
          ...(registers ? { registers } : {}),
          flagged: !photoConfirmed || anom.anomaly, flagReason,
          photo: photo?.base64 || "", photoMime: photo?.mime || "",
          ocrNums: photo?.ocrNums || [], meterNoConfirmed: photo?.meterNoConfirmed ?? null,
          avgUsage: anom.avg ?? null,
        });
      } catch {
        setBusy(false);
        showToast(t("s.offlineFail"));
        return;
      }
      if (photo?.hash) rememberHash(photo.hash);
      // The queued reading is the next one's starting point. Cleared instead, the field
      // stayed empty (nothing that refills it changes until the queue syncs) and the
      // Submit button sat on "Enter reading".
      setAiOk(false); setPhoto(null); setReading(""); setPrevRead(String(reading)); prevReadEdited.current = false; setVerifyKey(k=>k+1);
      setBusy(false);
      showToast(t("s.offlineSaved"));
      return;
    }

    if (!wallet) {
      setBusy(false);
      openConnectModal();
      return;
    }

    const payWallet = wallet;
    let sent = false;
    try {
      // The reward server verifies the submission and issues the B3TR; the user
      // signs nothing but a gasless certificate.
      let txid, onChainPending = false, saving = {};
      // The server recomputes the payout from its own recorded baseline, so the
      // amount actually paid on-chain can differ from the client's `earned`. Show
      // and store the server's number when it returns one; fall back to `earned`.
      let paidAmount = earned, recordedOnly = "";
      // Prove wallet ownership: the user signs a gasless certificate, so the
      // backend can verify the submission really comes from `wallet` and won't
      // issue B3TR to an address someone just typed into the request.
      let certificate;
      try {
        const content = `Green Utility Log — confirm submission\nWallet: ${wallet}\nUtility: ${selUtil}\nReading: ${reading}\nNetwork: ${NETWORK}\nTime: ${new Date().toISOString()}`;
        const cert = await requestCertificate({ purpose: "identification", payload: { type: "text", content } }, { signer: wallet });
        certificate = { purpose: "identification", payload: { type: "text", content }, domain: cert.annex.domain, timestamp: cert.annex.timestamp, signer: cert.annex.signer, signature: cert.signature };
      } catch {
        setBusy(false);
        showToast(t("s.sign"));
        return;
      }
      const device = await deviceInfo();
      sent = true;
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/reward`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ utility: selUtil, reading, prevRead, ...(registers ? { registers } : {}), meterNo, address: wallet, photo: photo?.base64 || "", photoMime: photo?.mime || "", certificate, clientFlagged: !photoConfirmed || anom.anomaly, flagReason, ocrNums: photo?.ocrNums || [], meterNoConfirmed: photo?.meterNoConfirmed ?? null, avgUsage: anom.avg ?? null, captchaToken, device }),
      }, PAYOUT_MS);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw httpError(data.error || t("s.serviceErr", { status: res.status }), res.status, data.errorEn);
      if (photo?.hash) rememberHash(photo.hash);
      // A check photo: nothing paid, nothing to add to the history; the reader goes on.
      if (data.checkPhoto) {
        setAiOk(false); setPhoto(null); setReading(""); setVerifyKey(k => k + 1);
        showToast(data.held ? t("r.held") : t("s.check.ok", { date: fmtDay(Number(data.photoDueAt) || Date.now()) }));
        setBusy(false);
        return;
      }
      txid = data.txid;
      saving = serverSaving(data);
      onChainPending = !!data.pending;
      if (data.amount != null && Number.isFinite(Number(data.amount))) paidAmount = Number(data.amount);
      if (data.recorded) { recordedOnly = data.reason || t("s.noSavingNote"); paidAmount = 0; }

      // Switched wallets while this was paying: the payout belongs to the wallet it
      // was sent for and shows in its history (from chain) once that one is back.
      // Recording it here would put it in the new wallet's history and totals.
      if (!sameWallet(payWallet)) {
        setBusy(false);
        showToast(t("s.otherWallet", { amount: nf(paidAmount), wallet: `${payWallet.slice(0, 6)}…${payWallet.slice(-4)}` }));
        return;
      }

      const today = new Date();
      const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      setSubs(prev => [{
        id: Date.now(),
        type: selUtil,
        meterNo,
        cur: reading,
        prev: prevRead,
        date: dateStr,
        b3tr: paidAmount,
        status: recordedOnly ? "recorded" : onChainPending ? "pending" : "confirmed",
        ...(recordedOnly ? { note: recordedOnly } : {}),
        flagged: !photoConfirmed,
        flagReason,
        txHash: txid || "",
        submittedAt: Date.now(),
        ...saving,
      }, ...prev]);

      if (onChainPending) recheckPayout(wallet); else if (!recordedOnly) setB3tr(b => b + paidAmount);
      if (registers) setRegTick(t => t + 1);
      setCooldown(selUtil);
      setAiOk(false);
      setPhoto(null);
      setReading("");
      setPrevRead("");
      prevReadEdited.current = false;
      setVerifyKey(k => k + 1);
      showToast(recordedOnly
        ? t("s.recorded", { reason: recordedOnly })
        : onChainPending
        ? `${t("s.pending", { amount: nf(paidAmount), net: NETWORK_LABEL })}${txid ? ` • TX: ${txid.slice(0, 10)}...` : ""}`
        : `${t("s.paid", { amount: nf(paidAmount), net: NETWORK_LABEL })}${txid ? ` • TX: ${txid.slice(0, 10)}...` : ""}`);
      setBusy(false);
    } catch (e) {
      setBusy(false);
      if (sent && !isRefusal(e)) recheckPayout(payWallet);
      // A meter whose starting point was set from a single tariff register can never
      // be reconciled with the total of both — the step is thousands of kWh and this
      // is the refusal it produces, every time, forever. Offer the one-time fix here
      // rather than leaving the user to read a range they cannot influence.
      if (registers && /outside the plausible range/i.test(String(e?.en || e?.message || ""))) {
        setFixBasis({ registers, meterNo, utility: selUtil, photo });
        showToast(t("s.oneTariff"));
        return;
      }
      showToast(t("s.failed", { reason: e?.message || t("s.cancelled") }));
    }
  };

  return (
    <>
      <style>{CSS}</style>
      {showIntro && <IntroScreen onStart={() => { setShowIntro(false); try { localStorage.setItem('greenlog_seen_intro', 'true'); } catch { /* storage blocked */ } }} />}
      {!showIntro && !wallet && <WalletGate onConnect={openConnectModal} online={online} onImpact={() => setShowImpact(true)} />}
      {showImpact && <ImpactScreen onClose={closeImpact} onToast={showToast} />}
      {/* Not under the intro, nor under the wallet screen: its dialog took the
          keyboard focus and trapped Tab in fields nobody could see, so Next/Skip on
          the intro — and "Connect wallet" — were unreachable by keyboard. */}
      {needsBaselines && !showIntro && wallet && <BaselineOnboarding onDone={(bl, mtrs) => {
        // The owner, 2 December: many wallets registered a meter and stopped there,
        // as if typing the number and reading were all. Nothing counts until the
        // first photo, so a first registration goes straight to the photo.
        const firstTime = !regEdit && !(subs || []).some(x => x.type !== "eco");
        setBaselines(bl); setMeters(mtrs); closeRegistration();
        if (firstTime) setTab("submit");
      }} utils={regUtils} editMode={regEdit} existingBaselines={baselines} existingMeters={meters} canRestore={serverHasMeter && !regEdit} onRestore={restoreSetup} restoring={restoring}
        onAdmin={isAdmin && !regEdit ? () => { closeRegistration(); setShowAdmin(true); } : null} T={T} />}
      {showAdmin && isAdmin && <ChunkBoundary T={T}><Suspense fallback={<div role="status" style={{position:"fixed",inset:0,display:"flex",alignItems:"center",justifyContent:"center",background:"rgba(0,0,0,.4)",color:"#fff",zIndex:400}}>Laden…</div>}><AdminScreen onClose={() => setShowAdmin(false)} T={T} wallet={wallet} onFundPool={handleFundPool} onMoveToRewardsPool={handleMoveToRewardsPool} onDisableRewardsPool={handleDisableRewardsPool} onSetDistributionPaused={handleSetDistributionPaused} onSetTeamShare={handleSetTeamShare} onSetTeamWallet={handleSetTeamWallet} onAssignSignaler={handleAssignSignaler} onClaimB3TR={FAUCET_ENABLED ? handleClaimB3TR : null} onAdminApi={adminApi} onAdminRead={adminRead} onAdminSignOut={adminSignOut} onToast={showToast} /></Suspense></ChunkBoundary>}
      {showHelp && <HelpScreen onLang={changeLang} onClose={() => setShowHelp(false)} onFeedback={() => { setShowHelp(false); setShowFeedback(true); }} T={T} />}
      {showFeedback && <FeedbackScreen onClose={() => setShowFeedback(false)} onToast={showToast} wallet={wallet} tab={tab} T={T} />}
      {toast && (toast.sticky ? (
        <div className="toast" role="status" aria-live="polite" style={{whiteSpace:"pre-wrap",maxWidth:"88vw",textAlign:"left",lineHeight:1.5,background:T.gasBg,color:T.gas,border:`1px solid ${T.gasBorder}`,padding:"12px 14px"}}>
          <div style={{wordBreak:"break-word"}}>{toast.msg}</div>
          <div style={{display:"flex",gap:8,marginTop:10}}>
            <button onClick={() => { navigator.clipboard?.writeText(toast.msg).catch(() => {}); }}
              style={{flex:1,background:T.gas,color:T.bg,border:0,borderRadius:6,padding:"8px 10px",fontSize:11,fontWeight:800,cursor:"pointer"}}>{t("toast.copyError")}</button>
            <button onClick={() => setToast(null)}
              style={{background:"transparent",color:T.gas,border:`1px solid ${T.gasBorder}`,borderRadius:6,padding:"8px 12px",fontSize:11,fontWeight:800,cursor:"pointer"}}>{t("toast.close")}</button>
          </div>
        </div>
      ) : (
        <div className="toast" role="status" aria-live="polite">{toast.msg}</div>
      ))}

      <div className="app">
        <div className="z1 scr">
          {/* The /testnet/ copy says what it is, so nobody mistakes test tokens for
              real ones — and, once the real app is on mainnet, where that is. */}
          {/* The testnet strip itself is rendered next to the app in main.jsx, so it
              also shows over the connect screen and the intro; this keeps it from
              covering the header. */}
          {TESTNET_BANNER && <div aria-hidden="true" style={{height:BANNER_H}} />}
          <div className="hdr">
            <div className="logo">
              <div className="logo-mark"><SproutIcon size={18} /></div>
              <div>
                <div className="logo-name">Green Utility Log</div>
              </div>
            </div>
            <div className="hdr-actions">
              <div role="status" className={`hdr-online ${online ? "is-online" : ""}`} title={online ? t("hdr.online") : t("hdr.offline")} aria-label={online ? t("hdr.online") : t("hdr.offline")} style={{display:"flex",alignItems:"center",justifyContent:"center",width:30,height:30,borderRadius:6,border:`1px solid ${online?T.green4:T.gasBorder}`,background:online?T.green5:T.gasBg,flexShrink:0}}>
                <div style={{width:7,height:7,borderRadius:"50%",background:online?T.green3:T.gas,animation:online?"pulse 2.5s infinite":"none"}}/>
              </div>
              {/* Light/dark, one tap from every screen again — it had moved into
                  Profile → Settings, where people stopped finding it. Still there too. */}
              <button className="dark-toggle" onClick={toggleDark} aria-label={dark ? t("hdr.toLight") : t("hdr.toDark")} title={dark ? t("hdr.toLight") : t("hdr.toDark")}>
                {/* In colour, like the menu bar (the owner, 8 December): amber for light/dark, blue for help. */}
                <Icon name={dark ? "sun" : "moon"} color={(T === DARK ? TINTS_DARK : TINTS).amber[0]} />
              </button>
              <button className="dark-toggle" onClick={() => setShowHelp(true)} aria-label={t("hdr.help")} title={t("hdr.help")}>
                <Icon name="help" color={(T === DARK ? TINTS_DARK : TINTS).blue[0]} />
              </button>
              {/* Connect button — opens dapp-kit's wallet modal
                  (VeWorld, WalletConnect/mobile QR) via useWalletModal. */}
              <button
                className={`wallet-pill ${wallet ? "connected" : ""}`}
                onClick={openConnectModal}
                title={wallet || t("hdr.connectWallet")}
              >
                <span className={`wdot ${wallet ? "" : "off"}`} />
                <span className="waddr">
                  {wallet ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}` : t("hdr.connect")}
                </span>
              </button>
            </div>
          </div>

          {/* The content, as one landmark (a screen reader can jump to it). */}
          <main>
          {/* Offline was only a red dot in the header: nothing said that a reading
              taken now isn't lost. */}
          {!online && (
            <div role="status" style={{margin:"10px 14px 0",padding:"10px 12px",fontSize:12.5,lineHeight:1.5,fontWeight:600,color:T.text,background:T.bgAlt,border:`1px solid ${T.border}`,borderRadius:6}}>
              {t("offline.bar")}
            </div>
          )}

          {networkMismatch && (
            <div role="alert" style={{margin:"10px 14px 0",padding:"10px 12px",fontSize:11.5,lineHeight:1.5,fontWeight:600,color:"#7a1c1c",background:"#fdecec",border:"1px solid #e3a3a3",borderRadius:6}}>
              {t("net.mismatch", { app: NETWORK, server: serverNetwork })}
            </div>
          )}

          {/* "Only with a role": a wallet without one gets this instead of the app.
              The server decides (admins always pass), and refuses payouts as well, so
              this is the honest front of a rule that holds either way. */}
          {noAccess && (passInfo.access === "gm"
            ? <GmAccessScreen gm={passInfo.gmAccess} T={T} onSwitch={openConnectModal} onRetry={() => setSeenTick(n => n + 1)} />
            : <NoAccessScreen wallet={wallet} T={T} onSwitch={openConnectModal} onToast={showToast} />)}

          {checkingAccess && (
            <div role="status" data-gate="checking" style={{margin:"24px 16px",padding:"22px 18px",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,textAlign:"center",fontSize:13,color:T.textMid}}>
              <div aria-hidden="true" style={{fontSize:26,marginBottom:8}}>🔐</div>{t("noacc.checking")}
            </div>
          )}

          {!noAccess && !checkingAccess && <>
          {tab==="home"      && <HomeScreen b3tr={b3tr} walletB3tr={walletB3tr} streak={streak} subs={subs} setTab={setTab} wallet={wallet} onOpenReader={() => { setStartOnReader(true); setTab("submit"); }} vote={voteInfo} T={T}/>}
          {tab==="submit"    && <SubmitScreen isFirst={firstForUtil()} startOnReader={startOnReader} onStartedReader={() => setStartOnReader(false)} rewardFactor={rewardFactor} u={u} selUtil={selUtil} setSelUtil={handleSelUtil} aiOk={aiOk} setAiOk={setAiOk} setPhoto={setPhoto} reading={reading} setReading={setReading} prevRead={prevRead} setPrevRead={setPrevReadByUser} dualTariff={dualTariff} fixBasis={fixBasis} fixBusy={fixBusy} runFixBasis={runFixBasis} dismissFixBasis={() => setFixBasis(null)} setDualTariff={setDualTariff} regLow={regLow} setRegLow={setRegLow} regNormal={regNormal} setRegNormal={setRegNormal} photoRegister={regHint[selUtil] || null} busy={busy} usage={usage} reward={reward} days={daysSinceLast()} handleSubmit={handleSubmit} verifyKey={verifyKey} wallet={wallet} setShowWallet={openConnectModal} subs={subs} meters={meters} T={T} setTab={setTab} onMeterAutoSubmit={handleMeterAutoSubmit} meterAutoBusy={meterAutoBusy} onRegisterMeter={(utils) => openRegistration(utils, true)}/>}
          {tab==="progress"  && <ProgressScreen b3tr={b3tr} streak={streak} subs={subs} wallet={wallet} T={T}/>}
          {tab==="history"   && <HistoryScreen subs={subs} T={T}/>}
          {tab==="profile"   && <ProfileScreen b3tr={b3tr} subs={subs} wallet={wallet} walletDomain={accountDomain || null} setTab={setTab} onOpenSettings={()=>setTab("settings")} onOpenHelp={()=>setShowHelp(true)} onOpenFeedback={()=>setShowFeedback(true)} onOpenImpact={()=>setShowImpact(true)} refCode={refCode?.wallet === wallet ? refCode.code : null} onToast={showToast} T={T}/>}
          {tab==="settings"  && <SettingsScreen lang={lang} onLang={changeLang} b3tr={b3tr} subs={subs} wallet={wallet} setShowWallet={openConnectModal} dark={dark} setDark={toggleDark} onTutorial={() => setShowIntro(true)} onEditMeters={()=>openRegistration(REQUIRED_UTILS, true)} onEditSolar={()=>openRegistration(SOLAR_UTILS, true)} meters={meters} isAdmin={isAdmin} onOpenAdmin={()=>setShowAdmin(true)} onOpenReader={() => { setStartOnReader(true); setTab("submit"); }} onToast={showToast} onReset={resetApp} onBack={()=>setTab("profile")} T={T}/>}
          </>}
          </main>
        </div>

        <div className="bnav">
          {/* Charts is hidden until there are two readings to draw a line between —
              a new tester's first impression was otherwise a tab holding an empty
              graph. It reappears the moment there's something to plot, and stays
              visible while you're standing on it so the nav never loses its place. */}
          {/* A fixed colour per tab (the owner, 4 December: option C), like the tiles and rows. */}
          {[{id:"home",icon:"home",tint:"green",label:t("nav.home")},{id:"submit",icon:"camera",tint:"blue",label:t("nav.meter")},{id:"progress",icon:"chart",tint:"amber",label:t("nav.progress")},{id:"profile",icon:"user",tint:"purple",label:t("nav.profile")}].filter(n=>n.show!==false).map(n=>{
            const active = tab===n.id || (n.id==="profile" && (tab==="settings" || tab==="history"));
            return (
            <button key={n.id} className={`nitem ${active ?"active":""}`} aria-current={active ? "page" : undefined} onClick={()=>setTab(n.id)}>
              <div className="nicon" data-tint={n.tint}><Icon name={n.icon} size={21} color={(T === DARK ? TINTS_DARK : TINTS)[n.tint][0]} /></div>
              <div className="nlabel">{n.label}</div>
            </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
