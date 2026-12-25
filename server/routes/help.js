// ── The helpdesk's route ─────────────────────────────────────────────────────
// POST /help/ask, and /help/photo for the same with the refused photo (a larger body,
// see PHOTO_ROUTES in index.js). Takes no signature, like /wallet/seen, and tells no
// more: a wallet's access and waiting time to anyone, its readings and refusals only
// to a phone the wallet was paid on. It reads; it never writes anything but its count.

import { DAY_TZ, ENABLED_UTILITIES, UNITS, nextReadingAt, pickUtility, targetFor } from "../config.js";
import { voteStatus } from "../galaxy.js";
import { QUESTION_MAX, askHelpdesk, helpdeskEnabled } from "../helpdesk.js";
import { store } from "../store.js";

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && v !== undefined && String(v).trim() !== "" ? n : d; };
export const HELP_PER_WALLET_DAY = num(process.env.HELP_PER_WALLET_DAY, 10);
export const HELP_PER_IP_DAY = num(process.env.HELP_PER_IP_DAY, 20);
export const HELP_PER_MONTH = num(process.env.HELP_PER_MONTH, 3000);

const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthUsed = () => { const c = store.getSetting("helpMonth"); return c?.month === thisMonth() ? Number(c.n) || 0 : 0; };
// For /health: whether the app shows the question box, and how much of the month is used.
export const helpdeskState = () => ({ on: helpdeskEnabled(), monthUsed: monthUsed(), monthMax: HELP_PER_MONTH });

const when = (ms) => `${new Intl.DateTimeFormat("en-GB", { timeZone: DAY_TZ, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(ms))} (${DAY_TZ})`;
const yes = (v) => (v === true ? "yes" : v === false ? "NO" : "unknown");

export function helpRoutes(app, { dailyCounter, accessMode, passBlock, gmStatus, isAdminWallet, knownDevice, banned, withTimeout, photoDueAt }) {
  // What the server sees for this wallet, as lines for the model. No address in it.
  async function walletStatus(address, device) {
    const out = [];
    const block = await withTimeout(passBlock(address).catch(() => undefined), 6000, undefined);
    out.push(block === undefined ? "access: unknown (couldn't be read right now)" : block ? `access: NO. ${block}` : "access: yes, this wallet may use the app and earn");
    if (accessMode() === "gm" && !isAdminWallet(address)) {
      const [gm, vote] = await Promise.all([
        withTimeout(gmStatus(address).catch(() => null), 6000, null),
        withTimeout(voteStatus(address).catch(() => null), 3000, null),
      ]);
      if (gm) out.push(`requirements: GM NFT ${yes(gm.has)}; main wallet of its Passport ${yes(gm.main)}; no signals ${yes(gm.clean)}; voted last round ${yes(gm.voted)}; GM NFT level 2 or higher ${yes(gm.gm)}${Number(gm.level) > 0 ? ` (level ${gm.level})` : ""}; counted as a person ${gm.has === true ? yes(gm.person) : "not checked without a GM NFT"}`);
      if (vote?.round != null) out.push(`the round open now is ${vote.round}; voted in it: ${yes(vote.voted)}`);
    }
    const meters = store.metersForWallet(address).filter((m) => ENABLED_UTILITIES.has(m.utility));
    out.push(meters.length ? "first photo: done, the starting point is set" : "first photo: not done yet, so there is no starting point and nothing can be earned yet");
    for (const u of ENABLED_UTILITIES) {
      const at = nextReadingAt(store.getCooldown(`${address}:${u}`));
      out.push(at > Date.now() ? `next ${u} reading possible from ${when(at)}` : `a new ${u} reading is possible now`);
    }
    if (!knownDevice(address, device)) return out;
    if (banned(address)) out.push("this wallet was blocked by the team; only the team can look at that");
    for (const m of meters) {
      if (m.last == null) continue;
      const own = targetFor(m.utility, store.usageSamples(m.utility, m.meterNo)), unit = UNITS[m.utility] || "";
      const at = store.lastReadingAt(m.utility, m.meterNo);
      out.push(`last recorded ${m.utility} reading: ${m.last} ${unit}${at ? ` on ${when(at)}` : ""}; target ${own.perDay} ${unit} a day (${own.personal ? "its own" : `the general one, ${own.measuredDays} days measured so far`})${own.avg != null ? `, average use ${own.avg} ${unit} a day` : ""}`);
    }
    const link = store.getLinkByAddress(address);
    if (link) {
      const r = store.getLinkReading(address), key = link.meterNo ? String(link.meterNo).toLowerCase() : "", u = pickUtility(link.utility);
      out.push(r?.at ? `automatic reader: linked, last reading received on ${when(r.at)}` : "automatic reader: linked, but no reading received yet");
      if (key && store.readerHold(u, key)) out.push("automatic payouts are on hold until the team has checked the meter");
      const due = photoDueAt(address);
      if (due != null) out.push(due > Date.now() ? `automatic payouts go on until ${when(due)}; one new photo before then keeps them going` : "automatic payouts are paused until one new photo of the meter is sent");
    }
    const last = store.openRefusal(address);
    if (last) out.push(`last refusal (${when(last.at)}): ${last.msg}`);
    return out;
  }

  app.post(["/help/ask", "/help/photo"], async (req, res) => {
    if (!helpdeskEnabled()) return res.status(503).json({ error: "the helpdesk can't answer right now — please try again later, or mail us" });
    const question = String(req.body.question ?? "").trim().slice(0, QUESTION_MAX);
    if (question.length < 3) return res.status(400).json({ error: "type your question first" });
    const address = String(req.body.address || "").toLowerCase();
    if (address && !/^0x[0-9a-f]{40}$/.test(address)) return res.status(400).json({ error: "invalid wallet address" });
    const photo = req.path === "/help/photo" && typeof req.body.photo === "string" ? req.body.photo : null;
    if (photo && photo.length > 6_000_000) return res.status(413).json({ error: "image too large" });

    // Every question costs a little, and takes no signature: per wallet and per
    // address a day, and in total a month. Counted before the call, so a burst can't
    // slip past, and kept in the stored state like the photo limits.
    const count = dailyCounter("helpQuota"), ip = `ip:${req.rateKey}`;
    if ((address && count.of(address) >= HELP_PER_WALLET_DAY) || count.of(ip) >= HELP_PER_IP_DAY) {
      return res.status(429).json({ error: "that was the last question for today — try again tomorrow, or mail us" });
    }
    if (monthUsed() >= HELP_PER_MONTH) return res.status(429).json({ error: "the helpdesk has reached this month's limit — please mail us" });
    count.add(ip);
    if (address) count.add(address);
    store.setSetting("helpMonth", { month: thisMonth(), n: monthUsed() + 1 });

    const lang = String(req.get("x-gul-lang") || "").toLowerCase();
    const out = await askHelpdesk({
      question, photo,
      history: req.body.history,
      refusal: String(req.body.refusal ?? "").slice(0, 300),
      lang: /^[a-z]{2}$/.test(lang) ? lang : "en",
      status: address ? await walletStatus(address, req.body.device) : [],
    });
    if (!out) return res.status(503).json({ error: "the helpdesk can't answer right now — please try again later, or mail us" });
    res.json({ ok: true, ...out });
  });
}
