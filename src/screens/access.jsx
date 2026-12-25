import { ACTIVE_NODE, CONTRACTS, GM_PAGE, IS_MOBILE, VEBETTER_APP_ID, appLink, shareLink, useDialog } from "../App.jsx";
import { getLang, t } from "../i18n.js";
import { fetchImpact } from "../leaderboard.js";
import { MAIN_APP_URL, NETWORK } from "../network.js";
import { LogoTile } from "./ui.jsx";
import { useEffect, useState } from "react";
import { COLOR, DARK, FONT } from "../theme.js";

export function NoWalletHint() {
  const [copied, setCopied] = useState(false);
  if (!IS_MOBILE || typeof window === "undefined" || window.vechain) return null;
  const L = { t: t("nowallet.t"), d: t("nowallet.d"), copy: t("nowallet.copy"), done: t("nowallet.done") };
  const link = window.location.origin + window.location.pathname;
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); } catch { window.prompt(L.copy, link); }
  };
  return (
    <div style={{ marginTop:18, padding:"12px 14px", borderRadius:8, background:"rgba(255,255,255,0.1)", border:"1px solid rgba(255,255,255,0.25)", textAlign:"left" }}>
      <div style={{ fontSize:FONT.xs, fontWeight:700, color:COLOR.white, marginBottom:4 }}>{L.t}</div>
      <div style={{ fontSize:FONT.xs, color:"rgba(255,255,255,0.8)", lineHeight:1.5 }}>{L.d}</div>
      <button onClick={copy} style={{ marginTop:10, padding:"6px 12px", borderRadius:6, border:"1px solid rgba(255,255,255,0.5)", background:"transparent", color:COLOR.white, fontSize:FONT.xs, fontWeight:700, cursor:"pointer" }}>
        {copied ? L.done : `📋 ${L.copy}`}
      </button>
    </div>
  );
}

export function WalletGate({ onConnect, online, onImpact }) {
  const dlg = useDialog(null, t("gate.title"));
  return (
    /* One centred block — logo, headline, copy and the CTA travel together, so the
       button is never pushed below the fold on a short/mobile viewport. */
    <div {...dlg} className="intro-screen" style={{ zIndex: 410 }}>
      <div style={{ display:"flex", flexDirection:"column", alignItems:"center", textAlign:"center", width:"100%", maxWidth:340 }}>
        <div style={{ marginBottom:18, display:"flex", justifyContent:"center" }}><LogoTile size={72} /></div>
        <h1 style={{ fontSize:FONT.xl, fontWeight:800, color:COLOR.white, lineHeight:1.2, letterSpacing:"-0.6px", margin:"0 0 10px" }}>{t("gate.title")}</h1>
        <p style={{ fontSize:FONT.sm, color:"rgba(255,255,255,0.8)", lineHeight:1.55, margin:"0 0 22px" }}>
          {t("gate.sub")}
        </p>
        {/* What it takes, BEFORE connecting (the owner, 4 December: 13 of 23 wallets
            that connected got no further, 4 of them turned away by VeBetterDAO's rule).
            Mainnet only: that is where the rule applies. */}
        {NETWORK === "mainnet" && (
          <div data-gate-need style={{ width:"100%", margin:"0 0 20px", padding:"12px 14px", borderRadius:8, background:"rgba(255,255,255,0.1)", border:"1px solid rgba(255,255,255,0.25)", textAlign:"left" }}>
            <div style={{ fontSize:FONT.xs, fontWeight:700, color:COLOR.white, marginBottom:6 }}>{t("gate.need")}</div>
            {["intro.5.c1", "intro.5.c2", "intro.5.c3"].map((k) => (
              <div key={k} style={{ fontSize:FONT.xs, color:"rgba(255,255,255,0.9)", lineHeight:1.7 }}><span aria-hidden="true">✓ </span>{t(k)}</div>
            ))}
            <a href={GM_PAGE} target="_blank" rel="noopener noreferrer" style={{ display:"inline-block", marginTop:6, fontSize:FONT.xs, fontWeight:700, color:COLOR.white }}>{t("noacc.gm.get")}</a>
          </div>
        )}
        <button
          className="intro-btn"
          onClick={onConnect}
          disabled={!online}
          style={{ marginTop:0, ...(!online ? { opacity:0.5, cursor:"not-allowed" } : null) }}
        >
          {online ? t("gate.button") : t("gate.offline")}
        </button>
        {/* The wallet dialog lists the options without saying which to pick. */}
        <div style={{ marginTop:14, fontSize:FONT.xs, color:"rgba(255,255,255,0.8)", lineHeight:1.5 }}>
          {IS_MOBILE ? t("gate.pick.mobile") : t("gate.pick.desktop")}
        </div>
        <div style={{ marginTop:8, fontSize:FONT.xs, color:"rgba(255,255,255,0.6)", lineHeight:1.5 }}>
          {t("gate.keys")}
        </div>
        {onImpact && (
          <button type="button" data-gate-impact onClick={onImpact} style={{ marginTop:14, minHeight:44, padding:"0 12px", background:"transparent", border:"none", color:COLOR.white, fontSize:FONT.xs, fontWeight:700, textDecoration:"underline", cursor:"pointer" }}>
            {t("gate.impact")}
          </button>
        )}
        <NoWalletHint />
      </div>
    </div>
  );
}

// The public impact page (?impact, the owner, 4 December): what the app's
// households saved, read from the chain — to share, and as the proof for the grant's
// milestone 2. Opens without a wallet.
export function ImpactScreen({ onClose, onToast }) {
  const dlg = useDialog(onClose, t("imp.title"));
  const [st, setSt] = useState({ status: "loading" });
  useEffect(() => {
    const ac = new AbortController();
    fetchImpact({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setSt(r?.ok ? { status: "ok", ...r } : { status: "error" }); })
      .catch(() => { if (!ac.signal.aborted) setSt({ status: "error" }); });
    return () => ac.abort();
  }, []);
  const lang = getLang();
  const num = (n, d = 0) => Number(n || 0).toLocaleString(lang, { maximumFractionDigits: d, minimumFractionDigits: d });
  const tile = (id, value, label) => (
    <div data-impact={id} style={{ padding:"14px 10px", borderRadius:10, background:"rgba(255,255,255,0.1)", border:"1px solid rgba(255,255,255,0.2)" }}>
      <div style={{ fontSize:FONT.xl, fontWeight:800, color:COLOR.white, letterSpacing:"-0.4px" }}>{value}</div>
      <div style={{ fontSize:FONT.xs, color:"rgba(255,255,255,0.75)", marginTop:2 }}>{label}</div>
    </div>
  );
  const share = () => shareLink({
    url: appLink("?impact"),
    text: t("imp.shareText", { households: num(st.households), kwh: num(st.kwh) }),
    onToast, copied: t("imp.copied"),
  });
  return (
    <div {...dlg} className="intro-screen" data-impact-page style={{ zIndex: 430 }}>
      <div style={{ display:"flex", flexDirection:"column", alignItems:"center", textAlign:"center", width:"100%", maxWidth:360 }}>
        <div style={{ marginBottom:14 }}><LogoTile size={64} /></div>
        <h1 style={{ fontSize:FONT.xl, fontWeight:800, color:COLOR.white, lineHeight:1.2, margin:"0 0 8px" }}>{t("imp.title")}</h1>
        <p style={{ fontSize:FONT.sm, color:"rgba(255,255,255,0.8)", lineHeight:1.55, margin:"0 0 18px" }}>{t("imp.sub")}</p>
        {st.status === "loading" && <div role="status" style={{ color:COLOR.white, fontSize:FONT.sm, margin:"12px 0 18px" }}>{t("imp.loading")}</div>}
        {st.status === "error" && <div role="status" style={{ color:COLOR.white, fontSize:FONT.sm, margin:"12px 0 18px" }}>{t("imp.error")}</div>}
        {st.status === "ok" && (
          <>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, width:"100%" }}>
              {tile("households", num(st.households), t("imp.households"))}
              {tile("kwh", num(st.kwh, st.kwh < 100 ? 1 : 0), t("imp.kwh"))}
              {tile("payouts", num(st.payouts), t("imp.payouts"))}
              {tile("b3tr", num(st.b3tr, 2), t("imp.b3tr"))}
            </div>
            {/* The grant milestone figure: kWh saved for every B3TR paid out. */}
            {st.b3tr > 0 && st.kwh > 0 && <div data-imp-per-b3tr style={{ marginTop:12, fontSize:FONT.sm, fontWeight:700, color:COLOR.white }}>{t("imp.perB3tr", { kwh: num(st.kwh / st.b3tr, 2) })}</div>}
            {st.since && <div style={{ marginTop:12, fontSize:FONT.xs, color:"rgba(255,255,255,0.7)" }}>{t("imp.since", { date: new Date(st.since).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric" }) })}</div>}
          </>
        )}
        <div style={{ display:"flex", gap:10, width:"100%", marginTop:22 }}>
          <button type="button" className="intro-btn" onClick={onClose} style={{ flex:1, marginTop:0 }}>{t("imp.join")}</button>
          <button type="button" onClick={share} disabled={st.status !== "ok"} style={{ flex:1, minHeight:48, borderRadius:10, border:"1px solid rgba(255,255,255,0.6)", background:"transparent", color:COLOR.white, fontSize:FONT.sm, fontWeight:700, cursor: st.status === "ok" ? "pointer" : "default", opacity: st.status === "ok" ? 1 : 0.5 }}>{t("imp.share")}</button>
        </div>
      </div>
    </div>
  );
}

// Shown instead of the app to a wallet without a role, while this version is set
// to "Only with a role". The address is what the team needs to give one.
export function NoAccessScreen({ wallet, T, onSwitch, onToast }) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(wallet); onToast?.(t("noacc.copied")); }
    catch { onToast?.(t("noacc.copyFail")); }
  };
  return (
    <div style={{margin:"24px 16px",padding:"22px 18px",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,textAlign:"center"}}>
      <div style={{fontSize:FONT.xl,lineHeight:1}} aria-hidden="true">🔒</div>
      <h2 style={{fontSize:FONT.md,fontWeight:800,color:T.text,margin:"12px 0 6px"}}>
        {NETWORK === "mainnet" ? t("noacc.titleMain") : t("noacc.titleTest")}
      </h2>
      <p style={{fontSize:FONT.xs,color:T.textMid,lineHeight:1.6,margin:"0 0 14px"}}>
        {NETWORK === "mainnet" ? t("noacc.bodyMain") : t("noacc.bodyTest")}
        {" "}{t("noacc.ask")}
      </p>
      <div style={{fontFamily:"'SF Mono',Menlo,monospace",fontSize:FONT.xs,color:T.text,background:T.bgAlt,border:`1px solid ${T.border}`,borderRadius:6,padding:"9px 10px",wordBreak:"break-all",userSelect:"all"}}>{wallet}</div>
      <div style={{display:"flex",gap:8,marginTop:12}}>
        <button type="button" onClick={copy} style={{flex:1,padding:"11px",fontSize:FONT.xs,fontWeight:800,color:T === DARK ? T.bg : COLOR.white,background:T.green2,border:"none",borderRadius:6,cursor:"pointer"}}>{t("noacc.copy")}</button>
        <button type="button" onClick={onSwitch} style={{flex:1,padding:"11px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,cursor:"pointer"}}>{t("noacc.switch")}</button>
      </div>
      {MAIN_APP_URL && NETWORK !== "mainnet" && (
        <p style={{fontSize:FONT.xs,color:T.textSoft,marginTop:14}}>{t("noacc.lookingFor")} <a href={MAIN_APP_URL} style={{color:T.green3,fontWeight:700}}>{t("noacc.open")}</a></p>
      )}
    </div>
  );
}

// The gate when this version is for VeBetterDAO members ("gm" access): a wallet needs
// a Galaxy Member NFT and a VeBetterDAO Passport that counts it as a person. Shows
// which of the two is missing, where to get them, and a way to check again (the
// server remembers "no GM NFT" for 30 seconds, so a fresh mint shows up soon).
export function GmAccessScreen({ gm, T, onSwitch, onRetry, onAsk }) {
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(false);
  const mark = (v) => (v === true ? "✅" : v === false ? "❌" : "❔");
  const row = (v, label, id) => (
    <li data-check={id} data-ok={v === true ? "yes" : v === false ? "no" : "unknown"} style={{display:"flex",alignItems:"center",gap:10,padding:"9px 0",borderTop:`1px solid ${T.border}`,fontSize:FONT.sm,color:T.text,textAlign:"left"}}>
      <span aria-hidden="true" style={{fontSize:FONT.md}}>{mark(v)}</span>
      <span style={{flex:1}}>{label}</span>
      <span style={{fontSize:FONT.xs,color:T.textSoft}}>{v === true ? t("noacc.gm.has") : v === false ? t("noacc.gm.missing") : t("noacc.gm.unknown")}</span>
    </li>
  );
  const retry = () => { setBusy(true); onRetry?.(); setTimeout(() => setBusy(false), 2500); };
  // The one thing to do first, above the list (the audit, 20 December: half the
  // wallets stop here, and the list of crosses didn't say where to start). In the
  // order they build on each other: an NFT, the right wallet, a clean Passport, the
  // NFT's level, the vote, the Passport counting you as a person.
  const lvlLow = gm?.has === true && Number(gm?.level) > 0 && Number(gm.level) < 2;
  const next = !gm ? null
    : gm.has === false ? "has"
    : gm.main === false ? "main"
    : gm.clean === false ? "clean"
    : lvlLow ? "level"
    : gm.voted === false ? "voted"
    : gm.gm === false ? "level"
    : gm.has === true && gm.person === false ? "passport"
    : null;
  return (
    <div data-gate="gm" style={{margin:"24px 16px",padding:"22px 18px",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,textAlign:"center"}}>
      <div style={{fontSize:FONT.xl,lineHeight:1}} aria-hidden="true">🪐</div>
      <h2 style={{fontSize:FONT.md,fontWeight:800,color:T.text,margin:"12px 0 6px"}}>{t("noacc.gm.title")}</h2>
      {next && (
        <div data-gate-next={next} style={{margin:"10px 0 14px",padding:"12px 14px",background:T.green5,border:`1px solid ${T.green4}`,borderRadius:8,textAlign:"left"}}>
          <div style={{fontSize:FONT.xs,fontWeight:800,letterSpacing:0.3,textTransform:"uppercase",color:T.green3,marginBottom:4}}>{t("noacc.next.label")}</div>
          <div style={{fontSize:FONT.sm,fontWeight:700,color:T.text,lineHeight:1.45,marginBottom:10}}>{t(`noacc.next.${next}`)}</div>
          {/* What it is and how to get there, in fixed words (the topics of lib/explain.js). */}
          {why ? <div data-why={next} style={{fontSize:FONT.sm,color:T.text,lineHeight:1.55,whiteSpace:"pre-line",marginBottom:12}}>{t(`why.${next}`)}</div>
            : !onAsk && <button type="button" data-gate-why onClick={() => setWhy(true)} style={{width:"100%",minHeight:44,marginBottom:8,padding:"10px",fontSize:FONT.xs,fontWeight:800,color:T.green3,background:"transparent",border:`1px solid ${T.green3}`,borderRadius:6,cursor:"pointer"}}>{t("ask.explain")}</button>}
          {next === "main"
            ? <button type="button" onClick={onSwitch} style={{width:"100%",padding:"11px",fontSize:FONT.sm,fontWeight:800,color:T === DARK ? T.bg : COLOR.white,background:T.green2,border:"none",borderRadius:6,cursor:"pointer"}}>{t("noacc.switch")}</button>
            : <a href={GM_PAGE} target="_blank" rel="noopener noreferrer" style={{display:"block",textAlign:"center",padding:"11px",fontSize:FONT.sm,fontWeight:800,color:T === DARK ? T.bg : COLOR.white,background:T.green2,borderRadius:6,textDecoration:"none"}}>{t("noacc.next.open")}</a>}
        </div>
      )}
      <p style={{fontSize:FONT.xs,color:T.textMid,lineHeight:1.6,margin:"0 0 12px"}}>{t("noacc.gm.body2")}</p>
      <ul style={{listStyle:"none",margin:"0 0 12px",padding:0}}>
        {/* VeBetterDAO's rule for app rewards, then the Passport (server: gmStatus). */}
        {row(gm?.has ?? null, t("noacc.gm.hasNft"), "nft")}
        {row(gm?.main ?? null, t("noacc.gm.main"), "main")}
        {row(gm?.clean ?? null, t("noacc.gm.clean"), "clean")}
        {row(gm?.voted ?? null, t("noacc.gm.voted"), "voted")}
        {row(gm?.gm ?? null, t("noacc.gm.level"), "level")}
        {row(gm?.has === true ? (gm?.person ?? null) : null, t("noacc.gm.passport"), "passport")}
      </ul>
      {gm?.gm === false && Number(gm?.level) > 0 && <p data-gm-level style={{fontSize:FONT.xs,color:T.textSoft,margin:"0 0 10px"}}>{t("noacc.gm.levelIs", { level: gm.level })}</p>}
      {gm && ["has", "main", "clean", "voted", "gm"].some((k) => gm[k] === null) && <p style={{fontSize:FONT.xs,color:T.textSoft,margin:"0 0 10px"}}>{t("noacc.gm.unread")}</p>}
      <a href={GM_PAGE} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",fontSize:FONT.xs,fontWeight:700,color:T.green3,marginBottom:14}}>{t("noacc.gm.get")}</a>
      {onAsk && <button type="button" data-gate-ask onClick={onAsk} style={{width:"100%",minHeight:44,marginBottom:8,padding:"10px",fontSize:FONT.xs,fontWeight:800,color:T.green3,background:"transparent",border:`1px solid ${T.green3}`,borderRadius:6,cursor:"pointer"}}>{t("ask.gate")}</button>}
      <div style={{display:"flex",gap:8}}>
        <button type="button" onClick={retry} disabled={busy} style={{flex:1,padding:"11px",fontSize:FONT.xs,fontWeight:800,color:T === DARK ? T.bg : COLOR.white,background:T.green2,border:"none",borderRadius:6,cursor:busy?"default":"pointer",opacity:busy?0.7:1}}>{busy ? "…" : t("noacc.gm.retry")}</button>
        <button type="button" onClick={onSwitch} style={{flex:1,padding:"11px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,cursor:"pointer"}}>{t("noacc.switch")}</button>
      </div>
    </div>
  );
}
