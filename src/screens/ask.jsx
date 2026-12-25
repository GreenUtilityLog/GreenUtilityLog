import { APP_VERSION, FEEDBACK_EMAIL, GM_PAGE, GUIDE_URL, deviceInfo, diagnostics, fetchT } from "../App.jsx";
import { getLang, t } from "../i18n.js";
import { REWARD_API } from "../network.js";
import { useEffect, useRef, useState } from "react";
import { COLOR, DARK, FONT } from "../theme.js";

// The server tries twice, 25 s each (server/helpdesk.js).
const ASK_MS = 60000;
// The only links an answer may carry (the server tells the model so); anything else
// stays plain text, whatever the answer says. (Read here, not at the top of the file:
// App.jsx imports this file, so its constants aren't set yet when this one loads.)
function AnswerText({ text, T }) {
  const links = [GM_PAGE, GUIDE_URL];
  const parts = String(text).split(/(https:\/\/[^\s)]*[^\s).,;:!?])/g);
  return parts.map((p, i) => (links.includes(p.replace(/\/$/, ""))
    ? <a key={i} href={p} target="_blank" rel="noopener noreferrer" style={{color:T.green3,fontWeight:700,overflowWrap:"anywhere"}}>{p.replace("https://", "")}</a>
    : p));
}

// The helpdesk at the top of Help: a question, an answer in the app's language, and a
// ready-made mail to the team when the answer isn't enough. `start` is a question the
// app asks for the user ("Explain this" under an error, the button on the access
// screen): { q, refusal?, photo? }.
export function AskBox({ wallet, tab, start, onToast, T }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);   // { q, a, needsTeam, summary } or { q, error }
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const ask = async (question, extra = {}) => {
    const text = String(question || "").trim();
    if (text.length < 3 || busy) return;
    setBusy(true); setQ("");
    const add = (row) => { if (alive.current) setLog((l) => [...l, { q: text, refusal: extra.refusal, ...row }]); };
    try {
      const device = await deviceInfo().catch(() => null);
      const photo = extra.photo || null;
      const res = await fetchT(`${REWARD_API.replace(/\/$/, "")}/help/${photo ? "photo" : "ask"}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-GUL-Lang": getLang() },
        body: JSON.stringify({
          question: text, ...(wallet ? { address: wallet } : {}), ...(device ? { device } : {}),
          ...(extra.refusal ? { refusal: extra.refusal } : {}), ...(photo ? { photo } : {}),
          history: log.filter((r) => r.a).slice(-3).map((r) => ({ q: r.q, a: r.a })),
        }),
      }, ASK_MS);
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.answer) add({ error: d.error || t("s.serviceErr", { status: res.status }) });
      else add({ a: d.answer, needsTeam: !!d.needsTeam, summary: d.summary || "" });
    } catch (e) { add({ error: e?.message || t("net.unreachable") }); }
    if (alive.current) setBusy(false);
  };
  // Once per opening, also when React runs effects twice in development.
  const started = useRef(false);
  useEffect(() => { if (start?.q && !started.current) { started.current = true; ask(start.q, start); } }, []);

  const last = log[log.length - 1];
  const mailHref = () => {
    const talk = log.slice(-3).map((r) => [`Q: ${r.q}`, r.refusal ? `Message in the app: ${r.refusal}` : "", r.a ? `A: ${r.a.slice(0, 500)}` : ""].filter(Boolean).join("\n")).join("\n\n");
    const body = `${last?.summary ? `Summary: ${last.summary}\n\n` : ""}${talk}\n\n— — —\n${diagnostics({ wallet, tab })}`;
    return `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(`Green Utility Log — question (v${APP_VERSION})`)}&body=${encodeURIComponent(body)}`;
  };

  const bubble = { borderRadius:10, padding:"10px 12px", fontSize:FONT.sm, lineHeight:1.55, whiteSpace:"pre-line", overflowWrap:"anywhere" };
  return (
    <section data-ask aria-label={t("ask.title")} style={{background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px",marginBottom:18}}>
      <div style={{fontSize:FONT.md,fontWeight:800,color:T.text}}>{t("ask.title")}</div>
      <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.5,margin:"3px 0 10px"}}>{t("ask.sub")}</div>
      <div aria-live="polite">
        {log.map((r, i) => (
          <div key={i} style={{marginBottom:12}}>
            <div style={{...bubble,background:T.bgAlt,color:T.text,marginBottom:6}}><b>{t("ask.you")}:</b> {r.q}{r.refusal ? <span style={{display:"block",fontSize:FONT.xs,color:T.textSoft,marginTop:4}}>{r.refusal}</span> : null}</div>
            {r.a
              ? <div data-answer style={{...bubble,background:T.green5||T.bgAlt,border:`1px solid ${T.green4||T.border}`,color:T.text}}><AnswerText text={r.a} T={T} /></div>
              : <div data-ask-error style={{...bubble,background:T.gasBg,border:`1px solid ${T.gasBorder}`,color:T.gas}}>{r.error}</div>}
          </div>
        ))}
        {busy && <div role="status" style={{fontSize:FONT.sm,color:T.textMid,margin:"0 2px 12px"}}>{t("ask.busy")}</div>}
      </div>
      {last && !busy && (
        <div style={{marginBottom:12}}>
          {last.needsTeam && <div data-ask-team style={{fontSize:FONT.sm,fontWeight:700,color:T.text,lineHeight:1.5,marginBottom:8}}>{t("ask.team")}</div>}
          <a data-ask-mail href={mailHref()} onClick={() => onToast?.(t("f.opening"))} style={{display:"flex",alignItems:"center",justifyContent:"center",textAlign:"center",boxSizing:"border-box",width:"100%",minHeight:44,border:`1px solid ${last.needsTeam || last.error ? T.green3 : T.border}`,borderRadius:6,padding:"10px",color:last.needsTeam || last.error ? T.green3 : T.textMid,fontSize:FONT.xs,fontWeight:800,textDecoration:"none"}}>{t("ask.mail")}</a>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        {/* 16 px: a smaller field makes an iPhone zoom in. */}
        <textarea data-ask-input value={q} onChange={(e) => setQ(e.target.value)} rows={2} maxLength={500} aria-label={t("ask.title")} placeholder={t("ask.ph")}
          style={{width:"100%",boxSizing:"border-box",background:T.bg,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px",fontSize:FONT.md,color:T.text,fontFamily:"inherit",lineHeight:1.4,resize:"vertical"}} />
        <button type="submit" data-ask-send disabled={busy || q.trim().length < 3} style={{width:"100%",marginTop:8,minHeight:44,background:T.green3,border:"none",borderRadius:6,color:T === DARK ? T.bg : COLOR.white,fontSize:FONT.sm,fontWeight:800,cursor:"pointer",opacity:busy || q.trim().length < 3 ? 0.55 : 1}}>{t("ask.btn")}</button>
      </form>
    </section>
  );
}
