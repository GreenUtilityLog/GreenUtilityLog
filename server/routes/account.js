// ── What the app asks about a wallet and its meter ───────────────────────────
// /wallet/seen (when the wallet may submit again, its target, the vote), restoring a
// setup on a phone that lost it, the registered meters and the latest reading.
// Nothing here pays or changes a meter's starting point.

import { timingSafeEqual } from "node:crypto";
import { AUTO_PHOTO_EVERY_MS, ENABLED_UTILITIES, OWN_MIN_DAYS, nextReadingAt, ownCapPerDay, pickUtility, targetFor } from "../config.js";
import { voteStatus } from "../galaxy.js";
import { helperStatus } from "../helper-version.js";
import { dueRegister } from "../registers.js";
import { refCodeOf, store } from "../store.js";

export function accountRoutes(app, {
  requireBoundCert, checkBoundCert, accessMode, accessOk, rolesRequired, passBlock, gmStatus, isAdminWallet,
  knownDevice, withTimeout, autoNextAt, tooSoonAfterLast, checkPhotoMeter, photoRuleApplies, AUTO_CLAIM_ON_PUSH,
}) {
  // The app reports its connected wallet here so admin can see testers who haven't
  // earned on-chain yet. Deliberately unauthenticated — requiring a signature would mean
  // a wallet popup on every connect — so it stores only a public address (validated),
  // is covered by the IP throttle, and the roster is hard-capped in the store.
  const SEEN_NEW_PER_DAY = Math.max(1, Number(process.env.SEEN_NEW_PER_DAY) || 20);
  const seenNew = new Map();   // caller → { day, n }
  function mayAddSeen(key) {
    const day = Math.floor(Date.now() / 86400000);
    const e = seenNew.get(key);
    const cur = e && e.day === day ? e : { day, n: 0 };
    if (cur.n >= SEEN_NEW_PER_DAY) return false;
    cur.n++;
    if (seenNew.size > 50000) seenNew.clear();
    seenNew.set(key, cur);
    return true;
  }
  app.post("/wallet/seen", async (req, res) => {
    const address = String(req.body?.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    // Came in through an invite link (?ref=…): whose. Counted for wallets the backend
    // sees for the first time only (store.seenWallet). This takes no signature, so one
    // caller adds at most SEEN_NEW_PER_DAY new wallets a day: past that, made-up
    // addresses would only inflate the funnel and push real wallets off the roster.
    if (store.hasSeen(address) || mayAddSeen(req.rateKey)) store.seenWallet(address, req.body?.meters, store.refByCode(req.body?.ref));
    // The app calls this on connect anyway, so it's the natural place to tell it whether
    // it holds a pass — no extra round-trip, and no separate endpoint that would leak
    // the whole pass list. Only ever reports on the wallet that asked.
    const pass = store.getPass(address);
    // When this wallet may submit again, per enabled utility (0 = now). The app used
    // to find out only after the photo, the crop, the OCR and the signature.
    const now = Date.now();
    const nextAt = {};
    for (const u of ENABLED_UTILITIES) {
      const last = store.getCooldown(`${address.toLowerCase()}:${u}`);
      const at = nextReadingAt(last);   // the cooldown, and a new calendar day
      nextAt[u] = at > now ? at : 0;
    }
    // Why the access check turns this wallet away, for the admin's wallet list (the
    // owner, 2 December: half the wallets never got past opening the app). The same
    // reading of the chain as below (cached). A check that couldn't be read says
    // nothing about the wallet: the last answer is kept.
    const admin = isAdminWallet(address);
    if (!admin && accessMode() !== "everyone") {
      try {
        const pb = await passBlock(address);
        if (!pb || !/right now|try again in a minute/.test(pb)) store.setSeenGate(address, pb || null);
      } catch {}
    } else store.setSeenGate(address, null);
    // Per utility: a photo inside the cooldown is taken as a check photo (/reward):
    // this wallet's own reader reports for that meter.
    const checkPhoto = {};
    for (const u of ENABLED_UTILITIES) if (checkPhotoMeter(address, u)) checkPhoto[u] = true;
    res.json({
      ok: true,
      nextAt,
      checkPhoto,
      // Admins always get in (see accessOk); the app also shows them the admin panel.
      isAdmin: admin,
      access: accessMode(),
      requirePass: rolesRequired(),
      hasPass: await accessOk(address),
      // In "gm" mode, what this wallet is missing, so the app can say so.
      ...(accessMode() === "gm" && !isAdminWallet(address) ? { gmAccess: await gmStatus(address) } : {}),
      pass: pass ? { no: pass.no, tier: pass.tier, issuedAt: pass.issuedAt } : null,
      // This wallet's own invite code, for its "invite a friend" link.
      refCode: refCodeOf(address),
      // For the app's vote reminder: the round open now, and whether this wallet voted
      // in it (null when it couldn't be read, or this server doesn't check members).
      vote: await withTimeout(voteStatus(address).catch(() => null), 3000, null),
      // The last reading recorded for each of this wallet's meters: what the next
      // reading is measured from. A reading recorded without a reward never reaches
      // the chain, so another device could only guess it. (Readings and meter
      // numbers of paid readings are public on chain already.)
      // Only to a phone this wallet has been paid on before (its install id, sent as
      // `device`): the endpoint takes no signature, and a reading history per address
      // is how someone learns when a household is away. A new phone gets them after
      // its first submission; the server measures from its own record either way.
      lastReadings: !knownDevice(address, req.body?.device) ? [] : store.metersForWallet(address)
        .filter((m) => ENABLED_UTILITIES.has(m.utility) && m.last != null)
        .map((m) => {
          // The target this meter's next reading is judged against: its own (90% of its
          // 30-day average) or, while fewer than OWN_MIN_DAYS days are measured, the flat one.
          const own = targetFor(m.utility, store.usageSamples(m.utility, m.meterNo));
          return { utility: m.utility, meterNo: m.meterNo, reading: m.last, at: store.lastReadingAt(m.utility, m.meterNo) || null,
            // avg and capPerDay: so Home can say where the target comes from ("90% of
            // your average of 10 kWh") — people didn't get it (the owner, 22 December).
            target: { perDay: own.perDay, personal: own.personal, measuredDays: own.measuredDays, minDays: OWN_MIN_DAYS, avg: own.avg, capPerDay: ownCapPerDay(m.utility) } };
        }),
    });
  });

  // The app fetches this on connect to PRE-FILL a meter number an admin registered for
  // this wallet (via /admin/set-baseline) — so a user who can't find their meter number
  // doesn't have to: the admin assigns it and it shows up ready to submit. Returns the
  // wallet's registered meters (number + utility). Anyone can ask for any address, so
  // it carries no readings: the number is what the app needs, and a reading history
  // per address is how someone learns when a household is away.
  // ── Restore a wallet's setup on a phone that has lost it ─────────────────────
  // The owner, 28 November: at the go-live the mainnet app on the same phone and the
  // same VeWorld started from nothing (the phone's carry-over found no testnet data),
  // so meter number, starting point and reader all had to be set up again, while the
  // server had carried all of it over. One signature brings it back: the meters this
  // wallet owns with their last reading (the starting point for the next one), and the
  // reader's device token (pairing again reuses it too, so the reader keeps working).
  // Readings and the token only go to the wallet that signs; /meter/registered gives
  // the meter numbers alone. Nothing to restore: answered without spending the
  // signature, so throwaway wallets can't grow the store of spent ones.
  app.post("/wallet/restore", async (req, res) => {
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    const NEEDLE = "Green Utility Log — restore my setup";
    const meters = store.metersForWallet(address);
    const link = store.getLinkByAddress(address);
    const c = meters.length || link ? await requireBoundCert(req, [NEEDLE]) : checkBoundCert(req, [NEEDLE]);
    if (!c.ok) return res.status(c.code).json({ error: c.error });
    // Stored lower-case (the owner key); meter numbers are written in capitals, as on
    // the meter, and the server matches them either way.
    const up = (v) => (v ? String(v).toUpperCase() : null);
    res.json({
      ok: true,
      meters: meters.map((m) => ({ utility: m.utility, meterNo: up(m.meterNo), last: m.last })),
      reader: link ? { token: link.token, meterNo: up(link.meterNo), utility: link.utility || "electric" } : null,
    });
  });

  app.get("/meter/registered", (req, res) => {
    const address = String(req.query.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    // Capitals, as on the meter (stored lower-case); the server matches either way.
    res.json({ ok: true, meters: store.metersForWallet(address).map(({ utility, meterNo }) => ({ utility, meterNo: String(meterNo).toUpperCase(), photoRegister: dueRegister(utility, meterNo) })) });
  });

  // The app polls this to show / prefill the latest automatically-received reading.
  // Readings and the starting point only go to whoever holds this wallet's device
  // token (header x-device-token): the address alone is public — it is on every
  // payout — and live readings show when someone is home. Without the token: only
  // whether a reader is paired, and the last payout (already public on chain).
  app.get("/meter/latest", (req, res) => {
    const address = String(req.query.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    const link = store.getLinkByAddress(address);
    const given = String(req.get("x-device-token") || "");
    // Compared as bytes: a header with non-ASCII characters has the same length in
    // characters but not in bytes, and timingSafeEqual threw (a 500) on the mismatch.
    const a = Buffer.from(given), b = Buffer.from(String(link?.token || ""));
    const tokenOk = !!(link?.token && given && a.length === b.length && timingSafeEqual(a, b));
    if (!tokenOk) {
      return res.json({
        paired: !!link,
        needsToken: !!link,
        reading: null,
        lastPayout: link?.lastPayout || null,
        autoClaimOnPush: AUTO_CLAIM_ON_PUSH,
      });
    }
    const r = store.getLinkReading(address);
    // The app needs two more things to offer the "correct my starting point" button
    // honestly: whether it is still allowed, and what the stored starting point is, so
    // it can show the jump rather than ask people to trust a button.
    const utility = pickUtility(link?.utility);
    const baseline = link?.meterNo ? store.lastReading(utility, String(link.meterNo).toLowerCase()) : null;
    res.json({
      paired: !!link,
      reading: r || null,
      canRebaseline: !!link && !link.autoPaidAt && !(link.meterNo && (store.rebasedAt(utility, String(link.meterNo).toLowerCase()) || store.autoPaidAt(utility, String(link.meterNo).toLowerCase()))),
      baseline: baseline != null ? baseline : null,
      rebasedAt: link?.rebasedAt || null,
      // The last reading of this reader that was paid, so the app can say "paid
      // automatically" instead of offering a button for something already done.
      lastPayout: link?.lastPayout || null,
      autoClaimOnPush: AUTO_CLAIM_ON_PUSH,
      // This reading came too soon after the last one to be paid automatically: the
      // payout waits for the reader's next one (the app says so, not "goes by itself").
      waitsForNewer: !!(link?.meterNo && r && tooSoonAfterLast(r, utility, link.meterNo)),
      // And from when a reading counts again: 20 h (AUTO_MIN_SPAN_MS) after the last
      // paid one, and not before the next calendar day (autoNextAt). The app's
      // timeline named "now" here while nothing could be paid yet
      // (the owner, 28 November: "reward possible, but no reward").
      waitsUntil: link?.meterNo && r && tooSoonAfterLast(r, utility, link.meterNo)
        ? autoNextAt(store.lastReadingAt(utility, String(link.meterNo).toLowerCase()) || 0) : null,
      // The helper that sent this reading is out of date: the app asks its owner to
      // run the install line again (null when it is current, or not gul.js).
      outdatedHelper: helperStatus(r),
      // Automatic payouts stopped because a photo showed the meter further ahead than
      // the reader reported (readerGap): until an admin resolves the flag.
      heldForReview: !!(link?.meterNo && store.readerHold(utility, String(link.meterNo).toLowerCase())),
      // When automatic payouts pause until the next photo (null: no limit, or no
      // photo-proven reading yet).
      photoDueAt: (() => {
        if (!link?.meterNo) return null;
        const owed = store.photoOwed(utility, String(link.meterNo).toLowerCase());
        if (owed != null) return owed;
        if (!photoRuleApplies(r?.source || link?.source)) return null;
        const shot = store.photoAt(utility, String(link.meterNo).toLowerCase());
        return shot == null ? null : shot + AUTO_PHOTO_EVERY_MS;
      })(),
      // A Powerfox account fetched by this server: when, and the last problem if any.
      powerfox: (() => { const pf = store.getPowerfox(address); return pf ? { linked: true, lastPullAt: pf.lastPullAt || null, lastError: pf.lastError || null } : null; })(),
      tibber: (() => { const tb = store.getTibber(address); return tb ? { linked: true, lastPullAt: tb.lastPullAt || null, lastError: tb.lastError || null } : null; })(),
      mojelektro: (() => { const me = store.getMojElektro(address); return me ? { linked: true, usagePoint: me.usagePoint, lastPullAt: me.lastPullAt || null, lastError: me.lastError || null } : null; })(),
    });
  });
}
