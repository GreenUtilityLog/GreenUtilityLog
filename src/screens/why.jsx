import { APP_VERSION, FEEDBACK_EMAIL, diagnostics } from "../App.jsx";
import { t } from "../i18n.js";
import { NO_MAIL } from "../lib/explain.js";
import { FONT } from "../theme.js";
import { Icon } from "./ui.jsx";
import { useState } from "react";

// A message that stays until it is closed: an error, or one with an explanation
// (toast.why, a topic of lib/explain.js). "Explain this" opens that fixed text right
// here, so the form behind it stays as it was; no AI, so it costs nothing. `onAsk` is
// the helpdesk's question instead, only when the server has it on.
export function StickyToast({ toast, onClose, onAsk, wallet, tab, T }) {
  const [open, setOpen] = useState(false);
  const { msg, why, error } = toast;
  const c = error ? { bg: T.gasBg, fg: T.gas, line: T.gasBorder } : { bg: T.card, fg: T.text, line: T.border };
  const outline = { background:"transparent", color:c.fg, border:`1px solid ${error ? T.gas : T.border}`, borderRadius:6, fontSize:FONT.xs, fontWeight:800, cursor:"pointer" };
  const wide = { ...outline, display:"flex", alignItems:"center", justifyContent:"center", textAlign:"center", boxSizing:"border-box", width:"100%", minHeight:44, marginTop:10, padding:"8px 10px", textDecoration:"none" };
  const mail = () => `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(`Green Utility Log — question (v${APP_VERSION})`)}&body=${encodeURIComponent(`\n\n— — —\nMessage in the app: ${msg}\n${diagnostics({ wallet, tab })}`)}`;
  return (
    <div className="toast" role="status" aria-live="polite" style={{whiteSpace:"pre-wrap",maxWidth:"88vw",maxHeight:"70vh",overflowY:"auto",textAlign:"left",lineHeight:1.5,background:c.bg,color:c.fg,border:`1px solid ${c.line}`,padding:"12px 14px"}}>
      <div style={{display:"flex",gap:10,alignItems:"flex-start"}}><span style={{marginTop:1}}><Icon name={toast.icon || "info"} size={18} /></span><div style={{flex:1,minWidth:0,wordBreak:"break-word"}}>{msg}</div></div>
      {onAsk ? <button type="button" data-explain onClick={onAsk} style={wide}>{t("ask.explain")}</button>
        : why && !open && <button type="button" data-explain onClick={() => setOpen(true)} style={wide}>{t("ask.explain")}</button>}
      {open && why && (
        <div data-why={why} style={{marginTop:10,paddingTop:10,borderTop:`1px solid ${c.line}`,color:T.text,fontWeight:500,letterSpacing:0}}>
          {t(`why.${why}`)}
          {!NO_MAIL.has(why) && <a data-why-mail href={mail()} style={wide}>{t("ask.mail")}</a>}
        </div>
      )}
      <div style={{display:"flex",gap:8,marginTop:10}}>
        {error && <button type="button" onClick={() => { navigator.clipboard?.writeText(msg).catch(() => {}); }}
          style={{flex:1,background:T.gas,color:T.bg,border:0,borderRadius:6,padding:"8px 10px",fontSize:FONT.xs,fontWeight:800,cursor:"pointer"}}>{t("toast.copyError")}</button>}
        <button type="button" onClick={onClose}
          style={{...outline,flex:error ? "none" : 1,border:`1px solid ${c.line}`,padding:"8px 12px"}}>{t("toast.close")}</button>
      </div>
    </div>
  );
}
