// ── Admin routes ─────────────────────────────────────────────────────────────
// Every /admin/* route. Each change needs the admin wallet's signature for that
// action (verifyAdmin); the read-only lists also accept an admin read session
// (verifyAdminRead). Both live in index.js, with the rest of the signature checks,
// and come in through adminRoutes(); test/admin-routes.test.js holds every route
// found here to them.

import { randomBytes } from "node:crypto";
import { ACCESS_MODES, AUTO_PHOTO_EVERY_MS, pickAnyUtility } from "../config.js";
import { kycSignalReset } from "../galaxy.js";
import { translateMessage } from "../messages.js";
import { passportFor, signalStatus, signalUser } from "../passport.js";
import { deletePhoto, getPhotoDataUrl, photoStoreEnabled } from "../photostore.js";
import { moveToRewardsPool } from "../reward.js";
import { walletSignals } from "../signals.js";
import { store } from "../store.js";
import { inspectWallet, judgeWallet } from "../walletcheck.js";

export function adminRoutes(app, {
  verifyAdmin, verifyAdminRead, sessionHash, ADMIN_SESSION_MS, ADMIN_USER_WALLETS,
  ROLES, accessMode, rolesRequired, banned, WALLET_FUNDER_FLAG, isAddr, shortAddr, scrub,
}) {
  app.post("/admin/move-rewards-pool", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/move-rewards-pool");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const amount = Number(req.body.amount);
    if (!(amount > 0 && amount <= 1_000_000)) return res.status(400).json({ error: "invalid amount" });
    try {
      const txid = await moveToRewardsPool(amount);
      res.json({ txid, amount });
    } catch (e) {
      console.error("[/admin/move-rewards-pool]", e?.message || e);
      res.status(502).json({ error: "move failed" });
    }
  });

  // ── Admin: account management ────────────────────────────────────────────────
  // Block/unblock a farming wallet. A blocked wallet can never claim (checked on
  // every reward path). Durable across restarts.
  app.post("/admin/ban", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/ban");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "invalid target wallet" });
    const ban = req.body.ban !== false; // default true
    if (ADMIN_USER_WALLETS.includes(target.toLowerCase()) && ban) {
      return res.status(400).json({ error: "refusing to ban an admin wallet" });
    }
    store.setBan(target, ban);
    res.json({ ok: true, targetWallet: target.toLowerCase(), banned: ban, bans: store.listBans() });
  });

  // Inspect a meter/wallet's server-side state so the admin knows what to correct.
  app.post("/admin/lookup", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/lookup");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    const meterNo = String(req.body.meterNo || "").trim();
    const target = String(req.body.targetWallet || "");
    if (!meterNo && !isAddr(target)) return res.status(400).json({ error: "provide a meter number or a wallet" });
    const utility = pickAnyUtility(req.body.utility);
    const meterKey = meterNo.toLowerCase();
    const snap = store.meterState(utility, meterKey, isAddr(target) ? target : null);
    res.json({
      ok: true,
      ...snap,
      banned: isAddr(target) ? banned(target) : null,
      // Access pass, so the admin sees in one place why a wallet can or can't earn.
      requirePass: rolesRequired(),
      access: accessMode(),
      pass: isAddr(target) ? store.getPass(target) : null,
      // Signals reset by the VeBetterDAO Foundation after KYC (galaxy.js): allowed in,
      // shown to the admin. null when the chain couldn't be read.
      kycReset: isAddr(target) ? await kycSignalReset(target) : null,
      // Every meter registered to this wallet (incl. ones added but not yet submitted).
      meters: isAddr(target) ? store.metersForWallet(target) : [],
      // A fresh wallet check (history on chain, who funded it, the passport) — only
      // when asked (check: true): it reads the chain, and the role panel uses this
      // lookup too without needing it.
      walletCheck: isAddr(target) && req.body.check === true ? await (async () => {
        const c = await inspectWallet(target);
        return { ...c, ...judgeWallet(c, store.walletsFundedBy(c.funder, target), WALLET_FUNDER_FLAG, { knownFunder: !!store.knownFunder(c.funder) }), sameFunder: store.walletsFundedBy(c.funder, target) };
      })() : null,
    });
  });

  // Correct a wrong baseline: overwrite the server-recorded last reading for a
  // meter (the value every future usage delta is measured from). Optionally also
  // (re)bind the meter to a wallet. This is the fix for a mis-entered reading.
  app.post("/admin/set-baseline", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/set-baseline");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const meterNo = String(req.body.meterNo || "").trim();
    if (!meterNo) return res.status(400).json({ error: "meter number is required" });
    const reading = Number(req.body.reading);
    if (!Number.isFinite(reading) || reading < 0) return res.status(400).json({ error: "invalid reading" });
    const utility = pickAnyUtility(req.body.utility);
    const meterKey = meterNo.toLowerCase();
    // A baseline with no owner paid its first claimant at the full savings rate, as
    // if it were their own meter's next reading. So it needs an owner: the one it
    // has, or the wallet given here (which also fixes a wrong owner).
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target) && !store.meterOwner(utility, meterKey)) {
      return res.status(400).json({ error: "this meter has no owner yet — fill in the wallet it belongs to" });
    }
    store.setLastReading(utility, meterKey, reading);
    if (isAddr(target)) store.bindMeter(utility, meterKey, target.toLowerCase());
    // A baseline set by hand has no photo behind it. Without a photo date the
    // automatic payouts treated the meter as one from before the photo rule and
    // started its clock now: thirty days of readers' numbers with no photo ever.
    // Due at once instead, so the first automatic payout waits for a photo.
    if (store.photoAt(utility, meterKey) == null && AUTO_PHOTO_EVERY_MS > 0) store.setPhotoAt(utility, meterKey, Date.now() - AUTO_PHOTO_EVERY_MS - 1);
    // And whatever the source (also a cloud account, which needs no repeat photo):
    // a starting point set by hand is proven by the next photo first.
    store.owePhoto(utility, meterKey);
    res.json({ ok: true, meterNo: meterKey, utility, baseline: reading, owner: store.meterOwner(utility, meterKey) });
  });

  // Change a meter's NUMBER for a wallet (fix a typo / re-register under the correct
  // number). Moves the server-side owner + baseline from the old number to the new one
  // for the given utility. (Registering a brand-new meter is done via /admin/set-baseline.)
  app.post("/admin/rename-meter", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/rename-meter");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const oldMeterNo = String(req.body.oldMeterNo || "").trim().toLowerCase();
    const newMeterNo = String(req.body.newMeterNo || "").trim().toLowerCase();
    if (!oldMeterNo || !newMeterNo) return res.status(400).json({ error: "old and new meter numbers are required" });
    if (oldMeterNo === newMeterNo) return res.status(400).json({ error: "the new meter number is the same as the old one" });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "target wallet is required" });
    const utility = pickAnyUtility(req.body.utility);
    // Don't clobber a meter number already owned by a DIFFERENT wallet.
    const newOwner = store.meterOwner(utility, newMeterNo);
    if (newOwner && newOwner !== target.toLowerCase()) return res.status(409).json({ error: "the new meter number is registered to another wallet" });
    const r = store.renameMeter(utility, oldMeterNo, newMeterNo, target.toLowerCase());
    res.json({ ok: true, utility, ...r });
  });

  // A meter whose number can't be on the photo with the display (the owner, 29
  // December: the number is required on every photo). Let through for this meter only,
  // by the admin who looked at it; ok: false takes it back. Signed, like every change.
  app.post("/admin/number-ok", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/number-ok");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const meterNo = String(req.body.meterNo || "").trim().toLowerCase();
    if (!meterNo) return res.status(400).json({ error: "meter number is required" });
    const utility = pickAnyUtility(req.body.utility);
    if (!store.meterOwner(utility, meterNo)) return res.status(404).json({ error: "this meter isn't registered to a wallet" });
    store.setMeterMark(utility, meterNo, "numberOk", req.body.ok !== false);
    await store.flush();
    res.json({ ok: true, utility, meterNo, numberOk: !!store.meterMark(utility, meterNo, "numberOk") });
  });

  // Submissions the app's own checks couldn't fully confirm. They were paid — these
  // checks don't hold a payout — so this is the list a human actually reviews.
  app.post("/admin/flags", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/flags");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    const target = String(req.body.targetWallet || "");
    // Resolved flags are left out unless asked for (resolved: true).
    const all = store.listFlags().filter((f) => req.body.resolved === true || !f.resolved).sort((x, y) => (y.at || 0) - (x.at || 0));
    const flags = isAddr(target) ? all.filter((f) => f.addr === target.toLowerCase()) : all;
    // hasPhoto: a photo is archived under the flag's id (a flagged photo submission).
    res.json({ ok: true, flags: flags.slice(0, 200).map((f) => ({ ...f, hasPhoto: store.hasPhoto(f.txid) })), total: all.length });
  });

  // One wallet's archived photos, newest first, each with the reason of an open flag
  // on it, for the photo strip in the admin's wallet list. Reading: the session does.
  app.post("/admin/photos", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/photos");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "invalid target wallet" });
    const open = new Map(store.listFlags().filter((f) => !f.resolved).map((f) => [String(f.txid).toLowerCase(), f.reason]));
    res.json({
      ok: true,
      enabled: photoStoreEnabled(),
      retentionDays: Number(process.env.PHOTO_RETENTION_DAYS || 30),
      photos: store.photosForWallet(target).map((p) => ({ ...p, flag: open.get(p.id) || null })),
    });
  });

  // Mark flags as dealt with: they leave the admin lists and the count. The admin
  // session does (the owner, 3 December: "when I tick something off I don't want to
  // sign a certificate every time"): it touches no money, access or meter, the flags
  // stay on record, and it is undone by nothing more than reading them with
  // resolved: true. Every other change still needs its own signature.
  app.post("/admin/flags/resolve", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/flags/resolve");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    const ids = Array.isArray(req.body.txids) ? req.body.txids.map(String).filter((x) => x && x.length <= 120) : [];
    if (!ids.length || ids.length > 200) return res.status(400).json({ error: "give 1 to 200 flag ids" });
    const resolved = store.resolveFlags(ids, a.addr);
    await store.flush();
    res.json({ ok: true, resolved, open: store.listFlags().filter((f) => !f.resolved).length });
  });

  // ── Admin: known senders ─────────────────────────────────────────────────────
  // The owner, 19 December: one source funded four wallets here, and a user said it
  // is Coinbase; every new Coinbase customer would bring another flag. A source marked
  // as a known sender no longer counts in the wallet check, and its open flags that
  // say nothing but "funded by" it are marked done. A flag with another finding in it
  // (signals, a new wallet) stays. Signed, like every change; `known: false` undoes it.
  const FUNDER_ONLY_FLAG = /^wallet check: funded by [^;]+$/;
  app.post("/admin/known-funder", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/known-funder");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const funder = String(req.body.funder || "").toLowerCase();
    if (!isAddr(funder)) return res.status(400).json({ error: "invalid funder address" });
    let resolved = 0;
    if (req.body.known === false) {
      store.setKnownFunder(funder, null);
    } else {
      const label = String(req.body.label || "").trim().slice(0, 40);
      store.setKnownFunder(funder, { label, at: Date.now(), by: a.addr });
      const wallets = new Set(store.walletsWithFunder(funder));
      const ids = store.listFlags().filter((f) => !f.resolved && wallets.has(String(f.addr).toLowerCase()) && FUNDER_ONLY_FLAG.test(String(f.reason || ""))).map((f) => f.txid);
      if (ids.length) resolved = store.resolveFlags(ids, a.addr);
    }
    await store.flush();
    res.json({ ok: true, funder, known: req.body.known !== false, resolved, knownFunders: store.listKnownFunders() });
  });

  // ── Admin: access passes ─────────────────────────────────────────────────────
  // Issue or withdraw a wallet's pass. With REQUIRE_PASS on, holding one is what
  // lets a wallet earn — it does not restrict opening the app or submitting, so a
  // newcomer can still see what this is before asking for access.
  app.post("/admin/pass", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/pass");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "invalid target wallet" });
    const grant = req.body.grant !== false; // default: issue
    if (grant) {
      // A role from the list, or none given (keeps the current one / "tester").
      const raw = req.body.tier == null ? "" : String(req.body.tier);
      if (raw && !ROLES.includes(raw)) return res.status(400).json({ error: `role must be one of: ${ROLES.join(", ")}` });
      const pass = store.grantPass(target, { tier: raw || undefined, note: req.body.note, by: a.addr });
      return res.json({ ok: true, targetWallet: target.toLowerCase(), pass, requirePass: rolesRequired(), access: accessMode(), passCount: store.passCount() });
    }
    const had = store.revokePass(target);
    res.json({ ok: true, targetWallet: target.toLowerCase(), pass: null, revoked: had, requirePass: rolesRequired(), access: accessMode(), passCount: store.passCount() });
  });

  // Who may use this version: "gm" (GM NFT + Passport), "roles" (only wallets with a
  // role) or "everyone".
  // Stored with the rest of this server's state, so it survives a restart.
  app.post("/admin/access", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/access");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const mode = String(req.body.mode || "");
    if (!ACCESS_MODES.includes(mode)) return res.status(400).json({ error: "mode must be gm, roles or everyone" });
    store.setSetting("access", mode);
    await store.flush();
    console.log(`[access] ${shortAddr(a.addr)} set access to ${mode}`);
    res.json({ ok: true, access: mode, requirePass: rolesRequired(), roles: ROLES });
  });

  // Every issued pass, for the admin overview.
  app.post("/admin/passes", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/passes");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    res.json({ ok: true, requirePass: rolesRequired(), access: accessMode(), roles: ROLES, passes: store.listPasses() });
  });

  // ── Admin: VeBetterDAO bot signalling ────────────────────────────────────────
  // Read-only passport state for a batch of wallets, plus whether we may signal at
  // all. Works with no role and no key, which is the point: the admin can see who
  // the passport already distrusts long before we can file a signal ourselves.
  app.post("/admin/passport", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/passport");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const wallets = Array.isArray(req.body.wallets) ? req.body.wallets.slice(0, 25) : [];
    try {
      const [status, passports] = await Promise.all([signalStatus(), passportFor(wallets)]);
      res.json({ ok: true, status, passports });
    } catch (e) {
      console.error("[/admin/passport]", e?.message || e);
      res.status(502).json({ error: "could not read the passport contract" });
    }
  });

  // Every known wallet that is signalled today, with the apps that did it (signals.js).
  // Reading: the session does, so the panel loads it by itself.
  app.post("/admin/signals", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/signals");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    try {
      // With it whether this server may signal yet, so the panel can offer the form (or
      // the switch) on every wallet without asking for a signature first.
      const [out, s] = await Promise.all([
        walletSignals(store.listKnownWallets().map((w) => w.address), { fresh: req.body.fresh === true }),
        signalStatus().catch(() => null),
      ]);
      res.json({ ok: true, at: Date.now(), ...out, signaling: s && { authorized: s.authorized, contract: s.contract, signaler: s.signaler } });
    } catch (e) {
      console.error("[/admin/signals]", e?.message || e);
      res.status(502).json({ error: "could not read the passport contract" });
    }
  });

  // File a bot signal against a wallet. This is an ecosystem-wide accusation, not a
  // local block — /admin/ban is the local one. Requires SIGNALER_ROLE, which the app
  // admin grants from the admin panel (passport.js); without it the simulation fails and we return the
  // contract's own reason rather than spending gas.
  //
  // A signal can't be taken back, so never two by accident: while one is under way, and
  // for as long as its transaction could still land, a second try gets the first one's
  // answer; after that the chain says this app already did, unless `again` is asked for.
  const SIGNAL_HOLD_MS = 10 * 60 * 1000;
  const signalsSent = new Map(); // wallet → { at, txid }
  app.post("/admin/signal", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/signal");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "invalid target wallet" });
    if (ADMIN_USER_WALLETS.includes(target.toLowerCase())) {
      return res.status(400).json({ error: "refusing to signal an admin wallet" });
    }
    const reason = String(req.body.reason || "").trim();
    if (reason.length < 3) return res.status(400).json({ error: "a reason is required" });
    const key = target.toLowerCase();
    for (const [w, s] of signalsSent) if (Date.now() - s.at > SIGNAL_HOLD_MS) signalsSent.delete(w);
    const last = signalsSent.get(key);
    if (last?.txid) return res.json({ ok: true, already: true, txid: last.txid, targetWallet: key });
    if (last) return res.status(409).json({ error: "a signal for this wallet is still being sent" });
    signalsSent.set(key, { at: Date.now(), txid: null });
    try {
      if (req.body.again !== true && (await passportFor([key]))[key]?.appSignals > 0) {
        signalsSent.delete(key);
        return res.status(409).json({ error: "this app already signalled this wallet" });
      }
      const txid = await signalUser(target, reason);
      signalsSent.set(key, { at: Date.now(), txid });
      console.log(`[admin] signalled ${shortAddr(target)} by ${shortAddr(a.addr)}`);
      res.json({ ok: true, txid, targetWallet: target.toLowerCase() });
    } catch (e) {
      // Signed but not seen at the node: it may still land, so the hold stays.
      if (!e?.txid) signalsSent.delete(key);
      const msg = scrub(e?.message || String(e));
      console.error("[/admin/signal]", msg);
      // The revert reason is the whole diagnostic here ("not authorised to signal"),
      // so pass it through instead of flattening it to a generic 502.
      res.status(502).json({ error: msg });
    }
  });

  // Every wallet the backend knows about — app-seen, meter owners, paired devices and
  // bans — so the admin list isn't limited to wallets that already earned on-chain.
  // Open a read session: signed once, like any admin action.
  app.post("/admin/session", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/session");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const token = randomBytes(32).toString("hex");
    const exp = Date.now() + ADMIN_SESSION_MS;
    store.addAdminSession(sessionHash(token), a.addr, exp);
    await store.flush();
    res.json({ ok: true, session: token, expiresAt: exp });
  });
  // End it (signing out of the admin panel). Needs only the token: ending a session
  // harms no one.
  app.post("/admin/session/end", async (req, res) => {
    const token = req.body?.session;
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return res.status(400).json({ error: "no session given" });
    res.json({ ok: true, ended: store.endAdminSession(sessionHash(token)) });
  });

  app.post("/admin/wallets", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/wallets");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    // The admin panel is Dutch (the owner, 19 December): the reasons a wallet was
    // turned away or refused are users' messages, stored in English; they go out in
    // Dutch from the same table the app's messages use.
    // A reader's reading turned away is kept as "automatic reading not paid: <the
    // user's message>": the table knows the message, not the whole line.
    const AUTO = "automatic reading not paid: ";
    const nlMsg = (s) => (s.startsWith(AUTO) ? `automatische stand niet betaald: ${translateMessage(s.slice(AUTO.length), "nl")}` : translateMessage(s, "nl"));
    const nl = (m) => (m && typeof m.msg === "string" ? { ...m, msg: nlMsg(m.msg) } : m);
    const wallets = store.listKnownWallets().map((w) => ({
      ...w,
      ...(w.gate ? { gate: nl(w.gate) } : {}),
      ...(w.progress?.refusal ? { progress: { ...w.progress, refusal: nl(w.progress.refusal) } } : {}),
    }));
    res.json({ ok: true, wallets });
  });

  // Clear a wallet+utility cooldown so a user who was wrongly blocked (or whose
  // submission we just corrected) can submit again immediately.
  app.post("/admin/reset-cooldown", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/reset-cooldown");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "invalid target wallet" });
    const utility = String(req.body.utility || "electric");
    store.clearCooldown(target, utility);
    // The shared guard key holds the cooldown too (meterPayoutKeys); clearing only
    // the state let the next claim pass every check and then fail at the guard.
    await store.releaseOnce(`cool:${target.toLowerCase()}:${utility}`);
    res.json({ ok: true, targetWallet: target.toLowerCase(), utility });
  });

  // Reset a wallet (the owner, 6 December: "can I reset wallets as admin?"): the
  // server forgets its meters, starting points, reader links, cooldowns and progress,
  // so it starts again as new (store.resetWallet says what stays). Signed, like every
  // change. Not while a payout to it is still being settled: that settling records
  // its cooldown and starting point, and would bring part of it back.
  app.post("/admin/reset-wallet", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/reset-wallet");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const target = String(req.body.targetWallet || "");
    if (!isAddr(target)) return res.status(400).json({ error: "invalid target wallet" });
    const t = target.toLowerCase();
    if (store.allPayouts().some((p) => !p.applied && String(p.addr || "").toLowerCase() === t)) {
      return res.status(409).json({ error: "a payout to this wallet is still being settled — try again in a few minutes" });
    }
    const done = store.resetWallet(t);
    // The shared guard keys hold the cooldowns too (see /admin/reset-cooldown).
    for (const u of ["electric", "gas", "water", "solar"]) await store.releaseOnce(`cool:${t}:${u}`);
    res.json({ ok: true, targetWallet: t, ...done });
  });

  // Fetch the archived photo behind a payout (keyed by its txID) so an admin can eyeball
  // it for fraud. Returns { found, dataUrl } — dataUrl is a downscaled thumbnail.
  // Looking at a photo is reading: the admin session does (the owner, 3 December:
  // "I want to see photos as admin, certainly when wallets are flagged").
  app.post("/admin/photo", async (req, res) => {
    const a = await verifyAdminRead(req, "/admin/photo");
    if (!a.ok) return res.status(a.code).json({ error: a.error, ...(a.session === false ? { session: false } : {}) });
    if (!photoStoreEnabled()) return res.json({ ok: true, enabled: false, found: false });
    const txid = String(req.body.txid || "").trim();
    if (!txid) return res.status(400).json({ error: "txid is required" });
    const dataUrl = await getPhotoDataUrl(txid);
    if (dataUrl) return res.json({ ok: true, enabled: true, found: true, dataUrl });
    // "No photo" has three very different causes and the admin could not tell them
    // apart. The retention index records every submission we DID archive, so a missing
    // blob with an index entry means the retention window passed (or it was deleted),
    // while no index entry at all means the photo was never stored — typically a
    // submission made before the archive was switched on.
    const known = store.hasPhoto(txid);
    res.json({
      ok: true, enabled: true, found: false, dataUrl: null,
      reason: known ? "expired" : "never-archived",
      retentionDays: Number(process.env.PHOTO_RETENTION_DAYS || 30),
    });
  });

  // Delete one archived photo (per-submission 🗑️ in admin, or a GDPR erase request).
  app.post("/admin/photo-delete", async (req, res) => {
    const a = await verifyAdmin(req, "/admin/photo-delete");
    if (!a.ok) return res.status(a.code).json({ error: a.error });
    const txid = String(req.body.txid || "").trim();
    if (!txid) return res.status(400).json({ error: "txid is required" });
    const ok = await deletePhoto(txid);
    store.delPhoto(txid);
    res.json({ ok: true, deleted: ok, txid });
  });
}
