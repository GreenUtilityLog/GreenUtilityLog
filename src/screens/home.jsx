import { ACTIVE_NODE, CONTRACTS, GM_PAGE, UTIL_ICONS, VEBETTER_APP_ID, VOTE_LATER_KEY, fetchT, getColorBg, utilName, validDeviceToken } from "../App.jsx";
import { SERVER_NEXT_AT } from "../lib/cooldown.js";
import { fetchLatestPayout } from "../leaderboard.js";
import { fmtWhen, nf, payoutLine, subTs } from "../lib/format.js";
import { RULES, UTILS, countReadingDays, levelFor, levelName, nextReadingAt, nfTarget, oneRegisterSuspect } from "../lib/rules.js";
import { getLang, t, weekdayInitials } from "../i18n.js";
import { NETWORK, REWARD_API } from "../network.js";
import { HistItem, StreakCalendar } from "./progress.jsx";
import { Icon, IconTile } from "./ui.jsx";
import { useEffect, useState } from "react";
import { COLOR, DARK, FONT } from "../theme.js";

// Today at a glance: what was paid, when the next reward can come, whether the
// reader is alive, and the week — the questions behind "my reading wasn't sent".
export function TodayPanel({ subs, wallet, setTab, onOpenReader, T }) {
  const [reader, setReader] = useState(null); // null = not asked; { paired, fresh, at }
  useEffect(() => {
    // Cleared first: a failed lookup for a new wallet left the previous one's reader
    // on screen.
    setReader(null);
    if (!wallet) return;
    let stop = false;
    let token = "";
    try { token = localStorage.getItem(`gul_mtoken_${wallet.toLowerCase()}`) || ""; } catch { /* no storage */ }
    if (!validDeviceToken(token)) token = "";
    fetchT(`${REWARD_API.replace(/\/$/, "")}/meter/latest?address=${wallet}`, token ? { headers: { "x-device-token": token } } : undefined)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (stop || !d) return;
        const at = d.reading?.at || d.lastPayout?.at || 0;
        setReader({ paired: !!d.paired, needsToken: !!d.needsToken, at, fresh: !!at && Date.now() - at < 48 * 3600e3 });
      })
      .catch(() => {});
    return () => { stop = true; };
  }, [wallet]);

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // Calendar days, not 24 h steps: a daylight-saving week has a 23 h or 25 h day.
  const dayAt = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) + n).getTime();
  const weekStart = dayAt(0);     // Monday
  const paid = (subs || []).filter(s => s.status === "confirmed" && (Number(s.b3tr) || 0) > 0);
  const today = paid.filter(s => subTs(s) >= todayStart);
  const todayB3tr = today.reduce((a, s) => a + (Number(s.b3tr) || 0), 0);
  const lastToday = today.reduce((m, s) => (subTs(s) > subTs(m || {}) ? s : m), null);
  const initials = weekdayInitials();
  const days = Array.from({ length: 7 }, (_, i) => {
    const start = dayAt(i), end = dayAt(i + 1);
    const v = paid.filter(s => s.type !== "eco" && subTs(s) >= start && subTs(s) < end).reduce((a, s) => a + (Number(s.b3tr) || 0), 0);
    return { label: initials[i], name: new Date(start).toLocaleDateString(getLang(), { weekday: "long" }), v, past: start < todayStart, isToday: start === todayStart };
  });
  const weekB3tr = paid.filter(s => subTs(s) >= weekStart).reduce((a, s) => a + (Number(s.b3tr) || 0), 0);
  const weekDays = days.filter(d => d.v > 0).length;
  const missed = days.filter(d => d.past && d.v === 0 && paid.some(s => s.type !== "eco" && subTs(s) < dayAt(days.indexOf(d))));
  const nextAt = Object.prototype.hasOwnProperty.call(SERVER_NEXT_AT, "electric")
    ? (Number(SERVER_NEXT_AT.electric) || 0)
    : (() => { const last = paid.filter(s => s.type === "electric").reduce((m, s) => Math.max(m, subTs(s)), 0); return nextReadingAt(last); })();
  const max = Math.max(1, ...days.map(d => d.v));
  const card = { background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "12px" };
  const label = { fontSize:FONT.xs, fontWeight:700, letterSpacing:0, color: T.textSoft };

  if (!wallet) return null;
  return (
    <div style={{ margin: "0 14px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ background: T.heroFrom, border: T === DARK ? `1px solid ${T.border}` : "none", borderRadius: 10, padding: "16px", color: COLOR.white }}>
        <div style={{ ...label, color: "rgba(255,255,255,.7)" }}>{t("today.title")}</div>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, marginTop: 6 }}>
          <div style={{ fontSize: FONT.xl, fontWeight: 800, letterSpacing: "-.5px" }}>
            {todayB3tr > 0 ? `+${nf(todayB3tr)}` : nf(0)} <span style={{ fontSize: FONT.sm, fontWeight: 700 }}>B3TR</span>
          </div>
          <div style={{ fontSize: FONT.xs, color: "rgba(255,255,255,.75)", textAlign: "right", lineHeight: 1.4 }}>
            {lastToday ? <>{t("today.paid", { time: new Date(subTs(lastToday)).toLocaleTimeString(getLang(), { hour: "2-digit", minute: "2-digit" }) })}<br />{lastToday.type === "eco" ? t("hist.eco") : t("today.reading")}</> : t("today.nothing")}
          </div>
        </div>
        <div style={{ height: 1, background: "rgba(255,255,255,.18)", margin: "12px 0" }} />
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: FONT.xs }}>
          <span style={{ color: "rgba(255,255,255,.75)" }}>{t("today.next")}</span>
          <span style={{ fontWeight: 800 }}>{nextAt > Date.now() ? fmtWhen(nextAt) : t("today.now")}</span>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
        <button type="button" onClick={onOpenReader} style={{ ...card, textAlign: "left", cursor: "pointer", font: "inherit", color: T.text }}>
          <div style={{ ...label, display: "flex", alignItems: "center", gap: 6 }}>
            <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: "50%", background: !reader?.paired ? T.border : reader.fresh ? T.green3 : reader.needsToken && !reader.at ? T.border : T.electric }} />
            {t("today.reader")}
          </div>
          <div style={{ fontSize: FONT.sm, fontWeight: 800, marginTop: 6 }}>
            {/* Paired on another phone: this one sees only the last payout, so "connected"
                only when that is recent — it said "Connected" for a reader dead a week. */}
            {!reader ? "…" : !reader.paired ? t("today.reader.none") : reader.fresh ? t("today.reader.ok") : reader.needsToken && !reader.at ? t("today.reader.other") : t("today.reader.stale")}
          </div>
          <div style={{ fontSize: FONT.xs, color: T.textSoft, marginTop: 2 }}>
            {!reader?.paired ? t("today.reader.setup") : reader.at ? t("today.reader.last", { when: fmtWhen(reader.at) }) : t("today.reader.other")}
          </div>
        </button>
        <div style={card}>
          <div style={label}>{t("today.week")}</div>
          <div style={{ fontSize: FONT.sm, fontWeight: 800, marginTop: 6, color: T.text }}>{nf(weekB3tr)} B3TR</div>
          <div style={{ fontSize: FONT.xs, color: T.textSoft, marginTop: 2 }}>{t("today.weekDays", { n: weekDays })}</div>
        </div>
      </div>

      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <span style={label}>{t("today.daily")}</span><span style={{ ...label, letterSpacing: ".4px" }}>{initials[0]} – {initials[6]}</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 6, alignItems: "end", height: 72, marginTop: 10 }}>
          {days.map((d, i) => (
            <div key={i} title={`${d.name}: ${nf(d.v)} B3TR`} style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", gap: 4, height: "100%" }}>
              <div style={{ width: "100%", borderRadius: 6, height: d.v > 0 ? Math.round(10 + (d.v / max) * 42) : 4, background: d.v > 0 ? (T.green3 || T.eco) : T.border, outline: d.isToday ? `2px solid ${T.green4 || T.border}` : "none", outlineOffset: 2 }} />
              <div style={{ fontSize: FONT.xs, fontWeight: d.isToday ? 800 : 700, color: d.isToday ? T.text : T.textSoft }}>{d.label}</div>
            </div>
          ))}
        </div>
        {missed.length > 0 && (
          <div style={{ fontSize: FONT.xs, color: T.textSoft, marginTop: 8, lineHeight: 1.5 }}>
            {t("today.missed", { days: missed.map(d => d.name).join(", ") })}
          </div>
        )}
      </div>

    </div>
  );
}

// The household's target, where it comes from and what it earns (the owner, 22
// December: "people don't seem to get it"). It was only on the submit screen,
// behind "How is this calculated?". `target` is the server's for this wallet's
// meter (/wallet/seen → lastReadings[].target); without one, nothing is shown.
export function TargetCard({ target, T }) {
  const u = UTILS.find((x) => x.id === "electric");
  const perDay = Number(target?.perDay);
  if (!u || !target || !Number.isFinite(perDay)) return null;
  const avg = Number(target.avg), cap = Number(target.capPerDay);
  const left = Math.max(1, Math.ceil((Number(target.minDays) || 7) - (Number(target.measuredDays) || 0)));
  const where = !target.personal
    ? t("today.target.flat", { left })
    : Number.isFinite(cap) && cap > 0 && Number.isFinite(avg) && avg > cap
      ? t("today.target.capped", { cap: nfTarget(cap), unit: u.unit })
      : Number.isFinite(avg) ? t("today.target.own", { avg: nf(avg, 1), unit: u.unit }) : null;
  return (
    <div data-target-card={target.personal ? "own" : "flat"} style={{ margin: "0 14px 14px", background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "12px" }}>
      <div style={{ fontSize: FONT.xs, fontWeight: 700, color: T.textSoft }}>{t("today.target")}</div>
      <div style={{ fontSize: FONT.lg, fontWeight: 800, marginTop: 4, color: T.text }}>{t("today.target.perDay", { perDay: nfTarget(perDay), unit: u.unit })}</div>
      {where && <div style={{ fontSize: FONT.xs, color: T.textMid, marginTop: 4, lineHeight: 1.45 }}>{where}</div>}
      {/* Far too low for a home: most likely one register of two (rules.js oneRegisterSuspect). */}
      {oneRegisterSuspect(target) && (
        <div data-one-register style={{ fontSize: FONT.xs, color: T.text, marginTop: 6, padding: "7px 9px", lineHeight: 1.45, background: "rgba(224,168,0,0.12)", border: `1px solid ${COLOR.gold}`, borderRadius: 6 }}>{t("today.target.oneReg")}</div>
      )}
      <div style={{ fontSize: FONT.xs, color: T.textMid, marginTop: 4, lineHeight: 1.45 }}>{t("today.target.how", { unit: u.unit, rate: nf(u.rate, 2) })}</div>
      {/* Staying frugal counts too (the owner, 23 December; server config.js frugalBonus). */}
      {RULES.frugalPerDay > 0 && RULES.frugalKwhPerDay > 0 && (
        <div data-frugal style={{ fontSize: FONT.xs, color: T.textMid, marginTop: 4, lineHeight: 1.45 }}>{t("today.target.frugal", { limit: nfTarget(RULES.frugalKwhPerDay), unit: u.unit, bonus: nfTarget(RULES.frugalPerDay) })}</div>
      )}
    </div>
  );
}

// A new VeBetterDAO voting round, and this wallet hasn't voted in it yet (the server
// reads it from XAllocationVoting, /wallet/seen → vote). More votes mean a bigger
// weekly allocation for the app; on mainnet a vote also keeps the wallet earning
// next week (VeBetterDAO's rule). "Later" hides it for this round only.
export function VoteReminder({ vote, wallet, T }) {
  const [later, setLater] = useState(() => { try { return localStorage.getItem(VOTE_LATER_KEY) || ""; } catch { return ""; } });
  if (!vote || vote.wallet !== wallet || vote.voted !== false || later === String(vote.round)) return null;
  const putOff = () => { const r = String(vote.round); setLater(r); try { localStorage.setItem(VOTE_LATER_KEY, r); } catch { /* no storage */ } };
  return (
    <div data-vote-reminder style={{ margin: "0 14px 14px", padding: "14px 16px", borderRadius: 10, background: T.card, border: `1px solid ${T.green4 || T.border}` }}>
      <div style={{ fontSize: FONT.md, fontWeight: 800, color: T.text, marginBottom: 8, display: "flex", alignItems: "center", gap: 12 }}><IconTile name="vote" tint="purple" T={T} />{t("home.vote.t")}</div>
      <div style={{ fontSize: FONT.sm, lineHeight: 1.5, color: T.textMid, marginBottom: 12 }}>
        {t("home.vote.d")}{NETWORK === "mainnet" ? ` ${t("home.vote.keep")}` : ""}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <a href={GM_PAGE} target="_blank" rel="noopener noreferrer" className="sbtn" style={{ flex: 1, margin: 0, textAlign: "center", textDecoration: "none", display: "flex", alignItems: "center", justifyContent: "center", minHeight: 44 }}>{t("home.vote.cta")}</a>
        <button type="button" onClick={putOff} style={{ minHeight: 44, padding: "0 16px", background: "transparent", border: `1px solid ${T.border}`, borderRadius: 8, color: T.textMid, fontWeight: 700, cursor: "pointer" }}>{t("home.vote.later")}</button>
      </div>
    </div>
  );
}

// The app's newest payout to anyone, from the chain: "Just paid to a household
// +0.61 B3TR · 1 min. ago". Read again every minute, only while the app is on screen.
// Kept outside the component, so going back to Home shows it at once.
const PAYOUT_EVERY_MS = 60000;
let payoutSeen = null;
let payoutReadAt = 0;
export function LatestPayout({ T }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    const look = async () => {
      if (document.visibilityState === "hidden") return;
      redraw((n) => n + 1); // "1 min. ago" moves on, also when nothing new was paid
      if (Date.now() - payoutReadAt < PAYOUT_EVERY_MS - 1000) return;
      payoutReadAt = Date.now();
      try {
        payoutSeen = await fetchLatestPayout({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, signal: ac.signal });
        redraw((n) => n + 1);
      } catch {
        // Left the screen halfway: the next visit asks again right away. A node that
        // doesn't answer: the last one stays, and the next minute tries again.
        if (ac.signal.aborted) payoutReadAt = 0;
      }
    };
    look();
    const id = setInterval(look, PAYOUT_EVERY_MS);
    document.addEventListener("visibilitychange", look);
    return () => { ac.abort(); clearInterval(id); document.removeEventListener("visibilitychange", look); };
  }, []);
  const line = payoutLine(payoutSeen);
  if (!line) return null;
  return (
    <div data-latest-payout={line.fresh ? "fresh" : "earlier"} style={{ margin: "0 14px 14px", padding: "10px 12px", borderRadius: 10, background: T.card, border: `1px solid ${T.border}`, display: "flex", alignItems: "center", gap: 10, fontSize: FONT.xs, lineHeight: 1.45, color: T.textMid }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: line.fresh ? T.green3 : T.border }} />
      <span style={{ minWidth: 0 }}>{t(line.fresh ? "home.paid.now" : "home.paid.last")} <b style={{ color: T.text, whiteSpace: "nowrap" }}>+{line.amount} B3TR</b> · <span style={{ whiteSpace: "nowrap" }}>{line.ago}</span></span>
    </div>
  );
}

export function HomeScreen({ b3tr, walletB3tr, streak, subs, setTab, wallet, onOpenReader, vote, target, T }) {
  return (
    <>
      <div className="sub-header">
        <h1 className="sub-title">{t("home.title")}</h1>
        <div className="sub-sub">{t("home.sub")}</div>
      </div>

      <VoteReminder vote={vote} wallet={wallet} T={T} />

      {/* A new user landed here after registering to an empty dashboard — "— B3TR",
          an empty chart, a blank calendar — with nothing pointing at the one thing
          to do next. Until the first reading, that is the first thing on Home. */}
      {!(subs || []).some(x => x.type !== "eco") && (
        <div style={{ margin: "0 14px 14px", padding: "18px 16px", borderRadius: 10, background: `linear-gradient(135deg,${T.heroFrom},${T.heroTo})`, color: COLOR.white }}>
          <div style={{ fontSize: FONT.lg, fontWeight: 800, marginBottom: 4, display: "flex", alignItems: "center", gap: 8 }}><Icon name="camera" size={20} color={COLOR.mint} />{t("home.first.t")}</div>
          <div style={{ fontSize: FONT.sm, lineHeight: 1.5, color: "rgba(255,255,255,0.85)", marginBottom: 14 }}>
            {t("home.first.d")}
          </div>
          <button className="intro-btn" style={{ marginTop: 0, maxWidth: "none" }} onClick={() => setTab("submit")}>{t("home.first.cta")}</button>
        </div>
      )}

      <TodayPanel subs={subs} wallet={wallet} setTab={setTab} onOpenReader={onOpenReader} T={T} />
      {wallet && <TargetCard target={target} T={T} />}
      <LatestPayout T={T} />
      
      <div className="hero">
        <div className="hero-label">{t("home.total")}</div>
        <div className="hero-amount">{nf(b3tr)}<span>B3TR</span></div>
        <div className="hero-usd">{walletB3tr != null ? t("home.inWallet", { amount: nf(walletB3tr) }) : ""}{NETWORK === "mainnet" ? t("home.powered") : t("home.testBeta")}</div>
        <div className="hero-chips">
          <div className="hchip"><div className="hchip-val">{streak}</div><div className="hchip-key">{t("home.streak")}</div></div>
          <div className="hchip"><div className="hchip-val">{subs.length}</div><div className="hchip-key">{t("home.subs")}</div></div>
          {/* A name, not a number: smaller, and it wraps rather than being cut off. */}
          <div className="hchip"><div className="hchip-val" style={{fontSize:FONT.md,lineHeight:1.2,overflowWrap:"anywhere"}}>{levelName(levelFor(countReadingDays(subs)).level)}</div><div className="hchip-key">{t("home.level")}</div></div>
        </div>
      </div>

      {/* With a single utility this whole block restates the tiles above — one card
          reading "1 readings logged / +0.00 B3TR" next to "Submissions: 1" and
          "Total B3TR: 0.00". A heading over one permanent item isn't navigation.
          It comes back on its own as soon as a second meter is enabled in UTILS. */}
      {UTILS.length > 1 && (<>
      <div className="sec"><div className="sec-line"/><div className="sec-txt">{t("home.utilities")}</div><div className="sec-line"/></div>
      <div className="util-grid">
        {UTILS.map(u => {
          const myS = subs.filter(s => s.type === u.id);
          const tot = myS.reduce((a,s) => a+(parseFloat(s.b3tr)||0), 0);
          return (
            <div role="button" tabIndex={0} key={u.id} className="ucard" onClick={() => setTab("progress")}>
              <div className="ucard-icon" style={{background:getColorBg(u.id, T),border:`1px solid ${T[u.id+"Border"]||T.green4}`,color:T[u.id]||T.green2}}>{UTIL_ICONS[u.id]}</div>
              <div className="ucard-name">{utilName(u.id)}</div>
              <div className="ucard-reads">{t("home.readingsLogged", { n: myS.length })}</div>
              <div className="ucard-b3tr" style={{color:T[u.id]||T.electric}}>+{nf(tot)} B3TR</div>
            </div>
          );
        })}
      </div>
      </>)}

      <div className="sec"><div className="sec-line"/><div className="sec-txt">{t("home.activity")}</div><div className="sec-line"/></div>
      <StreakCalendar subs={subs} T={T} />

      <div className="sec"><div className="sec-line"/><div className="sec-txt">{t("home.recent")}</div><div className="sec-line"/></div>
      {subs.slice(0,3).map(s => <HistItem key={s.id} s={s} T={T} />)}
      {/* The full history had no way in: no nav item or link opened it. */}
      {subs.length > 3 && (
        <button onClick={() => setTab("history")} style={{display:"block",margin:"4px auto 12px",background:"transparent",border:"none",color:T.green3,fontSize:FONT.xs,fontWeight:700,cursor:"pointer",padding:"10px 16px"}}>
          {t("home.seeAll", { n: subs.length })}
        </button>
      )}
    </>
  );
}
