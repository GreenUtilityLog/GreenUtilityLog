import { APP_VERSION, FEEDBACK_EMAIL, GUIDE_URL, NETWORK_LABEL, OVERLAY_INSET, diagnostics, helpFor, listCard, useDialog } from "../App.jsx";
import { LANGS, getLang, t } from "../i18n.js";
import { NETWORK } from "../network.js";
import { AskBox } from "./ask.jsx";
import { Chevron, Icon, RowButton } from "./ui.jsx";
import { useState } from "react";
import { COLOR, DARK, FONT, TINTS, TINTS_DARK } from "../theme.js";

// `helpdesk`: the server answers questions (its /health says so); without it Help is
// the steps and answers alone.
// As wide as the app itself: on a computer these ran from one edge to the other.
const SIDE = "max(14px, calc(50% - 196px))";

export function HelpScreen({ onClose, onFeedback, onTutorial = null, onLang, helpdesk = false, start = null, wallet, tab, onToast, T }) {
  const dlg = useDialog(onClose, t("hdr.help"));
  const [lang, setHelpLang] = useState(getLang);
  // Picking a language here sets it for the whole app (i18n.js); a language in its
  // own file shows once that file is in.
  const pickLang = async (l) => { if (await onLang(l)) setHelpLang(l); };
  const L = helpFor(lang);
  const steps = L.steps.map((s, i) => ({ n: i + 1, t: s.t, d: s.d }));
  const faqs = L.faqs;
  const [openFaq, setOpenFaq] = useState(0); // accordion — first item open by default
  const row = { background:T.card, border:`1px solid ${T.border}`, borderRadius:10, padding:"12px 14px", marginBottom:8 };
  return (
    <div {...dlg} style={{position:"fixed",inset:OVERLAY_INSET,background:T.bg,zIndex:330,display:"flex",flexDirection:"column"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:`16px ${SIDE}`,borderBottom:`1px solid ${T.border}`}}>
        <div>
          <div style={{fontSize:FONT.sm,fontWeight:800,color:T.text}}>{t("help.title")}</div>
          <div style={{fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,marginTop:2}}>{L.subtitle} · {NETWORK_LABEL}</div>
        </div>
        <button onClick={onClose} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"6px 14px",minHeight:44,fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>{L.close}</button>
      </div>

      {/* Language picker */}
      <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",padding:`9px ${SIDE}`,borderBottom:`1px solid ${T.border}`}}>
        <Icon name="globe" size={18} color={(T === DARK ? TINTS_DARK : TINTS).blue[0]} />
        <select aria-label={t("set.language")} value={lang} onChange={(e) => pickLang(e.target.value)}
          style={{font:"inherit",fontSize:FONT.sm,fontWeight:700,minHeight:36,padding:"4px 10px",borderRadius:999,border:`1px solid ${T.border}`,background:T.card,color:T.text,cursor:"pointer"}}>
          {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </div>

      <div style={{flex:1,overflowY:"auto",WebkitOverflowScrolling:"touch",padding:`16px ${SIDE} calc(64px + var(--gul-safe-bottom, 0px))`}}>
        {helpdesk && <AskBox wallet={wallet} tab={tab} start={start} onToast={onToast} T={T} />}
        <div style={{fontSize:FONT.xs,fontWeight:800,letterSpacing:0,color:T.textSoft,margin:"4px 2px 10px"}}>{L.quick}</div>
        {steps.map(s => (
          <div key={s.n} style={{...row, display:"flex", gap:12, alignItems:"flex-start"}}>
            <div style={{flexShrink:0,width:24,height:24,borderRadius:"50%",background:T.green5||T.bgAlt,color:T.green3,border:`1px solid ${T.green4||T.border}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:FONT.xs,fontWeight:800}}>{s.n}</div>
            <div>
              <div style={{fontSize:FONT.sm,fontWeight:700,color:T.text,marginBottom:3}}>{s.t}</div>
              <div style={{fontSize:FONT.xs,color:T.textMid,lineHeight:1.55}}>{s.d}</div>
            </div>
          </div>
        ))}

        <div style={{fontSize:FONT.xs,fontWeight:800,letterSpacing:0,color:T.textSoft,margin:"18px 2px 10px"}}>{L.faqLabel}</div>
        {faqs.map((f, i) => (
          <div key={i} style={{...row, padding:0, overflow:"hidden"}}>
            <button type="button" aria-expanded={openFaq === i} onClick={() => setOpenFaq(openFaq === i ? -1 : i)} style={{display:"flex",width:"100%",alignItems:"center",justifyContent:"space-between",gap:10,background:"transparent",border:"none",cursor:"pointer",padding:"12px 14px",textAlign:"left"}}>
              <span style={{fontSize:FONT.sm,fontWeight:700,color:T.text}}>{f.q}</span>
              <Chevron open={openFaq === i} color={T.textSoft} />
            </button>
            {openFaq === i && (
              <div style={{fontSize:FONT.xs,color:T.textMid,lineHeight:1.6,padding:"0 14px 13px",whiteSpace:"pre-line"}}>{f.a}</div>
            )}
          </div>
        ))}

        {onTutorial && (
          <div style={{...listCard(T), margin:"16px 0 0"}}>
            <RowButton T={T} icon="book" tint="teal" label={t("set.tutorial")} sub={t("set.tutorial.sub")} onClick={onTutorial} last />
          </div>
        )}

        {/* Long-form setup lives outside the app — link, don't inline a manual. */}
        <a href={GUIDE_URL} target="_blank" rel="noopener noreferrer"
          style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginTop:10,
            background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"13px 14px",textDecoration:"none"}}>
          <span>
            <span style={{display:"block",fontSize:FONT.xs,fontWeight:700,color:T.text}}>{t("help.guide")}</span>
            <span style={{display:"block",fontSize:FONT.xs,color:T.textSoft,marginTop:2}}>{t("help.guideSub")}</span>
          </span>
          <span style={{color:T.green3,fontWeight:800}}>↗</span>
        </a>

        <button onClick={onFeedback} style={{width:"100%",marginTop:10,background:T.green3,border:"none",borderRadius:6,padding:"13px",color:T === DARK ? T.bg : COLOR.white,fontSize:FONT.xs,fontWeight:800,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:8}}><Icon name="mail" size={16} />{L.feedback}</button>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// FEEDBACK  — composes an email to FEEDBACK_EMAIL with diagnostics (no backend)
// ════════════════════════════════════════════════════════════════════════════
export function FeedbackScreen({ onClose, onToast, wallet, tab, T }) {
  const dlg = useDialog(onClose, t("pr.feedback"));
  const [kind, setKind] = useState("bug");
  const [msg, setMsg] = useState("");
  const kinds = [
    { id:"bug",   label:t("f.bug") },
    { id:"idea",  label:t("f.idea") },
    { id:"other", label:t("f.other") },
  ];
  const composeBody = () => `${msg.trim() || "(describe what happened or what you'd like)"}\n\n— — —\nDiagnostics (helps us reproduce):\n${diagnostics({ wallet, tab })}`;
  const sendEmail = () => {
    if (!msg.trim()) { onToast?.(t("f.writeFirst")); return; }
    const subject = `Green Utility Log — ${kind} feedback (v${APP_VERSION})`;
    const url = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(composeBody())}`;
    try { window.location.href = url; onToast?.(t("f.opening")); }
    catch { onToast?.(t("f.noMail")); }
  };
  const copyAll = async () => {
    const text = `Green Utility Log — ${kind} feedback\n\n${composeBody()}`;
    try { await navigator.clipboard.writeText(text); onToast?.(t("f.copied")); }
    catch { onToast?.(t("f.copyFail")); }
  };
  const inputStyle = { width:"100%", boxSizing:"border-box", background:T.card, border:`1px solid ${T.border}`, borderRadius:10, padding:"12px", fontSize:FONT.sm, color:T.text, fontFamily:"inherit", lineHeight:1.5, resize:"vertical" };
  return (
    <div {...dlg} style={{position:"fixed",inset:OVERLAY_INSET,background:T.bg,zIndex:335,display:"flex",flexDirection:"column"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:`16px ${SIDE}`,borderBottom:`1px solid ${T.border}`}}>
        <div>
          <div style={{fontSize:FONT.sm,fontWeight:800,color:T.text}}>{t("f.title")}</div>
          <div style={{fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,marginTop:2}}>{NETWORK === "mainnet" ? t("f.sub.main") : t("f.sub.test")}</div>
        </div>
        <button onClick={onClose} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"6px 14px",minHeight:44,fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>{t("f.close")}</button>
      </div>

      <div style={{flex:1,overflowY:"auto",WebkitOverflowScrolling:"touch",padding:`16px ${SIDE} calc(64px + var(--gul-safe-bottom, 0px))`}}>
        <div style={{display:"flex",gap:8,marginBottom:14}}>
          {kinds.map(k => (
            <button key={k.id} onClick={()=>setKind(k.id)} style={{flex:1,padding:"10px 6px",borderRadius:6,fontSize:FONT.xs,fontWeight:700,cursor:"pointer",border:`1px solid ${kind===k.id?(T.green4||T.green3):T.border}`,background:kind===k.id?(T.green5||T.bgAlt):T.card,color:kind===k.id?T.green3:T.textMid}}>{k.label}</button>
          ))}
        </div>
        <textarea
          value={msg}
          onChange={(e)=>setMsg(e.target.value)}
          rows={6}
          placeholder={kind==="bug" ? t("f.ph.bug") : kind==="idea" ? t("f.ph.idea") : t("f.ph.other")}
          style={inputStyle}
        />
        <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.55,margin:"10px 2px 16px"}}>
          {t("f.privacy")}
        </div>
        <button onClick={sendEmail} style={{width:"100%",background:T.green3,border:"none",borderRadius:6,padding:"13px",color:T === DARK ? T.bg : COLOR.white,fontSize:FONT.xs,fontWeight:800,cursor:"pointer",marginBottom:8,display:"flex",alignItems:"center",justifyContent:"center",gap:8}}><Icon name="mail" size={16} />{t("f.email")}</button>
        <button onClick={copyAll} style={{width:"100%",background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"12px",color:T.textMid,fontSize:FONT.xs,fontWeight:700,letterSpacing:0,cursor:"pointer"}}>{t("f.copy")}</button>
      </div>
    </div>
  );
}
