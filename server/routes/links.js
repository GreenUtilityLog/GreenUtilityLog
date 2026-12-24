// ── Linking a meter reader ───────────────────────────────────────────────────
// Pairing a reader that pushes its own numbers (P1, Home Assistant, a script), and
// the accounts this server reads itself (Powerfox, Tibber, MojElektro). What such a
// reading pays is decided in index.js (autoSettle, settleMeterReading).

import { createHash, randomBytes } from "node:crypto";
import { pickUtility } from "../config.js";
import { mojElektroSwitchedOn, fetchMojElektroReading, validUsagePoint, validToken as validMojToken } from "../mojelektro.js";
import { fetchPowerfoxReading, powerfoxEnabled, sealCredentials } from "../powerfox.js";
import { store } from "../store.js";
import { fetchTibberReading } from "../tibber.js";

// Readings from these companies' own systems, not from a reader at home.
export const CLOUD_SOURCES = new Set(["powerfox", "tibber", "mojelektro"]);
export const mojElektroEnabled = () => mojElektroSwitchedOn() && powerfoxEnabled();

export function linkRoutes(app, {
  requireBoundCert, accessFirst, banned, shortAddr, notReadyMessage, autoSettle, AUTO_CLAIM_ON_PUSH,
}) {
  // ── Smart-meter ingestion (beta) ─────────────────────────────────────────────
  // Goal: an automatic, worldwide meter reading so users don't depend on a good
  // photo. Two sources, one store (store.linkReadings, keyed by wallet):
  //   1) FREE PUSH — a P1/HAN reader or Home Assistant POSTs the live total to
  //      /meter-ingest with a device token this wallet paired. No file uploads, no
  //      OCR; the reading is machine-read at the meter. Works anywhere such a reader
  //      exists (NL/BE P1, Nordics HAN, or any script that can read the meter).
  //   2) CLOUD — Powerfox, Tibber and MojElektro, fetched by the server (powerfox.js,
  //      tibber.js, mojelektro.js).
  // Either way the value is surfaced to the app, which submits it through the SAME
  // /reward validation (monotonic vs last reading, bounds, cooldown, reward cap).

  const publicBase = (req) =>
    (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/$/, "") ||
    `${req.headers["x-forwarded-proto"] || req.protocol}://${req.headers.host}`;

  // Pair a device to this wallet. Cert-authed (proves wallet ownership) → returns a
  // secret device token + the exact URL a reader should POST readings to. Re-pairing
  // the same wallet reuses its token so it can't accumulate orphans.
  app.post("/meter/pair", async (req, res) => {
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    {
      // Bound to what the app signs for linking, and single-use. A bare "any valid
      // signature by this wallet" also accepted one made for a different site.
      // Only a wallet that may earn can pair: every pairing is state the server keeps.
      const c = await requireBoundCert(req, ["Green Utility Log — link smart meter"], accessFirst(address));
      if (!c.ok) return res.status(c.code).json({ error: c.error, ...(c.needsPass ? { needsPass: true } : {}) });
    }
    // Remember which utility this meter is, so the scheduled auto-submit pays it at
    // the right rate/bounds/cooldown instead of always assuming electric.
    const utility = pickUtility(req.body.utility);
    const meterNo = store.ownedSpelling(utility, String(req.body.meterNo || "").trim(), address);
    // A reader can only be paired to a meter that is yours, or nobody's yet. Without
    // this, anyone who knew a meter number could pair to it and push numbers against
    // someone else's baseline.
    if (meterNo) {
      const owner = store.meterOwner(utility, meterNo.toLowerCase());
      if (owner && owner !== address.toLowerCase()) {
        return res.status(403).json({ error: "this meter is registered to another wallet" });
      }
    }
    const existing = store.getLinkByAddress(address);
    // Re-pairing reuses the token; `rotate:true` forces a fresh one and invalidates the
    // old (use it if a token may have leaked from a Pi/NAS/shell history).
    if (existing && req.body.rotate === true) store.delMeterLink(existing.token);
    const token = (existing && req.body.rotate !== true) ? existing.token : randomBytes(24).toString("hex");
    // Keep what this wallet's pairing has already been through (autoPaidAt closes
    // /meter/rebaseline) when it is the same meter. Pairing again must not reset it.
    const carried = existing && String(existing.meterNo || "").toLowerCase() === meterNo.toLowerCase() && existing.utility === utility
      ? { autoPaidAt: existing.autoPaidAt, rebasedAt: existing.rebasedAt, lastPayout: existing.lastPayout, source: existing.source, keepsReader: existing.keepsReader } : {};
    store.setMeterLink(token, { ...carried, address: address.toLowerCase(), meterNo, utility, createdAt: Date.now() });
    res.json({
      token,
      ingestUrl: `${publicBase(req)}/meter-ingest`,
      // A ready-to-paste example a reader / Home Assistant automation can POST.
      example: {
        method: "POST",
        url: `${publicBase(req)}/meter-ingest`,
        headers: { "Content-Type": "application/json" },
        body: { token, reading: 12345.6 },
      },
    });
  });

  // Unpair: revoke this wallet's device token and erase its ingested reading. Cert-authed
  // (proves ownership) — the "revoke my reader / delete my meter data" control.
  app.post("/meter/unpair", async (req, res) => {
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    // Nothing stored for this wallet: nothing to delete, and no certificate spent
    // (each spent one is stored for half an hour).
    if (!store.getLinkByAddress(address) && !store.getLinkReading(address) && !store.getPowerfox(address) && !store.getTibber(address) && !store.getMojElektro(address)) {
      return res.json({ ok: true, unpaired: false });
    }
    {
      // Bound to what the app signs for linking, and single-use. A bare "any valid
      // signature by this wallet" also accepted one made for a different site.
      const c = await requireBoundCert(req, ["Green Utility Log — link smart meter"]);
      if (!c.ok) return res.status(c.code).json({ error: c.error });
    }
    const existing = store.getLinkByAddress(address);
    if (existing) store.delMeterLink(existing.token);
    store.delLinkReading(address);
    // "Delete my meter data" includes a Powerfox login or Tibber token kept for it.
    store.delPowerfox(address);
    store.delTibber(address);
    store.delMojElektro(address);
    res.json({ ok: true, unpaired: !!existing });
  });

  // Linking a cloud account tries the login against that cloud: a few tries per
  // wallet per hour, so the route can't be used to test stolen logins.
  const linkAttempts = new Map();   // address -> [times]
  // Per wallet AND per network address: wallets cost nothing to make (testnet is open
  // to everyone), so a per-wallet limit alone didn't stop testing logins.
  function linkAttemptOk(address, ipKey = "") {
    const a = String(address).toLowerCase(), now = Date.now();
    const recent = (linkAttempts.get(a) || []).filter((t) => now - t < 3600000);
    const byIp = ipKey ? (linkAttempts.get(`ip:${ipKey}`) || []).filter((t) => now - t < 3600000) : [];
    if (recent.length >= 6 || byIp.length >= 20) return false;
    recent.push(now);
    linkAttempts.set(a, recent);
    if (ipKey) { byIp.push(now); linkAttempts.set(`ip:${ipKey}`, byIp); }
    if (linkAttempts.size > 5000) for (const [k, v] of linkAttempts) if (!v.some((t) => now - t < 3600000)) linkAttempts.delete(k);
    return true;
  }
  // Unlinking a cloud account also ends the meter link it fed and its last reading,
  // so nothing from it can still be paid — but never a P1 reader's link.
  // A cloud account linked by a wallet that already had a P1 reader reuses that
  // reader's token. Unlinking the account used to delete the token with it, and the
  // reader at home was refused from then on.
  const keepsReader = (link) => !!link && (link.keepsReader || !CLOUD_SOURCES.has(link.source));
  function forgetCloudLink(address, source) {
    const link = store.getLinkByAddress(address);
    if (link?.source === source) {
      if (link.keepsReader) {
        const { source: _s, keepsReader: _k, ...reader } = link;
        store.setMeterLink(link.token, reader);
      } else store.delMeterLink(link.token);
    }
    if (store.getLinkReading(address)?.source === source) store.delLinkReading(address);
  }

  // ── Powerfox: this server fetches the reading from the Powerfox cloud ───────
  // The wallet signs once; the Powerfox e-mail and password are checked against
  // Powerfox right away, then stored sealed (powerfox.js) and used for nothing but
  // reading the meter. The account feeds an ordinary meter link, so everything a
  // reader's reading goes through (baseline, cooldown, bounds, payout) applies.
  const powerfoxLinking = new Set();
  // Which wallet took a Powerfox account's reservation last, in this process.
  const pfAcctTakenBy = new Map();
  app.post("/meter/powerfox/link", async (req, res) => {
    if (!powerfoxEnabled()) return res.status(503).json({ error: "the Powerfox connection isn't switched on for this server yet" });
    if (!store.loaded()) return res.status(503).json({ error: notReadyMessage() });
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    if (banned(address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
    {
      const c = await requireBoundCert(req, ["Green Utility Log — link Powerfox"], accessFirst(address));
      if (!c.ok) return res.status(c.code).json({ error: c.error, ...(c.needsPass ? { needsPass: true } : {}) });
    }
    if (!linkAttemptOk(address, req.rateKey)) return res.status(429).json({ error: "too many attempts — try again in an hour" });
    const email = String(req.body.email || "").trim();
    const password = String(req.body.password || "");
    if (!email || email.length > 200 || !password || password.length > 200) {
      return res.status(400).json({ error: "fill in the e-mail and password of your Powerfox account" });
    }
    const meterNo = store.ownedSpelling("electric", String(req.body.meterNo || "").trim(), address);
    if (!meterNo) return res.status(400).json({ error: "register your meter number first" });
    const owner = store.meterOwner("electric", meterNo.toLowerCase());
    if (owner && owner !== address.toLowerCase()) return res.status(403).json({ error: "this meter is registered to another wallet" });

    // One Powerfox account feeds one wallet, or a single login could pay many.
    const acct = createHash("sha256").update(`powerfox:${email.toLowerCase()}`).digest("hex").slice(0, 32);
    const takenByOther = () => store.allPowerfox().some((x) => x.acct === acct && x.address !== address.toLowerCase());
    if (takenByOther()) {
      return res.status(409).json({ error: "this Powerfox account is already connected to another wallet" });
    }
    // The check above and the write below are a Powerfox round trip apart: two
    // wallets linking one account at the same moment both passed. Reserved for the
    // round trip (here, and in the storage every process shares), checked again after.
    if (powerfoxLinking.has(acct)) return res.status(409).json({ error: "this Powerfox account is being connected right now — try again in a minute" });
    powerfoxLinking.add(acct);
    let r;
    try {
      // Kept for two minutes after a link, as for a Tibber home: another process picks
      // up a new link only on its 30 s pull, and releasing at once let it link the
      // same account to a second wallet in between. The same wallet relinking (or
      // linking again right after an unlink) is let through.
      const mine = store.allPowerfox().some((x) => x.acct === acct && x.address === address.toLowerCase())
        || pfAcctTakenBy.get(acct) === address.toLowerCase();
      const held = mine ? true : await store.takeOnce(`pfacct:${acct}`, 120000);
      if (held !== true) return res.status(held === null ? 503 : 409).json({ error: "this Powerfox account is being connected right now — try again in a minute" });
      try { r = await fetchPowerfoxReading(email, password); }
      catch (e) { r = { ok: false, code: "unreachable", error: "couldn't reach Powerfox — please try again later" }; }
      if (!r.ok) await store.releaseOnce(`pfacct:${acct}`);
    } finally { powerfoxLinking.delete(acct); }
    if (!r.ok) return res.status(r.code === "unreachable" ? 503 : 400).json({ error: r.error, code: r.code });
    if (takenByOther()) { await store.releaseOnce(`pfacct:${acct}`); return res.status(409).json({ error: "this Powerfox account is already connected to another wallet" }); }

    // The same meter link a P1 reader gets, so the app's status card, the payout on
    // arrival and the timer sweep all work unchanged.
    const existing = store.getLinkByAddress(address);
    const token = existing ? existing.token : randomBytes(24).toString("hex");
    const carried = existing && String(existing.meterNo || "").toLowerCase() === meterNo.toLowerCase()
      ? { autoPaidAt: existing.autoPaidAt, rebasedAt: existing.rebasedAt, lastPayout: existing.lastPayout } : {};
    const link = { ...carried, address: address.toLowerCase(), meterNo, utility: "electric", source: "powerfox", createdAt: existing?.createdAt || Date.now(),
      // The token was a P1 reader's first: unlinking powerfox gives it back instead of deleting it.
      ...(keepsReader(existing) ? { keepsReader: true } : {}) };
    store.setMeterLink(token, link);
    store.setPowerfox(address, { cred: sealCredentials(email, password), acct, token, linkedAt: Date.now(), lastPullAt: Date.now(), lastError: null });
    if (!r.outdated) store.setLinkReading(address, { reading: r.reading, meterNo, at: r.at, source: "powerfox" });
    await store.flush();
    // Released once the link is stored where every process reads it.
    // The reservation is kept (two minutes): see above.
    pfAcctTakenBy.set(acct, address.toLowerCase());
    if (pfAcctTakenBy.size > 5000) pfAcctTakenBy.delete(pfAcctTakenBy.keys().next().value);
    console.log(`[powerfox] ${shortAddr(address)} linked`);
    res.json({ ok: true, token, reading: r.reading, at: r.at, outdated: r.outdated });
    if (AUTO_CLAIM_ON_PUSH && !r.outdated) setImmediate(() => { autoSettle({ token, ...link }, "powerfox").catch(() => {}); });
  });

  // Forget the Powerfox account: the sealed credentials are deleted at once.
  app.post("/meter/powerfox/unlink", async (req, res) => {
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    if (!store.getPowerfox(address)) return res.json({ ok: true, unlinked: false });
    {
      const c = await requireBoundCert(req, ["Green Utility Log — unlink Powerfox"]);
      if (!c.ok) return res.status(c.code).json({ error: c.error });
    }
    const had = store.delPowerfox(address);
    forgetCloudLink(address, "powerfox");
    await store.flush();
    res.json({ ok: true, unlinked: had });
  });

  // ── Tibber: this server fetches the reading from the Tibber cloud ───────────
  // Same shape as Powerfox: the wallet signs once, the personal access token is
  // tried against Tibber right away, then kept sealed and used only to read the
  // meter. It feeds an ordinary meter link, so every payout rule applies.
  app.post("/meter/tibber/link", async (req, res) => {
    if (!powerfoxEnabled()) return res.status(503).json({ error: "the Tibber connection isn't switched on for this server yet" });
    if (!store.loaded()) return res.status(503).json({ error: notReadyMessage() });
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    if (banned(address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
    {
      const c = await requireBoundCert(req, ["Green Utility Log — link Tibber"], accessFirst(address));
      if (!c.ok) return res.status(c.code).json({ error: c.error, ...(c.needsPass ? { needsPass: true } : {}) });
    }
    if (!linkAttemptOk(address, req.rateKey)) return res.status(429).json({ error: "too many attempts — try again in an hour" });
    const tibberToken = String(req.body.tibberToken || "").trim();
    if (!/^[A-Za-z0-9._~+/=-]{20,400}$/.test(tibberToken)) {
      return res.status(400).json({ error: "paste the personal access token from developer.tibber.com" });
    }
    const meterNo = store.ownedSpelling("electric", String(req.body.meterNo || "").trim(), address);
    if (!meterNo) return res.status(400).json({ error: "register your meter number first" });
    const owner = store.meterOwner("electric", meterNo.toLowerCase());
    if (owner && owner !== address.toLowerCase()) return res.status(403).json({ error: "this meter is registered to another wallet" });

    const r = await fetchTibberReading(tibberToken);
    if (!r.ok) return res.status(r.code === "unreachable" ? 503 : 400).json({ error: r.error, code: r.code });
    // One Tibber home feeds one wallet, or a single Pulse could pay many. Within one
    // process the check below and the write after it are one synchronous step. During
    // a deploy two processes run, each with its own copy of the state: one could link
    // a home the other had just linked. So the home is also reserved in the storage
    // both share, and the reservation is KEPT for two minutes — longer than the 30 s
    // in which the other process picks up the new link (store.js pull). The same
    // wallet relinking its own home doesn't need it.
    const linkedElsewhere = () => store.allTibber().some((x) => x.homeId === r.homeId && x.address !== address.toLowerCase());
    const elsewhere = { error: "this Tibber home is already connected to another wallet" };
    if (linkedElsewhere()) return res.status(409).json(elsewhere);
    const homeKey = `tbhome:${createHash("sha256").update(String(r.homeId)).digest("hex").slice(0, 32)}`;
    // The same wallet relinking (or linking again right after an unlink) is let through.
    const mine = store.allTibber().some((x) => x.homeId === r.homeId && x.address === address.toLowerCase())
      || tibberHomeTakenBy.get(homeKey) === address.toLowerCase();
    const held = mine ? true : await store.takeOnce(homeKey, 120000);
    if (held !== true) return res.status(held === null ? 503 : 409).json({ error: "this Tibber home is being connected right now, or was just connected to another wallet — try again in a few minutes" });
    if (linkedElsewhere()) return res.status(409).json(elsewhere);

    const existing = store.getLinkByAddress(address);
    const token = existing ? existing.token : randomBytes(24).toString("hex");
    const carried = existing && String(existing.meterNo || "").toLowerCase() === meterNo.toLowerCase()
      ? { autoPaidAt: existing.autoPaidAt, rebasedAt: existing.rebasedAt, lastPayout: existing.lastPayout } : {};
    const link = { ...carried, address: address.toLowerCase(), meterNo, utility: "electric", source: "tibber", createdAt: existing?.createdAt || Date.now(),
      // The token was a P1 reader's first: unlinking tibber gives it back instead of deleting it.
      ...(keepsReader(existing) ? { keepsReader: true } : {}) };
    store.setMeterLink(token, link);
    store.setTibber(address, { cred: sealCredentials("tibber", tibberToken), token, homeId: r.homeId, linkedAt: Date.now(), lastPullAt: Date.now(), lastError: null });
    store.setLinkReading(address, { reading: r.reading, meterNo, at: r.at, source: "tibber" });
    tibberHomeTakenBy.set(homeKey, address.toLowerCase());
    if (tibberHomeTakenBy.size > 5000) tibberHomeTakenBy.delete(tibberHomeTakenBy.keys().next().value);
    await store.flush();
    console.log(`[tibber] ${shortAddr(address)} linked`);
    res.json({ ok: true, token, reading: r.reading, at: r.at });
    if (AUTO_CLAIM_ON_PUSH) setImmediate(() => { autoSettle({ token, ...link }, "tibber").catch(() => {}); });
  });

  // Which wallet took a Tibber home's reservation last, in this process.
  const tibberHomeTakenBy = new Map();

  // Forget the Tibber token: deleted at once.
  app.post("/meter/tibber/unlink", async (req, res) => {
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    if (!store.getTibber(address)) return res.json({ ok: true, unlinked: false });
    {
      const c = await requireBoundCert(req, ["Green Utility Log — unlink Tibber"]);
      if (!c.ok) return res.status(c.code).json({ error: c.error });
    }
    const had = store.delTibber(address);
    forgetCloudLink(address, "tibber");
    await store.flush();
    res.json({ ok: true, unlinked: had });
  });

  // ── MojElektro (Slovenia): this server fetches the daily meter total ─────────
  // Like Tibber: the wallet signs once, the personal token and the metering point
  // (EIMM) are tried against MojElektro right away, then the token is kept sealed and
  // used only to read the meter. Off until tested: MOJELEKTRO=on (mojelektro.js).
  // Which wallet took a metering point's reservation last, in this process.
  const mojPointTakenBy = new Map();
  app.post("/meter/mojelektro/link", async (req, res) => {
    if (!mojElektroEnabled()) return res.status(503).json({ error: "the MojElektro connection isn't switched on for this server yet" });
    if (!store.loaded()) return res.status(503).json({ error: notReadyMessage() });
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    if (banned(address)) return res.status(403).json({ error: "this wallet is not allowed to claim" });
    {
      const c = await requireBoundCert(req, ["Green Utility Log — link MojElektro"], accessFirst(address));
      if (!c.ok) return res.status(c.code).json({ error: c.error, ...(c.needsPass ? { needsPass: true } : {}) });
    }
    if (!linkAttemptOk(address, req.rateKey)) return res.status(429).json({ error: "too many attempts — try again in an hour" });
    const mojToken = String(req.body.mojToken || "").trim();
    const usagePoint = String(req.body.usagePoint || "").trim();
    if (!validMojToken(mojToken)) return res.status(400).json({ error: "paste the token you made under Moj profil on mojelektro.si" });
    if (!validUsagePoint(usagePoint)) return res.status(400).json({ error: "fill in your metering point (EIMM) from Merilna mesta on mojelektro.si" });
    const meterNo = store.ownedSpelling("electric", String(req.body.meterNo || "").trim(), address);
    if (!meterNo) return res.status(400).json({ error: "register your meter number first" });
    const owner = store.meterOwner("electric", meterNo.toLowerCase());
    if (owner && owner !== address.toLowerCase()) return res.status(403).json({ error: "this meter is registered to another wallet" });

    const r = await fetchMojElektroReading(mojToken, usagePoint);
    if (!r.ok) return res.status(r.code === "unreachable" ? 503 : 400).json({ error: r.error, code: r.code });
    // One metering point feeds one wallet, or one meter could pay many; reserved in
    // shared storage across a deploy, as for a Tibber home.
    const point = usagePoint.toUpperCase();
    const linkedElsewhere = () => store.allMojElektro().some((x) => x.usagePoint === point && x.address !== address.toLowerCase());
    const elsewhere = { error: "this metering point is already connected to another wallet" };
    if (linkedElsewhere()) return res.status(409).json(elsewhere);
    const pointKey = `mepoint:${createHash("sha256").update(point).digest("hex").slice(0, 32)}`;
    const mine = store.allMojElektro().some((x) => x.usagePoint === point && x.address === address.toLowerCase())
      || mojPointTakenBy.get(pointKey) === address.toLowerCase();
    const held = mine ? true : await store.takeOnce(pointKey, 120000);
    if (held !== true) return res.status(held === null ? 503 : 409).json({ error: "this metering point is being connected right now, or was just connected to another wallet — try again in a few minutes" });
    if (linkedElsewhere()) return res.status(409).json(elsewhere);

    const existing = store.getLinkByAddress(address);
    const token = existing ? existing.token : randomBytes(24).toString("hex");
    const carried = existing && String(existing.meterNo || "").toLowerCase() === meterNo.toLowerCase()
      ? { autoPaidAt: existing.autoPaidAt, rebasedAt: existing.rebasedAt, lastPayout: existing.lastPayout } : {};
    const link = { ...carried, address: address.toLowerCase(), meterNo, utility: "electric", source: "mojelektro", createdAt: existing?.createdAt || Date.now(),
      ...(keepsReader(existing) ? { keepsReader: true } : {}) };
    store.setMeterLink(token, link);
    store.setMojElektro(address, { cred: sealCredentials("mojelektro", mojToken), usagePoint: point, token, linkedAt: Date.now(), lastPullAt: Date.now(), lastError: null });
    // meterTime: `at` is when the meter showed it (a day ago or so), and the payout
    // measures its span to then.
    store.setLinkReading(address, { reading: r.reading, meterNo, at: r.at, source: "mojelektro", meterTime: true });
    mojPointTakenBy.set(pointKey, address.toLowerCase());
    if (mojPointTakenBy.size > 5000) mojPointTakenBy.delete(mojPointTakenBy.keys().next().value);
    await store.flush();
    console.log(`[mojelektro] ${shortAddr(address)} linked`);
    res.json({ ok: true, token, reading: r.reading, at: r.at });
    if (AUTO_CLAIM_ON_PUSH) setImmediate(() => { autoSettle({ token, ...link }, "mojelektro").catch(() => {}); });
  });

  // Forget the MojElektro token: deleted at once.
  app.post("/meter/mojelektro/unlink", async (req, res) => {
    const address = String(req.body.address || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    if (!store.getMojElektro(address)) return res.json({ ok: true, unlinked: false });
    {
      const c = await requireBoundCert(req, ["Green Utility Log — unlink MojElektro"]);
      if (!c.ok) return res.status(c.code).json({ error: c.error });
    }
    const had = store.delMojElektro(address);
    forgetCloudLink(address, "mojelektro");
    await store.flush();
    res.json({ ok: true, unlinked: had });
  });
}
