import { ACTIVE_NODE, CONTRACTS, ECO_APPLIANCE_LABELS, EXPLORER, UTIL_ICONS, VEBETTER_APP_ID, getColorBg, getUtil, utilName } from "../App.jsx";
import { dayKey, fmtDay, localDayTs, nf, shortAddr, subTs } from "../lib/format.js";
import { SAVING_UTILS, UTILS, computeStreak, countReadingDays, countReadings, earnedTotal, impactOf, levelFor, levelName, nfTarget, paidAmount, targetPerDay } from "../lib/rules.js";
import { rankBoard } from "../board.js";
import { getLang, t, weekdayInitials } from "../i18n.js";
import { fetchOnChainLeaderboard } from "../leaderboard.js";
import { GalaxyMemberNext } from "./profile.jsx";
import { Icon, IconTile } from "./ui.jsx";
import { useEffect, useRef, useState } from "react";
import { COLOR, DARK, FONT, TINTS, TINTS_DARK } from "../theme.js";

export function StreakCalendar({ subs }) {
  const today = new Date();
  const year = today.getFullYear();
  const month = today.getMonth();
  const firstDay = new Date(year, month, 1);
  const startDate = new Date(firstDay);
  startDate.setDate(startDate.getDate() - ((firstDay.getDay() + 6) % 7)); // weeks start on Monday, like the header

  const dates = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(startDate);
    d.setDate(d.getDate() + i);
    dates.push(d);
  }

  const dateStrs = new Set(subs.filter((s) => s.type !== "eco" && s.status !== "failed").map(s => s.date));
  const todayStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const currentStreak = computeStreak(subs);

  return (
    <div className="calendar">
      <div className="cal-hdr">
        <div className="cal-month">{today.toLocaleString(getLang(), { month: 'long' })} {year}</div>
        <div className="cal-streak">{t("cal.streak", { n: currentStreak })}</div>
      </div>
      <div className="cal-days-hdr">
        {weekdayInitials().map((d, i) => <div key={i} className="cal-day-name">{d}</div>)}
      </div>
      <div className="cal-grid">
        {dates.map((d, i) => {
          const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          const hasSub = dateStrs.has(dateStr);
          const isToday = dateStr === todayStr;
          const inMonth = d.getMonth() === month;
          return (
            <div key={i} className={`cal-cell ${!inMonth ? 'empty' : hasSub ? 'has-sub' : ''} ${isToday ? 'today' : ''}`}>
              {inMonth ? d.getDate() : ''}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function HistItem({ s, T }) {
  const util = getUtil(s.type);
  const isEco = s.type === "eco";
  // A row without a previous reading (older automatic claims) has no usage to show:
  // a dash, not "NaN kWh".
  const used = parseFloat(s.cur) - parseFloat(s.prev);
  const delta = isEco
    ? (ECO_APPLIANCE_LABELS[s.appliance]?.() || t("hist.eco.run"))
    : (Number.isFinite(used) ? nf(used) : "—");
  // Tapping a paid submission opens the real transaction on the block explorer —
  // one-tap on-chain proof (VeWorld's own Activity tab won't show these, because
  // the user's wallet never signs the payout; the distributor does).
  // The period the reading covers (the server's span, also on chain) and the use per
  // day over it. The reward is the saving below 8 kWh a day over that period, so
  // without it a smaller number paid less and looked wrong (28 November: 2.56 kWh
  // in 24 h paid less than 2.68 kWh in 28 h, rightly: 2.55 a day against 2.30).
  const spanD = !isEco && Number.isFinite(used) && Number(s.days) > 0 ? Number(s.days) : 0;
  const spanTxt = spanD ? (spanD * 24 < 47.5 ? t("h.span.h", { n: Math.max(1, Math.round(spanD * 24)) }) : t("h.span.d", { n: +spanD.toFixed(1) })) : "";
  const perDay = spanD ? t("h.perDay", { n: nf(used / spanD), unit: util.unit }) : "";
  const txUrl = s.txHash ? `${EXPLORER}/transactions/${s.txHash}` : null;
  const Row = txUrl ? "a" : "div";
  const rowLink = txUrl ? { href: txUrl, target: "_blank", rel: "noopener noreferrer", style: { color: "inherit", textDecoration: "none", cursor: "pointer" } } : {};
  return (
    // A real link, not window.open: VeWorld's in-app browser ignores window.open,
    // so tapping a row did nothing there. A plain link it opens.
    <Row className="hitem" {...rowLink}
      title={txUrl ? t("h.viewTx") : undefined}>
      <div className="hicon" style={{background: getColorBg(s.type, T), color: T[s.type] || T.electric}}>{UTIL_ICONS[s.type]}</div>
      <div className="hinfo">
        {/* What was used, then when — the meter number only as its last digits,
            so rows line up instead of wrapping on a 17-character number. */}
        <div className="htitle">{utilName(s.type)} · <span style={{textTransform:"none",letterSpacing:0,fontWeight:700,color:T.textMid,whiteSpace:"nowrap"}}>{delta}{util.unit && delta !== "—" ? ` ${util.unit}` : ""}</span>{spanTxt ? <> · <span style={{textTransform:"none",letterSpacing:0,fontWeight:700,color:T.textMid,whiteSpace:"nowrap"}}>{spanTxt}</span></> : null}</div>
        <div className="hdate"><span style={{ whiteSpace: "nowrap" }}>{fmtDay(s.date)}</span>{perDay ? <> · <span data-perday style={{ whiteSpace: "nowrap" }}>{perDay}</span></> : null}{s.meterNo ? <> · <span title={s.meterNo} style={{ whiteSpace: "nowrap" }}>{t("h.meter", { n: String(s.meterNo).slice(-4) })}</span></> : null}{txUrl ? <> · <span style={{ whiteSpace: "nowrap" }}>tx ↗</span></> : null}</div>
      </div>
      {/* A reading recorded without a reward (no kWh saved, or a first reading) has
          no amount to show; a failed payout's amount was never received. */}
      <div className="hright" title={s.status === "recorded" ? (s.note || t("h.recordedNote")) : undefined}>
        {s.status === "recorded"
          ? <div className="hb3tr" style={{ color: T.textSoft }}>—</div>
          : <div className="hb3tr" style={s.status === "failed" ? { color: T.textSoft, textDecoration: "line-through" } : undefined}>+{nf(parseFloat(s.b3tr))} <span style={{ fontSize: FONT.xs, fontWeight: 700 }}>B3TR</span></div>}
        <div className={`hstatus s-${s.status}`}>{["confirmed", "pending", "failed", "recorded"].includes(s.status) ? t(`h.st.${s.status}`) : s.status}</div>
      </div>
    </Row>
  );
}

export function ChartsScreen({ subs, T, part }) {
  const [period, setPeriod] = useState("week"); // the saved-energy chart: "week" | "month"
  const mono = "'SF Mono',Menlo,'Courier New',monospace";
  const { usageOf, meterSubs, ecoSubs, spanOfSub, savedOfSub, co2g, kwhSaved } = impactOf(subs);
  // ── Headline impact numbers (same model as the on-chain proofs) ────────────
  const totalB3TR = earnedTotal(subs);
  const ecoB3TR   = earnedTotal(ecoSubs);
  const streak = computeStreak(subs);
  const co2Label = co2g >= 1000 ? `${nf(co2g / 1000, 1)} kg` : `${Math.round(co2g)} g`;

  // ── Energy saved per week or month, and the average per day against the target ─
  // Each electricity reading counts in the period it was sent in, with the saving
  // the server paid on (or worked out here) and the days it covers.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const elecSubs = subs.filter(s => s.type === "electric" && s.status !== "failed");
  const periodStarts = (() => {
    const now = new Date();
    if (period === "month") return Array.from({ length: 6 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - 5 + i, 1).getTime());
    const wk = new Date(now); wk.setHours(0, 0, 0, 0); wk.setDate(wk.getDate() - ((wk.getDay() + 6) % 7));
    return Array.from({ length: 8 }, (_, i) => { const d = new Date(wk); d.setDate(d.getDate() - (7 - i) * 7); return d.getTime(); });
  })();
  const periodEnd = (i) => {
    if (i + 1 < periodStarts.length) return periodStarts[i + 1];
    const d = new Date(periodStarts[i]);
    if (period === "month") d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + 7);
    return d.getTime();
  };
  const periods = periodStarts.map((start, i) => {
    const end = periodEnd(i);
    let saved = 0, usage = 0, days = 0, n = 0;
    for (const s of elecSubs) {
      const ts = subTs(s);
      if (ts < start || ts >= end) continue;
      n++;
      saved += savedOfSub.get(s) || 0;
      const span = spanOfSub.get(s);
      if (span) { usage += usageOf(s); days += span; }
    }
    return { start, saved, n, avg: days > 0 ? usage / days : null };
  });
  const periodMax = Math.max(...periods.map(p => p.saved), 0);
  const nowP = periods[periods.length - 1];
  const periodLabel = (ts) => period === "month"
    ? (() => { try { return new Intl.DateTimeFormat(getLang(), { month: "short" }).format(new Date(ts)); } catch { return String(new Date(ts).getMonth() + 1); } })()
    : fmtDay(ts);

  // ── Calendar: the last 12 weeks, a square per day ─────────────────────────────
  // Dark green: a reading that paid; light: one recorded without a reward.
  const CAL_WEEKS = 12;
  const calDays = (() => {
    const byDay = {};
    for (const s of subs) {
      if (s.type === "eco" || s.status === "failed") continue;
      const k = s.date || (s.submittedAt ? dayKey(new Date(s.submittedAt)) : "");
      if (!k) continue;
      // A payout still on its way counts as paid; "recorded" means no reward.
      byDay[k] = byDay[k] === "paid" || paidAmount(s) > 0 || (s.status === "pending" && parseFloat(s.b3tr) > 0) ? "paid" : "recorded";
    }
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const first = new Date(today); first.setDate(first.getDate() - ((first.getDay() + 6) % 7) - (CAL_WEEKS - 1) * 7);
    return Array.from({ length: CAL_WEEKS * 7 }, (_, i) => {
      const d = new Date(first); d.setDate(d.getDate() + i);
      return { key: dayKey(d), future: d > today, state: byDay[dayKey(d)] || "" };
    });
  })();
  const calPast = calDays.filter(d => !d.future);
  const calHit = calPast.filter(d => d.state).length;

  // ── Outlook: the last 30 days (or since the first reading), over a year ───────
  // Shown once there is a week of readings to go on; fewer days say too little.
  const outlook = (() => {
    const firstTs = Math.min(...elecSubs.map(subTs).filter(ts => ts > 0));
    if (!Number.isFinite(firstTs)) return null;
    const windowDays = Math.min(30, (Date.now() - firstTs) / DAY_MS);
    if (windowDays < 7) return { soon: true };
    const from = Date.now() - windowDays * DAY_MS;
    let saved = 0, paid = 0;
    for (const s of elecSubs) if (subTs(s) >= from) { saved += savedOfSub.get(s) || 0; paid += paidAmount(s); }
    return { days: Math.round(windowDays), kwh: saved / windowDays * 365, b3tr: paid / windowDays * 365 };
  })();
  const roundYear = (x) => (x >= 100 ? Math.round(x / 10) * 10 : x >= 10 ? Math.round(x) : +x.toFixed(1));

  // ── Weekly B3TR earnings, last 6 calendar weeks (Mon–Sun, local) ───────────
  const weekStartOf = (ts) => { const d = new Date(ts); d.setHours(0,0,0,0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
  const thisWeek = weekStartOf(Date.now());
  // Calendar weeks, not 7 × 24 h steps: across a daylight-saving change a week
  // started at 01:00 and the first hour of a Monday fell into the week before.
  const shiftDays = (ts, n) => { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); };
  const weeks = Array.from({ length: 6 }, (_, i) => { const start = shiftDays(thisWeek, -(5 - i) * 7); return { start, end: shiftDays(start, 7), b3tr: 0, n: 0 }; });
  for (const s of subs) {
    const ts = s.submittedAt || localDayTs(s.date);
    if (!Number.isFinite(ts)) continue;
    const w = weeks.find(w => ts >= w.start && ts < w.end);
    if (w) { w.b3tr += paidAmount(s); w.n += 1; }
  }
  const weekMax = Math.max(...weeks.map(w => w.b3tr), 0);
  const wkLabel = (t) => fmtDay(t);

  // ── Personal records ────────────────────────────────────────────────────────
  const bestDay = meterSubs.length ? meterSubs.reduce((a, s) => usageOf(s) < usageOf(a) ? s : a) : null;
  const paidSubs = subs.filter(s => paidAmount(s) > 0);
  const bestReward = paidSubs.length ? paidSubs.reduce((a, s) => paidAmount(s) > paidAmount(a) ? s : a) : null;

  const Tile = ({ icon, val, unit, label, sub }) => (
    <div className="pstat">
      <div style={{fontSize:FONT.md,marginBottom:2}}>{icon}</div>
      <div className="pstat-val" style={{fontSize:FONT.lg}}>{val}<span style={{fontSize:FONT.xs,fontWeight:600,color:T.textSoft}}> {unit}</span></div>
      <div style={{fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,marginTop:2}}>{label}</div>
      {sub && <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:1}}>{sub}</div>}
    </div>
  );

  if (part === "impact") return (
    <div style={{display:"grid",gridTemplateColumns:"repeat(3, minmax(0, 1fr))",gap:8,margin:"0 14px 12px"}}>
      {[{ icon: "leaf", tint: "green", v: co2Label, k: t("c.co2") }, { icon: "bolt", tint: "amber", v: `${nf(kwhSaved, kwhSaved >= 100 ? 0 : 1)} kWh`, k: t("c.saved") }, { icon: "flame", tint: "orange", v: t("c.days", { n: streak }), k: t("c.streak") }].map(x => (
        <div key={x.k} className="pstat" style={{padding:"10px 6px"}}>
          <div style={{display:"flex",justifyContent:"center"}}><IconTile name={x.icon} tint={x.tint} T={T} size={30} /></div>
          <div className="pstat-val" style={{fontSize:FONT.md,marginTop:3}}>{x.v}</div>
          <div className="pstat-key">{x.k}</div>
        </div>
      ))}
    </div>
  );

  if (!subs.length) return (
    <>
      {!part && (
        <div className="sub-header">
          <h1 className="sub-title">{t("c.title")}</h1>
          <div className="sub-sub">{t("c.sub")}</div>
        </div>
      )}
      <div className="chart-card" style={{textAlign:"center",padding:"28px 16px"}}>
        <div style={{fontSize:FONT.xl,marginBottom:8}}>📊</div>
        <div style={{fontSize:FONT.xs,fontWeight:700,color:T.text,marginBottom:4}}>{t("c.noData")}</div>
        <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.5}}>{t("c.noData.d")}</div>
      </div>
    </>
  );

  return (
    <>
      {!part && (
        <div className="sub-header">
          <h1 className="sub-title">{t("c.title")}</h1>
          <div className="sub-sub">{t("c.sub")}</div>
        </div>
      )}

      {/* Impact headline — the numbers that tell the sustainability story */}
      {!part && <div className="pstat-row">
        <Tile icon="🌍" val={co2Label.split(" ")[0]} unit={co2Label.split(" ")[1] + " CO₂e"} label={t("c.emissions")} />
        <Tile icon="⚡" val={nf(kwhSaved, 1)} unit="kWh" label={t("c.energy")} sub={t("c.vsTarget")} />
        <Tile icon="🪙" val={nf(totalB3TR)} unit="B3TR" label={t("c.totalEarned")} sub={ecoB3TR > 0 ? `${nf(totalB3TR - ecoB3TR)} meters · ${nf(ecoB3TR)} eco` : undefined} />
        <Tile icon="🔥" val={streak} unit="" label={t("c.streak")} sub={t("c.submissions", { n: subs.length })} />
      </div>}

      {/* Energy saved per week / month, with the average per day against the target */}
      <div className="chart-card" data-chart="saved-per-period">
        <div className="chart-hdr">
          <div className="chart-title">{t("c.savedPer")}</div>
          <div role="group" aria-label={t("c.savedPer")} style={{display:"flex",gap:4}}>
            {[["week", t("c.week")], ["month", t("c.month")]].map(([id, name]) => (
              <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)}
                style={{minHeight:32,padding:"0 10px",borderRadius:999,border:`1px solid ${period === id ? T.green3 : T.border}`,background: period === id ? T.green3 : "transparent",color: period === id ? COLOR.white : T.textMid,fontSize:FONT.xs,fontWeight:700,cursor:"pointer"}}>{name}</button>
            ))}
          </div>
        </div>
        <div style={{position:"relative",height:90,display:"flex",alignItems:"flex-end",gap:4,padding:"12px 2px 0"}}>
          {periods.map((p, i) => (
            <div key={p.start} title={`${periodLabel(p.start)}: ${nf(p.saved, 1)} kWh`}
              style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"flex-end",height:"100%"}}>
              {p.saved > 0 && p.saved === periodMax && <div style={{fontSize:FONT.xs,fontWeight:700,color:T.textMid,fontFamily:mono,marginBottom:2}}>{nf(p.saved, 1)}</div>}
              <div style={{width:"100%",height: periodMax > 0 ? `${Math.max(4, (p.saved / periodMax) * 72)}%` : "4px",background: p.saved > 0 ? T.green3 : T.bgAlt,borderRadius:"4px 4px 0 0",opacity: i === periods.length - 1 ? 1 : 0.85}} />
            </div>
          ))}
        </div>
        <div style={{display:"flex",gap:4,padding:"2px 2px 0"}}>
          {/* Eight dates next to each other don't fit on a phone: every other week, back from now. */}
          {periods.map((p, i) => {
            const back = periods.length - 1 - i;
            return <div key={p.start} style={{flex:"1 1 0",minWidth:0,display:"flex",justifyContent:"center",fontSize:FONT.xs,color: back === 0 ? T.green3 : T.textSoft,fontWeight: back === 0 ? 700 : 400,whiteSpace:"nowrap"}}>{back === 0 ? t("c.now") : period === "month" || back % 2 === 0 ? periodLabel(p.start) : ""}</div>;
          })}
        </div>
        <div style={{fontSize:FONT.xs,color:T.textMid,marginTop:10,lineHeight:1.45}} data-testid="period-now">
          {nowP.n
            ? t(period === "month" ? "c.periodNowM" : "c.periodNowW", { kwh: nf(nowP.saved, 1), avg: nowP.avg != null ? nf(nowP.avg, 1) : "–", target: nfTarget(targetPerDay("electric")) })
            : t(period === "month" ? "c.periodNoneM" : "c.periodNoneW")}
        </div>
      </div>

      {/* Calendar of the days a reading was sent in */}
      <div className="chart-card" data-chart="calendar">
        <div className="chart-hdr">
          <div className="chart-title">{t("c.cal")}</div>
          <div style={{fontSize:FONT.xs,color:T.textSoft}}>{t("c.calSub", { n: calHit, d: calPast.length })}</div>
        </div>
        <div style={{display:"grid",gridTemplateColumns:`auto repeat(${CAL_WEEKS}, minmax(0, 1fr))`,gridTemplateRows:"repeat(7, auto)",gridAutoFlow:"column",gap:3,marginTop:6}}>
          {weekdayInitials().map((w, i) => <div key={`w${i}`} aria-hidden="true" style={{fontSize:FONT.xs,color:T.textSoft,paddingRight:4,lineHeight:1,display:"flex",alignItems:"center"}}>{i % 2 === 0 ? w : ""}</div>)}
          {calDays.map((d) => (
            <div key={d.key} title={d.future ? "" : `${fmtDay(d.key)}${d.state ? ` · ${t(d.state === "paid" ? "c.calPaid" : "c.calRecorded")}` : ""}`} data-state={d.state || (d.future ? "future" : "none")}
              style={{aspectRatio:"1",borderRadius:3,background: d.future ? "transparent" : d.state === "paid" ? T.green3 : d.state === "recorded" ? (T.green4 || T.bgAlt) : T.bgAlt,border: d.future ? `1px dashed ${T.border}` : "none",opacity: d.future ? 0.5 : 1}} />
          ))}
        </div>
        <div style={{display:"flex",gap:12,marginTop:8,fontSize:FONT.xs,color:T.textMid}}>
          <span><span style={{display:"inline-block",width:9,height:9,borderRadius:2,background:T.green3,marginRight:4,verticalAlign:"middle"}}/>{t("c.calPaid")}</span>
          <span><span style={{display:"inline-block",width:9,height:9,borderRadius:2,background:T.green4 || T.bgAlt,marginRight:4,verticalAlign:"middle"}}/>{t("c.calRecorded")}</span>
        </div>
      </div>

      {/* Outlook: what this pace adds up to in a year */}
      {outlook && (
        <div className="chart-card" data-chart="outlook">
          <div className="chart-hdr"><div className="chart-title">{t("c.outlook")}</div></div>
          {outlook.soon
            ? <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.5}}>{t("c.outlookSoon")}</div>
            : <>
                <div style={{fontSize:FONT.md,fontWeight:800,color:T.text,lineHeight:1.35}}>{t("c.outlookLine", { kwh: roundYear(outlook.kwh), b3tr: roundYear(outlook.b3tr) })}</div>
                <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:4,lineHeight:1.5}}>{t("c.outlookBasis", { d: outlook.days })}</div>
              </>}
        </div>
      )}

      {/* Usage vs the efficiency target — the core conservation view */}
      {UTILS.map(u => {
        // Production meters (solar) have no "stay under" target — more is better,
        // so they get plain green bars and no target framing.
        const saving = SAVING_UTILS.has(u.id);
        // Usage PER DAY over each reading's span, against the per-day target: a
        // 3-day reading of 18 kWh is 6 a day, under the 8 a day target. Drawn as a
        // total it showed red, "above target", for a reading that paid a saving.
        // Failed rows and a meter's first reading (no span: nothing to compare) are
        // left out.
        const myS = subs.filter(s => s.type === u.id && s.status !== "failed" && (!saving || spanOfSub.get(s))).slice(0, 7).reverse();
        // Two readings on one day: their bars are told apart by the time, not twice the date.
        const dayCount = new Map();
        for (const s of myS) dayCount.set(s.date, (dayCount.get(s.date) || 0) + 1);
        const series = myS.map(s => {
          const day = fmtDay(s.date || "");
          const time = dayCount.get(s.date) > 1 && s.submittedAt ? new Date(s.submittedAt).toLocaleTimeString(getLang(), { hour: "2-digit", minute: "2-digit" }) : "";
          return { v: saving ? usageOf(s) / spanOfSub.get(s) : usageOf(s), label: time || day, tip: time ? `${day} ${time}` : day };
        });
        const bench = saving ? targetPerDay(u.id) : 0;
        const avg = series.length ? series.reduce((a, d) => a + d.v, 0) / series.length : 0;
        // Scale so the target line is always on-canvas, even when every bar is below it.
        const maxScale = Math.max(...series.map(d => d.v), bench * 1.15, 0.001);
        const underCount = series.filter(d => d.v <= bench).length;
        return (
          <div key={u.id} className="chart-card">
            <div className="chart-hdr">
              <div className="chart-title">{saving ? t("c.usageVsTarget", { label: utilName(u.id) }) : t("c.production", { label: utilName(u.id) })}</div>
              <div style={{fontSize:FONT.xs,color:T.textSoft}}>{series.length ? t("c.avg", { n: nf(avg, 1), unit: saving ? t("c.perDayUnit", { unit: u.unit }) : u.unit }) : ""}</div>
            </div>
            {series.length ? (
              <>
                <div style={{position:"relative",height:110,display:"flex",alignItems:"flex-end",gap:2,padding:"14px 2px 0"}}>
                  {bench > 0 && (
                    <div style={{position:"absolute",left:0,right:0,bottom:`${(bench / maxScale) * 100}%`,borderTop:`2px dashed ${T.textSoft}`,zIndex:1}}>
                      <span style={{position:"absolute",right:2,top:-14,fontSize:FONT.xs,fontWeight:700,color:T.textSoft,background:T.card,padding:"0 3px"}}>{t("c.target", { n: bench, unit: t("c.perDayUnit", { unit: u.unit }) })}</span>
                    </div>
                  )}
                  {series.map((d, i) => (
                    <div key={i} data-bar-label={d.label} title={t(!saving ? "c.tipProduced" : d.v <= bench ? "c.tipUnder" : "c.tipAbove", { label: d.tip, v: nf(d.v), unit: saving ? t("c.perDayUnit", { unit: u.unit }) : u.unit })}
                      style={{flex:1,height:`${Math.max(4, (d.v / maxScale) * 100)}%`,background: !saving || d.v <= bench ? T.green3 : T.electric,borderRadius:"4px 4px 0 0"}} />
                  ))}
                </div>
                <div style={{display:"flex",gap:2,padding:"2px 2px 0"}}>
                  {series.map((d, i) => <div key={i} style={{flex:1,textAlign:"center",fontSize:FONT.xs,color:T.textSoft}}>{d.label}</div>)}
                </div>
                {saving && (
                <div style={{display:"flex",gap:12,marginTop:8,fontSize:FONT.xs,color:T.textMid}}>
                  <span><span style={{display:"inline-block",width:8,height:8,borderRadius:6,background:T.green3,marginRight:4,verticalAlign:"middle"}}/>{t("c.under", { n: underCount })}</span>
                  <span><span style={{display:"inline-block",width:8,height:8,borderRadius:6,background:T.electric,marginRight:4,verticalAlign:"middle"}}/>{t("c.above", { n: series.length - underCount })}</span>
                </div>
                )}
              </>
            ) : (
              <div style={{padding:"18px 4px",fontSize:FONT.xs,color:T.textSoft,textAlign:"center"}}>{t("c.noReadings")}</div>
            )}
          </div>
        );
      })}

      {/* Earnings per calendar week */}
      <div className="chart-card">
        <div className="chart-hdr">
          <div className="chart-title">{t("c.perWeek")}</div>
          <div style={{fontSize:FONT.xs,color:T.textSoft}}>{t("c.last6")}</div>
        </div>
        <div style={{position:"relative",height:90,display:"flex",alignItems:"flex-end",gap:4,padding:"12px 2px 0"}}>
          {weeks.map((w, i) => (
            <div key={i} title={`${wkLabel(w.start)} · ${nf(w.b3tr)} B3TR · ${t("p.rewards", { n: w.n })}`}
              style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"flex-end",height:"100%"}}>
              {w.b3tr > 0 && w.b3tr === weekMax && <div style={{fontSize:FONT.xs,fontWeight:700,color:T.textMid,fontFamily:mono,marginBottom:2}}>{nf(w.b3tr, 1)}</div>}
              <div style={{width:"100%",height: weekMax > 0 ? `${Math.max(4, (w.b3tr / weekMax) * 72)}%` : "4px",background: w.b3tr > 0 ? T.green3 : T.bgAlt,borderRadius:"4px 4px 0 0"}} />
            </div>
          ))}
        </div>
        <div style={{display:"flex",gap:4,padding:"2px 2px 0"}}>
          {weeks.map((w, i) => <div key={i} style={{flex:1,textAlign:"center",fontSize:FONT.xs,color: w.start === thisWeek ? T.green3 : T.textSoft,fontWeight: w.start === thisWeek ? 700 : 400}}>{w.start === thisWeek ? t("c.now") : wkLabel(w.start)}</div>)}
        </div>
      </div>

      {(bestDay || bestReward) && (
        <div className="chart-card">
          <div className="chart-hdr"><div className="chart-title">{t("c.records")}</div></div>
          {bestDay && (
            <div style={{display:"flex",justifyContent:"space-between",padding:"7px 0",borderBottom:`1px solid ${T.border}`,fontSize:FONT.xs}}>
              <span style={{color:T.textMid}}>{t("c.bestReading")}</span>
              <span style={{fontWeight:700,color:T.green3}}>{nf(usageOf(bestDay))} {getUtil(bestDay.type).unit} · {fmtDay(bestDay.date)}</span>
            </div>
          )}
          {bestReward && (
            <div style={{display:"flex",justifyContent:"space-between",padding:"7px 0",fontSize:FONT.xs}}>
              <span style={{color:T.textMid}}>{t("c.bestReward")}</span>
              <span style={{fontWeight:700,color:T.green3}}>+{nf(parseFloat(bestReward.b3tr) || 0)} B3TR · {fmtDay(bestReward.date)}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// Progress: how you're doing — rank, impact, goals, then usage / leaderboard /
// badges behind one switch. Charts and Rank used to be two tabs that repeated the
// same totals; this is both, once.
export function ProgressScreen({ b3tr, streak, subs, wallet, T }) {
  // The "100 B3TR Achievement" goal is a fixed 100.

  // ── Real participant field ────────────────────────────────────────────────
  // Pull the ranked field straight from chain (aggregated RewardDistributed
  // events for our appId). Falls back to the sample field when the app isn't
  // registered yet or the node is unreachable, so the screen never breaks.
  const [chain, setChain] = useState({ status: "loading", rows: [], reason: null });
  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    fetchOnChainLeaderboard({
      node: ACTIVE_NODE,
      contract: CONTRACTS.X2EarnRewardsPool,
      appId: VEBETTER_APP_ID,
      signal: ctrl.signal,
    })
      .then(res => { if (!cancelled) setChain(res.ok ? { status: "live", rows: res.rows, truncated: res.truncated } : { status: "demo", rows: [], reason: res.reason }); })
      .catch(() => { if (!cancelled) setChain({ status: "demo", rows: [], reason: "error" }); });
    return () => { cancelled = true; ctrl.abort(); };
  }, []);

  const meAddr = wallet ? wallet.toLowerCase() : null;
  const isLive = chain.status === "live" && chain.rows.length > 0;
  // This week (default: a newcomer can lead it) or all time (board.js).
  const [period, setPeriod] = useState("week");

  // Rank the on-chain field; the connected wallet always appears, even with no
  // rewards yet, so the user can see where they stand.
  const ranked = (p) => rankBoard(chain.rows, { period: p, me: meAddr })
    .map((r) => ({ ...r, name: r.isMe && !r.count ? "You" : shortAddr(r.addr), rawAddr: r.addr }));
  let board;
  if (isLive) {
    board = ranked(period);
  } else {
    // No on-chain field (yet, or the node is unreachable): show only you. This used
    // to rank you against made-up players — "#10, 127.60 B3TR to reach #9" — which
    // is a claim about other people that isn't true.
    board = [{ name: "You", addr: shortAddr(wallet), b3tr: +b3tr.toFixed(2), streak, isMe: true, rank: 1 }];
  }
  // The champion badge is about all time, whichever view is showing.
  const allTimeFirst = isLive ? ranked("all") : board;
  const periodSwitch = isLive && (
    <div role="group" aria-label={t("p.period")} style={{ display: "inline-flex", gap: 2, padding: 2, background: T.bgAlt, borderRadius: 6 }}>
      {[["week", t("p.week")], ["all", t("p.allTime")]].map(([id, name]) => (
        <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)}
          style={{ minHeight: 32, padding: "0 10px", border: "none", borderRadius: 5, cursor: "pointer", fontSize: FONT.xs, fontWeight: period === id ? 800 : 700, background: period === id ? T.card : "transparent", color: period === id ? T.text : T.textSoft }}>{name}</button>
      ))}
    </div>
  );
  const fire = (n) => (n >= 2 ? <span title={t("p.streakN", { n })} style={{ fontSize: FONT.xs, fontWeight: 700, color: T.textSoft, whiteSpace: "nowrap" }}>🔥{n}</span> : null);

  const myIndex = board.findIndex(d => d.isMe);
  const myRank = myIndex + 1;
  
  // Badges: what a wallet has done, from its own readings and the on-chain board.
  // `have`/`need` show how far a locked one is (none for the ranks: a place isn't
  // a count). Ladders run from a first step to a long haul, so there is always a
  // next one within reach.
  const readingsN = countReadings(subs);
  const readingDays = countReadingDays(subs);
  const meterKinds = new Set(subs.filter((s) => s.type !== "eco" && s.status !== "failed").map((s) => s.type)).size;
  const co2kg = impactOf(subs).co2g / 1000;
  const allTimeMe = allTimeFirst.findIndex((r) => r.isMe);
  const onBoard = isLive && allTimeMe >= 0 && allTimeFirst[allTimeMe].b3tr > 0;
  const badges = [
    { id: "early", name: t("b.early"), icon: "🚀", line: "rocket", tint: "blue", how: t("b.early.how"), have: readingsN, need: 1 },
    { id: "10sub", name: t("b.ten"), icon: "🌱", line: "sprout", tint: "green", how: t("b.ten.how"), have: readingsN, need: 10 },
    { id: "100sub", name: t("b.century"), icon: "💯", line: "target", tint: "blue", how: t("b.century.how"), have: readingsN, need: 100 },
    { id: "7day", name: t("b.week"), icon: "🔥", line: "flame", tint: "orange", how: t("b.week.how"), have: streak, need: 7 },
    { id: "20day", name: t("b.legend"), icon: "👑", line: "crown", tint: "amber", how: t("b.legend.how"), have: streak, need: 20 },
    { id: "365days", name: t("b.year"), icon: "📅", line: "calendar", tint: "teal", how: t("b.year.how"), have: readingDays, need: 365 },
    { id: "kinds", name: t("b.allround"), icon: "🧩", line: "grid", tint: "purple", how: t("b.allround.how"), have: meterKinds, need: 3 },
    { id: "co2", name: t("b.climate"), icon: "🌍", line: "leaf", tint: "green", how: t("b.climate.how"), have: Math.floor(co2kg), need: 100 },
    { id: "10b3tr", name: t("b.coin"), icon: "🪙", line: "coin", tint: "amber", how: t("b.coin.how"), have: Math.floor(b3tr), need: 10 },
    { id: "250b3tr", name: t("b.whale"), icon: "🐋", line: "gem", tint: "purple", how: t("b.whale.how"), have: Math.floor(b3tr), need: 250 },
    { id: "top3", name: t("b.podium"), icon: "🥉", line: "medal", tint: "amber", how: t("b.podium.how"), unlocked: onBoard && allTimeFirst.length > 3 && allTimeMe < 3 },
    { id: "rank1", name: t("b.champ"), icon: "🏆", line: "trophy", tint: "amber", how: t("b.champ.how"), unlocked: onBoard && allTimeFirst.length > 1 && allTimeMe === 0 },
  ].map((b) => ({ ...b, unlocked: b.unlocked ?? b.have >= b.need }));
  const earnedN = badges.filter((b) => b.unlocked).length;
  const [view, setView] = useState("usage");
  // "Full leaderboard" switched the tab far below without moving the page, so on a
  // phone nothing seemed to happen (owner, 12 December: "button doesn't work"). It
  // now also scrolls to the tabs, where the full list opens.
  const tabsRef = useRef(null);
  const openFullBoard = () => {
    setView("board");
    setTimeout(() => { try { tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* old browser */ } }, 0);
  };
  const label = { fontSize:FONT.xs, fontWeight:700, letterSpacing:0, color: T.textSoft };
  const card = { background: T.card, border: `1px solid ${T.border}`, borderRadius: 10 };
  const meterReadings = countReadings(subs);
  const lv = levelFor(countReadingDays(subs));
  const goals = [
    streak < 7
      ? { icon: "flame", tint: "orange", label: t("p.goal.7"), left: t("p.daysToGo", { n: 7 - streak }) }
      : { icon: "crown", tint: "amber", label: t("p.goal.20"), left: streak >= 20 ? t("p.reached") : t("p.daysToGo", { n: 20 - streak }) },
    { icon: "trophy", tint: "purple", label: t("p.goal.top3"), left: chain.status === "loading" ? "…" : !isLive ? t("p.goal.noRank") : myRank <= 3 ? t("p.inIt") : t("p.placesToGo", { n: myRank - 3 }) },
    { icon: "target", tint: "blue", label: t("p.goal.100"), left: meterReadings >= 100 ? t("p.reached") : t("p.readingsToGo", { n: 100 - meterReadings }) },
  ];

  return (
    <>
      <div className="sub-header">
        <h1 className="sub-title">{t("p.title")}</h1>
        <div className="sub-sub">{t("p.sub")}</div>
      </div>

      <div style={{ ...card, margin: "0 14px 12px", padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <IconTile name={lv.level.line} tint={lv.level.tint} T={T} size={44} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: FONT.lg, fontWeight: 800, color: T.text }}>{t("p.level", { name: levelName(lv.level) })}</div>
              <div style={{ fontSize: FONT.xs, color: T.textSoft, marginTop: 2 }}>
                {chain.status === "loading" ? t("p.loading") : isLive ? t("p.rank", { rank: myRank, total: board.length }) : t("p.rankLater")}
              </div>
            </div>
          </div>
          {lv.next && (
            <div style={{ textAlign: "right", flexShrink: 0 }}>
              <div style={label}>{t("p.next")}</div>
              <div style={{ fontSize: FONT.sm, fontWeight: 800, color: T.text, marginTop: 2, display: "flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}><Icon name={lv.next.line} size={15} color={(T === DARK ? TINTS_DARK : TINTS)[lv.next.tint][0]} />{levelName(lv.next)}</div>
            </div>
          )}
        </div>
        <div role="progressbar" aria-label={lv.next ? t("p.progressTo", { level: levelName(lv.next) }) : t("p.topLevel")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={lv.pct}
          style={{ height: 8, borderRadius: 999, background: T.bgAlt, overflow: "hidden", marginTop: 12 }}>
          <div style={{ width: `${lv.pct}%`, height: "100%", background: T.green3, transition: "width .3s" }} />
        </div>
        <div style={{ fontSize: FONT.xs, color: T.textMid, marginTop: 8 }}>
          {lv.next ? t("p.daysToLevel", { n: lv.toGo, name: levelName(lv.next), pct: lv.pct }) : t("p.topLevel")}
        </div>
        <div style={{ fontSize: FONT.xs, color: T.textSoft, marginTop: 2 }}>{t("p.earnedTotal", { amount: nf(b3tr) })}</div>
      </div>

      {/* The leaderboard sat in the third tab under four stat cards, though the intro
          promises "Climb the Leaderboard". The top three and your own place come
          first now; the full list stays in its tab. */}
      {isLive && (
        <div data-board="top" style={{ ...card, margin: "0 14px 12px", padding: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
            <div style={label}>{t("p.board")}</div>
            {periodSwitch}
          </div>
          {period === "week" && !board.some((b) => b.b3tr > 0) && (
            <div style={{ fontSize: FONT.xs, color: T.textSoft, marginBottom: 6 }}>{t("p.weekEmpty")}</div>
          )}
          {[...board.slice(0, 3), ...(myRank > 3 ? board.filter((b) => b.isMe) : [])].map((item) => (
            <div key={item.isMe ? "me" : (item.rawAddr || item.name)} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 36, fontSize: FONT.sm }}>
              <span aria-hidden="true" style={{ width: 24, textAlign: "center", fontSize: item.rank <= 3 ? FONT.lg : FONT.sm, fontWeight: 800, color: T.textSoft }}>{["🥇", "🥈", "🥉"][item.rank - 1] || item.rank}</span>
              <span style={{ flex: 1, minWidth: 0, fontWeight: item.isMe ? 800 : 600, color: T.text, fontFamily: item.isMe ? undefined : "'SF Mono',Menlo,monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.isMe ? t("p.youRank", { rank: item.rank }) : item.name}</span>
              {fire(item.streak)}
              <span style={{ fontWeight: 800, color: T.text }}>{nf(item.b3tr)} <span style={{ fontSize: FONT.xs, color: T.textSoft }}>B3TR</span></span>
            </div>
          ))}
          <button type="button" data-full-board onClick={openFullBoard} style={{ marginTop: 8, minHeight: 40, width: "100%", border: `1px solid ${T.border}`, borderRadius: 6, background: "transparent", color: T.textMid, fontWeight: 700, fontSize: FONT.xs, cursor: "pointer" }}>{t("p.fullBoard")}</button>
        </div>
      )}

      <ChartsScreen subs={subs} T={T} part="impact" />
      {wallet && <GalaxyMemberNext wallet={wallet} T={T} />}

      <div style={{ ...card, margin: "0 14px 12px", padding: 14 }}>
        <div style={{ ...label, marginBottom: 10 }}>{t("p.goals")}</div>
        {goals.map((g, i) => (
          <div key={g.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: FONT.sm, marginTop: i ? 10 : 0 }}>
            <span style={{ fontWeight: 700, color: T.text, display: "flex", alignItems: "center", gap: 10 }}><IconTile name={g.icon} tint={g.tint} T={T} size={26} />{g.label}</span>
            <span style={{ fontWeight: 700, color: T.green3, textAlign: "right" }}>{g.left}</span>
          </div>
        ))}
      </div>

      <div ref={tabsRef} role="tablist" aria-label={t("p.tabs")} style={{ scrollMarginTop: 90, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 3, padding: 3, margin: "0 14px 12px", background: T.bgAlt, borderRadius: 6 }}>
        {[["usage", t("p.tab.usage")], ["board", t("p.tab.board")], ["badges", t("p.tab.badges")]].map(([id, name]) => {
          const on = view === id;
          return (
            <button key={id} type="button" role="tab" aria-selected={on} onClick={() => setView(id)}
              style={{ minHeight: 40, border: "none", borderRadius: 6, cursor: "pointer", fontSize: FONT.xs, fontWeight: on ? 800 : 700, background: on ? T.card : "transparent", color: on ? T.text : T.textSoft }}>
              {name}
            </button>
          );
        })}
      </div>

      {view === "usage" && <ChartsScreen subs={subs} T={T} part="charts" />}

      {view === "board" && (<>
        {periodSwitch && <div style={{ margin: "0 14px 8px" }}>{periodSwitch}</div>}
        <div style={{ margin: "0 14px 8px", fontSize: FONT.xs, color: chain.status === "live" ? T.green3 : T.textSoft, fontWeight: 700 }}>
          {chain.status === "loading" ? t("p.loading")
            : chain.status === "live" ? `${t("p.live", { n: board.length })}${chain.truncated ? t("p.more") : ""}`
            : (chain.reason === "unset_appid" ? t("p.noRank") : t("p.onlyYou"))}
        </div>
        <div style={{ ...card, margin: "0 14px 12px", overflow: "hidden" }}>
          {board.slice(0, 25).map((item, i, arr) => (
            <div key={item.isMe ? "me" : (item.rawAddr || item.name)} style={{ display: "grid", gridTemplateColumns: "28px 1fr auto", gap: 10, alignItems: "center", minHeight: 52, padding: "0 14px", background: item.isMe ? (T.green5 || T.bgAlt) : "transparent", borderBottom: i < arr.length - 1 ? `1px solid ${T.border}` : "none" }}>
              <div style={{ fontSize: FONT.sm, fontWeight: 700, color: T.textSoft }}>{item.rank}</div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: item.isMe ? FONT.sm : FONT.xs, fontWeight: 700, color: T.text, fontFamily: item.isMe ? undefined : "'SF Mono',Menlo,monospace" }}>{item.isMe ? t("p.you") : item.name}</div>
                <div style={{ fontSize: FONT.xs, color: T.textSoft }}>
                  {item.count != null ? t("p.rewards", { n: item.count }) : t("p.streakN", { n: streak })}{item.count != null && item.streak >= 2 ? ` · 🔥 ${t("p.streakN", { n: item.streak })}` : ""}{item.isMe ? ` · ${shortAddr(wallet)}` : ""}
                </div>
              </div>
              <div style={{ fontSize: FONT.sm, fontWeight: 800, color: T.text }}>{nf(item.b3tr)}</div>
            </div>
          ))}
        </div>
      </>)}

      {view === "badges" && (<>
        <div data-badges="count" style={{ margin: "0 14px 8px", fontSize: FONT.xs, fontWeight: 700, color: T.textSoft }}>{t("b.count", { n: earnedN, total: badges.length })}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, margin: "0 14px 12px" }}>
          {badges.map(b => (
            <div key={b.id} data-badge={b.id} data-earned={b.unlocked ? "1" : "0"} style={{ background: T.card, border: b.unlocked ? `1.5px solid ${(T === DARK ? TINTS_DARK : TINTS)[b.tint][0]}` : `1px solid ${T.border}`, borderRadius: 10, padding: "12px 6px", textAlign: "center" }}>
              {/* Earned: its own colour; not yet: grey. */}
              <div style={{ display: "flex", justifyContent: "center" }}><IconTile name={b.line} tint={b.unlocked ? b.tint : "grey"} T={T} size={38} round /></div>
              <div style={{ fontSize: FONT.xs, fontWeight: 700, color: b.unlocked ? T.text : T.textSoft, marginTop: 4 }}>{b.name}</div>
              <div style={{ fontSize: FONT.xs, color: T.textSoft, marginTop: 2 }}>{b.unlocked ? t("b.earned") : t("b.locked", { how: b.how })}</div>
              {!b.unlocked && b.need > 1 && (
                <div role="progressbar" aria-label={b.name} aria-valuemin={0} aria-valuemax={b.need} aria-valuenow={Math.min(b.have, b.need)} style={{ margin: "6px 8px 0" }}>
                  <div style={{ height: 4, borderRadius: 999, background: T.bgAlt, overflow: "hidden" }}>
                    <div style={{ width: `${Math.min(100, Math.floor((Math.max(0, b.have) / b.need) * 100))}%`, height: "100%", background: T.green3 }} />
                  </div>
                  <div style={{ fontSize: FONT.xs, fontWeight: 700, color: T.textMid, marginTop: 3 }}>{Math.min(b.have, b.need)} / {b.need}</div>
                </div>
              )}
            </div>
          ))}
        </div>
      </>)}
    </>
  );
}

export function HistoryScreen({ subs, T }) {
  const [filter, setFilter] = useState("all");
  const filtered = filter==="all" ? subs : subs.filter(s=>s.type===filter);
  return (
    <>
      <div style={{padding:"18px 20px 10px",display:"flex",justifyContent:"space-between",alignItems:"baseline"}}>
        <h1 className="page-title" style={{padding:0}}>{t("h.title")}</h1>
        <div style={{fontSize:FONT.xs,color:T.textSoft,fontFamily:"'SF Mono',Menlo,'Courier New',monospace"}}>{t("h.total", { n: subs.length })}</div>
      </div>
      <div className="filter-row">
        {[{id:"all",l:t("h.all")},...UTILS.map(u=>({id:u.id,l:utilName(u.id)}))].map(f=>(
          <button key={f.id} className={`fchip ${filter===f.id?"active":""}`} onClick={()=>setFilter(f.id)}>
            {f.l}
          </button>
        ))}
      </div>
      {filtered.map(s => <HistItem key={s.id} s={s} T={T} />)}
    </>
  );
}
